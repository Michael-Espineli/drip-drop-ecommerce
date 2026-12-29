const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createCustomerBillingReadiness } = require('./customerBillingReadiness');
const { MemoryFirestore } = require('./testSupport/memoryFirestore');

class ReadinessFirestore extends MemoryFirestore {
  query(...args) {
    const query = super.query(...args);
    return { ...query, select: () => query };
  }
}

const makeStore = () => new ReadinessFirestore({
  'companies/company': { ownerId: 'owner', stripeConnectedAccountId: 'acct_current' },
  'companies/company/roles/finance': { name: 'Finance', permissionIdList: ['400'] },
  'companies/company/roles/office': { name: 'Office', permissionIdList: ['430'] },
  'users/finance/userAccess/company': { roleId: 'finance', roleName: 'Finance', status: 'Active' },
  'users/office/userAccess/company': { roleId: 'office', roleName: 'Office', status: 'Active' },
  'users/revoked/userAccess/company': { roleId: 'finance', roleName: 'Finance', status: 'Revoked' },
  'salesBillingProfiles/shared': { companyId: 'company', customerId: 'shared', customerUserId: 'shared-user', status: 'active' },
  'salesBillingProfiles/shared-alias': { companyId: 'company', customerUserId: 'shared-user', status: 'active' },
  'salesBillingProfiles/legacy': { companyId: 'company', customerId: 'legacy', status: 'active' },
  'salesBillingProfiles/archived': { companyId: 'company', customerId: 'archived', status: 'Inactive' },
  'salesPaymentProfiles/shared': { companyId: 'company', stripeConnectedAccountId: 'acct_current', customerId: 'shared', stripeCustomerId: 'cus_shared' },
  'salesPaymentProfiles/shared/methods/ready': { status: 'ready', last4: '0000' },
  'salesPaymentProfiles/new': { companyId: 'company', stripeConnectedAccountId: 'acct_current', customerId: 'new', stripeCustomerId: 'cus_new' },
  'salesPaymentProfiles/new/methods/ready': { status: 'ready' },
  'salesPaymentProfiles/new/methods/also-ready': { status: 'ready' },
  'salesPaymentProfiles/pending': { companyId: 'company', stripeConnectedAccountId: 'acct_current', customerId: 'pending', stripeCustomerId: 'cus_pending' },
  'salesPaymentProfiles/pending/methods/waiting': { status: 'requires_action' },
  'salesPaymentProfiles/pending/setupAttempts/session': { status: 'complete' },
  'salesPaymentProfiles/previous-account': { companyId: 'company', stripeConnectedAccountId: 'acct_previous', customerId: 'old', stripeCustomerId: 'cus_old' },
  'salesPaymentProfiles/previous-account/methods/ready': { status: 'ready' },
  'salesPaymentProfiles/cross-company': { companyId: 'different', stripeConnectedAccountId: 'acct_current', customerId: 'foreign', stripeCustomerId: 'cus_foreign' },
  'salesPaymentProfiles/cross-company/methods/ready': { status: 'ready' },
});
const request = (uid, companyId = 'company') => ({ auth: uid ? { uid } : undefined, data: { companyId } });

test('counts verified saved methods and legacy profiles once per customer on the current account', async () => {
  const db = makeStore();
  const result = await createCustomerBillingReadiness(db)(request('finance'));
  assert.deepEqual(result, { billingProfileCount: 3, savedMethodCustomerCount: 2 });
  assert(!db.readLog.some((read) => /previous-account|cross-company|setupAttempts/.test(read.path)));
});

test('rejects unauthenticated, nonfinance, revoked and cross-company requests before reading billing profiles', async () => {
  const db = makeStore();
  const getReadiness = createCustomerBillingReadiness(db);
  await assert.rejects(getReadiness(request(null)), { code: 'unauthenticated' });
  await assert.rejects(getReadiness(request('office')), { code: 'permission-denied' });
  await assert.rejects(getReadiness(request('revoked')), { code: 'permission-denied' });
  await assert.rejects(getReadiness(request('finance', 'different')), { code: 'permission-denied' });
  assert(!db.readLog.some((read) => read.path.startsWith('sales')));
});
