const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MemoryFirestore } = require('./testSupport/memoryFirestore');
const { createRouteMileage } = require('./routeMileage');

const company = 'companies/pool';
const routePath = company + '/activeRoutes/route';
const settingsPath = company + '/settings/companyWide';
const vehiclePath = company + '/vehicals/truck';
const memberPath = company + '/companyUsers/member-record';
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

test('route activity records each working and break interval exactly once and closes the final log with mileage', async () => {
  const f = fixture('Employee', true, { startTime: null, status: 'Did Not Start' });
  let clock = startedAt;
  const command = createRouteMileage(f.db, () => clock);
  const action = (action, fields = {}, uid = 'tech') => command({
    auth: { uid }, data: { action, companyId: 'pool', routeId: 'route', recordRouteActivity: true, ...fields },
  });
  await action('start', { startMileage: 5000 });
  const workingLog = f.read().activeRouteLogId;
  await action('start', { startMileage: 5000 });
  assert.equal(f.read().activeRouteLogId, workingLog);
  clock = new Date('2026-11-23T17:00:00Z');
  await assert.rejects(action('pause', {}, 'owner'), { code: 'permission-denied' });
  await action('pause');
  const breakLog = f.read().activeRouteLogId;
  await action('pause');
  assert.equal(f.read().activeRouteLogId, breakLog);
  clock = new Date('2026-11-23T17:15:00Z');
  await action('resume');
  clock = endedAt;
  await assert.rejects(action('finish'), { code: 'failed-precondition' });
  assert.equal(f.read(company + '/activeRouteLogs/' + f.read().activeRouteLogId).current, true);
  await action('finish', { endMileage: 5025 });
  await action('finish');
  const logs = [...f.db.records].filter(([path]) => path.startsWith(company + '/activeRouteLogs/'))
    .map(([, log]) => [log.type, log.startTime.toISOString(), log.endTime.toISOString(), log.current]);
  assert.deepEqual(logs, [
    ['Working', '2026-11-23T16:00:00.000Z', '2026-11-23T17:00:00.000Z', false],
    ['On Break', '2026-11-23T17:00:00.000Z', '2026-11-23T17:15:00.000Z', false],
    ['Working', '2026-11-23T17:15:00.000Z', '2026-11-23T19:00:00.000Z', false],
  ]);
  assert.equal(f.read().activeRouteLogId, null);
  assert.equal(f.read(vehiclePath).miles, 5025);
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

test('fleet selection carries the previous odometer and a vehicle can be saved without readings', async () => {
  const f = fixture('Employee', false, { vehicalId: '', startTime: null, status: 'Did Not Start' });
  f.db.set(vehiclePath, { nickName: 'Van 1', miles: 0 });
  f.db.set(company + '/vehicals/retired', { nickName: 'Old Truck', miles: 900, status: 'Retired' });
  const options = await f.call('vehicles');
  assert.deepEqual(options.options, [{ selection: 'fleet:truck', label: 'Van 1', previousMileage: 0 }]);
  await assert.rejects(f.call('start', { vehicleSelection: 'fleet:retired' }), /no longer available/);
  const { route } = await f.call('start', { vehicleSelection: 'fleet:truck' });
  assert.equal(route.vehicleLabel, 'Van 1');
  assert.equal(f.read().startMileage, undefined);
  const cleared = await f.call('mileage', { vehicleSelection: 'none' });
  assert.equal(cleared.route.vehicalId, '');
  await f.call('finish', { vehicleSelection: 'fleet:truck', startMileage: 0, endMileage: 18.5 });
  assert.equal(f.read(vehiclePath).miles, 18.5);
});

test('self-service personal vehicle creation leaves access policy intact', async () => {
  const f = fixture('Employee', false, { vehicalId: '' });
  const vehicle = { nickName: 'My Truck', plate: ' abc123 ', miles: 125 };
  assert.equal((await f.call('savePersonalVehicle', { personalVehicle: vehicle, routeVehicleAccess: 'both' })).personalVehicle.plate, 'ABC123');
  assert.equal(f.read(memberPath).routeVehicleAccess, undefined);
  assert.equal(f.read(memberPath).allowPersonalVehicle, undefined);
  await assert.rejects(f.call('mileage', { vehicleSelection: 'personal' }), /Company settings/);
  f.db.set(memberPath, { routeVehicleAccess: 'personal' }, { merge: true });
  const choices = await f.call('vehicles');
  assert.equal(choices.canEditPersonalVehicle, true);
  assert.deepEqual(choices.options, [{ selection: 'personal', label: 'My Truck (ABC123)', previousMileage: 125 }]);
  await assert.rejects(f.call('finish', { vehicleSelection: 'fleet:truck' }), /Company settings/);
  await f.call('finish', { vehicleSelection: 'personal', startMileage: 125, endMileage: 150 });
  assert.equal(f.read().personalVehicleOwnerId, 'tech');
  assert.equal(f.read().vehicalId, '');
  assert.equal(f.read().personalVehicle.miles, 150);
  assert.equal(f.read(memberPath).personalVehicle.miles, 150);
  assert.equal(f.read(memberPath).personalVehicle.lastRouteId, 'route');
  assert.equal(f.read(vehiclePath).miles, 5000);
});

test('historical personal mileage preserves newer readings and cannot overwrite a replacement vehicle', async () => {
  const f = fixture('Contractor', false, { vehicalId: '', endTime: endedAt, status: 'Finished' });
  const personal = { nickName: 'Original', plate: 'A1', miles: 150 };
  f.db.set(memberPath, { allowPersonalVehicle: true, personalVehicle: {
    ...personal, lastRouteId: 'newer', lastRouteDate: new Date('2026-11-24T08:00:00Z'),
  } }, { merge: true });
  assert.equal((await f.call('vehicles')).options.find(o => o.selection === 'personal').previousMileage, null);
  await f.call('mileage', { vehicleSelection: 'personal', startMileage: 140, endMileage: 175 });
  assert.equal(f.read().personalVehicle.miles, 175);
  assert.equal(f.read(memberPath).personalVehicle.miles, 150);
  await f.call('savePersonalVehicle', { personalVehicle: { nickName: 'Replacement', plate: 'A2' } });
  await f.call('mileage', { endMileage: 180 });
  assert.equal(f.read(memberPath).personalVehicle.plate, 'A2');
  assert.equal(f.read(memberPath).personalVehicle.miles, undefined);
  await assert.rejects(f.call('mileage', { vehicleSelection: 'fleet:truck' }), /already has mileage/);
});

test('vehicle access is rechecked if settings change during a save', async () => {
  const f = fixture('Employee', false, { vehicalId: '' });
  f.db.set(memberPath, { routeVehicleAccess: 'both', personalVehicle: { nickName: 'My Car' } }, { merge: true });
  assert.deepEqual((await f.call('vehicles')).options.map(o => o.selection), ['fleet:truck', 'personal']);
  await assert.rejects(f.call('vehicles', {}, 'other'), (error) => error.code === 'permission-denied');
  f.db.beforeCommit = () => f.db.set(memberPath, { routeVehicleAccess: 'company' }, { merge: true });
  await assert.rejects(f.call('finish', { vehicleSelection: 'personal', endMileage: 10 }), /Company settings/);
  assert.equal(f.read().endTime, undefined);
});

test('an earlier same-day closeout supplies the next starting reading without allowing older mileage to overwrite it', async () => {
  const f = fixture('Employee', false);
  const earlier = new Date('2026-11-23T15:30:00Z');
  f.db.set(vehiclePath, { miles: 100, lastRouteId: 'earlier', lastRouteDate: serviceDate, lastRouteEndTime: earlier });
  assert.equal((await f.call('vehicles')).options[0].previousMileage, 100);
  await f.call('finish', { startMileage: 100, endMileage: 122 });
  f.db.set(company + '/activeRoutes/earlier', {
    techId: 'tech', vehicalId: 'truck', date: serviceDate, endTime: earlier, startMileage: 90,
  });
  await f.call('mileage', { routeId: 'earlier', endMileage: 135 });
  assert.equal(f.read(vehiclePath).lastRouteId, 'route');
  assert.equal(f.read(vehiclePath).miles, 122);
});
