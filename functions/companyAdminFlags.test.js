const assert = require('node:assert/strict');
const { after, beforeEach, test } = require('node:test');
const admin = require('firebase-admin');
const { MemoryFirestore } = require('./testSupport/memoryFirestore');

admin.initializeApp({ projectId: 'demo-company-admin-flags' });
const db = admin.firestore();
let memory;
db.collection = path => ({
  doc(id) {
    const ref = memory.collection(path).doc(id);
    return { ...ref, update: updates => ref.set(updates, { merge: true }) };
  },
});
const { updateCompanyAdminFlags } = require('./callableFunctions/general');
const adminAuth = { uid: 'platform-admin', token: { admin: true } };
const companyPath = 'companies/pool-co';
const planPath = companyPath + '/subscriptions/plan';
const save = (customerLimitOverride, auth = adminAuth) => updateCompanyAdminFlags.run({
  auth, data: { companyId: 'pool-co', customerLimitOverride },
});

beforeEach(() => {
  memory = new MemoryFirestore({
    [companyPath]: { ownerId: 'owner', timeZone: 'America/Los_Angeles', stripeSubscriptionId: 'sub_existing' },
    [planPath]: { status: 'active', dripDropSubscriptionId: 'plan' },
    'users/platform-admin': { name: 'Platform Admin' },
    'users/owner': { accountType: 'Admin' },
  });
});
after(() => admin.app().delete());

test('only a verified platform admin can change the customer limit override', async () => {
  await assert.rejects(save({ mode: 'on' }, null), { code: 'unauthenticated' });
  await assert.rejects(save({ mode: 'on' }, { uid: 'owner', token: {} }), { code: 'permission-denied' });
  assert.equal(memory.records.get(companyPath).customerLimitOverride, undefined);
});

test('a dated override expires at the start of the next company day, including across daylight saving changes', async (context) => {
  context.mock.method(Date, 'now', () => Date.parse('2027-03-15T05:30:00Z'));
  const { company } = await save({ mode: 'until', throughDate: '2027-03-14', expiresAtMillis: 1 });
  assert.deepEqual(company.customerLimitOverride, {
    mode: 'until', throughDate: '2027-03-14', timeZone: 'America/Los_Angeles',
    expiresAtMillis: Date.parse('2027-03-15T07:00:00Z'),
  });
  assert.deepEqual(memory.records.get(companyPath).customerLimitOverride, company.customerLimitOverride);
  assert.equal(memory.records.get(companyPath).adminFlagsUpdatedBy, 'platform-admin');

  await save({ mode: 'on' });
  assert.deepEqual(memory.records.get(companyPath).customerLimitOverride, { mode: 'on' });
  await save({ mode: 'off' });
  assert.deepEqual(memory.records.get(companyPath).customerLimitOverride, { mode: 'off' });
  assert.equal(memory.records.get(companyPath).stripeSubscriptionId, 'sub_existing');
  assert.deepEqual(memory.records.get(planPath), { status: 'active', dripDropSubscriptionId: 'plan' });
});

test('rejects unsupported modes, invalid dates, and expired dates without saving', async (context) => {
  context.mock.method(Date, 'now', () => Date.parse('2027-03-15T07:00:00Z'));
  for (const override of [null, { mode: 'forever' }, { mode: 'until' },
    { mode: 'until', throughDate: '2027-04-31' }, { mode: 'until', throughDate: '2027-03-14' }]) {
    await assert.rejects(save(override), { code: 'invalid-argument' });
  }
  assert.equal(memory.records.get(companyPath).customerLimitOverride, undefined);
});
