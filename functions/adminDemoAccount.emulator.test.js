const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const admin = require('firebase-admin');
const { createAdminDemoAccount } = require('./adminDemoAccount');
const { createAdminCompanyDemoData } = require('./adminCompanyDemoData');

const localHost = value => /^(127\.0\.0\.1|localhost):\d+$/.test(value || '');

test('an admin can provision a demo-only owner and workspace and retry safely after a partial failure', {
  skip: !localHost(process.env.FIRESTORE_EMULATOR_HOST) || !localHost(process.env.FIREBASE_AUTH_EMULATOR_HOST),
  timeout: 60000,
}, async () => {
  const app = admin.initializeApp({ projectId: 'demo-dripdrop-admin-demo-accounts' });
  const db = app.firestore();
  const authAdmin = app.auth();
  const { writeCompanyStartupDefaults } = require('./callableFunctions/general');
  const projectId = 'the-pool-app-3e652';
  const auth = { uid: 'admin-demo-fixture', token: { admin: true } };
  const password = randomBytes(24).toString('hex') + '!aA1';
  const data = { companyName: 'Blue Pool Demo', ownerName: 'Riley Owner', requestId: randomUUID(), password };
  let failDefaults = true;
  const create = createAdminDemoAccount(db, {
    projectId, authAdmin: () => authAdmin,
    restoreDefaults: async options => {
      if (failDefaults) throw new Error('Fixture startup failure');
      return writeCompanyStartupDefaults(options);
    },
  });

  try {
    await assert.rejects(create({ data }), { code: 'unauthenticated' });
    await assert.rejects(create({ auth: { uid: 'ordinary-owner' }, data }), { code: 'permission-denied' });
    await assert.rejects(create({ auth, data: { ...data, password: 'weak' } }), { code: 'invalid-argument' });
    assert.equal((await authAdmin.listUsers()).users.length, 0);

    await assert.rejects(create({ auth, data }), /Fixture startup failure/);
    const usersAfterFailure = (await authAdmin.listUsers()).users;
    assert.equal(usersAfterFailure.length, 1);
    const [disabledLogin] = usersAfterFailure;
    assert.equal(disabledLogin.disabled, true);
    assert.ok((await db.collection('companies').get()).empty);
    assert.ok(!(await db.doc(`users/${disabledLogin.uid}`).get()).exists);

    failDefaults = false;
    const [result, retry] = await Promise.all([create({ auth, data }), create({ auth, data })]);
    assert.deepEqual(result, retry);
    assert.equal(result.email, disabledLogin.email);
    assert.equal(Object.hasOwn(result, 'password'), false);
    await assert.rejects(create({ auth, data: { ...data, companyName: 'Different Demo' } }), { code: 'already-exists' });
    const company = db.doc(`companies/${result.companyId}`);
    const profile = db.doc(`users/${disabledLogin.uid}`);
    const co = (await company.get()).data();
    assert.equal(co.ownerId, profile.id);
    assert.equal(co.hideFromBrowse, true);
    assert.equal(co.publicProfileDisabled, true);
    assert.equal(co.customerBillingEnabled, false);
    assert.equal(co.stripeConnectedAccountId, undefined);
    assert.equal(co.stripeConnectAccountStatus, 'Not Started');
    assert.equal(co.yelpURL, '');
    assert.equal(co.websiteURL, '');
    assert.equal((await company.collection('companyUsers').get()).size, 1);
    assert.equal((await company.collection('roles').get()).size, 5);
    const subscription = (await company.collection('subscriptions').doc('demo-free').get()).data();
    assert.equal(subscription.name, 'Free');
    assert.equal(subscription.status, 'active');
    for (const field of ['description', 'stripeCustomerId', 'stripePriceId', 'stripeProductId', 'stripeSubscriptionId']) {
      assert.equal(subscription[field], '');
    }
    assert.equal((await db.collection('companies').get()).size, 1);
    assert.equal((await profile.get()).data().recentlySelectedCompany, company.id);
    assert.equal((await profile.get()).data().accountType, 'Company');
    assert.equal((await profile.collection('userAccess').doc(company.id).get()).data().roleId, '1');
    const login = await authAdmin.getUser(profile.id);
    assert.equal(login.disabled, false);
    assert.equal(login.emailVerified, true);
    assert.equal(login.customClaims?.admin, undefined);
    const stored = (await db.doc(`devCompanyDataOperations/${company.id}`).get()).data();
    assert.equal(stored.demoOwnerId, profile.id);
    assert.ok(!JSON.stringify(stored).includes(password));

    const manage = createAdminCompanyDemoData(db, { projectId, restoreDefaults: writeCompanyStartupDefaults, deleteCompanyFiles: async () => {} });
    await company.collection('customers').doc('walkthrough').set({ name: 'Hand-entered demo customer' });
    assert.deepEqual(await manage({ auth, data: { companyId: company.id, action: 'reset', confirmation: `RESET ${company.id}` } }), { reset: true });
    assert.ok((await company.collection('customers').get()).empty);
    const signIn = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: result.email, password, returnSecureToken: true }),
    });
    assert.equal(signIn.status, 200);
    assert.equal((await signIn.json()).localId, profile.id);
  } finally {
    await app.delete();
  }
});
