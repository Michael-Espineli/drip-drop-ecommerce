const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const admin = require('firebase-admin');
const { createCompanyPayroll } = require('./companyPayroll');

const host = process.env.FIRESTORE_EMULATOR_HOST;
if (host && !/^127\.0\.0\.1:\d+$/.test(host)) throw new Error('Use an isolated localhost emulator.');
const app = host ? admin.initializeApp({ projectId: 'demo-employee-payroll' }, 'employee-payroll') : null;
after(async () => { if (app) await app.delete(); });

test('Firestore schedules a report and settles a multi-page export once', { skip: !app }, async () => {
  const db = app.firestore(), now = () => new Date('2026-11-16T14:10:00Z');
  const company = db.collection('companies').doc('employee-payroll-' + Date.now());
  await db.collection('featureFlags').doc('feature_flag_017').set({ enabled: true });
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
