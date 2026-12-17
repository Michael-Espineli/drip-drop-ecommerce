const assert = require('node:assert/strict');
const test = require('node:test');
const { createStopDataCleanup } = require('./stopDataCleanup');
const { MemoryFirestore } = require('./testSupport/memoryFirestore');

const companyId = 'com_b0a2fcda-6eb8-4024-8703-23aa6c53f78e';
const company = `companies/${companyId}`;
const row = id => `${company}/stopData/${id}`;
const reading = (amount, extra = {}) => ({ name: 'pH', templateId: 'ph', amount, UOM: '', ...extra });
const dosage = (amount, extra = {}) => ({ name: 'Chlorine', templateId: 'chlorine', amount, UOM: 'gal', ...extra });
const imported = (extra = {}) => ({
  date: new Date('2026-10-27T01:25:00Z'), customerId: 'customer', bodyOfWaterId: 'pool',
  serviceLocationId: 'site', importedFrom: 'skimmer', serviceStopId: '',
  migrationSource: { sourceStartTime: '10/26/2026 6:25 PM', fileName: 'October.xlsx' },
  observation: ['Imported service note'],
  readings: [reading('7.40'), reading('20', { name: 'CYA', templateId: 'cya', UOM: 'ppm' })],
  dosages: [dosage('1.0', { UOM: 'Gallons' }), dosage(2)],
  ...extra,
});
function fixture(additional = {}) {
  const db = new MemoryFirestore({
    [company]: { ownerId: 'owner', timeZone: 'America/Los_Angeles' },
    [`${company}/customers/customer`]: { fullName: 'Pool Customer' },
    [`${company}/serviceLocations/site`]: { customerId: 'customer', address: { streetAddress: '12 Oak Street' } },
    [`${company}/bodiesOfWater/pool`]: { serviceLocationId: 'site', name: 'Backyard pool' },
    [`${company}/serviceStops/visit`]: {
      customerId: 'customer', serviceLocationId: 'site', serviceDate: new Date('2026-10-26T17:00:00Z'),
    },
    [row('app')]: {
      date: new Date('2026-10-28T02:30:00Z'), serviceStopId: 'visit', bodyOfWaterId: 'pool',
      readings: [reading(7.4)], dosages: [dosage(1)],
    },
    [row('import')]: imported(),
    ...additional,
  });
  const cleanup = createStopDataCleanup(db);
  const command = (action, input = {}, uid = 'owner') => cleanup({
    auth: { uid }, data: { action, companyId, locationId: 'site', ...input },
  });
  return { db, cleanup, command };
}

test('previews exact overlaps for the scheduled local service day and preserves unique entries, notes, and native data', async () => {
  const { db, command } = fixture();
  assert.deepEqual(await command('locations'), { locations: [{ id: 'site', label: 'Pool Customer · 12 Oak Street' }] });
  const nativeBefore = db.records.get(row('app'));
  const { candidates: [candidate] } = await command('preview');
  assert.equal(candidate.day, '2026-10-26');
  assert.equal(candidate.bodyName, 'Backyard pool');
  assert.deepEqual(candidate.readings.map(({ name, amount, keptSource }) => [name, amount, keptSource]), [
    ['pH', '7.40', 'Drip Drop'],
  ]);
  assert.deepEqual(candidate.dosages.map(({ amount, unit }) => [amount, unit]), [['1.0', 'Gallons']]);
  assert.deepEqual(db.records.get(row('import')), imported());

  assert.deepEqual(await command('remove', { tokens: [candidate.token] }), { readings: 1, dosages: 1 });
  assert.deepEqual(db.records.get(row('import')), {
    ...imported(), readings: [imported().readings[1]], dosages: [imported().dosages[1]],
  });
  assert.deepEqual(db.records.get(row('app')), nativeBefore);
  assert.deepEqual((await command('preview')).candidates, []);
  await assert.rejects(command('remove', { tokens: [candidate.token] }), { code: 'failed-precondition' });
});

test('preserves different pools, mapped chemicals, units, amounts, and imports without a usable report date', async () => {
  const { command } = fixture({
    [row('import')]: imported({
      readings: [reading(7.4, { bodyOfWaterId: 'spa' }), reading('7.5'), reading(7.4, { templateId: 'different-ph' })],
      dosages: [dosage(1, { UOM: 'lb' }), dosage(1, { UOM: '' })],
    }),
    [row('other-pool')]: imported({ bodyOfWaterId: 'spa' }),
    [row('other-site')]: imported({ serviceLocationId: 'elsewhere' }),
    [row('other-customer')]: imported({ customerId: 'someone-else' }),
    [row('fallback-date')]: imported({ migrationSource: { sourceStartTime: 'unknown' } }),
  });
  assert.deepEqual((await command('preview')).candidates, []);
});

test('avoids same-day visit ambiguity while finding reimports of the same timestamp', async () => {
  const { db, command } = fixture({
    [row('import-copy')]: imported({ migrationSource: { provider: 'Skimmer', fileName: 'Copy.xlsx' }, importedFrom: '' }),
    [row('later-visit')]: imported({ date: new Date('2026-10-27T04:00:00Z') }),
  });
  const { candidates } = await command('preview');
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].fileName, 'Copy.xlsx');
  assert.equal(candidates[0].readings[0].keptSource, 'Skimmer');
  assert.deepEqual(await command('remove', { tokens: [candidates[0].token] }), { readings: 2, dosages: 2 });
  assert.deepEqual(db.records.get(row('import')), imported());
  assert.deepEqual(db.records.get(row('import-copy')).observation, ['Imported service note']);
  assert.equal(db.records.get(row('later-visit')).readings.length, 2);
});

test('matches dosage quantities one-to-one and distinguishes dry ounces from fluid ounces', async () => {
  const { command } = fixture({
    [row('app')]: {
      serviceStopId: 'visit', bodyOfWaterId: 'pool', readings: [],
      dosages: [dosage(1, { UOM: 'fluid ounce' }), dosage(1, { UOM: 'oz' })],
    },
    [row('import')]: imported({
      readings: [], dosages: [dosage(1, { UOM: 'fl. oz.' }), dosage(1, { UOM: 'fl oz' }), dosage(2, { UOM: 'oz' })],
    }),
  });
  const { candidates: [candidate] } = await command('preview');
  assert.deepEqual(candidate.dosages.map(item => item.unit), ['fl. oz.']);
});

test('revalidates selected copies together and rejects a stale preview without changing other rows', async () => {
  const { db, command } = fixture({ [row('import-copy')]: imported() });
  const { candidates } = await command('preview');
  assert.equal(candidates.length, 2);
  db.beforeCommit = () => db.set(row('import-copy'), { readings: [reading(9)] }, { merge: true });
  await assert.rejects(command('remove', { tokens: candidates.map(candidate => candidate.token) }), { code: 'failed-precondition' });
  assert.deepEqual(db.records.get(row('import')), imported());
  assert.deepEqual(db.records.get(row('import-copy')).readings, [reading(9)]);
});

test('limits preview and mutation to authorized Murdock staff', async () => {
  const basePermissions = ['840', '10', '40', '50', '240'];
  const { db, command, cleanup } = fixture({
    [`users/staff/userAccess/${companyId}`]: { roleId: 'staff', roleName: 'Staff' },
    [`${company}/roles/staff`]: { name: 'Staff', permissionIdList: basePermissions },
  });
  await assert.rejects(cleanup({ data: { companyId, action: 'locations' } }), { code: 'unauthenticated' });
  await assert.rejects(command('preview', { companyId: 'some-other-company' }), { code: 'permission-denied' });
  assert.equal(db.readLog.length, 0);
  await assert.rejects(command('preview', {}, 'staff'), { code: 'permission-denied' });
  await assert.rejects(command('remove', { tokens: ['a'.repeat(40)] }, 'outsider'), { code: 'permission-denied' });
  db.set(`${company}/roles/staff`, { name: 'Staff', permissionIdList: [...basePermissions, '244'] });
  assert.equal((await command('preview', {}, 'staff')).candidates.length, 1);
  db.set('featureFlags/feature_flag_014', { enabled: true });
  db.set(`${company}/roles/staff`, { customerRegionTags: ['West'] }, { merge: true });
  assert.deepEqual(await command('locations', {}, 'staff'), { locations: [] });
  await assert.rejects(command('preview', {}, 'staff'), { code: 'permission-denied' });
  db.set(`${company}/customers/customer`, { tags: ['West'] }, { merge: true });
  assert.equal((await command('preview', {}, 'staff')).candidates.length, 1);
});
