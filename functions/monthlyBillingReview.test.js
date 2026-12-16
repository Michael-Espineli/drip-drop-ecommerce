const assert = require('node:assert/strict');
const { test } = require('node:test');
const { MemoryFirestore } = require('./testSupport/memoryFirestore');
const { createMonthlyBillingReview } = require('./monthlyBillingReview');

const november = new Date('2026-11-21T12:00:00Z');
const december = new Date('2026-12-12T12:00:00Z');
const company = 'companies/pools';
const terms = { chemicalBillingMode: 'mixed', chemicalBillingMixedSelectionMode: 'separatelyBilled', separatelyBilledChemicalIds: ['chlorine'] };
const accepted = { companyId: 'pools', status: 'accepted', sourceType: 'recurringService', customerId: 'home', customerName: 'Pool Customer' };
const invoice = { companyId: 'pools', agreementId: 'chem', billingSubscriptionId: 'plan', currency: 'usd', status: 'open',
  totalAmountCents: 14000, amountDueCents: 14000, chemicalCustomerPaymentRequired: true,
  lineItems: [{ type: 'service', totalAmountCents: 12500 }, { type: 'chemical', totalAmountCents: 1500 }] };
const ownerRequest = { auth: { uid: 'owner' }, data: { companyId: 'pools' } };

function fixture() {
  return new MemoryFirestore({
    'featureFlags/feature_flag_004': { enabled: true },
    [company]: { ownerId: 'owner', customerBillingEnabled: true, billingTimeZone: 'America/Los_Angeles' },
    'companies/other': { ownerId: 'other-owner', customerBillingEnabled: true },
    'chemicalBillingPolicies/pools': { enabled: true, enabledAt: november },
    [`${company}/settings/dosages/dosages/chlorine`]: { name: 'Liquid chlorine', priceCents: 0 },
    [`${company}/settings/dosages/dosages/salt`]: { name: 'Salt', priceCents: 0 },
    'users/viewer/userAccess/pools': { active: true, roleId: 'finance' },
    [`${company}/roles/finance`]: { name: 'Finance reader', permissionIdList: ['400'] },
    'salesAgreements/chem': { ...accepted, acceptedSnapshot: { chemicalTerms: terms }, chemicalBillingMode: 'includedAll', billingSubscriptionId: 'plan' },
    'salesAgreements/no-plan': accepted,
    'salesAgreements/lead-estimate': { ...accepted, sourceType: 'lead' },
    'salesAgreements/on-hold': { ...accepted, agreementServiceStatus: 'paused', ...terms },
    'salesAgreements/future': { ...accepted, startDate: new Date('2027-02-01T12:00:00Z') },
    'salesBillingSubscriptions/plan': { companyId: 'pools', agreementId: 'chem', customerId: 'home', status: 'active', stripeSubscriptionId: 'sub_active' },
    'salesBillingSubscriptions/needs-review': { companyId: 'pools', customerId: 'home', status: 'pastDue' },
    'salesInvoices/current': { ...invoice, createdAt: december, chemicalBillingIssues: ['Check dosage unit.'] },
    'salesInvoices/carry': { ...invoice, createdAt: november, chemicalCustomerPaymentRequired: false,
      recurringManualInvoice: true, status: 'partiallyPaid', amountDueCents: 9000 },
    'salesInvoices/paid': { ...invoice, createdAt: november, status: 'paid', amountDueCents: 0 },
    'salesInvoices/other': { ...invoice, createdAt: december, companyId: 'other' },
  });
}

test('review scopes to the company and uses accepted chemical terms and the full invoice balance', async () => {
  const review = createMonthlyBillingReview(fixture(), () => december);
  const data = await review.read(ownerRequest);
  assert.equal(data.month, '2026-12');
  assert.equal(data.chemicalAgreementCount, 1);
  assert.deepEqual(data.items.map(row => row.id).sort(), ['chem', 'needs-review', 'no-plan']);
  const chemicalAgreement = data.items.find(row => row.id === 'chem');
  assert.equal(chemicalAgreement.subscriptionId, 'plan');
  assert.deepEqual(chemicalAgreement.messages, ['Set a customer price for Liquid chlorine.']);
  assert.deepEqual(data.counts, { agreements: 2, subscriptions: 1, chemicalSetup: 1, chemicalPricing: 1,
    invoiceIssues: 1, customerPayment: 2, chemicalInvoices: 2 });
  assert.deepEqual(data.chemicalInvoices.map(row => [row.id, row.chemicalAmountCents, row.amountDueCents]),
    [['current', 1500, 14000], ['carry', 1500, 9000]]);
  await assert.rejects(review.read({ ...ownerRequest, auth: { uid: 'viewer' } }), { code: 'permission-denied' });
  await assert.rejects(review.read({ ...ownerRequest, data: { companyId: 'other' } }), { code: 'permission-denied' });
  await assert.rejects(review.read({ ...ownerRequest, data: { companyId: 'pools', month: '2027-01' } }), { code: 'invalid-argument' });
});

test('the company calendar controls month ranges and past review shows invoice history', async () => {
  const db = fixture();
  db.set('salesInvoices/local-november', { ...invoice, createdAt: new Date('2026-12-01T07:59:00Z') });
  const review = createMonthlyBillingReview(db, () => december);
  const data = await review.read({ ...ownerRequest, data: { companyId: 'pools', month: '2026-11' } });
  assert.deepEqual(data.items, []);
  assert.deepEqual(data.chemicalInvoices.map(row => row.id), ['local-november', 'carry', 'paid']);
  assert.equal(data.chemicalInvoices.at(-1).customerPaymentRequired, false);
});

test('scheduled review posts one monthly company alert and reopens it for new findings', async () => {
  const db = fixture();
  let now = december;
  const review = createMonthlyBillingReview(db, () => now);
  const alertPath = `${company}/alerts/monthly_billing_review_2026-12`;
  await review.run();
  const first = (await db.doc(alertPath).get()).data();
  assert.match(first.message, /2 chemical invoices needing customer payment/);
  assert.equal(first.route, '/company/sales/billing-review?month=2026-12');
  assert.equal(first.status, 'unread');
  db.set(alertPath, { read: true, status: 'read' }, { merge: true });
  await review.run();
  assert.equal((await db.doc(alertPath).get()).data().status, 'read');

  db.set('salesInvoices/current', { ...invoice, createdAt: december, status: 'paid', amountDueCents: 0 });
  db.set('salesInvoices/replacement', { ...invoice, createdAt: december, chemicalBillingIssues: ['Check dosage unit.'] });
  await review.run();
  const renewed = (await db.doc(alertPath).get()).data();
  assert.equal(renewed.message, first.message);
  assert.equal(renewed.status, 'unread');
  assert.equal((await db.collection(`${company}/alerts`).get()).size, 1);

  now = new Date('2027-01-02T12:00:00Z');
  await review.run();
  assert.equal((await db.doc(alertPath).get()).data().status, 'archived');
  assert.equal((await db.doc(`${company}/alerts/monthly_billing_review_2027-01`).get()).data().status, 'unread');
});
