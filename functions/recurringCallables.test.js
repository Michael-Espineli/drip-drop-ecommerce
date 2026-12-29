const { test } = require('node:test');
const assert = require('node:assert/strict');
const admin = require('firebase-admin');
const { MemoryFirestore } = require('./testSupport/memoryFirestore');

admin.initializeApp({ projectId: 'demo-recurring-operations' });
const realDb = admin.firestore();
let memory;
realDb.collection = (...args) => memory.collection(...args);
realDb.doc = (...args) => memory.doc(...args);
realDb.runTransaction = (...args) => memory.runTransaction(...args);
realDb.recursiveDelete = async (ref) => {
  for (const path of memory.records.keys()) {
    if (path === ref.path || path.startsWith(`${ref.path}/`)) memory.records.delete(path);
  }
};
realDb.batch = () => {
  const operations = [];
  return { set: (ref, data, options) => operations.push(() => memory.set(ref.path, data, options)),
    update: (ref, data) => operations.push(() => memory.set(ref.path, data, { merge: true })),
    delete: (ref) => operations.push(() => memory.records.delete(ref.path)),
    commit: async () => operations.forEach((operation) => operation()) };
};
const general = require('./callableFunctions/general');
const { savePredictedRouteAssignment, syncAgreementRouting, shouldSync } = require('./agreementRoutingSetup');
const mail = require('./sendGrid/general');
const timed = require('./timeBased/general');
const c = 'companies/company';
const rss = { id: 'rss', customerId: 'customer', customerName: 'Customer', serviceLocationId: 'site', techId: 'tech',
  frequency: 'Weekly', day: 'Monday', startDate: new Date('2026-11-02T12:00:00Z').getTime(), noEndDate: true };
function fixture() {
  memory = new MemoryFirestore({ [c]: { ownerId: 'owner' },
    [c + '/customers/customer']: { firstName: 'Test', lastName: 'Customer' },
    [c + '/serviceLocations/site']: { customerId: 'customer', address: {} },
    [c + '/companyUsers/tech']: { userId: 'tech', userName: 'Tech', status: 'Active' },
    [c + '/serviceStops/stop']: { techId: 'tech' },
    [c + '/recurringServiceStop/rss']: rss,
    [c + '/recurringRoutes/route']: { day: 'Monday', techId: 'tech', order: [], rssIds: [] },
  });
  const originalDoc = memory.doc.bind(memory);
  memory.doc = (path) => ({ ...originalDoc(path),
    update: async (data) => { assert.ok(memory.records.has(path)); memory.set(path, data, { merge: true }); },
    delete: async () => memory.records.delete(path),
    create: async (data) => {
      if (memory.records.has(path)) { const error = new Error('already exists'); error.code = 6; throw error; }
      memory.set(path, data);
    },
  });
}
const request = (payload, uid) => ({ data: { companyId: 'company', ...payload }, rawRequest: {}, auth: uid ? { uid, token: {} } : undefined });
const cases = {
  createFirstRecurringServiceStop2: { recurringServiceStop: rss }, createFirstRecurringServiceStop: { recurringServiceStop: rss },
  updateRecurringServiceStop: { recurringServiceStop: rss }, deleteRecurringServiceStop: { stopId: 'rss' },
  endRecurringServiceStop: { stopId: 'rss', endDate: Date.now() }, deleteRecurringRoute: { routeId: 'route' },
  updateRecurringRouteOrderPermanently: { routeId: 'route', serviceStopOrders: [{ recurringServiceStopId: 'rss' }] },
  updateRecurringServiceStopsRouteAssignment: { recurringServiceStopIds: ['rss'], targetTechId: 'tech', targetDay: 'Tuesday' },
  updateServiceStopDayPermanently: { serviceStopList: [{ id: 'stop' }], newTech: { userId: 'tech' }, newDay: 'Tuesday' },
  makeUpdatesToRecurringRoutes: { routeId: 'route' },
};
test('actual exported recurring callables reject unsigned and cross-company requests with no writes', async () => {
  for (const [name, payload] of Object.entries(cases)) {
    fixture();
    const before = [...memory.records];
    await assert.rejects(general[name].run(request(payload)), { code: 'unauthenticated' });
    await assert.rejects(general[name].run(request(payload, 'outsider')), { code: 'permission-denied' });
    assert.deepEqual([...memory.records], before, name);
  }
});
test('creating a routed recurring stop stops before writes when first payment is required', async () => {
  fixture();
  memory.set('salesAgreements/payment-hold', {companyId: 'company', customerId: 'customer', status: 'accepted',
    onboardingWorkflowVersion: 1, onboardingRequirePaymentBeforeRouting: true, serviceLocationIds: ['site']});
  const before = [...memory.records];
  await assert.rejects(general.createFirstRecurringServiceStop2.run(request({
    recurringServiceStop: {...rss, id: 'unpaid-rss'}, destinationRouteId: 'route',
  }, 'owner')), /first service invoice must be paid/);
  assert.deepEqual([...memory.records], before);
});

const salesAgreementPath = 'salesAgreements/accepted-routing';
const subscriptionPath = 'salesBillingSubscriptions/routing-subscription';
function routingAgreementFixture(overrides = {}) {
  fixture();
  memory.set(salesAgreementPath, { companyId: 'company', customerId: 'customer', customerName: 'Customer',
    status: 'accepted', sourceType: 'manual', serviceCadence: 'weekly', serviceLocationIds: ['site'],
    billingSubscriptionId: 'routing-subscription', predictedRouteAssignment: { day: 'Monday', technicianId: 'tech' }, ...overrides });
  memory.set(subscriptionPath, { companyId: 'company', customerId: 'customer', agreementId: 'accepted-routing', status: 'active' });
}
const routingDate = new Date('2026-11-02T12:00:00Z');
const runRouting = () => syncAgreementRouting(realDb, 'accepted-routing', general.seedAgreementRecurringStop, routingDate);

test('only authorized office users can save an active technician and day before acceptance', async () => {
  routingAgreementFixture({ status: 'sent', predictedRouteAssignment: null });
  const assignment = { day: 'Thursday', technicianId: 'tech' };
  const payload = { agreementId: 'accepted-routing', assignment };
  await assert.rejects(savePredictedRouteAssignment.run(request(payload, 'outsider')), { code: 'permission-denied' });
  await assert.rejects(savePredictedRouteAssignment.run(request({ ...payload, assignment: { ...assignment, technicianId: 'unknown' } }, 'owner')), { code: 'failed-precondition' });
  await savePredictedRouteAssignment.run(request(payload, 'owner'));
  const saved = memory.records.get(salesAgreementPath);
  assert.equal(saved.predictedRouteAssignment.day, 'Thursday');
  assert.equal(saved.predictedRouteAssignment.technicianName, 'Tech');
  assert.equal(shouldSync({ ...saved, status: 'draft' }, saved), false);
  assert.ok(shouldSync(saved, { ...saved, status: 'accepted' }));
});

test('agreement acceptance links the pre-existing visit template and its actual route instead of applying the prediction', async () => {
  routingAgreementFixture({ predictedRouteAssignment: { day: 'Thursday', technicianId: 'tech' } });
  memory.set(c + '/recurringServiceStop/rss', { recurringRouteId: 'outdated' }, { merge: true });
  memory.set(c + '/recurringRoutes/route', { rssIds: ['rss'] }, { merge: true });

  await runRouting();

  for (const path of [salesAgreementPath, subscriptionPath]) {
    const record = memory.records.get(path);
    assert.equal(record.recurringServiceStopId, 'rss');
    assert.equal(record.recurringRouteId, 'route');
    assert.equal(record.operationsSetupStatus, 'recurringRouteAssigned');
  }
  const stop = memory.records.get(c + '/recurringServiceStop/rss');
  assert.equal(stop.day, 'Monday');
  assert.equal(stop.salesAgreementId, 'accepted-routing');
  assert.equal(stop.salesBillingSubscriptionId, 'routing-subscription');
  assert.equal(stop.plannedRouteId, 'route');
  assert.equal([...memory.records.keys()].filter(path => path.startsWith(c + '/recurringServiceStop/')).length, 1);
});

test('acceptance creates one stop, route and initial visits from the prediction and retries safely', async () => {
  routingAgreementFixture({ predictedRouteAssignment: { day: 'Thursday', technicianId: 'tech' } });
  memory.records.delete(c + '/recurringServiceStop/rss');
  await runRouting();
  const first = [...memory.records];
  await runRouting();

  const agreement = memory.records.get(salesAgreementPath);
  const stop = memory.records.get(c + '/recurringServiceStop/' + agreement.recurringServiceStopId);
  const route = memory.records.get(c + '/recurringRoutes/' + agreement.recurringRouteId);
  assert.ok(stop);
  assert.equal(stop.salesAgreementId, 'accepted-routing');
  assert.equal(stop.day, 'Thursday');
  assert.equal(stop.techId, 'tech');
  assert.equal(route.day, 'Thursday');
  assert.deepEqual(route.rssIds, [stop.id]);
  assert.equal(memory.records.get(subscriptionPath).recurringServiceStopId, stop.id);
  const visits = [...memory.records.values()].filter(record => record.recurringServiceStopId === stop.id && record.serviceDate);
  assert.equal(visits.length, 5);
  assert.ok(visits.every(visit => visit.serviceDate.getUTCDay() === 4 && visit.plannedRouteId === route.id));
  assert.deepEqual([...memory.records], first);
});

test('automatic routing respects first payment and retries when the payment hold clears', async () => {
  routingAgreementFixture({ onboardingWorkflowVersion: 1, onboardingRequirePaymentBeforeRouting: true });
  memory.records.delete(c + '/recurringServiceStop/rss');
  await runRouting();
  assert.match(memory.records.get(salesAgreementPath).routingSetupIssue, /first service invoice must be paid/);
  assert.equal(memory.records.get(salesAgreementPath).recurringServiceStopId, undefined);
  assert.deepEqual(memory.records.get(c + '/recurringRoutes/route').rssIds, []);
  const after = memory.records.get(salesAgreementPath);
  assert.ok(shouldSync({ ...after, onboardingReadiness: { routingPaymentBlocked: true } },
    { ...after, onboardingReadiness: { routingPaymentBlocked: false } }));
  memory.set(salesAgreementPath, { onboardingRequirePaymentBeforeRouting: false }, { merge: true });
  await runRouting();
  assert.equal(memory.records.get(salesAgreementPath).routingSetupIssue, '');
  assert.equal(memory.records.get(salesAgreementPath).recurringRouteId, 'route');
});

test('ambiguous and unrelated recurring stops are never taken over or duplicated on acceptance', async () => {
  routingAgreementFixture();
  memory.set(c + '/recurringServiceStop/unrelated', { ...rss, id: 'unrelated', salesAgreementId: 'other' });
  await runRouting();
  assert.match(memory.records.get(salesAgreementPath).routingSetupIssue, /Multiple recurring stops/);
  memory.records.delete(c + '/recurringServiceStop/rss');
  await runRouting();
  assert.match(memory.records.get(salesAgreementPath).routingSetupIssue, /already has another/);
  assert.equal(memory.records.get(c + '/recurringServiceStop/unrelated').salesAgreementId, 'other');
  assert.equal(memory.records.get(subscriptionPath).recurringServiceStopId, undefined);
});
test('actual report callable denies unauthorized requests before any email work', async () => {
  fixture();
  await assert.rejects(mail.sendServiceReportOnFinish.run(request({ serviceStopId: 'stop' })), { code: 'unauthenticated' });
  await assert.rejects(mail.sendServiceReportOnFinish.run(request({ serviceStopId: 'stop' }, 'outsider')), { code: 'permission-denied' });
});
test('actual v2 create and retained legacy create accept owner requests and generate visits', async () => {
  for (const name of ['createFirstRecurringServiceStop2', 'createFirstRecurringServiceStop']) {
    fixture();
    const result = await general[name].run(request({ recurringServiceStop: { ...rss, id: 'new-rss' } }, 'owner'));
    assert.equal(result.status, 200);
    assert.equal([...memory.records].filter(([path, value]) => path.startsWith(c + '/serviceStops/') && value.recurringServiceStopId === 'new-rss').length, 5);
    assert.equal(memory.records.get(c + '/recurringServiceStop/new-rss').tech, 'Tech');
  }
});

test('a selected group and custom task seed the recurring template and each first visit once', async () => {
  fixture();
  memory.set(c + '/bodiesOfWater/pool', { serviceLocationId: 'site' });
  memory.set(c + '/bodiesOfWater/spa', { serviceLocationId: 'site' });
  const taskGroupPath = c + '/settings/taskGroup/taskGroup';
  memory.set(taskGroupPath + '/weekly', { name: 'Special weekly service' });
  memory.set(taskGroupPath + '/weekly/taskItems/brush', { name: 'Brush pool', type: 'Clean', estimatedTime: 10 });
  memory.set(taskGroupPath + '/com_set_tg_recurring_service_stops/taskItems/default', { name: 'Company default task' });
  const payload = request({
    recurringServiceStop: { ...rss, id: 'custom-rss' },
    checklist: {
      taskGroupId: 'weekly',
      customTasks: [
        { name: 'Check gate', description: 'Latch before leaving', type: 'Basic', estimatedTime: 3 },
        { name: 'Skim', type: 'Basic', estimatedTime: 5, bodyOfWaterId: 'pool' },
        { name: 'Skim', type: 'Basic', estimatedTime: 5, bodyOfWaterId: 'spa' },
      ],
    },
    syncRoute: false,
  }, 'owner');
  assert.equal((await general.createFirstRecurringServiceStop2.run(payload)).rssId, 'custom-rss');
  const recordsFor = prefix => [...memory.records].filter(([path]) => path.startsWith(prefix + '/')).map(([, task]) => task);
  const recurringTasks = recordsFor(c + '/recurringServiceStop/custom-rss/tasks');
  assert.deepEqual(recurringTasks.map(task => task.name), ['Brush pool', 'Check gate', 'Skim', 'Skim']);
  assert.deepEqual(recurringTasks.map(task => task.bodyOfWaterId), ['', '', 'pool', 'spa']);
  const [groupTask, customTask] = recurringTasks;
  assert.equal(groupTask.taskGroupId, 'weekly');
  assert.equal(groupTask.taskGroupTaskId, 'brush');
  assert.equal(customTask.isTaskGroup, false);
  assert.equal(customTask.taskGroupId, '');
  assert.equal(customTask.taskGroupTaskId, '');
  const visits = recordsFor(c + '/serviceStops').filter(visit => visit.recurringServiceStopId === 'custom-rss');
  assert.equal(visits.length, 5);
  for (const visit of visits) {
    const tasks = recordsFor(c + '/serviceStops/' + visit.id + '/tasks');
    assert.deepEqual(tasks.map(task => task.recurringServiceStopTaskId), recurringTasks.map(task => task.id));
    assert.deepEqual(tasks.map(task => task.bodyOfWaterId), ['', '', 'pool', 'spa']);
    assert.equal(tasks[0].taskGroupId, 'weekly');
    assert.equal(tasks[1].description, 'Latch before leaving');
  }

  const saved = [...memory.records];
  assert.equal((await general.createFirstRecurringServiceStop2.run(payload)).rssId, 'custom-rss');
  assert.deepEqual([...memory.records], saved);
});

test('a custom task keeps company defaults and invalid input leaves the schedule untouched', async () => {
  fixture();
  memory.set(c + '/settings/taskGroup/taskGroup/com_set_tg_recurring_service_stops/taskItems/default', {
    name: 'Company default task', type: 'Basic', estimatedTime: 5,
  });
  const stop = { ...rss, id: 'custom-rss' };
  const task = { name: 'Check gate', description: '', type: 'Basic', estimatedTime: 3 };
  memory.set(c + '/bodiesOfWater/elsewhere', { serviceLocationId: 'other-site' });
  const before = [...memory.records];
  await assert.rejects(general.createFirstRecurringServiceStop2.run(request({
    recurringServiceStop: stop, checklist: { customTasks: [{ ...task, estimatedTime: -1 }] },
  }, 'owner')), { code: 'invalid-argument' });
  await assert.rejects(general.createFirstRecurringServiceStop2.run(request({
    recurringServiceStop: stop, checklist: { taskGroupId: 'unknown' },
  }, 'owner')), { code: 'failed-precondition' });
  await assert.rejects(general.createFirstRecurringServiceStop2.run(request({
    recurringServiceStop: stop, checklist: { customTasks: [{ ...task, bodyOfWaterId: 'elsewhere' }] },
  }, 'owner')), { code: 'failed-precondition' });
  assert.deepEqual([...memory.records], before);
  await general.createFirstRecurringServiceStop2.run(request({
    recurringServiceStop: stop, checklist: { customTasks: [task] },
  }, 'owner'));
  const names = [...memory.records]
    .filter(([path]) => path.startsWith(c + '/recurringServiceStop/custom-rss/tasks/'))
    .map(([, task]) => task.name);
  assert.deepEqual(names, ['Company default task', 'Check gate']);
  assert.ok(routeRecord('recurringRoutes', 'route').rssIds.includes('custom-rss'));
});

test('adding to a selected route preserves ordered and ID-only members and never modifies a sibling', async () => {
  fixture();
  const preceding = { id: 'first', recurringServiceStopId: 'rss', order: 4 };
  memory.set(c + '/recurringRoutes/route', { day: 'Monday', techId: 'tech',
    recurringRouteOrder: [preceding], rssIds: ['original-id-only'] });
  const sibling = { day: 'Monday', techId: 'tech', order: [], rssIds: [] };
  memory.set(c + '/recurringRoutes/sibling', sibling);
  const payload = id => request({ recurringServiceStop: { ...rss, id }, destinationRouteId: 'route' }, 'owner');
  const results = await Promise.all([general.createFirstRecurringServiceStop2.run(payload('new-a')),
    general.createFirstRecurringServiceStop2.run(payload('new-b'))]);
  assert.ok(results.every(result => result.destinationRouteId === 'route'));
  const route = routeRecord('recurringRoutes', 'route');
  assert.deepEqual(route.rssIds.slice(0, 2), ['rss', 'original-id-only']);
  assert.deepEqual(new Set(route.rssIds.slice(2)), new Set(['new-a', 'new-b']));
  assert.deepEqual(route.order.map(item => item.recurringServiceStopId), route.rssIds);
  assert.deepEqual(route.order.map(item => item.order), [1, 2, 3, 4]);
  assert.deepEqual(route.order, route.recurringRouteOrder);
  assert.deepEqual(routeRecord('recurringRoutes', 'sibling'), sibling);
  assert.equal(routeRecord('recurringServiceStop', 'new-a').plannedRouteId, 'route');
  const visits = [...memory.records.values()].filter(stop => stop.recurringServiceStopId === 'new-a' && stop.serviceDate);
  assert.equal(visits.length, 5);
  assert.ok(visits.every(stop => stop.plannedRouteId === 'route'));
  const saved = [...memory.records];
  assert.equal((await general.createFirstRecurringServiceStop2.run(payload('new-a'))).rssId, 'new-a');
  assert.deepEqual([...memory.records], saved);
});

test('a changed destination or failed commit leaves no template, visits, or counters', async () => {
  fixture();
  const stop = { ...rss, id: 'new-rss' };
  const before = [...memory.records];
  await assert.rejects(general.createFirstRecurringServiceStop2.run(request({
    recurringServiceStop: { ...stop, day: 'Wednesday' }, destinationRouteId: 'route',
  }, 'owner')), { code: 'failed-precondition' });
  assert.deepEqual([...memory.records], before);

  const payload = request({ recurringServiceStop: stop, destinationRouteId: 'route' }, 'owner');
  const deniedCommit = new (require('./appErrors').HttpsError)('aborted', 'Test commit rejection');
  memory.commitError = deniedCommit;
  await assert.rejects(general.createFirstRecurringServiceStop2.run(payload), deniedCommit);
  assert.deepEqual([...memory.records], before);
  memory.commitError = null;
  assert.equal((await general.createFirstRecurringServiceStop2.run(payload)).rssId, 'new-rss');
});

test('creation without a chosen route never adds a stop to ambiguous or explicitly untouched routes', async () => {
  fixture();
  const run = (id, params) => general.createFirstRecurringServiceStop2.run(request({
    recurringServiceStop: { ...rss, id }, ...params,
  }, 'owner'));
  const original = routeRecord('recurringRoutes', 'route');
  assert.equal((await run('web-create', { syncRoute: false })).destinationRouteId, '');
  assert.deepEqual(routeRecord('recurringRoutes', 'route'), original);
  memory.set(c + '/recurringRoutes/sibling', original);
  await run('legacy-create');
  assert.deepEqual(routeRecord('recurringRoutes', 'route'), original);
  assert.deepEqual(routeRecord('recurringRoutes', 'sibling'), original);
});

test('an existing route using the technician document ID accepts the same canonical technician', async () => {
  fixture();
  memory.records.delete(c + '/companyUsers/tech');
  memory.set(c + '/companyUsers/employee-doc', { userId: 'tech', userName: 'Tech', status: 'Active' });
  memory.set(c + '/recurringRoutes/route', { techId: 'employee-doc', day: 'Monday' });
  const result = await general.createFirstRecurringServiceStop2.run(request({
    recurringServiceStop: { ...rss, id: 'new-rss' }, destinationRouteId: 'route',
  }, 'owner'));
  assert.equal(result.destinationRouteId, 'route');
  assert.equal(routeRecord('recurringRoutes', 'route').techId, 'employee-doc');
  assert.equal(routeRecord('recurringServiceStop', 'new-rss').techId, 'tech');
  await timed.onRssCreated.run({ params: { companyId: 'company', rssId: 'new-rss' } });
  assert.equal(routeRecord('recurringRoutes', 'route').isValid, true);
});

test('a route listener preserves concurrent additions and older ID-only members', async () => {
  fixture();
  const routePath = c + '/recurringRoutes/route';
  const first = { id: 'original-order', recurringServiceStopId: 'rss', order: 1 };
  memory.set(routePath, { day: 'Monday', techId: 'tech', order: [first], rssIds: ['legacy'] });
  memory.set(c + '/recurringServiceStop/legacy', { ...rss, id: 'legacy' });
  memory.set(c + '/recurringServiceStop/concurrent', { ...rss, id: 'concurrent' });
  memory.beforeCommit = () => memory.set(routePath, {
    order: [first, { id: 'added', recurringServiceStopId: 'concurrent', order: 2 }],
  }, { merge: true });
  await timed.onRssCreated.run({ params: { companyId: 'company', rssId: 'rss' } });
  const route = routeRecord('recurringRoutes', 'route');
  assert.deepEqual(route.rssIds, ['rss', 'concurrent', 'legacy']);
  assert.deepEqual(route.order.map(item => item.recurringServiceStopId), route.rssIds);
  assert.deepEqual(route.recurringRouteOrder, route.order);
});

test('removing the last old stop keeps a stop added while the removal is in progress', async () => {
  fixture();
  const routePath = c + '/recurringRoutes/route';
  const first = { id: 'original-order', recurringServiceStopId: 'rss', order: 1 };
  memory.set(routePath, { day: 'Monday', techId: 'tech', order: [first], rssIds: ['rss'] });
  memory.beforeCommit = () => memory.set(routePath, {
    order: [first, { id: 'added', recurringServiceStopId: 'concurrent', order: 2 }],
  }, { merge: true });
  await general.deleteRecurringServiceStop.run(request({ stopId: 'rss' }, 'owner'));
  assert.deepEqual(routeRecord('recurringRoutes', 'route').rssIds, ['concurrent']);
  assert.equal(routeRecord('recurringServiceStop', 'rss'), undefined);
});
test('actual v2 edit accepts nested iOS-compatible data without allowing pay injection', async () => {
  fixture();
  const req = request({ recurringServiceStop: { ...rss, payrollAgreement: { fixedAmountCents: 999999 } }, syncRoute: false }, 'owner');
  req.data = { data: req.data };
  const result = await general.updateRecurringServiceStop.run(req);
  assert.equal(result.success, true);
  assert.equal(memory.records.get(c + '/recurringServiceStop/rss').payrollAgreement, undefined);
});

test('an existing recurring stop edit saves and reports broken sales links without writing to them', async () => {
  fixture();
  const linked = { ...rss, salesAgreementId: 'unverified', salesBillingSubscriptionId: 'missing-plan' };
  const foreignAgreement = { companyId: 'another-company', customerId: 'customer', serviceCadence: 'monthly' };
  memory.set(c + '/recurringServiceStop/rss', linked);
  memory.set('salesAgreements/unverified', foreignAgreement);
  const result = await general.updateRecurringServiceStop.run(request({
    recurringServiceStop: { ...linked, description: 'Updated instructions' }, syncRoute: false,
  }, 'owner'));
  assert.equal(result.success, true);
  assert.match(result.serviceSetupWarning, /linked service agreement could not be verified/i);
  assert.match(result.serviceSetupWarning, /linked billing plan could not be verified/i);
  assert.equal(routeRecord('recurringServiceStop', 'rss').description, 'Updated instructions');
  assert.deepEqual(memory.records.get('salesAgreements/unverified'), foreignAgreement);
  assert.equal(memory.records.has('salesBillingSubscriptions/missing-plan'), false);
});

test('an existing recurring stop edit syncs the verified agreement and plan schedule', async () => {
  fixture();
  const linked = { ...rss, salesBillingSubscriptionId: 'plan' };
  memory.set(c + '/recurringServiceStop/rss', linked);
  memory.set('salesAgreements/agreement', { companyId: 'company', customerId: 'customer', serviceCadence: 'monthly' });
  memory.set('salesBillingSubscriptions/plan', {
    companyId: 'company', customerId: 'customer', agreementId: 'agreement', serviceCadence: 'monthly',
  });
  const result = await general.updateRecurringServiceStop.run(request({ recurringServiceStop: linked, syncRoute: false }, 'owner'));
  assert.equal(result.serviceSetupWarning, '');
  for (const path of ['salesAgreements/agreement', 'salesBillingSubscriptions/plan']) {
    assert.equal(memory.records.get(path).serviceCadence, 'weekly');
    assert.equal(memory.records.get(path).recurringServiceStopId, 'rss');
  }
});
test('actual rolling worker keeps the biweekly anchor and a repeat dispatch adds no visits', async () => {
  fixture();
  const last = new Date(); last.setHours(12, 0, 0, 0);
  last.setDate(last.getDate() - (last.getDay() + 6) % 7 - 14);
  const start = new Date(last); start.setDate(start.getDate() - 28);
  memory.set(c + '/recurringServiceStop/rss', { ...rss, startDate: start, lastCreated: last, frequency: 'Bi-Weekly' });
  memory.set(c + '/recurringServiceStop/rss/tasks/routine', { name: 'Checklist', type: 'Basic', contractedRate: 0, payrollMode: 'included' });
  memory.set(c + '/recurringServiceStop/rss/tasks/extra', { name: 'Extra', type: 'Basic', bodyOfWaterId: 'spa', contractedRate: 0, payrollMode: 'custom', manualPayOverrideCents: 1500, payrollStackBehavior: 'stackable', payQuantity: 2 });
  const payload = { data: { companyId: 'company', recurringServiceStopId: 'rss' } };
  await timed.processRecurringServiceStopTask.run(payload);
  const visits = [...memory.records].filter(([path, value]) => path.startsWith(c + '/serviceStops/') && value.recurringServiceStopId === 'rss' && value.serviceDate).map(([, value]) => value).sort((a, b) => a.serviceDate - b.serviceDate);
  assert.ok(visits.length > 0);
  const expected = new Date(last); expected.setDate(expected.getDate() + 14);
  assert.equal(visits[0].serviceDate.getTime(), expected.getTime());
  const count = visits.length;
  const taskCopies = () => [...memory.records].filter(([path]) => path.startsWith(c + '/serviceStops/') && path.includes('/tasks/')).map(([, value]) => value);
  assert.equal(taskCopies().length, count * 2);
  assert.deepEqual([...new Set(taskCopies().map(task => task.name))].sort(), ['Checklist', 'Extra']);
  assert.ok(taskCopies().every(task => task.bodyOfWaterId === (task.name === 'Extra' ? 'spa' : '')));
  assert.ok(taskCopies().every(task => task.payrollMode === undefined && task.manualPayOverrideCents === undefined && task.contractedRate === undefined));
  await timed.processRecurringServiceStopTask.run(payload);
  assert.equal([...memory.records].filter(([path, value]) => path.startsWith(c + '/serviceStops/') && value.recurringServiceStopId === 'rss' && value.serviceDate).length, count);
  assert.equal(taskCopies().length, count * 2);
});

test('a queued recurring worker rechecks the current agreement before creating visits', async () => {
  fixture();
  const start = new Date();
  start.setDate(start.getDate() - 14);
  memory.set(c + '/recurringServiceStop/rss', { ...rss, salesAgreementId: 'agreement', salesBillingSubscriptionId: 'missing-plan', startDate: start, lastCreated: start });
  memory.set('salesAgreements/agreement', { companyId: 'company', customerId: 'customer', status: 'accepted', serviceLifecycle: { status: 'paused' } });
  const task = { data: { companyId: 'company', recurringServiceStopId: 'rss' } };
  const visits = () => [...memory.records].filter(([path, value]) => path.startsWith(c + '/serviceStops/') && value.recurringServiceStopId === 'rss' && value.serviceDate);
  await timed.processRecurringServiceStopTask.run(task);
  assert.equal(visits().length, 0);
  memory.set('salesAgreements/agreement', { serviceLifecycle: { status: 'active' } }, { merge: true });
  await timed.processRecurringServiceStopTask.run(task);
  assert.ok(visits().length > 0);
  assert.ok(visits().every(([, stop]) => stop.salesAgreementId === 'agreement'));
});

test('an invalid legacy agreement link warns while the same recurring schedule keeps generating visits', async context => {
  fixture();
  const warnings = context.mock.method(console, 'warn');
  const start = new Date();
  start.setDate(start.getDate() - 14);
  memory.set(c + '/recurringServiceStop/rss', { ...rss, salesAgreementId: 'wrong-agreement', startDate: start, lastCreated: start });
  memory.set('salesAgreements/wrong-agreement', { companyId: 'different-company', customerId: 'customer', status: 'accepted' });
  const task = { data: { companyId: 'company', recurringServiceStopId: 'rss' } };
  const visits = () => [...memory.records.values()].filter(record => record.recurringServiceStopId === 'rss' && record.serviceDate);

  await timed.processRecurringServiceStopTask.run(task);
  assert.ok(visits().length > 0);
  assert.ok(visits().every(stop => !stop.salesAgreementId));
  assert.equal(routeRecord('recurringServiceStop', 'rss').salesAgreementId, 'wrong-agreement');
  assert.ok(warnings.mock.calls.some(call => call.arguments.some(argument =>
    String(argument).includes('The linked service agreement could not be verified'))));
  const count = visits().length;
  await timed.processRecurringServiceStopTask.run(task);
  assert.equal(visits().length, count);
});

// Canonical task-group defaults are shared by initial and later recurring generation.
test('actual recurring creation consumes the historical taskGroup/taskGroup/taskItems default', async () => {
  fixture();
  const group = c + '/settings/taskGroup/taskGroup/com_set_tg_recurring_service_stops';
  memory.set(group, { name: 'Weekly Service' });
  memory.set(group + '/taskItems/brush', { id: 'stale', name: 'Brush', type: 'Clean', contractedRate: 0, estimatedTime: 5 });
  await general.createFirstRecurringServiceStop2.run(request({ recurringServiceStop: { ...rss, id: 'canonical-rss' } }, 'owner'));
  const templates = [...memory.records].filter(([path]) => path.startsWith(c + '/recurringServiceStop/canonical-rss/tasks/'));
  const copies = [...memory.records].filter(([path, task]) => path.startsWith(c + '/serviceStops/') && path.includes('/tasks/') && task.name === 'Brush');
  assert.equal(templates.length, 1); assert.equal(templates[0][1].taskGroupTaskId, 'brush'); assert.equal(copies.length, 5);
});
test('actual recurring creation reads setup-era plural defaults without moving stored data', async () => {
  fixture();
  const group = c + '/settings/taskGroups/taskGroups/com_set_tg_recurring_service_stops';
  memory.set(group + '/taskItems/brush', { name: 'Brush', type: 'Clean', contractedRate: 0, estimatedTime: 5 });
  await general.createFirstRecurringServiceStop2.run(request({ recurringServiceStop: { ...rss, id: 'compat-rss' } }, 'owner'));
  const tasks = [...memory.records].filter(([path]) => path.startsWith(c + '/recurringServiceStop/compat-rss/tasks/'));
  assert.equal(tasks.length, 1); assert.equal(tasks[0][1].taskGroupTaskId, 'brush');
  assert.equal(memory.records.has(c + '/settings/taskGroup/taskGroup/com_set_tg_recurring_service_stops'), false);
});

const { calendarDate, dateKey } = require('./routeState');
const routeZone = 'America/Los_Angeles';
const routeDate = key => calendarDate(key, routeZone);
const routeRecord = (collection, id) => memory.records.get(`${c}/${collection}/${id}`);

function currentWeekFixture(context, opts = {}) {
  context.mock.timers.enable({ apis: ['Date'], now: new Date(opts.now || '2026-11-05T20:00:00Z') });
  fixture();
  memory.set(c, { ownerId: 'owner', timeZone: routeZone });
  memory.set(c + '/companyUsers/other', { userId: 'other', userName: 'Other Tech', status: 'Active' });
  memory.set(c + '/recurringServiceStop/rss', {
    ...rss, day: 'Friday', daysOfWeek: 'Friday', startDate: routeDate(opts.start || '2026-10-02'),
    lastCreated: routeDate('2026-11-13'), tech: 'Tech', frequency: opts.frequency || 'Weekly',
  });
  const stop = (date, fields = {}) => ({
    serviceDate: routeDate(date), techId: 'tech', tech: 'Tech', recurringServiceStopId: 'rss',
    operationStatus: 'Not Finished', ...fields,
  });
  memory.set(c + '/serviceStops/current', stop('2026-11-06', opts.current));
  memory.set(c + '/serviceStops/future', stop('2026-11-13'));
  memory.set(c + '/serviceStops/current/tasks/task', { workerId: 'tech', status: 'Scheduled', contractedRate: 500 });
  memory.set(c + '/activeRoutes/friday', {
    date: routeDate('2026-11-06'), techId: 'tech', serviceStopsIds: ['current'],
    order: [{ serviceStopId: 'current', order: 1 }], totalStops: 1, finishedStops: 0, status: 'Did Not Start',
  });
  memory.set(c + '/recurringRoutes/route', {
    day: 'Friday', techId: 'tech', rssIds: ['rss'], order: [{ recurringServiceStopId: 'rss', order: 1 }],
  });
  return { stop };
}

const routeRequests = {
  permanentMove: ['updateServiceStopDayPermanently', {
    serviceStopList: [{ id: 'current' }], newDay: 'Monday', newTech: { userId: 'other' },
  }],
  assignment: ['updateRecurringServiceStopsRouteAssignment', {
    recurringServiceStopIds: ['rss'], targetDay: 'Monday', targetTechId: 'other',
  }],
  update: ['updateRecurringServiceStop', { recurringServiceStop: {
    id: 'rss', day: 'Monday', daysOfWeek: 'Monday', techId: 'other',
  } }],
};
function routeCall(path, currentWeekReview) {
  const [name, payload] = routeRequests[path];
  return general[name].run(request({ ...payload, ...(currentWeekReview && { currentWeekReview }) }, 'owner'));
}
const routePreview = path => routeCall(path, { action: 'preview' });
const routeCommit = (path, preview, choices, requestId = 'schedule-change') =>
  routeCall(path, { action: 'commit', previewId: preview.previewId, requestId, choices });

for (const path of Object.keys(routeRequests)) {
  test(`${path} requires review and keeps Friday while starting Monday of the immediately following week`, async context => {
    currentWeekFixture(context);
    const before = [...memory.records];
    await assert.rejects(routeCall(path), { code: 'failed-precondition' });
    const preview = await routePreview(path);
    assert.deepEqual([...memory.records], before);
    assert.equal(preview.weekStart, '2026-11-01');
    assert.deepEqual(preview.schedules[0].nextDates, ['2026-11-09', '2026-11-16', '2026-11-23']);
    assert.deepEqual(preview.schedules[0].visits.map(row => row.id), ['current']);
    await assert.rejects(routeCommit(path, preview, []), { code: 'failed-precondition' });
    assert.deepEqual([...memory.records], before);
    const result = await routeCommit(path, preview, [{ stopId: 'current', action: 'keep' }]);
    assert.equal(result.success, true);
    assert.equal(dateKey(routeRecord('serviceStops', 'current').serviceDate, routeZone), '2026-11-06');
    assert.equal(routeRecord('serviceStops', 'current').techId, 'tech');
    assert.deepEqual(routeRecord('activeRoutes', 'friday').serviceStopsIds, ['current']);
    assert.equal(dateKey(routeRecord('serviceStops', 'future').serviceDate, routeZone), '2026-11-09');
    assert.equal(routeRecord('serviceStops', 'future').techId, 'other');
    assert.deepEqual(routeRecord('activeRoutes', 'com_ar_20261109_other').serviceStopsIds, ['future']);
    assert.equal(routeRecord('recurringServiceStop', 'rss').day, 'Monday');
    const again = await routeCommit(path, preview, [{ stopId: 'current', action: 'keep' }]);
    assert.equal(again.alreadyApplied, true);
    assert.equal(routeRecord('serviceStops', 'future').assignmentRevision, 1);
  });
}

test('a Route Builder move transfers the same recurring ID to the selected legacy route once', async context => {
  currentWeekFixture(context);
  memory.records.delete(c + '/companyUsers/other');
  memory.set(c + '/companyUsers/other-member', { userId: 'other', userName: 'Other Tech', status: 'Active' });
  memory.set(c + '/recurringServiceStop/rss', { id: 'legacy-data-id' }, { merge: true });
  memory.set(c + '/recurringServiceStop/second', { ...rss, id: 'second' });
  const sibling = { id: 'second-row', recurringServiceStopId: 'second', order: 4 };
  const original = { id: 'rss-row', recurringServiceStopId: 'rss', order: 1 };
  memory.set(c + '/recurringRoutes/route', {
    day: 'Friday', techId: 'tech', rssIds: ['rss', 'second'], recurringRouteOrder: [original, sibling],
  });
  memory.set(c + '/recurringRoutes/legacy-target', { day: 'Monday', techId: 'other-member', description: 'Preferred route' });
  memory.set(c + '/recurringRoutes/other-target', { day: 'Monday', techId: 'other', rssIds: ['rss'] });
  const legacySibling = { id: 'legacy-sibling-row', recurringServiceStopId: 'legacy-sibling', order: 1 };
  memory.set(c + '/recurringRoutes/legacy-source', {
    day: 'Sunday', techId: 'tech', order: [legacySibling], recurringRouteOrder: [legacySibling, original],
  });
  const run = currentWeekReview => general.updateRecurringServiceStopsRouteAssignment.run(request({
    recurringServiceStopIds: ['rss'], targetDay: 'Monday', targetTech: { userId: 'other' },
    destinationRouteId: 'legacy-target', currentWeekReview,
  }, 'owner'));
  const preview = await run({ action: 'preview' });
  const commit = { action: 'commit', previewId: preview.previewId, requestId: 'builder-move',
    choices: [{ stopId: 'current', action: 'keep' }] };
  const result = await run(commit);
  assert.equal(result.destinationRouteId, 'legacy-target');
  const source = routeRecord('recurringRoutes', 'route');
  assert.deepEqual(source.order, [{ ...sibling, order: 1 }]);
  assert.deepEqual(source.recurringRouteOrder, source.order);
  assert.deepEqual(source.rssIds, ['second']);
  assert.equal(routeRecord('recurringRoutes', 'other-target'), undefined);
  assert.deepEqual(routeRecord('recurringRoutes', 'legacy-source').recurringRouteOrder, [legacySibling]);
  const destination = routeRecord('recurringRoutes', 'legacy-target');
  assert.deepEqual(destination.rssIds, ['rss']);
  assert.deepEqual(destination.recurringRouteOrder, destination.order);
  assert.deepEqual(destination.order.map(item => item.id), ['rss-row']);
  assert.deepEqual(destination.order.map(item => item.recurringServiceStopId), ['rss']);
  assert.equal(destination.techId, 'other-member');
  assert.equal(destination.description, 'Preferred route');
  assert.equal(routeRecord('recurringServiceStop', 'rss').plannedRouteId, 'legacy-target');
  assert.equal(routeRecord('serviceStops', 'future').plannedRouteId, 'legacy-target');
  assert.deepEqual([...memory.records.keys()].filter(path => path.startsWith(c + '/recurringServiceStop/')).sort(),
    [c + '/recurringServiceStop/rss', c + '/recurringServiceStop/second']);
  assert.deepEqual([...memory.records].filter(([path, stop]) => path.startsWith(c + '/serviceStops/') && stop.recurringServiceStopId === 'rss')
    .map(([path]) => path).sort(),
    [c + '/serviceStops/current', c + '/serviceStops/future']);
  assert.equal((await run(commit)).alreadyApplied, true);
  assert.deepEqual(routeRecord('recurringRoutes', 'legacy-target').rssIds, ['rss']);
});

test('a Move with the same day and worker repairs planned route membership without rescheduling visits', async context => {
  currentWeekFixture(context);
  memory.set(c + '/recurringRoutes/route', { day: 'Thursday', techId: 'tech', rssIds: ['rss'] });
  memory.set(c + '/recurringRoutes/target', { day: 'Friday', techId: 'tech', rssIds: [] });
  const scheduled = routeRecord('recurringServiceStop', 'rss');
  const current = routeRecord('serviceStops', 'current');
  const future = routeRecord('serviceStops', 'future');
  const run = currentWeekReview => general.updateRecurringServiceStopsRouteAssignment.run(request({
    recurringServiceStopIds: ['rss'], targetDay: 'Friday', targetTech: { userId: 'tech' },
    destinationRouteId: 'target', currentWeekReview,
  }, 'owner'));

  const preview = await run({ action: 'preview' });
  assert.equal(preview.schedules[0].routeMembershipOnly, true);
  assert.deepEqual(preview.schedules[0].visits.map(visit => [visit.id, visit.state]), [['current', 'routeMembershipOnly']]);
  const result = await run({ action: 'commit', previewId: preview.previewId, requestId: 'membership-only', choices: [] });
  assert.equal(result.destinationRouteId, 'target');
  assert.equal(routeRecord('recurringRoutes', 'route'), undefined);
  assert.deepEqual(routeRecord('recurringRoutes', 'target').rssIds, ['rss']);
  const updated = routeRecord('recurringServiceStop', 'rss');
  assert.equal(updated.day, scheduled.day);
  assert.deepEqual(updated.lastCreated, scheduled.lastCreated);
  assert.equal(updated.routeScheduleRevision, scheduled.routeScheduleRevision);
  assert.deepEqual(routeRecord('serviceStops', 'current'), current);
  const relinked = routeRecord('serviceStops', 'future');
  assert.deepEqual(relinked.serviceDate, future.serviceDate);
  assert.equal(relinked.plannedRouteId, 'target');
  assert.deepEqual(routeRecord('activeRoutes', 'friday').serviceStopsIds, ['current']);
});

test('Move uses the requested day and separate technician, keeping the visit, tasks, and correct route counters', async context => {
  currentWeekFixture(context);
  const preview = await routePreview('permanentMove');
  await assert.rejects(routeCommit('permanentMove', preview, [{ stopId: 'current', action: 'move', dateKey: '2026-11-09', techId: 'other' }]), { code: 'invalid-argument' });
  await routeCommit('permanentMove', preview, [{ stopId: 'current', action: 'move', dateKey: '2026-11-05', techId: 'other' }]);
  const current = routeRecord('serviceStops', 'current');
  assert.equal(dateKey(current.serviceDate, routeZone), '2026-11-05');
  assert.equal(current.recurringServiceStopDateKey, '2026-11-06');
  assert.equal(current.techId, 'other');
  assert.equal(routeRecord('serviceStops', 'current/tasks/task').workerId, 'other');
  assert.equal(routeRecord('serviceStops', 'current/tasks/task').contractedRate, 500);
  assert.equal(routeRecord('activeRoutes', 'friday').totalStops, 0);
  assert.deepEqual(routeRecord('activeRoutes', 'com_ar_20261105_other').serviceStopsIds, ['current']);
});

test('overdue work appears and completed visits do not require a choice or create a replacement', async context => {
  const { stop } = currentWeekFixture(context, { current: { operationStatus: 'Finished' } });
  memory.set(c + '/serviceStops/overdue', stop('2026-11-03'));
  const preview = await routePreview('assignment');
  assert.deepEqual(preview.schedules[0].visits.map(row => [row.id, row.state]), [['current', 'history'], ['overdue', 'open']]);
  await routeCommit('assignment', preview, [{ stopId: 'overdue', action: 'keep' }]);
  assert.equal(routeRecord('serviceStops', 'current').operationStatus, 'Finished');
  assert.equal(dateKey(routeRecord('serviceStops', 'overdue').serviceDate, routeZone), '2026-11-03');
});

test('a stale preview cannot overwrite a concurrent completion, and a closed destination leaves no partial save', async context => {
  currentWeekFixture(context);
  const preview = await routePreview('assignment');
  memory.set(c + '/serviceStops/current', { operationStatus: 'In Progress' }, { merge: true });
  await assert.rejects(routeCommit('assignment', preview, [{ stopId: 'current', action: 'keep' }]), /Refresh the review/i);
  const retry = await routePreview('assignment');
  memory.set(c + '/activeRoutes/closed', { date: routeDate('2026-11-09'), techId: 'other', status: 'Finished', endTime: routeDate('2026-11-09') });
  const before = [...memory.records];
  await assert.rejects(routeCommit('assignment', retry, []), /destination route is closed/i);
  assert.deepEqual([...memory.records], before);
});

test('the rolling worker honors a reviewed biweekly off week and does not recreate past service or reset its tasks', async context => {
  currentWeekFixture(context, { frequency: 'Bi-Weekly', start: '2026-10-02' });
  memory.records.delete(c + '/serviceStops/current');
  memory.records.delete(c + '/serviceStops/current/tasks/task');
  const preview = await routePreview('assignment');
  assert.deepEqual(preview.schedules[0].visits, []);
  assert.deepEqual(preview.schedules[0].nextDates, ['2026-11-09', '2026-11-23', '2026-12-07']);
  await routeCommit('assignment', preview, []);
  const payload = { data: { companyId: 'company', recurringServiceStopId: 'rss' } };
  await timed.processRecurringServiceStopTask.run(payload);
  await timed.processRecurringServiceStopTask.run(payload);
  const dates = [...memory.records].filter(([path, stop]) => path.startsWith(c + '/serviceStops/') && stop.recurringServiceStopId === 'rss')
    .map(([, stop]) => dateKey(stop.serviceDate, routeZone)).sort();
  assert.deepEqual(dates, ['2026-11-09', '2026-11-23']);
});

test('a missing expected visit blocks a route change instead of pretending there is no visit due', async context => {
  currentWeekFixture(context);
  memory.records.delete(c + '/serviceStops/current');
  const preview = await routePreview('assignment');
  assert.match(preview.schedules[0].conflict, /missing/i);
  await assert.rejects(routeCommit('assignment', preview, []), /resolve the missing or duplicate visit/i);
  assert.equal(routeRecord('recurringServiceStop', 'rss').day, 'Friday');
});

test('an in-flight generator using the old schedule cannot create a stale visit or advance the new cursor', async context => {
  currentWeekFixture(context);
  memory.records.delete(c + '/serviceStops/future');
  memory.set(c + '/recurringServiceStop/rss', {
    lastCreated: routeDate('2026-11-06'), routeScheduleRevision: 1,
    type: 'Weekly Service', typeId: 'weekly', typeImage: 'figure.pool.swim', category: 'Route',
  }, { merge: true });
  memory.beforeCommit = () => memory.set(c + '/recurringServiceStop/rss', {
    routeScheduleRevision: 2, day: 'Monday',
    routeScheduleAnchorDateKey: '2026-11-09', routeScheduleEffectiveDateKey: '2026-11-08',
    routeScheduleTimeZone: routeZone, lastCreated: null,
  }, { merge: true });
  const payload = { data: { companyId: 'company', recurringServiceStopId: 'rss' } };
  await timed.processRecurringServiceStopTask.run(payload);
  assert.equal(routeRecord('recurringServiceStop', 'rss').lastCreated, null);
  assert.equal([...memory.records.values()].filter(stop => stop.recurringServiceStopId === 'rss').length, 1);
  await timed.processRecurringServiceStopTask.run(payload);
  const dates = [...memory.records.values()].filter(stop => stop.recurringServiceStopId === 'rss').map(stop => dateKey(stop.serviceDate, routeZone)).sort();
  assert.deepEqual(dates, ['2026-11-06', '2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30']);
});
