const { test } = require('node:test');
const assert = require('node:assert/strict');
const admin = require('firebase-admin');
const { randomUUID } = require('node:crypto');
const { createDevCompanyMockData, mockCompanyKey } = require('./devCompanyMockData');
const { createDevCompanyReset } = require('./devCompanyReset');
const { createAdminCompanyDemoData } = require('./adminCompanyDemoData');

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

test('production admin demo tools enroll an unused company and reset only its workspace', {
  skip: !/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || ''),
  timeout: 120000,
}, async () => {
  const app = admin.initializeApp({ projectId: 'demo-dripdrop-company-data' });
  const db = app.firestore();
  const id = `demo_fixture_${randomUUID().slice(0, 12)}`;
  const other = `${id}_other`, owner = `${id}_owner`, staff = `${id}_staff`;
  const company = db.collection('companies').doc(id);
  const unrelated = db.doc(`companies/${other}/customers/live`);
  const settings = company.collection('settings');
  const adminAuth = { uid: 'demo-admin', token: { admin: true } };
  const call = (action, extra, auth = adminAuth) => ({ auth, data: { companyId: id, action, ...extra } });
  const confirmation = { confirmation: `RESET ${id}` };
  const { writeCompanyStartupDefaults } = require('./callableFunctions/general');
  let failFileCleanup = true;
  const manage = createAdminCompanyDemoData(db, {
    projectId: 'the-pool-app-3e652',
    now: () => new Date('2026-12-10T20:00:00Z'),
    restoreDefaults: writeCompanyStartupDefaults,
    authAdmin: () => { throw Error('Demo reset tried to access Firebase Auth'); },
    deleteCompanyFiles: async companyId => {
      assert.equal(companyId, id);
      if (failFileCleanup) throw Error('Test upload cleanup failure');
    },
  });

  try {
    const batch = db.batch();
    batch.set(company, { name: 'Demo Fixture Pools', ownerId: owner, stripeConnectedAccountId: 'acct_unconfigured', stripeConnectedAccountStatus: 'Not Started' });
    batch.set(company.collection('subscriptions').doc('free'), { name: 'Free' });
    batch.set(company.collection('companyUsers').doc('owner'), { userId: owner, roleId: '1' });
    batch.set(company.collection('adminNotes').doc('note'), { description: 'Retain admin note' });
    batch.set(company.collection('companyHistory').doc('history'), { description: 'Retain admin history' });
    batch.set(db.doc('universal/settings/readingTemplates/fixture-ph'), { name: 'pH', UOM: 'pH' });
    batch.set(db.doc(`companies/${other}`), { name: 'Live Fixture Pools', ownerId: owner });
    batch.set(unrelated, { name: 'Outside demo workspace' });
    batch.set(db.doc(`salesInvoices/${other}`), { companyId: other, status: 'open' });
    await batch.commit();

    await assert.rejects(manage({ ...call('setup'), auth: undefined }), { code: 'unauthenticated' });
    await assert.rejects(manage(call('setup', {}, { uid: owner })), { code: 'permission-denied' });
    await assert.rejects(manage(call('history', { days: 91 })), { code: 'invalid-argument' });
    await assert.rejects(manage(call('reset', confirmation)), { code: 'failed-precondition' });
    await assert.rejects(manage(call('setup', { companyId: other })), { code: 'failed-precondition' });
    assert.ok((await unrelated.get()).exists);
    const emailConnection = db.doc(`emailWorkflowConnections/${id}`);
    await emailConnection.set({ deliveryMethod: 'forwarding' });
    await assert.rejects(manage(call('setup')), /without an active email connection/);
    await emailConnection.set({ deliveryMethod: 'off' });

    const setup = await manage(call('setup'));
    assert.equal(setup.customers, 75);
    assert.equal((await company.get()).data().hideFromBrowse, true);
    assert.equal((await company.collection('stopData').get()).size, 0);
    const history = await manage(call('history', { days: 7 }));
    assert.equal(history.historyWeekdays, 5);
    assert.equal((await company.collection('stopData').get()).size, 75);
    assert.equal((await manage(call('history', { days: 7 }))).created, 0);

    await company.collection('customers').doc('manual').set({ name: 'Hand-entered demo customer' });
    await company.collection('companyUsers').doc('staff').set({ userId: staff });
    const staffAccess = db.doc(`users/${staff}/userAccess/${id}`);
    const otherAccess = db.doc(`users/${staff}/userAccess/${other}`);
    await staffAccess.set({ companyId: id });
    await otherAccess.set({ companyId: other });
    await assert.rejects(manage(call('reset', { confirmation: `RESET ${other}` })), { code: 'invalid-argument' });
    await company.update({ stripeConnectedAccountStatus: 'Ready' });
    await assert.rejects(manage(call('reset', confirmation)), { code: 'failed-precondition' });
    assert.equal((await company.collection('customers').get()).size, 76);
    await company.update({ stripeConnectedAccountStatus: 'Not Started' });

    await assert.rejects(manage(call('reset', confirmation)), /Test upload cleanup failure/);
    await assert.rejects(manage(call('setup')), { code: 'failed-precondition' });
    failFileCleanup = false;
    assert.deepEqual(await manage(call('reset', confirmation)), { reset: true });
    for (const collection of ['customers', 'serviceStops', 'stopData', 'activeRoutes', 'recurringRoutes', 'workOrders']) {
      assert.ok((await company.collection(collection).get()).empty);
    }
    for (const collection of ['salesInvoices', 'salesAgreements', 'chats', 'homeownerServiceRequests']) {
      assert.ok((await db.collection(collection).where('companyId', '==', id).get()).empty);
    }
    assert.equal((await settings.doc('startupGuide').get()).data().startupOptions.mode, 'defaults');
    assert.equal((await settings.doc('emailConfiguration').get()).data().emailIsOn, false);
    assert.equal((await settings.doc('readings').collection('readings').get()).docs[0].data().readingsTemplateId, 'fixture-ph');
    assert.equal((await db.collection('universal/settings/readingTemplates').get()).size, 1);
    assert.equal((await company.collection('roles').get()).size, 5);
    assert.deepEqual((await company.collection('companyUsers').get()).docs.map(doc => doc.data().userId), [owner]);
    assert.equal((await db.doc(`users/${owner}/userAccess/${id}`).get()).data().roleName, 'Owner');
    assert.ok(!(await db.doc(`users/${adminAuth.uid}/userAccess/${id}`).get()).exists);
    assert.ok(!(await staffAccess.get()).exists);
    assert.ok((await otherAccess.get()).exists);
    assert.ok((await company.collection('subscriptions').doc('free').get()).exists);
    assert.ok((await company.collection('adminNotes').doc('note').get()).exists);
    assert.ok((await company.collection('companyHistory').doc('history').get()).exists);
    assert.ok((await unrelated.get()).exists);
    assert.ok((await db.doc(`salesInvoices/${other}`).get()).exists);
    assert.equal((await manage(call('setup'))).customers, 75);
  } finally {
    await app.delete();
  }
});
