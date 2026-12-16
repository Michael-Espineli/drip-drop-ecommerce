const assert = require('node:assert/strict');
const { test } = require('node:test');
const { MemoryFirestore } = require('./testSupport/memoryFirestore');
const { createChemicalDeliveries } = require('./chemicalDeliveries');
const billing = require('./chemicalDeliveryBilling');

const company = 'companies/co';
const orderRoot = `${company}/chemicalDeliveries`;
const stockPath = `${company}/chemicalDrumStocks/stock`;
const purchasePath = `${company}/purchasedItems/purchase`;
const flag = 'featureFlags/feature_flag_022';

function setup(timing = 'immediate', actualCost = 4000) {
  const db = new MemoryFirestore({
    [flag]: { enabled: true },
    [company]: { ownerId: 'office', name: 'Pool Company' },
    'users/tech/userAccess/co': { status: 'active' },
    [`${company}/companyUsers/member`]: { userId: 'tech', userName: 'Tech' },
    [`${company}/serviceStops/stop`]: { techId: 'tech', customerId: 'customer', serviceLocationId: 'site' },
    [`${company}/customers/customer`]: { email: 'customer@example.test' },
    [`${company}/serviceLocations/site`]: { customerId: 'customer', name: 'Pool and spa' },
    [`${company}/associatedBusinesses/vendor`]: { name: 'Chemical Supply' },
    [`${company}/settings/companyWide`]: { chemicalDeliveryAutoSend: true },
    [`${company}/settings/genericItems/genericItems/product`]: { name: 'Chlorine', sellPrice: 7500, cost: 4000 },
    [`${company}/settings/dosages/dosages/chlorine`]: { name: 'Chlorine' },
    [`${company}/chemicalDeliveryRequests/request`]: {
      id: 'request', serviceLocationId: 'site', customerId: 'customer', stockId: 'stock', quantity: 3, status: 'requested',
    },
    [stockPath]: { openRequestId: 'request', productId: 'product', serviceLocationId: 'site', full: 0, empty: 2, connected: 1, capacity: 53, revision: 1 },
    [purchasePath]: { receiptId: 'receipt', venderId: 'vendor', productId: 'product', quantityString: '2', price: actualCost },
    [`${company}/receipts/receipt`]: { venderId: 'vendor' },
    'salesAgreements/plan-agreement': { companyId: 'co', customerId: 'customer', serviceLocationId: 'site', status: 'accepted', billingSubscriptionId: 'plan' },
    'salesBillingSubscriptions/plan': { companyId: 'co', customerId: 'customer', agreementId: 'plan-agreement', id: 'plan' },
    'chemicalDeliveryPolicies/plan-agreement': { companyId: 'co', customerId: 'customer', agreementId: 'plan-agreement', timing,
      rules: [{ productId: 'product', mode: 'delivery', dosageIds: ['chlorine'] }] },
  });
  const atMs = Date.UTC(2026, 11, 16);
  const handler = createChemicalDeliveries(db, () => atMs);
  const call = (action, values = {}, uid = 'office') => handler({
    auth: { uid }, data: { action, requestId: `${action}-1`, companyId: 'co', ...values },
  });
  const dispatch = (method = 'vendor') => call('dispatch', {
    requestIds: ['request'], method, vendorId: 'vendor', expectedDate: '2026-12-16', techId: 'member',
  });
  const receiveInput = orderId => ({
    orderId, revision: 1, deliveredDate: '2026-12-16', dropReference: 'TICKET-12',
    lines: [{ stockId: 'stock', quantity: 2, empties: 1 }],
  });
  const receive = (orderId, values, uid) => call('receive', { ...receiveInput(orderId), ...values }, uid);
  return { db, call, dispatch, receive, atMs };
}

test('partial drops move stock once across the office and field and leave the balance open', async () => {
  const { db, dispatch, receive, call } = setup();
  const { orderId } = await dispatch();
  const [office, tech] = await Promise.all([
    receive(orderId),
    receive(orderId, { stopId: 'stop' }, 'tech'),
  ]);
  assert.equal(office.dropId, tech.dropId);
  assert.equal(db.records.get(stockPath).full, 2);
  assert.equal(db.records.get(stockPath).empty, 1);
  assert.equal(db.records.get(`${orderRoot}/${orderId}`).status, 'partial');
  await assert.rejects(receive(orderId, { requestId: 'mismatch', lines: [{ stockId: 'stock', quantity: 1, empties: 1 }] }), { code: 'already-exists' });
  await assert.rejects(call('receive', { orderId }, 'other'), { code: 'permission-denied' });

  await receive(orderId, { revision: 2, requestId: 'last', dropReference: 'TICKET-13', lines: [{ stockId: 'stock', quantity: 1, empties: 1 }] });
  assert.equal(db.records.get(stockPath).openRequestId, '');
  assert.equal(db.records.get(`${orderRoot}/${orderId}`).status, 'received');
});

test('changed vendor cost holds the invoice despite auto-send and preserves the catalog price', async () => {
  const { db, dispatch, receive, call } = setup('immediate', 4500);
  const { orderId } = await dispatch();
  const { dropId } = await receive(orderId);
  const invoiceId = `si_delivery_${dropId}`;
  const invoicePath = `salesInvoices/${invoiceId}`;
  assert.deepEqual(db.records.get(invoicePath).chemicalDeliveryHoldIds, [dropId]);
  assert.throws(() => billing.assertDeliveryReady(db.records.get(invoicePath)), { code: 'failed-precondition' });
  assert.equal(db.records.has(`billingEmailQueue/${invoiceId}`), false);
  const matched = await call('matchReceipt', { orderId, dropId, stockId: 'stock', purchasedItemId: 'purchase' });
  assert.equal(matched.costStatus, 'costChanged');
  assert.equal(db.records.get(invoicePath).status, 'draft');
  assert.deepEqual(db.records.get(invoicePath).chemicalDeliveryHoldIds, [dropId]);
  assert.equal(db.records.has(`billingEmailQueue/${invoiceId}`), false);
  assert.equal(db.records.get(purchasePath).billingOwner, 'chemicalDelivery');
  assert.equal(db.records.get(purchasePath).billable, false);
  assert.equal(db.records.get(invoicePath).totalAmountCents, 15000);
  assert.equal(db.records.has(`${company}/alerts/chemical_cost_${dropId}`), true);
  assert.equal(db.records.get(`${company}/settings/genericItems/genericItems/product`).cost, 4000);
  await call('reviewCost', { orderId, dropId, reason: 'Keep agreed selling price' });
  assert.deepEqual(db.records.get(invoicePath).chemicalDeliveryHoldIds, []);
  assert.equal(db.records.get(invoicePath).status, 'draft');
  assert.equal(db.records.has(`billingEmailQueue/${invoiceId}`), false);
});

test('a matching receipt releases an unchanged separate invoice to the configured sender', async () => {
  const { db, dispatch, receive, call } = setup();
  const { orderId } = await dispatch();
  const { dropId } = await receive(orderId);
  await call('matchReceipt', { orderId, dropId, stockId: 'stock', purchasedItemId: 'purchase' });
  assert.equal(db.records.get(`billingEmailQueue/si_delivery_${dropId}`).status, 'pending');
  assert.deepEqual(db.records.get(`salesInvoices/si_delivery_${dropId}`).chemicalDeliveryHoldIds, []);
});

test('monthly delivery charges claim the regular invoice once and hold it until receipt review', async () => {
  const { db, atMs, dispatch, receive, call } = setup('monthly', 4500);
  const { orderId } = await dispatch();
  const { dropId } = await receive(orderId);
  const plan = db.records.get('salesBillingSubscriptions/plan');
  const invoiceId = 'regular-invoice';
  const rows = await db.runTransaction(tx => billing.readManualDeliveries(db, tx, plan, atMs));
  assert.deepEqual(rows.map(row => row.id), [dropId]);
  assert.equal(billing.pendingCost(rows[0].data()), true);
  assert.equal(billing.linesFor(rows[0].data())[0].totalAmountCents, 15000);
  db.set(`salesInvoices/${invoiceId}`, { id: invoiceId, companyId: 'co', status: 'draft', chemicalDeliveryHoldIds: [dropId] });
  await db.runTransaction(tx => billing.claimManualDeliveries(tx, rows, invoiceId));
  assert.deepEqual(await db.runTransaction(tx => billing.readManualDeliveries(db, tx, plan, atMs)), []);
  await call('matchReceipt', { orderId, dropId, stockId: 'stock', purchasedItemId: 'purchase' });
  assert.deepEqual(db.records.get(`salesInvoices/${invoiceId}`).chemicalDeliveryHoldIds, [dropId]);
  await call('reviewCost', { orderId, dropId, reason: 'Approved for monthly invoice' });
  assert.deepEqual(db.records.get(`salesInvoices/${invoiceId}`).chemicalDeliveryHoldIds, []);
});

test('crew-only assignments are receivable without a routine visit', async () => {
  const { db, dispatch, receive, call } = setup();
  db.set(flag, { enabled: false });
  await assert.rejects(dispatch('crew'), { code: 'failed-precondition' });
  db.set(flag, { enabled: true });
  const { orderId } = await dispatch('crew');
  assert.equal((await call('list', { assignedOnly: true }, 'tech')).deliveries[0].id, orderId);
  const { dropId } = await receive(orderId, {}, 'tech');
  assert.equal(db.records.get(`billingEmailQueue/si_delivery_${dropId}`).status, 'pending');
});

test('Stripe holds a recurring draft while a receipt is missing and attaches each charge once', async () => {
  const { db, dispatch, receive, call, atMs } = setup('monthly');
  db.set('salesBillingSubscriptions/plan', {
    stripeSubscriptionId: 'sub_site', stripeCustomerId: 'cus_site', stripeConnectedAccountId: 'acct_pool',
  }, { merge: true });
  const { orderId } = await dispatch();
  const { dropId } = await receive(orderId);
  const remote = { id: 'in_site', subscription: 'sub_site', customer: 'cus_site', status: 'draft',
    auto_advance: true, currency: 'usd', created: atMs / 1000, billing_reason: 'subscription_cycle' };
  const items = [];
  const stripe = {
    invoices: { retrieve: async () => ({ ...remote }), update: async (_id, patch) => Object.assign(remote, patch) },
    invoiceItems: { list: async () => ({ data: items, has_more: false }), create: async payload => items.push(payload) },
  };
  const event = { account: 'acct_pool', data: { object: { ...remote } } };
  const context = await billing.applyStripeDeliveryCharges(db, stripe, event);
  assert.equal(items.length, 1);
  assert.equal(items[0].amount, 15000);
  assert.equal(remote.auto_advance, false);
  assert.equal(remote.collection_method, 'send_invoice');
  const invoicePath = 'salesInvoices/sinv_in_site';
  assert.deepEqual(db.records.get(invoicePath).chemicalDeliveryHoldIds, [dropId]);
  assert.equal(db.records.get(invoicePath).chemicalDeliveryPreparing, true);
  await billing.finishStripeDeliveryCharges(db, stripe, context);
  assert.equal(remote.auto_advance, false);
  assert.equal(db.records.get(invoicePath).chemicalDeliveryPreparing, false);
  await billing.applyStripeDeliveryCharges(db, stripe, event);
  assert.equal(items.length, 1);
  await call('matchReceipt', { orderId, dropId, stockId: 'stock', purchasedItemId: 'purchase' });
  assert.deepEqual(db.records.get(invoicePath).chemicalDeliveryHoldIds, []);
});

test('a crew delivery guarded by Stripe can resume a prepared draft on retry', async () => {
  const { db, dispatch, receive, atMs } = setup('monthly');
  db.set('salesBillingSubscriptions/plan', {
    stripeSubscriptionId: 'sub_site', stripeCustomerId: 'cus_site', stripeConnectedAccountId: 'acct_pool',
  }, { merge: true });
  const { orderId } = await dispatch('crew');
  await receive(orderId);
  const remote = { id: 'in_retry', subscription: 'sub_site', customer: 'cus_site', status: 'draft',
    auto_advance: true, currency: 'usd', created: atMs / 1000, billing_reason: 'subscription_cycle' };
  const items = [];
  const stripe = {
    invoices: { retrieve: async () => ({ ...remote }), update: async (_id, patch) => Object.assign(remote, patch) },
    invoiceItems: { list: async () => ({ data: items, has_more: false }), create: async payload => items.push(payload) },
  };
  const event = { account: 'acct_pool', data: { object: { ...remote } } };
  await billing.applyStripeDeliveryCharges(db, stripe, event);
  const retry = await billing.applyStripeDeliveryCharges(db, stripe, event);
  await billing.finishStripeDeliveryCharges(db, stripe, retry);
  assert.equal(items.length, 1);
  assert.equal(remote.auto_advance, true);
});
