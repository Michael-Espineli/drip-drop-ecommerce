const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createChemicalDispensers } = require('./chemicalDispensers');
const { MemoryFirestore } = require('./testSupport/memoryFirestore');

const company = 'companies/pool-co';
const flag = 'featureFlags/feature_flag_022';
const site = { customerId: 'customer', serviceLocationId: 'site' };

function fixture() {
  const db = new MemoryFirestore({
    [flag]: { enabled: true },
    [company]: { ownerId: 'owner' },
    'users/tech/userAccess/pool-co': { status: 'Active' },
    'users/other-tech/userAccess/pool-co': { status: 'Active' },
    [`${company}/companyUsers/worker`]: { userId: 'tech', userName: 'Alex' },
    [`${company}/equipment/first`]: { ...site, bodyOfWaterId: 'pool', name: 'Pool chlorine pump' },
    [`${company}/equipment/second`]: { ...site, bodyOfWaterId: 'spa', name: 'Spa chlorine pump' },
    [`${company}/equipment/elsewhere`]: { ...site, serviceLocationId: 'different-site', bodyOfWaterId: 'another-pool' },
    [`${company}/serviceStops/visit`]: { ...site, techId: 'tech' },
    [`${company}/serviceStops/other-visit`]: { ...site, techId: 'other-tech' },
    [`${company}/serviceStops/unassigned`]: { ...site },
    [`${company}/settings/genericItems/genericItems/chlorine`]: { name: 'Liquid chlorine' },
  });
  let atMs = 1000;
  const handler = createChemicalDispensers(db, () => atMs);
  const call = (uid, action, fields = {}) => handler({
    auth: { uid }, data: { companyId: 'pool-co', action, ...fields },
  });
  const configure = (equipmentId = 'first', overrides = {}) => call('owner', 'configure', {
    requestId: `configure-${equipmentId}`, equipmentId, chemical: 'chlorine', productId: 'chlorine',
    capacity: 53, level: 'half', full: 1, empty: 1, partial: 0, threshold: 1, ...overrides,
  });
  const read = async bodyOfWaterId => (await call('tech', 'get', { stopId: 'visit', bodyOfWaterId })).dispensers[0];
  const visit = (action, fields) => call('tech', action, { stopId: 'visit', equipmentId: 'first', ...fields });
  return { db, configure, read, call, visit, advance: () => { atMs += 86400000; } };
}

test('flag must be explicitly enabled and a mutation requires active access and site scope', async () => {
  const { db, configure, call, visit } = fixture();
  db.records.delete(flag);
  await assert.rejects(configure(), { code: 'failed-precondition' });
  db.set(flag, { enabled: 'true' });
  await assert.rejects(configure(), { code: 'failed-precondition' });
  db.set(flag, { enabled: true });
  await configure();
  await assert.rejects(call('outsider', 'get', { stopId: 'visit', bodyOfWaterId: 'pool' }), { code: 'permission-denied' });
  await assert.rejects(call('tech', 'get', { stopId: 'unassigned', bodyOfWaterId: 'pool' }), { code: 'permission-denied' });
  await assert.rejects(visit('observe', { equipmentId: 'elsewhere', requestId: 'outside', level: 'empty' }), { code: 'permission-denied' });
  await assert.rejects(call('tech', 'adjust', { equipmentId: 'first', stopId: 'visit' }), { code: 'permission-denied' });
  await assert.rejects(configure('elsewhere', { shareEquipmentId: 'first' }), { code: 'failed-precondition' });
});

test('shared level and swap move one physical drum; a setting belongs to one dispenser', async () => {
  const { configure, read, visit, advance } = fixture();
  await configure('first', { connectedNow: true });
  await configure('second', { shareEquipmentId: 'first' });
  advance();
  const pool = await read('pool');
  await visit('observe', {
    requestId: 'reading', level: 'empty', mode: 'timer', timerValue: '4', timerScale: 'dial',
    connectionRevision: pool.connection.revision, dispenserRevision: pool.revision,
  });
  const spa = await read('spa');
  assert.equal(spa.stock.connected, 1);
  assert.equal(spa.connection.level, 'empty');
  assert.equal(spa.setting, null);
  assert.equal((await read('pool')).setting.timerScale, 'dial');

  const payload = { requestId: 'swap', disposition: 'empty', level: 'full',
    connectionRevision: spa.connection.revision, stockRevision: spa.stock.revision };
  await visit('swap', payload);
  await visit('swap', payload);
  await assert.rejects(visit('swap', { ...payload, requestId: 'duplicate-swap' }), { code: 'aborted' });

  const updated = await read('spa');
  assert.equal(updated.stock.connected, 1);
  assert.equal(updated.stock.full, 0);
  assert.equal(updated.stock.empty, 2);
  assert.equal(updated.connection.level, 'full');
  assert.equal(updated.history.filter(entry => entry.action === 'swap').length, 1);
  assert.equal(updated.history.find(entry => entry.action === 'swap').durationMs, 86400000);
  assert.equal((await read('pool')).setting.timerValue, '4');
});

test('two technicians using shared stock produce one office request; it can be closed and requested again', async () => {
  const { db, configure, read, visit, call } = fixture();
  await configure();
  await configure('second', { shareEquipmentId: 'first' });
  const [first, second] = await Promise.all([
    visit('request', { requestId: 'first-request', quantity: 2, note: 'One spare' }),
    call('other-tech', 'request', { stopId: 'other-visit', equipmentId: 'second', requestId: 'second-request', quantity: 2 }),
  ]);
  assert.equal(first.deliveryRequestId, second.deliveryRequestId);
  assert.equal([...db.records.keys()].filter(path => path.startsWith(`${company}/alerts/`)).length, 1);
  assert.equal((await read('pool')).openRequest.quantity, 2);
  assert.equal((await read('spa')).openRequest.id, first.deliveryRequestId);

  await call('owner', 'closeRequest', { equipmentId: 'first', requestId: 'close', deliveryRequestId: first.deliveryRequestId, reason: 'Handled by office' });
  assert.equal((await read('pool')).openRequest, null);
  assert.equal(db.records.get(`${company}/alerts/chemical_delivery_${first.deliveryRequestId}`).status, 'archived');
  const next = await visit('request', { requestId: 'next', quantity: 1 });
  assert.notEqual(next.deliveryRequestId, first.deliveryRequestId);
});

test('site adjustments are audited and stale counts cannot overwrite a newer count', async () => {
  const { db, configure, read, call } = fixture();
  await configure();
  const { stock } = await read('pool');
  const counts = { equipmentId: 'first', full: 4, empty: 0, partial: 1, threshold: 3,
    stockRevision: stock.revision, reason: 'Summer stock count' };
  await call('owner', 'adjust', { requestId: 'adjust', ...counts });
  await assert.rejects(call('owner', 'adjust', { requestId: 'stale', ...counts }), { code: 'aborted' });
  assert.equal((await read('pool')).stock.threshold, 3);
  assert.equal((await read('pool')).stock.connected, 1);
  const [adjustment] = [...db.records.entries()].filter(([path]) => path.startsWith(`${company}/chemicalDrumStocks/${stock.id}/history/`));
  assert.equal(adjustment[1].previous.full, 1);
});
