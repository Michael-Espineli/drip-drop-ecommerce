const {after, before, test} = require('node:test');
const assert = require('node:assert/strict');
const admin = require('firebase-admin');
const {initializeApp, deleteApp} = require('firebase/app');
const {
  collection, connectFirestoreEmulator, doc, getDocs, getFirestore, serverTimestamp,
  setDoc, terminate, Timestamp, updateDoc, writeBatch,
} = require('firebase/firestore');
const {connectStorageEmulator, getDownloadURL, getStorage, listAll, ref, uploadBytes} = require('firebase/storage');
const {ensureCompanyOnboardingChecklistTemplates, copyOnboardingChecklistToCompanyUser} = require('./companyUserOnboarding');

if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_STORAGE_EMULATOR_HOST) {
  throw new Error('Run with the Firestore and Storage emulators.');
}

const projectId = 'demo-dripdrop-onboarding';
const storageBucket = `${projectId}.appspot.com`;
const companyPath = 'companies/company';
const userPath = `${companyPath}/companyUsers/member`;
const itemsPath = `${userPath}/onboardingChecklist`;
const itemPath = `${itemsPath}/profile`;
const attachmentPath = `${itemPath}/attachments`;
const app = admin.initializeApp({projectId});
const adminDb = app.firestore();

function client(uid) {
  const app = initializeApp({projectId, storageBucket, apiKey: 'local-test'}, uid);
  const credentials = {mockUserToken: {sub: uid, user_id: uid}};
  const [firestoreHost, firestorePort] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
  const [storageHost, storagePort] = process.env.FIREBASE_STORAGE_EMULATOR_HOST.split(':');
  const db = getFirestore(app);
  const storage = getStorage(app);
  connectFirestoreEmulator(db, firestoreHost, Number(firestorePort), credentials);
  connectStorageEmulator(storage, storageHost, Number(storagePort), credentials);
  return {app, db, storage};
}

const editor = client('editor');
const viewer = client('viewer');
const owner = client('owner');
const recordsEditor = client('records-editor');
const outsider = client('outsider');
const openItem = {
  id: 'profile', templateItemId: 'profile', name: 'Confirm profile', companyId: 'company', companyUserId: 'member',
  isComplete: false, dateCompleted: null, completedAt: null, completedByUserId: '', completedByName: '',
};

before(async () => {
  const batch = adminDb.batch();
  const fixtures = {
    [companyPath]: {ownerId: 'owner'},
    [userPath]: {userId: 'employee'},
    [`${userPath}/files/existing`]: {name: 'Existing personnel file'},
    [`${companyPath}/roles/editor`]: {name: 'Team lead', permissionIdList: ['260', '264']},
    [`${companyPath}/roles/viewer`]: {name: 'Viewer', permissionIdList: ['260']},
    [`${companyPath}/roles/records-editor`]: {name: 'Records', permissionIdList: ['268', '274']},
    'users/editor/userAccess/company': {roleId: 'editor', roleName: 'Team lead'},
    'users/viewer/userAccess/company': {roleId: 'viewer', roleName: 'Viewer'},
    'users/records-editor/userAccess/company': {roleId: 'records-editor', roleName: 'Records'},
  };
  for (const [path, data] of Object.entries(fixtures)) batch.set(adminDb.doc(path), data);
  await batch.commit();
});

after(async () => {
  await Promise.all([editor, viewer, owner, recordsEditor, outsider].map(async ({app, db}) => {
    await terminate(db);
    await deleteApp(app);
  }));
  await app.delete();
});

const deniesFirestore = (operation) => assert.rejects(operation, {code: 'permission-denied'});
const deniesStorage = (operation) => assert.rejects(operation, {code: 'storage/unauthorized'});

test('onboarding editors can add steps, write notes and record their own completion', async () => {
  const item = doc(editor.db, itemPath);
  await setDoc(item, openItem);
  await updateDoc(item, {notes: 'Reviewed the work email.', updatedByUserId: 'editor'});
  const finish = {
    isComplete: true,
    completionDateKey: '2026-11-20',
    dateCompleted: Timestamp.fromDate(new Date('2026-11-20T20:00:00Z')),
    completedAt: serverTimestamp(),
    completedByUserId: 'editor',
    completedByName: 'Alex Rivera',
    updatedByUserId: 'editor',
  };
  await deniesFirestore(() => updateDoc(item, {...finish, completedByUserId: 'another-user'}));
  await updateDoc(item, finish);
  await updateDoc(item, {completionDateKey: '2026-11-19', dateCompleted: finish.dateCompleted, updatedByUserId: 'editor'});
  await deniesFirestore(() => updateDoc(item, {completedByName: 'Other name', updatedByUserId: 'editor'}));
  const [visibleItem] = (await getDocs(collection(viewer.db, itemsPath))).docs;
  assert.equal(visibleItem.data().completedByName, 'Alex Rivera');
  assert.equal(visibleItem.data().notes, 'Reviewed the work email.');
  await deniesFirestore(() => updateDoc(doc(viewer.db, itemPath), {notes: 'Do not save', updatedByUserId: 'viewer'}));
  await deniesFirestore(() => updateDoc(doc(recordsEditor.db, itemPath), {notes: 'Do not save', updatedByUserId: 'records-editor'}));
  await deniesFirestore(() => getDocs(collection(outsider.db, itemsPath)));
  await updateDoc(doc(recordsEditor.db, `${userPath}/files/existing`), {name: 'Renamed personnel file'});
});

test('item attachments can be uploaded by editors and listed and downloaded by viewers', async () => {
  const filePath = `${attachmentPath}/proof.pdf`;
  const file = new Uint8Array([1, 2, 3]);
  const metadata = {contentType: 'application/pdf', contentDisposition: 'attachment; filename="proof.pdf"'};
  await uploadBytes(ref(editor.storage, filePath), file, metadata);
  const visible = await listAll(ref(viewer.storage, attachmentPath));
  assert.deepEqual(visible.items.map((item) => item.name), ['proof.pdf']);
  assert.equal((await listAll(ref(viewer.storage, `${itemsPath}/training/attachments`))).items.length, 0);
  assert.match(await getDownloadURL(ref(viewer.storage, filePath)), /proof\.pdf/);
  await deniesStorage(() => uploadBytes(ref(viewer.storage, `${attachmentPath}/denied.pdf`), file, metadata));
  await deniesStorage(() => uploadBytes(ref(editor.storage, `${attachmentPath}/inline.pdf`), file, {contentDisposition: 'inline'}));
  await deniesStorage(() => listAll(ref(outsider.storage, attachmentPath)));
  await deniesStorage(() => getDownloadURL(ref(outsider.storage, filePath)));
});

test('starter steps can be edited and deleted, and invite copying respects a deliberately empty template', async () => {
  const settingsPath = `${companyPath}/settings/onboardingChecklist`;
  const options = {firestore: adminDb, companyId: 'company', now: admin.firestore.FieldValue.serverTimestamp()};
  await Promise.all([ensureCompanyOnboardingChecklistTemplates(options), ensureCompanyOnboardingChecklistTemplates(options)]);
  const template = collection(owner.db, `${settingsPath}/items`);
  const defaults = await getDocs(template);
  assert.equal(defaults.size, 5);
  await updateDoc(doc(template, 'default_profile'), {name: 'Confirm work email'});

  const firstBatch = adminDb.batch();
  assert.equal(await copyOnboardingChecklistToCompanyUser({...options, companyUserId: 'first-new-member', batch: firstBatch}), 5);
  await firstBatch.commit();
  const copiedStepPath = `${companyPath}/companyUsers/first-new-member/onboardingChecklist/default_profile`;
  assert.equal((await adminDb.doc(copiedStepPath).get()).data().name, 'Confirm work email');

  const removals = writeBatch(owner.db);
  for (const step of defaults.docs) removals.delete(step.ref);
  await removals.commit();
  const nextBatch = adminDb.batch();
  assert.equal(await copyOnboardingChecklistToCompanyUser({...options, companyUserId: 'second-new-member', batch: nextBatch}), 0);
  assert.equal((await getDocs(template)).size, 0);
  assert.equal((await adminDb.doc(copiedStepPath).get()).data().name, 'Confirm work email');
});

test('a legacy template with custom steps is adopted without adding starter items', async () => {
  const settings = adminDb.doc('companies/legacy/settings/onboardingChecklist');
  const items = settings.collection('items');
  await items.doc('existing').set({name: 'Custom orientation'});
  await ensureCompanyOnboardingChecklistTemplates({
    firestore: adminDb, companyId: 'legacy', now: admin.firestore.FieldValue.serverTimestamp(),
  });
  assert.equal((await settings.get()).data().templateInitialized, true);
  assert.deepEqual((await items.get()).docs.map(({id}) => id), ['existing']);
});
