const { test } = require('node:test');
const assert = require('node:assert/strict');
const admin = require('firebase-admin');
const { randomUUID } = require('node:crypto');
const { createDevCompanyMockData, mockCompanyKey } = require('./devCompanyMockData');
const { createDevCompanyReset } = require('./devCompanyReset');

test('the dev reset clears the chosen workspace and restores signup defaults', {
  skip: !process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST,
  timeout: 120000,
}, async () => {
  const projectId = 'the-pool-app-dev';
  const app = admin.initializeApp({ projectId });
  const db = app.firestore();
  const id = `reset_fixture_${randomUUID().slice(0, 12)}`;
  const owner = `${id}_owner`, other = `${id}_other`, staff = `${id}_staff`;
  const company = db.collection('companies').doc(id);
  const outsider = db.collection('companies').doc(other);
  const key = mockCompanyKey(id), mockUid = `dev_mock_${key}_homeowner`;
  const email = `peter.parker@${key}.example.test`;
  const stamp = new Date('2026-12-10T20:00:00Z');
  const auth = app.auth();
  const call = (extra = {}, uid = owner) => ({ auth: { uid }, data: { companyId: id, ...extra } });
  const { writeCompanyStartupDefaults } = require('./callableFunctions/general');
  let deletedFilesFor;
  const reset = createDevCompanyReset(db, {
    projectId, restoreDefaults: writeCompanyStartupDefaults, authAdmin: () => auth,
    deleteCompanyFiles: async id => { deletedFilesFor = id; },
  });
  try {
    const batch = db.batch();
    batch.set(company, { id, ownerId: owner, name: 'Fixture Pools', stripeConnectedAccountId: 'acct_demo', customerBillingEnabled: true });
    batch.set(company.collection('subscriptions').doc('plan'), { name: 'Free' });
    batch.set(company.collection('customers').doc('manual'), { id: 'manual', firstName: 'Hand-entered' });
    batch.set(company.collection('customers').doc('manual').collection('attachments').doc('file'), { name: 'Demo file' });
    batch.set(company.collection('companyUsers').doc('staff-member'), { userId: staff, roleName: 'Tech' });
    batch.set(db.doc(`users/${staff}/userAccess/${id}`), { companyId: id, roleName: 'Tech' });
    batch.set(db.doc(`users/${staff}/userAccess/${other}`), { companyId: other, roleName: 'Tech' });
    batch.set(db.doc(`users/${mockUid}`), { email, devMockData: true });
    batch.set(db.doc(`salesInvoices/${other}`), { companyId: other, status: 'open' });
    batch.set(db.doc(`homeownerServiceLocations/${id}_independent`), { companyId: id, source: 'homeowner' });
    batch.set(db.doc(`homeownerServiceLocations/${id}_projection`), { companyId: id, source: 'company' });
    batch.set(outsider, { id: other, ownerId: owner });
    await batch.commit();
    await auth.createUser({ uid: mockUid, email, password: 'mock-test-29' });
    const seed = createDevCompanyMockData(db, { projectId, now: () => stamp });
    const seeded = await seed(call({ days: 14 }));
    assert.equal(seeded.historyWeekdays, 10);
    assert.equal((await company.collection('customers').get()).size, 76);
    assert.equal((await company.collection('stopData').get()).size, 150);
    await assert.rejects(reset(call({ confirmation: 'RESET' }, other)), { code: 'permission-denied' });
    await assert.rejects(reset(call({ confirmation: 'reset' })), { code: 'invalid-argument' });
    await assert.rejects(createDevCompanyReset(db, { projectId: 'the-pool-app-3e652' })(call({ confirmation: 'RESET' })),
      { code: 'failed-precondition' });
    await assert.rejects(createDevCompanyReset(db, { projectId, deleteCompanyFiles: async () => { throw Error('Test upload cleanup failure'); } })(
      call({ confirmation: 'RESET' })), /Test upload cleanup failure/);
    await assert.rejects(seed(call({ action: 'setup' })), { code: 'failed-precondition' });
    assert.deepEqual(await reset(call({ confirmation: 'RESET' })), { reset: true });
    assert.equal(deletedFilesFor, id);
    for (const path of ['customers', 'recurringRoutes', 'activeRoutes', 'serviceStops', 'stopData']) {
      assert.ok((await company.collection(path).get()).empty);
    }
    assert.ok(!(await company.collection('customers').doc('manual').collection('attachments').doc('file').get()).exists);
    assert.ok((await db.collection('salesInvoices').where('companyId', '==', id).get()).empty);
    assert.ok((await db.doc(`salesInvoices/${other}`).get()).exists);
    assert.ok((await db.doc(`homeownerServiceLocations/${id}_independent`).get()).exists);
    assert.ok(!(await db.doc(`homeownerServiceLocations/${id}_projection`).get()).exists);
    assert.ok(!(await db.doc(`users/${staff}/userAccess/${id}`).get()).exists);
    assert.ok((await db.doc(`users/${staff}/userAccess/${other}`).get()).exists);
    assert.ok((await db.doc(`users/${owner}/userAccess/${id}`).get()).exists);
    assert.ok((await company.collection('subscriptions').doc('plan').get()).exists);
    assert.equal((await company.get()).data().stripeConnectedAccountId, 'acct_demo');
    assert.equal((await company.get()).data().customerBillingEnabled, false);
    assert.equal((await company.collection('settings').doc('companyWide').get()).data().customerBillingEnabled, false);
    assert.equal((await company.collection('roles').get()).size, 5);
    assert.equal((await company.collection('companyUsers').get()).size, 1);
    assert.equal((await company.collection('settings').doc('startupGuide').get()).data().startupOptions.mode, 'defaults');
    await assert.rejects(auth.getUser(mockUid), { code: 'auth/user-not-found' });
    const regenerated = await seed(call({ action: 'setup' }));
    assert.equal(regenerated.customers, 75);
    assert.equal((await company.collection('customers').get()).size, 75);
    assert.ok((await company.collection('stopData').get()).empty);
  } finally {
    await app.delete();
  }
});
