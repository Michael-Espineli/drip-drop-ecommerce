const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MemoryFirestore } = require('./testSupport/memoryFirestore');
const { createManualRecurringBilling } = require('./manualRecurringBilling');
const { createRecurringChemicalCharges, billSeparately, chemicalTerms } = require('./recurringChemicalCharges');
const { createSavedCustomerPayments } = require('./savedCustomerPayments');
const { hash } = require('./billingMath');

const first = new Date('2026-12-01T08:00:00Z');
const now = new Date('2026-12-20T17:00:00Z');
const visited = new Date('2026-12-15T18:00:00Z');
const company = 'companies/pools';
const agreementPath = 'salesAgreements/agreement';
const planPath = 'salesBillingSubscriptions/sub';
const unit = { id: 'chlorine', dosageTemplateId: 'universal-chlorine', name: 'Liquid chlorine', priceCents: 600, costCents: 200, UOM: 'gal' };
const usage = { templateId: 'chlorine', universalTemplateId: 'universal-chlorine', name: 'Liquid chlorine', amount: '2.5', UOM: 'Gallons', priceCents: 9999 };
const mainTerms = { chemicalBillingMode: 'mixed', chemicalBillingMixedSelectionMode: 'separatelyBilled', separatelyBilledChemicalIds: ['chlorine'] };
const stop = { customerId: 'home', serviceLocationId: 'site', operationStatus: 'Finished', serviceDate: visited, endTime: visited, recurringServiceStopId: 'route' };
const record = { customerId: 'home', serviceLocationId: 'site', serviceStopId: 'stop', bodyOfWaterId: 'pool', date: visited, dosages: [
  usage,
  { templateId: 'salt', name: 'Salt', amount: '2', UOM: 'lb' },
  { templateId: 'tabs', name: 'Tabs', amount: '1', UOM: 'tabs' },
] };
const agreement = { companyId: 'pools', customerId: 'home', status: 'accepted', acceptedAt: first, serviceLocationIds: ['site'],
  billingSubscriptionId: 'sub', customerPurchasedChemicalIds: ['tabs'], ...mainTerms };
const plan = { companyId: 'pools', customerId: 'home', agreementId: 'agreement', serviceLocationIds: ['site'], status: 'active',
  manualBillingEnabled: true, billingTimeZone: 'America/Los_Angeles', manualBillingNextPeriodStart: first, manualBillingNextInvoiceAt: first,
  createdAt: first, amountCents: 12500, email: 'test@example.test', currency: 'usd', interval: 'month' };

function fixture(extra = {}) {
  return new MemoryFirestore({
    [company]: { ownerId: 'owner', stripeConnectedAccountId: 'acct_pools' },
    'chemicalBillingPolicies/pools': { enabled: true, enabledAt: first },
    [agreementPath]: agreement, [planPath]: plan,
    [company + '/recurringServiceStop/route']: { salesAgreementId: 'agreement', salesBillingSubscriptionId: 'sub' },
    [company + '/serviceStops/stop']: stop,
    [company + '/stopData/record']: record,
    [company + '/settings/dosages/dosages/chlorine']: unit,
    [company + '/settings/dosages/dosages/salt']: { name: 'Salt', UOM: 'lb', price: '3.00' },
    [company + '/settings/dosages/dosages/tabs']: { name: 'Tabs', UOM: 'tabs', price: '2.00' },
    ...extra,
  });
}

async function generate(db, start = first) {
  const worker = createManualRecurringBilling(db, () => now);
  const result = await worker.generate({ subscriptionId: 'sub', companyId: 'pools', uid: 'owner', expectedPeriodStartMillis: start.getTime() });
  return { ...result, invoice: (await db.doc('salesInvoices/' + result.invoiceId).get()).data() };
}

test('manual generation invoices completed agreed usage once at the company retail price', async () => {
  const db = fixture({
    [company + '/stopData/duplicate']: { ...record, date: new Date('2026-12-15T17:50:00Z'), dosages: [{ ...usage, amount: '50' }] },
    [company + '/stopData/spa']: { ...record, bodyOfWaterId: 'spa', dosages: [{ ...usage, amount: '0.5' }] },
    [company + '/serviceStops/open']: { ...stop, operationStatus: 'Scheduled' },
    [company + '/stopData/open']: { ...record, serviceStopId: 'open' },
    [company + '/serviceStops/repair']: { ...stop, jobId: 'job' },
    [company + '/stopData/repair']: { ...record, serviceStopId: 'repair' },
    [company + '/serviceStops/other']: { ...stop, customerId: 'neighbor' },
    [company + '/stopData/other']: { ...record, serviceStopId: 'other' },
    [company + '/serviceStops/wrong-site']: { ...stop, serviceLocationId: 'next-door' },
    [company + '/stopData/wrong-site']: { ...record, serviceStopId: 'wrong-site', serviceLocationId: 'next-door' },
  });
  const [firstInvoice, retry] = await Promise.all([generate(db), generate(db)]);
  assert.equal(firstInvoice.invoiceId, retry.invoiceId);
  const line = firstInvoice.invoice.lineItems.find(line => line.type === 'chemical');
  assert.match(line.name, /Liquid chlorine \(3 /);
  assert.equal(line.quantity, 3);
  assert.equal(line.unitAmountCents, 600);
  assert.equal(line.totalAmountCents, 1800);
  assert.equal(firstInvoice.invoice.subtotalAmountCents, 14300);
  assert.equal(firstInvoice.invoice.amountDueCents, 14300);
  assert.equal((await db.collection('recurringChemicalCharges').get()).size, 2);

  const next = (await db.doc(planPath).get()).data().manualBillingNextPeriodStart;
  db.set(company + '/stopData/record', { ...record, dosages: [{ ...usage, amount: '4' }] });
  assert.equal((await generate(db, next)).invoice.totalAmountCents, 12500);
});

test('mixed included choices, legacy keyword selection and customer-supplied exclusions take precedence', async () => {
  assert.equal(billSeparately({ chemicalBillingMode: 'includedAll' }, usage, unit), false);
  assert.equal(billSeparately({ chemicalBillingMode: 'mixed', chemicalBillingMixedSelectionMode: 'included',
    includedChemicalIds: ['salt'] }, usage, unit), true);
  assert.equal(billSeparately({ chemicalBillingMode: 'mixed', includedChemicalIds: ['chlorine'] }, usage, unit), false);
  assert.equal(billSeparately({ chemicalBillingMode: 'mixed', separatelyBilledChemicalKeywords: ['liquid chlorine'] }, usage, unit), true);
  assert.equal(billSeparately({ chemicalBillingMode: 'billAllSeparately', customerPurchasedChemicalIds: ['universal-chlorine'] }, usage, unit), false);
  assert.equal(billSeparately({ chemicalBillingMode: 'billAllSeparately' }, { ...usage, customerSupplied: true }, unit), false);
  const db = fixture({ [agreementPath]: { ...agreement, chemicalBillingMode: 'billAllSeparately',
    acceptedSnapshot: { chemicalTerms: chemicalTerms(agreement) } } });
  assert.equal((await generate(db)).invoice.totalAmountCents, 14000);
});

test('activation excludes earlier work and disabled companies retain base billing', async () => {
  for (const policy of [{ enabled: false }, { enabled: true, enabledAt: new Date('2026-12-16T12:00:00Z') }]) {
    const db = fixture({ 'chemicalBillingPolicies/pools': policy });
    assert.equal((await generate(db)).invoice.totalAmountCents, 12500);
    assert.equal((await db.collection('recurringChemicalCharges').get()).size, 0);
  }
});

test('missing or mismatched unit prices are surfaced for review and carry forward when corrected', async () => {
  const db = fixture({ [company + '/settings/dosages/dosages/chlorine']: {
    ...unit, price: '', priceCents: 0, unitPriceCents: 0, unitPrice: '8.00',
  } });
  const firstInvoice = await generate(db);
  assert.equal(firstInvoice.invoice.totalAmountCents, 12500);
  assert.match(firstInvoice.invoice.chemicalBillingIssues[0], /Liquid chlorine/);
  assert.equal((await db.collection('recurringChemicalCharges').get()).size, 0);
  const next = (await db.doc(planPath).get()).data().manualBillingNextPeriodStart;
  db.set(company + '/settings/dosages/dosages/chlorine', unit);
  assert.equal((await generate(db, next)).invoice.totalAmountCents, 14000);
});

test('legacy unit prices still bill when a dosage template has no saved cents fields', async () => {
  const db = fixture({ [company + '/settings/dosages/dosages/chlorine']: {
    name: unit.name, UOM: unit.UOM, unitPrice: '6.00',
  } });
  assert.equal((await generate(db)).invoice.totalAmountCents, 14000);
});

test('overlapping legacy plans wait for a route link and never guess the agreement', async () => {
  const db = fixture({
    [company + '/serviceStops/stop']: { ...stop, recurringServiceStopId: '' },
    'salesAgreements/overlap': { ...agreement, billingSubscriptionId: 'other' },
  });
  const output = await generate(db);
  assert.equal(output.invoice.totalAmountCents, 12500);
  assert.match(output.invoice.chemicalBillingIssues[0], /more than one/);
});

test('saved-method recurring collection skips invoices with variable usage and queues delivery', async () => {
  const db = fixture({
    [planPath]: { ...plan, onboardingWorkflowVersion: 1, onboardingCollectionMethod: 'savedMethod',
      onboardingAuthorizationHash: require('./serviceOnboarding').authorizationHash({ ...agreement, id: 'agreement' }) },
  });
  const worker = createManualRecurringBilling(db, () => now, () => ({}));
  let notified = '';
  const result = await worker.runScheduled(async row => { notified = row.invoiceId; });
  assert.equal(result.failed, 0);
  const invoice = (await db.doc('salesInvoices/' + notified).get()).data();
  assert.equal(invoice.totalAmountCents, 14000);
  assert.equal(invoice.chemicalCustomerPaymentRequired, true);
  assert.equal(invoice.billingCollectionMethod, 'manualInvoices');
  assert.deepEqual(await createSavedCustomerPayments(db, {}, () => now).collectRecurringInvoice({
    subscriptionId: 'sub', invoiceId: notified,
  }), { skipped: true });
});

function stripeFixture(db) {
  let invoice = { id: 'in_next', subscription: 'sub_processor', billing_reason: 'subscription_cycle',
    created: Math.floor(now.getTime() / 1000), status: 'draft', currency: 'usd', customer: 'cus_home', collection_method: 'charge_automatically' };
  const items = new Map();
  const calls = [];
  db.set(planPath, { ...plan, stripeSubscriptionId: 'sub_processor', stripeConnectedAccountId: 'acct_pools', stripeCustomerId: 'cus_home' });
  const stripe = {
    invoices: {
      retrieve: async () => ({ ...invoice }),
      update: async (_, patch) => { calls.push('update'); invoice = { ...invoice, ...patch }; return { ...invoice }; },
    },
    invoiceItems: {
      list: async () => ({ data: [...items.values()] }),
      create: async (params, { idempotencyKey }) => {
        assert.equal(invoice.collection_method, 'send_invoice');
        assert.equal(invoice.status, 'draft');
        if (!items.has(idempotencyKey)) items.set(idempotencyKey, { ...params, id: 'ii_' + items.size });
        calls.push('item');
        return items.get(idempotencyKey);
      },
    },
  };
  const event = { account: 'acct_pools', data: { object: { ...invoice } } };
  const finalize = () => { invoice.status = 'open'; };
  return { event, stripe, engine: createRecurringChemicalCharges(db, stripe), calls, items, finalize, getInvoice: () => invoice };
}

test('Stripe draft switches to customer payment before adding usage and retries reuse the reserved items', async () => {
  const db = fixture();
  const { engine, event, calls, items, getInvoice } = stripeFixture(db);
  await Promise.all([engine.applyStripeInvoice(event), engine.applyStripeInvoice(event)]);
  await engine.applyStripeInvoice(event, true);
  assert.equal(getInvoice().collection_method, 'send_invoice');
  assert.equal(calls[0], 'update');
  assert.equal(items.size, 1);
  assert.equal([...items.values()][0].amount, 1500);
  assert.equal((await db.collection('recurringChemicalCharges').get()).docs[0].data().status, 'invoiced');
});

test('a company review policy pauses the full Stripe bill before attaching chemical usage', async () => {
  const db = fixture({ 'chemicalInvoiceReviewPolicies/pools': { mode: 'review', variableAutopayEnabled: true } });
  const { engine, event, getInvoice, items } = stripeFixture(db);
  await engine.applyStripeInvoice(event);
  assert.equal(getInvoice().status, 'draft');
  assert.equal(getInvoice().auto_advance, false);
  assert.equal(getInvoice().collection_method, 'send_invoice');
  assert.equal(items.size, 1);
  const batch = (await db.doc('recurringChemicalInvoiceBatches/' + hash(['acct_pools', 'in_next'])).get()).data();
  assert.equal(batch.reviewPolicy.mode, 'review');
});

test('if Stripe finalizes during attachment, definite missing items carry over without duplicate billing', async () => {
  const db = fixture();
  const { engine, event, stripe, finalize } = stripeFixture(db);
  stripe.invoiceItems.create = async () => { finalize(); throw Error('Invoice has finalized'); };
  await engine.applyStripeInvoice(event);
  assert.equal((await db.collection('recurringChemicalCharges').get()).size, 0);
  const batch = (await db.doc('recurringChemicalInvoiceBatches/' + hash(['acct_pools', 'in_next'])).get()).data();
  assert.equal(batch.status, 'complete');
  assert.match(batch.issues[0], /carry to the next invoice/);
});
