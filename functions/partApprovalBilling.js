const admin = require('firebase-admin');
const { onDocumentWritten } = require('firebase-functions/v2/firestore');
const { onCall } = require('firebase-functions/v2/https');
const { companyActor, documentId, fail } = require('./companyActor');
const { billingActor } = require('./billingAccess');
const { syncJobMaterialInvoice } = require('./jobMaterialInvoice');
const { customerBillingEnabled } = require('./partBillingSettings');
const { hash, key, money } = require('./billingMath');

const AUTO_SEND_FIELD = 'partApprovalAutoSendInvoices';
const text = value => String(value ?? '').trim();
const approvalIdFor = item => text(item.partApprovalRequestId || item.approvalRequestId || item.customerApprovalRequestId);
const invoiceIdFor = row => text(row.salesInvoiceId || row.invoiceId || row.invoiceRef);
const approved = row => ['approved', 'resolved'].includes(key(row.approvalStatus || row.status));
const delivered = row => ['delivered', 'installed', 'invoiced'].includes(key(row.status || row.fulfillmentStatus));
const preference = row => ['paynow', 'invoiceimmediately'].includes(key(row.paymentPreference || row.paymentCollectionPreference)) ? 'immediate' : 'delivery';
const issued = invoice => Boolean(invoice.sentAt) || ['open', 'overdue', 'partiallypaid', 'paid', 'uncollectible'].includes(key(invoice.status));
const closed = invoice => ['void', 'voided', 'canceled', 'cancelled', 'uncollectible'].includes(key(invoice.status));
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const jobIdFor = row => text(row.jobId || row.workOrderId || row.assignedJobId);
const purchaseLinkConflict = 'Conflicting purchases point to this shopping item. Review the purchase connection before billing.';

function createPartApprovalBilling(db, { now = () => new Date(), sendInvoice } = {}) {
  const companyRef = companyId => db.collection('companies').doc(companyId);
  const shoppingRef = (companyId, itemId, collection = 'shoppingList') => companyRef(companyId).collection(collection).doc(itemId);
  const patch = (tx, snap, fields) => {
    if (Object.entries(fields).some(([field, value]) => !same(snap.data()?.[field], value))) {
      tx.set(snap.ref, { ...fields, updatedAt: now() }, { merge: true });
    }
  };

  async function readLinkedPurchase(tx, companyId, itemSnap, approval = {}) {
    if (!itemSnap?.exists) return {};
    const item = itemSnap.data();
    const purchases = companyRef(companyId).collection('purchasedItems');
    const directId = text(item.purchasedItem || item.purchasedItemId || approval.purchasedItem || approval.purchasedItemId);
    if (directId.includes('/') || directId === '.' || directId === '..' || directId.length > 500) return { conflict: true };
    const [reverse, direct] = await Promise.all([
      tx.get(purchases.where('shoppingListItemId', '==', itemSnap.id).limit(2)),
      directId ? tx.get(purchases.doc(documentId(directId, 'Purchase'))) : null,
    ]);
    if (reverse.size > 1 || directId && reverse.docs.some(snap => snap.id !== directId)) return { conflict: true };
    return { purchase: direct?.exists ? direct : reverse.docs[0] };
  }

  function purchaseBillingConflict(purchase, shoppingItemId, companyId, customerId, invoiceId) {
    if (!purchase) return '';
    const row = purchase.data();
    if (row.shoppingListItemId && row.shoppingListItemId !== shoppingItemId) return 'Purchase and shopping links do not agree.';
    if (jobIdFor(row) || row.assignedToJob || row.billingOwner === 'job') return 'This purchase belongs to a job. Include its products and services on the job invoice.';
    if (row.returned || row.personalPurchase) return 'The reconciled purchase is returned or personal. Review it before billing.';
    if ((row.companyId && row.companyId !== companyId) || (row.customerId && row.customerId !== customerId)) return 'The reconciled purchase belongs to a different customer or company.';
    const linkedInvoiceId = invoiceIdFor(row);
    if (row.offlineBillingStatus || row.manuallyInvoiced || (linkedInvoiceId ? linkedInvoiceId !== invoiceId : row.invoiced)) {
      return 'The purchase already has other billing. Review it before creating another invoice.';
    }
    return '';
  }

  function invoiceLinks(invoice, id) {
    const invoiced = issued(invoice);
    return {
      invoiceId: id, salesInvoiceId: id, invoiceRef: id, invoiceType: 'salesInvoice', invoiceStatus: invoice.status || 'draft',
      invoiced, billingAutomationStatus: invoice.automationEmailStatus === 'needsReview' ? 'emailNeedsReview' : invoiced ? 'invoiced' : 'draft',
      billingAutomationError: invoice.automationEmailError || '',
    };
  }

  const patchPurchase = (tx, purchase, itemId, links) => {
    if (!purchase) return;
    patch(tx, purchase, {
      ...links,
      shoppingListItemId: itemId,
      status: links.invoiced ? 'Invoiced' : links.invoiceStatus === 'draft' ? 'Invoice Draft' : purchase.data().status || '',
    });
  };

  async function reconcile({ companyId, approvalId = '', shoppingItemId = '', shoppingCollectionName = 'shoppingList', manualDraft = false, auth }) {
    documentId(companyId, 'Company');
    if (!['shoppingList', 'shoppingListItems'].includes(shoppingCollectionName)) fail('invalid-argument', 'Invalid shopping collection.');
    if (approvalId) documentId(approvalId, 'Part approval');
    if (shoppingItemId) documentId(shoppingItemId, 'Shopping item');
    return db.runTransaction(async tx => {
      if (auth) {
        if (manualDraft) await billingActor(db, tx, companyId, auth.uid);
        else await companyActor(db, tx, companyId, auth.uid, auth.token);
      }
      const companySnap = await tx.get(companyRef(companyId));
      const settingsSnap = await tx.get(companyRef(companyId).collection('settings').doc('companyWide'));
      if (!companySnap.exists) fail('not-found', 'Company not found.');
      let itemSnap = shoppingItemId ? await tx.get(shoppingRef(companyId, shoppingItemId, shoppingCollectionName)) : null;
      if (shoppingItemId && !itemSnap.exists) return { status: 'skipped', reason: 'shopping_item_not_found' };
      const linkedApprovalId = approvalIdFor(itemSnap?.data() || {});
      if (approvalId && linkedApprovalId && linkedApprovalId !== approvalId) fail('failed-precondition', 'Shopping item belongs to a different approval.');
      approvalId = approvalId || linkedApprovalId;
      const approvalSnap = approvalId ? await tx.get(db.collection('customerPartApprovals').doc(documentId(approvalId, 'Approval'))) : null;
      const approval = approvalSnap?.data() || {};
      if (approvalId && (!approvalSnap.exists || approval.companyId !== companyId)) fail('permission-denied', 'Approval does not belong to this company.');
      if (approvalSnap) {
        const linkedItemId = text(approval.shoppingListItemId || approval.shoppingItemId);
        if (shoppingItemId && linkedItemId !== shoppingItemId) fail('failed-precondition', 'Approval and shopping links must agree before billing.');
        shoppingItemId = shoppingItemId || linkedItemId;
        if (!itemSnap && shoppingItemId) itemSnap = await tx.get(shoppingRef(companyId, shoppingItemId, shoppingCollectionName));
        if (!approved(approval)) return { status: 'skipped', reason: 'not_approved' };
      }
      const item = itemSnap?.data() || {};
      if (approvalSnap && itemSnap?.exists && (approvalIdFor(item) !== approvalId || item.customerId && item.customerId !== approval.customerId)) {
        fail('failed-precondition', 'Approval and shopping customer links must agree before billing.');
      }
      if (item.materialUsageOnly === true || (!approvalSnap && (!itemSnap?.exists || item.autoInvoiceOnInstall !== true || key(item.status) !== 'installed'))) {
        return { status: 'skipped', reason: 'not_eligible' };
      }
      const source = approvalSnap ? approval : item;
      const targets = [approvalSnap, itemSnap].filter(snap => snap?.exists);
      const needsReview = reason => {
        for (const snap of targets) patch(tx, snap, { billingAutomationStatus: 'needsReview', billingAutomationError: reason });
        return { status: 'needsReview', reason };
      };
      // Job materials are part of the accepted job scope, regardless of the
      // install-invoicing toggle or an older part approval payment preference.
      const jobId = jobIdFor(source) || jobIdFor(item);
      if (jobId) {
        const links = [...new Set(targets.map(snap => invoiceIdFor(snap.data())).filter(Boolean))];
        const invoices = await Promise.all(links.map(id => tx.get(db.collection('salesInvoices').doc(documentId(id, 'Invoice')))));
        if (invoices.some(snap => !snap.exists || snap.data().billingScope === 'approvedPart' || snap.data().companyId !== companyId || snap.data().jobId !== jobId || snap.data().customerId !== source.customerId) || links.length > 1) {
          return needsReview('This job material has separate billing. Review it in Sales and include the remaining products and services on one job invoice.');
        }
        if (invoices.length && invoices.some(snap => issued(snap.data()))) return { status: 'existing', reason: 'job_invoice', invoiceId: links[0] };
        const fields = { billingAutomationStatus: 'awaitingJobInvoice', billingAutomationError: '' };
        for (const snap of targets) patch(tx, snap, fields);
        return { status: 'waiting', reason: 'job_invoice', shoppingPayload: fields };
      }
      if (targets.some(snap => snap.data().offlineBillingStatus)) return { status: 'skipped', reason: 'handled_offline' };
      if (!customerBillingEnabled(companySnap.data(), settingsSnap.data())) {
        const fields = { billingAutomationStatus: 'awaitingExternalBilling', billingAutomationError: '' };
        for (const snap of targets) patch(tx, snap, fields);
        return { status: 'waiting', reason: 'billing_disabled', shoppingPayload: fields };
      }
      if (source.manuallyInvoiced || source.invoiceType === 'manual' || source.invoiced && !invoiceIdFor(source)) {
        return needsReview('Previously marked invoiced without a sales invoice. Review existing billing before creating another invoice.');
      }
      if (source.returned === true || item.returned === true || item.personalPurchase === true) return { status: 'skipped', reason: 'returned_or_personal' };
      if (!manualDraft && approvalSnap && preference(approval) === 'delivery' &&
          !targets.some(snap => invoiceIdFor(snap.data())) && !delivered(item) && !delivered({ status: approval.fulfillmentStatus })) {
        for (const snap of targets) patch(tx, snap, { billingAutomationStatus: 'awaitingDelivery', billingAutomationError: '' });
        return { status: 'waiting', reason: 'awaiting_delivery' };
      }
      if (approvalSnap && require('./recurringPartCharges').nextBill(approval)) {
        return require('./recurringPartCharges').createRecurringPartCharges(db, null, now).stage(tx, { companyId, approvalSnap, itemSnap });
      }
      const customerId = text(source.customerId);
      if (!customerId) return needsReview('Add the approved customer before creating this invoice.');
      const customerSnap = await tx.get(companyRef(companyId).collection('customers').doc(documentId(customerId, 'Customer')));
      if (!customerSnap.exists) return needsReview('The approved customer record is missing. Restore the customer before billing.');
      const customer = customerSnap.data() || {}, company = companySnap.data();
      const sourceType = approvalSnap ? 'partApproval' : 'shoppingListItem';
      const sourceId = approvalId || shoppingItemId;
      const linkedIds = [...new Set(targets.map(snap => invoiceIdFor(snap.data())).filter(Boolean))];
      if (linkedIds.length > 1) return needsReview('Conflicting invoice links need billing review.');
      const deterministicId = `si_part_${hash(`${companyId}:${sourceType}:${sourceId}`)}`;
      const invoiceRef = db.collection('salesInvoices').doc(linkedIds[0] || deterministicId);
      const invoiceSnap = await tx.get(invoiceRef);
      // Recover pre-existing conversion invoices as well as deterministic retries.
      const legacy = await tx.get(db.collection('salesInvoices').where('companyId', '==', companyId).where(approvalSnap ? 'partApprovalRequestId' : 'shoppingListItemId', '==', sourceId));
      const existing = [...new Map([...(invoiceSnap.exists ? [invoiceSnap] : []), ...legacy.docs].map(snap => [snap.id, snap])).values()];
      if (existing.length > 1) return needsReview('Multiple invoices already reference this item. Review them before billing again.');
      const current = existing[0];
      if (linkedIds.length && !current) return needsReview('The linked invoice is missing. Review billing before replacing it.');
      if (current && (current.data().companyId !== companyId || current.data().customerId !== customerId)) return needsReview('The linked invoice belongs to a different customer or company.');
      if (current && !(approvalId && current.data().partApprovalRequestId === approvalId || shoppingItemId && current.data().shoppingListItemId === shoppingItemId)) return needsReview('The linked invoice does not identify this approved part. Review the source before billing.');
      if (current && closed(current.data())) return needsReview('The linked invoice is closed. Review it instead of issuing a duplicate.');
      const { purchase, conflict } = await readLinkedPurchase(tx, companyId, itemSnap, approval);
      if (conflict) return needsReview(purchaseLinkConflict);
      const purchaseConflict = purchaseBillingConflict(purchase, shoppingItemId, companyId, customerId, current?.id || deterministicId);
      if (purchaseConflict) return needsReview(purchaseConflict);
      let invoice = current?.data(), id = current?.id;
      if (!current) {
        const pricingSource = approval.approvedPricingSnapshot || source;
        const quantity = Number(pricingSource.quantity ?? pricingSource.quantityString ?? 1);
        const unit = Number(pricingSource.plannedUnitPriceCents ?? pricingSource.unitPriceCents ?? pricingSource.customerUnitPriceCents ?? pricingSource.price ?? 0);
        const total = Number(pricingSource.plannedTotalPriceCents ?? pricingSource.totalPriceCents ?? Math.round(unit * quantity));
        if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isSafeInteger(total) || total <= 0 || !Number.isSafeInteger(unit) || unit < 0) return needsReview('The approved item needs a valid customer price and quantity.');
        money(total);
        // Keep the approved quantity whenever integer-cent unit pricing reproduces its total.
        // Otherwise use an extended-price line to avoid losing approved cents in division.
        const effectiveUnit = unit > 0 && Math.round(unit * quantity) === total ? unit : Math.round(total / quantity);
        const preserveQuantity = Math.round(effectiveUnit * quantity) === total;
        id = deterministicId;
        const email = text(customer.billingEmail || customer.email || source.customerEmail || source.billingEmail || source.email);
        const timestamp = now(), dueDate = new Date(timestamp); dueDate.setDate(dueDate.getDate() + 14);
        invoice = { id, companyId, companyName: company.name || company.companyName || '', customerId,
          customerUserId: customer.customerUserId || source.customerUserId || null,
          customerName: source.customerName || customer.displayName || [customer.firstName, customer.lastName].filter(Boolean).join(' ') || 'Customer',
          email, customerEmail: email, billingEmail: email, relationshipId: customer.relationshipId || source.relationshipId || '',
          customerCompanyRelationshipId: customer.customerCompanyRelationshipId || source.customerCompanyRelationshipId || '',
          jobId, sourceType, sourceId, partApprovalRequestId: approvalId, shoppingListItemId: shoppingItemId, shoppingCollectionName,
          billingScope: 'approvedPart', invoiceNumber: `PART-${hash(id).slice(0, 10).toUpperCase()}`, type: 'oneTime', status: 'draft', currency: 'usd',
          stripeConnectedAccountId: company.stripeConnectedAccountId || company.stripeConnectAccountId || '',
          lineItems: [{ id: `part_${hash(sourceId)}`, name: source.itemName || source.name || 'Approved part',
            description: [source.description, preserveQuantity ? '' : `Approved quantity: ${quantity}`].filter(Boolean).join('\n'), quantity: preserveQuantity ? quantity : 1, unitAmountCents: preserveQuantity ? effectiveUnit : total, totalAmountCents: total, type: 'material', taxable: false,
            sourceType, sourceId, metadata: { partApprovalRequestId: approvalId, shoppingListItemId: shoppingItemId, approvedQuantity: quantity, approvedUnitPriceCents: unit } }],
          subtotalAmountCents: total, discountAmountCents: 0, taxAmountCents: 0, totalAmountCents: total, amountDueCents: total, amountPaidCents: 0, writeOffAmountCents: 0,
          dueDate, deliveryMethod: 'email', autoSendSuppressed: manualDraft, createdAt: timestamp, updatedAt: timestamp,
          createdByUserId: auth?.uid || 'partApprovalAutomation',
          serviceLocationSnapshots: source.serviceLocationId ? [{ id: source.serviceLocationId, name: source.serviceLocationName || '', address: source.serviceLocationAddress || '' }] : [] };
        tx.set(db.collection('salesInvoices').doc(id), invoice);
        tx.set(db.collection('salesInvoiceEvents').doc(`part_${hash(id)}`), { companyId, invoiceId: id, action: 'createFromApprovedPart', partApprovalRequestId: approvalId, shoppingListItemId: shoppingItemId, createdAt: timestamp });
      }
      if (current && shoppingItemId && !invoice.shoppingListItemId) {
        tx.set(current.ref, { shoppingListItemId: shoppingItemId, shoppingCollectionName, updatedAt: now() }, { merge: true });
      }
      const queueRef = db.collection('billingEmailQueue').doc(`part_${hash(id)}`);
      const links = invoiceLinks(invoice, id);
      for (const snap of targets) patch(tx, snap, {
        ...links,
        ...(snap === itemSnap && purchase ? { purchasedItem: purchase.id } : {}),
        ...(snap === approvalSnap && ['delivered', 'installed'].includes(key(item.status)) ? { shoppingListItemStatus: item.status, fulfillmentStatus: key(item.status) } : {}),
      });
      patchPurchase(tx, purchase, shoppingItemId, links);
      return { status: current ? 'existing' : 'created', invoiceId: id, queueId: queueRef.id, autoSend: settingsSnap.data()?.[AUTO_SEND_FIELD] === true && !invoice.autoSendSuppressed && !issued(invoice), shoppingPayload: links };
    });
  }

  async function ensure(options) {
    const result = await reconcile(options);
    if (result.recurringPartChargeId && result.invoiceId) await require('./recurringPartCharges').createRecurringPartCharges(db, null, now).syncInvoice(result.invoiceId);
    if (result.autoSend) await db.runTransaction(async tx => {
      const ref = db.collection('billingEmailQueue').doc(result.queueId);
      const snap = await tx.get(ref);
      if (!snap.exists) tx.set(ref, { companyId: options.companyId, invoiceId: result.invoiceId, status: 'pending', source: 'partApproval', createdAt: now() });
    });
    return result;
  }

  async function recordOffline({ companyId, approvalId = '', shoppingItemId = '', action, reference, amountCents, auth }) {
    documentId(companyId, 'Company');
    if (!['externalInvoice', 'cashReceived'].includes(action)) fail('invalid-argument', 'Choose an offline billing action.');
    const cash = action === 'cashReceived';
    const invoiceReference = text(reference).slice(0, 200);
    if (cash && (!Number.isSafeInteger(amountCents) || amountCents <= 0 || amountCents > 999999999999)) {
      fail('invalid-argument', 'Enter the cash amount received.');
    }
    if (!cash && !invoiceReference) fail('invalid-argument', 'Enter the external invoice reference.');
    return db.runTransaction(async tx => {
      const actor = await billingActor(db, tx, companyId, auth?.uid);
      let item = shoppingItemId ? await tx.get(shoppingRef(companyId, documentId(shoppingItemId, 'Shopping item'))) : null;
      if (item && !item.exists) fail('not-found', 'Shopping item not found.');
      const linkedApprovalId = approvalIdFor(item?.data() || {});
      if (approvalId && linkedApprovalId && approvalId !== linkedApprovalId) fail('failed-precondition', 'This item belongs to a different approval.');
      const id = approvalId || linkedApprovalId;
      const approval = id ? await tx.get(db.collection('customerPartApprovals').doc(documentId(id, 'Approval'))) : null;
      const source = approval?.data() || item?.data();
      if (!source || approval && (source.companyId !== companyId || !approved(source))) {
        fail('failed-precondition', 'Choose an approved part or a standalone shopping item.');
      }
      if (approval) {
        const linkedId = text(source.shoppingListItemId || source.shoppingItemId);
        if (item && item.id !== linkedId) fail('failed-precondition', 'The approval and shopping item links disagree.');
        if (!item && linkedId) item = await tx.get(shoppingRef(companyId, documentId(linkedId, 'Shopping item')));
        if (item?.exists && approvalIdFor(item.data()) !== approval.id) fail('failed-precondition', 'The approval and shopping item links disagree.');
      }
      const shopping = item?.data() || {};
      if (!source.customerId || [source, shopping].some(row => jobIdFor(row) || row.materialUsageOnly || row.returned || row.personalPurchase)) {
        fail('failed-precondition', 'Record offline billing here for a standalone customer part.');
      }
      const { purchase, conflict } = await readLinkedPurchase(tx, companyId, item, approval?.data());
      if (conflict || purchase && (purchase.data().shoppingListItemId && purchase.data().shoppingListItemId !== item.id ||
          purchase.data().customerId && purchase.data().customerId !== source.customerId || jobIdFor(purchase.data()) || purchase.data().returned || purchase.data().personalPurchase)) {
        fail('failed-precondition', 'Review the linked purchase before recording billing.');
      }

      const targets = [approval, item, purchase].filter(snap => snap?.exists);
      const alreadyRecorded = source.offlineBillingStatus;
      if (alreadyRecorded === action && (cash ? source.offlineCashAmountCents === amountCents : source.externalInvoiceReference === invoiceReference)) return { status: action };
      const linkedInvoiceIds = [...new Set(targets.map(snap => invoiceIdFor(snap.data())).filter(Boolean))];
      if (alreadyRecorded || linkedInvoiceIds.length > 1 || targets.some(snap => {
        const row = snap.data();
        return row.invoiced || row.offlineBillingStatus || row.recurringPartChargeId;
      })) fail('failed-precondition', 'Review the existing billing record in Sales before recording an offline transaction.');

      const timestamp = now();
      if (linkedInvoiceIds.length) {
        const invoiceId = documentId(linkedInvoiceIds[0], 'Invoice');
        const [invoiceSnap, queue] = await Promise.all([
          tx.get(db.collection('salesInvoices').doc(invoiceId)),
          tx.get(db.collection('billingEmailQueue').doc(`part_${hash(invoiceId)}`)),
        ]);
        const invoice = invoiceSnap.data();
        if (!invoice || invoice.companyId !== companyId || invoice.billingScope !== 'approvedPart' ||
            (approval ? invoice.partApprovalRequestId !== approval.id : invoice.shoppingListItemId !== item?.id) ||
            invoice.status !== 'draft' || issued(invoice) || invoice.amountPaidCents || invoice.stripeInvoiceId || invoice.stripePaymentIntentId ||
            invoice.billingMutation || invoice.paymentProcessing || invoice.automationEmailStatus === 'sending' || queue.data()?.status === 'sending') {
          fail('failed-precondition', 'Review the existing invoice in Sales before recording this part offline.');
        }
        tx.set(invoiceSnap.ref, {
          status: 'void', amountDueCents: 0, autoSendSuppressed: true, voidedAt: timestamp, voidedByUserId: actor.uid,
          voidReason: cash ? 'Payment recorded in cash' : 'Invoiced externally', updatedAt: timestamp,
        }, { merge: true });
        if (queue.exists) tx.set(queue.ref, { status: 'cancelled', updatedAt: timestamp }, { merge: true });
        tx.set(db.collection('salesInvoiceEvents').doc(`part_offline_${hash(invoiceId)}`), {
          companyId, invoiceId, action: 'voidForOfflinePartBilling', actorUserId: actor.uid, createdAt: timestamp,
        });
      }
      for (const snap of targets) patch(tx, snap, {
        offlineBillingStatus: action, billingAutomationStatus: action, billingAutomationError: '',
        autoInvoiceOnInstall: false, invoiced: true, invoiceStatus: cash ? 'paid' : 'external',
        invoiceType: 'manual',
        ...(linkedInvoiceIds.length ? { invoiceId: '', salesInvoiceId: '', invoiceRef: '', offlinePreviousDraftId: linkedInvoiceIds[0] } : {}),
        offlineBillingRecordedAt: timestamp, offlineBillingRecordedByUserId: actor.uid,
        ...(cash ? { offlineCashAmountCents: amountCents, cashReceivedAt: timestamp } : { externalInvoiceReference: invoiceReference }),
        ...(snap === item && purchase ? { purchasedItem: purchase.id } : {}),
        ...(snap === purchase ? { shoppingListItemId: item.id, status: 'Invoiced' } : {}),
      });
      return { status: action };
    });
  }

  async function processEmail(queueId) {
    const ref = db.collection('billingEmailQueue').doc(documentId(queueId, 'Delivery'));
    const reserved = await db.runTransaction(async tx => {
      const queue = await tx.get(ref), data = queue.data();
      if (!queue.exists || data.source !== 'partApproval' || data.status !== 'pending') return null;
      const invoiceRef = db.collection('salesInvoices').doc(documentId(data.invoiceId, 'Invoice'));
      const invoiceSnap = await tx.get(invoiceRef), invoice = invoiceSnap.data();
      const [company, settings] = await Promise.all([
        tx.get(companyRef(data.companyId)),
        tx.get(companyRef(data.companyId).collection('settings').doc('companyWide')),
      ]);
      const approvalSnap = invoice?.partApprovalRequestId ? await tx.get(db.collection('customerPartApprovals').doc(invoice.partApprovalRequestId)) : null;
      const itemSnap = invoice?.shoppingListItemId ? await tx.get(shoppingRef(data.companyId, invoice.shoppingListItemId, invoice.shoppingCollectionName || 'shoppingList')) : null;
      const item = itemSnap?.data() || {};
      const { purchase, conflict } = await readLinkedPurchase(tx, data.companyId, itemSnap, approvalSnap?.data());
      const purchaseConflict = purchaseBillingConflict(purchase, itemSnap?.id, data.companyId, invoice?.customerId, invoiceSnap.id);
      if (conflict || purchaseConflict || [invoice, approvalSnap?.data() || {}, item].some(row => jobIdFor(row || {})) || approvalSnap && (!approvalSnap.exists || !approved(approvalSnap.data())) || item.returned === true || item.personalPurchase === true) {
        tx.set(ref, { status: 'cancelled', updatedAt: now() }, { merge: true });
        if (invoiceSnap.exists) tx.set(invoiceRef, { automationEmailStatus: 'needsReview', automationEmailError: 'Fulfillment changed before sending. Review this invoice in Sales.', updatedAt: now() }, { merge: true });
        return null;
      }
      if (!invoiceSnap.exists || invoice.companyId !== data.companyId ||
          !customerBillingEnabled(company.data(), settings.data()) ||
          [approvalSnap?.data(), item].some(source => source?.offlineBillingStatus) || settings.data()?.[AUTO_SEND_FIELD] !== true || invoice.autoSendSuppressed || invoice.billingMutation || invoice.paymentProcessing || closed(invoice) || issued(invoice)) {
        tx.set(ref, { status: issued(invoice || {}) ? 'complete' : 'cancelled', updatedAt: now() }, { merge: true }); return null;
      }
      tx.set(ref, { status: 'sending', startedAt: now() }, { merge: true });
      tx.set(invoiceRef, { automationEmailStatus: 'sending', automationDeliveryKey: queueId, automationEmailStartedAt: now(), updatedAt: now() }, { merge: true });
      return data;
    });
    if (!reserved) return;
    const invoiceRef = db.collection('salesInvoices').doc(reserved.invoiceId);
    try {
      await sendInvoice({ companyId: reserved.companyId, invoiceId: reserved.invoiceId, automationDeliveryKey: queueId });
      await ref.set({ status: 'complete', completedAt: now() }, { merge: true });
      await invoiceRef.set({ automationEmailStatus: 'sent', automationEmailError: '', updatedAt: now() }, { merge: true });
    } catch (error) {
      const invoice = (await invoiceRef.get()).data();
      const sent = Boolean(invoice?.sentAt);
      await ref.set({ status: sent ? 'complete' : 'needsReview', error: text(error.message).slice(0, 500), updatedAt: now() }, { merge: true });
      await invoiceRef.set({ automationEmailStatus: sent ? 'sent' : 'needsReview', automationEmailError: sent ? '' : 'Invoice created; email failed or delivery is uncertain. Review and send from Sales.', updatedAt: now() }, { merge: true });
    }
    await syncInvoice(reserved.invoiceId);
  }

  async function syncInvoice(id, expectedLink) {
    return db.runTransaction(async tx => {
      let approvalSnap;
      let invoiceId = id;
      if (expectedLink?.approvalId) {
        const { companyId, approvalId, auth } = expectedLink;
        await billingActor(db, tx, companyId, auth?.uid);
        approvalSnap = await tx.get(db.collection('customerPartApprovals').doc(documentId(approvalId, 'Part approval')));
        if (!approvalSnap.exists || approvalSnap.data().companyId !== companyId) fail('not-found', 'Part approval not found.');
        invoiceId = invoiceIdFor(approvalSnap.data());
        if (!invoiceId) fail('failed-precondition', 'This approval has no existing sales invoice.');
      }
      const invoiceSnap = await tx.get(db.collection('salesInvoices').doc(documentId(invoiceId, 'Invoice')));
      const invoice = invoiceSnap.data();
      if (expectedLink?.approvalId && (!invoice || invoice.companyId !== expectedLink.companyId ||
          invoice.partApprovalRequestId !== expectedLink.approvalId || invoice.billingScope && invoice.billingScope !== 'approvedPart')) {
        fail('failed-precondition', 'The existing invoice does not identify this approved part.');
      }
      if (!invoiceSnap.exists || (expectedLink && invoice.companyId !== expectedLink.companyId)) return;
      if (invoice.billingScope === 'job') {
        await syncJobMaterialInvoice(tx, db, { ...invoice, id: invoiceId }, now);
        return;
      }
      if (invoice.billingScope !== 'approvedPart' && (invoice.billingScope || !invoice.partApprovalRequestId)) return;
      if (!approvalSnap && invoice.partApprovalRequestId) approvalSnap = await tx.get(db.collection('customerPartApprovals').doc(invoice.partApprovalRequestId));
      const approval = approvalSnap?.data() || {};
      const approvalItemId = approval.shoppingListItemId || approval.shoppingItemId;
      if (approvalSnap?.exists && (approval.companyId !== invoice.companyId || approval.customerId !== invoice.customerId ||
          approvalItemId && invoice.shoppingListItemId && approvalItemId !== invoice.shoppingListItemId)) return;
      const itemId = invoice.shoppingListItemId || approvalItemId;
      if (expectedLink?.shoppingItemId && itemId !== expectedLink.shoppingItemId) return;
      const itemSnap = itemId ? await tx.get(shoppingRef(invoice.companyId, itemId, invoice.shoppingCollectionName || 'shoppingList')) : null;
      const item = itemSnap?.data() || {};
      if (approvalIdFor(item) && approvalIdFor(item) !== invoice.partApprovalRequestId) return;
      const targets = [approvalSnap, itemSnap].filter(snap => snap?.exists);
      if (targets.some(snap => {
        const row = snap.data();
        return (row.companyId && row.companyId !== invoice.companyId) || (row.customerId && row.customerId !== invoice.customerId) ||
          jobIdFor(row) || row.offlineBillingStatus || (invoiceIdFor(row) && invoiceIdFor(row) !== invoiceId);
      })) return;
      const { purchase, conflict } = await readLinkedPurchase(tx, invoice.companyId, itemSnap, approval);
      const review = conflict ? purchaseLinkConflict
        : purchaseBillingConflict(purchase, itemId, invoice.companyId, invoice.customerId, invoiceId);
      const links = invoiceLinks(invoice, invoiceId);
      for (const snap of targets) patch(tx, snap, review ? {
        ...links, billingAutomationStatus: 'needsReview', billingAutomationError: review,
      } : { ...links, ...(snap === itemSnap && purchase ? { purchasedItem: purchase.id } : {}) });
      if (!review) patchPurchase(tx, purchase, itemId, links);
      return review ? { status: 'needsReview', reason: review } : { status: purchase ? 'synced' : 'noPurchase' };
    });
  }

  async function syncLinkedPurchase(companyId, shoppingItemId) {
    const item = (await shoppingRef(companyId, shoppingItemId).get()).data();
    const invoiceId = item && invoiceIdFor(item);
    if (invoiceId && !invoiceId.includes('/') && invoiceId !== '.' && invoiceId !== '..' && !jobIdFor(item)) {
      await syncInvoice(invoiceId, { companyId, shoppingItemId });
    }
  }

  return { ensure, recordOffline, processEmail, syncInvoice, syncLinkedPurchase };
}

const service = () => createPartApprovalBilling(admin.firestore(), { sendInvoice: payload => require('./sendGrid/general').sendSalesInvoiceEmailForAutomation(payload) });
// Permanent data conflicts belong in the review UI, rather than an endless trigger retry.
const reconcileEvent = async (event, options) => {
  try { return await service().ensure(options); }
  catch (error) {
    if (!['invalid-argument', 'failed-precondition', 'permission-denied', 'not-found'].includes(error.code)) throw error;
    const original = event.data?.after;
    if (original?.ref) await admin.firestore().runTransaction(async tx => {
      const current = await tx.get(original.ref);
      if (!current.exists || !current.updateTime?.isEqual(original.updateTime)) return;
      tx.set(original.ref, { billingAutomationStatus: 'needsReview', billingAutomationError: text(error.message).slice(0, 500), updatedAt: new Date() }, { merge: true });
    });
    return { status: 'needsReview' };
  }
};
exports.createPartApprovalBilling = createPartApprovalBilling;
exports.recordPartOfflineBilling = onCall({ cors: true }, request => service().recordOffline({ ...request.data, auth: request.auth }));
exports.ensurePartApprovalInvoice = onCall({ cors: true }, request => service().ensure({ ...request.data, auth: request.auth || { uid: '' }, manualDraft: request.data?.manualDraft === true }));
exports.syncPartApprovalPurchaseInvoice = onCall({ cors: true }, request => {
  const { companyId, approvalId } = request.data || {};
  return service().syncInvoice('', { companyId, approvalId: documentId(approvalId, 'Part approval'), auth: request.auth });
});
exports.reconcilePartApprovalInvoice = onDocumentWritten({ document: 'customerPartApprovals/{approvalId}', retry: true }, event => {
  const data = event.data?.after?.data();
  if (!data?.companyId) return null;
  const fields = ['approvalStatus', 'status', 'paymentPreference', 'paymentCollectionPreference', 'shoppingListItemId', 'fulfillmentStatus', 'plannedUnitPriceCents', 'plannedTotalPriceCents', 'customerId'];
  if (fields.every(field => same(event.data?.before?.data()?.[field], data[field]))) return null;
  return reconcileEvent(event, { companyId: data.companyId, approvalId: event.params.approvalId });
});
exports.reconcileShoppingItemInvoice = onDocumentWritten({ document: 'companies/{companyId}/shoppingList/{shoppingItemId}', retry: true }, event => {
  const data = event.data?.after?.data();
  if (!data) return null;
  const fields = ['status', 'purchasedItem', 'purchasedItemId', 'partApprovalRequestId', 'approvalRequestId', 'autoInvoiceOnInstall', 'customerId', 'returned', 'personalPurchase', 'jobId', 'workOrderId', 'assignedJobId'];
  if (fields.every(field => same(event.data?.before?.data()?.[field], data[field]))) return null;
  return reconcileEvent(event, event.params);
});
exports.syncPurchasedPartInvoice = onDocumentWritten({ document: 'companies/{companyId}/purchasedItems/{purchaseId}', retry: true }, event => {
  const itemId = event.data?.after?.data()?.shoppingListItemId;
  if (typeof itemId !== 'string' || !itemId || itemId.includes('/') || itemId === event.data?.before?.data()?.shoppingListItemId) return null;
  return service().syncLinkedPurchase(event.params.companyId, itemId);
});
exports.processPartInvoiceEmail = onDocumentWritten({ document: 'billingEmailQueue/{queueId}', retry: true, timeoutSeconds: 120 }, event => service().processEmail(event.params.queueId));
exports.syncPartInvoiceLinks = onDocumentWritten({ document: 'salesInvoices/{invoiceId}', retry: true }, event => service().syncInvoice(event.params.invoiceId));
