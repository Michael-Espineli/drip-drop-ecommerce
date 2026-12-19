const { billingActor, requireBillingActor } = require('./billingAccess');
const { documentId, fail } = require('./companyActor');
const { hash, key, millis, invoiceDue } = require('./billingMath');
const { agreementServiceHeld, customerBillingEnabled } = require('./agreementServiceState');
const { assertCustomerBillingResetIdle } = require('./companyBillingResetState');
const { REAL_EMAILS_FEATURE_FLAG_ID, VARIABLE_AUTOPAY_EMAIL_FLAG_ID, getCompanyCustomerEmailBlock } = require('./emailDelivery');

const noticeMs = 10 * 86400000;
const consentVersion = 'variable-chemical-autopay-v1';
const policies = db => db.collection('chemicalInvoiceReviewPolicies');
const defaultPolicy = { mode: 'automatic', alertPercent: null, alertAmountCents: null, variableAutopayEnabled: false };
const openStatuses = ['draft', 'open', 'overdue', 'partiallypaid', 'sent'];
const activeStatuses = ['pendingReview', 'ready', 'notifying', 'scheduled', 'collecting'];
const closed = invoice => !openStatuses.includes(key(invoice?.status));
const normalizedEmail = value => String(value || '').trim().toLowerCase();
const projectId = () => process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT;
const isProduction = () => projectId() === 'the-pool-app-3e652';
const variableTermsHash = agreement => {
  const { chemicalTerms } = require('./recurringChemicalCharges');
  return hash(chemicalTerms(agreement?.acceptedSnapshot?.chemicalTerms || agreement || {}));
};

function displayDate(value, timeZone = 'UTC') {
  return new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone }).format(new Date(millis(value)));
}

function lineIsChemical(line = {}) {
  return key(line.type) === 'chemical' || line.sourceType === 'chemicalDelivery' || Boolean(line.metadata?.chemicalChargeLineId || line.metadata?.chemicalDeliveryChargeId);
}

async function signupAvailable(db, reader, agreement) {
  if (!require('./onboardingPolicy').isNewOnboarding(agreement) ||
    agreement.onboardingBilling?.collectionMethod === 'invoice' || agreement.status !== 'accepted' || agreementServiceHeld(agreement)) return false;
  const { hasSeparateBilling, chemicalTerms } = require('./recurringChemicalCharges');
  if (!hasSeparateBilling(agreement.acceptedSnapshot?.chemicalTerms || chemicalTerms(agreement))) return false;
  const [policy, usage] = await Promise.all([reader.get(policies(db).doc(agreement.companyId)),
    reader.get(db.collection('chemicalBillingPolicies').doc(agreement.companyId))]);
  if (policy.data()?.variableAutopayEnabled !== true || usage.data()?.enabled !== true) return false;
  const subscriptionId = agreement.billingSubscriptionId || `sbs_${agreement.id}`;
  const subscription = (await reader.get(db.collection('salesBillingSubscriptions').doc(subscriptionId))).data();
  if (subscription?.onboardingPaymentMethodId || subscription?.stripeSubscriptionId || subscription?.manualBillingLastInvoiceId) return false;
  return !isProduction() || await customerEmailReady(db, reader, agreement.companyId, VARIABLE_AUTOPAY_EMAIL_FLAG_ID);
}

async function customerEmailReady(db, reader, companyId, flagId) {
  if (process.env.FORCE_TEST_EMAIL_DELIVERY === 'true' || !process.env.SEND_GRID_API_KEY?.startsWith('SG.')) return false;
  const [flag, settings] = await Promise.all([
    reader.get(db.collection('featureFlags').doc(flagId)),
    reader.get(db.collection('companies').doc(companyId).collection('settings').doc('emailConfiguration')),
  ]);
  return flag.data()?.enabled === true && !getCompanyCustomerEmailBlock(settings.data());
}

function authorizationLimit(agreement, requested) {
  const baseCents = Number(agreement.totalAmountCents ?? agreement.rateAmountCents ?? 0);
  if (!Number.isSafeInteger(requested) || requested < Math.max(50, baseCents) || requested > 100000000) {
    fail('invalid-argument', 'Set an autopay limit at least as high as your regular service amount.');
  }
  return requested;
}

function makeReview({ policy, subscription, baseCents, extraCents, totalCents, issues = [], otherVariable = false }) {
  const authorization = subscription?.variableAutopayAuthorization;
  const enrolled = authorization?.version === consentVersion && Boolean(authorization.id);
  if (!enrolled && (!policy || (!extraCents && !issues.length))) return null;
  const exceededLimit = enrolled && totalCents > authorization.limitCents;
  const overPercent = extraCents > 0 && policy?.alertPercent != null &&
    (baseCents > 0 ? extraCents * 100 > baseCents * policy.alertPercent : true);
  const overAmount = extraCents > 0 && policy?.alertAmountCents != null && extraCents > policy.alertAmountCents;
  const reasons = [];
  if (exceededLimit) reasons.push('customerLimit');
  if (enrolled && authorization.revokedAt) reasons.push('authorizationRevoked');
  if (enrolled && otherVariable) reasons.push('otherCharges');
  if (issues.length) reasons.push('chemicalIssues');
  if (extraCents > 0 && policy?.mode === 'review') reasons.push('companyReview');
  const collection = enrolled ? 'variable' : 'manual';
  return { status: reasons.length ? 'pendingReview' : 'ready', collection, reasons,
    alerts: [overPercent && 'percentThreshold', overAmount && 'amountThreshold'].filter(Boolean),
    baseCents, extraCents, plannedAmountCents: totalCents, authorizationId: enrolled ? authorization.id : '',
    limitCents: enrolled ? authorization.limitCents : null };
}

function reviewAlert(db, tx, invoiceId, companyId, review, now, operational = false) {
  if (!review || (!review.alerts?.length && !review.reasons?.includes('customerLimit') && !operational)) return;
  const id = `chemical_invoice_${hash(invoiceId)}${operational ? '_followup' : ''}`;
  const title = review.reasons.includes('customerLimit') ? 'Invoice exceeds the customer’s autopay limit' :
    operational ? 'Chemical invoice needs billing review' : 'Chemical charges exceed the company alert threshold';
  const conditions = [review.alerts.includes('percentThreshold') && 'percentage', review.alerts.includes('amountThreshold') && 'fixed amount'].filter(Boolean);
  const message = conditions.length ? `Open Chemical Billing to review an invoice above the ${conditions.join(' and ')} threshold.` :
    'Open Chemical Billing to review the invoice and its payment status.';
  tx.set(db.collection('companies').doc(companyId).collection('alerts').doc(id), {
    companyId, source: 'chemicalInvoiceReview', sourceId: invoiceId, title, name: title, message, description: message,
    severity: 'warning', managementOnly: true, deliveryTargets: ['web'], route: `/company/sales/chemical-billing?invoice=${encodeURIComponent(invoiceId)}`,
    read: false, status: 'unread', createdAt: now, updatedAt: now,
  }, { merge: true });
}

function invoiceFingerprint(invoice) {
  return hash([invoice.email, invoice.currency, invoice.totalAmountCents, invoiceDue(invoice),
    (invoice.lineItems || []).map(line => [line.id, line.name, line.quantity, line.unitAmountCents, line.totalAmountCents])]);
}

const blocksCustomerPayment = invoice => activeStatuses.includes(invoice?.chemicalInvoiceReview?.status) ||
  (invoice?.chemicalInvoiceReview?.status === 'paymentUnknown');

function assertScheduledCharge(invoice, subscription, now, agreement) {
  const review = invoice.chemicalInvoiceReview, authorization = subscription?.variableAutopayAuthorization;
  if (review?.collection !== 'variable' || !['scheduled', 'collecting'].includes(review.status) || !review.deliveryKey ||
    !millis(review.noticeSentAt) || millis(review.chargeAt) - millis(review.noticeSentAt) < noticeMs || millis(review.chargeAt) > now.getTime() ||
    authorization?.version !== consentVersion || authorization.id !== review.authorizationId || authorization.revokedAt ||
    (agreement && authorization.chemicalTermsHash !== variableTermsHash(agreement)) ||
    normalizedEmail(invoice.email) !== normalizedEmail(authorization.email) ||
    review.plannedAmountCents !== invoiceDue(invoice) || review.plannedAmountCents > authorization.limitCents ||
    review.fingerprint !== invoiceFingerprint(invoice)) {
    fail('failed-precondition', 'The scheduled automatic payment needs review. Confirm the authorization, notice, and invoice amount.');
  }
}

function createChemicalInvoiceReview(db, { now = () => new Date(), sendInvoice, stripeProvider, collect } = {}) {
  const invoiceRef = id => db.collection('salesInvoices').doc(id);

  async function managePolicy(request) {
    const { companyId, action } = request.data || {};
    const actor = await requireBillingActor(db, companyId, request.auth?.uid);
    const ref = policies(db).doc(companyId);
    if (action === 'read') return { ...defaultPolicy, ...(await ref.get()).data() };
    const { mode, variableAutopayEnabled, alertPercent = null, alertAmountCents = null } = request.data;
    if (action !== 'save' || !['review', 'automatic'].includes(mode) || typeof variableAutopayEnabled !== 'boolean' ||
      (alertPercent !== null && (!Number.isFinite(alertPercent) || alertPercent < 0 || alertPercent > 10000)) ||
      (alertAmountCents !== null && (!Number.isSafeInteger(alertAmountCents) || alertAmountCents < 0 || alertAmountCents > 100000000))) {
      fail('invalid-argument', 'Choose a delivery mode and enter valid alert amounts.');
    }
    const policy = { mode, variableAutopayEnabled, alertPercent, alertAmountCents };
    await ref.set({ ...policy, updatedAt: now(), updatedByUserId: actor.uid });
    return policy;
  }

  async function currentScope(tx, invoice) {
    await assertCustomerBillingResetIdle(db, tx, invoice.companyId);
    const company = (await tx.get(db.collection('companies').doc(invoice.companyId))).data();
    const sub = invoice.billingSubscriptionId ? (await tx.get(db.collection('salesBillingSubscriptions').doc(invoice.billingSubscriptionId))).data() : null;
    const agreement = invoice.agreementId ? (await tx.get(db.collection('salesAgreements').doc(invoice.agreementId))).data() : null;
    if (!customerBillingEnabled(company) || (invoice.billingSubscriptionId && (!sub || sub.companyId !== invoice.companyId || sub.customerId !== invoice.customerId || sub.customerDeactivatedAt)) ||
      (invoice.agreementId && (!agreement || agreement.companyId !== invoice.companyId || agreement.customerId !== invoice.customerId || key(agreement.status) !== 'accepted')) ||
      agreementServiceHeld(sub) || agreementServiceHeld(agreement)) fail('failed-precondition', 'Company billing or the associated service agreement is on hold.');
    return { company, sub, agreement };
  }

  async function manageInvoice(request) {
    const { companyId, invoiceId, action } = request.data || {};
    const ref = invoiceRef(documentId(invoiceId, 'Invoice'));
    return db.runTransaction(async tx => {
      const actor = await billingActor(db, tx, companyId, request.auth?.uid);
      const invoice = (await tx.get(ref)).data(), review = invoice?.chemicalInvoiceReview;
      if (!invoice || invoice.companyId !== companyId) fail('permission-denied', 'Select an invoice that belongs to this company.');
      if (!review || closed(invoice) || invoice.paymentProcessing || !['pendingReview', 'scheduled'].includes(review.status)) {
        fail('failed-precondition', 'Refresh the invoice before changing its delivery.');
      }
      require('./chemicalDeliveryBilling').assertDeliveryReady(invoice);
      const { sub } = await currentScope(tx, invoice);
      if (action === 'approve' && (review.status !== 'pendingReview' || review.reasons.includes('noticeUnconfirmed') ||
        (review.collection === 'variable' && (review.reasons.some(reason => ['customerLimit', 'otherCharges', 'authorizationRevoked', 'paymentFailed'].includes(reason)) ||
          sub?.variableAutopayAuthorization?.id !== review.authorizationId || sub.variableAutopayAuthorization.revokedAt ||
          invoiceDue(invoice) > sub.variableAutopayAuthorization.limitCents)))) {
        fail('failed-precondition', 'This bill needs manual payment. It cannot be approved for automatic collection.');
      }
      if (!['approve', 'sendManual'].includes(action)) fail('invalid-argument', 'Choose an invoice review action.');
      const manual = action === 'sendManual' || review.collection === 'manual';
      const stamp = now();
      tx.update(ref, { chemicalInvoiceReview: { ...review, status: 'ready', collection: manual ? 'manual' : 'variable',
        chargeAt: null, noticeSentAt: null, deliveryKey: '', approvedAt: stamp, approvedByUserId: actor.uid,
        plannedAmountCents: invoiceDue(invoice) }, chemicalCustomerPaymentRequired: manual,
        ...(manual ? { billingCollectionMethod: 'manualInvoices' } : {}), updatedAt: stamp });
      return { status: 'ready' };
    });
  }

  async function revoke(request) {
    const { companyId, subscriptionId } = request.data || {};
    const ref = db.collection('salesBillingSubscriptions').doc(documentId(subscriptionId, 'Billing subscription'));
    return db.runTransaction(async tx => {
      const actor = await billingActor(db, tx, companyId, request.auth?.uid);
      const subscription = (await tx.get(ref)).data(), authorization = subscription?.variableAutopayAuthorization;
      if (!subscription || subscription.companyId !== companyId) fail('permission-denied', 'Select a subscription that belongs to this company.');
      if (!authorization?.id) fail('failed-precondition', 'This subscription has no variable autopay authorization.');
      if (!authorization.revokedAt) tx.update(ref, { variableAutopayAuthorization: { ...authorization, revokedAt: now(), revokedByUserId: actor.uid },
        autopayStatus: 'canceled', updatedAt: now() });
      return { status: 'revoked' };
    });
  }

  async function flag(ref, from, reason, operational = true) {
    await db.runTransaction(async tx => {
      const invoice = (await tx.get(ref)).data(), review = invoice?.chemicalInvoiceReview;
      if (!review || !from.includes(review.status)) return;
      const stamp = now();
      const next = { ...review, status: reason === 'paymentUnknown' ? 'paymentUnknown' : 'pendingReview',
        reasons: [...new Set([...review.reasons, reason])], ...(reason === 'paymentUnknown' ? {} : { chargeAt: null, noticeSentAt: null }) };
      tx.update(ref, { chemicalInvoiceReview: next, updatedAt: stamp });
      reviewAlert(db, tx, ref.id, invoice.companyId, next, stamp, operational);
    });
  }

  async function notify(ref) {
    const reserved = await db.runTransaction(async tx => {
      const invoice = (await tx.get(ref)).data(), review = invoice?.chemicalInvoiceReview;
      if (review?.status !== 'ready') return null;
      if (closed(invoice) || invoiceDue(invoice) <= 0 || invoice.paymentProcessing) return null;
      // Keep regular chemical invoices on the standard customer email setting.
      const emailFlag = review.authorizationId ? VARIABLE_AUTOPAY_EMAIL_FLAG_ID : REAL_EMAILS_FEATURE_FLAG_ID;
      if (isProduction() && !await customerEmailReady(db, tx, invoice.companyId, emailFlag)) {
        fail('failed-precondition', 'Enable customer email and verify the company sender before sending from Chemical Billing.');
      }
      require('./chemicalDeliveryBilling').assertDeliveryReady(invoice);
      const { company, sub, agreement } = await currentScope(tx, invoice);
      const variable = review.collection === 'variable';
      if (variable && (sub?.variableAutopayAuthorization?.id !== review.authorizationId || sub.variableAutopayAuthorization.revokedAt ||
        sub.variableAutopayAuthorization.chemicalTermsHash !== variableTermsHash(agreement) ||
        normalizedEmail(invoice.email) !== normalizedEmail(sub.variableAutopayAuthorization.email) ||
        invoiceDue(invoice) > sub.variableAutopayAuthorization.limitCents || invoiceDue(invoice) !== review.plannedAmountCents || !invoice.email)) {
        fail('failed-precondition', 'The current amount or authorization needs review.');
      }
      const stamp = now();
      const deliveryKey = `chemical_review_${hash([ref.id, stamp.getTime(), millis(review.approvedAt)])}`;
      const chargeAt = variable ? new Date(stamp.getTime() + noticeMs + 30 * 60000) : null;
      const timeZone = sub?.billingTimeZone || company.billingTimeZone || company.timeZone || 'UTC';
      const reserved = { ...review, status: 'notifying', deliveryKey, noticeStartedAt: stamp, chargeAt, timeZone,
        fingerprint: invoiceFingerprint(invoice) };
      tx.update(ref, { chemicalInvoiceReview: reserved, automationDeliveryKey: deliveryKey, automationEmailStatus: 'sending',
        automationEmailStartedAt: stamp, ...(variable ? { dueDate: chargeAt } : {}) });
      const invoiceBaseUrl = projectId() === 'the-pool-app-dev' && company.devVariableAutopayFixture === true
        ? process.env.VARIABLE_AUTOPAY_DEV_PREVIEW_ORIGIN
        : isProduction() && (process.env.SALES_INVOICE_BASE_URL || process.env.APP_BASE_URL || 'https://dripdrop-poolapp.com');
      return { invoice, reserved, invoiceBaseUrl, authorizationText: variable ? sub.variableAutopayAuthorization.consentText : '' };
    });
    if (!reserved) return;
    const { invoice, reserved: review } = reserved;
    if (invoice.stripeInvoiceId) {
      const stripe = stripeProvider(), options = { stripeAccount: invoice.stripeConnectedAccountId };
      let remote = await stripe.invoices.retrieve(invoice.stripeInvoiceId, {}, options);
      if (remote.collection_method !== 'send_invoice' || remote.auto_advance !== false || invoice.totalAmountCents !== remote.total) {
        fail('failed-precondition', 'Verify the Stripe total and payment settings before sending.');
      }
      if (remote.status === 'draft') remote = await stripe.invoices.finalizeInvoice(remote.id, { auto_advance: false },
        { ...options, idempotencyKey: `chemical_finalize_${ref.id}` });
      if (remote.status !== 'open' || remote.amount_remaining !== invoiceDue(invoice)) fail('failed-precondition', 'The finalized Stripe amount changed.');
      await require('./stripeLifecycle').createStripeLifecycle(db, stripe, now).syncInvoice({ id: `chemical_review_${review.deliveryKey}`,
        account: options.stripeAccount, type: 'invoice.updated' }, remote.id);
    }
    const result = await sendInvoice({ companyId: invoice.companyId, invoiceId: ref.id, automationDeliveryKey: review.deliveryKey,
      chemicalReviewDelivery: true, chemicalAuthorizationText: reserved.authorizationText,
      ...(reserved.invoiceBaseUrl ? { invoiceBaseUrl: reserved.invoiceBaseUrl } : {}), requireCustomerDelivery: isProduction() });
    const sentAt = now();
    if (review.collection === 'variable' && (result?.testMode !== false && result?.devNoticeDeliveredToFixture !== true ||
      millis(review.chargeAt) - sentAt.getTime() < noticeMs)) {
      fail('failed-precondition', 'The customer’s advance notice could not be confirmed.');
    }
    await db.runTransaction(async tx => {
      const current = (await tx.get(ref)).data(), state = current?.chemicalInvoiceReview;
      if (state?.status !== 'notifying' || state.deliveryKey !== review.deliveryKey) return;
      const variable = state.collection === 'variable';
      if (variable && invoiceFingerprint(current) !== state.fingerprint) fail('failed-precondition', 'The invoice changed while its notice was sending.');
      tx.update(ref, { chemicalInvoiceReview: { ...state, status: variable ? 'scheduled' : 'sent', noticeSentAt: sentAt }, updatedAt: sentAt });
    });
  }

  async function charge(ref) {
    const command = await db.runTransaction(async tx => {
      const invoice = (await tx.get(ref)).data(), review = invoice?.chemicalInvoiceReview, stamp = now();
      if (!invoice || !['scheduled', 'collecting'].includes(review?.status) || millis(review.chargeAt) > stamp.getTime()) return null;
      if (key(invoice.status) === 'paid' || review.status === 'scheduled' && (closed(invoice) || invoiceDue(invoice) <= 0)) {
        tx.update(ref, { chemicalInvoiceReview: { ...review, status: key(invoice.status) === 'paid' ? 'paid' : 'closed' } });
        return null;
      }
      if (review.status === 'scheduled' && displayDate(stamp, review.timeZone) !== displayDate(review.chargeAt, review.timeZone)) {
        fail('failed-precondition', 'The scheduled payment date passed. Prepare a new advance notice before charging the customer.');
      }
      const { sub, agreement } = await currentScope(tx, invoice);
      assertScheduledCharge(invoice, sub, stamp, agreement);
      if (review.status === 'scheduled') tx.update(ref, { chemicalInvoiceReview: { ...review, status: 'collecting', collectionStartedAt: stamp } });
      return { subscriptionId: invoice.billingSubscriptionId, invoiceId: ref.id, variableAutopay: true };
    });
    if (!command) return;
    const result = await (collect || require('./savedCustomerPayments').createSavedCustomerPayments(db, stripeProvider(), now).collectRecurringInvoice)(command);
    if (!result || result.skipped) return;
    if (result.status === 'customerActionRequired' || result.status === 'paymentReview') {
      await flag(ref, ['collecting'], 'paymentFailed');
      return;
    }
    await db.runTransaction(async tx => {
      const invoice = (await tx.get(ref)).data(), review = invoice?.chemicalInvoiceReview;
      if (review?.status === 'collecting') tx.update(ref, { chemicalInvoiceReview: { ...review,
        status: result.status === 'succeeded' ? 'paid' : 'submitted' }, updatedAt: now() });
    });
  }

  async function processInvoice(doc) {
    const review = doc.data().chemicalInvoiceReview;
    try {
      if (review.status === 'ready') await notify(doc.ref);
      else if (review.status === 'notifying') {
        if (now().getTime() - millis(review.noticeStartedAt) > 10 * 60000) await flag(doc.ref, ['notifying'], 'noticeUnconfirmed');
      } else if (review.status === 'collecting' && now().getTime() - millis(review.collectionStartedAt) > 22 * 3600000) {
        await flag(doc.ref, ['collecting'], 'paymentUnknown');
      } else await charge(doc.ref);
    } catch (error) {
      if (review.status === 'ready') await flag(doc.ref, ['ready', 'notifying'], 'noticeUnconfirmed');
      else if (review.status === 'scheduled' && error.code === 'failed-precondition') await flag(doc.ref, ['scheduled'], 'chargeNeedsReview');
      else if (review.status === 'collecting' && error.details?.safeToRevise) await flag(doc.ref, ['collecting'], 'paymentFailed');
      console.warn('Chemical invoice workflow deferred', { invoiceId: doc.id, status: review.status, code: error.code || 'error' });
    }
  }

  async function run() {
    const invoices = db.collection('salesInvoices');
    const due = invoices.where('chemicalInvoiceReview.status', '==', 'scheduled')
      .where('chemicalInvoiceReview.chargeAt', '<=', now()).orderBy('chemicalInvoiceReview.chargeAt').orderBy('__name__');
    const active = invoices.where('chemicalInvoiceReview.status', 'in', ['ready', 'notifying', 'collecting']).orderBy('__name__');
    // Process due payments first. Upcoming invoices are only read on their charge date.
    for (const [query, getCursor] of [[due, doc => [doc.data().chemicalInvoiceReview.chargeAt, doc.id]], [active, doc => [doc.id]]]) {
      let cursor;
      do {
        const page = await (cursor ? query.startAfter(...cursor) : query).limit(200).get();
        for (const doc of page.docs) await processInvoice(doc);
        cursor = page.size === 200 ? getCursor(page.docs.at(-1)) : null;
      } while (cursor);
    }
  }

  return { managePolicy, manageInvoice, revoke, run, notify, charge };
}

module.exports = { policies, consentVersion, signupAvailable, authorizationLimit, variableTermsHash, lineIsChemical, makeReview, reviewAlert,
  displayDate, blocksCustomerPayment, assertScheduledCharge, createChemicalInvoiceReview };
