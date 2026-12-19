const { companyActor, can, documentId, fail } = require('./companyActor');
const { billingActor } = require('./billingAccess');
const { hash, key, money, pricing } = require('./billingMath');
const { isTaskChargeLine } = require('./jobScopePricing');

const jobPricingRef = jobRef => jobRef.collection('customerPricing').doc('current');
const managedJobEstimate = agreement => agreement?.managedJobEstimate === true;
const emailKey = value => String(value || '').trim().toLowerCase();
const canConfigure = (job, state) => !job.otherCompany && !job.salesInvoiceId && !job.salesAgreementId && !job.salesEstimateAgreementId &&
  !job.laborContractIds?.length &&
  !job.dateEstimateAccepted && !state.accepted && !state.pending && ['', 'draft'].includes(key(job.billingStatus));
const activeVisit = stop => !['skipped', 'canceled', 'cancelled'].includes(key(stop.operationStatus));
const finishedVisit = stop => activeVisit(stop) &&
  (['finished', 'completed'].includes(key(stop.operationStatus)) || Boolean(stop.finishedAt || stop.completedAt));
const rowId = value => typeof value === 'string' ? value : value?.id || '';
const productLine = line => ['material', 'product'].includes(key(line.type || line.salesItemType));
const partId = line => line.shoppingListItemId || line.metadata?.shoppingListItemId || line.id;
const formatMoney = cents => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);

function jobPricingTerms(config = {}) {
  if (config.mode === 'fixed') return { mode: 'fixed', hourlyRateCents: null, capCents: null };
  if (config.mode !== 'updating') fail('invalid-argument', 'Choose fixed price or updating estimate.');
  const hourlyRateCents = money(config.hourlyRateCents, 'Hourly rate');
  const capCents = config.capCents == null ? null : money(config.capCents, 'Not-to-exceed amount');
  if (!hourlyRateCents || capCents === 0) fail('invalid-argument', 'Enter a positive hourly rate and, if used, a positive cap.');
  return { mode: 'updating', hourlyRateCents, capCents };
}

function originalPricing(job) {
  const saved = Array.isArray(job.estimateLineItems) ? job.estimateLineItems : [];
  if (saved.some(isTaskChargeLine)) fail('failed-precondition', 'Replace legacy task charges with priced services or products before sending.');
  const total = Number(job.estimateTotalCents ?? job.rate ?? 0);
  const tax = Number(job.estimateTaxAmountCents ?? 0);
  const discount = Number(job.estimateDiscountCents ?? 0);
  return pricing({
    lineItems: saved.length ? saved : [{ id: 'job-price', type: 'Service', name: 'Job estimate', quantity: 1,
      unitAmountCents: total + discount - tax }],
    amountCents: total, discountAmountCents: discount, taxAmountCents: tax, currency: 'usd',
  }, { allowZero: true });
}

function jobEstimateTokenMatches(agreement, token) {
  if (!token) return false;
  return managedJobEstimate(agreement)
    ? agreement.emailDelivery?.reviewAccessTokenHash === hash(token)
    : agreement.emailDelivery?.reviewAccessToken === token;
}

async function actualPricing(db, tx, company, jobId, snapshot) {
  const [visits, materials, approvals] = await Promise.all([
    tx.get(company.collection('serviceStops').where('jobId', '==', jobId)),
    tx.get(company.collection('shoppingList').where('jobId', '==', jobId)),
    tx.get(db.collection('customerPartApprovals').where('companyId', '==', company.path.split('/').at(-1)).where('jobId', '==', jobId)),
  ]);
  const lines = [];
  const unconfirmed = [];
  const quotedLabor = snapshot.original.lines.filter(line => !productLine(line));
  const laborTaxable = quotedLabor.length > 0 && quotedLabor.every(line => line.taxable === true);
  const minutesByVisit = snapshot.billableMinutes || {};
  for (const doc of visits.docs) {
    const visit = doc.data();
    if (!finishedVisit(visit)) continue;
    const minutes = minutesByVisit[doc.id];
    if (minutes == null) {
      unconfirmed.push(visit.internalId || doc.id);
      continue;
    }
    if (!minutes) continue;
    lines.push({ id: 'visit_' + doc.id, sourceId: doc.id, sourceType: 'serviceStop', type: 'Service',
      name: 'Labor · ' + (visit.internalId || 'Job visit'), description: minutes + ' minutes',
      quantity: minutes / 60, unitAmountCents: snapshot.hourlyRateCents, taxable: laborTaxable });
  }
  const quoted = new Map(snapshot.original.lines.filter(productLine).map(line => [partId(line), line]));
  const approved = new Map(approvals.docs.flatMap(doc => {
    const approval = doc.data(), saved = approval.approvedPricingSnapshot;
    const id = approval.shoppingListItemId || approval.shoppingItemId;
    return id && saved && ['approved', 'resolved'].includes(key(approval.approvalStatus || approval.status))
      ? [[id, { name: approval.itemName || approval.name, quantity: saved.quantity,
        unitAmountCents: saved.unitPriceCents ?? saved.plannedUnitPriceCents, taxable: saved.taxable ?? approval.taxable }]] : [];
  }));
  let unpricedParts = 0;
  for (const doc of materials.docs) {
    const item = doc.data();
    if (item.returned || item.planWorkspaceOnly || item.offlineBillingStatus ||
        item.invoiced || item.salesInvoiceId || item.invoiceId) continue;
    if (!item.installedAt && key(item.status) !== 'installed' && !(item.installedQuantity > 0)) continue;
    const quantity = Number(item.installedQuantity ?? item.quantity ?? 0);
    if (!Number.isFinite(quantity) || quantity <= 0) continue;
    const price = approved.get(doc.id) || quoted.get(doc.id);
    const unitsDiffer = item.actualUsageUnit && item.actualUsagePlannedUnit && item.actualUsageUnit !== item.actualUsagePlannedUnit;
    if (item.materialUsageOnly || item.actualUsageReviewRequired || unitsDiffer ||
        !price || !Number.isSafeInteger(price.unitAmountCents) || quantity > price.quantity) {
      unpricedParts++;
      continue;
    }
    lines.push({ id: doc.id, sourceType: 'shoppingListItem', sourceId: doc.id, shoppingListItemId: doc.id,
      type: 'Material', name: price.name || item.name || 'Installed part', quantity,
      unitAmountCents: price.unitAmountCents, taxable: price.taxable === true });
  }

  lines.sort((left, right) => left.id.localeCompare(right.id));
  for (const line of lines) line.totalAmountCents = Math.round(line.quantity * line.unitAmountCents);
  const subtotal = lines.reduce((sum, line) => sum + line.totalAmountCents, 0);
  const discount = Math.min(snapshot.original.discountAmountCents, subtotal);
  const quotedTaxable = snapshot.original.lines.filter(line => line.taxable).reduce((sum, line) => sum + line.totalAmountCents, 0);
  if (snapshot.original.taxAmountCents && !quotedTaxable) fail('failed-precondition', 'The original estimate needs a taxable price breakdown.');
  const taxable = lines.filter(line => line.taxable).reduce((sum, line) => sum + line.totalAmountCents, 0);
  const tax = quotedTaxable ? Math.round(snapshot.original.taxAmountCents * taxable / quotedTaxable) : 0;
  const amount = pricing({ lineItems: lines, amountCents: subtotal - discount + tax,
    discountAmountCents: discount, taxAmountCents: tax }, { allowZero: true });
  if (!lines.length) amount.lines = [];
  return { price: amount, unconfirmed, unpricedParts };
}

async function readPricingSummary(db, tx, company, jobRef, job, state) {
  const pendingDoc = state.pending ? await tx.get(db.collection('salesAgreements').doc(state.pending.agreementId)) : null;
  const pendingStatus = key(pendingDoc?.data()?.status);
  const terms = state.accepted || state.pending;
  let originalEstimate = terms?.original;
  if (!originalEstimate) {
    try {
      originalEstimate = originalPricing(job);
    } catch (error) {
      // An incomplete draft can still be opened and corrected from Billing.
      if (!['invalid-argument', 'failed-precondition'].includes(error.code)) throw error;
    }
  }
  const input = job.jobEstimatePricing;
  const mode = terms?.mode || input?.mode || 'fixed';
  const invoice = job.salesInvoiceId ? await tx.get(db.collection('salesInvoices').doc(job.salesInvoiceId)) : null;
  const output = {
    mode, capCents: terms?.capCents ?? input?.capCents ?? null,
    hourlyRateCents: terms?.hourlyRateCents ?? input?.hourlyRateCents ?? null,
    accepted: Boolean(state.accepted),
    originalAgreementId: job.salesEstimateAgreementId || job.salesAgreementId || (!state.accepted ? state.pending?.agreementId : '') || '',
    pendingAgreementId: state.pending?.agreementId || '', pendingStatus,
    pendingCapCents: state.pending?.capCents ?? null,
    originalTotalCents: originalEstimate?.totalAmountCents ?? Number(job.estimateTotalCents ?? job.rate ?? 0),
    ...(originalEstimate ? { originalEstimate } : {}),
    invoiceId: invoice?.exists ? invoice.id : '',
  };
  if (invoice?.exists) {
    const saved = invoice.data();
    return { ...output, totalCents: saved.totalAmountCents, lines: saved.lineItems || [],
      price: { discountAmountCents: saved.discountAmountCents || 0, taxAmountCents: saved.taxAmountCents || 0 } };
  }
  if (!state.accepted) return output;
  const result = mode === 'fixed' ? { price: terms.original, unconfirmed: [], unpricedParts: 0 }
    : await actualPricing(db, tx, company, jobRef.id, { ...terms, billableMinutes: state.billableMinutes });
  const overCap = terms.capCents != null && result.price.totalAmountCents > terms.capCents;
  const reviewed = !overCap && !result.unconfirmed.length && result.price.totalAmountCents > 0;
  const reviewHash = reviewed ? hash({ agreementId: terms.agreementId, capCents: terms.capCents, price: result.price }) : '';
  return { ...output, totalCents: result.price.totalAmountCents, lines: result.price.lines, price: result.price,
    overCap, unconfirmed: result.unconfirmed.length, unpricedParts: result.unpricedParts, reviewHash,
    agreementId: terms.agreementId };
}

async function prepareManagedJobAcceptance({ db, tx, agreement, timestamp, customerAuth, viaEmail }) {
  if (!managedJobEstimate(agreement)) return null;
  const companyId = documentId(agreement.companyId, 'Company');
  const jobRef = db.collection('companies').doc(companyId).collection('workOrders').doc(documentId(agreement.jobId, 'Job'));
  const stateRef = jobPricingRef(jobRef);
  const [jobDoc, stateDoc] = await Promise.all([tx.get(jobRef), tx.get(stateRef)]);
  const job = jobDoc.data(), pending = stateDoc.data()?.pending;
  const customerMatch = agreement.customerUserId ? customerAuth?.uid === agreement.customerUserId
    : customerAuth?.token?.email_verified === true && emailKey(customerAuth.token.email) === emailKey(agreement.email);
  if (!viaEmail && !customerMatch) fail('permission-denied', 'Only the customer can approve these job pricing terms.');
  if (!job || job.customerId !== agreement.customerId || pending?.agreementId !== agreement.id || job.salesInvoiceId ||
      !['sent', 'revised'].includes(key(agreement.status))) {
    fail('failed-precondition', 'This job estimate was replaced or is no longer available for approval.');
  }
  const materials = stateDoc.data()?.accepted ? [] : (await tx.get(db.collection('companies').doc(companyId)
    .collection('shoppingList').where('jobId', '==', jobRef.id))).docs;
  return () => {
    tx.set(stateRef, { accepted: { ...pending, acceptedAt: timestamp }, pending: null }, { merge: true });
    if (!stateDoc.data()?.accepted) {
      for (const doc of materials) {
        const material = doc.data();
        if (material.planWorkspaceOnly || material.shoppingListActive !== false || key(material.status) === 'installed') continue;
        const needsAction = ['needtopurchase', 'needtobuy'].includes(key(material.status));
        tx.set(doc.ref, { shoppingListActive: true, needsAction, ...(needsAction ? { actionDate: timestamp } : {}) }, { merge: true });
      }
      tx.set(jobRef, { billingStatus: 'Accepted', dateEstimateAccepted: timestamp,
        salesAgreementId: agreement.id, salesEstimateAgreementId: agreement.id,
        estimateAcceptedById: customerAuth?.uid || '', estimateAcceptType: 'Client',
        acceptedEstimateTotalCents: pending.original.totalAmountCents, acceptedEstimateLineItems: pending.original.lines }, { merge: true });
    }
  };
}

function createJobEstimatePricing(db, now = () => new Date()) {
  return async ({ auth, data = {} }) => {
    const companyId = documentId(data.companyId, 'Company');
    const company = db.collection('companies').doc(companyId);
    const action = data.action;
    return db.runTransaction(async tx => {
      if (['visit', 'time'].includes(action)) {
        const actor = await companyActor(db, tx, companyId, auth?.uid, auth?.token);
        const stopRef = company.collection('serviceStops').doc(documentId(data.serviceStopId, 'Visit'));
        const stop = (await tx.get(stopRef)).data();
        if (!stop) fail('not-found', 'This visit could not be found.');
        if (!can(actor, '244') && ![actor.uid, actor.user.id].filter(Boolean).includes(stop.techId || stop.userId)) {
          fail('permission-denied', 'Only the assigned technician or a visit manager can record billable time.');
        }
        const jobRef = company.collection('workOrders').doc(documentId(rowId(stop.jobId), 'Job'));
        const stateRef = jobPricingRef(jobRef);
        const [jobDoc, stateDoc] = await Promise.all([tx.get(jobRef), tx.get(stateRef)]);
        const job = jobDoc.data() || {}, state = stateDoc.data() || {};
        const mode = state.accepted?.mode || state.pending?.mode || job.jobEstimatePricing?.mode || 'fixed';
        if (action === 'visit') {
          const summary = mode === 'updating' && state.accepted ? await readPricingSummary(db, tx, company, jobRef, job, state) : {};
          return { mode, minutes: state.billableMinutes?.[stopRef.id] ?? null, accepted: Boolean(state.accepted),
            capCents: summary.capCents ?? null, remainingCents: summary.capCents == null || summary.totalCents == null ? null : Math.max(0, summary.capCents - summary.totalCents),
            overCap: summary.overCap === true, approvalPending: ['draft', 'sent', 'revised'].includes(summary.pendingStatus), atCap: summary.capCents != null && summary.totalCents >= summary.capCents };
        }
        if (mode !== 'updating' || !activeVisit(stop) || job.salesInvoiceId) {
          fail('failed-precondition', 'Billable time is available for active updating jobs before invoicing.');
        }
        if (!Number.isSafeInteger(data.minutes) || data.minutes < 0 || data.minutes > 1440) {
          fail('invalid-argument', 'Enter billable minutes between 0 and 1,440.');
        }
        tx.set(stateRef, { billableMinutes: { ...state.billableMinutes, [stopRef.id]: data.minutes } }, { merge: true });
        return { minutes: data.minutes };
      }
      const actor = await billingActor(db, tx, companyId, auth?.uid, { manage: action !== 'summary' });
      const jobId = documentId(data.jobId, 'Job');
      const jobRef = company.collection('workOrders').doc(jobId);
      const stateRef = jobPricingRef(jobRef);
      const [jobDoc, stateDoc] = await Promise.all([tx.get(jobRef), tx.get(stateRef)]);
      if (!jobDoc.exists) fail('not-found', 'Job not found.');
      const job = jobDoc.data(), state = stateDoc.data() || {};
      if (action === 'summary') return { ...await readPricingSummary(db, tx, company, jobRef, job, state),
        canManage: actor.managesBilling, canConfigure: actor.managesBilling && canConfigure(job, state) };
      if (action === 'configure') {
        if (!canConfigure(job, state)) fail('failed-precondition', 'Pricing terms can only be edited before the first approval request.');
        tx.set(jobRef, { jobEstimatePricing: jobPricingTerms(data.pricing) }, { merge: true });
        return { saved: true };
      }
      if (!['prepare', 'increaseCap'].includes(action)) fail('invalid-argument', 'Choose an estimate action.');
      if (job.salesInvoiceId || ['invoiced', 'paid', 'comped'].includes(key(job.billingStatus))) {
        fail('failed-precondition', 'This job already has a billing record.');
      }
      if (job.otherCompany) fail('failed-precondition', 'Send job estimates from the company that owns this job.');
      const original = state.accepted?.original || originalPricing(job);
      const raiseCap = action === 'increaseCap';
      const terms = raiseCap ? { mode: state.accepted?.mode, hourlyRateCents: state.accepted?.hourlyRateCents,
        capCents: money(data.capCents, 'New cap') } : jobPricingTerms(job.jobEstimatePricing || { mode: 'fixed' });
      if (raiseCap && (terms.mode !== 'updating' || state.accepted.capCents == null || terms.capCents <= state.accepted.capCents)) {
        fail('failed-precondition', 'Enter an amount above the customer-approved cap.');
      }
      if (terms.mode === 'updating' && original.taxAmountCents > 0) {
        const labor = original.lines.filter(line => !productLine(line));
        if (!original.lines.some(line => line.taxable && line.totalAmountCents > 0) ||
            labor.some(line => line.taxable) && !labor.every(line => line.taxable)) {
          fail('failed-precondition', 'Use a single tax treatment for hourly labor and confirm the taxable estimate lines before sending.');
        }
      }
      if (!raiseCap && (state.accepted || !job.jobEstimatePricing && !canConfigure(job, state))) {
        fail('failed-precondition', 'This job already has an estimate. Open the existing billing workflow.');
      }
      const [customerDoc, prior] = await Promise.all([
        tx.get(company.collection('customers').doc(documentId(job.customerId, 'Customer'))),
        state.pending ? tx.get(db.collection('salesAgreements').doc(state.pending.agreementId)) : null,
      ]);
      const customer = customerDoc.data() || {};
      const email = emailKey(customer.email || customer.billingEmail);
      if (!email || !customerDoc.exists) fail('failed-precondition', 'Add a customer email before requesting approval.');
      if (prior?.exists && ['draft', 'sent'].includes(key(prior.data().status)) &&
          state.pending.capCents === terms.capCents && state.pending.mode === terms.mode && prior.data().email === email) {
        return { agreementId: prior.id, email };
      }
      const revision = (state.requestNumber || 0) + 1;
      const agreementId = (raiseCap ? 'job_cap_' : 'job_estimate_') + hash([companyId, jobId, revision]);
      const existing = await tx.get(db.collection('salesAgreements').doc(agreementId));
      if (existing.exists) fail('failed-precondition', 'Use a new approval amount after a previous request closes.');
      const capText = terms.capCents == null ? 'There is no not-to-exceed amount.'
        : 'The total, including applicable tax, may not exceed ' + formatMoney(terms.capCents) + ' without your approval.';
      const description = terms.mode === 'fixed' ? 'Fixed job price for the scope shown.'
        : 'Updating estimate. Labor is billed at ' + formatMoney(terms.hourlyRateCents) +
          ' per billable hour, and covered parts are billed at the listed unit prices for quantities installed.';
      const scope = String(job.description || '').trim();
      const agreementTerms = [description, terms.mode === 'updating' ? capText : '', raiseCap
        ? 'This approval changes the previous limit of ' + formatMoney(state.accepted.capCents) + ' only. The rates and scope already accepted still apply.'
        : scope].filter(Boolean);
      const agreementRef = db.collection('salesAgreements').doc(agreementId);
      const timestamp = now();
      const customerName = job.customerName || [customer.firstName, customer.lastName].filter(Boolean).join(' ');
      tx.set(agreementRef, {
        id: agreementId, managedJobEstimate: true, companyId, companyName: actor.company.name || actor.company.companyName || '',
        jobId, workOrderId: jobId, sourceType: 'oneOffJob', sourceId: jobId, customerId: job.customerId,
        customerUserId: customer.customerUserId || customer.linkedCustomerUserId || customer.linkedHomeownerUserId ||
          customer.userId || customer.linkedCustomerIds?.[0] || null, customerName, email,
        serviceLocationIds: job.serviceLocationId ? [job.serviceLocationId] : [],
        status: 'draft', title: raiseCap ? 'Approve Job Limit of ' + formatMoney(terms.capCents)
          : terms.mode === 'fixed' ? 'Fixed Job Estimate' : 'Updating Job Estimate',
        description: raiseCap ? 'Approve a new job limit of ' + formatMoney(terms.capCents) + '.' : description,
        terms: agreementTerms.join('\n\n'), termsList: agreementTerms,
        lineItems: original.lines, rateAmountCents: original.totalAmountCents, totalAmountCents: original.totalAmountCents,
        subtotalAmountCents: original.subtotalAmountCents, taxAmountCents: original.taxAmountCents,
        discountAmountCents: original.discountAmountCents, rateType: 'oneTime', serviceCadence: 'oneTime', serviceCadenceCount: 1,
        currency: original.currency, paymentTerms: 'dueOnReceipt', billingProfileId: '', billingSubscriptionId: '',
        includedServices: [], excludedServices: [], createdAt: timestamp, updatedAt: timestamp, createdByUserId: actor.uid,
      });
      if (prior?.exists && ['draft', 'sent'].includes(key(prior.data().status))) {
        tx.set(prior.ref, { status: 'superseded', updatedAt: timestamp }, { merge: true });
      }
      tx.set(stateRef, { requestNumber: revision, pending: { ...terms, agreementId, original } }, { merge: true });
      if (!job.jobEstimatePricing) tx.set(jobRef, { jobEstimatePricing: terms }, { merge: true });
      return { agreementId, email };
    });
  };
}

module.exports = { createJobEstimatePricing, jobPricingRef, managedJobEstimate, jobEstimateTokenMatches,
  prepareManagedJobAcceptance, readPricingSummary };
