const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MemoryFirestore } = require('./testSupport/MemoryFirestore');
const { createSalesAgreementNotifications } = require('./salesAgreementNotifications');

const path = 'salesAgreements/agreement';
const companyAlertPath = 'companies/company/alerts/sales_agreement_accepted_agreement';
const accepted = {
  companyId: 'company', companyName: 'Pool Company', customerId: 'customer',
  customerUserId: 'home', customerName: 'Home Owner', acceptedByUserId: 'home',
  status: 'accepted', acceptedSource: 'customerPortal', title: 'Weekly pool care',
  customerBillingPreference: 'invoice', operationsSetupStatus: 'needsRecurringServiceStop',
};
function fixture(agreement = {}, records = {}) {
  const db = new MemoryFirestore({
    'companies/company': { ownerId: 'owner' },
    'companies/company/companyUsers/manager-doc': { userId: 'manager', roleName: 'Manager', status: 'Active' },
    'companies/company/companyUsers/tech-doc': { userId: 'tech', roleName: 'Tech', status: 'Active' },
    [path]: { ...accepted, ...agreement }, ...records,
  });
  const worker = createSalesAgreementNotifications(db);
  const event = () => ({ before: { exists: true, data: () => ({ status: 'sent' }) }, after: db.snapshot(path, db.records) });
  return { db, worker, event, run: () => worker.onAgreementWritten(event(), { params: { agreementId: 'agreement' } }) };
}

for (const source of ['customerPortal', 'emailLink']) {
  test(`${source} acceptance creates one company alert linked to the agreement`, async () => {
    const f = fixture({ acceptedSource: source });
    await f.run();
    const alert = f.db.records.get(companyAlertPath);
    assert.equal(alert.title, 'Service Agreement accepted');
    assert.equal(alert.status, 'unread');
    assert.equal(alert.route, '/company/sales/agreements/agreement');
    assert.match(alert.message, /Home Owner accepted Weekly pool care/);
    assert.match(alert.message, /Billing choice: Invoice/);
    assert.equal(alert.relatedEntity.id, 'agreement');
    assert.deepEqual([...f.db.records.keys()].filter(p => p.includes('/alerts/')), [companyAlertPath]);
    assert.ok(f.db.records.get(path).companyAcceptanceAlertCreatedAt);
  });
}

test('an already accepted record with a missing marker recovers on a later update', async () => {
  const f = fixture();
  const event = f.event();
  event.before = event.after;
  await f.worker.onAgreementWritten(event, { params: { agreementId: 'agreement' } });
  assert.ok(f.db.records.has(companyAlertPath));
});

test('legacy customer attribution works without a source but explicit company acceptance does not notify', async () => {
  const f = fixture({ acceptedSource: '' });
  await f.run();
  assert.ok(f.db.records.has(companyAlertPath));
  for (const agreement of [
    { acceptedSource: '', acceptedByUserId: 'owner' },
    { acceptedSource: 'internalManual' }, { acceptedSource: 'customerOffline' },
    { status: 'sent' }, { status: 'rejected' }, { status: 'canceled' },
  ]) {
    const skipped = fixture(agreement);
    await skipped.run();
    assert.equal(skipped.db.records.has(companyAlertPath), false);
  }
});

test('a stale accepted event cannot alert after the current agreement has been canceled', async () => {
  const f = fixture(), event = f.event();
  f.db.set(path, { status: 'canceled' }, { merge: true });
  await f.worker.onAgreementWritten(event, { params: { agreementId: 'agreement' } });
  assert.equal(f.db.records.has(companyAlertPath), false);
});

test('missing/deleted agreements are ignored', async () => {
  const f = fixture(), event = f.event();
  f.db.records.delete(path);
  await f.worker.onAgreementWritten(event, { params: { agreementId: 'agreement' } });
  await f.run();
  assert.equal(f.db.records.has(companyAlertPath), false);
});

test('duplicate and concurrent events preserve read/archived notifications and original timestamps', async () => {
  const f = fixture();
  await Promise.all([f.run(), f.run()]);
  const createdAt = f.db.records.get(companyAlertPath).createdAt;
  f.db.set(companyAlertPath, { status: 'read', read: true }, { merge: true });
  f.db.set(path, { companyAcceptanceAlertCreatedAt: null }, { merge: true });
  await f.run();
  assert.equal(f.db.records.get(companyAlertPath).status, 'read');
  assert.equal(f.db.records.get(companyAlertPath).createdAt, createdAt);
  assert.deepEqual([...f.db.records.keys()].filter(p => p.includes('/alerts/')), [companyAlertPath]);
});

test('a failed marker write can retry without altering the company alert', async () => {
  const f = fixture();
  const event = f.event();
  event.after.ref.set = async () => { throw Error('temporary outage'); };
  await assert.rejects(f.worker.onAgreementWritten(event, { params: { agreementId: 'agreement' } }), /temporary outage/);
  assert.ok(f.db.records.has(companyAlertPath));
  assert.equal(f.db.records.get(path).companyAcceptanceAlertCreatedAt, undefined);
  f.db.set(companyAlertPath, { status: 'read', read: true }, { merge: true });
  await f.run();
  assert.equal(f.db.records.get(companyAlertPath).status, 'read');
  assert.ok(f.db.records.get(path).companyAcceptanceAlertCreatedAt);
});

test('one-time estimates retain acceptance alerts without recurring-setup notifications', async () => {
  const f = fixture({ sourceType: 'oneOffJob', recurringServiceStopId: 'stop' });
  await f.run();
  assert.equal(f.db.records.get(companyAlertPath).title, 'Estimate accepted');
  assert.equal(f.db.records.has('users/home/alerts/sales_agreement_service_setup_agreement'), false);
});

test('the existing customer setup notification remains linked and is safe on retry', async () => {
  const f = fixture({ recurringServiceStopId: 'stop', recurringRouteId: 'route' });
  await f.run();
  const alertPath = 'users/home/alerts/sales_agreement_service_setup_agreement';
  assert.equal(f.db.records.get(alertPath).route, '/client/service-agreements/agreement');
  f.db.set(alertPath, { status: 'read', read: true }, { merge: true });
  f.db.set(path, { recurringServiceSetupCustomerNotifiedAt: null }, { merge: true });
  await f.run();
  assert.equal(f.db.records.get(alertPath).status, 'read');
});

test('the shared company writer retains repair payloads without writing personal copies', async () => {
  const f = fixture();
  await f.worker.writeCompanyWorkflowAlert({ companyId: 'company', alertId: 'repair', payload: { source: 'repairRequests', route: '/company/repair-requests/detail/repair', status: 'unread' } });
  assert.deepEqual([...f.db.records.keys()].filter(p => p.includes('/alerts/')), ['companies/company/alerts/repair']);
  assert.equal(f.db.records.get('companies/company/alerts/repair').source, 'repairRequests');
});
