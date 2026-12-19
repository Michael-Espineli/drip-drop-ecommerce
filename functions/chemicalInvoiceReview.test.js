const assert = require('node:assert/strict');
const { test } = require('node:test');
const { MemoryFirestore } = require('./testSupport/memoryFirestore');
const { createChemicalInvoiceReview, consentVersion, makeReview, signupAvailable, variableTermsHash } = require('./chemicalInvoiceReview');
const { createSavedCustomerPayments } = require('./savedCustomerPayments');
const { createManualRecurringBilling } = require('./manualRecurringBilling');
const { authorizationHash } = require('./serviceOnboarding');
const { hash } = require('./billingMath');
const { REAL_EMAILS_FEATURE_FLAG_ID, VARIABLE_AUTOPAY_EMAIL_FLAG_ID } = require('./emailDelivery');

const day = 86400000;
const start = new Date('2026-12-16T18:00:00Z');
const planId = 'plan';
const copy = (data) => structuredClone(data);
const owner = { uid: 'owner' };
const agreement = { id: 'agreement', companyId: 'company', customerId: 'customer', customerUserId: 'homeowner',
  email: 'home@example.test', status: 'accepted', sourceType: 'recurringService', onboardingWorkflowVersion: 1,
  billingSubscriptionId: planId, currency: 'usd', totalAmountCents: 12500, chemicalBillingMode: 'billAllSeparately' };
const profileId = hash('company:customer:acct_company');
const auth = { id: 'seti_authorized', version: consentVersion, chemicalTermsHash: variableTermsHash(agreement), limitCents: 17500, authorizedAt: start, email: 'home@example.test' };
const company = { ownerId: owner.uid, name: 'Pool Company', customerBillingEnabled: true, stripeConnectedAccountId: 'acct_company', billingTimeZone: 'America/Los_Angeles' };
const fixture = (limitCents = 17500, mode = 'automatic') => {
  let now = start;
  const subscription = { id: planId, companyId: 'company', customerId: 'customer', customerUserId: 'homeowner', email: 'home@example.test',
    agreementId: 'agreement', onboardingWorkflowVersion: 1, onboardingCollectionMethod: 'savedMethod', onboardingPaymentMethodId: 'pm_saved',
    onboardingPaymentProfileId: profileId, onboardingPaymentAuthorizedAt: start, onboardingAuthorizationHash: authorizationHash(agreement),
    variableAutopayAuthorization: { ...auth, limitCents }, status: 'active', amountCents: 12500,
    manualBillingEnabled: true, manualBillingNextPeriodStart: start, manualBillingNextInvoiceAt: start, createdAt: start, currency: 'usd' };
  const policy = { mode, alertPercent: 10, alertAmountCents: 2000, variableAutopayEnabled: true };
  const db = new MemoryFirestore({ 'companies/company': company, 'salesAgreements/agreement': agreement,
    'salesBillingSubscriptions/plan': subscription, 'chemicalInvoiceReviewPolicies/company': policy,
    [`salesPaymentProfiles/${profileId}`]: { companyId: 'company', customerId: 'customer', stripeConnectedAccountId: 'acct_company', stripeCustomerId: 'cus_saved' },
    [`salesPaymentProfiles/${profileId}/methods/pm_saved`]: { status: 'ready', type: 'card' },
  });
  const lines = [{ id: 'service', name: 'Service', quantity: 1, unitAmountCents: 12500, totalAmountCents: 12500 },
    { id: 'chemical', name: 'Chlorine', type: 'chemical', quantity: 2, unitAmountCents: 750, totalAmountCents: 1500 }];
  const bill = { id: 'bill', status: 'draft', companyId: 'company', customerId: 'customer', agreementId: 'agreement', billingSubscriptionId: planId,
    email: 'home@example.test', totalAmountCents: 14000, amountDueCents: 14000, currency: 'usd', lineItems: lines,
    chemicalInvoiceReview: makeReview({ policy, subscription, baseCents: 12500, extraCents: 1500, totalCents: 14000 }) };
  const ref = db.doc('salesInvoices/bill');
  db.set(ref.path, bill);
  const notices = [], intents = new Map();
  const stripe = { paymentMethods: { retrieve: async () => ({ type: 'card', customer: 'cus_saved' }) }, paymentIntents: {
    create: async (params, options) => {
      if (!intents.has(options.idempotencyKey)) intents.set(options.idempotencyKey, { ...params, id: 'pi_once',
        status: 'succeeded', created: now.getTime() / 1000, latest_charge: null });
      return copy(intents.get(options.idempotencyKey));
    },
    retrieve: async () => copy([...intents.values()][0]),
  } };
  const worker = createChemicalInvoiceReview(db, { now: () => now, stripeProvider: () => stripe,
    sendInvoice: async task => {
      notices.push({ task, invoice: (await ref.get()).data() });
      db.set(ref.path, { status: 'open', sentAt: now }, { merge: true });
      return { testMode: false };
    },
  });
  return { db, ref, bill, policy, worker, notices, intents, stripe, setNow: date => { now = date; }, now: () => now };
};

test('an itemized notice schedules the exact full balance and existing collection skips until the charge date', async () => {
  const f = fixture();
  const collector = createSavedCustomerPayments(f.db, f.stripe, f.now);
  assert.deepEqual(await collector.collectRecurringInvoice({ subscriptionId: planId, invoiceId: 'bill' }), { skipped: true });
  await Promise.all([f.worker.run(), f.worker.run()]);
  assert.equal(f.notices.length, 1);
  assert.equal(f.notices[0].task.chemicalReviewDelivery, true);
  assert.equal(f.notices[0].invoice.lineItems[1].totalAmountCents, 1500);
  const scheduled = (await f.ref.get()).data().chemicalInvoiceReview;
  assert.equal(scheduled.status, 'scheduled');
  assert.ok(scheduled.chargeAt - scheduled.noticeSentAt >= 10 * day);
  f.setNow(new Date(scheduled.chargeAt.getTime() - 1));
  await f.worker.run();
  assert.equal(f.intents.size, 0);
  f.setNow(scheduled.chargeAt);
  await Promise.all([f.worker.run(), f.worker.run()]);
  const paid = (await f.ref.get()).data();
  assert.equal(f.intents.size, 1);
  assert.equal([...f.intents.values()][0].amount, 14000);
  assert.equal(paid.chemicalInvoiceReview.status, 'paid');
  assert.equal(paid.amountDueCents, 0);
});

test('the enrolled plan generates a draft even for its base service bill', async () => {
  const f = fixture();
  const billing = createManualRecurringBilling(f.db, f.now, () => f.stripe);
  const command = await billing.generate({ subscriptionId: planId, scheduled: true });
  const invoice = (await f.db.doc(`salesInvoices/${command.invoiceId}`).get()).data();
  assert.equal(invoice.status, 'draft');
  assert.equal(invoice.chemicalInvoiceReview.collection, 'variable');
  assert.equal(invoice.chemicalInvoiceReview.extraCents, 0);
  assert.equal(invoice.chemicalInvoiceReview.plannedAmountCents, 12500);
});

test('production signup and opted-in invoices use their own email setting and still require a verified sender', async t => {
  const environment = { GCLOUD_PROJECT: 'the-pool-app-3e652', SEND_GRID_API_KEY: 'SG.example',
    FORCE_TEST_EMAIL_DELIVERY: 'false', SALES_INVOICE_BASE_URL: '', APP_BASE_URL: '' };
  for (const [key, value] of Object.entries(environment)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const f = fixture();
  const isAvailable = () => signupAvailable(f.db, { get: ref => ref.get() }, agreement);
  f.db.set('chemicalBillingPolicies/company', { enabled: true });
  const plan = f.db.records.get('salesBillingSubscriptions/plan');
  f.db.set('salesBillingSubscriptions/plan', { ...plan, onboardingPaymentMethodId: '' });
  assert.equal(await isAvailable(), false);

  const manual = { ...f.bill, chemicalInvoiceReview: makeReview({ policy: f.policy, baseCents: 12500, extraCents: 1500, totalCents: 14000 }) };
  f.db.set('salesInvoices/manual', manual);
  await f.worker.run();
  assert.equal(f.notices.length, 0);
  for (const id of ['bill', 'manual']) {
    assert.equal((await f.db.doc(`salesInvoices/${id}`).get()).data().chemicalInvoiceReview.status, 'pendingReview');
  }

  const email = 'settings@example.test';
  const settings = { emailIsOn: true, verifiedReplyToEmail: email, replyToEmail: email, sendGridVerifiedEmail: email };
  f.db.set('companies/company/settings/emailConfiguration', settings);
  f.db.set(`featureFlags/${REAL_EMAILS_FEATURE_FLAG_ID}`, { enabled: true });
  assert.equal(await isAvailable(), false);
  f.db.set(`featureFlags/${REAL_EMAILS_FEATURE_FLAG_ID}`, { enabled: false });
  f.db.set(`featureFlags/${VARIABLE_AUTOPAY_EMAIL_FLAG_ID}`, { enabled: true });
  f.db.set('companies/company/settings/emailConfiguration', { ...settings, sendGridVerifiedEmail: '' });
  assert.equal(await isAvailable(), false);
  f.db.set('companies/company/settings/emailConfiguration', settings);
  assert.equal(await isAvailable(), true);
  f.db.set('salesBillingSubscriptions/plan', plan);
  assert.equal(await isAvailable(), false);
  f.db.set('salesBillingSubscriptions/plan', { ...plan, onboardingPaymentMethodId: '' });
  process.env.FORCE_TEST_EMAIL_DELIVERY = 'true';
  assert.equal(await isAvailable(), false);
  process.env.FORCE_TEST_EMAIL_DELIVERY = 'false';

  const ready = fixture();
  ready.db.set(`featureFlags/${REAL_EMAILS_FEATURE_FLAG_ID}`, { enabled: false });
  ready.db.set(`featureFlags/${VARIABLE_AUTOPAY_EMAIL_FLAG_ID}`, { enabled: true });
  ready.db.set('companies/company/settings/emailConfiguration', settings);
  ready.db.set('salesInvoices/manual', manual);
  await ready.worker.run();
  assert.equal(ready.notices.length, 1);
  assert.equal(ready.notices[0].task.invoiceBaseUrl, 'https://dripdrop-poolapp.com');
  assert.equal(ready.notices[0].task.requireCustomerDelivery, true);
  assert.equal((await ready.ref.get()).data().chemicalInvoiceReview.status, 'scheduled');
  assert.equal((await ready.db.doc('salesInvoices/manual').get()).data().chemicalInvoiceReview.status, 'pendingReview');

  const above = fixture(13000);
  above.db.set(`featureFlags/${VARIABLE_AUTOPAY_EMAIL_FLAG_ID}`, { enabled: true });
  above.db.set('companies/company/settings/emailConfiguration', settings);
  await above.worker.manageInvoice({ auth: owner, data: { companyId: 'company', invoiceId: 'bill', action: 'sendManual' } });
  await above.worker.run();
  assert.equal(above.notices.length, 1);
  const review = (await above.ref.get()).data().chemicalInvoiceReview;
  assert.equal(review.status, 'sent');
  assert.equal(review.chargeAt, null);
  assert.equal(above.intents.size, 0);
});

test('the platform stores the homeowner limit only after their Stripe signup completes', async () => {
  const f = fixture();
  const plan = f.db.records.get('salesBillingSubscriptions/plan');
  delete plan.variableAutopayAuthorization;
  delete plan.onboardingPaymentMethodId;
  f.db.set('salesBillingSubscriptions/plan', plan);
  f.db.set('chemicalBillingPolicies/company', { enabled: true, enabledAt: start });
  const checkoutCalls = [];
  let session, intent;
  f.stripe.checkout = { sessions: {
    create: async params => {
      checkoutCalls.push(params);
      session = { id: 'cs_variable', url: 'https://checkout.stripe.com/test', status: 'open' };
      return session;
    },
    retrieve: async () => session,
  } };
  f.stripe.setupIntents = { retrieve: async () => intent };
  f.stripe.customers = { retrieve: async () => ({ name: 'Homeowner', email: 'home@example.test',
    address: { line1: '10 Pool Ave', city: 'San Diego', state: 'CA', postal_code: '92101', country: 'US' } }) };
  f.stripe.paymentMethods.retrieve = async () => ({ id: 'pm_saved', type: 'card', customer: 'cus_saved', card: { last4: '1234' } });
  const worker = createSavedCustomerPayments(f.db, f.stripe, f.now);
  const request = { auth: { uid: 'homeowner' }, data: { agreementId: 'agreement', companyId: 'company', requestId: 'signup',
    paymentMethodType: 'card', returnUrl: 'https://dripdrop-poolapp.com/client/service-agreements/agreement',
    variableAutopayOptIn: true, variableAutopayLimitCents: 17525 } };
  await assert.rejects(worker.setup({ ...request, data: { ...request.data, variableAutopayLimitCents: 100 } }), { code: 'invalid-argument' });
  await assert.rejects(worker.setup({ ...request, auth: owner }), { code: 'failed-precondition' });
  await worker.setup(request);
  assert.equal(f.db.records.get('salesBillingSubscriptions/plan').variableAutopayAuthorization, undefined);
  assert.match(checkoutCalls[0].custom_text.submit.message, /\$175\.25/);
  intent = { id: 'seti_variable', metadata: checkoutCalls[0].metadata, status: 'succeeded', customer: 'cus_saved',
    created: start.getTime() / 1000, payment_method: 'pm_saved', usage: 'off_session' };
  await assert.rejects(worker.syncSetup(intent.id, 'acct_company'), { code: 'failed-precondition' });
  session = { ...session, status: 'complete', setup_intent: intent.id };
  await worker.syncSetup(intent.id, 'acct_company');
  const authorization = f.db.records.get('salesBillingSubscriptions/plan').variableAutopayAuthorization;
  assert.equal(authorization.id, intent.id);
  assert.equal(authorization.limitCents, 17525);
  assert.equal(authorization.email, 'home@example.test');
  assert.equal(f.intents.size, 0);
  assert.equal((await f.db.collection('salesInvoices').get()).docs.find(invoice => invoice.id !== 'bill').data().status, 'draft');
});

test('over-limit bills require manual payment, while configured review can approve an in-limit autopay bill', async () => {
  const request = action => ({ auth: owner, data: { companyId: 'company', invoiceId: 'bill', action } });
  const above = fixture(13000);
  await above.worker.run();
  assert.equal(above.notices.length, 0);
  await assert.rejects(above.worker.manageInvoice(request('approve')), { code: 'failed-precondition' });
  await above.worker.manageInvoice(request('sendManual'));
  await above.worker.run();
  const sent = (await above.ref.get()).data();
  assert.equal(sent.chemicalInvoiceReview.status, 'sent');
  assert.equal(sent.chemicalInvoiceReview.collection, 'manual');
  assert.equal(sent.chemicalInvoiceReview.chargeAt, null);
  assert.equal(above.intents.size, 0);

  const held = fixture(17500, 'review');
  await held.worker.run();
  assert.equal(held.notices.length, 0);
  assert.deepEqual(held.bill.chemicalInvoiceReview.alerts, ['percentThreshold']);
  await held.worker.manageInvoice(request('approve'));
  await held.worker.run();
  assert.equal((await held.ref.get()).data().chemicalInvoiceReview.status, 'scheduled');
});

test('a changed bill or revoked authorization cannot collect against the previous notice', async () => {
  for (const revoke of [false, true]) {
    const f = fixture();
    await f.worker.run();
    const scheduled = (await f.ref.get()).data().chemicalInvoiceReview;
    if (revoke) await f.worker.revoke({ auth: owner, data: { companyId: 'company', subscriptionId: planId } });
    else f.db.set(f.ref.path, { totalAmountCents: 14500, amountDueCents: 14500 }, { merge: true });
    f.setNow(scheduled.chargeAt);
    await f.worker.run();
    const updated = (await f.ref.get()).data().chemicalInvoiceReview;
    assert.equal(updated.status, 'pendingReview');
    assert.equal(f.intents.size, 0);
    assert.equal((await f.db.collection('companies/company/alerts').get()).size, 1);
  }
});

test('the worker leaves a missed payment date for a fresh review', async () => {
  const f = fixture();
  await f.worker.run();
  const scheduled = (await f.ref.get()).data().chemicalInvoiceReview;
  f.setNow(new Date(scheduled.chargeAt.getTime() + day));
  await f.worker.run();
  assert.equal(f.intents.size, 0);
  assert.equal((await f.ref.get()).data().chemicalInvoiceReview.status, 'pendingReview');
});

test('a redirected notice or provider failure leaves the bill in review without a charge date', async () => {
  for (const sendInvoice of [async () => ({ testMode: true }), async () => { throw new Error('Unavailable'); }]) {
    const f = fixture();
    const worker = createChemicalInvoiceReview(f.db, { now: f.now, sendInvoice, stripeProvider: () => f.stripe });
    await worker.run();
    const review = (await f.ref.get()).data().chemicalInvoiceReview;
    assert.equal(review.status, 'pendingReview');
    assert.ok(review.reasons.includes('noticeUnconfirmed'));
    assert.equal(review.chargeAt, null);
    assert.equal(f.intents.size, 0);
  }
});
