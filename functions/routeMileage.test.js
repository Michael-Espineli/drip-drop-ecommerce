const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MemoryFirestore } = require('./testSupport/memoryFirestore');
const { createRouteMileage } = require('./routeMileage');

const company = 'companies/pool';
const routePath = company + '/activeRoutes/route';
const settingsPath = company + '/settings/companyWide';
const vehiclePath = company + '/vehicals/truck';
const serviceDate = new Date('2026-11-23T08:00:00Z');
const startedAt = new Date('2026-11-23T16:00:00Z');
const endedAt = new Date('2026-11-23T19:00:00Z');

function fixture(workerType, requireEmployeeRouteMileage, patch = {}) {
  const db = new MemoryFirestore({
    [company]: { ownerId: 'owner', timeZone: 'America/Los_Angeles' },
    [settingsPath]: { requireEmployeeRouteMileage },
    [company + '/companyUsers/member-record']: { userId: 'tech', workerType, status: 'Active' },
    [company + '/roles/scheduler']: { permissionIdList: ['210'] },
    'users/tech': { settings: { promptForRouteMileage: false } },
    'users/tech/userAccess/pool': { roleId: 'technician' },
    'users/other/userAccess/pool': { roleId: 'scheduler' },
    [routePath]: {
      techId: 'tech', status: 'In Progress', date: serviceDate, startTime: startedAt,
      finishedStops: 2, totalStops: 3, vehicalId: 'truck', ...patch,
    },
    [vehiclePath]: { miles: 5000 },
  });
  const command = createRouteMileage(db, () => endedAt);
  return {
    db,
    call: (action, fields = {}, uid = 'tech') => command({
      auth: { uid }, data: { action, companyId: 'pool', routeId: 'route', ...fields },
    }),
    read: (path = routePath) => db.records.get(path),
  };
}

test('contractors can finish without readings and add mileage without changing closeout', async () => {
  const f = fixture('Independent Contractor', true);
  await f.call('finish');
  const original = f.read();
  assert.deepEqual([original.endTime, original.durationSeconds, original.finishedStops], [endedAt, 10800, 2]);
  assert.equal(original.endMileage, undefined);
  assert.equal(f.read(vehiclePath).miles, 5000);
  await f.call('mileage', { startMileage: 5000, endMileage: 5025.4 });
  const updated = f.read();
  assert.equal(updated.distanceMiles, 25.4);
  assert.equal(updated.startMilage, 5000);
  assert.equal(updated.endMilage, 5025.4);
  assert.equal(updated.mileageStatus, 'Complete');
  for (const field of ['endTime', 'completedAt', 'completedDate', 'durationSeconds', 'finishedStops', 'status']) {
    assert.deepEqual(updated[field], original[field]);
  }
  assert.equal(f.read(vehiclePath).miles, 5025.4);
  await f.call('finish', { endMileage: 5000 });
  assert.equal(f.read().endMileage, 5025.4);
});

test('required employee closeout uses authoritative classification and both odometers', async () => {
  const f = fixture('Employee', true, { startMilage: 0 });
  for (const uid of ['tech', 'owner']) {
    await assert.rejects(f.call('finish', { workerType: 'Contractor' }, uid), /requires both/);
  }
  assert.equal(f.read().endTime, undefined);
  await f.call('finish', { endMileage: 0 });
  assert.deepEqual([f.read().endTime, f.read().startMileage, f.read().distanceMiles], [endedAt, 0, 0]);
});

test('an employee can start and finish without mileage when the company makes it optional', async () => {
  const f = fixture('Employee', false, { startTime: null, status: 'Did Not Start', finishedStops: 0 });
  await f.call('start');
  assert.equal(f.read().status, 'In Progress');
  await f.call('finish');
  assert.deepEqual([f.read().status, f.read().endTime, f.read().endMileage], ['Finished', endedAt, undefined]);
});

test('only the assigned technician or a route editor can save mileage and invalid readings are rejected', async () => {
  const f = fixture('Contractor', false, { startMileage: 5000 });
  await assert.rejects(f.call('mileage', { startMileage: 5001 }, 'other'), (error) => error.code === 'permission-denied');
  for (const endMileage of [-5, 4999, '', Infinity]) await assert.rejects(f.call('finish', { endMileage }), (error) => error.code === 'invalid-argument');
  assert.equal(f.read().endTime, undefined);
});

test('historical closeout uses the route day and late mileage cannot overwrite newer fleet history', async () => {
  const past = new Date('2026-11-20T08:00:00Z');
  const f = fixture('Contractor', false, { date: past, startTime: new Date('2026-11-20T16:00:00Z') });
  f.db.set(vehiclePath, { miles: 10000, lastRouteId: 'newer', lastRouteDate: serviceDate });
  await f.call('finish', { startMileage: 5000, endMileage: 10500 });
  assert.equal(f.read().endTime.toISOString(), '2026-11-21T07:59:59.000Z');
  assert.equal(f.read(vehiclePath).lastRouteId, 'newer');
  assert.equal(f.read(vehiclePath).miles, 10000);
});

test('a policy change during closeout is applied on the transaction retry', async () => {
  const f = fixture('Employee', false);
  f.db.beforeCommit = () => f.db.set(settingsPath, { requireEmployeeRouteMileage: true });
  await assert.rejects(f.call('finish'), /requires both/);
  assert.equal(f.read().endTime, undefined);
});
