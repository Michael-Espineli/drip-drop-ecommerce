const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const admin = require('firebase-admin');
const { initializeApp, deleteApp } = require('firebase/app');
const { getFirestore, connectFirestoreEmulator, collection, doc, getDoc, getDocs, query, where, setDoc, updateDoc, deleteDoc, writeBatch, serverTimestamp, Timestamp, terminate } = require('firebase/firestore');

if (!process.env.FIRESTORE_EMULATOR_HOST) throw Error('Local Firestore emulator required.');
const projectId = 'demo-stop-completion';
admin.initializeApp({ projectId });
const db = admin.firestore(), clients = [];
function client(uid) {
  const app = initializeApp({ projectId, apiKey: 'local-test' }, uid);
  const store = getFirestore(app);
  const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
  connectFirestoreEmulator(store, host, Number(port), { mockUserToken: { sub: uid, user_id: uid } });
  clients.push({ app, store });
  return store;
}
const tech = client('tech'), editor = client('editor'), owner = client('owner'), revoked = client('revoked'), outsider = client('outsider');
const prefix = 'companies/company/';
const date = new Date(1793811600000);
const seeded = (async () => {
  const batch = db.batch();
  const records = {
    'companies/company': { ownerId: 'owner' },
    'users/tech/userAccess/company': { roleId: 'tech', status: 'Active' },
    'users/editor/userAccess/company': { roleId: 'editor', status: 'Active' },
    'users/revoked/userAccess/company': { roleId: 'editor', active: false },
    [prefix + 'roles/tech']: { name: 'Technician', permissionIdList: [] },
    [prefix + 'roles/editor']: { name: 'Custom', permissionIdList: ['244'] },
  };
  Object.entries(records).forEach(([path, value]) => batch.set(db.doc(path), value));
  await batch.commit();
})();
let counter = 0;
async function stop(techId = 'tech') {
  await seeded;
  const id = `stop-${++counter}`;
  await db.doc(prefix + 'serviceStops/' + id).set({ techId, tech: 'Technician', serviceDate: date, operationStatus: 'Not Finished', payrollAgreement: { rateCents: 5000 } });
  return id;
}
function completion(store, id, uid, { stopPatch = {}, workPatch = {}, queueOnly = false, stopOnly = false, merge = true } = {}) {
  const requestId = `comp_ss_completion_${id}_${++counter}`;
  const batch = writeBatch(store);
  if (!queueOnly) batch.update(doc(store, prefix + 'serviceStops/' + id), {
    operationStatus: 'Finished', endTime: date, duration: 30,
    completionWorkStatus: 'queued', completionWorkRequestId: requestId,
    completionWorkQueuedAt: serverTimestamp(), completionWorkQueuedByUserId: uid,
    completionWorkSendServiceReport: false, ...stopPatch,
  });
  if (!stopOnly) batch.set(doc(store, prefix + 'serviceStopCompletionWork/' + id), {
    id, requestId, companyId: 'company', serviceStopId: id, status: 'queued',
    queuedAt: serverTimestamp(), queuedByUserId: uid, sendServiceReport: false,
    operationStatus: 'Finished', serviceDate: date, techId: 'tech', techName: 'Technician', attempts: 0,
    ...workPatch,
  }, { merge });
  return batch.commit();
}
const denied = promise => assert.rejects(promise, error => error.code === 'permission-denied');

test('assigned stops can be listed without an office grant and company-wide stops stay restricted', async () => {
  const own = await stop();
  const other = await stop('other-tech');
  const stops = collection(tech, prefix + 'serviceStops');
  const nextDay = new Date(date.getTime() + 86400000);
  const assigned = await getDocs(query(stops, where('techId', '==', 'tech'), where('serviceDate', '>=', date), where('serviceDate', '<', nextDay)));
  const ids = assigned.docs.map(document => document.id);
  assert.ok(ids.includes(own));
  assert.ok(!ids.includes(other));
  await denied(getDocs(stops));
  await denied(getDoc(doc(tech, prefix + 'serviceStops/' + other)));
});

test('iOS atomic Finish batch succeeds for assigned technician, editor, and owner', async () => {
  for (const [store, uid] of [[tech, 'tech'], [editor, 'editor'], [owner, 'owner']]) {
    const id = await stop();
    await completion(store, id, uid);
    assert.equal((await db.doc(prefix + 'serviceStops/' + id).get()).data().operationStatus, 'Finished');
    assert.equal((await db.doc(prefix + 'serviceStopCompletionWork/' + id).get()).data().status, 'queued');
  }
});

test('native Start and atomic Finish work for a prospect with a missing recurring agreement', async () => {
  const id = await stop();
  const path = prefix + 'serviceStops/' + id;
  await db.doc(prefix + 'customers/prospect').set({ lifecycleStatus: 'prospect', onboardingRequired: true });
  await db.doc(path).update({
    customerId: 'prospect', serviceLocationId: 'unreleased-site', salesAgreementId: 'missing', type: 'Residential Pool Service',
  });
  await updateDoc(doc(tech, path), { startTime: date });
  await completion(tech, id, 'tech');
  assert.equal((await db.doc(path).get()).data().operationStatus, 'Finished');
  assert.equal((await db.doc(prefix + 'serviceStopCompletionWork/' + id).get()).data().status, 'queued');
});

test('an explicit agreement pause still blocks Start and atomic Finish', async () => {
  const id = await stop();
  const path = prefix + 'serviceStops/' + id;
  await db.doc(path).update({ agreementServiceHold: { agreementId: 'paused', status: 'paused' } });
  for (const [store, uid] of [[tech, 'tech'], [owner, 'owner']]) {
    await denied(updateDoc(doc(store, path), { startTime: date }));
    await denied(completion(store, id, uid));
  }
  assert.equal((await db.doc(path).get()).data().operationStatus, 'Not Finished');
  assert.equal((await db.doc(prefix + 'serviceStopCompletionWork/' + id).get()).exists, false);
});

test('a started survey resumes its equipment draft and publishes property changes only after native Finish', async () => {
  const id = await stop();
  const stopRef = db.doc(prefix + 'serviceStops/' + id);
  const propertyRef = db.doc(prefix + 'serviceLocations/survey-property');
  const bodyRef = db.doc(prefix + 'bodiesOfWater/survey-pool');
  const equipmentRef = db.doc(prefix + 'equipment/survey-pump');
  const customerRef = db.doc(prefix + 'customers/survey-customer');
  const scope = { customerId: 'survey-customer', serviceLocationId: 'survey-property' };
  const originalPool = { id: bodyRef.id, name: 'Main Pool', gallons: '15000', material: 'Plaster' };
  const originalPump = { id: equipmentRef.id, name: 'Pump', type: 'Pump', bodyOfWaterId: bodyRef.id, model: 'Original' };
  await Promise.all([
    stopRef.update({ ...scope, tech: admin.firestore.FieldValue.delete(), type: 'Startup', serviceStopTypeUseCaseRawValue: 'startup' }),
    propertyRef.set({ customerId: scope.customerId, nickName: 'Main', notes: 'Office notes', serviceOnboarding: { required: true, status: 'survey' } }),
    bodyRef.set({ ...scope, ...originalPool }),
    equipmentRef.set({ ...scope, ...originalPump, serialNumber: 'Keep this value' }),
    customerRef.set({ onboardingRequired: true, email: 'billing@example.invalid' }),
  ]);

  const original = {
    nickName: 'Main', gateCode: '', notes: 'Office notes', access: {}, contact: { name: 'Site Contact' },
    photoUrls: [], bodiesOfWater: [originalPool], equipment: [originalPump],
  };
  const stopClient = doc(tech, stopRef.path);
  const revision = '01234567-89ab-cdef-0123-456789abcdef';
  const photoId = '4a999499-7998-4ccd-bde4-9c2c23ee46cb';
  const imagePath = encodeURIComponent(`companies/company/serviceStops/${id}/survey/${photoId}.jpeg`);
  const photo = { id: photoId, description: 'Pump label', imageURL: `https://firebasestorage.googleapis.com/v0/b/dev.appspot.com/o/${imagePath}?alt=media` };
  const current = {
    ...original,
    contact: { name: 'Updated Site Contact' },
    bodiesOfWater: [{ ...originalPool, gallons: '16250' }],
    equipment: [
      { ...originalPump, model: 'Corrected model', photoUrls: [photo] },
      { id: 'new-survey-filter', name: 'New Filter', type: 'Filter', bodyOfWaterId: bodyRef.id },
    ],
  };
  const fieldSurvey = { equipment: { [equipmentRef.id]: { model: 'Corrected model' } }, propertyDraftRevision: revision };
  const draft = { ...scope, revision, original, current };
  const draftRef = stopRef.collection('fieldSurveyDraft').doc('property');
  const draftClient = doc(tech, draftRef.path);
  function saveSurvey(draftToSave = draft) {
    const batch = writeBatch(tech);
    batch.update(stopClient, { fieldSurvey });
    batch.set(draftClient, draftToSave);
    return batch.commit();
  }
  await denied(updateDoc(stopClient, { fieldSurvey }));
  await denied(saveSurvey());
  await updateDoc(stopClient, { startTime: date });
  await denied(updateDoc(doc(tech, equipmentRef.path), { model: 'Direct write' }));
  await denied(updateDoc(stopClient, { fieldSurvey }));
  await denied(setDoc(draftClient, draft));
  await denied(saveSurvey({ ...draft, publishedRevision: revision }));
  await denied(saveSurvey({ ...draft, serviceLocationId: 'another-location' }));
  await saveSurvey();
  assert.deepEqual((await getDoc(draftClient)).data().current, current);
  assert.equal((await getDoc(stopClient)).data().fieldSurvey.propertyDraft, undefined);
  await denied(getDoc(doc(outsider, draftRef.path)));
  const staleRevision = '11234567-89ab-cdef-0123-456789abcdef';
  const staleSave = writeBatch(tech);
  staleSave.update(stopClient, { 'fieldSurvey.propertyDraftRevision': staleRevision });
  staleSave.set(draftClient, { ...draft, revision: staleRevision });
  await denied(staleSave.commit());
  assert.equal((await equipmentRef.get()).data().model, 'Original');
  assert.equal((await bodyRef.get()).data().gallons, '15000');

  const { createFieldSurveyPublisher } = require('./fieldSurveyProperty');
  const publish = createFieldSurveyPublisher(db, { isSurveyStop: visit => visit.type === 'Startup', bucket: 'dev.appspot.com' });
  assert.equal(await publish(stopRef, revision), null);
  await propertyRef.update({ notes: 'Updated by the office during the survey' });
  await completion(tech, id, 'tech', { workPatch: { techName: '' } });
  assert.equal(await publish(stopRef, 'old-revision'), null);
  await stopRef.update({ serviceLocationId: 'another-location' });
  assert.equal((await publish(stopRef, revision)).status, 'error');
  assert.equal((await equipmentRef.get()).data().model, 'Original');
  await stopRef.update({ serviceLocationId: propertyRef.id });
  const results = await Promise.all([publish(stopRef, revision), publish(stopRef, revision)]);
  assert.ok(results.every(result => result.status === 'published'));
  assert.equal(results.filter(result => result.recordsUpdated === 4).length, 1);
  const savedPump = (await equipmentRef.get()).data();
  assert.equal(savedPump.model, 'Corrected model');
  assert.equal(savedPump.serialNumber, 'Keep this value');
  assert.deepEqual(savedPump.photoUrls, [photo]);
  assert.equal((await bodyRef.get()).data().gallons, '16250');
  assert.equal((await db.doc(prefix + 'equipment/new-survey-filter').get()).data().bodyOfWaterId, bodyRef.id);
  const savedLocation = (await propertyRef.get()).data();
  assert.equal(savedLocation.mainContact.name, 'Updated Site Contact');
  assert.equal(savedLocation.notes, 'Updated by the office during the survey');
  assert.equal((await customerRef.get()).data().email, 'billing@example.invalid');
  await denied(updateDoc(draftClient, { publishedRevision: 'forged' }));
  await denied(updateDoc(stopClient, { 'fieldSurvey.photoNotes': 'After Finish' }));
});

test('started visit schedule and server-owned correction history cannot be rewritten by a client', async () => {
  const id = await stop();
  const path = prefix + 'serviceStops/' + id;
  await db.doc(path).update({ startTime: date, jobId: 'job' });
  await denied(updateDoc(doc(owner, path), { serviceDate: new Date(date.getTime() + 86400000) }));
  await denied(updateDoc(doc(owner, path), { techId: 'different' }));
  await denied(updateDoc(doc(owner, path), { followUpServiceStopId: 'fabricated' }));
  await denied(updateDoc(doc(owner, path), { reopenedVisit: { endTime: date, duration: 1500 } }));
  await updateDoc(doc(owner, path), { description: 'Updated instructions' });
});

test('older mobile clients can re-finish a corrected visit and cannot reopen a follow-up source', async () => {
  const id = await stop();
  await db.doc(prefix + 'serviceStops/' + id).update({ reopenedVisit: { endTime: date, duration: 30 } });
  await completion(tech, id, 'tech', { stopPatch: { endTime: new Date(date.getTime() + 86400000), duration: 1470 } });
  await updateDoc(doc(owner, prefix + 'serviceStops/' + id), { operationStatus: 'Not Finished' });
  await db.doc(prefix + 'serviceStops/' + id).update({ operationStatus: 'Finished', followUpServiceStopId: 'next-visit' });
  await denied(updateDoc(doc(owner, prefix + 'serviceStops/' + id), { operationStatus: 'Not Finished' }));
});

test('the follow-up transaction moves tasks and preserves original execution in Firestore', async () => {
  const { createRouteWork } = require('./routeWork');
  const id = await stop();
  const path = prefix + 'serviceStops/' + id;
  const jobId = `job-${id}`;
  const end = new Date(date.getTime() + 1800000);
  await db.doc(path).update({ jobId, payrollAgreement: null, startTime: date, duration: 20, estimatedDuration: 20 });
  await db.doc(prefix + 'companyUsers/tech').set({ userId: 'tech', userName: 'Technician', status: 'Active' });
  await db.doc(prefix + 'workOrders/' + jobId).set({ serviceStopIds: [id] });
  await db.doc(path + '/tasks/done').set({ status: 'Finished', completedAt: end });
  await db.doc(path + '/tasks/remainder').set({ status: 'Scheduled', name: 'Remaining work', workerId: 'tech' });
  const result = await createRouteWork(db, () => new Date(end.getTime() + 60000)).command({ auth: { uid: 'owner' }, data: {
    action: 'followUp', companyId: 'company', requestId: `follow-${id}`, serviceDateKey: '2026-11-06', timeZone: 'UTC',
    techId: 'tech', stops: [{ id, techId: 'tech', serviceDateMillis: date.getTime(), assignmentRevision: 0 }], endTimeMillis: end.getTime(),
  } });
  const destination = prefix + 'serviceStops/' + result.followUpStopId;
  const [original, followUp, done, oldRemaining, newRemaining] = await Promise.all([path, destination, path + '/tasks/done',
    path + '/tasks/remainder', destination + '/tasks/remainder'].map(ref => db.doc(ref).get()));
  assert.equal(original.data().endTime.toMillis(), end.getTime());
  assert.equal(original.data().duration, 30);
  assert.equal(followUp.data().followUpOfServiceStopId, id);
  assert.equal(done.data().status, 'Finished');
  assert.equal(oldRemaining.exists, false);
  assert.equal(newRemaining.data().status, 'Scheduled');
});
test('failed Finish is atomic and cannot cross worker, company, or revoked membership', async () => {
  for (const [store, uid, assigned] of [[tech, 'tech', 'other'], [revoked, 'revoked', 'tech'], [outsider, 'outsider', 'tech']]) {
    const id = await stop(assigned);
    await denied(completion(store, id, uid, { workPatch: { techId: assigned } }));
    assert.equal((await db.doc(prefix + 'serviceStops/' + id).get()).data().operationStatus, 'Not Finished');
    assert.equal((await db.doc(prefix + 'serviceStopCompletionWork/' + id).get()).exists, false);
  }
  const id = await stop();
  await denied(completion(tech, id, 'tech', { workPatch: { companyId: 'foreign' } }));
});
test('Finish requires a matching atomic queue and authentic attribution', async () => {
  for (const options of [
    { queueOnly: true }, { stopOnly: true },
    { workPatch: { requestId: 'unmatched' } }, { workPatch: { queuedByUserId: 'owner' } },
    { stopPatch: { completionWorkQueuedByUserId: 'owner' } },
    { stopPatch: { completionWorkQueuedByUserId: 'owner' }, workPatch: { queuedByUserId: 'owner' } },
    { workPatch: { serviceStopId: 'other' } }, { workPatch: { techId: 'other' } },
    { workPatch: { sendServiceReport: true } }, { workPatch: { queuedAt: date } },
    { stopPatch: { completionWorkQueuedAt: date }, workPatch: { queuedAt: date } },
    { workPatch: { serviceDate: Timestamp.fromMillis(0) } },
    { stopPatch: { completionWorkRequestId: '' }, workPatch: { requestId: '' } },
  ]) await denied(completion(tech, await stop(), 'tech', options));
});
test('Finish cannot forge payroll, assignments, queue results, destinations, or processed state', async () => {
  for (const options of [
    { stopPatch: { payrollAgreement: { rateCents: 999999 } } }, { stopPatch: { techId: 'other' } },
    { workPatch: { status: 'completed' } }, { workPatch: { attempts: 99 } },
    { workPatch: { result: { payroll: 'fabricated' } } },
    { workPatch: { serviceReportBaseUrl: 'https://attacker.invalid' } },
    { stopPatch: { completionWorkProcessedAt: date } },
  ]) await denied(completion(tech, await stop(), 'tech', options));
});
test('queue retries preserve server results and require a fresh paired request', async () => {
  const id = await stop();
  await completion(tech, id, 'tech');
  const ref = db.doc(prefix + 'serviceStopCompletionWork/' + id);
  await ref.set({ status: 'completedWithErrors', result: { payroll: { ok: true } }, attempts: 1 }, { merge: true });
  await completion(tech, id, 'tech');
  assert.deepEqual((await ref.get()).data().result, { payroll: { ok: true } });
  await denied(updateDoc(doc(tech, prefix + 'serviceStopCompletionWork/' + id), { status: 'completed' }));
  await denied(completion(tech, id, 'tech', { merge: false }));
  const work = (await getDoc(doc(tech, prefix + 'serviceStopCompletionWork/' + id))).data();
  await denied(setDoc(doc(tech, prefix + 'serviceStopCompletionWork/' + id), { ...work, queuedAt: serverTimestamp() }));
});
test('queue reads follow stop access and deletes and forged backend fields are denied', async () => {
  const id = await stop();
  await completion(tech, id, 'tech');
  await getDoc(doc(tech, prefix + 'serviceStopCompletionWork/' + id));
  await getDoc(doc(editor, prefix + 'serviceStopCompletionWork/' + id));
  await denied(getDoc(doc(outsider, prefix + 'serviceStopCompletionWork/' + id)));
  await denied(deleteDoc(doc(tech, prefix + 'serviceStopCompletionWork/' + id)));
  await denied(updateDoc(doc(editor, prefix + 'serviceStopCompletionWork/' + id), { result: 'forged' }));
  await denied(updateDoc(doc(tech, prefix + 'serviceStops/' + id), { completionWorkStatus: 'completed' }));
  await updateDoc(doc(tech, prefix + 'serviceStops/' + id), { notes: 'Ordinary execution still works' });
});
test('assigned technicians can save and clear canonical service notes', async () => {
  const id = await stop();
  const path = prefix + 'serviceStops/' + id;
  const ref = doc(tech, path);
  await updateDoc(ref, { serviceNotes: 'Filter cleaned' });
  assert.equal((await getDoc(ref)).data().serviceNotes, 'Filter cleaned');
  await denied(updateDoc(ref, { serviceNotes: ['Invalid'] }));
  await denied(updateDoc(ref, { serviceNotes: 'Changed owner', techId: 'outsider' }));
  await denied(updateDoc(doc(outsider, path), { serviceNotes: 'Wrong technician' }));
  await denied(updateDoc(doc(revoked, path), { serviceNotes: 'Revoked membership' }));
  await updateDoc(ref, { serviceNotes: '' });
  assert.equal((await getDoc(ref)).data().serviceNotes, '');
});
after(async () => {
  for (const { app, store } of clients) { await terminate(store); await deleteApp(app); }
  await admin.app().delete();
});
