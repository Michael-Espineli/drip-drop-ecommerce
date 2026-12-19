const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');
const admin = require('firebase-admin');
const { initializeApp, deleteApp } = require('firebase/app');
const { collection, connectFirestoreEmulator, doc, getDocs, getFirestore, serverTimestamp, setDoc, terminate } = require('firebase/firestore');
const { connectStorageEmulator, deleteObject, getDownloadURL, getStorage, ref, uploadBytes } = require('firebase/storage');

const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST;
const storageHost = process.env.FIREBASE_STORAGE_EMULATOR_HOST;
if (!firestoreHost || !storageHost) throw Error('Run with both the Firestore and Storage emulators.');
const projectId = 'demo-dripdrop-job-photos';
const app = admin.initializeApp({ projectId });
const db = app.firestore();
const company = 'companies/pool-company';
const job = `${company}/workOrders/job`;
const photo = `${job}/photos/tech-photo`;
const clients = [];
const image = new Uint8Array([137, 80, 78, 71]);
const imageMetadata = { contentType: 'image/png' };

function client(uid) {
  const app = initializeApp({ projectId, apiKey: 'emulator', storageBucket: `${projectId}.appspot.com` }, uid);
  const store = getFirestore(app);
  const storage = getStorage(app);
  const auth = { mockUserToken: { sub: uid, user_id: uid } };
  const [dbHost, dbPort] = firestoreHost.split(':');
  const [fileHost, filePort] = storageHost.replace(/^https?:\/\//, '').split(':');
  connectFirestoreEmulator(store, dbHost, Number(dbPort), auth);
  connectStorageEmulator(storage, fileHost, Number(filePort), auth);
  clients.push({ app, store });
  return { store, storage };
}

const tech = client('tech');
const editor = client('editor');
const creator = client('creator');
const outsider = client('outsider');
const denied = (action) => assert.rejects(action, (error) => ['permission-denied', 'storage/unauthorized'].includes(error.code));
const record = (uploadedBy) => ({ uploadedBy, caption: 'Pump seal', createdAt: serverTimestamp() });

before(async () => {
  const seed = db.batch();
  seed.set(db.doc(company), { ownerId: 'owner' });
  seed.set(db.doc(job), { createdByUserId: 'creator', operationStatus: 'In Progress' });
  for (const [uid, permissionIdList] of Object.entries({ tech: ['20'], editor: ['24'], creator: [] })) {
    seed.set(db.doc(`users/${uid}/userAccess/pool-company`), { roleId: uid, roleName: 'Custom', status: 'Active' });
    seed.set(db.doc(`${company}/roles/${uid}`), { name: 'Custom', permissionIdList });
  }
  await seed.commit();
});

test('a job viewer can add an image and the job creator can see it', async () => {
  const file = `${job}/photos/tech/tech-photo`;
  await uploadBytes(ref(tech.storage, file), image, imageMetadata);
  await setDoc(doc(tech.store, photo), record('tech'));
  assert.equal((await getDocs(collection(creator.store, `${job}/photos`))).docs[0].data().caption, 'Pump seal');
  assert.match(await getDownloadURL(ref(creator.storage, file)), /token=/);
  await denied(() => deleteObject(ref(tech.storage, file)));
  await denied(() => setDoc(doc(tech.store, photo), record('tech')));
  await denied(() => getDocs(collection(outsider.store, `${job}/photos`)));
  await denied(() => getDownloadURL(ref(outsider.storage, file)));
});

test('uploads enforce the uploader identity, image type, and metadata rules', async () => {
  await denied(() => uploadBytes(ref(tech.storage, `${job}/photos/outsider/spoofed`), image, imageMetadata));
  await denied(() => uploadBytes(ref(tech.storage, `${job}/photos/tech/video`), image, { contentType: 'video/mp4' }));
  await denied(() => setDoc(doc(tech.store, `${job}/photos/spoofed`), record('outsider')));
  await denied(() => setDoc(doc(tech.store, `${company}/workOrders/missing/photos/orphan`), record('tech')));
  await denied(() => setDoc(doc(editor.store, `${job}/photos/sideloaded`), record('editor')));
  const orphan = ref(tech.storage, `${job}/photos/tech/orphan`);
  await uploadBytes(orphan, image, imageMetadata);
  await deleteObject(orphan);
});

test('only staff can see job video records and only the server can publish them', async () => {
  const videos = `${job}/videos`;
  const candidate = `${job}/videoUploads/tech/video`;
  const contentType = 'video/mp4';
  await uploadBytes(ref(tech.storage, candidate), image, { contentType });
  await denied(() => getDownloadURL(ref(tech.storage, candidate)));
  await denied(() => uploadBytes(ref(outsider.storage, `${job}/videoUploads/outsider/video`), image, { contentType }));
  await denied(() => uploadBytes(ref(tech.storage, `${job}/videos/tech/video/video.mp4`), image, { contentType }));
  await denied(() => setDoc(doc(tech.store, `${videos}/video`), record('tech')));
  await denied(() => setDoc(doc(tech.store, `${job}/videoUploads/video`), { state: 'ready' }));
  await db.doc(`${videos}/video`).set({ ...record('tech'), createdAt: new Date(), durationMillis: 5000 });
  assert.equal((await getDocs(collection(tech.store, videos))).docs[0].data().caption, 'Pump seal');
  await denied(() => getDocs(collection(outsider.store, videos)));
  await deleteObject(ref(tech.storage, candidate));
});

after(async () => {
  await Promise.all(clients.map(async ({ app, store }) => { await terminate(store); await deleteApp(app); }));
  await app.delete();
});
