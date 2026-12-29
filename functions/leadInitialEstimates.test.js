const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Timestamp } = require('firebase-admin/firestore');
const { MemoryFirestore } = require('./testSupport/MemoryFirestore');
const { createLeadInitialEstimateList, recordLeadInitialEstimateActivity } = require('./leadInitialEstimates');

const company = 'companies/company';
const stopPath = id => `${company}/serviceStops/${id}`;
const leadPath = id => `homeownerServiceRequests/${id}`;
const historyPath = id => `${company}/leadFollowUpHistory/${id}/entries/`;
const visitDate = new Date('2026-12-23T17:00:00Z');
const finishedAt = new Date('2026-12-23T18:00:00Z');
const estimate = {
  companyId: 'company', leadId: 'lead', serviceStopTypeUseCaseRawValue: 'serviceAgreementEstimate',
  tech: 'Taylor', techId: 'tech', serviceDate: visitDate, operationStatus: 'Not Finished',
};

class EstimateFirestore extends MemoryFirestore {
  getAll(...refs) { return Promise.all(refs.map(ref => ref.get())); }
}

function fixture(records = {}) {
  const db = new EstimateFirestore({
    [company]: { ownerId: 'owner' },
    [`${company}/roles/sales`]: { name: 'Sales', permissionIdList: ['610'] },
    [`${company}/roles/tech`]: { name: 'Tech', permissionIdList: ['240'] },
    'users/rep/userAccess/company': { roleId: 'sales', status: 'Active' },
    'users/tech/userAccess/company': { roleId: 'tech', status: 'Active' },
    [leadPath('lead')]: { companyId: 'company' },
    ...records,
  });
  let sequence = 0;
  const write = (id, data) => {
    const path = stopPath(id);
    const before = db.snapshot(path, db.records);
    db.set(path, data);
    const after = db.snapshot(path, db.records);
    const updateTime = Timestamp.fromDate(new Date(visitDate.getTime() + ++sequence * 1000));
    after.updateTime = updateTime;
    return { id: `event-${sequence}`, params: { companyId: 'company', stopId: id }, data: { before, after }, time: updateTime.toDate().toISOString() };
  };
  const history = id => [...db.records].filter(([path]) => path.startsWith(historyPath(id))).map(([, entry]) => entry);
  return { db, write, history };
}

test('returns current estimate dates and technicians to lead readers without exposing other company leads or ordinary visits', async () => {
  const { db } = fixture({
    [leadPath('legacy')]: { companyId: 'company', initialEstimateServiceStopId: 'legacy-stop' },
    [leadPath('wrong-link')]: { companyId: 'company', serviceEstimateServiceStopId: 'estimate-stop' },
    [leadPath('routine-only')]: { companyId: 'company' },
    [leadPath('outside')]: { companyId: 'other-company' },
    [stopPath('estimate-stop')]: { ...estimate, serviceNotes: 'Private field paperwork' },
    [stopPath('legacy-stop')]: { serviceDate: visitDate, tech: 'Sam', operationStatus: 'Finished' },
    [stopPath('routine')]: { ...estimate, leadId: 'routine-only', serviceStopTypeUseCaseRawValue: 'routineService' },
    [stopPath('outside')]: { ...estimate, leadId: 'outside' },
  });
  const list = createLeadInitialEstimateList(db);
  const data = { companyId: 'company', leadIds: ['lead', 'legacy', 'wrong-link', 'routine-only', 'outside'] };

  const result = await list({ auth: { uid: 'rep' }, data });
  assert.deepEqual(result.appointments, [
    { leadId: 'lead', estimate: { scheduledAt: visitDate.getTime(), technicianName: 'Taylor', finished: false } },
    { leadId: 'legacy', estimate: { scheduledAt: visitDate.getTime(), technicianName: 'Sam', finished: true } },
    { leadId: 'wrong-link', estimate: null },
    { leadId: 'routine-only', estimate: null },
  ]);
  await assert.rejects(list({ auth: { uid: 'tech' }, data }), { code: 'permission-denied' });
  await assert.rejects(list({ data }), { code: 'unauthenticated' });
});

test('writes one scheduled and one finished history entry when events are retried or run out of order', async () => {
  const { db, write, history } = fixture();
  const scheduled = write('estimate', estimate);
  const edited = write('estimate', { ...estimate, description: 'Updated the visit notes' });
  const finished = write('estimate', { ...estimate, operationStatus: 'Finished', endTime: finishedAt });

  await Promise.all([finished, edited, scheduled, finished, scheduled].map(event => recordLeadInitialEstimateActivity(db, event)));
  const entries = history('lead').sort((left, right) => left.createdAt.toMillis() - right.createdAt.toMillis());
  assert.deepEqual(entries.map(entry => entry.type), ['estimateScheduled', 'estimateFinished']);
  assert.equal(entries[0].estimate.scheduledAt.toMillis(), visitDate.getTime());
  assert.equal(entries[0].estimate.technicianName, 'Taylor');
  assert.equal(entries[1].estimate.completedAt.toMillis(), finishedAt.getTime());
});

test('records reassignment and rescheduling and resolves a legacy stop linked only on the lead', async () => {
  const { db, write, history } = fixture({
    [leadPath('lead')]: { companyId: 'company', serviceEstimateServiceStopId: 'legacy-stop' },
    [stopPath('legacy-stop')]: { ...estimate, leadId: '' },
  });
  await recordLeadInitialEstimateActivity(db, write('legacy-stop', { ...estimate, leadId: '', tech: 'Sam', techId: 'sam' }));
  await recordLeadInitialEstimateActivity(db, write('legacy-stop', { ...estimate, leadId: '', tech: 'Sam', techId: 'sam', serviceDate: finishedAt }));
  assert.deepEqual(history('lead').map(entry => entry.type), ['estimateReassigned', 'estimateRescheduled']);
});

test('ignores unrelated routine stops and prevents writing to another company’s lead history', async () => {
  const { db, write, history } = fixture({ [leadPath('outside')]: { companyId: 'other-company' } });
  await recordLeadInitialEstimateActivity(db, write('routine', { ...estimate, serviceStopTypeUseCaseRawValue: 'routineService' }));
  await recordLeadInitialEstimateActivity(db, write('outside', { ...estimate, leadId: 'outside' }));
  assert.deepEqual(history('lead'), []);
  assert.deepEqual(history('outside'), []);
});
