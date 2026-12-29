const { FieldValue, Timestamp } = require('firebase-admin/firestore');
const { documentId, fail, key } = require('./companyActor');
const { hasPlatformAdminAccess } = require('./platformAccess');
const { defaultPaySettings, DEFAULT_COMPANY_PAY_TYPES } = require('./payrollDefaults');
const { resetStateRef, resetsLabor, resetsPayrollSettings, resetsCustomerBilling } = require('./companyBillingResetState');
const { companyTimeZone, dateWindow, datedRecord, payrollPeriodEnd } = require('./companyBillingResetDate');
const { dateKey } = require('./routeState');

const SCOPES = {
  all: 'All billing',
  laborHistory: 'Labor history',
  customerBilling: 'Customer billing',
  payrollSettings: 'Payroll settings',
};
const PAGE_SIZE = 80;
const remove = FieldValue.delete();
const clear = fields => Object.fromEntries(fields.map(field => [field, remove]));
const hasAny = (data, fields) => fields.some(field => Object.hasOwn(data, field));
const deletedFields = (fields, when = fields) => data => hasAny(data, when) ? clear(fields) : null;

const invoiceLinkFields = ['invoiceId', 'salesInvoiceId', 'invoiceRef', 'invoiceType', 'invoiceStatus', 'invoiceDate', 'invoiced'];
const partBillingFields = [...invoiceLinkFields, 'billingAutomationStatus', 'billingAutomationError', 'offlineBillingStatus',
  'offlinePreviousDraftId', 'offlineBillingRecordedAt', 'offlineBillingRecordedByUserId', 'offlineCashAmountCents',
  'cashReceivedAt', 'externalInvoiceReference', 'recurringPartChargeId', 'nextBillSubscriptionId', 'jobBillingStatus'];
const agreementBillingFields = ['billingSubscriptionId', 'billingProfileId', 'stripeCustomerId', 'billingFlowStatus',
  'billingFlowNextAction', 'billingCollectionMethod', 'billingFlowUpdatedAt', 'autopayStatus', 'manualBillingEnabled',
  'manualBillingAutoSendEnabled', 'onboardingBilling', 'onboardingReadiness'];
const customerDefaults = {
  customerBillingEnabled: false,
  salesBillingEnabled: false,
  salesBillingAutomationEnabled: false,
  salesCreateBillingSubscriptionOnAcceptanceDefault: false,
  partApprovalAutoSendInvoices: false,
  shoppingItemInstallInvoiceAutomationEnabled: false,
};
const payrollSwitchDefaults = {
  payrollEnabled: true,
  companyPayrollEnabled: remove,
  payrollDisabled: remove,
};
const local = (path, options) => ({ path, ...options });
const owned = (path, options) => ({ path, topLevel: true, ...options });
const one = (path, options) => ({ path, single: true, ...options });

const laborStages = [
  local('technicianPayStatements'), local('technicianPayLineItems'), local('payrollRuns'),
  one('settings/payStatements'), one('settings/payLineItems'),
];
const payrollSettingsStages = [
  local('technicianRates'), local('companyPayTypes'), local('companyWorkTypes'),
  local('companyServiceStopTypes'), local('companyStopPayBuckets'), local('payrollSchedules'),
];
const invoice = { children: ['portalPaymentAttempts', 'officePaymentAttempts', 'stripeCommands', 'companyCommands', 'collectionReminders'], guard: 'invoice' };
const subscription = { children: ['checkoutAttempts', 'manualInvoiceCommands'], guard: 'subscription' };
const profile = { children: ['setupAttempts', 'methods'], guard: 'profile' };
const customerStages = [
  one('billingReminderPolicies', { topLevel: true }),
  one('chemicalBillingPolicies', { topLevel: true }),
  one('chemicalInvoiceReviewPolicies', { topLevel: true }),
  owned('billingEmailQueue', { guard: 'email' }),
  owned('salesBillingSubscriptions', subscription),
  owned('salesInvoices', invoice),
  owned('salesPayments', { children: ['receiptDeliveries'], guard: 'payment' }),
  owned('salesPaymentProfiles', profile),
  owned('salesBillingProfiles'), owned('salesInvoiceEvents'), owned('salesPaymentEvents'),
  owned('salesPaymentAdjustments', { guard: 'adjustment' }), owned('recurringPartCharges'),
  owned('invoices', { guard: 'invoice' }),
  local('invoices', { guard: 'invoice' }), local('settings/billing/billing'), one('settings/billing'),
  owned('salesAgreements', { patch: data => hasAny(data, agreementBillingFields)
    ? { ...clear(agreementBillingFields), customerBillingResetAt: FieldValue.serverTimestamp() } : null }),
  owned('contracts', { patch: deletedFields(['salesInvoiceId']) }),
  local('contracts', { patch: deletedFields(['salesInvoiceId']) }),
  local('workOrders', { patch: deletedFields(invoiceLinkFields,
    ['invoiceId', 'salesInvoiceId', 'invoiceRef', 'invoiceStatus', 'invoiced']) }),
  ...[owned('customerPartApprovals'), local('shoppingList'), local('shoppingListItems'), local('purchasedItems')]
    .map(stage => ({ ...stage, patch: deletedFields(partBillingFields) })),
];

const datedInvoiceStages = customerStages.filter(stage => stage.guard === 'invoice');
const invoiceRelatedPaths = new Set(['billingEmailQueue', 'salesPayments', 'salesInvoiceEvents', 'salesPaymentEvents',
  'salesPaymentAdjustments', 'recurringPartCharges', 'contracts', 'workOrders', 'customerPartApprovals',
  'shoppingList', 'shoppingListItems', 'purchasedItems']);
// Resolve dependents while the invoices still exist, so older billing stays linked.
const datedCustomerStages = [
  ...customerStages.filter(stage => invoiceRelatedPaths.has(stage.path) && stage.path !== 'salesPayments')
    .map(stage => ({ ...stage, linkedInvoice: true })),
  { ...customerStages.find(stage => stage.path === 'salesPayments'), linkedInvoice: true },
  ...datedInvoiceStages,
];
const datedLaborStages = laborStages.filter(stage => !stage.single).map(stage => ({
  ...stage, payrollPeriod: stage.path !== 'technicianPayLineItems',
}));
const payrollLineStage = datedLaborStages.find(stage => stage.path === 'technicianPayLineItems');
const payrollPeriodStages = datedLaborStages.filter(stage => stage.payrollPeriod);
const validRef = value => typeof value === 'string' && value.length > 0 && value.length <= 1500 &&
  value !== '.' && value !== '..' && !value.includes('/');
const refId = value => typeof value === 'object' ? value?.id : value;
const matchesDate = (stage, row, window) => {
  const value = datedRecord(stage, row, window);
  return Boolean(value && value < window.until.toDate());
};

const safeInvoiceStatuses = ['paid', 'void', 'voided', 'canceled', 'cancelled'];
const terminalSetupStatuses = ['succeeded', 'expired', 'canceled', 'cancelled'];
const knownTerminalAttempts = ['posted', 'failed', 'expired', 'canceled', 'cancelled', 'rejected', 'complete', 'succeeded'];
const isResetBlocked = (stage, row, children) => {
  if (stage.guard === 'invoice') {
    const stripeInvoice = row.stripeInvoiceId || row.stripeHostedInvoiceUrl || row.hostedInvoiceUrl;
    return Boolean(row.paymentProcessing || row.paymentReviewRequired || row.billingMutation || row.stripeInvoiceMutation
      || row.automationEmailStatus === 'sending' || stripeInvoice && !safeInvoiceStatuses.includes(key(row.stripeStatus || row.status))
      || children.portalPaymentAttempts?.docs.some(doc => !knownTerminalAttempts.includes(key(doc.data().status))));
  }
  if (stage.guard === 'subscription') {
    return Boolean(row.checkoutHold
      || row.stripeSubscriptionId && !['canceled', 'cancelled', 'incompleteexpired'].includes(key(row.stripeStatus || row.status))
      || (row.checkoutAttemptId || row.checkoutSessionId) && !row.stripeSubscriptionId
        && !['expired', 'canceled', 'cancelled'].includes(key(row.checkoutStatus))
        && row.checkoutCancellationStatus !== 'complete');
  }
  if (stage.guard === 'profile') {
    return children.setupAttempts?.docs.some(doc => !terminalSetupStatuses.includes(key(doc.data().status)));
  }
  if (stage.guard === 'payment') return ['processing', 'pending', 'disputed'].includes(key(row.status)) || row.receiptEmailStatus === 'sending';
  if (stage.guard === 'adjustment') return ['needsresponse', 'underreview', 'warningneedsresponse', 'warningunderreview', 'pending'].includes(key(row.status));
  return stage.guard === 'email' && row.status === 'sending';
};

const existedAtCutoff = (snap, cutoff) => snap.createTime.toMillis() <= cutoff.toMillis();
const blockers = {
  invoice: 'an invoice with open payment activity or a delivery in progress',
  subscription: 'an open Stripe subscription or checkout session',
  profile: 'a saved-payment setup in progress',
  payment: 'a payment, dispute, or receipt delivery in progress',
  adjustment: 'an unresolved payment adjustment',
  email: 'an invoice email in progress',
};

function createCompanyBillingReset(db) {
  function stagesFor(scope, window) {
    const customer = window ? datedCustomerStages : customerStages;
    const labor = window ? datedLaborStages : laborStages;
    return [
      ...(resetsCustomerBilling(scope) ? customer : []),
      ...(resetsLabor(scope) ? labor : []),
      ...(resetsPayrollSettings(scope) ? payrollSettingsStages : []),
    ];
  }

  function sourceFor(company, stage) {
    if (stage.single) {
      return stage.topLevel ? db.collection(stage.path).doc(company.id) : db.doc(`${company.path}/${stage.path}`);
    }
    return stage.topLevel ? db.collection(stage.path).where('companyId', '==', company.id) : company.collection(stage.path);
  }

  function view(run) {
    const { requestId, scope, status, deletedCount, updatedCount, message, dateWindow: window } = run;
    return { requestId, scope, status, deletedCount, updatedCount,
      ...(window ? { throughDate: window.throughDate, timeZone: window.timeZone } : {}),
      ...(message ? { message } : {}) };
  }

  const pageSizeFor = stage => {
    if (stage.children || stage.payrollPeriod) return 1;
    return stage.linkedInvoice || stage === payrollLineStage ? 15 : PAGE_SIZE;
  };

  async function getPage(tx, company, stage, run) {
    const source = sourceFor(company, stage);
    if (stage.single) {
      const doc = await tx.get(source);
      return doc.exists ? [doc] : [];
    }
    let query = source.orderBy('__name__').limit(pageSizeFor(stage));
    if (run.cursor) query = query.startAfter(run.cursor);
    return (await tx.get(query)).docs;
  }

  async function matchesInvoice(tx, company, row, run) {
    const ids = [...new Set([row.salesInvoiceId, row.invoiceId, row.invoiceRef].map(refId).filter(validRef))];
    if (!ids.length && validRef(row.paymentId)) {
      const payment = (await tx.get(db.collection('salesPayments').doc(row.paymentId))).data();
      if (payment?.companyId === company.id && validRef(payment.invoiceId)) ids.push(payment.invoiceId);
    }
    if (!ids.length && validRef(row.stripeInvoiceId)) ids.push(`sinv_${row.stripeInvoiceId}`);
    if (!ids.length) return false;

    const related = await Promise.all(ids.map(async id => {
      for (const stage of datedInvoiceStages) {
        const ref = stage.topLevel ? db.collection(stage.path).doc(id) : company.collection(stage.path).doc(id);
        const snap = await tx.get(ref);
        if (!snap.exists || (stage.topLevel && snap.data().companyId !== company.id)) continue;
        return existedAtCutoff(snap, run.cutoff) && matchesDate(stage, snap.data(), run.dateWindow);
      }
      return false;
    }));
    return related.every(Boolean);
  }

  async function validatePayPeriod(tx, company, stage, snap, run) {
    const row = snap.data();
    const until = run.dateWindow.until.toDate();
    const periodStart = datedRecord(stage, row, run.dateWindow);
    const periodEnd = payrollPeriodEnd(stage, row, run.dateWindow);
    const selected = matchesDate(stage, row, run.dateWindow);
    const kind = stage.path === 'payrollRuns' ? 'payroll run' : 'pay statement';
    if (periodStart && periodStart < until && periodEnd > until) {
      return `The selected date splits a ${kind} (${snap.id}). Choose the last day of a pay period.`;
    }
    const entries = stage.path === 'payrollRuns' ? row.includedLines : row.lineItemIds;
    if (!Array.isArray(entries)) return null;
    const ids = entries.map(refId);
    const refs = [...new Set(ids.filter(validRef))].map(id => company.collection('technicianPayLineItems').doc(id));
    if (!refs.length) return null;
    const lines = await tx.getAll(...refs);
    if (lines.some(line => line.exists && selected !== (
      existedAtCutoff(line, run.cutoff) && matchesDate(payrollLineStage, line.data(), run.dateWindow)))) {
      return `The selected date would split the earnings on a ${kind} (${snap.id}). Choose a date that keeps the pay period together.`;
    }
    return null;
  }

  async function validatePayLine(tx, company, snap, run) {
    const { payStatementId, exportBatchId } = snap.data();
    const runId = typeof exportBatchId === 'string' && exportBatchId.startsWith('payrollRun_')
      ? exportBatchId.slice('payrollRun_'.length) : null;
    const ids = [payStatementId, runId];
    const retained = await Promise.all(payrollPeriodStages.map(async (stage, index) => {
      if (!validRef(ids[index])) return false;
      const period = await tx.get(company.collection(stage.path).doc(ids[index]));
      return period.exists && (!existedAtCutoff(period, run.cutoff) || !matchesDate(stage, period.data(), run.dateWindow));
    }));
    return retained.some(Boolean);
  }

  async function applyStage(tx, company, stage, run) {
    const checking = run.status === 'checking';
    const page = await getPage(tx, company, stage, run);
    let rows = checking && !run.dateWindow ? page : page.filter(snap => existedAtCutoff(snap, run.cutoff));
    if (run.dateWindow && stage.payrollPeriod && checking) {
      for (const snap of rows) {
        const blocked = await validatePayPeriod(tx, company, stage, snap, run);
        if (blocked) return { blocked };
      }
    }
    if (run.dateWindow && (stage.payrollPeriod || stage.guard === 'invoice' || stage.path === 'technicianPayLineItems')) {
      rows = rows.filter(snap => matchesDate(stage, snap.data(), run.dateWindow));
    }
    if (run.dateWindow && stage.linkedInvoice) {
      const selected = await Promise.all(rows.map(snap => matchesInvoice(tx, company, snap.data(), run)));
      rows = rows.filter((_, index) => selected[index]);
    }
    if (stage === payrollLineStage) {
      const linkedToRetainedPeriod = await Promise.all(rows.map(snap => validatePayLine(tx, company, snap, run)));
      const firstBlocked = linkedToRetainedPeriod.indexOf(true);
      if (firstBlocked !== -1) {
        return { blocked: `Pay line ${rows[firstBlocked].id} belongs to a payroll period outside this reset. Choose a date that keeps the pay period together.` };
      }
    }
    const tree = rows[0]?.ref;
    const preflightChildren = (stage.children || []).filter(name => ['portalPaymentAttempts', 'setupAttempts'].includes(name));
    const childNames = checking ? preflightChildren : stage.children || [];
    const children = tree && childNames.length ? Object.fromEntries(await Promise.all(childNames.map(async name => {
      let query = tree.collection(name).orderBy('__name__').limit(PAGE_SIZE);
      if (checking && run.childCursor) query = query.startAfter(run.childCursor);
      return [name, await tx.get(query)];
    }))) : {};
    for (const snap of rows) {
      const row = snap.data();
      if (run.dateWindow) {
        if (stage.guard === 'invoice' && row.stripeSubscriptionId) {
          return { blocked: `Invoice ${snap.id} is managed by a Stripe subscription and can be recreated by Stripe sync. Choose an earlier cutoff.` };
        }
        if (stage.guard === 'payment' || stage.guard === 'adjustment') {
          const activityDate = datedRecord(stage, row, run.dateWindow);
          if (activityDate && activityDate >= run.dateWindow.until.toDate()) {
            return { blocked: `An invoice in this reset has payment activity after the selected date (${snap.id}). Choose a date that keeps the invoice and its payments together.` };
          }
        }
      }
      if (stage.guard && isResetBlocked(stage, row, children)) {
        return { blocked: `The company has ${blockers[stage.guard]} (${snap.id}). Resolve it before resetting customer billing.` };
      }
    }
    const next = { stage: run.stage, cursor: run.cursor, childCursor: null, deletedCount: run.deletedCount, updatedCount: run.updatedCount };
    if (checking) {
      const inspected = children[preflightChildren[0]]?.docs || [];
      if (inspected.length === PAGE_SIZE) return { ...next, childCursor: inspected.at(-1).id };
    } else {
      const descendants = Object.values(children).flatMap(snapshot => snapshot.docs);
      if (descendants.length) {
        // Leave the owner in place until its billing subcollections are empty.
        descendants.forEach(snap => tx.delete(snap.ref));
        return { ...next, deletedCount: next.deletedCount + descendants.length };
      }
      for (const snap of rows) {
        if (!stage.patch) {
          tx.delete(snap.ref);
          next.deletedCount++;
          continue;
        }
        const patch = stage.patch(snap.data());
        if (patch) {
          tx.update(snap.ref, patch);
          next.updatedCount++;
        }
      }
    }
    if (stage.single || page.length < pageSizeFor(stage)) return { ...next, stage: run.stage + 1, cursor: null };
    return { ...next, cursor: page.at(-1).id };
  }

  function startDeleting(tx, company, control, run, cutoff, previousResetAt) {
    const state = {};
    if (resetsLabor(run.scope)) {
      const through = run.dateWindow
        ? Math.min(run.cutoff.toMillis(), run.dateWindow.until.toMillis() - 1)
        : cutoff.toMillis();
      state.laborHistoryResetAt = Timestamp.fromMillis(Math.max(through, previousResetAt?.toMillis() || 0));
    }
    if (resetsPayrollSettings(run.scope)) Object.assign(state, {
      payrollSettingsResetStartedAt: cutoff, payrollSettingsResetCompletedAt: null,
    });
    if (resetsCustomerBilling(run.scope) && !run.dateWindow) {
      tx.update(company, customerDefaults);
      tx.set(company.collection('settings').doc('companyWide'), customerDefaults, { merge: true });
    }
    if (Object.keys(state).length) tx.set(control, state, { merge: true });
    return { status: 'deleting', stage: 0, cursor: null, childCursor: null, cutoff: run.cutoff || cutoff };
  }

  function finish(tx, company, control, run) {
    const completedAt = FieldValue.serverTimestamp();
    const state = { activeRequestId: null, activeScope: null };
    if (resetsPayrollSettings(run.scope)) {
      state.payrollSettingsResetCompletedAt = completedAt;
      const wide = { ...payrollSwitchDefaults, workOfferIncentivesCreatePayrollLines: true };
      tx.update(company, payrollSwitchDefaults);
      tx.set(company.collection('settings').doc('companyWide'), wide, { merge: true });
      tx.set(company.collection('paySettings').doc('main'), defaultPaySettings(company.id));
      DEFAULT_COMPANY_PAY_TYPES.forEach((payType, sortOrder) => tx.set(company.collection('companyPayTypes').doc(payType.id), {
        ...payType, imageName: payType.iconName, companyId: company.id, isActive: true,
        sortOrder, payTypeModelVersion: 1, createdAt: completedAt, createdByUserId: run.actorUserId,
      }));
      for (const [ref, payload] of require('./rideAlongPay').rideAlongDefaults(company, completedAt, run.actorUserId)) {
        tx.set(ref, payload);
      }
    }
    tx.set(control, state, { merge: true });
    const dateDescription = run.dateWindow ? ` through ${run.dateWindow.throughDate} (${run.dateWindow.timeZone})` : '';
    tx.set(company.collection('companyHistory').doc(`billing_reset_${run.requestId}`), {
      id: `billing_reset_${run.requestId}`, updaterId: run.actorUserId, updaterName: run.actorName, date: completedAt,
      description: `${SCOPES[run.scope]} reset${dateDescription} completed. ${run.deletedCount} records deleted and ${run.updatedCount} records unlinked.`,
    });
    return { status: 'complete', completedAt };
  }

  async function step(company, control, ref) {
    return db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      const run = snap.data();
      if (['complete', 'blocked'].includes(run.status)) return view(run);
      const checking = run.status === 'checking';
      // Finish the company-wide payment preflight before applying any scope.
      const stages = checking
        ? run.dateWindow ? stagesFor(run.scope, run.dateWindow).filter(stage => stage.guard || datedLaborStages.includes(stage))
          : customerStages.filter(stage => stage.guard)
        : stagesFor(run.scope, run.dateWindow);
      let update;
      if (stages[run.stage]) {
        update = await applyStage(tx, company, stages[run.stage], run);
      } else if (checking) {
        const previousResetAt = resetsLabor(run.scope) ? (await tx.get(control)).data()?.laborHistoryResetAt : null;
        update = startDeleting(tx, company, control, run, snap.readTime, previousResetAt);
      } else {
        update = finish(tx, company, control, run);
      }
      if (update.blocked) {
        if (!checking) return view({ ...run, message: update.blocked });
        tx.update(control, { activeRequestId: null, activeScope: null });
        Object.assign(update, { status: 'blocked', message: update.blocked });
        delete update.blocked;
      }
      tx.update(ref, update);
      return view({ ...run, ...update });
    });
  }

  return async request => {
    if (!request.auth?.uid) fail('unauthenticated', 'Sign in to reset company billing.');
    if (!(await hasPlatformAdminAccess(request.auth.uid, request.auth.token || {}, db))) {
      fail('permission-denied', 'Only platform administrators can reset company billing.');
    }
    const data = request.data || {};
    const companyId = documentId(data.companyId, 'Company');
    const company = db.collection('companies').doc(companyId);
    const control = resetStateRef(db, companyId);
    if (data.action === 'status') {
      const [controlSnap, companySnap] = await Promise.all([control.get(), company.get()]);
      const state = controlSnap.data();
      const run = state?.activeRequestId && (await control.collection('requests').doc(state.activeRequestId).get()).data();
      const active = run && ['checking', 'deleting'].includes(run.status) ? view(run) : null;
      if (!companySnap.exists) return { active };
      const timeZone = companyTimeZone(companySnap.data());
      return { active, timeZone, today: dateKey(companySnap.readTime, timeZone) };
    }
    const dated = data.action === 'resetThroughDate';
    if ((!dated && (data.action !== 'reset' || data.throughDate !== undefined)) || dated && data.scope === 'payrollSettings'
        || typeof data.scope !== 'string' || !Object.hasOwn(SCOPES, data.scope)
        || data.confirmation !== `RESET ${companyId}` || typeof data.requestId !== 'string'
        || !/^[a-zA-Z0-9-]{16,80}$/.test(data.requestId)) {
      fail('invalid-argument', 'Choose a reset option and enter the confirmation for the selected company.');
    }
    const ref = control.collection('requests').doc(data.requestId);
    const initial = await db.runTransaction(async tx => {
      const [companySnap, state, previous] = await Promise.all([tx.get(company), tx.get(control), tx.get(ref)]);
      if (!companySnap.exists) fail('not-found', 'Company not found.');
      if (previous.exists) {
        const saved = previous.data();
        if (saved.scope !== data.scope || saved.dateWindow?.throughDate !== data.throughDate) {
          fail('already-exists', 'This request ID belongs to a different reset.');
        }
        return view(saved);
      }
      if (state.data()?.activeRequestId) fail('failed-precondition', 'A billing reset is already in progress for this company. Reopen Billing reset to resume it.');
      const name = request.auth.token?.name;
      const actorName = typeof name === 'string' && name.trim() ? name.trim() : 'Platform administrator';
      const cutoff = companySnap.readTime;
      const run = { requestId: data.requestId, scope: data.scope, actorUserId: request.auth.uid, actorName,
        startedAt: FieldValue.serverTimestamp(), deletedCount: 0, updatedCount: 0, stage: 0, cursor: null, childCursor: null,
        ...(dated ? { cutoff, dateWindow: dateWindow(data.throughDate, companySnap.data(), cutoff.toDate()) } : {}) };
      const checking = dated || resetsCustomerBilling(data.scope);
      tx.set(control, { activeRequestId: data.requestId, activeScope: data.scope }, { merge: true });
      const progress = checking ? { status: 'checking' } : startDeleting(tx, company, control, run, cutoff, state.data()?.laborHistoryResetAt);
      tx.create(ref, { ...run, ...progress });
      return view({ ...run, ...progress });
    });
    let result = initial;
    const deadline = Date.now() + 15000;
    for (let index = 0; index < 40 && Date.now() < deadline; index++) {
      if (!['checking', 'deleting'].includes(result.status) || result.message) break;
      result = await step(company, control, ref);
    }
    return result;
  };
}

module.exports = { createCompanyBillingReset };
