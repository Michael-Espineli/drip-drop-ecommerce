const { fail } = require('./companyActor');
const { hash, id, invoiceSubscription } = require('./billingMath');
const chemicalReview = require('./chemicalInvoiceReview');

const FLAG = 'feature_flag_022';
const enabled = async (reader, db) => (await reader.get(db.collection('featureFlags').doc(FLAG))).data()?.enabled === true;
const policies = db => db.collection('chemicalDeliveryPolicies');
const charges = db => db.collection('chemicalDeliveryCharges');
const settingsRef = company => company.collection('settings').doc('companyWide');
const pendingCost = charge => ['awaitingReceipt', 'costChanged'].includes(charge.costStatus);
const linesFor = charge => charge.lines.map(line => ({
  id: 'delivery_' + hash([charge.id, line.stockId]),
  name: line.name, description: `${line.capacity} gal · chemical delivery`,
  type: 'material', quantity: line.quantity, unitAmountCents: line.unitPriceCents,
  totalAmountCents: line.quantity * line.unitPriceCents, taxable: false,
  sourceType: 'chemicalDelivery', sourceId: charge.id,
}));
const coveredSite = (agreement, site) =>
  agreement.serviceLocationId === site || agreement.serviceLocationIds?.includes(site);
const invoicePatch = (ids, holds) => ({
  chemicalDeliveryChargeIds: ids,
  chemicalDeliveryHoldIds: holds,
});
const assertDeliveryReady = invoice => {
  if (invoice.chemicalDeliveryPreparing || invoice.chemicalDeliveryHoldIds?.length) {
    fail('failed-precondition', 'Resolve the chemical delivery cost review before issuing or collecting this invoice.');
  }
};

async function readManualDeliveries(db, tx, plan, cutoff) {
  if (!plan.id || !await enabled(tx, db)) return [];
  const matches = await tx.get(charges(db).where('billingSubscriptionId', '==', plan.id).limit(151));
  if (matches.size > 150) fail('failed-precondition', 'Review the delivery billing queue for this plan.');
  return eligibleCharges(matches, plan, cutoff);
}

function eligibleCharges(matches, plan, cutoff, existingInvoiceId = '') {
  return matches.docs.filter(snap => {
    const charge = snap.data();
    return charge.companyId === plan.companyId && charge.customerId === plan.customerId &&
      charge.agreementId === plan.agreementId && charge.timing === 'monthly' &&
      charge.confirmedAtMs <= cutoff && (!charge.invoiceId || charge.invoiceId === existingInvoiceId);
  });
}

function claimManualDeliveries(tx, rows, invoiceId) {
  rows.forEach(row => tx.set(row.ref, { invoiceId, billingSubscriptionId: '',
    originalBillingSubscriptionId: row.data().billingSubscriptionId }, { merge: true }));
}

async function invoiceForSeparateDelivery(db, tx, company, companyData, charge) {
  const customer = (await tx.get(company.collection('customers').doc(charge.customerId))).data();
  const settings = (await tx.get(settingsRef(company))).data();
  if (!customer) fail('failed-precondition', 'The delivery customer is unavailable.');
  const invoiceId = `si_delivery_${charge.id}`;
  const timestamp = new Date(charge.confirmedAtMs);
  const email = customer.billingEmail || customer.email || '';
  const lineItems = linesFor(charge);
  const total = lineItems.reduce((sum, row) => sum + row.totalAmountCents, 0);
  const reviewPolicy = (await tx.get(chemicalReview.policies(db).doc(company.id))).data();
  const agreement = reviewPolicy && charge.agreementId ? (await tx.get(db.collection('salesAgreements').doc(charge.agreementId))).data() : null;
  const review = chemicalReview.makeReview({ policy: reviewPolicy, baseCents: Number(agreement?.totalAmountCents || 0),
    extraCents: total, totalCents: total, issues: pendingCost(charge) ? ['deliveryCost'] : [] });
  const autoSend = !review && settings?.chemicalDeliveryAutoSend === true;
  return {
    autoSend,
    fields: {
      id: invoiceId, companyId: company.id, companyName: companyData.name || companyData.companyName || '',
      customerId: charge.customerId, customerUserId: customer.customerUserId || null,
      customerName: customer.displayName || [customer.firstName, customer.lastName].filter(Boolean).join(' ') || 'Customer',
      email, customerEmail: email, billingEmail: email, relationshipId: customer.relationshipId || '',
      customerCompanyRelationshipId: customer.customerCompanyRelationshipId || '',
      agreementId: charge.agreementId, serviceLocationIds: [charge.serviceLocationId],
      stripeConnectedAccountId: companyData.stripeConnectedAccountId || companyData.stripeConnectAccountId || '',
      sourceType: 'chemicalDelivery', sourceId: charge.id, billingScope: 'chemicalDelivery',
      type: 'oneTime', status: 'draft', currency: 'usd', deliveryMethod: 'email',
      invoiceNumber: `DEL-${charge.id.slice(0, 12).toUpperCase()}`, lineItems,
      subtotalAmountCents: total, totalAmountCents: total, amountDueCents: total, amountPaidCents: 0,
      discountAmountCents: 0, taxAmountCents: 0, writeOffAmountCents: 0,
      dueDate: new Date(charge.confirmedAtMs + 14 * 86400000), createdAt: timestamp, updatedAt: timestamp,
      ...(review ? { chemicalInvoiceReview: review, chemicalCustomerPaymentRequired: true } : {}),
      ...invoicePatch([charge.id], pendingCost(charge) ? [charge.id] : []),
    },
  };
}

function queueDeliveryEmail(db, tx, invoice, timestamp) {
  if (invoice.chemicalInvoiceReview) return;
  tx.set(db.collection('billingEmailQueue').doc(invoice.id), {
    companyId: invoice.companyId, invoiceId: invoice.id, source: 'chemicalDelivery',
    status: 'pending', createdAt: timestamp,
  }, { merge: true });
}

async function processDeliveryEmail(db, queueId, sendEmail) {
  const queue = db.collection('billingEmailQueue').doc(queueId);
  const claim = await db.runTransaction(async tx => {
    const task = (await tx.get(queue)).data();
    if (task?.source !== 'chemicalDelivery' || task.status !== 'pending') return null;
    const invoiceRef = db.collection('salesInvoices').doc(task.invoiceId);
    const invoice = (await tx.get(invoiceRef)).data();
    if (!invoice || invoice.companyId !== task.companyId || invoice.chemicalDeliveryHoldIds?.length ||
        invoice.chemicalDeliveryPreparing || invoice.sentAt || !['draft', 'open'].includes(invoice.status)) return null;
    if (!await enabled(tx, db)) return null;
    tx.set(queue, { status: 'sending', startedAt: new Date() }, { merge: true });
    return task;
  });
  if (!claim) return;
  try {
    await sendEmail({ companyId: claim.companyId, invoiceId: claim.invoiceId });
    await queue.set({ status: 'sent', completedAt: new Date() }, { merge: true });
  } catch (error) {
    await queue.set({ status: 'reviewRequired', error: String(error.message).slice(0, 500) }, { merge: true });
  }
}

async function applyStripeDeliveryCharges(db, stripe, event) {
  const { account, data: { object: eventInvoice } } = event;
  const subscriptionId = invoiceSubscription(eventInvoice);
  if (!subscriptionId || !['subscription_cycle', 'subscription_create'].includes(eventInvoice.billing_reason)) return;
  if (!await enabled({ get: ref => ref.get() }, db)) return;
  const subscriptions = await db.collection('salesBillingSubscriptions').where('stripeSubscriptionId', '==', subscriptionId).limit(2).get();
  if (subscriptions.size !== 1) return;
  const planRef = subscriptions.docs[0].ref;
  const plan = { ...subscriptions.docs[0].data(), id: planRef.id };
  if (plan.stripeConnectedAccountId !== account || plan.stripeCustomerId !== id(eventInvoice.customer)) return;
  const invoiceId = `sinv_${eventInvoice.id}`;
  const invoiceRef = db.collection('salesInvoices').doc(invoiceId);
  const batchRef = db.collection('chemicalDeliveryStripeBatches').doc(hash([account, eventInvoice.id]));
  const existingBatch = (await batchRef.get()).data();
  if (existingBatch?.complete) return;
  const queries = await charges(db).where('billingSubscriptionId', '==', plan.id).limit(151).get();
  if (queries.size > 150) fail('failed-precondition', 'Review the delivery billing queue for this plan.');
  const rows = eligibleCharges(queries, plan, Number(eventInvoice.created) * 1000 + 999, invoiceId);
  if (!rows.length && !existingBatch) return;

  const options = { stripeAccount: account };
  const invoice = await stripe.invoices.retrieve(eventInvoice.id, {}, options);
  if (invoice.status !== 'draft') {
    if (rows.some(row => !row.data().stripeDeliveryItemsAttached)) {
      fail('failed-precondition', 'The regular invoice was issued before its chemical delivery charges could be attached.');
    }
    if (existingBatch?.attached) await batchRef.set({ complete: true }, { merge: true });
    return;
  }
  const batch = await db.runTransaction(async tx => {
    const saved = (await tx.get(batchRef)).data();
    const current = (await tx.get(invoiceRef)).data();
    if (current?.companyId && current.companyId !== plan.companyId) fail('permission-denied', 'The invoice company changed.');
    if (saved) return saved;
    const snapshots = await Promise.all(rows.map(row => tx.get(row.ref)));
    const reviewPolicy = (await tx.get(chemicalReview.policies(db).doc(plan.companyId))).data();
    const claimed = snapshots.filter(row => row.exists && (!row.data().invoiceId || row.data().invoiceId === invoiceId));
    const savedBatch = {
      companyId: plan.companyId, ids: claimed.map(row => row.id),
      resumeAutoAdvance: !reviewPolicy && (saved?.resumeAutoAdvance ?? (invoice.auto_advance === true)),
      ...(reviewPolicy ? { reviewPolicy } : {}),
    };
    tx.set(batchRef, savedBatch, { merge: true });
    claimed.forEach(row => tx.set(row.ref, { invoiceId }, { merge: true }));
    tx.set(invoiceRef, {
      id: invoiceId, companyId: plan.companyId, customerId: plan.customerId, status: 'draft',
      stripeInvoiceId: invoice.id, stripeConnectedAccountId: account,
      chemicalDeliveryPreparing: true, chemicalCustomerPaymentRequired: true,
      ...invoicePatch(savedBatch.ids, claimed.filter(row => pendingCost(row.data())).map(row => row.id)),
    }, { merge: true });
    return savedBatch;
  });
  if (batch.complete || !batch.ids.length) return;
  if (batch.attached) return { batchRef, invoiceRef, invoice, plan, options };
  const terms = { net7: 7, net15: 15, net30: 30 };
  await stripe.invoices.update(invoice.id, { auto_advance: false, collection_method: 'send_invoice',
    days_until_due: terms[plan.paymentTerms] || 0 }, { ...options, idempotencyKey: `delivery-pause-${invoice.id}` });
  const snapshots = await Promise.all(batch.ids.map(chargeId => charges(db).doc(chargeId).get()));
  const existingLineIds = new Set();
  let cursor;
  do {
    const page = await stripe.invoiceItems.list({ invoice: invoice.id, limit: 100, ...(cursor ? { starting_after: cursor } : {}) }, options);
    for (const item of page.data) {
      const lineId = item.metadata?.chemicalDeliveryLineId;
      if (lineId && existingLineIds.has(lineId)) fail('failed-precondition', 'Stripe lists duplicate delivery charges.');
      if (lineId) existingLineIds.add(lineId);
    }
    cursor = page.has_more ? page.data.at(-1)?.id : null;
  } while (cursor);
  for (const row of snapshots) {
    for (const line of linesFor(row.data())) {
      if (existingLineIds.has(line.id)) continue;
      await stripe.invoiceItems.create({
        invoice: invoice.id, customer: plan.stripeCustomerId, currency: 'usd', amount: line.totalAmountCents,
        description: `${line.name} × ${line.quantity}`, discountable: false, tax_behavior: 'inclusive',
        metadata: { chemicalDeliveryLineId: line.id, chemicalDeliveryChargeId: row.id },
      }, { ...options, idempotencyKey: line.id });
    }
  }
  await db.runTransaction(async tx => {
    const fresh = await Promise.all(batch.ids.map(chargeId => tx.get(charges(db).doc(chargeId))));
    const holds = fresh.filter(row => pendingCost(row.data())).map(row => row.id);
    tx.set(invoiceRef, invoicePatch(batch.ids, holds), { merge: true });
    fresh.forEach(row => tx.set(row.ref, { stripeDeliveryItemsAttached: true, billingSubscriptionId: '',
      originalBillingSubscriptionId: plan.id }, { merge: true }));
    tx.set(batchRef, { attached: true, holds }, { merge: true });
  });
  return { batchRef, invoiceRef, invoice, plan, options };
}

async function finishStripeDeliveryCharges(db, stripe, context) {
  if (!context) return;
  const { batchRef, invoiceRef, invoice, options } = context;
  const advance = await db.runTransaction(async tx => {
    const current = (await tx.get(invoiceRef)).data();
    const batch = (await tx.get(batchRef)).data();
    if (!batch?.attached || batch.complete) return false;
    const usage = (await tx.get(db.collection('recurringChemicalInvoiceBatches').doc(hash([options.stripeAccount, invoice.id])))).data();
    tx.set(invoiceRef, { chemicalDeliveryPreparing: false }, { merge: true });
    return !usage?.reviewPolicy && !current.chemicalDeliveryHoldIds?.length && batch.resumeAutoAdvance;
  });
  if (advance) {
    await stripe.invoices.update(invoice.id, { auto_advance: true }, { ...options, idempotencyKey: `delivery-resume-${invoice.id}` });
  }
  await batchRef.set({ complete: true }, { merge: true });
}

module.exports = {
  enabled, policies, charges, settingsRef, pendingCost, linesFor, coveredSite, invoicePatch,
  assertDeliveryReady, readManualDeliveries, claimManualDeliveries, invoiceForSeparateDelivery,
  queueDeliveryEmail, processDeliveryEmail, applyStripeDeliveryCharges, finishStripeDeliveryCharges,
};
