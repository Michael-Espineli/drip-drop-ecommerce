const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MemoryFirestore } = require('./testSupport/memoryFirestore');
const { createDevHomeownerBilling } = require('./devHomeownerBilling');
const { createManualRecurringBilling } = require('./manualRecurringBilling');
const { createDevMockAccountingPreview } = require('./devMockAccountingPreview');

const now = () => new Date('2026-12-09T20:00:00Z');
const request = (data = {}, uid = 'owner') => ({ auth: { uid }, data: { companyId: 'company', ...data } });
function fixture(projectId = 'the-pool-app-dev', provisionPending = false) {
  const db = new MemoryFirestore({ 'companies/company': { ownerId: 'owner', name: 'Test Pools', timeZone: 'America/Los_Angeles' } });
  const transact = db.runTransaction.bind(db);
  db.runTransaction = callback => transact(tx => callback({ ...tx, getAll: (...refs) => Promise.all(refs.map(tx.get)), create: tx.set }));
  const account = { id: 'acct_mock', charges_enabled: true, capabilities: { card_payments: 'active', us_bank_account_ach_payments: 'active' } };
  let created = 0;
  const stripeProvider = () => ({ customers: { create: async () => ({ id: 'cus_demo' }) }, accounts: {
    retrieve: async () => account,
    create: async input => {
      assert.equal(input.metadata.devMockBilling, 'true');
      created++;
      return provisionPending ? { ...account, metadata: input.metadata, charges_enabled: false } : account;
    },
    update: async (id, input) => {
      assert.equal(id, account.id);
      assert.equal(input.individual.verification.document.front, 'file_identity_document_success');
      assert.equal(input.individual.address.line1, 'address_full_match_sync');
      return account;
    },
  } });
  const users = new Map();
  const authAdmin = () => ({
    getUser: async uid => {
      if (users.has(uid)) return users.get(uid);
      throw Object.assign(new Error('Missing user'), { code: 'auth/user-not-found' });
    },
    createUser: async user => users.set(user.uid, user),
    updateUser: async (uid, fields) => users.set(uid, { ...users.get(uid), ...fields }),
  });
  return { db, run: createDevHomeownerBilling(db, { now, projectId, stripeProvider, authAdmin }), users, accountCount: () => created };
}

test('mock homeowner can receive a real recurring invoice with the separately billed dosage exactly once', async () => {
  const { db, run, users, accountCount } = fixture();
  const first = await run(request());
  assert.equal(first.amountCents, 16000);
  assert.equal(first.achAvailable, true);
  assert.equal(users.size, 1);
  const [user] = users.values();
  assert.equal(user.email, first.email);
  assert.equal(user.emailVerified, true);
  assert.equal(user.password, first.password);
  assert.ok(first.email.endsWith('.example.test'));
  const invoice = db.records.get(`salesInvoices/${first.invoiceId}`);
  assert.equal(invoice.customerUserId, user.uid);
  assert.equal(invoice.lineItems.length, 2);
  assert.match(invoice.lineItems[1].name, /chlorine/i);
  assert.equal(invoice.lineItems[1].totalAmountCents, 1500);
  assert.equal(invoice.lineItems[1].quantity, 2.5);
  assert.equal(invoice.receiptsEnabled, false);
  assert.equal(invoice.sentAt, undefined);
  const subscriptionId = invoice.billingSubscriptionId;
  const plan = db.records.get(`salesBillingSubscriptions/${subscriptionId}`);
  assert.equal(plan.stripeCustomerId, 'cus_demo');
  assert.equal(plan.manualBillingEnabled, false);
  await assert.rejects(createManualRecurringBilling(db, now).generate({
    subscriptionId, companyId: 'company', uid: 'owner', expectedPeriodStartMillis: plan.manualBillingNextPeriodStart.getTime(),
  }), { code: 'failed-precondition' });
  const retry = await run(request());
  assert.equal(retry.invoiceId, first.invoiceId);
  assert.notEqual(retry.password, first.password);
  assert.equal([...db.records.keys()].filter(path => path.startsWith('recurringChemicalCharges/')).length, 1);
  const second = await run(request({ afterInvoiceId: first.invoiceId }));
  assert.notEqual(second.invoiceId, first.invoiceId);
  assert.equal(second.amountCents, 16000);
  assert.equal((await run(request({ afterInvoiceId: first.invoiceId }))).invoiceId, second.invoiceId);
  assert.equal([...db.records.keys()].filter(path => path.startsWith('recurringChemicalCharges/')).length, 2);
  assert.equal(accountCount(), 1);

  const accounting = createDevMockAccountingPreview(db, 'the-pool-app-dev');
  const preview = await accounting(request({ kind: 'backfill', from: '2026-12-01', through: '2026-12-09' }));
  assert.deepEqual(preview.rows.map(row => row.status), ['amountsMatch', 'missing']);
});

test('dev and owner gates precede Stripe and preserve existing billing setup', async () => {
  const prod = fixture('the-pool-app-3e652');
  await assert.rejects(prod.run(request()), { code: 'failed-precondition' });
  assert.equal(prod.accountCount(), 0);
  const dev = fixture();
  await assert.rejects(dev.run(request({}, 'different-owner')), { code: 'permission-denied' });
  dev.db.set('salesInvoices/regular', { companyId: 'company', totalAmountCents: 25000 });
  await assert.rejects(dev.run(request()), { code: 'failed-precondition' });
  assert.equal(dev.accountCount(), 0);
  assert.equal(dev.users.size, 0);
  assert.equal(dev.db.records.get('companies/company').customerBillingEnabled, undefined);
});

test('an incomplete sandbox account is verified and the saved account is used for the next run', async () => {
  const { db, run, accountCount } = fixture('the-pool-app-dev', true);
  const first = await run(request());
  assert.equal(first.achAvailable, true);
  assert.equal(db.records.get('devMockBillingScenarios/company').stripeSetup.accountId, 'acct_mock');
  assert.equal((await run(request())).invoiceId, first.invoiceId);
  assert.equal(accountCount(), 1);
});
