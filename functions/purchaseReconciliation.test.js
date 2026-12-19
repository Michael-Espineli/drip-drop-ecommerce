const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MemoryFirestore } = require('./testSupport/memoryFirestore');
const { createPurchaseReconciliation } = require('./purchaseReconciliation');
const { createPartApprovalRejection, createReconciledPurchaseApproval } = require('./partApprovalRejection');

const company = 'companies/co';
const purchasePath = id => `${company}/purchasedItems/${id}`;
const shoppingPath = id => `${company}/shoppingList/${id}`;
const owner = { uid: 'owner' };
const tech = { uid: 'tech' };
const now = new Date('2026-12-17T16:00:00Z');
const line = {
  id: 'line', name: 'Pump seal', quantityString: '2', price: 805, date: now, techId: 'tech',
  receiptId: 'receipt', billable: true, invoiced: false, receiptLineTotalCents: 1713, totalAfterTax: 1713, total: 1610,
};

function setup(extra = {}) {
  const db = new MemoryFirestore({
    [company]: { ownerId: 'owner' },
    [purchasePath('line')]: line,
    [`${company}/receipts/receipt`]: { purchasedItemIds: ['line'], numberOfItems: 1, cost: 1610, tax: 103, costAfterTax: 1713 },
    [`${company}/workOrders/job-a`]: { internalId: 'JOB-A', customerId: 'a', customerName: 'Customer A', billingStatus: 'accepted' },
    [`${company}/workOrders/job-b`]: { internalId: 'JOB-B', customerId: 'b', customerName: 'Customer B' },
    [`${company}/customers/a`]: { firstName: 'Customer', lastName: 'A', userId: 'customer-a' },
    [`${company}/customers/b`]: { firstName: 'Customer', lastName: 'B', userId: 'customer-b' },
    'users/tech/userAccess/co': { roleId: 'tech', roleName: 'Technician' },
    [`${company}/roles/tech`]: { name: 'Technician', permissionIdList: ['10', '20', '104'] },
    ...extra,
  });
  const reconcile = createPurchaseReconciliation(db, () => now);
  const responseOptions = { now: () => now, append: event => [event] };
  return {
    db, read: path => db.records.get(path),
    save: (data, auth = tech) => reconcile({ auth, data: { companyId: 'co', purchasedItemId: 'line', ...data } }),
    reject: approvalId => createPartApprovalRejection(db, responseOptions)({ auth: owner, data: { companyId: 'co', approvalId } }),
    approve: approvalId => createReconciledPurchaseApproval(db, responseOptions)({
      auth: owner, data: { companyId: 'co', approvalId, note: 'Customer approved in person' },
    }),
  };
}

test('split once on retry and allocate the full receipt cost across two customers', async () => {
  const f = setup();
  const action = { action: 'split', requestId: 'split-once', quantity: 1 };
  const [first, retry] = await Promise.all([f.save(action), f.save(action)]);
  assert.equal(first.id, retry.id);
  const source = f.read(purchasePath('line'));
  const child = f.read(purchasePath(first.id));
  assert.deepEqual([source.quantityString, child.quantityString], ['1', '1']);
  assert.equal(source.receiptLineTotalCents + child.receiptLineTotalCents, 1713);
  assert.equal(source.totalAfterTax + child.totalAfterTax, 1713);
  assert.equal(f.read(`${company}/receipts/receipt`).numberOfItems, 2);
  assert.deepEqual(f.read(`${company}/receipts/receipt`).purchasedItemIds, ['line', first.id]);

  const direct = await f.save({ action: 'job', jobId: 'job-a' });
  const fallback = await f.save({ action: 'approval', purchasedItemId: first.id, requestId: 'approval-b', customerId: 'b', unitPriceCents: 1200 });
  assert.equal(f.read(shoppingPath(direct.id)).customerId, 'a');
  assert.equal(f.read(shoppingPath(direct.id)).materialUsageOnly, true);
  assert.deepEqual(f.read(`${company}/workOrders/job-a`).purchasedItemsIds, ['line']);
  assert.equal(f.read(shoppingPath(fallback.id)).customerId, 'b');
  assert.equal(f.read(purchasePath(first.id)).partApprovalRequestId, fallback.approvalId);
});

test('a shopping-list item takes one matching portion and preserves its approved scope', async () => {
  const approval = 'customerPartApprovals/approved';
  const f = setup({
    [shoppingPath('planned')]: { name: 'Seal', jobId: 'job-a', customerId: 'a', quantity: '1', partApprovalRequestId: 'approved', status: 'Need to Purchase' },
    [approval]: { companyId: 'co', jobId: 'job-a', customerId: 'a', approvalStatus: 'approved', shoppingListItemId: 'planned', plannedUnitPriceCents: 2100 },
  });
  await assert.rejects(f.save({ action: 'shopping', shoppingItemId: 'planned' }), /Split the purchase line/);
  const split = await f.save({ action: 'split', requestId: 'portion', quantity: 1 });
  await f.save({ action: 'shopping', shoppingItemId: 'planned' });
  assert.equal(f.read(shoppingPath('planned')).purchasedItem, 'line');
  assert.equal(f.read(approval).fulfillmentStatus, 'purchased');
  assert.equal(f.read(approval).plannedUnitPriceCents, 2100);
  assert.equal(f.read(purchasePath('line')).partApprovalRequestId, 'approved');
  await assert.rejects(f.save({ action: 'shopping', shoppingItemId: 'planned', purchasedItemId: split.id }), /already has an assignment/);
});

test('new pending approval stays on hold, keeps the receipt when approved, and cannot then be rejected', async () => {
  const f = setup();
  const action = { action: 'approval', requestId: 'approval-a', customerId: 'a', unitPriceCents: 1400 };
  const created = await f.save(action);
  assert.deepEqual(await f.save(action), created);
  const approvalPath = `customerPartApprovals/${created.approvalId}`;
  assert.equal(f.read(approvalPath).approvalStatus, 'pending');
  assert.equal(f.read(approvalPath).customerUserId, 'customer-a');
  assert.equal(f.read(approvalPath).sourcePurchasedItemId, 'line');
  assert.equal(f.read(purchasePath('line')).partApprovalRequestId, created.approvalId);
  assert.equal(f.read(purchasePath('line')).shoppingListItemId, created.id);
  assert.deepEqual(f.read(`${company}/receipts/receipt`).purchasedItemIds, ['line']);
  assert.equal(f.read(shoppingPath(created.id)).shoppingListActive, false);
  assert.equal(f.read(shoppingPath(created.id)).purchasedItem, 'line');
  assert.equal(f.read(shoppingPath(created.id)).needsAction, false);
  await f.approve(created.approvalId);
  assert.equal(f.read(approvalPath).approvedPricingSnapshot.plannedTotalPriceCents, 2800);
  assert.equal(f.read(shoppingPath(created.id)).status, 'Purchased');
  assert.equal(f.read(shoppingPath(created.id)).shoppingListActive, true);
  assert.equal(f.read(shoppingPath(created.id)).purchasedItem, 'line');
  assert.equal(f.read(purchasePath('line')).status, 'Connected to Part Approval');
  await assert.rejects(f.reject(created.approvalId), /Purchasing, fulfillment, or billing has started/);
});

test('declining a pending purchase approval releases its links and leaves the receipt intact', async () => {
  const f = setup();
  const action = { action: 'approval', requestId: 'declined', customerId: 'a', unitPriceCents: 1200 };
  const { id, approvalId } = await f.save(action);
  await f.reject(approvalId);
  assert.equal(f.read(shoppingPath(id)), undefined);
  assert.equal(f.read(purchasePath('line')).partApprovalRequestId, '');
  assert.equal(f.read(purchasePath('line')).shoppingListItemId, '');
  assert.equal(f.read(purchasePath('line')).receiptLineTotalCents, 1713);
  await assert.rejects(f.save(action), /already has a record/);
  await assert.rejects(f.approve(approvalId), /already has a response/);
  const { id: jobShoppingId } = await f.save({ action: 'job', jobId: 'job-b' });
  assert.equal(f.read(shoppingPath(jobShoppingId)).customerId, 'b');
});

test('personal and returned outcomes are recorded, and legacy reverse links block competing resolutions', async () => {
  const f = setup({ [purchasePath('return')]: { ...line, id: 'return' }, [purchasePath('linked')]: { ...line, id: 'linked' },
    [shoppingPath('legacy')]: { purchasedItemId: 'linked', status: 'Purchased' } });
  await f.save({ action: 'personal' });
  await f.save({ action: 'returned', purchasedItemId: 'return' });
  assert.equal(f.read(purchasePath('line')).personalPurchase, true);
  assert.equal(f.read(purchasePath('return')).returned, true);
  await assert.rejects(f.save({ action: 'personal', purchasedItemId: 'linked' }), /already has an assignment/);
  await assert.rejects(f.save({ action: 'job', jobId: 'job-b' }, { uid: 'outsider' }), { code: 'permission-denied' });
});

test('a transaction failure leaves the original quantity and receipt untouched', async () => {
  const f = setup();
  f.db.commitError = new Error('commit failed');
  await assert.rejects(f.save({ action: 'split', quantity: 1, requestId: 'failed' }), /commit failed/);
  assert.equal(f.read(purchasePath('line')).quantityString, '2');
  assert.equal(f.read(`${company}/receipts/receipt`).numberOfItems, 1);
});
