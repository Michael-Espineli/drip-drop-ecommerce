const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const admin = require('firebase-admin');
const { createCompanyPayroll } = require('./companyPayroll');
const { createTechnicianTime } = require('./technicianTime');

const host = process.env.FIRESTORE_EMULATOR_HOST;
if (host && !/^127\.0\.0\.1:\d+$/.test(host)) throw new Error('Use an isolated localhost emulator.');
const app = host ? admin.initializeApp({ projectId: 'demo-employee-payroll' }, 'employee-payroll') : null;
after(async () => { if (app) await app.delete(); });

test('Firestore schedules a report and settles a multi-page export once', { skip: !app }, async () => {
  const db = app.firestore(), now = () => new Date('2026-11-16T14:10:00Z');
  const company = db.collection('companies').doc('employee-payroll-' + Date.now());
  await db.collection('featureFlags').doc('feature_flag_023').set({ enabled: true });
  await company.set({ ownerId: 'owner', timeZone: 'America/Los_Angeles' });
  const batch = db.batch(), ledger = company.collection('technicianPayLineItems');
  batch.set(company.collection('companyUsers').doc('tech'), { userId: 'tech', userName: 'Riley', workerType: 'Employee' });
  batch.set(company.collection('workLogs').doc('clock'), {
    userId: 'tech', employeePayBasis: 'pieceRate', type: 'Working', current: false,
    startTime: new Date('2026-11-10T16:00:00Z'), endTime: new Date('2026-11-10T20:00:00Z'),
  });
  for (let index = 0; index < 201; index++) {
    const id = 'wages-' + index;
    batch.set(ledger.doc(id), { technicianId: 'tech', completedDate: new Date('2026-11-10T18:00:00Z'), serviceStopId: 'visit-' + index,
      calculationStatus: 'calculated', employeePayBasis: 'pieceRate', workerType: 'Employee', totalAmountCents: 100 });
  }
  await batch.commit();
  const payroll = createCompanyPayroll(db, now);
  const call = (action, data = {}) => payroll.command({ auth: { uid: 'owner' }, data: { companyId: company.id, action, ...data } });
  await call('save', { revision: 0, mode: 'automatic', frequency: 'weekly', startDay: '2026-11-09', employeeDefault: 'pieceRate' });
  await payroll.runScheduled();
  const runId = '2026-11-09_2026-11-16';
  assert.equal((await call('load')).runs[0].id, runId);
  const { run } = await call('view', { runId });
  assert.equal(run.status, 'readyForExport');
  assert.equal(run.totalCents, 20100);
  assert.equal(run.workers[0].timeMs / 60000, 240);
  const downloads = await Promise.all([call('export', { runId }), call('export', { runId })]);
  assert.equal(downloads[0].csv, downloads[1].csv);
  assert.equal((await ledger.where('exportBatchId', '==', 'payrollRun_' + runId).get()).size, 201);
  assert.equal((await ledger.where('calculationStatus', '==', 'paid').get()).size, 0);
  const paidDetails = { runId, reference: 'external-01', paidDay: '2026-11-15' };
  await Promise.all([call('recordPayment', paidDetails), call('recordPayment', paidDetails)]);
  const paid = await ledger.where('calculationStatus', '==', 'paid').get();
  assert.equal(paid.size, 201);
  assert.ok(paid.docs.every(doc => doc.data().paymentReference === 'external-01'));
  assert.equal(await payroll.runScheduled(), 0);
});

test('Firestore applies one approved correction to a shared meal boundary before exporting hourly pay', { skip: !app }, async () => {
  const db = app.firestore(), company = db.collection('companies').doc('hourly-corrections');
  let current = new Date('2026-11-10T15:00:00Z');
  const now = () => current;
  const technicianId = 'hourly-tech';
  const batch = db.batch();
  batch.set(db.collection('featureFlags').doc('feature_flag_023'), { enabled: true });
  batch.set(company, { ownerId: 'owner', timeZone: 'America/Los_Angeles' });
  batch.set(company.collection('payrollSchedules').doc('main'), { employeeHistory: [
    { basis: 'hourly', effectiveAt: new Date('2026-11-01T00:00:00Z') },
  ] });
  batch.set(db.doc('users/' + technicianId + '/userAccess/' + company.id), { status: 'active' });
  batch.set(company.collection('companyUsers').doc(technicianId), { userId: technicianId, workerType: 'Employee' });
  batch.set(company.collection('technicianRates').doc('standard'), {
    technicianId, payBasis: 'technicianHourly', rateType: 'hourly', amountCents: 3000, status: 'active',
  });
  await batch.commit();
  const payroll = createCompanyPayroll(db, now), time = createTechnicianTime(db, now);
  const punch = action => time.command({ auth: { uid: technicianId }, data: { companyId: company.id, action, requestId: action } });
  const call = (action, data, uid = 'owner') => payroll.command({ auth: { uid }, data: { companyId: company.id, action, ...data } });
  const first = await punch('clockIn');
  current = new Date('2026-11-10T19:00:00Z');
  const lunch = await punch('lunch');
  current = new Date('2026-11-10T19:30:00Z');
  const resumed = await punch('working');
  current = new Date('2026-11-10T23:00:00Z');
  await punch('clockOut');
  current = new Date('2026-11-16T15:00:00Z');
  const requestId = 'meal-end', logId = lunch.logId;
  await call('requestTimeCorrection', {
    requestId, logId, type: 'On Lunch', reason: 'Meal ended earlier',
    startMillis: +new Date('2026-11-10T19:00:00Z'), endMillis: +new Date('2026-11-10T19:20:00Z'),
  }, technicianId);
  const decision = { requestId, logId, decision: 'approved', reason: 'Reviewed with employee' };
  const decisions = await Promise.all([call('reviewTimeCorrection', decision), call('reviewTimeCorrection', decision)]);
  assert.equal(decisions[0].correction.decidedAtMillis, decisions[1].correction.decidedAtMillis);
  assert.equal((await company.collection('workLogs').doc(resumed.logId).get()).data().startTime.toDate().toISOString(), '2026-11-10T19:20:00.000Z');
  await time.reconcile(company.id, 'workLogs', first.shiftId);
  const { run } = await call('prepare', { startDay: '2026-11-09', endDay: '2026-11-16' });
  assert.equal(run.totalCents, 23000);
  await call('approve', { runId: run.id, fingerprint: run.fingerprint });
  assert.match((await call('export', { runId: run.id })).csv, /Payable hourly shift hours/);
});
