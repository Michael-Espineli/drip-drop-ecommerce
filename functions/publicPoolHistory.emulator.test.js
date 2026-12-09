const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');
const admin = require('firebase-admin');
const { connectFirestoreEmulator, doc, getDoc, getFirestore, terminate } = require('firebase/firestore');
const { initializeApp, deleteApp } = require('firebase/app');
const { createPublicPoolHistory } = require('./publicPoolHistory');

assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'Local emulator required.');
const projectId = 'demo-public-pool-history';
const adminApp = admin.initializeApp({ projectId });
const db = adminApp.firestore();
const { manage, read } = createPublicPoolHistory(db, { now: () => new Date('2026-11-03T17:00:00Z') });
const company = 'companies/company';
const scope = { companyId: 'company', customerId: 'customer', serviceLocationId: 'location', bodyOfWaterId: 'pool' };
const manageShare = (action, overrides = {}, uid = 'owner') => manage({ auth: { uid }, data: { ...scope, action, ...overrides } });
const readShare = (token, options = {}) => read({ data: { token, ...options } });
const client = initializeApp({ projectId, apiKey: 'local-test' });
const publicDb = getFirestore(client);
const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
connectFirestoreEmulator(publicDb, host, Number(port));

before(async () => {
  const seed = db.batch();
  const measurements = {
    bodyOfWaterId: 'pool', customerId: 'customer', serviceLocationId: 'location',
    userId: 'employee', observation: ['Private notes'], photoUrls: ['Private photos'],
    date: new Date('2026-11-03T16:00:00Z'),
    readings: [
      { name: 'Free chlorine', amount: 0, UOM: 'ppm', templateId: 'private-template' },
      { name: 'Empty reading', amount: '' },
      { name: 'Reading from spa', amount: 7, bodyOfWaterId: 'spa' },
    ],
    dosages: [{ dosageName: 'Liquid chlorine', value: 2, uom: 'gal', costCents: 300, linkedItem: 'private-sku' }],
  };
  const data = {
    [company]: { ownerId: 'owner', name: 'Private company name', timeZone: 'America/Los_Angeles' },
    [`${company}/customers/customer`]: { tags: ['West'], email: 'private@example.test' },
    [`${company}/customers/previous`]: {},
    [`${company}/serviceLocations/location`]: { customerId: 'customer', address: 'Private address' },
    [`${company}/serviceLocations/previous`]: { customerId: 'previous' },
    [`${company}/bodiesOfWater/pool`]: { name: 'Private pool name', ...scope },
    [`${company}/bodiesOfWater/spa`]: { ...scope, bodyOfWaterId: 'spa' },
    [`${company}/roles/reader`]: { permissionIdList: ['10', '40', '50', '240'] },
    [`${company}/roles/manager`]: { permissionIdList: ['10', '40', '50', '54', '240'], customerRegionTags: ['West'] },
    'featureFlags/feature_flag_014': { enabled: true },
    'users/reader/userAccess/company': { roleId: 'reader' },
    'users/outside-area/userAccess/company': { roleId: 'manager', customerRegionTags: ['East'] },
    'users/allowed/userAccess/company': { roleId: 'manager' },
    [`${company}/stopData/recent`]: measurements,
    [`${company}/stopData/boundary`]: { ...measurements, date: new Date('2026-10-05T07:00:00Z'), dosages: [] },
    [`${company}/stopData/too-old`]: { ...measurements, date: new Date('2026-10-05T06:59:00Z') },
    [`${company}/stopData/future`]: { ...measurements, date: new Date('2026-11-03T18:00:00Z') },
    [`${company}/stopData/spa`]: { ...measurements, bodyOfWaterId: 'spa' },
    [`${company}/stopData/spa-over-limit`]: { ...measurements, bodyOfWaterId: 'spa', date: new Date('2026-08-06T06:59:00Z') },
    [`${company}/stopData/previous-customer`]: { ...measurements, customerId: 'previous' },
    [`${company}/stopData/previous-location`]: { ...measurements, serviceLocationId: 'previous' },
    [`${company}/stopData/observations`]: { ...measurements, readings: [], dosages: [] },
  };
  for (const [path, value] of Object.entries(data)) seed.set(db.doc(path), value);
  await seed.commit();
});

after(async () => {
  await terminate(publicDb);
  await deleteApp(client);
  await adminApp.delete();
});

test('management checks permissions, region and location and starts with sharing disabled', async () => {
  await assert.rejects(manage({ data: { ...scope, action: 'save' } }), { code: 'unauthenticated' });
  for (const uid of ['outsider', 'reader', 'outside-area']) {
    await assert.rejects(manageShare('save', {}, uid), { code: 'permission-denied' });
  }
  await assert.rejects(manageShare('save', { serviceLocationId: 'previous' }), { code: 'permission-denied' });
  assert.deepEqual(await manageShare('get', {}, 'allowed'), { label: 'Pool', days: 30, token: null, available: true });
  await assert.rejects(manageShare('save', { days: 91 }), { code: 'invalid-argument' });
  await assert.rejects(readShare('A'.repeat(32)), { code: 'not-found' });
});

test('an anonymous link returns only the selected pool’s recorded dates and chemistry inside the shared window', async () => {
  const [first, second] = await Promise.all([manageShare('save', { label: 'Lap Pool' }), manageShare('save', { label: 'Lap Pool' })]);
  assert.match(first.token, /^[A-Za-z0-9_-]{32}$/);
  assert.equal(first.token, second.token);

  const chlorine = { name: 'Free chlorine', amount: '0', unit: 'ppm' };
  assert.deepEqual(await readShare(first.token), {
    label: 'Lap Pool', days: 30, maxDays: 30, fromDate: '2026-10-05', throughDate: '2026-11-03',
    entries: [
      { date: '2026-11-03', time: '8:00 AM', readings: [chlorine], dosages: [{ name: 'Liquid chlorine', amount: '2', unit: 'gal' }] },
      { date: '2026-10-05', time: '12:00 AM', readings: [chlorine], dosages: [] },
    ],
  });
  assert.equal((await readShare(first.token, { days: 90 })).days, 30);
  assert.equal((await readShare(first.token, { days: 7 })).entries.length, 1);

  const privateSettings = (await db.collection('poolHistoryShares').where('token', '==', first.token).get()).docs[0];
  await assert.rejects(getDoc(doc(publicDb, privateSettings.ref.path)), { code: 'permission-denied' });
  await assert.rejects(getDoc(doc(publicDb, `${company}/stopData/recent`)), { code: 'permission-denied' });
});

test('previously saved windows over 90 days are capped without changing the public link', async () => {
  const { token } = await manageShare('save', { bodyOfWaterId: 'spa', days: 90 });
  const saved = await db.collection('poolHistoryShares').where('token', '==', token).limit(1).get();
  await saved.docs[0].ref.update({ days: 180 });

  const settings = await manageShare('get', { bodyOfWaterId: 'spa' });
  assert.equal(settings.days, 90);
  assert.equal(settings.token, token);

  const result = await readShare(token);
  assert.equal(result.days, 90);
  assert.equal(result.maxDays, 90);
  assert.equal(result.fromDate, '2026-08-06');
  assert.deepEqual(result.entries.map((entry) => entry.date), ['2026-11-03']);
  await assert.rejects(readShare(token, { days: 91 }), { code: 'invalid-argument' });
});

test('editing preserves the QR link and revocation, reassignment, and deactivation stop public access', async () => {
  const original = await manageShare('get');
  const updated = await manageShare('save', { days: 60, label: 'Lap Pool' });
  assert.equal(updated.token, original.token);
  assert.equal((await readShare(original.token)).entries.length, 3);

  const pool = db.doc(`${company}/bodiesOfWater/pool`);
  await pool.update({ isActive: false });
  await assert.rejects(readShare(original.token), { code: 'not-found' });
  await assert.rejects(manageShare('save'), { code: 'failed-precondition' });
  const disabled = await manageShare('disable');
  assert.equal(disabled.token, null);
  assert.equal(disabled.days, 60);
  await pool.update({ isActive: true });

  const reenabled = await manageShare('save', { days: disabled.days, label: disabled.label });
  assert.notEqual(reenabled.token, original.token);
  await assert.rejects(readShare(original.token), { code: 'not-found' });
  await pool.update({ serviceLocationId: 'previous', customerId: 'previous' });
  await assert.rejects(readShare(reenabled.token), { code: 'not-found' });
});
