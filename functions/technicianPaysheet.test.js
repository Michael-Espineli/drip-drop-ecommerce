const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MemoryFirestore } = require('./testSupport/memoryFirestore');
const { createTechnicianPaysheet } = require('./technicianPaysheet');
const c = 'companies/north', p = c + '/technicianPayLineItems/', at = new Date('2026-11-05T20:00:00Z');
const stop = (extra = {}) => ({ techId: 'tech', customerName: 'Jones', type: 'Weekly service', serviceDate: at, completedAt: at, operationStatus: 'Finished', ...extra });
const line = (extra = {}) => ({ technicianId: 'tech', totalAmountCents: 5000, rateAmountCents: 5000, quantity: 1, quantityUnit: 'each', calculationStatus: 'calculated', completedDate: at, payTypeName: 'Weekly service', serviceStopId: 'one', source: 'serviceStop', rateType: 'flatPerStop', ...extra });
const req = (data = {}, uid = 'tech') => ({ auth: uid ? { uid } : null, data: { companyId: 'north', ...data } });
const fixture = (extra = {}) => {
  const db = new MemoryFirestore({ [c]: { name: 'North Pools', ownerId: 'owner', timeZone: 'America/Los_Angeles' }, 'users/tech/userAccess/north': { status: 'Active' }, [c + '/companyUsers/tech']: { userId: 'tech', userName: 'Alex' }, ...extra });
  return { db, read: createTechnicianPaysheet(db, () => at) };
};
test('last 30 company calendar days include today and work through its end, across DST', async () => {
  const { read } = fixture({ [p + 'start']: line({ completedDate: new Date('2026-10-07T07:00:00Z') }), [p + 'end']: line({ completedDate: new Date('2026-11-06T07:59:59Z') }), [p + 'too-old']: line({ completedDate: new Date('2026-10-07T06:59:59Z') }), [p + 'tomorrow']: line({ completedDate: new Date('2026-11-06T08:00:00Z') }) });
  const result = await read(req({ mode: 'summary' }));
  assert.equal(result.startDateKey, '2026-10-07'); assert.equal(result.endDateKey, '2026-11-05');
  assert.equal(result.summary.earnedCents, 10000); assert.equal(result.summary.olderUnpaidCents, 5000);
});
test('work history uses the snapshot period and reads operational work independently of payroll', async () => {
  const first = new Date('2026-10-07T07:00:00Z');
  const { db, read } = fixture({
    [p + 'broken']: line({ totalAmountCents: 'invalid' }),
    [c + '/serviceStops/first']: stop({ serviceDate: new Date(first - 86400000), completedAt: first, activeRouteId: 'older' }),
    [c + '/activeRoutes/older']: { techId: 'tech', name: 'Carryover route', date: new Date(first - 86400000), status: 'Finished' },
    [c + '/serviceStops/route-stop']: stop(),
    [c + '/serviceStops/unrouted']: stop({ techId: '', technicianId: 'tech', activeRouteId: 'private' }),
    [c + '/serviceStops/reopened']: stop({ operationStatus: 'In Progress' }),
    [c + '/serviceStops/skipped']: stop({ operationStatus: 'Skipped' }),
    [c + '/serviceStops/tomorrow']: stop({ completedAt: new Date('2026-11-06T08:00:00Z') }),
    [c + '/serviceStops/private']: stop({ techId: 'other' }),
    [c + '/activeRoutes/weekly']: { techId: 'tech', name: 'Weekly route', date: at, status: 'In Progress', serviceStopsIds: ['route-stop'] },
    [c + '/activeRoutes/completed']: { techId: 'tech', name: 'Equipment route', date: at, status: 'Finished' },
    [c + '/activeRoutes/future']: { techId: 'tech', name: 'Planned route', date: at, status: 'Did Not Start' },
    [c + '/activeRoutes/private']: { techId: 'other', name: 'Private route', date: at, status: 'Finished' },
  });
  const before = JSON.stringify([...db.records]);
  const result = await read(req({ mode: 'workHistory', timeZone: 'UTC' }));
  assert.equal(result.mode, 'workHistory');
  assert.equal(result.startDateKey, '2026-10-07');
  assert.equal(result.endDateKey, '2026-11-05');
  assert.deepEqual(result.days.map(day => [day.id, day.routes.map(route => [route.routeId, route.stops.map(stop => stop.id)])]), [
    ['2026-11-05', [['completed', []], ['weekly', ['route-stop']], [null, ['unrouted']]]],
    ['2026-10-07', [['older', ['first']]]],
  ]);
  assert.ok(!db.readLog.some(log => /technicianPay(LineItems|Statements)|technicianRates/.test(log.path)));
  assert.equal(JSON.stringify([...db.records]), before);
  assert.deepEqual((await read(req({ mode: 'workHistory', startDateKey: '2026-11-05', endDateKey: '2026-11-05' }))).days,
    result.days.slice(0, 1));
  await assert.rejects(read(req({ mode: 'workHistory', technicianId: 'other' })), /only view your own/);
});
test('personal and company work comparisons use only the saved technician and exact statement bounds', async () => {
  const startDate = new Date('2026-08-03T19:00:00Z'), endDate = new Date('2026-08-06T22:15:00Z');
  const statement = { technicianId: 'tech', status: 'paid', startDate, endDate };
  const statementPath = `${c}/technicianPayStatements`;
  const { db, read } = fixture({
    [`${statementPath}/august`]: statement,
    [`${statementPath}/other`]: { ...statement, technicianId: 'other' },
    ['companies/south/technicianPayStatements/foreign']: statement,
    [`${c}/roles/reader`]: { permissionIdList: ['420'] },
    'users/payreader/userAccess/north': { roleId: 'reader', status: 'Active' },
    'users/revoked/userAccess/north': { roleId: 'reader', status: 'Revoked' },
    [`${c}/serviceStops/first`]: stop({ completedAt: startDate }),
    [`${c}/serviceStops/last`]: stop({ completedAt: endDate, customerName: 'Completed without pay' }),
    [`${c}/serviceStops/early`]: stop({ completedAt: new Date(startDate.getTime() - 1) }),
    [`${c}/serviceStops/late`]: stop({ completedAt: new Date(endDate.getTime() + 1) }),
    [`${c}/serviceStops/other`]: stop({ techId: 'other', completedAt: startDate }),
    ['companies/south/serviceStops/foreign']: stop({ completedAt: startDate }),
  });
  const options = { mode: 'workHistory', statementId: 'august', startDateKey: '2026-11-05', endDateKey: '2026-11-05' };
  const personal = await read(req(options));
  const company = await read(req({ ...options, audience: 'payroll', technicianId: 'other' }, 'payreader'));
  assert.equal(personal.statementId, 'august');
  assert.equal(personal.startDateKey, '2026-08-03');
  assert.equal(personal.endDateKey, '2026-08-06');
  assert.deepEqual(personal.days, company.days);
  assert.deepEqual(company.days.flatMap(day => day.routes.flatMap(route => route.stops.map(stop => stop.id))), ['last', 'first']);
  assert.ok(!db.readLog.some(log => /technicianPayLineItems|technicianRates/.test(log.path)));
  await assert.rejects(read(req({ ...options, statementId: 'other' })), { code: 'not-found' });
  await assert.rejects(read(req({ ...options, audience: 'payroll', statementId: 'foreign' }, 'payreader')), { code: 'not-found' });
  await assert.rejects(read(req({ ...options, audience: 'payroll' })), { code: 'permission-denied' });
  await assert.rejects(read(req({ ...options, audience: 'payroll' }, 'revoked')), { code: 'permission-denied' });
});
test('preview work history uses the supplied preview instants and requires Manage Payroll', async () => {
  const { read } = fixture({
    [`${c}/roles/reader`]: { permissionIdList: ['420'] },
    [`${c}/roles/manager`]: { permissionIdList: ['424'] },
    'users/payreader/userAccess/north': { roleId: 'reader' },
    'users/paymanager/userAccess/north': { roleId: 'manager' },
    [`${c}/serviceStops/include`]: stop({ completedAt: at }),
    [`${c}/serviceStops/exclude`]: stop({ completedAt: new Date(at.getTime() + 1) }),
  });
  const options = { mode: 'workHistory', audience: 'payroll', technicianId: 'tech', startDateMillis: at.getTime(), endDateExclusiveMillis: at.getTime() + 1 };
  const history = await read(req(options, 'paymanager'));
  assert.equal(history.startDateMillis, options.startDateMillis);
  assert.equal(history.endDateExclusiveMillis, options.endDateExclusiveMillis);
  assert.deepEqual(history.days[0].routes[0].stops.map(stop => stop.id), ['include']);
  await assert.rejects(read(req(options, 'payreader')), { code: 'permission-denied' });
  await assert.rejects(read(req({ ...options, endDateExclusiveMillis: options.startDateMillis }, 'paymanager')), { code: 'invalid-argument' });
});
test('own-only access ignores management privileges and never returns another technician or company', async () => {
  const { db, read } = fixture({ [p + 'own']: line(), [p + 'other']: line({ technicianId: 'someone' }), 'companies/other/technicianPayLineItems/private': line(), [c + '/serviceStops/one']: stop(), [c + '/serviceStops/one/tasks/other']: { status: 'Finished', workerId: 'someone', completedAt: at, name: 'PRIVATE' }, 'companies/other/serviceStops/one/tasks/mine': { status: 'Finished', workerId: 'tech', completedAt: at, name: 'OTHER COMPANY' } });
  const before = JSON.stringify([...db.records]); const result = await read(req());
  assert.equal(result.lineItems.length, 1); assert.ok(!JSON.stringify(result).includes('PRIVATE')); assert.ok(!JSON.stringify(result).includes('OTHER COMPANY'));
  assert.equal(JSON.stringify([...db.records]), before, 'read-only query writes nothing');
  await assert.rejects(read(req({ technicianId: 'someone' }, 'owner')), /only view your own/);
  await assert.rejects(read(req({}, null)), /Sign in/);
});
test('inactive access and absent membership fail without financial queries', async () => {
  const { db, read } = fixture({ 'users/tech/userAccess/north': { status: 'Revoked' } });
  await assert.rejects(read(req()), /Active company access/);
  assert.ok(!db.readLog.some(log => log.path.includes('technicianPayLineItems')));
});
test('tasks remain visible without payroll gaps and missing visit pay is flagged', async () => {
  const { read } = fixture({ [c + '/serviceStops/one']: stop(), [p + 'base']: line(), [p + 'zero']: line({ totalAmountCents: 0 }),
    [c + '/serviceStops/one/tasks/included']: { status: 'Finished', name: 'Water test', payrollMode: 'included' },
    [c + '/serviceStops/one/tasks/missing']: { status: 'Finished', name: 'Filter clean', payrollMode: 'custom', manualPayOverrideCents: 2500 },
    [c + '/serviceStops/two']: stop({ customerName: 'Missing stop' }),
  });
  const result = await read(req()), stops = result.days[0].routes[0].stops;
  assert.equal(result.lineItems.length, 1); assert.equal(result.summary.earnedCents, 5000); assert.equal(result.summary.reviewCount, 1);
  assert.equal(result.summary.completedStops, 2); assert.equal(result.summary.completedTasks, 2);
  assert.equal(stops.find(s => s.id === 'one').tasks.find(t => t.id === 'included').coverageLabel, 'Completed task');
  assert.equal(stops.find(s => s.id === 'one').tasks.find(t => t.id === 'missing').coverageLabel, 'Completed task');
});
test('zero custom pay and unpaid work are explained without creating earnings; missing rates stay pending', async () => {
  const { read } = fixture({ [c + '/serviceStops/one']: stop({ payrollMode: 'custom', manualPayOverrideCents: 0 }),
    [c + '/serviceStops/one/tasks/unpaid']: { status: 'Finished', payrollMode: 'unpaid', name: 'No extra' },
    [p + 'review']: line({ serviceStopId: 'two', calculationStatus: 'needsReview', totalAmountCents: 0 }), [c + '/serviceStops/two']: stop() });
  const result = await read(req());
  assert.equal(result.summary.reviewCount, 1); assert.equal(result.summary.earnedCents, 0);
  assert.equal(result.days[0].routes[0].stops.find(s => s.id === 'one').coverageLabel, 'No additional pay');
  assert.equal(result.lineItems[0].needsReview, true);
});
test('preserves route order, separates off-route work, and does not count linked task copies twice', async () => {
  const { read } = fixture({ [c + '/activeRoutes/r']: { techId: 'tech', name: 'Thursday route', date: at, order: [{ serviceStopId: 'two', order: 1 }, { serviceStopId: 'one', order: 2 }] },
    [c + '/serviceStops/one']: stop({ jobId: 'job' }), [c + '/serviceStops/two']: stop({ payrollMode: 'unpaid' }),
    [c + '/serviceStops/one/tasks/a']: { status: 'Finished', workerId: 'tech', completedAt: at, jobTaskId: 'task', name: 'Repair' },
    [c + '/serviceStops/one/tasks/b']: { status: 'Finished', workerId: 'tech', completedAt: at, jobTaskId: 'task', name: 'Repair duplicate' },
    [c + '/workOrders/job/tasks/task']: { status: 'Finished', workerId: 'tech', completedAt: at, name: 'Canonical repair' },
    [c + '/workOrders/solo/tasks/solo']: { status: 'Finished', workerId: 'tech', completedAt: at, name: 'Unscheduled repair', payrollMode: 'unpaid' },
    [p + 'task']: line({ serviceStopTaskId: 'a', jobId: 'job', jobTaskId: 'task', source: 'serviceStopTask' }), [p + 'base']: line(),
  });
  const result = await read(req()), routes = result.days[0].routes;
  assert.deepEqual(routes.find(r => r.id === 'r').stops.map(s => s.id), ['two', 'one']);
  assert.equal(routes.find(r => r.id === 'r').totalCents, 10000); assert.equal(result.summary.completedTasks, 2);
  assert.equal(routes.find(r => r.id === 'outside-route').stops[0].title, 'Unscheduled repair');
});
test('paid statement links and legacy line lists carry payment reference without treating approved as paid', async () => {
  const { read } = fixture({ [p + 'legacy']: line({ calculationStatus: 'approved' }), [p + 'unpaid']: line({ payStatementId: 'approved' }), [p + 'negative']: line({ totalAmountCents: -500, source: 'manualAdjustment', payrollSource: 'payCorrection' }),
    [c + '/technicianPayStatements/paid']: { technicianId: 'tech', status: 'paid', lineItemIds: ['legacy'], subtotalCents: 5000, totalCents: 5000, startDate: at, endDate: at, paidAt: at, paymentReference: 'ACH-123' },
    [c + '/technicianPayStatements/approved']: { technicianId: 'tech', status: 'approved', lineItemIds: ['unpaid'], subtotalCents: 5000, totalCents: 5000, startDate: at, endDate: at },
  });
  const result = await read(req());
  assert.equal(result.summary.earnedCents, 9500); assert.equal(result.summary.recordedPaidCents, 5000); assert.equal(result.summary.remainingCents, 4500);
  assert.equal(result.lineItems.find(l => l.id === 'legacy').paymentReference, 'ACH-123');
});
test('saved statements return the location calculation note and a separate premium line', async () => {
  const { read } = fixture({
    [p + 'fixed']: line({ calculationStatus: 'paid', totalAmountCents: 2000, locationPayAdjustment: { mode: 'fixed' },
      notes: 'Location fixed pay applied. Normal pay $21.00. Stop pay $20.00.' }),
    [p + 'ordinary']: line({ calculationStatus: 'paid', serviceStopId: 'two', totalAmountCents: 1300 }),
    [p + 'extra']: line({ calculationStatus: 'paid', serviceStopId: 'two', totalAmountCents: 500, payrollSource: 'locationPremium',
      payTypeName: 'Location premium', locationPayAdjustment: { mode: 'extra' }, notes: 'Location premium added $5.00 per stop. Heavy cleanup.' }),
    [c + '/technicianPayStatements/location-pay']: { technicianId: 'tech', status: 'paid', lineItemIds: ['fixed', 'ordinary', 'extra'],
      subtotalCents: 3800, totalCents: 3800, startDate: at, endDate: at, paidAt: at },
  });
  const result = await read(req({ statementId: 'location-pay' }));
  assert.equal(result.statement.totalCents, 3800);
  assert.equal(result.lineItems.length, 3);
  assert.match(result.lineItems.find(line => line.id === 'fixed').rateDescription, /Normal pay \$21\.00\. Stop pay \$20\.00/);
  assert.deepEqual(result.lineItems.filter(line => line.title === 'Location premium').map(line => [line.totalAmountCents, line.rateDescription]),
    [[500, 'Location premium added $5.00 per stop. Heavy cleanup.']]);
});
test('saved statements keep authoritative totals and load older legacy items, reporting missing and foreign IDs', async () => {
  const { read } = fixture({ [p + 'old']: line({ completedDate: new Date('2020-01-01'), statementLineDateKey: '2020-01-03', totalAmountCents: 3000 }), [p + 'other']: line({ technicianId: 'someone' }),
    [c + '/technicianPayStatements/s']: { technicianId: 'tech', status: 'paid', lineItemIds: ['old', 'missing', 'other'], subtotalCents: 7000, adjustmentCents: -1000, totalCents: 6000, startDate: new Date('2020-01-01'), endDate: new Date('2020-01-31'), paidAt: at },
    [c + '/technicianPayStatements/private']: { technicianId: 'someone', status: 'paid', totalCents: 999999 },
  });
  const result = await read(req({ statementId: 's' }));
  assert.equal(result.statement.totalCents, 6000); assert.equal(result.missingCount, 2); assert.equal(result.lineItems.length, 1); assert.equal(result.lineItems[0].isPaid, true);
  assert.equal(result.lineItems[0].statementLineDateKey, '2020-01-03');
  await assert.rejects(read(req({ statementId: 'private' })), /unavailable/);
});
test('independently assigned task on another technician’s stop exposes only the current technician’s task', async () => {
  const { read } = fixture({ [c + '/serviceStops/shared']: stop({ techId: 'other' }), [c + '/serviceStops/shared/tasks/mine']: { workerId: 'tech', completedAt: at, status: 'Finished', name: 'My repair', payrollMode: 'unpaid' }, [c + '/serviceStops/shared/tasks/private']: { workerId: 'other', status: 'Finished', completedAt: at, name: 'PRIVATE TASK' } });
  const result = await read(req());
  assert.ok(JSON.stringify(result).includes('My repair')); assert.ok(!JSON.stringify(result).includes('PRIVATE TASK'));
  assert.equal(result.summary.completedStops, 0); assert.equal(result.summary.completedTasks, 1);
});
test('invalid ranges and invalid stored amounts fail visibly rather than presenting a zero balance', async () => {
  const { read } = fixture({ [p + 'bad']: line({ totalAmountCents: 'invalid' }) });
  await assert.rejects(read(req({ startDateKey: '2026-01-01' })), /at most 93/);
  await assert.rejects(read(req({ startDateKey: '2026-11-06', endDateKey: '2026-11-05' })), /Choose/);
  await assert.rejects(read(req({ mode: 'summary' })), /amount needs management review/);
});
test('statement adjustments stay whole on the ending date and reconcile live earned, paid and older balances', async () => {
  const { read } = fixture({ [p + 'work']: line({ payStatementId: 'paid' }),
    [c + '/technicianPayStatements/paid']: { technicianId: 'tech', status: 'paid', lineItemIds: ['work'], subtotalCents: 5000, adjustmentCents: -500, totalCents: 4500, startDate: at, endDate: at, paidAt: at },
    [c + '/technicianPayStatements/older']: { technicianId: 'tech', status: 'approved', lineItemIds: [], subtotalCents: 0, adjustmentCents: 250, totalCents: 250, startDate: new Date('2026-09-01'), endDate: new Date('2026-09-15') },
  });
  const result = await read(req());
  assert.equal(result.summary.earnedCents, 4500); assert.equal(result.summary.recordedPaidCents, 4500); assert.equal(result.summary.remainingCents, 0); assert.equal(result.summary.olderUnpaidCents, 250);
  assert.equal(result.earnings.find(v => v.label === 'Statement adjustments').amountCents, -500);
});
test('date validation enforces 93 calendar days exactly and rejects malformed end dates', async () => {
  const { read } = fixture();
  const okay = await read(req({ mode: 'summary', startDateKey: '2026-08-05', endDateKey: '2026-11-05' }));
  assert.equal(okay.startDateKey, '2026-08-05');
  await assert.rejects(read(req({ startDateKey: '2026-08-04', endDateKey: '2026-11-05' })), /at most 93/);
  await assert.rejects(read(req({ endDateKey: 'invalid' })), /calendar date/);
});
test('a legacy statement without retrievable work does not claim a complete zero-dollar breakdown', async () => {
  const { read } = fixture({ [c + '/technicianPayStatements/legacy']: { technicianId: 'tech', status: 'paid', startDate: at, endDate: at, subtotalCents: 5000, totalCents: 5000, lineItemIds: [] } });
  const result = await read(req({ statementId: 'legacy' }));
  assert.equal(result.statement.totalCents, 5000); assert.match(result.detailWarning, /does not match/); assert.equal(result.summary.earnedCents, 0);
});
