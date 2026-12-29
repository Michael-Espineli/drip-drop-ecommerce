const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MemoryFirestore } = require('./testSupport/memoryFirestore');
const { createCompanyPayroll, payrollPeriod } = require('./companyPayroll');
const { createTechnicianTime } = require('./technicianTime');
const { createPayrollWorkflow } = require('./payrollWorkflow');
const { employeePayBasis } = require('./employeePayroll');

const root = 'companies/pool';
const at = value => new Date(value);
const baseDate = at('2026-11-16T15:00:00Z');
const hourly = { id: 'a', userId: 'a', userName: '=Alex', workerType: 'Employee' };
const piece = { id: 'b', userId: 'b', userName: 'Blair', workerType: 'Employee' };
const effectiveAt = at('2026-10-01T07:00:00Z');
const employeeHistory = [{ basis: 'hourly', effectiveAt }];
const employeeOverrides = { b: [{ basis: 'pieceRate', effectiveAt }] };
const timeZone = 'America/Los_Angeles';
const schedulePath = root + '/payrollSchedules/main';
const profile = { employeeHistory, employeeOverrides, timeZone };
const range = { startDay: '2026-11-09', endDay: '2026-11-16' };
const runId = range.startDay + '_' + range.endDay;
const defaultRate = { technicianId: 'a', payBasis: 'technicianHourly', rateType: 'hourly', amountCents: 3000, status: 'active' };

function fixture(extra = {}, initialDate = baseDate) {
  let clock = initialDate;
  const db = new MemoryFirestore({
    'featureFlags/feature_flag_023': { enabled: true },
    [root]: { ownerId: 'owner', timeZone },
    'users/a/userAccess/pool': { status: 'active' },
    'users/b/userAccess/pool': { status: 'active' },
    [root + '/companyUsers/a']: hourly,
    [root + '/companyUsers/b']: piece,
    [schedulePath]: profile,
    [root + '/technicianRates/hourly']: defaultRate,
    ...extra,
  });
  const payroll = createCompanyPayroll(db, () => clock);
  const time = createTechnicianTime(db, () => clock);
  return { db, payroll, time, setNow: value => { clock = at(value); },
    call: (action, data = {}, uid = 'owner') => payroll.command({ auth: { uid }, data: { companyId: 'pool', action, ...data } }),
    punch: (action, uid) => time.command({ auth: { uid }, data: { companyId: 'pool', action, requestId: action + clock.toISOString() } }),
  };
}
const earnings = db => [...db.records.entries()].filter(([path]) => path.startsWith(root + '/technicianPayLineItems/')).map(([, line]) => line);
const log = (uid, startTime, endTime) => ({ userId: uid, startTime: at(startTime), endTime: at(endTime), type: 'Working', current: false });

test('only flag 23 activates hourly shifts, and toggling preserves the basis of already recorded punches', async () => {
  const flag = 'featureFlags/feature_flag_023';
  const f = fixture({ [flag]: { enabled: false }, 'featureFlags/feature_flag_017': { enabled: true } });
  const withoutFlag = await f.punch('clockIn', 'a');
  assert.equal(f.db.records.get(root + '/shifts/' + withoutFlag.shiftId).employeePayBasis, null);
  assert.equal((await f.punch('status', 'a')).employeePayBasis, undefined);
  f.setNow('2026-11-16T16:00:00Z');
  await f.punch('clockOut', 'a');
  f.db.set(flag, { enabled: true });
  await f.time.reconcile('pool', 'workLogs', withoutFlag.shiftId);
  assert.deepEqual(earnings(f.db), []);

  const withFlag = await f.punch('clockIn', 'a');
  assert.equal(f.db.records.get(root + '/shifts/' + withFlag.shiftId).employeePayBasis, 'hourly');
  f.db.set(flag, { enabled: false });
  f.setNow('2026-11-16T17:00:00Z');
  await f.punch('clockOut', 'a');
  await f.time.reconcile('pool', 'workLogs', withFlag.shiftId);
  assert.deepEqual(earnings(f.db), []);
  assert.equal(f.db.records.get(root + '/workLogs/' + withFlag.logId).employeePayBasis, 'hourly');
  f.db.set(flag, { enabled: true });
  await assert.rejects(f.call('recheckShiftEarnings', { logId: withFlag.logId }, 'a'), { code: 'permission-denied' });
  await f.call('recheckShiftEarnings', { logId: withFlag.logId });
  assert.deepEqual(earnings(f.db).map(line => line.totalAmountCents), [3000]);
});

test('California hour categories use the full workweek, and the export excludes subcontractor pay', async () => {
  const f = fixture({ [schedulePath]: { ...profile, overtimePolicy: 'california', workweekStartDay: 1 } });
  for (const [day, hours] of [[9, 9], [10, 8], [11, 8], [12, 8], [13, 13], [14, 4], [15, 10]]) {
    const start = at(`2026-11-${String(day).padStart(2, '0')}T15:00:00Z`);
    f.setNow(start);
    await f.punch('clockIn', 'a');
    f.setNow(new Date(start.getTime() + hours * 3600000));
    const { closedShiftId } = await f.punch('clockOut', 'a');
    await f.time.reconcile('pool', 'workLogs', closedShiftId);
  }
  f.db.set(root + '/technicianPayLineItems/contractor', {
    technicianId: 'contractor', workerType: 'Contractor', completedDate: at('2026-11-14T18:00:00Z'),
    totalAmountCents: 92500, calculationStatus: 'calculated',
  });
  f.setNow(baseDate);
  const dates = { startDay: '2026-11-13', endDay: range.endDay };
  const { run: prepared } = await f.call('prepare', dates);
  const { run } = await f.call('view', { runId: prepared.id });
  assert.deepEqual(run.problems, []);
  assert.deepEqual(run.workers.map(worker => worker.id), ['a']);
  assert.deepEqual(run.workers[0].daily.map(day => [day.day, ...['regularMs', 'overtimeMs', 'doubleTimeMs'].map(key => day[key] / 3600000)]), [
    ['2026-11-13', 8, 4, 1], ['2026-11-14', 0, 4, 0], ['2026-11-15', 0, 8, 2],
  ]);
  await f.call('approve', { runId: run.id, fingerprint: run.fingerprint });
  const { csv } = await f.call('export', { runId: run.id });
  assert.match(csv, /"Regular hours","Overtime hours","Double overtime hours"/);
  assert.match(csv, /"2026-11-09",0,8,2/);
  assert.equal(f.db.records.get(root + '/technicianPayLineItems/contractor').exportBatchId, undefined);
});

test('employees can request a missed clock-out, and approval closes and reconciles it once', async () => {
  const f = fixture();
  f.setNow('2026-11-10T15:00:00Z');
  const { logId, shiftId } = await f.punch('clockIn', 'a');
  f.setNow(baseDate);
  const proposal = { logId, requestId: 'missed-clock-out', reason: 'Forgot to stop the clock',
    startMillis: +at('2026-11-10T15:00:00Z'), endMillis: +at('2026-11-10T21:00:00Z'), type: 'Working' };
  await assert.rejects(f.call('requestTimeCorrection', proposal, 'b'), { code: 'permission-denied' });
  const { correction } = await f.call('requestTimeCorrection', proposal, 'a');
  assert.equal(correction.original.endMillis, null);
  assert.equal(correction.status, 'pending');
  await f.call('prepare', range);
  const { run } = await f.call('view', { runId });
  assert.match(run.problems.join(' '), /pending time corrections/);
  const review = { logId, requestId: proposal.requestId, decision: 'approved', reason: 'Verified route closeout' };
  await assert.rejects(f.call('reviewTimeCorrection', review, 'a'), { code: 'permission-denied' });
  await f.call('reviewTimeCorrection', review);
  f.setNow('2026-11-16T16:00:00Z');
  const retry = await f.call('reviewTimeCorrection', review);
  assert.equal(retry.correction.decidedAtMillis, +baseDate);
  assert.equal((await f.punch('status', 'a')).shiftId, null);
  await f.time.reconcile('pool', 'workLogs', shiftId);
  const { run: refreshed } = await f.call('refresh', { runId });
  assert.equal(refreshed.totalCents, 18000);
  await f.call('approve', { runId, fingerprint: refreshed.fingerprint });
  await f.call('export', { runId });
  await assert.rejects(f.call('requestTimeCorrection', { ...proposal, requestId: 'late-edit' }, 'a'), { code: 'failed-precondition' });
});

test('only paid employee payroll accepts external results and employees see their own confirmation', async () => {
  const f = fixture({ [root + '/payrollRuns/' + runId]: {
    ...range, status: 'readyForExport', workers: [{ id: 'a', bases: ['hourly'], timeMs: 8 * 3600000 }],
  } });
  const input = { runId, workerId: 'a', revision: 0,
    amounts: { grossCents: 24000, withholdingCents: 3300, deductionsCents: 0, netCents: 20700, employerTaxesCents: 1900 } };
  await assert.rejects(f.call('recordEmployeeResults', input), { code: 'failed-precondition' });
  f.db.set(root + '/payrollRuns/' + runId, { status: 'paidExternally', paidDay: '2026-11-16' }, { merge: true });
  await assert.rejects(f.call('recordEmployeeResults', input, 'a'), { code: 'permission-denied' });
  await f.call('recordEmployeeResults', input);
  await f.call('recordEmployeeResults', input);
  await assert.rejects(f.call('recordEmployeeResults', { ...input, amounts: { ...input.amounts, employerTaxesCents: 2000 } }), { code: 'aborted' });
  const own = await f.call('ownResults', { year: 2026 }, 'a');
  assert.equal(own.results.length, 1);
  assert.equal(own.totals.withholdingCents, 3300);
  assert.equal(own.totals.timeMs, 8 * 3600000);
  assert.deepEqual((await f.call('ownResults', { year: 2026, workerId: 'a' }, 'b')).results, []);
});

test('calendar frequency uses company local time, preserves monthly anchors and handles daylight saving', () => {
  const weekly = payrollPeriod('2026-10-26', 'weekly', timeZone);
  assert.equal(weekly.endDay, '2026-11-02');
  assert.equal(weekly.due.toISOString(), '2026-11-02T14:00:00.000Z');
  assert.equal((weekly.end - weekly.start) / 3600000, 169);
  assert.equal(payrollPeriod('2026-11-02', 'biweekly', timeZone).endDay, '2026-11-16');
  assert.equal(payrollPeriod('2027-01-31', 'monthly', timeZone, 31).endDay, '2027-02-28');
  assert.equal(payrollPeriod('2027-02-28', 'monthly', timeZone, 31).endDay, '2027-03-31');
});

test('payroll settings are permission and flag gated, versioned and effective-dated', async () => {
  const f = fixture();
  await assert.rejects(f.call('load', {}, 'a'), { code: 'permission-denied' });
  const initial = await f.call('load');
  assert.equal(initial.settings.employeeDefault, 'hourly');
  const options = { revision: 0, mode: 'scheduledReview', frequency: 'biweekly', startDay: '2026-11-16',
    employeeDefault: 'pieceRate', employeeOverrides: { b: 'companyDefault' } };
  const saved = await f.call('save', options);
  assert.equal(saved.effectiveDay, '2026-11-17');
  const policy = f.db.records.get(schedulePath);
  assert.equal(employeePayBasis(policy, hourly, baseDate), 'hourly');
  assert.equal(employeePayBasis(policy, { ...hourly, workerType: { rawValue: 'Employee' } }, baseDate), 'hourly');
  assert.equal(employeePayBasis(policy, hourly, at('2026-11-17T08:00:00Z')), 'pieceRate');
  assert.equal(employeePayBasis(policy, { ...piece, workerType: 'Independent Contractor' }, baseDate), null);
  await assert.rejects(f.call('save', options), { code: 'aborted' });
  f.db.set('featureFlags/feature_flag_017', { enabled: true });
  f.db.set('featureFlags/feature_flag_023', { enabled: false });
  await assert.rejects(f.call('load'), { code: 'failed-precondition' });
  assert.equal(await f.payroll.runScheduled(), 0);
});

test('hourly employees earn by clock time across midnight, while piece-rate employees earn by visit and keep clock time', async () => {
  const f = fixture({
    [root + '/paySettings/main']: { payMode: 'hybrid', hourlyPaySource: 'activeRouteDuration', routePaySource: 'serviceStop' },
    [root + '/companyPayTypes/service']: { name: 'Visit', defaultRateType: 'flatPerStop' },
    [root + '/technicianRates/piece']: { technicianId: 'b', payTypeId: 'service', payBasis: 'serviceStop', rateType: 'flatPerStop', amountCents: 5000 },
    [root + '/serviceStops/a']: { techId: 'a', payTypeId: 'service', operationStatus: 'Finished', serviceDate: at('2026-11-10T00:00:00Z') },
    [root + '/serviceStops/b']: { techId: 'b', payTypeId: 'service', operationStatus: 'Finished', serviceDate: at('2026-11-10T19:00:00Z') },
    [root + '/activeRoutes/a']: { techId: 'a', status: 'Finished', startTime: at('2026-11-10T05:00:00Z'), endTime: at('2026-11-10T10:00:00Z') },
  });
  f.setNow('2026-11-10T07:30:00Z');
  await f.punch('clockIn', 'a');
  f.setNow('2026-11-10T08:30:00Z');
  await f.punch('break', 'a');
  f.setNow('2026-11-10T08:45:00Z');
  const hourlyShift = (await f.punch('clockOut', 'a')).closedShiftId;
  f.setNow('2026-11-10T18:00:00Z');
  assert.equal((await f.punch('status', 'b')).employeePayBasis, 'pieceRate');
  await f.punch('clockIn', 'b');
  f.setNow('2026-11-10T21:00:00Z');
  const pieceShift = (await f.punch('clockOut', 'b')).closedShiftId;
  await Promise.all([f.time.reconcile('pool', 'workLogs', hourlyShift), f.time.reconcile('pool', 'workLogs', pieceShift)]);
  await f.time.reconcile('pool', 'activeRoutes', 'a');
  const stops = createPayrollWorkflow(f.db);
  await stops.reconcileStop('pool', 'a');
  await stops.reconcileStop('pool', 'b');
  assert.deepEqual(earnings(f.db).map(line => [line.technicianId, line.employeePayBasis, line.totalAmountCents]).sort(),
    [['a', 'hourly', 1500], ['a', 'hourly', 2250], ['b', 'pieceRate', 5000]]);
  assert.equal(f.db.records.get(root + '/shifts/' + pieceShift).payrollTimeMinutes, 180);
  f.setNow(baseDate);
  await f.call('prepare', range);
  const { run } = await f.call('view', { runId });
  assert.deepEqual(run.problems, []);
  assert.deepEqual(run.workers[0].daily.map(day => [day.day, day.workedMs / 60000, day.paidBreakMs / 60000]), [
    ['2026-11-09', 30, 0], ['2026-11-10', 30, 15],
  ]);
  assert.equal(run.workers[1].daily[0].workedMs / 60000, 180);
  assert.equal(run.totalCents, 8750);
  assert.equal(run.status, 'reviewRequired');
});

test('scheduled review and automatic export create a period once and advance the cursor', async () => {
  for (const mode of ['scheduledReview', 'automatic']) {
    const period = payrollPeriod(range.startDay, 'weekly', timeZone);
    const f = fixture({ [schedulePath]: { ...profile, mode, frequency: 'weekly', startDay: range.startDay, nextStartDay: range.startDay, nextRunAt: period.due } });
    await Promise.all([f.payroll.runScheduled(), f.payroll.runScheduled()]);
    const { runs } = await f.call('load');
    assert.equal(runs.length, 1);
    assert.equal(runs[0].status, mode === 'automatic' ? 'readyForExport' : 'reviewRequired');
    assert.equal(f.db.records.get(schedulePath).nextStartDay, range.endDay);
    assert.equal(await f.payroll.runScheduled(), 0);
    if (mode === 'automatic') assert.match((await f.call('export', { runId })).csv, /Worker ID/);
    else await assert.rejects(f.call('export', { runId }), { code: 'failed-precondition' });
  }
});

test('a visit during an overnight shift respects the pay basis already captured at clock-in', async () => {
  const shiftStart = at('2026-11-10T07:30:00Z'), worked = at('2026-11-10T08:30:00Z');
  const f = fixture({
    [schedulePath]: { ...profile, employeeHistory: [...employeeHistory, { basis: 'pieceRate', effectiveAt: at('2026-11-10T08:00:00Z') }] },
    [root + '/shifts/active']: { techId: 'a', startTime: shiftStart, isCurrent: true, employeePayBasis: 'hourly' },
    [root + '/serviceStops/visit']: { techId: 'a', serviceDate: worked, startTime: worked, payTypeId: 'visit', operationStatus: 'Finished' },
    [root + '/companyPayTypes/visit']: { name: 'Visit', defaultRateType: 'flatPerStop' },
    [root + '/technicianRates/visit']: { technicianId: 'a', payTypeId: 'visit', payBasis: 'serviceStop', rateType: 'flatPerStop', amountCents: 4000 },
  });
  await createPayrollWorkflow(f.db).reconcileStop('pool', 'visit');
  assert.deepEqual(earnings(f.db), []);
  assert.equal(f.db.records.get(root + '/serviceStops/visit').employeePayBasis, 'hourly');
});

test('automatic processing holds incomplete employee time for review', async () => {
  const period = payrollPeriod(range.startDay, 'weekly', timeZone);
  const f = fixture({
    [schedulePath]: { ...profile, mode: 'automatic', frequency: 'weekly', startDay: range.startDay, nextStartDay: range.startDay, nextRunAt: period.due },
    [root + '/workLogs/open']: { ...log('a', '2026-11-10T20:00Z', '2026-11-10T22:00Z'), endTime: null, current: true },
    [root + '/workLogs/closed']: log('a', '2026-11-10T17:00Z', '2026-11-10T19:00Z'),
  });
  await f.payroll.runScheduled();
  const { run } = await f.call('view', { runId });
  assert.equal(run.status, 'needsReview');
  assert.equal(run.problems.length, 2);
  await assert.rejects(f.call('approve', { runId, fingerprint: run.fingerprint }), { code: 'failed-precondition' });
});

test('manual review rechecks gross sources and an export and confirmed payment are repeatable without duplicate ledger changes', async () => {
  const line = { technicianId: 'a', payrollSource: 'workLogs', employeePayBasis: 'hourly', quantity: 120, quantityUnit: 'minutes',
    completedDate: at('2026-11-10T18:00Z'), calculationStatus: 'calculated', totalAmountCents: 6000 };
  const path = root + '/technicianPayLineItems/wages';
  const f = fixture({ [path]: line, [root + '/workLogs/closed']: log('a', '2026-11-10T16:00Z', '2026-11-10T18:00Z') });
  const { run } = await f.call('prepare', range);
  await assert.rejects(f.call('prepare', { startDay: '2026-11-10', endDay: '2026-11-13' }), { code: 'already-exists' });
  f.db.set(path, { totalAmountCents: 6200 }, { merge: true });
  await assert.rejects(f.call('approve', { runId, fingerprint: run.fingerprint }), { code: 'failed-precondition' });
  const refreshed = await f.call('refresh', { runId });
  await f.call('approve', { runId, fingerprint: refreshed.run.fingerprint });
  await assert.rejects(f.call('recordPayment', { runId, reference: 'external-1' }), { code: 'failed-precondition' });
  const exports = await Promise.all([f.call('export', { runId }), f.call('export', { runId })]);
  assert.equal(exports[0].csv, exports[1].csv);
  assert.match(exports[0].csv, /"'=Alex".+120,0,0,6200,0,0,0/);
  assert.equal(f.db.records.get(path).exportBatchId, 'payrollRun_' + runId);
  assert.equal(f.db.records.get(path).paidAt, undefined);
  const payment = { runId, reference: 'external-1', paidDay: '2026-11-15' };
  await Promise.all([f.call('recordPayment', payment), f.call('recordPayment', payment)]);
  assert.equal(f.db.records.get(path).calculationStatus, 'paid');
  assert.equal(f.db.records.get(path).paymentReference, 'external-1');
  assert.equal(f.db.records.get(path).paidAt.toISOString(), '2026-11-15T08:00:00.000Z');
  assert.equal((await f.call('view', { runId })).run.status, 'paidExternally');
  await assert.rejects(f.call('recordPayment', { runId, reference: 'external-2' }), { code: 'already-exists' });
});

test('payroll history pages older reports without missing or repeating a period', async () => {
  const periods = Object.fromEntries(Array.from({ length: 33 }, (_, index) => {
    const endDay = new Date(Date.UTC(2025, 0, 1 + 7 * index)).toISOString().slice(0, 10);
    return [root + '/payrollRuns/run-' + index, { endDay, status: 'paidExternally', workers: [] }];
  }));
  const f = fixture(periods);
  const latest = await f.call('load');
  assert.equal(latest.runs.length, 30);
  const older = await f.call('olderPeriods', { before: latest.nextPeriodCursor });
  assert.equal(older.runs.length, 3);
  assert.equal(older.nextPeriodCursor, null);
  assert.equal(new Set([...latest.runs, ...older.runs].map(run => run.id)).size, 33);
});
