const { test } = require('node:test');
const assert = require('node:assert/strict');
const admin = require('firebase-admin');
const { MemoryFirestore } = require('./testSupport/memoryFirestore');
const { hash } = require('./billingMath');
const { createJobBilling } = require('./jobBilling');
const { createJobStopMaterials } = require('./jobStopMaterials');
const { createJobEstimatePricing } = require('./jobEstimatePricing');

admin.initializeApp({ projectId: 'demo-job-estimate-pricing' });
let dataStore;
const firestore = admin.firestore();
firestore.collection = (...args) => dataStore.collection(...args);
firestore.runTransaction = (...args) => dataStore.runTransaction(...args);
const { acceptSalesServiceAgreement, acceptPublicSalesServiceAgreement } = require('./stripe/stripeCallableForConnectedAccounts');

const path = 'companies/co/';
const job = path + 'workOrders/job';
const part = path + 'shoppingList/fitting';
const stop = path + 'serviceStops/visit';
const fixed = { mode: 'fixed' };
const updating = { mode: 'updating', hourlyRateCents: 12000 };
const office = { uid: 'owner' };
const technician = { uid: 'tech' };
const customer = { uid: 'home', token: { email: 'home@example.test', email_verified: true } };
const payload = { companyId: 'co', jobId: 'job', serviceStopId: 'visit' };
const request = (action, extra = {}, auth = office) => ({ auth, data: { ...payload, action, ...extra } });

function seed(jobEstimatePricing) {
  dataStore = new MemoryFirestore({
    'companies/co': { ownerId: 'owner', name: 'Pool Service' },
    [path + 'customers/customer']: { customerUserId: 'home', email: 'home@example.test' },
    'users/tech/userAccess/co': { active: true },
    'users/other/userAccess/co': { active: true },
    [job]: {
      id: 'job', customerId: 'customer', customerName: 'Home Owner', billingStatus: 'Draft',
      estimateTotalCents: 16000, jobEstimatePricing,
      estimateLineItems: [
        { id: 'labor', name: 'Repair labor', type: 'Service', quantity: 1, unitAmountCents: 12000 },
        { id: 'fitting', name: 'Union fitting', type: 'Material', quantity: 2, unitAmountCents: 2000 },
      ],
    },
    [stop]: { jobId: 'job', techId: 'tech', internalId: 'Visit 1', operationStatus: 'In Progress' },
    [part]: { id: 'fitting', jobId: 'job', status: 'Need to Purchase', shoppingListActive: false, quantity: '2' },
  });
  const run = createJobEstimatePricing(dataStore);
  return {
    run: (action, extra, auth) => run(request(action, extra, auth)),
    material: (extra, auth = technician) => createJobStopMaterials(dataStore)(request('', extra, auth)),
    invoice: extra => createJobBilling(dataStore).create(request('', extra)),
    read: ref => dataStore.records.get(ref),
  };
}

const signature = agreementId => ({
  agreementId, acceptedTerms: true, acceptedPricing: true, acceptedAutopayNotice: true,
  signatureName: 'Home Owner',
});

function markSent(agreementId, token = 'customer-link') {
  dataStore.set('salesAgreements/' + agreementId, {
    status: 'sent', emailDelivery: { reviewAccessTokenHash: hash(token) },
  }, { merge: true });
}

async function approve(agreementId, auth = customer) {
  return acceptSalesServiceAgreement.run(signature(agreementId), { auth });
}

test('pricing summarizes the saved draft and keeps the accepted estimate separate from recorded charges', async () => {
  const f = seed(updating);
  const draft = await f.run('summary');
  assert.equal(draft.originalEstimate.subtotalAmountCents, 16000);
  assert.deepEqual(draft.originalEstimate.lines.map(line => [line.name, line.totalAmountCents]), [
    ['Repair labor', 12000], ['Union fitting', 4000],
  ]);
  const { agreementId } = await f.run('prepare');
  markSent(agreementId);
  await approve(agreementId);
  dataStore.set(job, { estimateTotalCents: 100, estimateLineItems: [] }, { merge: true });
  const accepted = await f.run('summary');
  assert.equal(accepted.originalAgreementId, agreementId);
  assert.deepEqual(accepted.originalEstimate, draft.originalEstimate);
  assert.equal(accepted.totalCents, 0);
});

test('an inconsistent draft stays readable for correction before sending', async () => {
  const f = seed(fixed);
  dataStore.set(job, { estimateTotalCents: 100 }, { merge: true });
  const summary = await f.run('summary');
  assert.equal(summary.originalTotalCents, 100);
  assert.equal(summary.originalEstimate, undefined);
  await assert.rejects(f.run('prepare'), /billing total does not match/);
});

test('fixed pricing is frozen while the technician records actual stock and extra parts', async () => {
  const f = seed(fixed);
  const { agreementId } = await f.run('prepare');
  markSent(agreementId);
  await approve(agreementId);
  assert.equal(f.read(part).shoppingListActive, true);
  await f.material({ action: 'usePlanned', requestId: 'part-1', shoppingItemId: 'fitting', quantity: 1 });
  await f.material({ action: 'useExtra', requestId: 'extra-1', name: 'Washer', quantity: 4 });
  assert.equal(f.read(part).installedQuantity, 1);
  assert.equal(f.read(path + 'shoppingList/comp_shop_usage_extra-1').installedQuantity, 4);
  const summary = await f.run('summary');
  assert.equal(summary.totalCents, 16000);
  const invoice = await f.invoice({ pricingReviewHash: summary.reviewHash });
  assert.equal(invoice.totalAmountCents, 16000);
  assert.equal(invoice.lineItems.find(line => line.id === 'fitting').quantity, 2);
});

test('updating pricing with no cap follows confirmed time and actual quantities across visits', async () => {
  const f = seed(updating);
  const { agreementId } = await f.run('prepare');
  markSent(agreementId);
  await approve(agreementId);
  dataStore.set(path + 'serviceStops/visit2', { jobId: 'job', techId: 'tech', operationStatus: 'Finished' });
  await assert.rejects(f.run('time', { minutes: 2 }, { uid: 'other' }), { code: 'permission-denied' });
  await f.run('time', { minutes: 0, serviceStopId: 'visit2' }, technician);
  await f.run('time', { minutes: 75 }, technician);
  const usage = { action: 'usePlanned', requestId: 'part-1', shoppingItemId: 'fitting', quantity: 1 };
  await Promise.all([f.material(usage), f.material(usage)]);
  await f.material({ ...usage, requestId: 'part-2', serviceStopId: 'visit2', quantity: 1 });
  await f.material({ action: 'useExtra', requestId: 'extra-1', name: 'Unpriced stock', quantity: 1 });
  assert.equal(f.read(part).installedQuantity, 2);
  assert.equal((await f.run('summary')).totalCents, 4000);
  dataStore.set(stop, { operationStatus: 'Finished' }, { merge: true });
  const summary = await f.run('summary');
  assert.equal(summary.capCents, null);
  assert.equal(summary.originalTotalCents, 16000);
  assert.equal(summary.totalCents, 19000);
  assert.equal(summary.unpricedParts, 1);
  assert.equal(summary.unconfirmed, 0);
  assert.equal(summary.lines.find(line => line.id === 'fitting').quantity, 2);
  await f.run('time', { minutes: 60 }, technician);
  await assert.rejects(f.invoice({ pricingReviewHash: summary.reviewHash }), /Review the current job price/);
  const fresh = await f.run('summary');
  const [invoice, retry] = await Promise.all([
    f.invoice({ pricingReviewHash: fresh.reviewHash }), f.invoice({ pricingReviewHash: fresh.reviewHash }),
  ]);
  assert.equal(invoice.id, retry.id);
  assert.equal(invoice.totalAmountCents, 16000);
  assert.equal(invoice.sourceType, 'jobActuals');
});

test('only customer approval of a higher cap releases billing, even when staffing records actuals first', async () => {
  const f = seed({ ...updating, capCents: 17000 });
  const { agreementId } = await f.run('prepare');
  assert.equal((await f.run('prepare')).agreementId, agreementId);
  markSent(agreementId);
  await approve(agreementId);
  dataStore.set(stop, { operationStatus: 'Finished' }, { merge: true });
  await f.run('time', { minutes: 90 }, technician);
  await f.material({ action: 'usePlanned', requestId: 'part-1', shoppingItemId: 'fitting', quantity: 2 });
  let summary = await f.run('summary');
  assert.equal(summary.totalCents, 22000);
  assert.equal(summary.overCap, true);
  await assert.rejects(f.invoice({}), /customer must approve a higher/);

  const previousRequest = (await f.run('increaseCap', { capCents: 23000 })).agreementId;
  markSent(previousRequest, 'first-request');
  const revision = (await f.run('increaseCap', { capCents: 24000 })).agreementId;
  markSent(revision, 'new-request');
  await assert.rejects(approve(revision, office), { code: 'permission-denied' });
  await assert.rejects(acceptPublicSalesServiceAgreement.run({
    ...signature(previousRequest), email: 'home@example.test', accessToken: 'first-request',
  }, {}), { code: 'failed-precondition' });
  await assert.rejects(acceptPublicSalesServiceAgreement.run({
    ...signature(revision), email: 'home@example.test', accessToken: 'first-request',
  }, {}), { code: 'permission-denied' });
  assert.equal((await f.run('summary')).capCents, 17000);
  await assert.rejects(f.invoice({ agreementId: revision }), /customer must approve a higher/);
  await acceptPublicSalesServiceAgreement.run({
    ...signature(revision), email: 'home@example.test', accessToken: 'new-request',
  }, {});
  summary = await f.run('summary');
  assert.equal(summary.capCents, 24000);
  assert.equal(summary.overCap, false);
  const invoice = await f.invoice({ pricingReviewHash: summary.reviewHash });
  assert.equal(invoice.jobPricingReview.capCents, 24000);
  assert.equal(invoice.totalAmountCents, 22000);
});

test('existing draft jobs can pick updating pricing and a pending cap increase does not block an in-limit invoice', async () => {
  const f = seed(undefined);
  assert.equal((await f.run('summary')).canConfigure, true);
  await f.run('configure', { pricing: { ...updating, capCents: 18000 } });
  const { agreementId } = await f.run('prepare');
  markSent(agreementId);
  await assert.rejects(f.run('configure', { pricing: fixed }), { code: 'failed-precondition' });
  await approve(agreementId);
  dataStore.set(stop, { operationStatus: 'Finished' }, { merge: true });
  await f.run('time', { minutes: 90 }, technician);
  const { agreementId: revision } = await f.run('increaseCap', { capCents: 22000 });
  markSent(revision);
  const summary = await f.run('summary');
  assert.equal(summary.totalCents, 18000);
  const invoice = await f.invoice({ pricingReviewHash: summary.reviewHash });
  assert.equal(invoice.totalAmountCents, 18000);
  assert.equal(f.read('salesAgreements/' + revision).status, 'superseded');
  await assert.rejects(approve(revision), { code: 'failed-precondition' });
});

test('a capped updating estimate compares the full total including accepted tax', async () => {
  const f = seed({ ...updating, capCents: 22200 });
  const original = f.read(job);
  dataStore.set(job, {
    estimateLineItems: original.estimateLineItems.map(line => ({ ...line, taxable: line.id === 'fitting' })),
    estimateTotalCents: 16400, estimateTaxAmountCents: 400,
  }, { merge: true });
  const { agreementId } = await f.run('prepare');
  markSent(agreementId);
  await approve(agreementId);
  dataStore.set(stop, { operationStatus: 'Finished' }, { merge: true });
  await f.run('time', { minutes: 90 }, technician);
  await f.material({ action: 'usePlanned', requestId: 'taxable-part', shoppingItemId: 'fitting', quantity: 2 });
  const summary = await f.run('summary');
  assert.equal(summary.price.subtotalAmountCents, 22000);
  assert.equal(summary.totalCents, 22400);
  assert.equal(summary.overCap, true);
  await assert.rejects(f.invoice({}), /customer must approve a higher/);
});

test('the development approval email link opens review and unlocks over-cap invoicing after the customer signs', async t => {
  const envKeys = ['GCLOUD_PROJECT', 'SEND_GRID_API_KEY', 'FORCE_TEST_EMAIL_DELIVERY', 'SERVICE_AGREEMENT_BASE_URL'];
  const originalEnvironment = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of Object.entries(originalEnvironment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.GCLOUD_PROJECT = 'the-pool-app-dev';
  process.env.SEND_GRID_API_KEY = 'SG.local-test-only';
  process.env.FORCE_TEST_EMAIL_DELIVERY = 'true';
  process.env.SERVICE_AGREEMENT_BASE_URL = 'https://production.example.test';

  const emails = [];
  const mail = require('@sendgrid/mail');
  t.mock.method(mail, 'send', async message => {
    emails.push(message);
    return [{ headers: { 'x-message-id': 'test-delivery' } }];
  });
  const { sendServiceAgreementEmail, getPublicServiceAgreement } = require('./sendGrid/general');
  const f = seed({ ...updating, capCents: 17000 });
  dataStore.set(path + 'settings/emailConfiguration', {
    emailIsOn: true,
    verifiedReplyToEmail: 'sender@example.test',
    replyToEmail: 'sender@example.test',
    sendGridVerifiedEmail: 'sender@example.test',
  });
  async function deliver(agreementId) {
    const delivery = await sendServiceAgreementEmail.run({ companyId: 'co', agreementId }, { auth: office });
    assert.equal(delivery.status, 200);
    assert.equal(delivery.testMode, true);
    assert.equal(delivery.agreementUrl, undefined);
    const url = new URL(emails.at(-1).dynamicTemplateData.agreementUrl);
    assert.equal(url.origin, 'https://the-pool-app-dev.web.app');
    assert.equal(url.pathname, '/customer/service-agreements/' + agreementId);
    const accessToken = url.searchParams.get('accessToken');
    const email = url.searchParams.get('email');
    const savedDelivery = f.read('salesAgreements/' + agreementId).emailDelivery;
    assert.equal(savedDelivery.reviewAccessToken, undefined);
    assert.equal(savedDelivery.reviewAccessTokenHash, hash(accessToken));
    return { agreementId, accessToken, email };
  }

  const original = await f.run('prepare');
  const firstLink = await deliver(original.agreementId);
  await acceptPublicSalesServiceAgreement.run({ ...signature(original.agreementId), ...firstLink }, {});
  dataStore.set(stop, { operationStatus: 'Finished' }, { merge: true });
  await f.run('time', { minutes: 90 }, technician);
  await f.material({ action: 'usePlanned', requestId: 'email-test-part', shoppingItemId: 'fitting', quantity: 2 });
  await f.material({ action: 'useExtra', requestId: 'email-test-extra', name: 'Washer', quantity: 1 });
  const { agreementId } = await f.run('increaseCap', { capCents: 24000 });
  const upgradeLink = await deliver(agreementId);
  const review = await getPublicServiceAgreement.run(upgradeLink, {});
  assert.match(review.agreement.title, /\$240\.00/);
  assert.match(review.agreement.terms, /\$240\.00/);
  await assert.rejects(f.invoice({}), /customer must approve a higher/);

  await acceptPublicSalesServiceAgreement.run({ ...signature(agreementId), ...upgradeLink }, {});
  const summary = await f.run('summary');
  assert.equal(summary.capCents, 24000);
  const invoice = await f.invoice({ pricingReviewHash: summary.reviewHash });
  assert.equal(invoice.totalAmountCents, 22000);
  assert.equal(emails.length, 2);
});
