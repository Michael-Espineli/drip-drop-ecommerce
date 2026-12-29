const assert = require('node:assert/strict');
const { after, test } = require('node:test');
const admin = require('firebase-admin');

if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('This test requires the local Firestore emulator.');
const app = admin.initializeApp({ projectId: 'demo-dripdrop-workflow' });
const db = admin.firestore();
const {
  onServiceStopDurationCompleted,
  onServiceStopDurationDeleted,
  setRecurringServiceStopEstimatedDuration,
} = require('./serviceStopDurationAverages');

after(() => app.delete());

test('deleting a recurring stop during visit duration recalculation cannot bring it back', async (t) => {
  const companyId = 'duration-delete-race';
  const recurringStop = db.doc(`companies/${companyId}/recurringServiceStop/weekly`);
  await recurringStop.set({ customerId: 'customer', serviceLocationId: 'pool', day: 'Monday' });

  const history = recurringStop.collection('durationHistory');
  const collectionPrototype = Object.getPrototypeOf(history);
  const readHistory = collectionPrototype.get;
  const historyRead = t.mock.method(collectionPrototype, 'get', async function () {
    const snapshot = await readHistory.call(this);
    if (this.path === history.path) await recurringStop.delete();
    return snapshot;
  });

  await onServiceStopDurationDeleted.run({
    params: { companyId, serviceStopId: 'deleted-visit' },
    data: { data: () => ({ recurringServiceStopId: recurringStop.id }) },
  });

  assert.equal(historyRead.mock.callCount(), 1);
  assert.equal((await recurringStop.get()).exists, false);
});

test('a delayed completion event skips duration history for a deleted recurring stop', async () => {
  const companyId = 'duration-delayed-completion';
  const recurringStop = db.doc(`companies/${companyId}/recurringServiceStop/weekly`);
  await onServiceStopDurationCompleted.run({
    params: { companyId, serviceStopId: 'visit' },
    data: {
      before: { data: () => ({ operationStatus: 'Not Finished' }) },
      after: { data: () => ({ recurringServiceStopId: recurringStop.id, operationStatus: 'Finished', duration: 35 }) },
    },
  });
  assert.equal((await recurringStop.get()).exists, false);
  assert.equal((await recurringStop.collection('durationHistory').get()).empty, true);
});

test('manual estimates update pending visits and skip a visit deleted during the save', async (t) => {
  const companyId = 'duration-manual';
  const company = db.doc(`companies/${companyId}`);
  const recurringStop = company.collection('recurringServiceStop').doc('weekly');
  const pendingVisit = company.collection('serviceStops').doc('pending');
  const deletedVisit = company.collection('serviceStops').doc('deleted');
  const completedVisit = company.collection('serviceStops').doc('completed');
  const visit = { recurringServiceStopId: recurringStop.id, serviceDate: new Date(), duration: 30 };
  await Promise.all([
    company.set({ ownerId: 'office' }),
    recurringStop.set({ customerId: 'customer', serviceLocationId: 'pool', day: 'Monday' }),
    pendingVisit.set(visit),
    deletedVisit.set(visit),
    completedVisit.set({ ...visit, operationStatus: 'Finished' }),
  ]);

  const runTransaction = db.runTransaction.bind(db);
  const sync = t.mock.method(db, 'runTransaction', async (worker) => {
    await deletedVisit.delete();
    return runTransaction(worker);
  });

  const result = await setRecurringServiceStopEstimatedDuration.run({
    auth: { uid: 'office', token: {} },
    data: { companyId, recurringServiceStopId: recurringStop.id, estimatedMinutes: 40 },
  });

  assert.equal(sync.mock.callCount(), 1);
  assert.equal(result.updatedFutureServiceStops, 1);
  assert.equal((await recurringStop.get()).data().estimatedDuration, 40);
  assert.equal((await pendingVisit.get()).data().estimatedDuration, 40);
  assert.equal((await completedVisit.get()).data().duration, 30);
  assert.equal((await deletedVisit.get()).exists, false);
});
