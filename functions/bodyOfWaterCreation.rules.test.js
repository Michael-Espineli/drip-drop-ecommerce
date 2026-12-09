const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const admin = require('firebase-admin');
const { initializeApp, deleteApp } = require('firebase/app');
const { arrayUnion, connectFirestoreEmulator, doc, getFirestore, runTransaction, terminate, writeBatch } = require('firebase/firestore');

assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'Local emulator required.');
const projectId = 'demo-body-of-water-creation';
const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
const adminApp = admin.initializeApp({ projectId });
const store = adminApp.firestore();
const prefix = 'companies/company/';
const clients = [];

function client(uid) {
  const app = initializeApp({ projectId, apiKey: 'local-test' }, uid);
  const db = getFirestore(app);
  connectFirestoreEmulator(db, host, Number(port), { mockUserToken: { sub: uid, user_id: uid } });
  clients.push({ app, db });
  return db;
}

const creator = client('creator');
const equipmentCreator = client('equipment-creator');
const denied = (commit) => assert.rejects(commit, { code: 'permission-denied' });

before(async () => {
  const seed = store.batch();
  const records = {
    'companies/company': { ownerId: 'owner' },
    'users/creator/userAccess/company': { roleId: 'creator', status: 'Active' },
    'users/equipment-creator/userAccess/company': { roleId: 'equipment-creator', status: 'Active' },
    [`${prefix}roles/creator`]: { name: 'Custom', permissionIdList: ['40', '52'] },
    [`${prefix}roles/equipment-creator`]: { name: 'Custom', permissionIdList: ['40', '52', '62'] },
    [`${prefix}serviceLocations/site`]: { customerId: 'customer' },
    [`${prefix}serviceLocations/equipment-site`]: { customerId: 'customer' },
    [`${prefix}serviceLocations/legacy`]: { customerId: 'customer', bodiesOfWaterId: 'old-pool' },
    [`${prefix}bodiesOfWater/old-pool`]: { id: 'old-pool', serviceLocationId: 'legacy', customerId: 'customer' },
  };
  for (const [path, value] of Object.entries(records)) seed.set(store.doc(path), value);
  await seed.commit();
});

after(async () => {
  for (const { app, db } of clients) {
    await terminate(db);
    await deleteApp(app);
  }
  await adminApp.delete();
});

function createBody(id, { locationId = 'site', bodyLocationId = locationId, customerId = 'customer', locationPatch = {}, equipment = false } = {}) {
  const batch = writeBatch(creator);
  batch.set(doc(creator, `${prefix}bodiesOfWater/${id}`), { id, customerId, serviceLocationId: bodyLocationId });
  batch.update(doc(creator, `${prefix}serviceLocations/${locationId}`), {
    bodiesOfWaterId: arrayUnion(id),
    ...locationPatch,
  });
  if (equipment) batch.set(doc(creator, `${prefix}equipment/filter`), { bodyOfWaterId: id });
  return batch.commit();
}

test('create permission can append new bodies concurrently without requiring location edit permission', async () => {
  await Promise.all([createBody('pool'), createBody('spa')]);
  const ids = (await store.doc(`${prefix}serviceLocations/site`).get()).data().bodiesOfWaterId;
  assert.deepEqual([...ids].sort(), ['pool', 'spa']);
});

test('adding a body keeps a pre-existing scalar location link', async () => {
  await createBody('legacy-spa', { locationId: 'legacy', locationPatch: { bodiesOfWaterId: ['old-pool', 'legacy-spa'] } });
  const ids = (await store.doc(`${prefix}serviceLocations/legacy`).get()).data().bodiesOfWaterId;
  assert.deepEqual(ids, ['old-pool', 'legacy-spa']);
});

test('a creator with equipment access can save a pool, pump, and filter in one transaction', async () => {
  const locationRef = doc(equipmentCreator, `${prefix}serviceLocations/equipment-site`);
  const bodyOfWaterId = 'pool-with-equipment';
  await runTransaction(equipmentCreator, async (transaction) => {
    const location = (await transaction.get(locationRef)).data();
    transaction.update(locationRef, { bodiesOfWaterId: arrayUnion(bodyOfWaterId) });
    transaction.set(doc(equipmentCreator, `${prefix}bodiesOfWater/${bodyOfWaterId}`), {
      id: bodyOfWaterId, customerId: location.customerId, serviceLocationId: locationRef.id,
    });
    transaction.set(doc(equipmentCreator, `${prefix}equipment/pool-pump`), { bodyOfWaterId });
    transaction.set(doc(equipmentCreator, `${prefix}equipment/pool-filter`), { bodyOfWaterId });
  });
  const paths = ['serviceLocations/equipment-site', 'equipment/pool-pump', 'equipment/pool-filter'];
  const [location, pump, filter] = await store.getAll(...paths.map((path) => store.doc(prefix + path)));
  assert.deepEqual(location.data().bodiesOfWaterId, [bodyOfWaterId]);
  assert.equal(pump.data().bodyOfWaterId, bodyOfWaterId);
  assert.equal(filter.data().bodyOfWaterId, bodyOfWaterId);
});

test('linking cannot attach an existing or mismatched body, replace links, or modify other location data', async () => {
  const batch = writeBatch(creator);
  batch.update(doc(creator, `${prefix}serviceLocations/site`), { bodiesOfWaterId: arrayUnion('old-pool') });
  await denied(() => batch.commit());
  await denied(() => createBody('wrong-site', { bodyLocationId: 'legacy' }));
  await denied(() => createBody('wrong-customer', { customerId: 'different-customer' }));
  await denied(() => createBody('replacement', { locationId: 'legacy', locationPatch: { bodiesOfWaterId: ['replacement'] } }));
  await denied(() => createBody('extra-edit', { locationPatch: { gateCode: '1234' } }));
});

test('an equipment write denied by Firestore rolls back both the new body and its location link', async () => {
  await denied(() => createBody('rolled-back', { equipment: true }));
  assert.equal((await store.doc(`${prefix}bodiesOfWater/rolled-back`).get()).exists, false);
  const ids = (await store.doc(`${prefix}serviceLocations/site`).get()).data().bodiesOfWaterId;
  assert.ok(!ids.includes('rolled-back'));
});
