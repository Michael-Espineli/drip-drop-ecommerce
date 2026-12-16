const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MemoryFirestore } = require('./testSupport/memoryFirestore');
const { createAgreementServiceLifecycle } = require('./agreementServiceLifecycle');
const { createManualRecurringBilling } = require('./manualRecurringBilling');

const company = 'companies/pool';
const agreement = 'salesAgreements/agreement';
const billing = 'salesBillingSubscriptions/sbs_agreement';
const visit = `${company}/serviceStops/next`;
const route = `${company}/activeRoutes/route`;
const template = `${company}/recurringServiceStop/regular`;
const schedule = `${company}/recurringRoutes/schedule`;
const request = action => ({ auth: { uid: 'owner' }, data: { action, companyId: 'pool', agreementId: 'agreement' } });

function fixture({ providerBilling = false } = {}) {
  let now = new Date('2026-11-01T17:00:00Z');
  const db = new MemoryFirestore({
    [company]: { ownerId: 'owner', billingTimeZone: 'America/Los_Angeles', customerBillingEnabled: true, stripeConnectedAccountId: 'acct_pool' },
    [agreement]: { companyId: 'pool', customerId: 'customer', status: 'accepted', billingSubscriptionId: 'sbs_agreement', sourceType: 'recurringService' },
    [billing]: { agreementId: 'agreement', companyId: 'pool', customerId: 'customer', status: 'active', manualBillingEnabled: !providerBilling,
      stripeConnectedAccountId: 'acct_pool', ...(providerBilling ? { stripeSubscriptionId: 'sub_pool', stripeCustomerId: 'cus_home', stripeStatus: 'active' } : {}),
      amountCents: 10000, interval: 'month', intervalCount: 1, billingAnchorDay: 31, billingTimeZone: 'America/Los_Angeles',
      manualBillingNextPeriodStart: new Date('2026-10-31T07:00:00Z'), manualBillingNextInvoiceAt: new Date('2026-10-31T07:00:00Z') },
    [template]: { customerId: 'customer', salesAgreementId: 'agreement', routeScheduleTimeZone: 'America/Los_Angeles' },
    [`${company}/recurringServiceStop/other`]: { customerId: 'customer', salesAgreementId: 'other' },
    [visit]: { customerId: 'customer', recurringServiceStopId: 'regular', techId: 'worker', serviceDate: new Date('2026-11-09T20:00:00Z'), operationStatus: 'Scheduled' },
    [`${company}/serviceStops/finished`]: { customerId: 'customer', recurringServiceStopId: 'regular', serviceDate: now, operationStatus: 'Finished' },
    [`${company}/serviceStops/other`]: { customerId: 'customer', recurringServiceStopId: 'other', operationStatus: 'Scheduled' },
    [route]: { date: new Date('2026-11-09T08:00:00Z'), techId: 'worker', serviceStopsIds: ['next', 'other'], order: [{ serviceStopId: 'next', order: 1 }, { serviceStopId: 'other', order: 2 }] },
    [schedule]: { rssIds: ['regular', 'other'], order: [{ recurringServiceStopId: 'regular' }, { recurringServiceStopId: 'other' }] },
  });
  const provider = { id: 'sub_pool', customer: 'cus_home', status: 'active', metadata: { companyId: 'pool', salesBillingSubscriptionId: 'sbs_agreement' } };
  const calls = [];
  const stripe = { subscriptions: {
    retrieve: async () => provider,
    update: async (id, patch, options) => {
      calls.push({ id, patch, options });
      provider.pause_collection = patch.pause_collection || null;
      Object.assign(provider.metadata, patch.metadata);
      return provider;
    },
    cancel: async (id, patch, options) => { calls.push({ id, patch, options }); provider.status = 'canceled'; return provider; },
  } };
  return { db, provider, calls, stripe, worker: createAgreementServiceLifecycle(db, stripe, () => now), setNow: value => { now = new Date(value); } };
}

test('pause and resume share a coverage date and keep completed visits, other agreements, and billing history', async () => {
  const { worker, db, setNow } = fixture();
  const paused = await worker(request('pause'));
  assert.equal(paused.effectiveDate, '2026-11-01');
  assert.equal(paused.status, 'paused');
  assert.deepEqual(await worker(request('pause')), paused);
  assert.equal(db.records.get(billing).serviceLifecycle.effectiveDate, paused.effectiveDate);
  assert.equal(db.records.get(visit).operationStatus, 'Canceled');
  assert.equal(db.records.get(`${company}/serviceStops/finished`).operationStatus, 'Finished');
  assert.deepEqual(db.records.get(route).serviceStopsIds, ['other']);
  assert.equal(db.records.get(`${company}/serviceStops/other`).operationStatus, 'Scheduled');
  assert.equal((await createManualRecurringBilling(db).generate({ subscriptionId: 'sbs_agreement', scheduled: true })).skipped,
    'This service agreement is paused or ended.');

  setNow('2026-11-06T17:00:00Z');
  const resumed = await worker(request('resume'));
  assert.equal(resumed.effectiveDate, '2026-11-06');
  assert.equal(db.records.get(template).agreementServiceResumeAt.toISOString(), '2026-11-06T08:00:00.000Z');
  assert.deepEqual(db.records.get(route).serviceStopsIds, ['other', 'next']);
  assert.equal(db.records.get(visit).operationStatus, 'Scheduled');
  assert.equal(db.records.get(billing).manualBillingNextPeriodStart.toISOString(), '2026-11-30T08:00:00.000Z');
});

test('end closes linked service and cancels recurring billing while preserving issued invoices', async () => {
  const { worker, db, calls, provider } = fixture({ providerBilling: true });
  db.set('salesInvoices/issued', { agreementId: 'agreement', billingSubscriptionId: 'sbs_agreement', status: 'open' });
  const ended = await worker(request('end'));
  assert.equal(ended.status, 'ended');
  assert.equal(db.records.get(agreement).status, 'canceled');
  assert.equal(db.records.get(billing).status, 'canceled');
  assert.equal(db.records.get(template).agreementServiceStatus, 'ended');
  assert.deepEqual(db.records.get(schedule).rssIds, ['other']);
  assert.equal(db.records.get('salesInvoices/issued').status, 'open');
  assert.equal(provider.status, 'canceled');
  assert.deepEqual(calls[0].patch, { invoice_now: false, prorate: false });
  assert.deepEqual(await worker(request('end')), ended);
  assert.equal(calls.length, 1);
  await assert.rejects(worker(request('resume')), { code: 'failed-precondition' });
});

test('Stripe retry leaves service on hold and clears only the agreement’s collection pause on resume', async () => {
  const { worker, db, stripe, calls, provider } = fixture({ providerBilling: true });
  const update = stripe.subscriptions.update;
  stripe.subscriptions.update = async () => { throw new Error('connection lost'); };
  await assert.rejects(worker(request('pause')), /connection lost/);
  assert.equal(db.records.get(agreement).serviceLifecycle.status, 'pausing');
  assert.equal(db.records.get(visit).operationStatus, 'Canceled');
  await assert.rejects(worker(request('resume')), { code: 'failed-precondition' });

  stripe.subscriptions.update = update;
  const paused = await worker(request('pause'));
  assert.equal(calls[0].options.idempotencyKey, `agreement-${paused.id}-sbs_agreement`);
  assert.deepEqual(provider.pause_collection, { behavior: 'void' });
  await worker(request('resume'));
  assert.equal(provider.pause_collection, null);
  assert.equal(db.records.get(visit).operationStatus, 'Scheduled');
});

test('a failed resume retried after the visit uses the confirmed service date and skips the past visit', async () => {
  const { worker, db, stripe, setNow } = fixture({ providerBilling: true });
  await worker(request('pause'));
  setNow('2026-11-08T18:00:00Z');
  const update = stripe.subscriptions.update;
  stripe.subscriptions.update = async () => { throw new Error('connection lost'); };
  await assert.rejects(worker(request('resume')), /connection lost/);
  setNow('2026-11-10T18:00:00Z');
  stripe.subscriptions.update = update;
  const resumed = await worker(request('resume'));
  assert.equal(resumed.effectiveDate, '2026-11-10');
  assert.equal(db.records.get(billing).serviceLifecycle.effectiveDate, '2026-11-10');
  assert.equal(db.records.get(visit).operationStatus, 'Canceled');
});
