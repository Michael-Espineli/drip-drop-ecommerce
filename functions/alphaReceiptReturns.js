const { FieldValue } = require('firebase-admin/firestore');
const { documentId, fail } = require('./companyActor');
const { clean, cents } = require('./emailWorkflowParsing');

const UNIT_SCALE = 1_000_000;
const units = value => Math.round(Number(value) * UNIT_SCALE);
const vendorFor = purchase => purchase.vendorId || purchase.venderId || purchase.storeId || '';
const invoiceFor = purchase => clean(purchase.invoiceNum || purchase.invoiceNumber, 100).toUpperCase();
const skuFor = purchase => clean(purchase.sku, 100).toUpperCase();

function availableUnits(purchase) {
  if (!purchase || purchase.returned || purchase.originalPurchaseId || purchase.personalPurchase) return 0;
  const original = units(purchase.originalPurchaseQuantity ?? (purchase.quantityString || purchase.quantity));
  const recorded = units(purchase.vendorReturnedQuantity || 0);
  return Number.isSafeInteger(original) && Number.isSafeInteger(recorded) && recorded >= 0 ? Math.max(0, original - recorded) : 0;
}

function committedPurchase(purchase) {
  return Boolean(purchase.invoiced || purchase.invoiceRef || purchase.salesInvoiceId || purchase.invoiceId
    || purchase.recurringPartChargeId || purchase.billingAutomationStatus || purchase.partApprovalRequestId || purchase.approvalRequestId
    || purchase.jobId || purchase.workOrderId || purchase.assignedJobId || purchase.assignedToJob || purchase.shoppingListItemId
    || purchase.assignmentStatus === 'assignedToJob' || purchase.billingOwner === 'job');
}

async function returnCandidates(tx, items, vendorId, input) {
  const sku = clean(input.sku, 100);
  const invoice = clean(input.invoice, 100);
  if (!sku && !invoice) return [];
  const value = invoice || sku;
  const terms = [...new Set([value, value.toUpperCase(), value.toLowerCase()])];
  const snapshots = await Promise.all((invoice ? ['invoiceNum', 'invoiceNumber'] : ['sku'])
    .map(field => tx.get(items.where(field, 'in', terms).limit(100))));
  const candidates = new Map();
  for (const snapshot of snapshots) {
    for (const doc of snapshot.docs) {
      const purchase = doc.data();
      const quantity = availableUnits(purchase) / UNIT_SCALE;
      if (vendorFor(purchase) !== vendorId || !quantity || (sku && skuFor(purchase) && skuFor(purchase) !== sku.toUpperCase())) continue;
      candidates.set(doc.id, {
        id: doc.id, sku: skuFor(purchase), invoice: invoiceFor(purchase), quantity, committed: committedPurchase(purchase),
        name: clean(purchase.name || purchase.description, 240) || 'Purchased item',
        technician: clean(purchase.techName, 120),
        date: purchase.date?.toDate?.().toISOString().slice(0, 10) || '',
      });
    }
  }
  return [...candidates.values()].sort((a, b) => b.date.localeCompare(a.date) || a.invoice.localeCompare(b.invoice)).slice(0, 40);
}

async function prepareReturns(tx, items, vendorId, lines, date) {
  const returnLines = lines.filter(line => line.returnPurchaseId);
  const ids = [...new Set(returnLines.map(line => line.returnPurchaseId))];
  const originals = new Map(await Promise.all(ids.map(async id => {
    const snapshot = await tx.get(items.doc(documentId(id, 'Original purchase')));
    return [id, { ref: snapshot.ref, purchase: snapshot.data(), returning: 0 }];
  })));

  for (const line of returnLines) {
    const original = originals.get(line.returnPurchaseId);
    const { purchase } = original;
    if (!purchase || vendorFor(purchase) !== vendorId || !availableUnits(purchase)) {
      fail('failed-precondition', 'Choose an available original purchase from this vendor for every return line.');
    }
    const sku = skuFor(purchase);
    if (sku && line.sku && sku !== line.sku.toUpperCase()) {
      fail('failed-precondition', 'The return SKU does not match the original purchase. Verify the item and try again.');
    }
    const purchasedAt = purchase.date?.toDate?.();
    if (purchasedAt && purchasedAt.toISOString().slice(0, 10) > date.toISOString().slice(0, 10)) {
      fail('failed-precondition', 'The original purchase date must be on or before the return date.');
    }
    original.returning += units(Math.abs(Number(line.quantity)));
    if (original.returning > availableUnits(purchase)) {
      fail('failed-precondition', 'The return quantity exceeds the quantity remaining on the original purchase.');
    }
  }
  return originals;
}

function writeReturns(tx, originals, receiptId) {
  for (const { ref, purchase, returning } of originals.values()) {
    const remaining = availableUnits(purchase) - returning;
    const originalQuantity = purchase.originalPurchaseQuantity ?? Number(purchase.quantityString || purchase.quantity);
    const changes = {
      originalPurchaseQuantity: originalQuantity,
      vendorReturnedQuantity: (units(purchase.vendorReturnedQuantity || 0) + returning) / UNIT_SCALE,
      lastVendorReturnReceiptId: receiptId,
      lastVendorReturnedAt: FieldValue.serverTimestamp(),
    };
    if (!committedPurchase(purchase)) {
      if (!remaining) {
        Object.assign(changes, { returned: true, status: 'Returned', returnedAt: FieldValue.serverTimestamp() });
      } else {
        const quantity = remaining / UNIT_SCALE;
        const originalCost = purchase.originalPurchaseLineAmountCents ?? purchase.lineAmountCents
          ?? Math.round(Number(purchase.price || 0) * originalQuantity);
        Object.assign(changes, {
          quantity, quantityString: String(quantity), originalPurchaseLineAmountCents: originalCost,
          lineAmountCents: Math.round(originalCost * quantity / originalQuantity),
        });
      }
    }
    tx.update(ref, changes);
  }
}

const isReturnAmount = line => Number(line?.quantity) < 0 || cents(line?.price) < 0 || cents(line?.amount) < 0;

module.exports = { isReturnAmount, prepareReturns, returnCandidates, writeReturns };
