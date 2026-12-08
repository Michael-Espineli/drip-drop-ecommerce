const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');
const admin = require('firebase-admin');
const { initializeApp, deleteApp } = require('firebase/app');
const {
  collection, connectFirestoreEmulator, deleteDoc, doc, getDoc, getDocs, getFirestore,
  setDoc, terminate, updateDoc, writeBatch,
} = require('firebase/firestore');

if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Local Firestore emulator required.');
const projectId = 'demo-dripdrop-attachments';
const db = admin.initializeApp({ projectId }).firestore();
const clients = [];
const company = 'companies/pool-company';
const customer = `${company}/customers/current`;
const missingCustomer = `${company}/customers/missing`;
const link = { name: 'Pool contract', url: 'https://drive.google.com/file/d/example/view?usp=sharing', description: 'Signed copy' };
const member = `${company}/companyUsers/membership-1`;
const secondMember = `${company}/companyUsers/membership-2`;
const trainingLink = { ...link, name: 'Training certificate', description: '' };

function client(uid) {
  const app = initializeApp({ projectId, apiKey: 'emulator-key' }, uid);
  const store = getFirestore(app);
  const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
  connectFirestoreEmulator(store, host, Number(port), { mockUserToken: { sub: uid, user_id: uid } });
  clients.push({ app, store });
  return store;
}

const owner = client('owner');
const editor = client('editor');
const reader = client('reader');
const creator = client('creator');
const remover = client('remover');
const homeowner = client('homeowner');
const otherCompanyOwner = client('other-owner');
const memberUser = client('member-auth-id');
const directoryEditor = client('directory-editor');
const personnelReader = client('personnel-reader');
const personnelEditor = client('personnel-editor');
const denied = (action) => assert.rejects(action, (error) => error.code === 'permission-denied');

before(async () => {
  const batch = db.batch();
  batch.set(db.doc(company), { ownerId: 'owner' });
  batch.set(db.doc('companies/other'), { ownerId: 'other-owner' });
  batch.set(db.doc(customer), { firstName: 'Sam', linkedCustomerIds: ['homeowner'] });
  batch.set(db.doc(`${customer}/attachments/contract`), link);
  batch.set(db.doc(member), { userId: 'member-auth-id', userName: 'Sam' });
  batch.set(db.doc(secondMember), { userId: 'other-auth-id', userName: 'Casey' });
  batch.set(db.doc(`${member}/attachments/certificate`), trainingLink);
  const roles = {
    editor: ['10', '14'], reader: ['10'], creator: ['10', '12'], remover: ['10', '16'],
    'member-auth-id': [], 'directory-editor': ['260', '264'], 'personnel-reader': ['268'], 'personnel-editor': ['274'],
  };
  for (const [role, permissionIdList] of Object.entries(roles)) {
    batch.set(db.doc(`users/${role}/userAccess/pool-company`), { roleId: role });
    batch.set(db.doc(`${company}/roles/${role}`), { permissionIdList });
  }
  await batch.commit();
});

test('customer viewers can list links, and linked homeowners and other companies cannot read them', async () => {
  const attachments = `${customer}/attachments`;
  assert.deepEqual((await getDocs(collection(reader, attachments))).docs.map((snapshot) => snapshot.data()), [link]);
  await denied(() => getDocs(collection(homeowner, attachments)));
  await denied(() => getDoc(doc(otherCompanyOwner, `${attachments}/contract`)));
  await denied(() => updateDoc(doc(reader, `${attachments}/contract`), { name: 'Changed' }));
  await denied(() => setDoc(doc(creator, `${attachments}/new-link`), link));
});

test('customer editors can add, edit, and remove independent attachment documents', async () => {
  const attachments = `${customer}/attachments`;
  const ref = doc(editor, `${attachments}/plans`);
  await setDoc(ref, { ...link, name: 'Site plans', description: '' });
  await updateDoc(ref, { description: 'Revised plans' });
  assert.equal((await getDoc(ref)).data().description, 'Revised plans');
  await deleteDoc(ref);
  assert.equal((await getDoc(ref)).exists(), false);
  assert.deepEqual((await getDoc(doc(editor, `${attachments}/contract`))).data(), link);
});

test('attachment rules validate link fields and require a current customer', async () => {
  const ref = doc(owner, `${customer}/attachments/invalid`);
  for (const fields of [
    { url: 'javascript:alert(1)' }, { url: 'https:///example.test' }, { url: 'https://user@example.test' },
    { url: 'https://example.test\\other.test' }, { name: '   ' }, { description: 'a'.repeat(1001) }, { fileBytes: 'extra field' },
  ]) {
    await denied(() => setDoc(ref, { ...link, ...fields }));
  }
  await denied(() => setDoc(doc(editor, `${missingCustomer}/attachments/orphan`), link));
  await denied(() => getDocs(collection(reader, `${missingCustomer}/attachments`)));
});

test('customer and note permissions still apply, and customer delete permission supports attachment cleanup', async () => {
  const temporary = `${company}/customers/temporary`;
  await setDoc(doc(creator, temporary), { firstName: 'Casey' });
  await setDoc(doc(creator, `${temporary}/notes/note`), { content: 'A note' });
  await updateDoc(doc(editor, `${temporary}/notes/note`), { content: 'Edited note' });
  const attachment = `${temporary}/attachments/link`;
  await setDoc(doc(editor, attachment), link);
  await denied(() => updateDoc(doc(remover, attachment), { name: 'No edit permission' }));
  const batch = writeBatch(remover);
  batch.delete(doc(remover, attachment));
  batch.delete(doc(remover, temporary));
  await batch.commit();
  assert.equal((await db.doc(attachment).get()).exists, false);
  assert.equal((await db.doc(temporary).get()).exists, false);
});

test('the owner can move a saved link to the retained customer in the same batch as a merge', async () => {
  const duplicate = `${company}/customers/duplicate`;
  const oldLink = `${duplicate}/attachments/merged-link`;
  const retainedLink = `${customer}/attachments/merged-link`;
  await setDoc(doc(owner, duplicate), { firstName: 'Sam' });
  await setDoc(doc(owner, oldLink), link);

  const batch = writeBatch(owner);
  batch.set(doc(owner, retainedLink), link);
  batch.delete(doc(owner, oldLink));
  batch.delete(doc(owner, duplicate));
  await batch.commit();

  assert.deepEqual((await getDoc(doc(reader, retainedLink))).data(), link);
  assert.equal((await db.doc(oldLink).get()).exists, false);
});

test('personnel links require private file access even when the underlying profile is readable', async () => {
  const attachments = `${member}/attachments`;
  assert.equal((await getDoc(doc(memberUser, member))).exists(), true);
  assert.equal((await getDoc(doc(directoryEditor, member))).exists(), true);
  await denied(() => getDocs(collection(memberUser, attachments)));
  await denied(() => getDocs(collection(directoryEditor, attachments)));
  await denied(() => getDoc(doc(otherCompanyOwner, `${attachments}/certificate`)));
  assert.deepEqual((await getDocs(collection(personnelReader, attachments))).docs.map((snapshot) => snapshot.data()), [trainingLink]);
  await denied(() => setDoc(doc(directoryEditor, `${attachments}/another`), trainingLink));
  await denied(() => deleteDoc(doc(personnelReader, `${attachments}/certificate`)));
});

test('personnel editors can manage valid links on the selected membership only', async () => {
  const reference = doc(personnelEditor, `${secondMember}/attachments/certificate`);
  await setDoc(reference, { ...trainingLink, name: 'Second certificate' });
  await updateDoc(reference, { description: 'Renewed' });
  assert.equal((await getDoc(reference)).data().description, 'Renewed');
  assert.deepEqual((await getDoc(doc(personnelEditor, `${member}/attachments/certificate`))).data(), trainingLink);
  await denied(() => updateDoc(reference, { url: 'file:///certificate.pdf' }));
  await denied(() => updateDoc(reference, { fileBytes: 'unsupported field' }));
  await denied(() => setDoc(doc(personnelEditor, `${member}/attachments/certificate/other/invalid`), trainingLink));
  await denied(() => setDoc(doc(personnelEditor, `${company}/companyUsers/member-auth-id/attachments/orphan`), trainingLink));
  await deleteDoc(reference);
  assert.equal((await getDoc(reference)).exists(), false);
});

after(async () => {
  for (const { app, store } of clients) {
    await terminate(store);
    await deleteApp(app);
  }
  await admin.app().delete();
});
