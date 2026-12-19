const admin = require('firebase-admin');
const { onCall } = require('firebase-functions/v2/https');
const { randomUUID } = require('node:crypto');
const { companyActor, can, documentId, fail, key } = require('./companyActor');

function assertPartCanBeRejected(approval, item = {}) {
  const started = [approval, item].some(row => row.purchasedItem || row.purchasedItemId || row.datePurchased ||
    row.purchasedAt || row.deliveredAt || row.installedAt || row.invoiced || row.invoiceId || row.salesInvoiceId ||
    ['purchased', 'delivered', 'installed', 'invoiced', 'paid'].includes(key(row.status)) ||
    ['purchased', 'delivered', 'installed', 'invoiced'].includes(key(row.fulfillmentStatus)));
  if (started) fail('failed-precondition', 'Purchasing, fulfillment, or billing has started. Review the item before rejecting the request.');
}

async function pendingReconciledPurchase(tx, company, approvalSnap, itemSnap) {
  const approval = approvalSnap.data() || {};
  if (approval.sourceRecordType !== 'purchaseReconciliation' ||
      key(approval.approvalStatus || approval.status) !== 'pending' || !approval.sourcePurchasedItemId) return null;
  const item = itemSnap?.data() || {};
  const purchaseSnap = await tx.get(company.collection('purchasedItems').doc(documentId(approval.sourcePurchasedItemId, 'Purchase')));
  const purchase = purchaseSnap.data() || {};
  if (!purchaseSnap.exists || !itemSnap?.exists || purchase.partApprovalRequestId !== approvalSnap.id ||
      purchase.shoppingListItemId !== itemSnap.id || item.partApprovalRequestId !== approvalSnap.id ||
      item.purchasedItem !== purchaseSnap.id || item.shoppingListActive !== false || key(item.status) !== 'purchased' ||
      purchase.returned || purchase.personalPurchase || purchase.jobId || purchase.invoiced || item.invoiced ||
      purchase.invoiceId || purchase.invoiceRef || purchase.salesInvoiceId || item.invoiceId || item.invoiceRef || item.salesInvoiceId ||
      item.installedAt || item.deliveredAt) {
    fail('failed-precondition', 'The linked purchase changed. Ask the company to review it before responding to this request.');
  }
  return purchaseSnap.ref;
}

function releaseRejectedPurchase(tx, ref, timestamp) {
  if (!ref) return;
  tx.update(ref, {
    partApprovalRequestId: '', shoppingListItemId: '', customerId: '', customerName: '',
    status: 'Needs Reconciliation', updatedAt: timestamp,
  });
}

function createPartApprovalRejection(db, { now = () => new Date(), append = value => admin.firestore.FieldValue.arrayUnion(value) } = {}) {
  return async function reject(request) {
    const data = request.data || {};
    const companyId = documentId(data.companyId, 'Company');
    const id = documentId(data.approvalId, 'Approval');
    return db.runTransaction(async tx => {
      const actor = await companyActor(db, tx, companyId, request.auth?.uid, request.auth?.token);
      const company = db.collection('companies').doc(companyId);
      const ref = db.collection('customerPartApprovals').doc(id);
      const snap = await tx.get(ref), approval = snap.data() || {};
      if (!snap.exists || approval.companyId !== companyId) fail('not-found', 'Part approval not found.');
      const ids = [actor.uid, actor.user.id].filter(Boolean);
      const assigned = [approval.techId, approval.assignedTechId, approval.assignedToUserId, ...(approval.assignedTechIds || [])].some(value => ids.includes(value));
      if (!assigned && !['244', '24', '400', '404'].some(permission => can(actor, permission))) fail('permission-denied', 'You cannot reject this approval.');
      if (key(approval.approvalStatus || approval.status) === 'rejected') return { status: 'rejected' };
      const itemId = approval.shoppingListItemId || approval.shoppingItemId;
      const itemSnap = itemId ? await tx.get(company.collection('shoppingList').doc(documentId(itemId, 'Shopping item'))) : null;
      if (itemSnap?.exists && ![itemSnap.data().partApprovalRequestId, itemSnap.data().approvalRequestId, itemSnap.data().customerApprovalRequestId].includes(id)) {
        fail('failed-precondition', 'Review the linked shopping item before rejecting the approval.');
      }
      const releasedPurchase = await pendingReconciledPurchase(tx, company, snap, itemSnap);
      if (!releasedPurchase) assertPartCanBeRejected(approval, itemSnap?.data());
      if (!releasedPurchase && itemId && (await tx.get(company.collection('purchasedItems').where('shoppingListItemId', '==', itemId).limit(1))).size) {
        fail('failed-precondition', 'A purchase is linked to this material. Review it before rejecting the request.');
      }
      let taskSnap;
      if (approval.jobId && approval.linkedTaskId) {
        taskSnap = await tx.get(company.collection('workOrders').doc(documentId(approval.jobId, 'Job'))
          .collection('tasks').doc(documentId(approval.linkedTaskId, 'Task')));
      }
      const timestamp = now(), note = String(data.note || 'Declined on behalf of customer').trim().slice(0, 2000);
      const history = {
        id: `cpa_hist_${randomUUID()}`, action: 'staffRejected', status: 'rejected', note, createdAt: timestamp,
        source: 'staffOnBehalfOfCustomer', sourceLabel: 'Staff on behalf of customer', actorUserId: actor.uid, actorUserName: actor.name,
      };
      tx.set(ref, {
        status: 'rejected', approvalStatus: 'rejected', response: 'rejected', fulfillmentStatus: 'rejected',
        responseNote: note, respondedAt: timestamp, respondedByUserId: actor.uid, respondedByUserName: actor.name,
        responseSource: history.source, responseSourceLabel: history.sourceLabel, respondedOnBehalfOfCustomer: true,
        shoppingListItemId: '', shoppingItemId: '', shoppingListPath: '', history: append(history), updatedAt: timestamp,
      }, { merge: true });
      releaseRejectedPurchase(tx, releasedPurchase, timestamp);
      if (itemSnap?.exists) tx.delete(itemSnap.ref);
      if (taskSnap?.exists && taskSnap.data().customerApprovalRequestId === id) {
        const items = (taskSnap.data().shoppingListItemIds || []).filter(value => value !== itemId);
        tx.set(taskSnap.ref, {
          customerApproval: false, customerApprovalStatus: 'rejected', customerApprovalRespondedAt: timestamp,
          shoppingListItemIds: items,
          ...(taskSnap.data().shoppingListItemId === itemId ? { shoppingListItemId: items[0] || '' } : {}),
          updatedAt: timestamp,
        }, { merge: true });
      }
      return { status: 'rejected' };
    });
  };
}

function createReconciledPurchaseApproval(db, { now = () => new Date(), append = value => admin.firestore.FieldValue.arrayUnion(value) } = {}) {
  return async request => {
    const data = request.data || {};
    const companyId = documentId(data.companyId, 'Company');
    const approvalId = documentId(data.approvalId, 'Approval');
    return db.runTransaction(async tx => {
      const actor = await companyActor(db, tx, companyId, request.auth?.uid, request.auth?.token, { includeAccessDetails: true });
      const canManageApproval = can(actor, '108') ||
        actor.role?.workspacePermissionsConfigured !== true && can(actor, '404');
      if (!canManageApproval || !can(actor, '404')) fail('permission-denied', 'Part approval and billing edit permissions are required.');
      const company = db.collection('companies').doc(companyId);
      const snap = await tx.get(db.collection('customerPartApprovals').doc(approvalId));
      const approval = snap.data() || {};
      if (!snap.exists || approval.companyId !== companyId || approval.sourceRecordType !== 'purchaseReconciliation') {
        fail('not-found', 'This part approval was not found.');
      }
      const status = key(approval.approvalStatus || approval.status);
      if (status === 'approved') return { status };
      if (status !== 'pending') fail('failed-precondition', 'This part approval already has a response.');
      const itemSnap = await tx.get(company.collection('shoppingList').doc(documentId(approval.shoppingListItemId, 'Shopping item')));
      const purchaseRef = await pendingReconciledPurchase(tx, company, snap, itemSnap);
      if (!purchaseRef) fail('failed-precondition', 'The purchase link is missing.');
      const note = String(data.note || '').trim().slice(0, 2000);
      if (!note) fail('invalid-argument', 'Record how the customer approved this part.');
      const timestamp = now();
      const item = itemSnap.data();
      const quantity = String(approval.quantity || item.quantity);
      const unitPrice = Number(approval.plannedUnitPriceCents);
      const totalPrice = Math.round(Number(quantity) * unitPrice);
      if (Number(quantity) !== Number(item.quantity) || !Number.isSafeInteger(totalPrice) || totalPrice < 0) {
        fail('failed-precondition', 'Review the part quantity and price before recording approval.');
      }
      const history = {
        id: `cpa_hist_${randomUUID()}`, action: 'staffApproved', status: 'approved', note, createdAt: timestamp,
        source: 'staffOnBehalfOfCustomer', sourceLabel: 'Staff on behalf of customer',
        actorUserId: actor.uid, actorUserName: actor.name,
      };
      tx.update(snap.ref, {
        status: 'approved', approvalStatus: 'approved', response: 'approved', fulfillmentStatus: 'purchased',
        purchasedItem: purchaseRef.id, shoppingListItemStatus: 'Purchased',
        ...(item.datePurchased ? { datePurchased: item.datePurchased } : {}),
        approvedPricingSnapshot: {
          quantity, plannedUnitPriceCents: unitPrice, plannedTotalPriceCents: totalPrice, approvedAt: timestamp, approvedByUserId: actor.uid,
        },
        responseNote: note, respondedAt: timestamp, respondedByUserId: actor.uid, respondedByUserName: actor.name,
        responseSource: history.source, responseSourceLabel: history.sourceLabel, respondedOnBehalfOfCustomer: true,
        history: append(history), updatedAt: timestamp,
      });
      tx.update(itemSnap.ref, {
        shoppingListActive: true, needsAction: true, fulfillmentStatus: 'purchased', customerApprovalStatus: 'approved',
        customerApprovalResponse: 'approved', customerApprovalResponseNote: note, customerApprovalRespondedAt: timestamp,
        customerApprovalRespondedByUserId: actor.uid, customerApprovalRespondedByUserName: actor.name,
        plannedUnitPriceCents: unitPrice, plannedTotalPriceCents: totalPrice, price: unitPrice, updatedAt: timestamp,
      });
      tx.update(purchaseRef, { status: 'Connected to Part Approval', updatedAt: timestamp });
      return { status: 'approved' };
    });
  };
}

exports.assertPartCanBeRejected = assertPartCanBeRejected;
exports.createPartApprovalRejection = createPartApprovalRejection;
exports.rejectPartApproval = onCall({ cors: true }, request => createPartApprovalRejection(admin.firestore())(request));
exports.pendingReconciledPurchase = pendingReconciledPurchase;
exports.releaseRejectedPurchase = releaseRejectedPurchase;
exports.createReconciledPurchaseApproval = createReconciledPurchaseApproval;
exports.approveReconciledPurchase = onCall({ cors: true }, request => createReconciledPurchaseApproval(admin.firestore())(request));
