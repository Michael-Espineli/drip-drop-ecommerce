const admin = require('firebase-admin');
const { onCall } = require('firebase-functions/v2/https');
const { companyActor, can, documentId, fail, key } = require('./companyActor');

const { createPurchaseReconciliation } = require('./purchaseReconciliation');
const { recordJobStopActualUsage, materialUnit } = require('./jobStopActualUsage');

const recordId = value => typeof value === 'string' ? value : value?.id || '';
const jobIdOf = row => recordId(row.jobId) || recordId(row.workOrderId) || recordId(row.assignedJobId);
const purchaseRecorded = row => Boolean(row.purchasedItem || row.purchasedItemId || row.datePurchased || row.purchasedAt)
  || ['purchased', 'delivered'].includes(key(row.status));

function createJobStopMaterials(db, now = () => new Date()) {
  return async function record(request) {
    const data = request.data || {};
    if (data.action === 'recordUsage') return recordJobStopActualUsage(db, request, now);
    const companyId = documentId(data.companyId, 'Company');
    const serviceStopId = documentId(data.serviceStopId, 'Service stop');
    const usePlanned = data.action === 'usePlanned';
    const install = data.action === 'install' || usePlanned;
    if (!install && data.action !== 'useExtra') fail('invalid-argument', 'Choose a material action.');
    const id = install ? documentId(data.shoppingItemId, 'Shopping item') : `comp_shop_usage_${documentId(data.requestId, 'Usage request')}`;
    const usageRequestId = usePlanned ? documentId(data.requestId, 'Usage request') : '';
    const name = String(data.name || '').trim().slice(0, 180);
    const quantity = Number(data.quantity);
    if ((!install || usePlanned) && ((!install && !name) || !Number.isFinite(quantity) || quantity <= 0 || quantity > 100000)) {
      fail('invalid-argument', 'Enter a part name and a positive quantity.');
    }

    return db.runTransaction(async tx => {
      const actor = await companyActor(db, tx, companyId, request.auth?.uid, request.auth?.token);
      const company = db.collection('companies').doc(companyId);
      const stopSnap = await tx.get(company.collection('serviceStops').doc(serviceStopId));
      const stop = stopSnap.data() || {};
      if (!stopSnap.exists) fail('not-found', 'Service stop not found.');
      if (!can(actor, '244') && ![actor.uid, actor.user.id].filter(Boolean).includes(stop.techId || stop.userId)) {
        fail('permission-denied', 'Only the assigned technician or a service-stop manager can record materials.');
      }
      const jobId = documentId(jobIdOf(stop), 'Job on this service stop');
      const ref = company.collection('shoppingList').doc(id);
      const usageRef = usePlanned ? ref.collection('fieldUsage').doc(usageRequestId) : null;
      const [jobSnap, snap, usageSnap] = await Promise.all([
        tx.get(company.collection('workOrders').doc(jobId)),
        tx.get(ref),
        usageRef ? tx.get(usageRef) : null,
      ]);
      if (!jobSnap.exists) fail('not-found', 'This stop is no longer linked to a job.');
      const item = snap.data() || {};
      const itemStopId = recordId(item.serviceStopId) || recordId(item.scheduledServiceStopId);
      const timestamp = now();
      const fields = {
        status: 'Installed', fulfillmentStatus: 'installed', needsAction: false,
        serviceStopId, serviceStopInternalId: stop.internalId || '',
        installedAt: timestamp, installedByUserId: actor.uid, installedByUserName: actor.name,
        updatedAt: timestamp,
      };

      if (install) {
        if (usageSnap?.exists) {
          const usage = usageSnap.data();
          if (usage.quantity !== quantity || usage.serviceStopId !== serviceStopId || usage.recordedByUserId !== actor.uid) {
            fail('already-exists', 'This part usage request has already been used.');
          }
          return { id, status: item.status, installedQuantity: item.installedQuantity };
        }
        const previouslyUsed = Number(item.installedQuantity || 0);
        if (!snap.exists || jobIdOf(item) !== jobId ||
            itemStopId && itemStopId !== serviceStopId && !(usePlanned && previouslyUsed > 0)) {
          fail('failed-precondition', 'This material is not assigned to this job stop.');
        }
        if (item.installedAt || key(item.status) === 'installed') {
          if (usePlanned) fail('failed-precondition', 'This line is already installed. Record additional units as an extra part.');
          return { id, status: 'Installed' };
        }
        if (item.shoppingListActive === false || item.planWorkspaceOnly || item.returned) {
          fail('failed-precondition', 'This material is unavailable for this job.');
        }
        if (usePlanned && item.actualUsageRecordedAt) {
          fail('failed-precondition', 'Use the current materials form to add to the recorded quantity.');
        }
        if (!usePlanned && item.actualUsageReviewRequired) {
          fail('failed-precondition', 'Review the actual quantity against the customer approval before completing this part.');
        }
        if (!usePlanned && !purchaseRecorded(item)) {
          fail('failed-precondition', 'Mark this material purchased before recording installation.');
        }
        const approvalId = item.partApprovalRequestId || item.approvalRequestId;
        const approval = approvalId ? await tx.get(db.collection('customerPartApprovals').doc(documentId(approvalId, 'Approval'))) : null;
        if (approval && (!approval.exists || approval.data().companyId !== companyId ||
          !['approved', 'resolved'].includes(key(approval.data().approvalStatus || approval.data().status)))) {
          fail('failed-precondition', 'This material needs a valid customer approval before installation.');
        }
        const count = Number(item.quantity ?? item.quantityString);
        const installedQuantity = usePlanned ? Math.round((previouslyUsed + quantity) * 1e6) / 1e6
          : previouslyUsed > 0 ? previouslyUsed : count;
        if (usePlanned && (!Number.isFinite(count) || installedQuantity > count || installedQuantity <= previouslyUsed)) {
          fail('failed-precondition', 'Enter a quantity within the remaining units. Record additional units as an extra part.');
        }
        if (usePlanned && approval && installedQuantity !== Number(approval.data().approvedPricingSnapshot?.quantity ?? count)) {
          fail('failed-precondition', 'This separately approved part must be recorded at its approved quantity.');
        }
        if (usageRef) tx.set(usageRef, { quantity, serviceStopId, recordedByUserId: actor.uid, recordedAt: timestamp });
        if (usePlanned && installedQuantity < count) {
          tx.set(ref, { installedQuantity, updatedAt: timestamp }, { merge: true });
          return { id, status: item.status || '', installedQuantity };
        }
        if (Number.isFinite(installedQuantity) && installedQuantity > 0) fields.installedQuantity = installedQuantity;
        tx.set(ref, fields, { merge: true });
        if (approval) tx.set(approval.ref, { ...fields, status: approval.data().status || 'approved', shoppingListItemStatus: 'Installed' }, { merge: true });
      } else {
        if (snap.exists) {
          if (item.materialUsageOnly === true && itemStopId === serviceStopId && item.installedByUserId === actor.uid) return { id, status: 'Installed' };
          fail('already-exists', 'This material request is already in use.');
        }
        const productId = data.productId ? documentId(data.productId, 'Product') : '';
        const productSnap = productId ? await tx.get(company.collection('settings').doc('genericItems').collection('genericItems').doc(productId)) : null;
        if (productSnap && !productSnap.exists) fail('not-found', 'This product is no longer in the catalog.');
        const job = jobSnap.data();
        const customerId = stop.customerId || job.customerId || '';
        const serviceLocationId = stop.serviceLocationId || job.serviceLocationId || '';
        tx.set(ref, {
          ...fields, id, companyId, jobId, jobName: job.internalId || '', category: 'Job',
          subCategory: productId ? 'Product' : 'Part', name, productId, genericItemId: productId,
          description: String(data.note || '').trim().slice(0, 1000),
          quantity: String(quantity), installedQuantity: quantity, materialUsageOnly: true,
          actualUsageUnit: materialUnit(data.unit) || 'each',
          customerId, customerName: stop.customerName || job.customerName || '', serviceLocationId,
          shoppingListActive: true, autoInvoiceOnInstall: false, invoiced: false,
          prepKeys: [`job:${jobId}`, `serviceStop:${serviceStopId}`, customerId && `customer:${customerId}`, serviceLocationId && `serviceLocation:${serviceLocationId}`].filter(Boolean),
          createdAt: timestamp,
        });
      }
      return { id, status: 'Installed' };
    });
  };
}

exports.createJobStopMaterials = createJobStopMaterials;
exports.recordJobStopMaterial = onCall({ cors: true }, request => createJobStopMaterials(admin.firestore())(request));
const createJobPurchaseReconciliation = (db, now) => createPurchaseReconciliation(db, now, { requireJob: true });
exports.createJobPurchaseReconciliation = createJobPurchaseReconciliation;
exports.reconcileJobMaterialPurchase = onCall({ cors: true }, request => createJobPurchaseReconciliation(admin.firestore())(request));
exports.reconcilePurchase = onCall({ cors: true }, request => createPurchaseReconciliation(admin.firestore())(request));
