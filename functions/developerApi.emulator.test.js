const assert = require('node:assert/strict');
const { after, test } = require('node:test');
const admin = require('firebase-admin');
const { initializeApp, deleteApp } = require('firebase/app');
const { connectFirestoreEmulator, getFirestore, setDoc, getDoc, doc, updateDoc, terminate } = require('firebase/firestore');
const { createDeveloperApi } = require('./developerApi');
const { REQUESTS_PER_MINUTE, scopes, openapi } = require('./developerApiContract');

const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;
if (!/^127\.0\.0\.1:\d+$/.test(emulatorHost || '')) throw new Error('A local Firestore emulator is required.');
const projectId = 'demo-drip-drop-developer-api';
admin.initializeApp({ projectId });
const db = admin.firestore();
const clients = [];
let now = Date.UTC(2026, 11, 23, 12);
const { manage, handle, setCompanyAccess } = createDeveloperApi(db, { now: () => now });

function client(uid, claims = {}) {
  const app = initializeApp({ projectId, apiKey: 'local-test' }, uid);
  const store = getFirestore(app);
  const [host, port] = emulatorHost.split(':');
  connectFirestoreEmulator(store, host, Number(port), { mockUserToken: { sub: uid, user_id: uid, ...claims } });
  clients.push({ app, store });
  return store;
}

function request(path, secret, { query = {}, method = 'GET' } = {}) {
  const result = { status: 200, headers: {} };
  const res = {
    set(name, value) { result.headers[name] = value; return this; },
    status(status) { result.status = status; return this; },
    json(body) { result.body = body; return this; },
  };
  return handle({
    path: `/api/v1${path}`, query, method, get: name => name === 'authorization' && secret ? `Bearer ${secret}` : undefined,
  }, res).then(() => result);
}

const owner = { uid: 'owner' };
const platform = { uid: 'platform', token: { admin: true } };
const adminToggle = (auth, enabled) => setCompanyAccess({ auth, data: { companyId: 'pool-company', apiAccessEnabled: enabled } });
const command = (action, data = {}, auth = owner, companyId = 'pool-company') => manage({ auth, data: { companyId, action, ...data } });
const accessDenied = promise => assert.rejects(promise, { code: 'permission-denied' });
const adminUsage = (action, companyId, data = {}, auth = platform) => setCompanyAccess({ auth, data: { action, companyId, ...data } });

after(async () => {
  await Promise.all(clients.map(async ({ app, store }) => {
    await terminate(store);
    await deleteApp(app);
  }));
  await admin.app().delete();
});

test('Developer Mode uses both switches, named scopes, the company boundary, and revocable secrets', async () => {
  const company = db.doc('companies/pool-company');
  const globalFlag = db.doc('featureFlags/feature_flag_025');
  const fixtures = {
    'companies/pool-company': { ownerId: owner.uid, name: 'Pool Company', email: 'private@example.test' },
    'companies/other-company': { ownerId: 'other-owner', apiAccessEnabled: true },
    'featureFlags/feature_flag_025': { enabled: false },
    'users/platform': { displayName: 'Platform Admin' },
    'users/integration-manager/userAccess/pool-company': { roleId: 'integration', roleName: 'Custom', status: 'Active' },
    'users/ordinary-manager/userAccess/pool-company': { roleId: 'manager', roleName: 'Manager', status: 'Active' },
    'companies/pool-company/roles/integration': { name: 'Custom', permissionIdList: ['930'] },
    'companies/pool-company/roles/manager': { name: 'Manager', permissionIdList: ['900'] },
    'companies/pool-company/bodiesOfWater/pool-a': { name: 'Pool A', gallons: '12000', active: 'no', notes: 'private notes' },
    'companies/pool-company/bodiesOfWater/pool-b': { name: 'Pool B', waterType: 'Spa' },
    'companies/other-company/bodiesOfWater/other-pool': { name: 'Other pool' },
    'companies/pool-company/serviceStops/active': { operationStatus: 'In Progress' },
    'companies/pool-company/serviceStops/contract': { operationStatus: 'Finished', mainCompanyId: 'other-company' },
    'companies/pool-company/serviceStops/legacy': { status: 'Completed', endTime: new Date(now), serviceLocationId: 'location' },
    'companies/pool-company/serviceStops/legacy/stores/legacy-reading': {
      serviceLocationId: 'location', bodyOfWaterId: 'pool-a', readings: [{ name: 'pH', amount: 7.4 }],
    },
    'companies/pool-company/serviceStops/modern': {
      operationStatus: 'Finished', completedAt: new Date(now), serviceLocationId: 'location',
      customerId: 'customer', address: 'private address', tech: 'private employee',
    },
    'companies/pool-company/stopData/modern-data': {
      serviceStopId: 'modern', customerId: 'customer', serviceLocationId: 'location', bodyOfWaterId: 'pool-b',
      readings: [{ name: 'Chlorine', amount: 0, UOM: 'ppm', privateField: 'internal' }],
    },
    'companies/pool-company/stopData/wrong-location-data': {
      serviceStopId: 'modern', customerId: 'customer', serviceLocationId: 'foreign',
      readings: [{ name: 'Wrong location', amount: 8 }],
    },
    'companies/other-company/serviceStops/unrelated': { operationStatus: 'Finished', completedAt: new Date(now) },
  };
  const batch = db.batch();
  Object.entries(fixtures).forEach(([path, data]) => batch.set(db.doc(path), data));
  await batch.commit();

  await assert.rejects(command('list'), { code: 'failed-precondition' });
  await globalFlag.update({ enabled: true });
  await assert.rejects(command('list'), { code: 'failed-precondition' });
  await accessDenied(adminToggle(owner, true));
  assert.equal((await adminToggle(platform, true)).company.apiAccessEnabled, true);
  assert.equal((await company.get()).get('apiAccessEnabled'), true);
  await accessDenied(command('list', {}, { uid: 'ordinary-manager' }));
  await accessDenied(command('list', {}, { uid: 'integration-manager' }, 'other-company'));
  assert.deepEqual((await command('list')).keys, []);
  assert.equal((await command('list')).openapi.paths['/pools'].get['x-required-scope'], 'pools:read');

  const limited = await command('create', { name: 'Reporting', scopes: ['company:read'] }, { uid: 'integration-manager' });
  const full = await command('create', { name: 'Service sync', scopes: ['company:read', 'pools:read', 'service-stops:read'] });
  const keyDocument = db.doc(`developerApiKeys/${full.key.id}`);
  const keyRecord = (await keyDocument.get()).data();
  assert.equal(keyRecord.digest?.length, 64);
  assert.equal(JSON.stringify(keyRecord).includes(full.secret), false);
  assert.equal(JSON.stringify(await command('list')).includes(full.secret), false);
  await assert.rejects(command('revoke', { keyId: full.key.id }, { uid: 'other-owner' }, 'other-company'), { code: 'not-found' });

  const ownerStore = client(owner.uid);
  const superStore = client('yRV5Ie18rrUSxT6UkWctPc99lMJ2');
  await updateDoc(doc(ownerStore, company.path), { phoneNumber: '555-0100' });
  await updateDoc(doc(superStore, company.path), { phoneNumber: '555-0101' });
  await accessDenied(updateDoc(doc(ownerStore, company.path), { apiAccessEnabled: false }));
  await accessDenied(updateDoc(doc(superStore, company.path), { apiAccessEnabled: false }));
  await accessDenied(getDoc(doc(ownerStore, keyDocument.path)));
  await accessDenied(getDoc(doc(superStore, keyDocument.path)));
  await accessDenied(setDoc(doc(superStore, keyDocument.path), { companyId: 'other-company' }));

  assert.deepEqual((await request('/company', full.secret)).body, { id: 'pool-company', name: 'Pool Company' });
  assert.equal((await request('/company', full.secret)).headers['Cache-Control'], 'private, no-store');
  assert.equal((await request('/company')).status, 401);
  assert.equal((await request('/pools', limited.secret)).body.error.code, 'scope_required');
  assert.equal((await request('/company', full.secret, { query: { companyId: 'other-company' } })).status, 400);
  assert.equal((await request('/pools', full.secret, { method: 'POST' })).status, 405);

  const first = (await request('/pools', full.secret, { query: { limit: '1' } })).body;
  assert.deepEqual(first.data, [{ id: 'pool-a', name: 'Pool A', serviceLocationId: null, waterType: null, gallons: 12000, active: false }]);
  assert.equal((await request('/pools', full.secret, { query: { cursor: first.nextCursor } })).body.data[0].id, 'pool-b');
  assert.equal((await request('/service-stops', full.secret, { query: { cursor: first.nextCursor } })).status, 400);
  const stops = (await request('/service-stops', full.secret)).body.data;
  assert.deepEqual(stops.map(stop => stop.id), ['legacy', 'modern']);
  assert.deepEqual(stops[0].readings, [{ name: 'pH', poolId: 'pool-a', amount: '7.4', unit: null }]);
  assert.deepEqual(stops[1].readings, [{ name: 'Chlorine', poolId: 'pool-b', amount: '0', unit: 'ppm' }]);
  assert.equal(stops[1].address, undefined);
  assert.equal((await request('/service-stops', full.secret, { query: { updatedSince: '2090-01-01T00:00:00Z' } })).body.data.length, 0);
  assert.ok((await command('list')).keys.find(key => key.id === full.key.id).lastUsedAt);

  await adminToggle(platform, false);
  assert.equal((await request('/company', full.secret)).body.error.code, 'api_disabled');
  await adminToggle(platform, true);
  await globalFlag.update({ enabled: false });
  assert.equal((await request('/company', full.secret)).status, 403);
  await globalFlag.update({ enabled: true });

  const replacement = await command('rotate', { keyId: full.key.id });
  assert.equal((await request('/company', full.secret)).status, 401);
  assert.equal((await request('/company', replacement.secret)).status, 200);
  await keyDocument.update({ rateCount: REQUESTS_PER_MINUTE, rateWindow: Math.floor(now / 60000) });
  const capped = await request('/company', replacement.secret);
  assert.equal(capped.status, 429);
  assert.equal(capped.headers['Retry-After'], '60');
  now += 60000;
  assert.equal((await request('/company', replacement.secret)).status, 200);
  await command('revoke', { keyId: full.key.id });
  assert.equal((await request('/company', replacement.secret)).status, 401);
});

test('operations endpoints return only scoped and allowlisted company records', async () => {
  const companyId = 'operations-company';
  const otherCompanyId = 'separate-operations-company';
  const actor = { uid: 'operations-owner' };
  const otherActor = { uid: 'separate-operations-owner' };
  const records = [
    ['customers', 'customers', { firstName: 'Casey', lastName: 'Torres', email: 'private@example.test', linkedHomeownerUserId: 'private' }],
    ['service-locations', 'serviceLocations', { nickName: 'Main site', customerId: 'own-1', address: { city: 'Mesa', state: 'AZ', streetAddress: 'private' }, gateCode: 'private' }],
    ['bodies-of-water', 'bodiesOfWater', { name: 'Main pool', serviceLocationId: 'own-1', gallons: '12000', notes: 'private' }],
    ['equipment', 'equipment', { name: 'Circulation pump', bodyOfWaterId: 'own-1', make: 'Example', dateInstalled: new Date(now), serialNumber: 'private' }],
    ['jobs', 'workOrders', { internalId: 'J100', type: 'Maintenance', operationStatus: 'Scheduled', serviceLocationId: 'own-1', laborCost: 123, description: 'private' }],
  ];
  const batch = db.batch();
  batch.set(db.doc('featureFlags/feature_flag_025'), { enabled: true });
  batch.set(db.doc(`companies/${companyId}`), { ownerId: actor.uid, apiAccessEnabled: true });
  batch.set(db.doc(`companies/${otherCompanyId}`), { ownerId: otherActor.uid, apiAccessEnabled: true });
  for (const [_, collectionName, row] of records) {
    batch.set(db.doc(`companies/${companyId}/${collectionName}/own-1`), row);
    batch.set(db.doc(`companies/${companyId}/${collectionName}/shared-copy`), { ...row, mainCompanyId: otherCompanyId });
    batch.set(db.doc(`companies/${otherCompanyId}/${collectionName}/other-1`), row);
    batch.set(db.doc(`companies/${otherCompanyId}/${collectionName}/other-2`), row);
  }
  batch.set(db.doc(`companies/${companyId}/workOrders/received-work`), { receivedLaborContractId: 'another-company-contract' });
  batch.set(db.doc(`companies/${companyId}/jobs/retired-storage-path`), { internalId: 'OLD' });
  await batch.commit();

  const integration = await command('create', { name: 'Operations sync', scopes }, actor, companyId);
  const other = await command('create', { name: 'Company B sync', scopes }, otherActor, otherCompanyId);
  const legacy = await command('create', { name: 'Existing pool key', scopes: ['pools:read'] }, actor, companyId);
  for (const [route] of records) {
    const path = `/${route}`;
    const own = await request(path, integration.secret);
    assert.equal(own.status, 200, route);
    assert.deepEqual(own.body.data.map(row => row.id), ['own-1'], route);
    assert.equal(JSON.stringify(own.body).includes('private'), false, route);
    const pageSchemaName = openapi.paths[path].get.responses[200].content['application/json'].schema.$ref.split('/').pop();
    const rowSchemaName = openapi.components.schemas[pageSchemaName].properties.data.items.$ref.split('/').pop();
    assert.deepEqual(Object.keys(own.body.data[0]).sort(), openapi.components.schemas[rowSchemaName].required.slice().sort());
    const otherPage = await request(path, other.secret, { query: { limit: '1' } });
    assert.equal(otherPage.body.data[0].id, 'other-1');
    assert.ok(otherPage.body.nextCursor);
    assert.equal((await request(path, integration.secret, { query: { cursor: otherPage.body.nextCursor } })).status, 400);
  }
  const poolAlias = await request('/pools', legacy.secret);
  assert.deepEqual(poolAlias.body, (await request('/bodies-of-water', legacy.secret)).body);
  assert.equal((await request('/customers', legacy.secret)).status, 403);
});

test('company read limits are shared across keys and usage rolls over in UTC', async () => {
  now = Date.UTC(2026, 8, 29, 23, 59);
  const companyId = 'metered-company';
  const actor = { uid: 'metered-owner' };
  const company = db.doc(`companies/${companyId}`);
  await company.set({ ownerId: actor.uid, apiAccessEnabled: true });
  await db.doc('featureFlags/feature_flag_025').set({ enabled: true });
  await accessDenied(adminUsage('getUsage', companyId, {}, actor));
  await accessDenied(adminUsage('setReadLimits', companyId, { readLimits: { day: 0, month: null, year: null } }, actor));
  await assert.rejects(adminUsage('setReadLimits', companyId, { readLimits: { day: -1, month: 2, year: null } }), { code: 'invalid-argument' });
  await adminUsage('setReadLimits', companyId, { readLimits: { day: 2, month: 3, year: 4 } });
  const first = await command('create', { name: 'First', scopes: ['company:read'] }, actor, companyId);
  const second = await command('create', { name: 'Second', scopes: ['company:read'] }, actor, companyId);
  const read = secret => request('/company', secret);
  assert.equal((await request('/company', first.secret, { method: 'DELETE' })).status, 405);
  assert.equal((await request('/company', first.secret, { query: { extra: 'test' } })).status, 400);
  assert.equal((await request('/customers', first.secret)).status, 403);

  const admitted = await Promise.all([read(first.secret), read(second.secret), read(first.secret)]);
  assert.deepEqual(admitted.map(result => result.status).sort(), [200, 200, 429]);
  const blocked = admitted.find(result => result.status === 429);
  assert.equal(blocked.body.error.code, 'company_read_limit');
  assert.equal(blocked.headers['Retry-After'], '60');
  const getUsage = async () => (await adminUsage('getUsage', companyId)).usage;
  let usage = await getUsage();
  assert.deepEqual([usage.day.reads, usage.month.reads, usage.year.reads], [2, 2, 2]);
  for (const period of Object.values(usage)) assert.deepEqual([period.writes, period.deletes], [0, 0]);

  const ownerStore = client(actor.uid);
  const platformOwnerId = 'yRV5Ie18rrUSxT6UkWctPc99lMJ2';
  const superStore = clients.find(({ app }) => app.name === platformOwnerId)?.store ?? client(platformOwnerId);
  const usagePath = `developerApiUsage/${companyId}`;
  await accessDenied(getDoc(doc(ownerStore, usagePath)));
  await accessDenied(setDoc(doc(ownerStore, usagePath), { readLimits: { day: null } }));
  await accessDenied(getDoc(doc(superStore, usagePath)));
  await accessDenied(setDoc(doc(superStore, usagePath), { readLimits: { day: null } }));

  now = Date.UTC(2026, 8, 30);
  assert.equal((await read(second.secret)).status, 200);
  assert.equal((await read(second.secret)).status, 429);
  usage = await getUsage();
  assert.deepEqual([usage.day.reads, usage.month.reads, usage.year.reads], [1, 3, 3]);
  now = Date.UTC(2026, 9, 1);
  assert.equal((await read(first.secret)).status, 200);
  assert.equal((await read(second.secret)).status, 429);
  usage = await getUsage();
  assert.deepEqual([usage.day.reads, usage.month.reads, usage.year.reads], [1, 1, 4]);
  now = Date.UTC(2027, 0, 1);
  assert.equal((await read(first.secret)).status, 200);
  usage = await getUsage();
  assert.deepEqual([usage.day.reads, usage.month.reads, usage.year.reads], [1, 1, 1]);
});
