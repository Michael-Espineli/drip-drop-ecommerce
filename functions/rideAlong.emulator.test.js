const assert = require('node:assert/strict');
const { test } = require('node:test');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { createRideAlongs, writeRideAlongReport } = require('./rideAlong');
const { ensureRideAlongDefaults, RIDE_ALONG_PAY_TYPES } = require('./rideAlongPay');

const host = process.env.FIRESTORE_EMULATOR_HOST;
const projectId = 'demo-ride-along';
const at = new Date('2026-06-23T15:00:00Z');

test('training and audit sessions preserve live service, pay attribution, scopes and performance records', { skip: !host }, async () => {
  assert.match(host, /^(localhost|127\.0\.0\.1):\d+$/);
  const app = initializeApp({ projectId }, 'rideAlongTest');
  try {
    const db = getFirestore(app);
    const company = db.collection('companies').doc(`ride_test_${Date.now()}`);
    const owner = `${company.id}_owner`;
    const trainee = `${company.id}_trainee`;
    const manager = `${company.id}_manager`;
    const stranger = `${company.id}_stranger`;
    const batch = db.batch();
    batch.set(company, { ownerId: owner, name: 'Ride-Along Test', timeZone: 'UTC' });
    batch.set(company.collection('roles').doc('manager'), { name: 'Operations', permissionIdList: ['249', '244'] });
    batch.set(company.collection('roles').doc('trainee'), { name: 'Trainee', permissionIdList: [] });
    for (const [uid, role] of [[owner, 'owner'], [trainee, 'trainee'], [manager, 'manager']]) {
      batch.set(db.collection('users').doc(uid).collection('userAccess').doc(company.id), { roleId: role, active: true });
      batch.set(company.collection('companyUsers').doc(uid), { userId: uid, userName: uid, workerType: 'Contractor' });
    }
    batch.set(company.collection('activeRoutes').doc('today'), { techId: owner, tech: 'Assigned tech', name: 'Monday route',
      startTime: at, date: at, serviceDateKey: '2026-06-23', status: 'In Progress', serviceStopsIds: ['north', 'south', 'extra'] });
    for (const stopId of ['north', 'south', 'extra']) {
      batch.set(company.collection('serviceStops').doc(stopId), { techId: owner, serviceDate: at, startTime: at, operationStatus: 'In Progress',
        assignmentRevision: 0, customerId: `customer_${stopId}`, customerName: `Customer ${stopId}`, serviceLocationId: `site_${stopId}`,
        address: { streetAddress: '25 Private Street' }, gateCode: 'PRIVATE', payTypeId: 'ordinary_route' });
    }
    batch.set(company.collection('serviceStops').doc('north').collection('tasks').doc('brush'), { name: 'Brush', status: 'Scheduled' });
    batch.set(db.collection('featureFlags').doc('feature_flag_026'), { enabled: false });
    await batch.commit();
    const callable = createRideAlongs(db, { now: () => new Date(at) });
    const call = (uid, action, fields = {}) => callable({ auth: { uid }, data: { companyId: company.id, action, ...fields } });
    const list = () => company.collection('technicianPayLineItems').get();
    await assert.rejects(call(owner, 'list'), { code: 'failed-precondition' });
    assert.equal(await ensureRideAlongDefaults(db, company, owner), 4);
    assert.equal(await ensureRideAlongDefaults(db, company, owner), 0);
    await db.collection('featureFlags').doc('feature_flag_026').update({ enabled: true });
    await assert.rejects(call(stranger, 'list'), { code: 'permission-denied' });
    await assert.rejects(call(trainee, 'create', { mode: 'training', routeId: 'today' }), { code: 'permission-denied' });

    const created = await call(owner, 'create', { mode: 'training', requestId: 'training', routeId: 'today', stopIds: ['north'], traineeIds: [trainee],
      sharing: { view: ['tasks'], record: ['tasks', 'address'] } });
    const training = { sessionId: created.id, stopId: 'north' };
    const visible = await call(trainee, 'stop', training);
    assert.equal(visible.customer, undefined);
    assert.equal(visible.address, undefined);
    assert.equal(visible.access, undefined);
    assert.deepEqual(visible.recordsAllowed, ['tasks']);
    await assert.rejects(call(trainee, 'stop', { ...training, stopId: 'south' }), { code: 'permission-denied' });
    await assert.rejects(call(trainee, 'apply', training), { code: 'permission-denied' });
    const entryId = visible.entries[0].id;
    await call(trainee, 'draft', { ...training, entries: { [entryId]: 'Finished' } });
    await call(trainee, 'finish', training);
    await call(trainee, 'finish', training);
    assert.equal((await list()).size, 1);
    assert.equal((await list()).docs[0].get('calculationStatus'), 'unpaid');
    assert.equal((await list()).docs[0].get('payTypeId'), RIDE_ALONG_PAY_TYPES.training);
    assert.equal((await company.collection('serviceStops').doc('north').get()).get('operationStatus'), 'In Progress');
    assert.equal((await company.collection('serviceStopCompletionWork').get()).size, 0);
    assert.equal((await company.collection('alerts').get()).size, 0);
    const forReview = await call(owner, 'stop', training);
    await call(owner, 'apply', { ...training, traineeId: trainee, revision: forReview.visits[0].revision, entryIds: [entryId] });
    await call(owner, 'apply', { ...training, traineeId: trainee, revision: forReview.visits[0].revision, entryIds: [entryId] });
    const task = await company.collection('serviceStops').doc('north').collection('tasks').doc('brush').get();
    assert.equal(task.get('status'), 'Finished');
    assert.equal(task.get('rideAlongEnteredByUserId'), trainee);
    assert.equal(task.get('completedByUserId'), owner);
    await call(trainee, 'evaluation', { sessionId: created.id, kind: 'reflection', answers: { water: 'Need help', learned: 'Checked pool chemistry' } });
    await call(trainee, 'personalNotes', { sessionId: created.id, note: 'Private practice reminder' });
    assert.equal((await call(trainee, 'detail', { sessionId: created.id })).personalNotes, 'Private practice reminder');
    assert.equal((await call(owner, 'detail', { sessionId: created.id })).personalNotes, '');
    await call(owner, 'evaluation', { sessionId: created.id, kind: 'evaluation', technicianId: trainee, answers: { outcome: 'Ready with support' } });
    await call(owner, 'finalize', { sessionId: created.id });
    assert.equal((await company.collection('rideAlongReportWork').doc(created.id).get()).exists, true);
    await writeRideAlongReport(db, company.id, created.id);
    await writeRideAlongReport(db, company.id, created.id);
    const reviewRef = uid => db.collection('companyUserPerformanceReviews').doc(company.id).collection('companyUsers').doc(uid).collection('reviews');
    const review = await reviewRef(trainee).doc(created.id).get();
    assert.equal(review.get('visibleToTechnician'), false);
    assert.match(review.get('note'), /Checked pool chemistry/);
    assert.match(review.get('note'), /Ready with support/);
    assert.doesNotMatch(review.get('note'), /Private practice reminder/);
    assert.deepEqual(review.get('references.serviceStops').map(value => value.id), ['north']);
    assert.equal((await reviewRef(trainee).get()).size, 1);
    await call(owner, 'shareReport', { sessionId: created.id, technicianId: trainee });
    const shared = await reviewRef(trainee).doc(`${created.id}_shared`).get();
    assert.equal(shared.get('visibleToTechnician'), true);
    assert.deepEqual(shared.get('references.serviceStops'), []);
    await call(owner, 'correctReport', { sessionId: created.id, technicianId: trainee, requestId: 'follow-up', note: 'Follow-up confirmed.' });
    await call(owner, 'correctReport', { sessionId: created.id, technicianId: trainee, requestId: 'follow-up', note: 'Follow-up confirmed.' });
    await writeRideAlongReport(db, company.id, created.id);
    assert.match((await reviewRef(trainee).doc(created.id).get()).get('note'), /Follow-up confirmed/);
    assert.doesNotMatch((await reviewRef(trainee).doc(`${created.id}_shared`).get()).get('note'), /Follow-up confirmed/);

    const audit = await call(manager, 'create', { mode: 'audit', routeId: 'today', requestId: 'audit', stopIds: ['north', 'south', 'extra'] });
    const north = { sessionId: audit.id, stopId: 'north' };
    await call(manager, 'start', north);
    await call(manager, 'saveAudit', { ...north, answers: { pumpMake: 'Example', pumpCondition: '4', heaterCondition: 'N/A', drain: 'No', conversation: 'Discussed access' } });
    await company.collection('serviceStops').doc('north').update({ operationStatus: 'Finished', endTime: at });
    await call(manager, 'finish', north);
    await call(manager, 'finish', north);
    const south = { sessionId: audit.id, stopId: 'south' };
    const southLocation = company.collection('serviceLocations').doc('site_south');
    await southLocation.set({ serviceOnboarding: { required: true, status: 'collecting' } });
    await assert.rejects(call(manager, 'finishLive', south), { code: 'failed-precondition' });
    assert.equal((await company.collection('serviceStops').doc('south').get()).get('operationStatus'), 'In Progress');
    await southLocation.set({ serviceOnboarding: { required: true, status: 'ready' } });
    await call(manager, 'finishLive', south);
    await call(manager, 'finishLive', south);
    await call(manager, 'skip', { sessionId: audit.id, stopId: 'extra' });
    const income = (await list()).docs.filter(row => row.get('payrollSource') === 'rideAlongManager');
    assert.equal(income.length, 2);
    assert.equal(income.every(row => row.get('technicianId') === manager && row.get('payTypeId') === RIDE_ALONG_PAY_TYPES.audit), true);
    const live = (await company.collection('serviceStops').doc('south').get()).data();
    assert.equal(live.techId, owner);
    assert.equal(live.payTypeId, 'ordinary_route');
    const work = await company.collection('serviceStopCompletionWork').get();
    assert.equal(work.size, 1);
    assert.equal(work.docs[0].get('techId'), owner);
    await call(manager, 'finalize', { sessionId: audit.id });
    await writeRideAlongReport(db, company.id, audit.id);
    const [generated] = (await call(manager, 'reports', { sessionId: audit.id })).reports;
    assert.match(generated.note, /Discussed access/);
    assert.match(generated.note, /Customer extra.*Skipped/);
    assert.deepEqual((await reviewRef(owner).doc(audit.id).get()).get('references.serviceStops').map(value => value.id), ['north', 'south']);
  } finally { await deleteApp(app); }
});

const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
test('client rules protect session drafts, generated reviews and reserved pay records', { skip: !host || !authHost }, async () => {
  assert.match(host, /^(localhost|127\.0\.0\.1):\d+$/);
  assert.match(authHost, /^(localhost|127\.0\.0\.1):\d+$/);
  const { initializeApp: initializeClient, deleteApp: deleteClient } = require('firebase/app');
  const { getAuth, connectAuthEmulator, createUserWithEmailAndPassword } = require('firebase/auth');
  const { getFirestore: clientFirestore, connectFirestoreEmulator, doc, getDoc, updateDoc, deleteDoc } = require('firebase/firestore');
  const [hostname, port] = host.split(':');
  const admin = initializeApp({ projectId }, 'rideAlongRulesAdmin');
  const client = initializeClient({ projectId, apiKey: 'local-test' }, 'rideAlongRulesClient');
  const auth = getAuth(client);
  connectAuthEmulator(auth, `http://${authHost}`, { disableWarnings: true });
  const db = clientFirestore(client);
  connectFirestoreEmulator(db, hostname, Number(port));
  const company = `ride_rules_${Date.now()}`;
  const managerPay = `companies/${company}/companyPayTypes/${RIDE_ALONG_PAY_TYPES.audit}`;
  const session = `companies/${company}/rideAlongSessions/private`;
  const ledger = `companies/${company}/technicianPayLineItems/protected`;
  const note = `companyUserPerformanceReviews/${company}/companyUsers/person/reviews/private`;
  try {
    const owner = (await createUserWithEmailAndPassword(auth, `${company}@example.test`, 'Rules-test-pass1!')).user.uid;
    const store = getFirestore(admin);
    await Promise.all([
      store.doc(`companies/${company}`).set({ ownerId: owner }),
      store.doc(managerPay).set({ name: 'Manager', id: RIDE_ALONG_PAY_TYPES.audit, isActive: true }),
      store.doc(session).set({ participantIds: [owner] }),
      store.doc(ledger).set({ payrollSource: 'rideAlongManager', payTypeId: RIDE_ALONG_PAY_TYPES.audit,
        technicianId: owner, calculationStatus: 'calculated', totalAmountCents: 500 }),
      store.doc(note).set({ companyId: company, companyUserId: 'person', sourceType: 'rideAlong', visibleToTechnician: false }),
    ]);
    const denied = operation => assert.rejects(operation, { code: 'permission-denied' });
    await denied(getDoc(doc(db, session)));
    await denied(deleteDoc(doc(db, managerPay)));
    await denied(updateDoc(doc(db, managerPay), { isActive: false }));
    await updateDoc(doc(db, managerPay), { name: 'Field Manager' });
    await denied(updateDoc(doc(db, ledger), { totalAmountCents: 900 }));
    await denied(deleteDoc(doc(db, ledger)));
    await updateDoc(doc(db, ledger), { calculationStatus: 'approved' });
    await denied(deleteDoc(doc(db, note)));
  } finally { await Promise.all([deleteClient(client), deleteApp(admin)]); }
});
