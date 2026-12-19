const { createHash, randomUUID } = require('node:crypto');
const { companyActor, can, documentId, fail, key } = require('./companyActor');

const idOf = value => typeof value === 'string' ? value.trim() : value?.id || '';
const jobIdOf = row => idOf(row.jobId) || idOf(row.workOrderId) || idOf(row.assignedJobId) || idOf(row.installationJobId);
const shoppingIdOf = row => idOf(row.shoppingListItemId) || idOf(row.sourceShoppingListItemId) || idOf(row.installedShoppingListItemId);
const approvalIdOf = row => idOf(row.partApprovalRequestId) || idOf(row.approvalRequestId) || idOf(row.customerApprovalRequestId) || idOf(row.partApprovalId);
const purchaseIdOf = row => idOf(row.purchasedItem) || idOf(row.purchasedItemId) || idOf(row.sourcePurchasedItemId) || idOf(row.installedPurchasedItemId);
const quantityOf = row => Number(row.quantityString === '' ? row.quantity : row.quantityString ?? row.quantity);
const isPersonal = row => row.personalPurchase === true || key(row.assignmentStatus) === 'personal' ||
  key(row.billingOwner) === 'personal' || key(row.status) === 'personalpurchase';
const isReturned = row => row.returned === true || key(row.status) === 'returned';
const hasJobAssignment = row => Boolean(jobIdOf(row) || row.installationTaskId || row.jobInternalId || row.jobName) ||
  row.assignedToJob === true || key(row.billingOwner) === 'job' ||
  ['handledbyjob', 'invoiced', 'paid'].includes(key(row.jobBillingStatus)) ||
  [row.status, row.assignmentStatus].some(status => ['assignedtojob', 'connectedtojob'].includes(key(status)));
const hasInvoice = row => row.invoiced === true || Boolean(row.invoiceId || row.invoiceRef || row.salesInvoiceId) ||
  ['invoiced', 'paid', 'invoicedraft'].includes(key(row.status));
const unavailableShopping = row => row.shoppingListActive === false || row.planWorkspaceOnly || isReturned(row) ||
  ['rejected', 'customerrejected', 'cancelled', 'canceled'].includes(key(row.status));
const generatedId = (prefix, ...parts) => prefix + createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
const document = (company, collection, id) => company.collection(collection).doc(id);
const unique = values => [...new Set(values.filter(Boolean))];

function purchaseHistory(tx, ref, actor, timestamp, title, eventType, changes) {
  const id = randomUUID();
  tx.set(ref.collection('history').doc(id), {
    id, date: timestamp, tech: actor.name, actorId: actor.uid, actorName: actor.name,
    source: 'purchase-workflow', eventType, title, changes, createdAt: timestamp,
  });
  tx.update(ref, {
    lastHistoryEventId: id, lastHistoryEventTitle: title, lastHistoryEventType: eventType, lastHistoryEventAt: timestamp,
  });
}

function lineTotalCents(purchase, receipt) {
  const saved = purchase.receiptLineTotalCents ?? purchase.totalAfterTax;
  if (saved != null && Number.isSafeInteger(Math.round(Number(saved)))) return Math.round(Number(saved));
  const subtotal = Math.round(Number(purchase.price) * quantityOf(purchase));
  const receiptSubtotal = Number(receipt.cost);
  const tax = Number(receipt.tax ?? (Number(receipt.costAfterTax) - receiptSubtotal));
  return Number.isFinite(subtotal) && receiptSubtotal > 0 && Number.isFinite(tax)
    ? subtotal + Math.round(subtotal / receiptSubtotal * tax) : null;
}

function newShoppingLine(purchase, purchaseId, shoppingItemId, timestamp, context) {
  const vendorId = purchase.itemId || purchase.dbItemId || '';
  const productId = purchase.productId || purchase.genericItemId || '';
  const techId = purchase.techId || '';
  const techName = purchase.techName || '';
  return {
    id: shoppingItemId, name: purchase.name || 'Purchased part', description: purchase.notes || '',
    category: context.jobId ? 'Job' : 'Customer', subCategory: productId ? 'Product' : vendorId ? 'Data Base' : 'Part',
    itemId: productId || vendorId, dbItemId: vendorId, genericItemId: productId, productId,
    purchaserId: techId, purchaserName: techName, assignedTechIds: techId ? [techId] : [],
    assignedTechId: techId, actionDate: timestamp,
    prepKeys: unique([
      context.jobId && `job:${context.jobId}`, context.customerId && `customer:${context.customerId}`,
      context.serviceLocationId && `serviceLocation:${context.serviceLocationId}`, techId && `user:${techId}`,
    ]),
    quantity: String(quantityOf(purchase)), billable: purchase.billable !== false,
    purchasedItem: purchaseId,
    datePurchased: purchase.date || purchase.datePurchased || purchase.purchaseDate || null,
    status: 'Purchased', fulfillmentStatus: 'purchased', invoiced: false, autoInvoiceOnInstall: false,
    needsAction: true, shoppingListActive: true, createdAt: timestamp, updatedAt: timestamp, ...context,
  };
}

async function reverseShoppingLink(tx, company, purchaseId) {
  const shopping = company.collection('shoppingList');
  const results = await Promise.all(['purchasedItem', 'purchasedItemId', 'sourcePurchasedItemId', 'installedPurchasedItemId']
    .map(field => tx.get(shopping.where(field, '==', purchaseId).limit(2))));
  return unique(results.flatMap(result => result.docs.map(snap => snap.id)));
}

async function attachShopping({ db, tx, company, companyId, actor, timestamp, purchaseSnap, shoppingItemId, requireJob }) {
  const purchase = purchaseSnap.data();
  const purchaseId = purchaseSnap.id;
  const [shoppingSnap, reverseLinks, competingPurchases] = await Promise.all([
    tx.get(document(company, 'shoppingList', shoppingItemId)),
    reverseShoppingLink(tx, company, purchaseId),
    tx.get(company.collection('purchasedItems').where('shoppingListItemId', '==', shoppingItemId).limit(2)),
  ]);
  if (!shoppingSnap.exists) fail('not-found', 'This shopping list item was removed.');
  const item = shoppingSnap.data();
  const jobId = jobIdOf(item);
  if (requireJob && !jobId) fail('failed-precondition', 'This shopping item is not linked to a job.');
  const approvalId = approvalIdOf(item);
  const linked = purchaseIdOf(item);
  if (linked === purchaseId && shoppingIdOf(purchase) === shoppingItemId) {
    return { id: shoppingItemId, jobId, jobName: item.jobName || '', status: item.status || 'Purchased' };
  }
  if (isReturned(purchase) || isPersonal(purchase) || unavailableShopping(item) ||
      linked && linked !== purchaseId ||
      competingPurchases.docs.some(snap => snap.id !== purchaseId) ||
      shoppingIdOf(purchase) && shoppingIdOf(purchase) !== shoppingItemId ||
      reverseLinks.some(id => id !== shoppingItemId) ||
      jobIdOf(purchase) && jobIdOf(purchase) !== jobId ||
      approvalIdOf(purchase) && approvalIdOf(purchase) !== approvalId ||
      purchase.customerId && item.customerId && purchase.customerId !== item.customerId) {
    fail('failed-precondition', 'This purchase or shopping item already has an assignment. Refresh the list and review the linked records.');
  }
  const [jobSnap, approvalSnap, receiptSnap] = await Promise.all([
    jobId ? tx.get(document(company, 'workOrders', documentId(jobId, 'Job'))) : null,
    approvalId ? tx.get(db.collection('customerPartApprovals').doc(documentId(approvalId, 'Part approval'))) : null,
    purchase.receiptId ? tx.get(document(company, 'receipts', documentId(purchase.receiptId, 'Receipt'))) : null,
  ]);
  if (jobSnap && !jobSnap.exists) fail('not-found', 'This material is no longer linked to an available job.');
  const job = jobSnap?.data() || {};
  const approval = approvalSnap?.data() || {};
  const purchaseQuantity = quantityOf(purchase);
  const shoppingQuantity = Number(item.installedQuantity ?? item.quantity ?? item.quantityString);
  if (Number.isFinite(shoppingQuantity) && shoppingQuantity > 0) {
    if (purchaseQuantity - shoppingQuantity > 0.000001) {
      fail('failed-precondition', 'Split the purchase line to match the quantity on this shopping item.');
    }
    if (shoppingQuantity - purchaseQuantity > 0.000001) {
      fail('failed-precondition', 'This receipt contains fewer units than the shopping item. Review the shopping quantity before matching.');
    }
  }
  if (approvalSnap && (!approvalSnap.exists || approval.companyId !== companyId ||
      !['approved', 'resolved'].includes(key(approval.approvalStatus || approval.status)) ||
      approval.shoppingListItemId && approval.shoppingListItemId !== shoppingItemId ||
      purchaseIdOf(approval) && purchaseIdOf(approval) !== purchaseId)) {
    fail('failed-precondition', 'Review the existing part approval before matching this purchase.');
  }
  const customerId = item.customerId || job.customerId || approval.customerId || purchase.customerId || '';
  if (purchase.customerId && customerId && purchase.customerId !== customerId ||
      approval.customerId && customerId !== approval.customerId ||
      job.customerId && customerId !== job.customerId) {
    fail('failed-precondition', 'The customer differs between these records.');
  }
  const customerName = item.customerName || job.customerName || approval.customerName || purchase.customerName || '';
  const jobName = item.jobName || job.internalId || job.jobName || '';
  const purchasedAt = item.datePurchased || purchase.date || purchase.datePurchased || purchase.purchaseDate;
  const status = item.installedAt || key(item.status) === 'installed' ? 'Installed'
    : key(item.status) === 'delivered' ? 'Delivered'
      : key(item.status) === 'invoiced' ? 'Invoiced' : 'Purchased';
  const invoiceId = item.salesInvoiceId || item.invoiceId || item.invoiceRef;
  const covered = item.invoiced === true && item.materialUsageOnly !== true && Boolean(invoiceId);
  const existingInvoiceIds = [purchase.invoiceId, purchase.salesInvoiceId, purchase.invoiceRef].filter(Boolean);
  if (hasInvoice(purchase) && (!covered || !existingInvoiceIds.includes(invoiceId))) {
    fail('failed-precondition', 'This purchase has billing history. Review its invoice before matching it.');
  }
  const lineTotal = lineTotalCents(purchase, receiptSnap?.data() || {});
  const purchaseStatus = covered ? 'Invoiced' : jobId ? 'Connected to Job' : 'Connected to Shopping List';
  tx.update(shoppingSnap.ref, {
    purchasedItem: purchaseId, status, ...(purchasedAt ? { datePurchased: purchasedAt } : {}),
    needsAction: status === 'Purchased', updatedAt: timestamp,
  });
  tx.update(purchaseSnap.ref, {
    shoppingListItemId: shoppingItemId, customerId, customerName, status: purchaseStatus,
    ...(jobId ? {
      jobId, workOrderId: jobId, assignedJobId: jobId, jobName, assignedToJob: true,
      assignmentStatus: 'assignedToJob', billingOwner: 'job', jobBillingStatus: covered ? 'invoiced' : 'handledByJob',
    } : {}),
    ...(approvalId ? { partApprovalRequestId: approvalId } : {}),
    ...(item.serviceLocationId ? { serviceLocationId: item.serviceLocationId } : {}),
    ...(item.materialUsageOnly ? { materialUsageOnly: true, jobBillable: false } : {}),
    ...(lineTotal != null ? { receiptLineTotalCents: lineTotal } : {}),
    ...(covered ? { invoiced: true, salesInvoiceId: invoiceId, invoiceId, invoiceRef: invoiceId,
      invoiceType: 'salesInvoice', invoiceStatus: item.invoiceStatus || 'open' } : {}),
    updatedAt: timestamp,
  });
  if (jobSnap) tx.update(jobSnap.ref, { purchasedItemsIds: unique([...(job.purchasedItemsIds || []), purchaseId]) });
  if (approvalSnap) tx.update(approvalSnap.ref, {
    purchasedItem: purchaseId, shoppingListItemId: shoppingItemId, shoppingListItemStatus: status,
    ...(purchasedAt ? { datePurchased: purchasedAt } : {}),
    ...(status === 'Purchased' ? { fulfillmentStatus: 'purchased' } : {}), updatedAt: timestamp,
  });
  purchaseHistory(tx, purchaseSnap.ref, actor, timestamp, 'Shopping list item connected', 'shopping_item_connected', [item.name || shoppingItemId]);
  return { id: shoppingItemId, jobId, jobName, status, purchaseStatus };
}

async function splitLine({ tx, company, purchaseSnap, data, timestamp, actor }) {
  const purchase = purchaseSnap.data();
  const purchaseId = purchaseSnap.id;
  const requestId = documentId(data.requestId, 'Split request');
  const splitId = generatedId('purchase_split_', purchaseId, requestId);
  const splitRef = document(company, 'purchasedItems', splitId);
  const [splitSnap, receiptSnap] = await Promise.all([
    tx.get(splitRef),
    purchase.receiptId ? tx.get(document(company, 'receipts', documentId(purchase.receiptId, 'Receipt'))) : null,
  ]);
  const splitQuantity = Number(data.quantity);
  const originalQuantity = quantityOf(purchase);
  if (splitSnap.exists) {
    if (splitSnap.data().splitOriginalQuantity !== splitQuantity) fail('already-exists', 'This split request used a different quantity.');
    return { id: splitId, quantity: splitQuantity, remainingQuantity: originalQuantity };
  }
  const rounded = value => Math.round(value * 1e6) / 1e6;
  if (!Number.isFinite(splitQuantity) || rounded(splitQuantity) !== splitQuantity || splitQuantity <= 0 ||
      !Number.isFinite(originalQuantity) || rounded(originalQuantity - splitQuantity) <= 0) {
    fail('invalid-argument', 'Enter a split quantity greater than zero and less than the purchase quantity, with up to six decimal places.');
  }
  const remainingQuantity = rounded(originalQuantity - splitQuantity);
  const receipt = receiptSnap?.data() || {};
  const total = lineTotalCents(purchase, receipt);
  const splitTotal = total == null ? null : Math.round(total * splitQuantity / originalQuantity);
  const source = {};
  for (const field of ['receiptId', 'invoiceNum', 'venderId', 'venderName', 'techId', 'techName', 'itemId', 'name', 'price',
    'date', 'billable', 'sku', 'notes', 'billingRate', 'productId', 'genericItemId', 'productName', 'dbItemId', 'vendorItemId']) {
    if (purchase[field] !== undefined) source[field] = purchase[field];
  }
  const allocate = value => {
    const original = value == null ? NaN : Math.round(Number(value));
    if (!Number.isSafeInteger(original)) return null;
    const split = Math.round(original * splitQuantity / originalQuantity);
    return { split, remaining: original - split };
  };
  const taxTotal = allocate(purchase.totalAfterTax);
  const lineSubtotal = allocate(purchase.total);
  tx.set(splitRef, {
    ...source, id: splitId, quantityString: String(splitQuantity), returned: false, invoiced: false,
    customerId: '', customerName: '', jobId: '', status: 'Split', assignmentStatus: 'split',
    ...(splitTotal != null ? { receiptLineTotalCents: splitTotal } : {}),
    ...(taxTotal ? { totalAfterTax: taxTotal.split } : {}),
    ...(lineSubtotal ? { total: lineSubtotal.split } : {}),
    splitFromPurchasedItemId: purchaseId, splitRootPurchasedItemId: purchase.splitRootPurchasedItemId || purchaseId,
    splitOriginalQuantity: splitQuantity, splitCreatedAt: timestamp, splitCreatedByUserId: actor.uid,
    createdAt: timestamp, updatedAt: timestamp,
  });
  tx.update(purchaseSnap.ref, {
    quantityString: String(remainingQuantity), ...(purchase.quantity !== undefined ? { quantity: remainingQuantity } : {}),
    ...(splitTotal != null ? { receiptLineTotalCents: total - splitTotal } : {}),
    ...(taxTotal ? { totalAfterTax: taxTotal.remaining } : {}),
    ...(lineSubtotal ? { total: lineSubtotal.remaining } : {}),
    splitChildPurchasedItemIds: unique([...(purchase.splitChildPurchasedItemIds || []), splitId]),
    lastSplitAt: timestamp, updatedAt: timestamp,
  });
  if (receiptSnap?.exists) tx.update(receiptSnap.ref, {
    purchasedItemIds: unique([...(receipt.purchasedItemIds || []), purchaseId, splitId]),
    numberOfItems: Number(receipt.numberOfItems ?? (receipt.purchasedItemIds || []).length) + 1, updatedAt: timestamp,
  });
  purchaseHistory(tx, purchaseSnap.ref, actor, timestamp, 'Purchase split', 'split', [`Quantity: ${originalQuantity} → ${remainingQuantity}`, `Split quantity: ${splitQuantity}`]);
  return { id: splitId, quantity: splitQuantity, remainingQuantity };
}

async function assignJob({ tx, company, purchaseSnap, actor, timestamp, data }) {
  const jobId = documentId(data.jobId, 'Job');
  const jobSnap = await tx.get(document(company, 'workOrders', jobId));
  if (!jobSnap.exists) fail('not-found', 'This job was removed.');
  const job = jobSnap.data();
  if (!can(actor, '20') && job.createdByUserId !== actor.uid) {
    fail('permission-denied', 'Job access is required to link this purchase.');
  }
  const purchase = purchaseSnap.data();
  const quantity = quantityOf(purchase);
  if (!Number.isFinite(quantity) || quantity <= 0) fail('failed-precondition', 'Enter a valid purchase quantity before linking this job.');
  const shoppingItemId = generatedId('comp_shop_receipt_', purchaseSnap.id);
  const shoppingRef = document(company, 'shoppingList', shoppingItemId);
  if ((await tx.get(shoppingRef)).exists) fail('failed-precondition', 'Review the shopping item that already exists for this purchase.');
  const jobName = job.internalId || job.jobName || job.type || '';
  const context = {
    jobId, jobName, customerId: job.customerId || job.customerID || '', customerName: job.customerName || '',
    serviceLocationId: job.serviceLocationId || '', serviceLocationName: job.serviceLocationName || '',
  };
  tx.set(shoppingRef, {
    ...newShoppingLine(purchase, purchaseSnap.id, shoppingItemId, timestamp, context),
    materialUsageOnly: true,
  });
  tx.update(purchaseSnap.ref, {
    ...context, shoppingListItemId: shoppingItemId, assignedToJob: true, workOrderId: jobId, assignedJobId: jobId,
    assignmentStatus: 'assignedToJob', billingOwner: 'job', jobBillingStatus: 'handledByJob', jobBillable: false,
    materialUsageOnly: true, status: 'Connected to Job', updatedAt: timestamp,
  });
  tx.update(jobSnap.ref, { purchasedItemsIds: unique([...(job.purchasedItemsIds || []), purchaseSnap.id]) });
  purchaseHistory(tx, purchaseSnap.ref, actor, timestamp, 'Purchase linked to job', 'job_updated', [jobName || jobId]);
  return { id: shoppingItemId, jobId, jobName };
}

async function createApproval({ db, tx, company, companyId, purchaseSnap, actor, timestamp, data }) {
  const customerId = documentId(data.customerId, 'Customer');
  const requestId = documentId(data.requestId, 'Part approval request');
  const customerSnap = await tx.get(document(company, 'customers', customerId));
  if (!customerSnap.exists) fail('not-found', 'This customer was removed.');
  const customer = customerSnap.data();
  const purchase = purchaseSnap.data();
  const quantity = quantityOf(purchase);
  const unitPrice = data.unitPriceCents;
  const totalPrice = Math.round(quantity * unitPrice);
  if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isSafeInteger(unitPrice) || unitPrice < 0 ||
      !Number.isSafeInteger(totalPrice) || totalPrice > 100000000) {
    fail('invalid-argument', 'Enter a valid unit price and purchase quantity.');
  }
  const approvalId = generatedId('cpa_receipt_', companyId, purchaseSnap.id, requestId);
  const approvalRef = db.collection('customerPartApprovals').doc(approvalId);
  if ((await tx.get(approvalRef)).exists) fail('failed-precondition', 'This approval request already has a record. Refresh the purchase before continuing.');
  const shoppingItemId = generatedId('comp_shop_receipt_', approvalId);
  const customerName = customer.displayAsCompany === true && customer.company ? customer.company :
    customer.name || [customer.firstName, customer.lastName].filter(Boolean).join(' ') || customer.company || 'Customer';
  const customerUserId = customer.customerUserId || customer.userId || customer.uid || customer.linkedCustomerUserId ||
    customer.linkedHomeownerUserId || customer.homeownerUserId || customer.homeownerId || '';
  const customerEmail = customer.email || customer.customerEmail || customer.billingEmail || '';
  const context = { customerId, customerName, customerUserId };
  const shopping = newShoppingLine(purchase, purchaseSnap.id, shoppingItemId, timestamp, context);
  const storedCost = Math.round(Number(purchase.price));
  const unitCost = Number.isSafeInteger(storedCost) ? storedCost : 0;
  const pricing = {
    plannedUnitCostCents: unitCost, plannedTotalCostCents: Math.round(quantity * unitCost),
    plannedUnitPriceCents: unitPrice, plannedTotalPriceCents: totalPrice,
  };

  tx.set(approvalRef, {
    id: approvalId, companyId, companyName: actor.company.name || actor.company.companyName || '', ...context,
    customerEmail, email: customerEmail, billingEmail: customer.billingEmail || customerEmail,
    itemName: shopping.name, name: shopping.name, description: shopping.description, quantity: shopping.quantity,
    productId: shopping.productId, genericItemId: shopping.genericItemId, dbItemId: shopping.dbItemId, subCategory: shopping.subCategory,
    ...pricing, status: 'pending', approvalStatus: 'pending', fulfillmentStatus: 'awaitingCustomerApproval',
    sourceType: 'partApprovalRequest', sourceRecordType: 'purchaseReconciliation', sourcePurchasedItemId: purchaseSnap.id,
    shoppingListItemId: shoppingItemId, shoppingListPath: `companies/${companyId}/shoppingList/${shoppingItemId}`,
    shoppingListGeneratedAt: timestamp, techId: shopping.purchaserId, techName: shopping.purchaserName,
    requestedAt: timestamp, createdAt: timestamp, updatedAt: timestamp, requestedByUserId: actor.uid, requestedByUserName: actor.name,
    history: [{ id: randomUUID(), action: 'requested', status: 'pending', source: 'purchaseReconciliation',
      actorUserId: actor.uid, actorUserName: actor.name, createdAt: timestamp }],
  });
  tx.set(document(company, 'shoppingList', shoppingItemId), {
    ...shopping, ...pricing, approvalRequestId: approvalId, partApprovalRequestId: approvalId,
    sourceType: 'partApprovalRequest', customerApprovalRequired: true, customerApprovalStatus: 'pending',
    fulfillmentStatus: 'awaitingCustomerApproval', shoppingListActive: false, needsAction: false,
  });
  tx.update(purchaseSnap.ref, {
    customerId, customerName, partApprovalRequestId: approvalId, shoppingListItemId: shoppingItemId,
    status: 'Pending Part Approval', updatedAt: timestamp,
  });
  purchaseHistory(tx, purchaseSnap.ref, actor, timestamp, 'Pending part approval created', 'part_approval_created', [customerName]);
  return { id: shoppingItemId, approvalId, customerName };
}

function createPurchaseReconciliation(db, now = () => new Date(), { requireJob = false } = {}) {
  return async request => {
    const data = request.data || {};
    const companyId = documentId(data.companyId, 'Company');
    const purchaseId = documentId(data.purchasedItemId, 'Purchase');
    const action = requireJob ? 'shopping' : data.action || 'shopping';
    if (!['shopping', 'job', 'approval', 'personal', 'returned', 'split'].includes(action)) fail('invalid-argument', 'Choose a purchase action.');
    return db.runTransaction(async tx => {
      const actor = await companyActor(db, tx, companyId, request.auth?.uid, request.auth?.token);
      if (!can(actor, '104')) fail('permission-denied', 'Purchase editing permission is required.');
      const company = db.collection('companies').doc(companyId);
      const purchaseSnap = await tx.get(document(company, 'purchasedItems', purchaseId));
      if (!purchaseSnap.exists) fail('not-found', 'This purchase was removed.');
      const purchase = purchaseSnap.data(), timestamp = now();
      const context = { db, tx, company, companyId, actor, timestamp, purchaseSnap, data, requireJob };
      if (action === 'shopping') return attachShopping({ ...context, shoppingItemId: documentId(data.shoppingItemId, 'Shopping item') });
      if (action === 'personal' && isPersonal(purchase) || action === 'returned' && isReturned(purchase)) return { id: purchaseId };
      if (action === 'job' && shoppingIdOf(purchase) === generatedId('comp_shop_receipt_', purchaseId) && jobIdOf(purchase) === data.jobId) {
        return { id: shoppingIdOf(purchase), jobId: data.jobId, jobName: purchase.jobName || '' };
      }
      if (action === 'approval' && approvalIdOf(purchase) === generatedId('cpa_receipt_', companyId, purchaseId, data.requestId) &&
          purchase.customerId === data.customerId) {
        const approvalId = approvalIdOf(purchase);
        const savedApproval = (await tx.get(db.collection('customerPartApprovals').doc(approvalId))).data();
        if (savedApproval?.plannedUnitPriceCents !== data.unitPriceCents) {
          fail('already-exists', 'The saved approval has a different price. Open Part Approvals to review its current price.');
        }
        return { id: shoppingIdOf(purchase), approvalId, customerName: purchase.customerName || '' };
      }
      const jobs = company.collection('workOrders');
      const [reverseLinks, primaryJobs, legacyJobs] = await Promise.all([
        reverseShoppingLink(tx, company, purchaseId),
        tx.get(jobs.where('purchasedItemsIds', 'array-contains', purchaseId).limit(1)),
        tx.get(jobs.where('purchasedItemIds', 'array-contains', purchaseId).limit(1)),
      ]);
      if (isPersonal(purchase) || isReturned(purchase) || hasInvoice(purchase) || hasJobAssignment(purchase) ||
          approvalIdOf(purchase) || shoppingIdOf(purchase) || reverseLinks.length || !primaryJobs.empty || !legacyJobs.empty) {
        fail('failed-precondition', 'This purchase already has an assignment or billing history. Refresh the list to see the current status.');
      }
      if (action === 'split') return splitLine(context);
      if (action === 'job') return assignJob(context);
      if (action === 'approval') {
        if (!can(actor, '10') || (!can(actor, '108') && !can(actor, '404') && ![actor.uid, actor.user.id].filter(Boolean).includes(purchase.techId))) {
          fail('permission-denied', 'You can create a part approval for your own purchase when you have customer access.');
        }
        return createApproval(context);
      }
      const personal = action === 'personal';
      const title = personal ? 'Purchase marked personal' : 'Purchase marked returned';
      tx.update(purchaseSnap.ref, {
        status: personal ? 'Personal Purchase' : 'Returned', billable: false, customerId: '', customerName: '',
        ...(personal ? { personalPurchase: true, billingOwner: 'personal', assignmentStatus: 'personal',
          personalPurchaseAssignedAt: timestamp, personalPurchaseAssignedByUserId: actor.uid, personalPurchaseAssignedByUserName: actor.name } :
          { returned: true, assignmentStatus: 'returned', returnedAt: timestamp, returnedByUserId: actor.uid, returnedByUserName: actor.name }),
        updatedAt: timestamp,
      });
      purchaseHistory(tx, purchaseSnap.ref, actor, timestamp, title, action, [purchase.name || purchaseId]);
      return { id: purchaseId };
    });
  };
}

module.exports = { createPurchaseReconciliation };
