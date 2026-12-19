const { companyActor, can, documentId, fail, key } = require('./companyActor');
const { hash } = require('./billingMath');
const billing = require('./chemicalDeliveryBilling');

const MAX_LINES = 15;
const label = (value, max = 240) => String(value ?? '').trim().slice(0, max);
const productName = product => label(product.name || product.commonName || product.description || 'Chemical');
const cents = value => {
  const amount = Number(value);
  return value != null && value !== '' && Number.isSafeInteger(amount) && amount >= 0 && amount <= 10000000 ? amount : null;
};

function whole(value, min = 0) {
  if (!Number.isSafeInteger(value) || value < min || value > 10000) fail('invalid-argument', 'Enter a whole drum count.');
  return value;
}

function rows(value, max = MAX_LINES) {
  if (!Array.isArray(value) || !value.length || value.length > max) fail('invalid-argument', `Choose 1–${max} lines.`);
  return value;
}

function activeMember(member) {
  return member?.userId && member.active !== false && member.isActive !== false &&
    !['inactive', 'terminated', 'revoked', 'invited', 'pending'].includes(key(member.status || member.userStatus));
}

function createChemicalDeliveries(db, now = Date.now) {
  return async request => {
    if (!request.auth?.uid) fail('unauthenticated', 'Sign in to manage deliveries.');
    const input = request.data || {};
    const companyId = documentId(input.companyId, 'Company');
    const company = db.collection('companies').doc(companyId);
    const orders = company.collection('chemicalDeliveries');
    const requests = company.collection('chemicalDeliveryRequests');
    const stocks = company.collection('chemicalDrumStocks');
    const purchases = company.collection('purchasedItems');
    const products = company.collection('settings').doc('genericItems').collection('genericItems');

    return db.runTransaction(async tx => {
      if (!await billing.enabled(tx, db)) fail('failed-precondition', 'Chemical deliveries are disabled.');
      const actor = await companyActor(db, tx, companyId, request.auth.uid, request.auth.token, { allowPlatformAdmin: false });
      const dispatch = can(actor, '64') || can(actor, '244');
      const finance = can(actor, '404');
      const purchasing = can(actor, '104');
      const action = input.action;
      const atMs = now(), timestamp = new Date(atMs);

      if (action === 'list') {
        const assignedOnly = input.assignedOnly === true || (!dispatch && !finance && !purchasing);
        const stopId = input.stopId ? documentId(input.stopId, 'Service stop') : '';
        let stop;
        if (stopId) {
          stop = (await tx.get(company.collection('serviceStops').doc(stopId))).data();
          if (!stop || stop.otherCompany || (!dispatch && ![actor.uid, actor.user.id].filter(Boolean).includes(stop.techId))) {
            fail('permission-denied', 'This service stop is unavailable.');
          }
        }
        const query = stop ? orders.where('serviceLocationId', '==', stop.serviceLocationId) :
          assignedOnly ? orders.where('assignedUid', '==', actor.uid) : orders;
        const snapshot = await tx.get(query.orderBy('updatedAtMs', 'desc').limit(50));
        const deliveries = snapshot.docs.map(doc => doc.data()).filter(order =>
          !stop || order.customerId === stop.customerId && (order.method === 'vendor' || order.assignedUid === actor.uid || dispatch));
        if (assignedOnly || stopId) return { deliveries };
        const pending = dispatch ? await tx.get(requests.where('status', '==', 'requested').limit(100)) : null;
        const requestRows = await Promise.all((pending?.docs || []).map(async doc => {
          const value = doc.data();
          const [stock, site] = await Promise.all([
            tx.get(stocks.doc(value.stockId)), tx.get(company.collection('serviceLocations').doc(value.serviceLocationId)),
          ]);
          return { ...value, stock: stock.data() || null, siteName: site.data()?.name || site.data()?.address?.streetAddress || value.serviceLocationId };
        }));
        return { deliveries, requests: requestRows, permissions: { dispatch, finance, purchasing } };
      }

      if (['getPolicy', 'setPolicy'].includes(action)) {
        if (!finance) fail('permission-denied', 'Manage Customer Billing is required.');
        const agreementId = documentId(input.agreementId, 'Agreement');
        const agreement = (await tx.get(db.collection('salesAgreements').doc(agreementId))).data();
        if (agreement?.companyId !== companyId || key(agreement.status) !== 'accepted') fail('failed-precondition', 'Choose an accepted service agreement.');
        const ref = billing.policies(db).doc(agreementId);
        const existing = (await tx.get(ref)).data();
        const settings = (await tx.get(billing.settingsRef(company))).data();
        if (action === 'getPolicy') return { policy: existing || null, autoSend: settings?.chemicalDeliveryAutoSend === true };
        if (!['monthly', 'immediate'].includes(input.timing)) fail('invalid-argument', 'Choose when to invoice deliveries.');
        if (!Array.isArray(input.products) || input.products.length > 75) fail('invalid-argument', 'Choose up to 75 catalog products.');
        const rules = await Promise.all(input.products.map(async row => {
          const productId = documentId(row.productId, 'Product');
          if (!['included', 'usage', 'delivery'].includes(row.mode)) fail('invalid-argument', 'Choose how this chemical is billed.');
          const product = (await tx.get(products.doc(productId))).data();
          if (!product) fail('failed-precondition', 'Choose a catalog product.');
          const dosageIds = [...new Set((Array.isArray(row.dosageIds) ? row.dosageIds : []).map(value => documentId(value, 'Dosage template')))];
          if (dosageIds.length > 15 || row.mode === 'delivery' && !dosageIds.length) {
            fail('invalid-argument', 'Map each delivery-billed product to its usage dosage templates.');
          }
          if (row.mode === 'delivery') {
            const templates = company.collection('settings').doc('dosages').collection('dosages');
            for (const dosageId of dosageIds) {
              if (!(await tx.get(templates.doc(dosageId))).exists) fail('failed-precondition', 'Choose a company dosage template.');
            }
          }
          return { productId, mode: row.mode, dosageIds };
        }));
        if (new Set(rules.map(row => row.productId)).size !== rules.length) fail('invalid-argument', 'Each product can have one billing rule.');
        const policy = { companyId, agreementId, customerId: agreement.customerId, timing: input.timing, rules,
          effectiveAtMs: existing?.effectiveAtMs || atMs, updatedAtMs: atMs, updatedBy: actor.uid };
        tx.set(ref, policy);
        if (typeof input.autoSend === 'boolean') tx.set(billing.settingsRef(company), { chemicalDeliveryAutoSend: input.autoSend }, { merge: true });
        return { policy };
      }

      const commandId = documentId(input.requestId, 'Operation');
      const command = company.collection('chemicalDeliveryOperations').doc(hash([actor.uid, commandId]));
      const prior = (await tx.get(command)).data();
      const fingerprint = hash(input);
      if (prior) {
        if (prior.fingerprint !== fingerprint) fail('already-exists', 'Retry the original delivery operation.');
        return prior.result;
      }
      const saveResult = result => {
        tx.set(command, { result, fingerprint, action, actorUid: actor.uid, atMs });
        return result;
      };

      if (action === 'dispatch') {
        if (!dispatch) fail('permission-denied', 'Delivery dispatch access is required.');
        const selected = rows(input.requestIds).map(value => documentId(value, 'Delivery request'));
        if (new Set(selected).size !== selected.length) fail('invalid-argument', 'Choose each request once.');
        const pending = await Promise.all(selected.map(value => tx.get(requests.doc(value))));
        const first = pending[0].data();
        if (!first || pending.some(doc => {
          const value = doc.data();
          return !value || value.status !== 'requested' || value.serviceLocationId !== first.serviceLocationId || value.customerId !== first.customerId;
        })) fail('failed-precondition', 'Choose open requests for one service location.');
        const site = (await tx.get(company.collection('serviceLocations').doc(first.serviceLocationId))).data();
        if (!site || site.customerId !== first.customerId) fail('failed-precondition', 'The delivery location changed.');
        const method = input.method;
        if (!['vendor', 'crew'].includes(method)) fail('invalid-argument', 'Choose vendor or company crew.');
        const date = label(input.expectedDate, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) {
          fail('invalid-argument', 'Choose a valid expected date.');
        }
        let vendorId = '', vendorName = '', assignedUid = '', assignedName = '', stopId = '';
        if (method === 'vendor') {
          vendorId = documentId(input.vendorId, 'Vendor');
          const vendor = (await tx.get(company.collection('associatedBusinesses').doc(vendorId))).data();
          if (!vendor) fail('failed-precondition', 'Choose a company vendor.');
          vendorName = label(vendor.name || vendor.businessName || vendor.companyName || 'Vendor');
        } else {
          const techId = documentId(input.techId, 'Crew member');
          const member = (await tx.get(company.collection('companyUsers').doc(techId))).data();
          if (!activeMember(member)) fail('failed-precondition', 'Choose an active crew member.');
          assignedUid = member.userId;
          assignedName = label(member.userName || [member.firstName, member.lastName].filter(Boolean).join(' '));
          if (input.stopId) {
            stopId = documentId(input.stopId, 'Service stop');
            const stop = (await tx.get(company.collection('serviceStops').doc(stopId))).data();
            if (!stop || stop.otherCompany || stop.serviceLocationId !== first.serviceLocationId || stop.customerId !== first.customerId ||
              ![assignedUid, techId].includes(stop.techId) || ['finished', 'skipped', 'cancelled', 'canceled'].includes(key(stop.operationStatus))) {
              fail('failed-precondition', 'Choose an open service stop assigned to this crew member at this site.');
            }
          }
        }
        const lines = await Promise.all(pending.map(async snap => {
          const row = snap.data();
          const stock = (await tx.get(stocks.doc(row.stockId))).data();
          if (!stock || stock.openRequestId !== snap.id || stock.serviceLocationId !== first.serviceLocationId) {
            fail('failed-precondition', 'The requested stock has changed.');
          }
          const product = (await tx.get(products.doc(stock.productId))).data();
          if (!product || product.active === false || product.archived || product.mergedIntoProductId || product.availableForDelivery === false) {
            fail('failed-precondition', 'The product must be available for delivery in the catalog.');
          }
          const baseline = cents(product.defaultCostCents ?? product.cost ?? product.rate);
          return { stockId: row.stockId, productId: stock.productId, name: productName(product), capacity: stock.capacity,
            requested: whole(row.quantity, 1), received: 0, emptyPickedUp: 0, expectedUnitCostCents: baseline, requestId: snap.id };
        }));
        const orderId = command.id;
        const order = { id: orderId, customerId: first.customerId, serviceLocationId: first.serviceLocationId,
          siteName: site.name || site.address?.streetAddress || first.serviceLocationId, method, vendorId, vendorName,
          assignedUid, assignedName, stopId, expectedDate: date, vendorOrderReference: label(input.vendorOrderReference),
          status: 'dispatched', lines, drops: [], revision: 1, updatedAtMs: atMs, createdBy: actor.uid };
        tx.set(orders.doc(orderId), order);
        pending.forEach(doc => tx.set(doc.ref, { orderId, status: 'dispatched' }, { merge: true }));
        return saveResult({ orderId });
      }

      const orderId = documentId(input.orderId, 'Delivery');
      const orderRef = orders.doc(orderId);
      const order = (await tx.get(orderRef)).data();
      if (!order) fail('not-found', 'Delivery not found.');
      if (action === 'receive') {
        const stopId = input.stopId ? documentId(input.stopId, 'Service stop') : '';
        const stop = stopId && (await tx.get(company.collection('serviceStops').doc(stopId))).data();
        const visitAccess = stop && !stop.otherCompany && stop.customerId === order.customerId && stop.serviceLocationId === order.serviceLocationId &&
          [actor.uid, actor.user.id].filter(Boolean).includes(stop.techId);
        if (!dispatch && !(order.method === 'crew' && order.assignedUid === actor.uid) && !(order.method === 'vendor' && visitAccess)) {
          fail('permission-denied', 'This delivery is outside your assignment.');
        }
        const date = label(input.deliveredDate, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) {
          fail('invalid-argument', 'Choose the actual delivery date.');
        }
        const reference = label(input.dropReference, 100);
        if (!reference) fail('invalid-argument', 'Enter the drop reference so the office and crew can identify the same drop.');
        const dropId = hash([companyId, orderId, reference.toLowerCase()]);
        const dropRef = orderRef.collection('drops').doc(dropId);
        const oldDrop = (await tx.get(dropRef)).data();
        const incoming = rows(input.lines).map(row => ({
          stockId: documentId(row.stockId, 'Stock'), quantity: whole(row.quantity), empties: whole(row.empties),
        })).filter(row => row.quantity || row.empties);
        if (!incoming.length || new Set(incoming.map(row => row.stockId)).size !== incoming.length) {
          fail('invalid-argument', 'Enter received quantities or empty pickups for each stock once.');
        }
        const countsHash = hash([...incoming].sort((a, b) => a.stockId.localeCompare(b.stockId)));
        if (oldDrop) {
          if (oldDrop.countsHash === countsHash && oldDrop.deliveredDate === date) return saveResult({ orderId, dropId });
          fail('already-exists', 'This drop was recorded with different quantities or date. Review it before adjusting stock.');
        }
        if (order.revision !== input.revision || order.status === 'received' || order.drops.length >= 30) {
          fail('aborted', 'The delivery changed. Refresh before recording another drop.');
        }
        const deliveryLines = await Promise.all(incoming.map(async value => {
          const line = order.lines.find(row => row.stockId === value.stockId);
          if (!line || line.received + value.quantity > line.requested) fail('failed-precondition', 'The delivered quantity exceeds the open order.');
          const stock = (await tx.get(stocks.doc(value.stockId))).data();
          const product = (await tx.get(products.doc(line.productId))).data();
          if (!stock || stock.serviceLocationId !== order.serviceLocationId || stock.empty < value.empties) {
            fail('failed-precondition', 'Verify the current empty-drum count before confirming.');
          }
          if (!product) fail('failed-precondition', 'The delivered product is unavailable.');
          return { ...line, ...value, stock, unitPriceCents: cents(product.sellPrice ?? product.billingRate ?? product.defaultSellPrice) };
        }));
        const found = await tx.get(billing.policies(db).where('companyId', '==', companyId).where('customerId', '==', order.customerId).limit(26));
        if (found.size > 25) fail('failed-precondition', 'Review the chemical billing agreements for this customer.');
        const matches = [];
        for (const item of found.docs) {
          const policy = item.data();
          const agreement = (await tx.get(db.collection('salesAgreements').doc(item.id))).data();
          if (agreement?.companyId === companyId && agreement.customerId === order.customerId && key(agreement.status) === 'accepted' &&
            billing.coveredSite(agreement, order.serviceLocationId)) matches.push({ policy, agreement });
        }
        if (matches.length > 1) fail('failed-precondition', 'More than one chemical billing agreement covers this site.');
        const match = matches[0];
        const billable = deliveryLines.filter(line => line.quantity && match?.policy.rules.some(rule => rule.productId === line.productId && rule.mode === 'delivery'));
        let planId = '', invoice, charge;
        const ids = deliveryLines.map(line => ({ stockId: line.stockId, name: line.name, productId: line.productId, capacity: line.capacity,
          quantity: line.quantity, empties: line.empties, expectedUnitCostCents: line.expectedUnitCostCents }));
        if (billable.length) {
          if (billable.some(line => !line.unitPriceCents)) fail('failed-precondition', 'Set a selling price for each billable product.');
          if (match.policy.timing === 'monthly') {
            planId = documentId(match.agreement.billingSubscriptionId, 'Regular billing plan');
            const plan = (await tx.get(db.collection('salesBillingSubscriptions').doc(planId))).data();
            if (!plan || plan.companyId !== companyId || plan.customerId !== order.customerId || plan.agreementId !== match.policy.agreementId ||
              (plan.currency || 'usd') !== 'usd') fail('failed-precondition', 'Confirm the site’s regular billing plan before receiving.');
          }
          charge = {
            id: dropId, orderId, companyId, customerId: order.customerId, serviceLocationId: order.serviceLocationId,
            confirmedAtMs: atMs, agreementId: match.policy.agreementId, timing: match.policy.timing, billingSubscriptionId: planId,
            costStatus: order.method === 'vendor' ? 'awaitingReceipt' : 'verified', invoiceId: '',
            lines: billable.map(line => ({ stockId: line.stockId, name: line.name, productId: line.productId, capacity: line.capacity,
              quantity: line.quantity, unitPriceCents: line.unitPriceCents })),
          };
          if (charge.timing === 'immediate') {
            invoice = await billing.invoiceForSeparateDelivery(db, tx, company, actor.company, charge);
            charge.invoiceId = invoice.fields.id;
          }
        }
        const drops = [...order.drops, { id: dropId, reference, deliveredDate: date,
          costStatus: order.method === 'vendor' ? 'awaitingReceipt' : 'verified', invoiceId: charge?.invoiceId || '',
          lines: ids.filter(line => line.quantity).map(line => ({ stockId: line.stockId, quantity: line.quantity, name: line.name })) }];
        const updatedLines = order.lines.map(line => {
          const received = deliveryLines.find(value => value.stockId === line.stockId);
          if (!received) return line;
          return { ...line, received: line.received + received.quantity, emptyPickedUp: line.emptyPickedUp + received.empties };
        });
        for (const line of deliveryLines) {
          const completed = updatedLines.find(row => row.stockId === line.stockId).received === line.requested;
          const stockRef = stocks.doc(line.stockId);
          tx.set(stockRef, {
            full: line.stock.full + line.quantity, empty: line.stock.empty - line.empties, revision: line.stock.revision + 1,
            ...(completed && line.stock.openRequestId === line.requestId ? { openRequestId: '' } : {}),
          }, { merge: true });
          if (completed) {
            tx.set(requests.doc(line.requestId), { status: 'received', closedAtMs: atMs }, { merge: true });
            tx.set(company.collection('alerts').doc(`chemical_delivery_${line.requestId}`), { status: 'archived', read: true }, { merge: true });
          }
          tx.set(stockRef.collection('history').doc(dropId), { action: 'delivery', orderId, atMs, quantity: line.quantity, empties: line.empties, recordedBy: actor.name });
        }
        tx.set(dropRef, { id: dropId, deliveredDate: date, reference, countsHash, lines: ids, matched: {}, confirmedAtMs: atMs, confirmedBy: actor.uid });
        tx.set(orderRef, { lines: updatedLines, drops, status: updatedLines.every(line => line.received === line.requested) ? 'received' : 'partial',
          revision: order.revision + 1, updatedAtMs: atMs }, { merge: true });
        if (charge) tx.set(billing.charges(db).doc(dropId), charge);
        if (invoice) {
          tx.set(db.collection('salesInvoices').doc(invoice.fields.id), invoice.fields);
          require('./chemicalInvoiceReview').reviewAlert(db, tx, invoice.fields.id, companyId, invoice.fields.chemicalInvoiceReview, timestamp);
          if (invoice.autoSend && !billing.pendingCost(charge)) billing.queueDeliveryEmail(db, tx, invoice.fields, timestamp);
        }
        return saveResult({ orderId, dropId });
      }

      if (!['matchReceipt', 'reviewCost'].includes(action)) fail('invalid-argument', 'Choose a delivery action.');
      if (action === 'matchReceipt' ? !purchasing : !finance) fail('permission-denied', 'The required office permission is missing.');
      const dropId = documentId(input.dropId, 'Drop');
      const dropRef = orderRef.collection('drops').doc(dropId);
      const drop = (await tx.get(dropRef)).data();
      if (!drop || order.method !== 'vendor') fail('failed-precondition', 'Choose a vendor drop.');
      const chargeRef = billing.charges(db).doc(dropId);
      const charge = (await tx.get(chargeRef)).data();
      const invoiceRef = charge?.invoiceId ? db.collection('salesInvoices').doc(charge.invoiceId) : null;
      const invoice = invoiceRef && (await tx.get(invoiceRef)).data();
      const settings = (await tx.get(billing.settingsRef(company))).data();
      let matched = drop.matched || {}, costStatus;
      if (action === 'matchReceipt') {
        const stockId = documentId(input.stockId, 'Stock');
        const line = drop.lines.find(row => row.stockId === stockId && row.quantity);
        const purchaseId = documentId(input.purchasedItemId, 'Purchased item');
        const purchaseRef = purchases.doc(purchaseId);
        const purchase = (await tx.get(purchaseRef)).data();
        if (!line || !purchase || purchase.returned || purchase.invoiced || purchase.invoiceId || purchase.salesInvoiceId || purchase.jobId || purchase.workOrderId ||
          purchase.shoppingListItemId || purchase.assignedToJob || purchase.customerId && purchase.customerId !== order.customerId ||
          purchase.chemicalDeliveryDropId && (purchase.chemicalDeliveryDropId !== dropId || purchase.chemicalDeliveryStockId !== stockId)) {
          fail('failed-precondition', 'Choose an unbilled purchased item for this delivered product.');
        }
        if (matched[stockId] && matched[stockId].purchaseId !== purchaseId) fail('already-exists', 'This delivery line already has a matched receipt.');
        if (matched[stockId]) return saveResult({ orderId, dropId, costStatus: drop.costStatus });
        const receiptId = documentId(purchase.receiptId, 'Receipt');
        const receipt = (await tx.get(company.collection('receipts').doc(receiptId))).data();
        const vendorId = purchase.venderId || purchase.vendorId || receipt?.venderId || receipt?.vendorId;
        let productId = purchase.productId || purchase.genericItemId;
        if (!productId && purchase.itemId) {
          const item = (await tx.get(company.collection('settings').doc('dataBase').collection('dataBase').doc(documentId(purchase.itemId, 'Vendor item')))).data();
          productId = item?.genericItemId || item?.productId;
        }
        if (!receipt || vendorId !== order.vendorId || productId !== line.productId || Number(purchase.quantityString ?? purchase.quantity) !== line.quantity ||
          key(purchase.currency || receipt.currency || 'usd') !== 'usd' || cents(purchase.price) === null) {
          fail('failed-precondition', 'Match the vendor, product, delivered quantity, and unit cost on the receipt.');
        }
        matched = { ...matched, [stockId]: { purchaseId, receiptId, actualUnitCostCents: cents(purchase.price),
          expectedUnitCostCents: line.expectedUnitCostCents } };
        tx.set(purchaseRef, { chemicalDeliveryDropId: dropId, chemicalDeliveryStockId: stockId,
          chemicalDeliveryOrderId: orderId, billingOwner: 'chemicalDelivery', billable: false, customerId: order.customerId }, { merge: true });
      }
      const priced = drop.lines.filter(line => line.quantity);
      const missing = priced.some(line => !matched[line.stockId]);
      const changed = priced.some(line => matched[line.stockId] &&
        matched[line.stockId].expectedUnitCostCents !== matched[line.stockId].actualUnitCostCents);
      costStatus = missing ? 'awaitingReceipt' : changed ? 'costChanged' : 'verified';
      const alertRef = company.collection('alerts').doc(`chemical_cost_${dropId}`);
      if (action === 'reviewCost') {
        const reason = label(input.reason);
        if (missing || !changed || !reason) fail('failed-precondition', 'Match the receipt and record a reason to release the changed cost.');
        costStatus = 'approved';
        tx.set(dropRef, { review: { reason, atMs, actorUid: actor.uid } }, { merge: true });
      } else if (drop.costStatus === 'approved') {
        costStatus = 'approved';
      }
      tx.set(dropRef, { matched, costStatus, updatedAtMs: atMs }, { merge: true });
      tx.set(orderRef, { drops: order.drops.map(value => value.id === dropId ? { ...value, costStatus,
        invoiceId: charge?.invoiceId || '', lines: priced.map(line => ({ stockId: line.stockId, quantity: line.quantity, name: line.name, match: matched[line.stockId] || null })) } : value),
        updatedAtMs: atMs }, { merge: true });
      if (charge) tx.set(chargeRef, { costStatus, matched }, { merge: true });
      if (changed && costStatus !== 'approved') {
        const title = 'Chemical delivery cost changed';
        const message = `Review vendor costs for delivery ${drop.reference} at ${order.siteName}.`;
        tx.set(alertRef, { companyId, customerId: order.customerId || '', source: 'chemicalDelivery', sourceId: dropId, title, name: title, message, description: message,
          read: false, status: 'unread', managementOnly: true, route: '/company/chemical-deliveries', createdAt: timestamp }, { merge: true });
      } else if (action === 'reviewCost') {
        tx.set(alertRef, { status: 'archived', read: true }, { merge: true });
      }
      if (invoiceRef && invoice && key(invoice.status) === 'draft') {
        const holds = (invoice.chemicalDeliveryHoldIds || []).filter(value => value !== dropId);
        if (['awaitingReceipt', 'costChanged'].includes(costStatus)) holds.push(dropId);
        tx.set(invoiceRef, { chemicalDeliveryHoldIds: holds, updatedAt: timestamp }, { merge: true });
        if (!holds.length && charge.timing === 'immediate' && costStatus === 'verified' && settings?.chemicalDeliveryAutoSend === true) {
          billing.queueDeliveryEmail(db, tx, invoice, timestamp);
        }
      }
      return saveResult({ orderId, dropId, costStatus });
    });
  };
}

module.exports = { createChemicalDeliveries };
