const { hash, key, millis } = require('./billingMath');
const { dateKey, zonedDate, addInterval } = require('./billingCalendar');
const { agreementTerms } = require('./billingAgreementTerms');
const { agreementServiceHeld, customerBillingEnabled } = require('./agreementServiceState');
const { requireBillingActor } = require('./billingAccess');
const { customerBillingResetActive } = require('./companyBillingResetState');
const { fail } = require('./companyActor');
const { isRecurringAgreement } = require('./onboardingPolicy');
const { billSeparately, chemicalTerms, hasSeparateBilling, sellPriceCents } = require('./recurringChemicalCharges');

const closedPlans = new Set(['canceled', 'cancelled', 'expired', 'superseded', 'incompleteexpired']);
const setupStatuses = new Set(['draft', 'notstarted', 'pending', 'pendingpaymentmethod', 'pendingstripe', 'incomplete']);
const paymentStatuses = new Set(['pastdue', 'unpaid', 'cancellationpending', 'paused']);
const openInvoiceStatuses = ['draft', 'open', 'sent', 'partiallyPaid', 'overdue'];
const openInvoices = new Set(openInvoiceStatuses.map(key));
const reviewPath = '/company/sales/billing-review';
const alertSource = 'monthlyBillingReview';
const reader = { get: ref => ref.get() };
const records = snapshot => snapshot.docs.map(doc => ({ ...doc.data(), id: doc.id }));
const termsFor = agreement => agreement.acceptedSnapshot?.chemicalTerms || chemicalTerms(agreement);
const sameCustomer = (plan, agreement) => Boolean(plan?.customerId && plan.customerId === agreement.customerId);
const { lineIsChemical } = require('./chemicalInvoiceReview');
const reviewMessages = {
  customerLimit: 'The full bill exceeds the customer’s automatic payment limit.',
  authorizationRevoked: 'The customer’s variable autopay authorization has ended.',
  companyReview: 'Company policy requires office approval before sending.',
  chemicalIssues: 'Review the chemical pricing, usage, or delivery costs.',
  otherCharges: 'Other variable charges require separate customer payment.',
  noticeUnconfirmed: 'Notice delivery could not be confirmed. No automatic charge is scheduled.',
  chargeNeedsReview: 'Verify the invoice amount and payment authorization.',
  paymentFailed: 'The saved payment needs customer attention.',
  paymentUnknown: 'Confirm the previous payment outcome before taking another payment.',
};
const hasRecurringTerms = (agreement, linkedPlans) => isRecurringAgreement(agreement) && Boolean(
  key(agreement.sourceType) === 'recurringservice' || agreement.billingSubscriptionId || linkedPlans?.length ||
  agreement.rateType || agreement.serviceCadence || (Array.isArray(agreement.lineItems) && agreement.lineItems.some(item =>
    key(item?.billingBehavior || item?.metadata?.billingBehavior) === 'recurring')),
);
const billingBalance = invoice => Math.max(0, Number(invoice.amountDueCents ?? (
  Number(invoice.totalAmountCents || invoice.totalCents || 0) - Number(invoice.amountPaidCents || 0) -
  Number(invoice.writeOffAmountCents || 0) - Number(invoice.creditAmountCents || 0) - Number(invoice.refundCreditCents || 0) -
  Number(invoice.stripeCreditAmountCents || 0) - Number(invoice.disputeCreditCents || 0)
)) || 0);

function monthWindow(company, now, month) {
  const timeZone = company.billingTimeZone || company.timeZone || 'UTC';
  const today = dateKey(now, timeZone);
  const current = `${today.slice(0, 4)}-${today.slice(4, 6)}`;
  const selected = month ?? current;
  if (typeof selected !== 'string' || !/^20\d{2}-(0[1-9]|1[0-2])$/.test(selected) || selected > current) {
    fail('invalid-argument', 'Choose the current billing month or an earlier month.');
  }
  const [year, monthNumber] = selected.split('-').map(Number);
  const start = zonedDate({ year, month: monthNumber, day: 1 }, timeZone);
  const end = addInterval(start, 'month', 1, timeZone);
  const prior = dateKey(start.getTime() - 1, timeZone);
  return { month: selected, current, previous: `${prior.slice(0, 4)}-${prior.slice(4, 6)}`, timeZone, start, end };
}

function reviewRecords({ company, policy, agreements, subscriptions, templates, invoices, window, now }) {
  const inCurrentMonth = window.month === window.current;
  const chemicalEnabled = policy?.enabled === true && millis(policy.enabledAt) > 0;
  const billingEnabled = customerBillingEnabled(company);
  const agreementsById = new Map(agreements.map(agreement => [agreement.id, agreement]));
  const plansByAgreement = new Map();
  for (const plan of subscriptions) {
    if (closedPlans.has(key(plan.status)) || closedPlans.has(key(plan.stripeStatus))) continue;
    if (!plansByAgreement.has(plan.agreementId)) plansByAgreement.set(plan.agreementId, []);
    plansByAgreement.get(plan.agreementId).push(plan);
  }

  let chemicalAgreementCount = 0;
  const items = [];
  if (inCurrentMonth) {
    for (const agreement of agreements) {
      const candidates = (plansByAgreement.get(agreement.id) || []).filter(plan => sameCustomer(plan, agreement));
      if (key(agreement.status) !== 'accepted' || !hasRecurringTerms(agreement, candidates) || agreementServiceHeld(agreement)) continue;
      const { endAt } = agreementTerms({}, agreement, company);
      if ((endAt && endAt <= window.start.getTime()) || millis(agreement.startDate) >= window.end.getTime()) continue;
      const terms = termsFor(agreement);
      const chemical = hasSeparateBilling(terms);
      if (chemical) chemicalAgreementCount++;
      const linked = candidates.find(plan => plan.id === agreement.billingSubscriptionId);
      const messages = [];
      if ((!candidates.length && (billingEnabled || chemicalEnabled)) || (agreement.billingSubscriptionId && !linked)) {
        messages.push(agreement.billingSubscriptionId
          ? 'Verify the linked billing subscription. It is unavailable for this agreement.'
          : 'Set up a billing subscription for this accepted agreement.');
      }
      if (candidates.length > 1) messages.push('Multiple billing subscriptions are linked. Confirm which one should bill this agreement.');
      if (endAt && endAt <= window.end.getTime()) messages.push('The agreement ends this month. Review renewal and the final bill.');
      let pricingIssue = false;
      if (chemical && chemicalEnabled) {
        const applicable = templates.filter(template => billSeparately(terms, {}, template));
        const unpriced = applicable.filter(template => !sellPriceCents(template));
        pricingIssue = !applicable.length || unpriced.length > 0;
        if (!applicable.length) messages.push('No dosage templates match the accepted chemical billing terms.');
        if (unpriced.length) {
          const names = unpriced.slice(0, 5).map(template => template.name || 'Unnamed dosage');
          messages.push(`Set a customer price for ${names.join(', ')}${unpriced.length > names.length ? ` and ${unpriced.length - names.length} more` : ''}.`);
        }
      }
      if (messages.length) items.push({ kind: 'agreement', id: agreement.id, agreementId: agreement.id,
        subscriptionId: linked?.id || (candidates.length === 1 ? candidates[0].id : ''),
        title: agreement.title || 'Service agreement', customerName: agreement.customerName || '', chemical, pricingIssue, messages });
    }

    for (const plans of plansByAgreement.values()) {
      for (const plan of plans) {
        const agreement = agreementsById.get(plan.agreementId);
        const matched = sameCustomer(plan, agreement || {});
        const status = key(plan.stripeStatus || plan.status);
        if (agreementServiceHeld(plan) || (matched && agreementServiceHeld(agreement))) continue;
        const nextAt = millis(plan.manualBillingNextInvoiceAt || plan.manualBillingNextPeriodStart || plan.currentPeriodEnd);
        const { endAt, closed } = agreementTerms(plan, matched ? agreement : {}, company);
        const chemical = hasSeparateBilling(termsFor(matched ? agreement : plan.agreementSnapshot || plan));
        const messages = [];
        if (!matched && (plan.agreementId || plan.manualBillingEnabled || chemical)) messages.push('Verify the service agreement linked to this billing subscription.');
        if (plan.billingReviewRequired) messages.push('The subscription has a billing review flag. Check the billing details.');
        if (closed && (plan.stripeSubscriptionId || plan.manualBillingEnabled)) messages.push('Billing is still configured for a closed service agreement.');
        if (!closed && (!endAt || endAt > window.start.getTime()) && !(matched && millis(agreement.startDate) >= window.end.getTime())) {
          if (paymentStatuses.has(status)) messages.push('Check the subscription’s payment or collection status.');
          if (!plan.manualBillingEnabled && (setupStatuses.has(status) || (!plan.stripeSubscriptionId && status === 'active'))) {
            messages.push('Finish billing or payment setup before the next bill.');
          }
          if (plan.manualBillingEnabled && !plan.stripeSubscriptionId && (!nextAt || nextAt <= now.getTime())) {
            if (!nextAt) messages.push('Set the next invoice date.');
            else if (!plan.manualBillingAutoSendEnabled && plan.onboardingCollectionMethod !== 'savedMethod') messages.push('The next manual invoice is due to be created.');
            else if (nextAt < now.getTime() - 86400000) messages.push('The next scheduled invoice date has passed. Check invoice generation.');
          }
        }
        if (messages.length) items.push({ kind: 'subscription', id: plan.id, agreementId: matched ? agreement.id : '', subscriptionId: plan.id,
          title: plan.title || 'Billing subscription', customerName: plan.customerName || '', chemical, messages });
      }
    }
  }

  const chemicalInvoices = invoices.flatMap(invoice => {
    const chemicalLines = (Array.isArray(invoice.lineItems) ? invoice.lineItems : []).filter(line => line && lineIsChemical(line));
    const messages = Array.isArray(invoice.chemicalBillingIssues) ? [...new Set(invoice.chemicalBillingIssues
      .filter(message => typeof message === 'string' && message.trim()))] : [];
    const review = invoice.chemicalInvoiceReview;
    const needsReview = ['pendingReview', 'paymentUnknown'].includes(review?.status) && openInvoices.has(key(invoice.status));
    const inWorkflow = review && ['pendingReview','ready','notifying','scheduled','collecting','paymentUnknown'].includes(review.status) && openInvoices.has(key(invoice.status));
    if (!chemicalLines.length && !messages.length && !invoice.chemicalCustomerPaymentRequired && !needsReview) return [];
    const createdAt = millis(invoice.createdAt);
    const amountDueCents = billingBalance(invoice);
    const customerPaymentRequired = !inWorkflow && (!review || review.collection === 'manual') && amountDueCents > 0 && openInvoices.has(key(invoice.status)) &&
      (invoice.chemicalCustomerPaymentRequired === true || (chemicalLines.length > 0 && invoice.recurringManualInvoice === true));
    const isInMonth = createdAt >= window.start.getTime() && createdAt < window.end.getTime();
    if (!isInMonth && !(inCurrentMonth && (customerPaymentRequired || inWorkflow))) return [];
    if (needsReview) messages.push(...(review.reasons || []).map(reason => reviewMessages[reason]).filter(Boolean));
    return [{ kind: 'invoice', id: invoice.id, agreementId: invoice.agreementId || '', subscriptionId: invoice.billingSubscriptionId || '',
      title: invoice.invoiceNumber || 'Invoice', customerName: invoice.customerName || '', chemical: true,
      status: invoice.status || '', dueAt: millis(invoice.dueDate) || null, createdAt: createdAt || null,
      chemicalAmountCents: chemicalLines.reduce((sum, line) => sum + (Number(line.totalAmountCents) || 0), 0),
      currency: invoice.currency || 'usd', amountDueCents, customerPaymentRequired,
      paymentChangedForChemicals: !review && invoice.chemicalCustomerPaymentRequired === true, messages,
      ...(review ? { review: { status: review.status, collection: review.collection, needsReview,
        chargeAt: millis(review.chargeAt) || null, limitCents: review.limitCents, alerts: review.alerts || [],
        canApprove: review.status === 'pendingReview' && !(invoice.chemicalDeliveryHoldIds || []).length &&
          !review.reasons.includes('noticeUnconfirmed') && (review.collection === 'manual' ||
          !review.reasons.some(reason => ['customerLimit', 'otherCharges', 'authorizationRevoked', 'paymentFailed'].includes(reason))),
        canSendManual: ['pendingReview','scheduled'].includes(review.status) && !(invoice.chemicalDeliveryHoldIds || []).length },
        lines: (invoice.lineItems || []).map(line => ({ name: line.name || line.description || 'Service', quantity: line.quantity || 1,
          amountCents: Number(line.totalAmountCents) || 0 })) } : {}) }];
  });

  items.sort((left, right) => left.customerName.localeCompare(right.customerName) || left.title.localeCompare(right.title));
  chemicalInvoices.sort((left, right) => Number(Boolean(right.review?.needsReview)) - Number(Boolean(left.review?.needsReview)) ||
    Number(right.customerPaymentRequired) - Number(left.customerPaymentRequired) ||
    right.createdAt - left.createdAt || left.title.localeCompare(right.title));
  const counts = {
    agreements: items.filter(item => item.kind === 'agreement').length,
    subscriptions: items.filter(item => item.kind === 'subscription').length,
    chemicalSetup: items.filter(item => item.chemical).length,
    chemicalPricing: items.filter(item => item.pricingIssue).length,
    invoiceIssues: chemicalInvoices.filter(item => item.messages.length).length,
    customerPayment: chemicalInvoices.filter(item => item.customerPaymentRequired).length,
    chemicalInvoices: chemicalInvoices.filter(item => item.messages.length || item.customerPaymentRequired).length,
  };
  return { month: window.month, currentMonth: window.current, timeZone: window.timeZone, billingEnabled: Boolean(billingEnabled),
    chemicalEnabled, chemicalAgreementCount, items, chemicalInvoices, counts };
}

function createMonthlyBillingReview(db, clock = () => new Date()) {
  async function load(companyId, company, now, month, scheduled = false) {
    const window = monthWindow(company, now, month);
    const isCurrent = window.month === window.current;
    const companyRows = name => db.collection(name).where('companyId', '==', companyId);
    const invoices = companyRows('salesInvoices');
    const [policySnap, agreements, subscriptions, templates, monthly, carryStripe, carryManual, carryReview] = await Promise.all([
      db.collection('chemicalBillingPolicies').doc(companyId).get(),
      isCurrent ? companyRows('salesAgreements').get() : null,
      isCurrent ? companyRows('salesBillingSubscriptions').get() : null,
      isCurrent ? db.collection('companies').doc(companyId).collection('settings').doc('dosages').collection('dosages').get() : null,
      invoices.where('createdAt', '>=', window.start).where('createdAt', '<', window.end).orderBy('createdAt', 'desc').get(),
      isCurrent ? invoices.where('chemicalCustomerPaymentRequired', '==', true).where('status', 'in', openInvoiceStatuses).get() : null,
      isCurrent ? invoices.where('recurringManualInvoice', '==', true).where('status', 'in', openInvoiceStatuses).get() : null,
      isCurrent ? invoices.where('chemicalInvoiceReview.status', 'in', ['pendingReview','ready','notifying','scheduled','collecting','paymentUnknown']).get() : null,
    ]);
    const include = snapshot => snapshot ? records(snapshot).filter(record => !scheduled || record.devMockData !== true) : [];
    const uniqueInvoices = new Map([monthly, carryStripe, carryManual, carryReview].flatMap(include).map(invoice => [invoice.id, invoice]));
    return reviewRecords({ company, policy: policySnap.data(), agreements: include(agreements), subscriptions: include(subscriptions),
      templates: templates ? records(templates) : [], invoices: [...uniqueInvoices.values()], window, now });
  }

  async function read(request) {
    const { companyId, month, summaryOnly } = request.data || {};
    const actor = await requireBillingActor(db, companyId, request.auth?.uid);
    if (await customerBillingResetActive(db, reader, companyId)) fail('failed-precondition', 'Customer billing is being reset. Try again once it finishes.');
    const report = await load(companyId, actor.company, clock(), month);
    if (summaryOnly === true) return { month: report.month, counts: report.counts };
    return report;
  }

  async function updateAlert(companyId, report, previousMonth, now) {
    const alerts = db.collection('companies').doc(companyId).collection('alerts');
    const ref = alerts.doc(`monthly_billing_review_${report.month}`);
    const priorRef = alerts.doc(`monthly_billing_review_${previousMonth}`);
    return db.runTransaction(async tx => {
      if (await customerBillingResetActive(db, tx, companyId)) return;
      const [current, prior] = await Promise.all([tx.get(ref), tx.get(priorRef)]);
      const existing = current.data();
      if (prior.exists && prior.data().status !== 'archived') {
        tx.set(priorRef, { status: 'archived', read: true, archivedAt: now, updatedAt: now }, { merge: true });
      }
      const { agreements, subscriptions, chemicalPricing, invoiceIssues, customerPayment } = report.counts;
      const parts = [
        [agreements, 'service agreement', 'service agreements', 'to review'],
        [subscriptions, 'billing subscription', 'billing subscriptions', 'to review'],
        [chemicalPricing, 'agreement', 'agreements', 'with chemical pricing or dosage setup to check'],
        [invoiceIssues, 'invoice', 'invoices', 'with chemical warnings'],
        [customerPayment, 'chemical invoice', 'chemical invoices', 'needing customer payment'],
      ].filter(([count]) => count).map(([count, singular, plural, description]) => `${count} ${count === 1 ? singular : plural} ${description}`);
      if (!parts.length) {
        if (existing && !existing.resolvedAt) tx.set(ref, { resolvedAt: now, status: 'archived', read: true, updatedAt: now }, { merge: true });
        return;
      }
      const message = `${parts.join(' · ')}.`;
      const findingKeys = [...report.items, ...report.chemicalInvoices].flatMap(item => [
        ...item.messages.map(reason => hash([item.kind, item.id, reason])),
        ...(item.customerPaymentRequired ? [hash([item.kind, item.id, 'customerPayment'])] : []),
      ]).sort().slice(0, 1000);
      const priorFindings = new Set(existing?.findingKeys || []);
      const addedFinding = findingKeys.some(finding => !priorFindings.has(finding));
      if (existing?.message === message && !existing.resolvedAt && !addedFinding && priorFindings.size === findingKeys.length) return;
      const title = 'Monthly billing review';
      tx.set(ref, { companyId, source: alertSource, sourceId: report.month, title, name: title, message, description: message, findingKeys,
        severity: 'warning', managementOnly: true, deliveryTargets: ['web'], route: `${reviewPath}?month=${report.month}`, updatedAt: now,
        ...(!existing ? { createdAt: now } : {}),
        ...(!existing || existing.resolvedAt || addedFinding ? { status: 'unread', read: false, readAt: null, archivedAt: null, resolvedAt: null, reopenedAt: now } : {}),
      }, { merge: true });
    });
  }

  async function run() {
    if ((await db.collection('featureFlags').doc('feature_flag_004').get()).data()?.enabled !== true) return;
    const now = clock();
    const companies = db.collection('companies');
    const [configured, legacyBilling, legacyAutomation, chemicalPolicies] = await Promise.all([
      companies.where('customerBillingEnabled', '==', true).get(),
      companies.where('salesBillingEnabled', '==', true).get(),
      companies.where('salesBillingAutomationEnabled', '==', true).get(),
      db.collection('chemicalBillingPolicies').where('enabled', '==', true).get(),
    ]);
    const companyDocs = new Map([configured, legacyBilling, legacyAutomation].flatMap(snap => snap.docs.map(doc => [doc.id, doc])));
    const companyIds = [...new Set([...companyDocs.keys(), ...chemicalPolicies.docs.map(doc => doc.id)])];
    const chemicalIds = new Set(chemicalPolicies.docs.map(doc => doc.id));
    let failures = 0;
    for (let index = 0; index < companyIds.length; index += 10) {
      await Promise.all(companyIds.slice(index, index + 10).map(async companyId => {
        try {
          const company = (companyDocs.get(companyId) || await companies.doc(companyId).get()).data();
          if (!company || (!customerBillingEnabled(company) && !chemicalIds.has(companyId)) || await customerBillingResetActive(db, reader, companyId)) return;
          const { previous } = monthWindow(company, now);
          await updateAlert(companyId, await load(companyId, company, now, undefined, true), previous, now);
        } catch (error) {
          failures++;
          console.error('Monthly billing review alert failed', { companyId, message: error.message });
        }
      }));
    }
    if (failures) throw new Error(`Monthly billing review skipped ${failures} companies after errors.`);
  }

  return { read, run };
}

module.exports = { createMonthlyBillingReview, monthWindow, reviewRecords };
