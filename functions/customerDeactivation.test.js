const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createCustomerDeactivation } = require('./customerDeactivation');
const { dateKey, orderedRoute } = require('./routeState');
const { MemoryFirestore } = require('./testSupport/MemoryFirestore');

const root = 'companies/pool/';
const today = new Date('2026-12-13T17:00:00Z');

function fixture(records = {}, stripe = {}) {
  const db = new MemoryFirestore({
    'companies/pool': { ownerId: 'owner', timeZone: 'America/Los_Angeles', stripeConnectedAccountId: 'acct_test' },
    [root + 'customers/customer']: { active: true },
    [root + 'serviceLocations/location']: { customerId: 'customer', active: true },
    ...records,
  });
  const command = createCustomerDeactivation(db, stripe, () => today);
  return {
    db,
    read: path => db.records.get(path),
    call: (action, uid = 'owner') => command({ auth: { uid }, data: { companyId: 'pool', customerId: 'customer', action } }),
  };
}

test('deactivation closes recurring and dated memberships while preserving history, shared routes and protected work', async () => {
  const stop = { recurringServiceStopId: 'rss', serviceDate: today, techId: 'tech', tech: 'Jo', operationStatus: 'Scheduled' };
  const f = fixture({
    [root + 'recurringServiceStop/rss']: { serviceLocationId: 'location', recurringRouteId: 'route', noEndDate: true, routeScheduleRevision: 3 },
    [root + 'recurringRoutes/route']: { recurringRouteOrder: [{ recurringServiceStopId: 'rss' }, { recurringServiceStopId: 'other' }] },
    [root + 'recurringRoutes/emptyAfter']: { rssIds: ['rss'] },
    [root + 'activeRoutes/today']: { techId: 'tech', date: today, serviceStopIds: ['visit', 'keep'],
      order: [{ serviceStopId: 'visit', order: 1 }, { serviceStopId: 'keep', order: 2 }], totalStops: 2, finishedStops: 1, startTime: today },
    [root + 'serviceStops/visit']: { ...stop, assignmentRevision: 2 },
    [root + 'serviceStops/visit/tasks/task']: { status: 'Scheduled' },
    [root + 'serviceStops/keep']: { ...stop, customerId: 'other' },
    [root + 'serviceStops/finished']: { ...stop, operationStatus: 'Finished' },
    [root + 'serviceStops/started']: { ...stop, startTime: today },
    [root + 'serviceStops/job']: { ...stop, jobId: { id: 'job' } },
    [root + 'serviceStops/covered']: { ...stop, workOfferId: 'offer' },
    [root + 'serviceStops/taskStarted']: stop,
    [root + 'serviceStops/taskStarted/tasks/task']: { status: 'In Progress' },
    [root + 'serviceStops/past']: { ...stop, serviceDate: new Date('2026-12-12T17:00:00Z') },
  });

  assert.deepEqual(await f.call('routes'), { routes: 1, visits: 1, visitsForReview: 3 });
  const rss = f.read(root + 'recurringServiceStop/rss');
  assert.equal(dateKey(rss.endDate, 'America/Los_Angeles'), '2026-12-12');
  assert.equal(rss.routeScheduleRevision, 4);
  assert.equal(rss.noEndDate, false);
  assert.deepEqual(f.read(root + 'recurringRoutes/route').rssIds, ['other']);
  assert.equal(f.read(root + 'recurringRoutes/emptyAfter'), undefined);
  const route = f.read(root + 'activeRoutes/today');
  assert.deepEqual(route.serviceStopsIds, ['keep']);
  assert.equal(route.order[0].order, 1);
  assert.equal(route.finishedStops, 1);
  assert.deepEqual(route.startTime, today);
  const visit = f.read(root + 'serviceStops/visit');
  assert.equal(visit.operationStatus, 'Canceled');
  assert.equal(visit.techId, '');
  assert.equal(visit.canceledAssignment.techId, 'tech');
  assert.equal(f.read(root + 'serviceStops/visit/tasks/task').status, 'Canceled');
  assert.deepEqual(orderedRoute(route, [{ ...visit, id: 'visit' }]).serviceStopsIds, []);
  assert.equal(f.read(root + 'serviceStops/finished').operationStatus, 'Finished');
  for (const id of ['keep', 'started', 'covered', 'job', 'taskStarted', 'past']) {
    assert.equal(f.read(root + 'serviceStops/' + id).operationStatus, 'Scheduled');
  }
  assert.equal(f.read(root + 'customers/customer').active, true);
  assert.equal((await f.call('routes')).visits, 0);
  assert.equal(f.read(root + 'recurringServiceStop/rss').routeScheduleRevision, 4);
});

test('agreement closure respects a deselected billing option, and billing closure leaves invoices and agreement status available for a separate review', async () => {
  const agreement = { companyId: 'pool', customerId: 'customer', status: 'accepted', billingSubscriptionId: 'plan' };
  const f = fixture({
    'salesAgreements/agreement': agreement,
    'salesAgreements/estimate': { ...agreement, sourceType: 'oneOffJob' },
    'salesAgreements/anotherCompany': { ...agreement, companyId: 'other' },
    'salesBillingSubscriptions/plan': { companyId: 'pool', customerId: 'customer', agreementId: 'agreement', status: 'active', manualBillingEnabled: true },
    'salesInvoices/invoice': { companyId: 'pool', customerId: 'customer', status: 'open' },
    'recurringContracts/web': { senderId: 'pool', receiverId: 'customer', status: 'Accepted', subscriptionId: 'sub_legacy' },
    'recurringContract/native': { companyId: 'pool', internalCustomerId: 'customer', status: 'Accepted' },
    'recurringContracts/unrelated': { senderId: 'pool', receiverId: 'customer', customerId: 'another', status: 'Accepted' },
  });

  await assert.rejects(f.call('agreements'), /still has recurring billing/);
  assert.deepEqual(await f.call('billing'), { billing: 1, paymentsForReview: 0, legacySubscriptionsForReview: 1 });
  assert.equal(f.read('salesAgreements/agreement').status, 'accepted');
  const plan = f.read('salesBillingSubscriptions/plan');
  assert.equal(plan.status, 'canceled');
  assert.equal(plan.manualBillingEnabled, false);
  assert.equal(plan.manualBillingAutoSendEnabled, false);
  assert.equal((await f.call('billing')).billing, 0);
  assert.deepEqual(await f.call('agreements'), { agreements: 3 });
  assert.equal(f.read('salesAgreements/agreement').status, 'canceled');
  assert.equal(f.read('salesAgreements/estimate').status, 'accepted');
  assert.equal(f.read('salesAgreements/anotherCompany').status, 'accepted');
  assert.equal(f.read('recurringContracts/web').status, 'Past');
  assert.equal(f.read('recurringContract/native').status, 'Past');
  assert.equal(f.read('recurringContracts/unrelated').status, 'Accepted');
  assert.equal(f.read('salesInvoices/invoice').status, 'open');
});

test('Stripe cancellation is fenced, checks customer ownership, and recovers a failed attempt', async () => {
  const subscription = { id: 'sub_test', status: 'active', customer: 'cus_test', metadata: { companyId: 'pool', salesBillingSubscriptionId: 'plan' } };
  let fail = true;
  let cancellationAttempts = 0;
  const f = fixture({
    'salesBillingSubscriptions/plan': { companyId: 'pool', customerId: 'customer', status: 'active', stripeConnectedAccountId: 'acct_test',
      stripeSubscriptionId: 'sub_test', stripeCustomerId: 'cus_test', stripeStatus: 'active', autopayEnabled: true },
  }, { subscriptions: {
    retrieve: async (id, params, options) => {
      assert.equal(id, 'sub_test');
      assert.equal(options.stripeAccount, 'acct_test');
      return subscription;
    },
    cancel: async (id, params, options) => {
      assert.equal(f.read('salesBillingSubscriptions/plan').checkoutCancellationStatus, 'pending');
      assert.equal(id, 'sub_test');
      assert.equal(options.stripeAccount, 'acct_test');
      assert.ok(options.idempotencyKey);
      cancellationAttempts++;
      if (fail) throw new Error('Processor unavailable');
      return { ...subscription, status: 'canceled' };
    },
  } });
  await assert.rejects(f.call('billing'), error => error.code === 'unavailable');
  assert.equal(f.read('salesBillingSubscriptions/plan').status, 'cancellationPending');
  fail = false;
  await f.call('billing');
  await f.call('billing');
  assert.equal(cancellationAttempts, 2);
  assert.equal(f.read('salesBillingSubscriptions/plan').checkoutCancellationStatus, 'complete');
});

test('customer edit rights alone do not authorize route, agreement, or billing changes', async () => {
  const f = fixture({
    'users/editor/userAccess/pool': { roleId: 'editor', roleName: 'Office' },
    [root + 'roles/editor']: { permissionIdList: ['14'] },
  });
  for (const action of ['routes', 'agreements', 'billing', 'repairRequests']) {
    await assert.rejects(f.call(action, 'editor'), error => error.code === 'permission-denied');
  }
});

test('open office and portal repair requests close without rewriting converted work or another company’s requests', async () => {
  const f = fixture({
    [root + 'repairRequests/office']: { customerId: 'customer', status: 'Unresolved' },
    [root + 'repairRequests/converted']: { customerId: 'customer', status: 'Converted To Job' },
    'homeownerRepairRequests/portal': { companyId: 'pool', customerId: 'customer', status: 'pending' },
    'homeownerRepairRequests/anotherCompany': { companyId: 'other', customerId: 'customer', status: 'Unresolved' },
  });
  assert.deepEqual(await f.call('repairRequests'), { repairRequests: 2 });
  assert.equal(f.read(root + 'repairRequests/office').status, 'Cancelled');
  assert.equal(f.read('homeownerRepairRequests/portal').status, 'Cancelled');
  assert.equal(f.read(root + 'repairRequests/converted').status, 'Converted To Job');
  assert.equal(f.read('homeownerRepairRequests/anotherCompany').status, 'Unresolved');
  assert.deepEqual(await f.call('repairRequests'), { repairRequests: 0 });
});
