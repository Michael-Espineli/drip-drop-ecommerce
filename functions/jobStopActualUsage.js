const { createHash } = require('node:crypto');
const { companyActor, can, documentId, fail, key } = require('./companyActor');

const recordId = (value) => typeof value === 'string' ? value.trim() : value?.id || '';
const jobIdOf = (row) => recordId(row.jobId) || recordId(row.workOrderId) || recordId(row.assignedJobId);
const roundQuantity = (value) => Math.round(value * 1e6) / 1e6;

function materialUnit(value) {
  const unit = String(value || '').trim().toLowerCase().slice(0, 32);
  if (['each', 'ea', 'unit', 'units', 'count', 'piece', 'pieces'].includes(unit)) return 'each';
  if (['ft', 'foot', 'feet', 'linear feet', 'linear foot'].includes(unit)) return 'ft';
  return unit;
}

const recordedUnit = (data) => materialUnit(data.usageUnit || data.quantityUnit || data.unitOfMeasure || data.UOM || data.uom);
const quantityOf = (data) => {
  const value = data.quantity ?? data.quantityString;
  return value != null && value !== '' && Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null;
};

function cleanEntries(entries) {
  if (!Array.isArray(entries) || entries.length < 1 || entries.length > 100) {
    fail('invalid-argument', 'Select between 1 and 100 material lines to save.');
  }
  const clean = entries.map((entry) => {
    const shoppingItemId = documentId(entry?.shoppingItemId, 'Shopping item');
    const quantity = Number(entry.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 100000 || roundQuantity(quantity) !== quantity) {
      fail('invalid-argument', 'Enter a positive quantity with up to six decimal places for each selected part.');
    }
    const unit = materialUnit(entry.unit);
    return { shoppingItemId, quantity, unit, complete: entry.complete === true };
  });
  if (new Set(clean.map((entry) => entry.shoppingItemId)).size !== clean.length) {
    fail('invalid-argument', 'Enter one quantity per material line.');
  }
  return clean;
}

async function recordJobStopActualUsage(db, request, now) {
  const data = request.data || {};
  const companyId = documentId(data.companyId, 'Company');
  const serviceStopId = documentId(data.serviceStopId, 'Service stop');
  const requestId = documentId(data.requestId, 'Material usage request');
  const entries = cleanEntries(data.entries).sort((left, right) => left.shoppingItemId.localeCompare(right.shoppingItemId));
  const signature = createHash('sha256').update(JSON.stringify(entries)).digest('hex');
  const company = db.collection('companies').doc(companyId);
  const stopRef = company.collection('serviceStops').doc(serviceStopId);
  const receipt = stopRef.collection('materialUsageRequests').doc(requestId);
  const shoppingList = company.collection('shoppingList');
  const timestamp = now();

  return db.runTransaction(async (tx) => {
    const actor = await companyActor(db, tx, companyId, request.auth?.uid, request.auth?.token);
    const [stopSnap, priorRequest] = await Promise.all([tx.get(stopRef), tx.get(receipt)]);
    if (!stopSnap.exists) fail('not-found', 'Service stop not found.');
    const stop = stopSnap.data();
    if (!can(actor, '244') && ![actor.uid, actor.user.id].filter(Boolean).includes(stop.techId || stop.userId)) {
      fail('permission-denied', 'Only the assigned technician or a service-stop manager can record materials.');
    }
    if (priorRequest.exists) {
      const saved = priorRequest.data();
      if (saved.actorId !== actor.uid || saved.signature !== signature) {
        fail('already-exists', 'This material usage request was already used with different details.');
      }
      return saved.result;
    }

    const jobId = documentId(jobIdOf(stop), 'Job on this service stop');
    const [jobSnap, itemSnaps] = await Promise.all([
      tx.get(company.collection('workOrders').doc(jobId)),
      Promise.all(entries.map((entry) => tx.get(shoppingList.doc(entry.shoppingItemId)))),
    ]);
    if (!jobSnap.exists) fail('not-found', 'This stop is no longer linked to a job.');

    const reads = await Promise.all(itemSnaps.map(async (snap, index) => {
      const item = snap.data() || {};
      const entry = entries[index];
      const name = item.name || 'This material';
      const alreadyUsed = Number(item.installedQuantity || 0);
      const allocatedStop = recordId(item.serviceStopId) || recordId(item.scheduledServiceStopId);
      if (!snap.exists || jobIdOf(item) !== jobId || (allocatedStop && allocatedStop !== serviceStopId && alreadyUsed <= 0) ||
          item.planWorkspaceOnly || item.shoppingListActive === false || item.returned || item.materialUsageOnly ||
          item.installedAt || ['installed', 'cancelled', 'canceled', 'deleted', 'returned'].includes(key(item.status))) {
        fail('failed-precondition', `${name} is no longer open for this stop. Refresh the materials list.`);
      }

      const priorUnit = materialUnit(item.actualUsageUnit) || (alreadyUsed > 0 ? recordedUnit(item) : '');
      const unit = entry.unit || priorUnit || recordedUnit(item) || 'each';
      if (priorUnit && priorUnit !== unit) fail('failed-precondition', `${name} already has usage recorded in ${priorUnit}.`);
      const installedQuantity = roundQuantity(alreadyUsed + entry.quantity);
      if (!Number.isFinite(installedQuantity)) fail('failed-precondition', `Review the prior usage for ${name}.`);

      const approvalId = recordId(item.partApprovalRequestId || item.approvalRequestId || item.customerApprovalRequestId);
      const purchaseId = recordId(item.purchasedItem) || recordId(item.purchasedItemId) || recordId(item.sourcePurchasedItemId);
      const [approvalSnap, purchaseSnap] = await Promise.all([
        approvalId ? tx.get(db.collection('customerPartApprovals').doc(documentId(approvalId, 'Approval'))) : null,
        purchaseId ? tx.get(company.collection('purchasedItems').doc(documentId(purchaseId, 'Purchase'))) : null,
      ]);
      const approval = approvalSnap?.data();
      if (approvalId && (!approval || approval.companyId !== companyId ||
          (approval.shoppingListItemId || approval.shoppingItemId) !== snap.id ||
          !['approved', 'resolved'].includes(key(approval.approvalStatus || approval.status)))) {
        fail('failed-precondition', `${name} needs a valid customer approval before use can be recorded.`);
      }
      const plannedQuantity = quantityOf(item);
      const purchased = purchaseSnap?.data() || {};
      const purchasedQuantity = quantityOf({ quantity: purchased.quantityString ?? purchased.quantity });
      const purchasedUnit = recordedUnit(purchased) || 'each';
      const plannedUnit = recordedUnit(item) || 'each';
      const approvedQuantity = Number(approval?.approvedPricingSnapshot?.quantity ?? approval?.quantity ?? plannedQuantity);
      const reviewRequired = Boolean(approval && (plannedUnit !== unit || installedQuantity !== approvedQuantity));
      const complete = entry.complete && !reviewRequired;
      const fields = {
        installedQuantity, actualUsageUnit: unit, actualUsageRecordedAt: timestamp,
        actualUsageReviewRequired: reviewRequired, updatedAt: timestamp,
        ...(plannedQuantity != null ? { actualUsagePlannedQuantity: plannedQuantity, actualUsagePlannedUnit: plannedUnit } : {}),
        ...(purchasedQuantity != null ? { actualUsagePurchasedQuantity: purchasedQuantity, actualUsagePurchasedUnit: purchasedUnit } : {}),
        ...(complete ? { status: 'Installed', fulfillmentStatus: 'installed', needsAction: false,
          serviceStopId, serviceStopInternalId: stop.internalId || '',
          installedAt: timestamp, installedByUserId: actor.uid, installedByUserName: actor.name } : {}),
      };
      return { snap, entry, approvalSnap, approval, fields, reviewRequired, complete, unit };
    }));

    for (const record of reads) {
      const { snap, entry, approvalSnap, approval, fields, reviewRequired, complete, unit } = record;
      tx.set(snap.ref, fields, { merge: true });
      tx.set(snap.ref.collection('fieldUsage').doc(`actual_${requestId}`), {
        quantity: entry.quantity, unit, serviceStopId, recordedByUserId: actor.uid, recordedAt: timestamp,
        completedLine: complete, approvalReviewRequired: reviewRequired,
      });
      if (approvalSnap && complete) {
        tx.set(approvalSnap.ref, {
          installedAt: timestamp, installedByUserId: actor.uid, installedByUserName: actor.name,
          installedQuantity: fields.installedQuantity, fulfillmentStatus: 'installed', shoppingListItemStatus: 'Installed',
          status: approval.status || 'approved', updatedAt: timestamp,
        }, { merge: true });
      }
    }
    const result = { recordedCount: reads.length, reviewCount: reads.filter((record) => record.reviewRequired).length };
    tx.set(receipt, { signature, result, actorId: actor.uid, recordedAt: timestamp });
    return result;
  });
}

module.exports = { recordJobStopActualUsage, materialUnit };
