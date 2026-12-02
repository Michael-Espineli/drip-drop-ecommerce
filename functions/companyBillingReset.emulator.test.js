const { after, test } = require('node:test');
const assert = require('node:assert/strict');
const admin = require('firebase-admin');
const { initializeApp, deleteApp } = require('firebase/app');
const { getFirestore, connectFirestoreEmulator, doc, setDoc, updateDoc, terminate } = require('firebase/firestore');
const { createCompanyBillingReset } = require('./companyBillingReset');
const { createPayrollWorkflow } = require('./payrollWorkflow');
const { PLATFORM_OWNER_UID } = require('./platformAccess');

const projectId = 'demo-company-billing-reset';
if (!process.env.FIRESTORE_EMULATOR_HOST || process.env.GCLOUD_PROJECT !== projectId) {
  throw new Error('Run with the disposable company billing reset emulator.');
}
const app = admin.initializeApp({ projectId });
const db = app.firestore();
const invoke = createCompanyBillingReset(db);
const auth = { uid: 'platform-admin', token: { admin: true } };
const request = (companyId, scope, requestId = 'billing-reset-request-1') => ({
  auth, data: { action: 'reset', companyId, scope, requestId, confirmation: `RESET ${companyId}` },
});
const datedRequest = (companyId, scope, throughDate = '2025-03-09') => {
  const input = request(companyId, scope);
  return { ...input, data: { ...input.data, action: 'resetThroughDate', throughDate } };
};
const seed = async records => {
  const batch = db.batch();
  for (const [path, value] of Object.entries(records)) batch.set(db.doc(path), value);
  await batch.commit();
};
const read = async path => (await db.doc(path).get()).data();
async function finish(input, result) {
  for (let index = 0; index < 15; index++) {
    if (!result || ['checking', 'deleting'].includes(result.status)) {
      result = await invoke(input);
    }
    if (result.message || result.status === 'complete') return result;
  }
  throw new Error('Reset failed to finish.');
}

test('platform authority and target-specific confirmation are required', async () => {
  await seed({ 'companies/permissions': { ownerId: 'ordinary-owner' }, 'companies/permissions/technicianPayLineItems/old': { totalAmountCents: 100 } });
  const input = request('permissions', 'laborHistory');
  await assert.rejects(invoke({ ...input, auth: null }), { code: 'unauthenticated' });
  await assert.rejects(invoke({ ...input, auth: { uid: 'ordinary-owner', token: { accountType: 'Admin' } } }), { code: 'permission-denied' });
  await assert.rejects(invoke({ ...input, data: { ...input.data, confirmation: 'RESET wrong-company' } }), { code: 'invalid-argument' });
  assert.ok(await read('companies/permissions/technicianPayLineItems/old'));
});

test('Firestore clients cannot forge reset state or agreement reset markers', async () => {
  await seed({
    'companies/rule-check': { ownerId: PLATFORM_OWNER_UID },
    'salesAgreements/rule-check': { companyId: 'rule-check', status: 'accepted' },
  });
  const client = initializeApp({ projectId, apiKey: 'test' }, 'billing-reset-rules');
  const store = getFirestore(client);
  const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
  connectFirestoreEmulator(store, host, Number(port), { mockUserToken: { sub: PLATFORM_OWNER_UID, user_id: PLATFORM_OWNER_UID } });
  try {
    await updateDoc(doc(store, 'salesAgreements/rule-check'), { notes: 'Allowed update' });
    await assert.rejects(setDoc(doc(store, 'adminCompanyBillingResets/rule-check'), { activeRequestId: 'forged' }), { code: 'permission-denied' });
    await assert.rejects(updateDoc(doc(store, 'salesAgreements/rule-check'), { customerBillingResetAt: new Date() }), { code: 'permission-denied' });
  } finally {
    await terminate(store);
    await deleteApp(client);
  }
});

test('labor history pages past the batch size and leaves payroll setup and customer billing in place', async () => {
  const company = 'companies/labor';
  await seed({
    [company]: { ownerId: 'owner' },
    [company + '/technicianPayStatements/old']: { lineItemIds: ['0'] },
    [company + '/payrollRuns/period']: { status: 'ready' },
    [company + '/paySettings/main']: { payrollEnabled: false },
    [company + '/serviceStops/old']: { status: 'Finished', completedAt: new Date('2024-01-01') },
    [company + '/settings/payStatements']: { increment: 4 },
    'salesInvoices/labor': { companyId: 'labor', status: 'paid' },
    'companies/untouched/technicianPayLineItems/keep': { totalAmountCents: 10000 },
    ...Object.fromEntries(Array.from({ length: 185 }, (_, index) => [company + '/technicianPayLineItems/' + index, { totalAmountCents: 100 }])),
  });
  const input = request('labor', 'laborHistory');
  const done = await finish(input);
  assert.equal(done.status, 'complete');
  assert.equal(done.deletedCount, 188);
  assert.deepEqual(await invoke(input), done);
  assert.deepEqual(await read(company + '/paySettings/main'), { payrollEnabled: false });
  assert.ok(await read('salesInvoices/labor'));
  assert.ok(await read('companies/untouched/technicianPayLineItems/keep'));
  assert.equal((await db.collection(company + '/technicianPayLineItems').get()).size, 0);
  assert.ok(await read(company + '/companyHistory/billing_reset_billing-reset-request-1'));
  const summary = await createPayrollWorkflow(db).reconcileStop('labor', 'old');
  assert.equal(summary.skippedHistoricalWork, true);
});

test('payroll settings return to company defaults without deleting pay records', async () => {
  const company = 'companies/setup';
  await seed({
    [company]: { payrollEnabled: false, customerBillingEnabled: true },
    [company + '/settings/companyWide']: { otherSetting: 'keep', payrollEnabled: false },
    [company + '/paySettings/main']: { payrollEnabled: false, payMode: 'hourlyOnly' },
    [company + '/companyPayTypes/system_recurring_service_stop']: { name: 'Custom' },
    [company + '/companyPayTypes/custom']: { name: 'Custom' },
    [company + '/technicianRates/rate']: { amountCents: 100 },
    [company + '/payrollSchedules/main']: { mode: 'automatic' },
    [company + '/technicianPayLineItems/old']: { totalAmountCents: 1900 },
    [company + '/technicianPayStatements/old']: { lineItemIds: ['old'] },
  });
  assert.equal((await finish(request('setup', 'payrollSettings'))).status, 'complete');
  assert.equal((await read(company + '/paySettings/main')).payMode, 'productionOnly');
  assert.equal((await read(company + '/companyPayTypes/system_recurring_service_stop')).name, 'Residential');
  assert.equal(await read(company + '/companyPayTypes/custom'), undefined);
  assert.equal(await read(company + '/technicianRates/rate'), undefined);
  assert.equal(await read(company + '/payrollSchedules/main'), undefined);
  assert.equal((await read(company + '/settings/companyWide')).otherSetting, 'keep');
  assert.equal((await read(company)).customerBillingEnabled, true);
  assert.ok(await read(company + '/technicianPayLineItems/old'));
  assert.ok(await read(company + '/technicianPayStatements/old'));
});

test('open Stripe activity blocks the entire combined reset before any scope is deleted', async () => {
  const company = 'companies/blocked';
  await seed({
    [company]: { customerBillingEnabled: true },
    [company + '/technicianPayLineItems/old']: { totalAmountCents: 100 },
    'salesInvoices/blocking': { companyId: 'blocked', status: 'open' },
    'salesInvoices/blocking/portalPaymentAttempts/checkout': { status: 'open' },
  });
  const input = request('blocked', 'all');
  const result = await finish(input);
  assert.equal(result.status, 'blocked');
  assert.match(result.message, /open payment activity/);
  assert.ok(await read(company + '/technicianPayLineItems/old'));
  assert.ok(await read('salesInvoices/blocking'));
  assert.equal((await read(company)).customerBillingEnabled, true);
  assert.equal((await invoke({ auth, data: { action: 'status', companyId: 'blocked' } })).active, null);
});

test('customer billing deletes owned records and children while preserving source operations and platform billing', async () => {
  const company = 'companies/customer';
  await seed({
    [company]: { stripeSubscriptionId: 'sub_platform', stripeConnectedAccountId: 'acct_keep', customerBillingEnabled: true },
    [company + '/subscriptions/platform']: { stripeSubscriptionId: 'sub_platform' },
    [company + '/workOrders/job']: { status: 'Finished', salesInvoiceId: 'customer-invoice', invoiceRef: 'customer-invoice' },
    [company + '/technicianPayLineItems/old']: { totalAmountCents: 100 },
    'salesInvoices/customer-invoice': { companyId: 'customer', status: 'paid', stripeInvoiceId: 'in_closed' },
    'salesInvoices/customer-invoice/portalPaymentAttempts/settled': { status: 'posted' },
    'salesInvoices/customer-invoice/companyCommands/command': { status: 'complete' },
    'salesInvoices/other-invoice': { companyId: 'other', status: 'open', stripeInvoiceId: 'in_other' },
    'salesPayments/customer-payment': { companyId: 'customer', status: 'posted' },
    'salesPayments/customer-payment/receiptDeliveries/sent': { status: 'sent' },
    'salesBillingSubscriptions/customer-plan': { companyId: 'customer', status: 'active', manualBillingEnabled: true },
    'salesAgreements/customer-agreement': { companyId: 'customer', status: 'accepted', billingSubscriptionId: 'customer-plan', onboardingBilling: { collectionMethod: 'invoice' } },
    'salesPaymentProfiles/customer': { companyId: 'customer' },
    'salesPaymentProfiles/customer/setupAttempts/saved': { status: 'succeeded' },
    'salesPaymentProfiles/customer/methods/card': { status: 'ready' },
  });
  const input = request('customer', 'customerBilling');
  const done = await finish(input);
  assert.equal(done.status, 'complete');
  for (const path of ['salesInvoices/customer-invoice', 'salesInvoices/customer-invoice/portalPaymentAttempts/settled',
    'salesInvoices/customer-invoice/companyCommands/command', 'salesPayments/customer-payment',
    'salesPayments/customer-payment/receiptDeliveries/sent', 'salesBillingSubscriptions/customer-plan',
    'salesPaymentProfiles/customer/setupAttempts/saved', 'salesPaymentProfiles/customer/methods/card']) {
    assert.equal(await read(path), undefined, path);
  }
  assert.deepEqual(await read(company + '/workOrders/job'), { status: 'Finished' });
  const agreement = await read('salesAgreements/customer-agreement');
  assert.equal(agreement.status, 'accepted');
  assert.equal(agreement.billingSubscriptionId, undefined);
  assert.equal(agreement.onboardingBilling, undefined);
  assert.ok(agreement.customerBillingResetAt);
  assert.ok(await read('salesInvoices/other-invoice'));
  assert.ok(await read(company + '/technicianPayLineItems/old'));
  assert.ok(await read(company + '/subscriptions/platform'));
  assert.equal((await read(company)).stripeSubscriptionId, 'sub_platform');
  assert.equal((await read(company)).stripeConnectedAccountId, 'acct_keep');
  assert.equal((await read(company)).customerBillingEnabled, false);
});

test('a combined reset resumes across calls and combines all three scopes', async () => {
  const company = 'companies/combined';
  await seed({
    [company]: { customerBillingEnabled: true },
    [company + '/technicianPayLineItems/old']: { totalAmountCents: 100 },
    [company + '/technicianRates/old']: { amountCents: 100 },
    ...Object.fromEntries(Array.from({ length: 42 }, (_, index) => [
      'salesBillingSubscriptions/combined-' + index, { companyId: 'combined', status: 'draft' },
    ])),
  });
  const input = request('combined', 'all');
  const started = await invoke(input);
  assert.equal(started.status, 'checking');
  const status = await invoke({ auth, data: { action: 'status', companyId: 'combined' } });
  assert.equal(status.active.requestId, input.data.requestId);
  await assert.rejects(invoke(request('combined', 'laborHistory', 'billing-reset-request-2')), { code: 'failed-precondition' });
  assert.equal((await finish(input, started)).status, 'complete');
  assert.equal(await read(company + '/technicianPayLineItems/old'), undefined);
  assert.equal(await read(company + '/technicianRates/old'), undefined);
  assert.equal(await read('salesBillingSubscriptions/combined-41'), undefined);
  assert.equal((await read(company + '/paySettings/main')).payMode, 'productionOnly');
});

test('dated labor reset includes the full local day and retains later history and numbering', async () => {
  const company = 'companies/labor-date';
  const lastMoment = new Date('2025-03-10T06:59:59.999Z');
  const nextDay = new Date('2025-03-10T07:00:00.000Z');
  const oldDay = new Date('2025-03-01T08:00:00.000Z');
  await seed({
    [company]: { timeZone: 'America/Los_Angeles' },
    [company + '/technicianPayLineItems/last']: { completedDate: lastMoment },
    [company + '/technicianPayLineItems/next']: { completedDate: nextDay },
    [company + '/technicianPayLineItems/undated']: { totalAmountCents: 1900 },
    [company + '/technicianPayStatements/old']: { startDate: oldDay, endDate: lastMoment, lineItemIds: ['last'] },
    [company + '/technicianPayStatements/new']: { startDate: nextDay, endDate: new Date('2025-03-10T23:59:59Z'), lineItemIds: ['next'] },
    [company + '/payrollRuns/old']: { startDay: '2025-03-01', endDay: '2025-03-10' },
    [company + '/payrollRuns/new']: { startDay: '2025-03-10', endDay: '2025-03-17' },
    [company + '/settings/payStatements']: { increment: 9 },
    [company + '/serviceStops/old']: { status: 'Finished', completedAt: lastMoment },
    [company + '/serviceStops/new']: { status: 'Finished', completedAt: nextDay },
  });
  const input = datedRequest('labor-date', 'laborHistory');
  await assert.rejects(invoke(datedRequest('labor-date', 'laborHistory', '2025-02-29')), { code: 'invalid-argument' });
  const done = await finish(input);
  assert.equal(done.status, 'complete');
  assert.equal(done.throughDate, '2025-03-09');
  assert.equal(done.timeZone, 'America/Los_Angeles');
  assert.equal(done.deletedCount, 3);
  assert.equal(await read(company + '/technicianPayLineItems/last'), undefined);
  assert.ok(await read(company + '/technicianPayLineItems/next'));
  assert.ok(await read(company + '/technicianPayLineItems/undated'));
  assert.ok(await read(company + '/technicianPayStatements/new'));
  assert.ok(await read(company + '/payrollRuns/new'));
  assert.equal((await read(company + '/settings/payStatements')).increment, 9);
  assert.match((await read(company + '/companyHistory/billing_reset_billing-reset-request-1')).description, /through 2025-03-09/);
  assert.equal((await createPayrollWorkflow(db).reconcileStop('labor-date', 'old')).skippedHistoricalWork, true);
  assert.equal((await createPayrollWorkflow(db).reconcileStop('labor-date', 'new')).skippedHistoricalWork, undefined);
  await assert.rejects(invoke(datedRequest('labor-date', 'laborHistory', '2025-03-10')), { code: 'already-exists' });
});

test('dated resets stop before deletion when a pay period crosses the cutoff', async () => {
  await seed({
    'companies/date-split': { timeZone: 'America/Los_Angeles', customerBillingEnabled: true },
    'companies/date-split/technicianPayLineItems/old': { completedDate: new Date('2025-03-09T12:00:00Z') },
    'companies/date-split/payrollRuns/period': { startDay: '2025-03-01', endDay: '2025-03-11' },
    'salesInvoices/date-split': { companyId: 'date-split', createdAt: new Date('2025-03-01T12:00:00Z') },
  });
  const result = await finish(datedRequest('date-split', 'all'));
  assert.equal(result.status, 'blocked');
  assert.match(result.message, /splits a payroll run/);
  assert.ok(await read('companies/date-split/technicianPayLineItems/old'));
  assert.ok(await read('salesInvoices/date-split'));
  assert.equal((await read('companies/date-split')).customerBillingEnabled, true);
});

test('dated customer reset clears matching invoices and their links only', async () => {
  const original = new Date('2025-03-09T12:00:00Z');
  const later = new Date('2025-03-10T12:00:00Z');
  await seed({
    'companies/dated-customer': { timeZone: 'America/Los_Angeles', customerBillingEnabled: true },
    'companies/dated-customer/workOrders/old': { salesInvoiceId: 'date-old', status: 'Finished' },
    'companies/dated-customer/workOrders/new': { salesInvoiceId: 'date-new', status: 'Finished' },
    'salesInvoices/date-old': { companyId: 'dated-customer', billingPeriodStart: original, createdAt: later, status: 'paid' },
    'salesInvoices/date-new': { companyId: 'dated-customer', createdAt: later, status: 'open', stripeInvoiceId: 'in_new' },
    'salesPayments/date-old': { companyId: 'dated-customer', invoiceId: 'date-old', receivedAt: original, status: 'posted' },
    'salesPaymentEvents/date-old': { companyId: 'dated-customer', paymentId: 'date-old', createdAt: original },
    'salesBillingSubscriptions/date-plan': { companyId: 'dated-customer', createdAt: original, status: 'active', manualBillingEnabled: true },
    'salesPaymentProfiles/date-profile': { companyId: 'dated-customer', createdAt: original },
  });
  const result = await finish(datedRequest('dated-customer', 'customerBilling'));
  assert.equal(result.status, 'complete');
  assert.equal(await read('salesInvoices/date-old'), undefined);
  assert.equal(await read('salesPayments/date-old'), undefined);
  assert.equal(await read('salesPaymentEvents/date-old'), undefined);
  assert.equal((await read('companies/dated-customer/workOrders/old')).salesInvoiceId, undefined);
  assert.equal((await read('companies/dated-customer/workOrders/new')).salesInvoiceId, 'date-new');
  assert.ok(await read('salesInvoices/date-new'));
  assert.ok(await read('salesBillingSubscriptions/date-plan'));
  assert.ok(await read('salesPaymentProfiles/date-profile'));
  assert.equal((await read('companies/dated-customer')).customerBillingEnabled, true);
});

test('dated customer reset will not delete a later payment attached to an earlier invoice', async () => {
  await seed({
    'companies/payment-date-split': { timeZone: 'America/Los_Angeles' },
    'salesInvoices/payment-date-split': { companyId: 'payment-date-split', createdAt: new Date('2025-03-09T12:00:00Z') },
    'salesPayments/payment-date-split': { companyId: 'payment-date-split', invoiceId: 'payment-date-split', receivedAt: new Date('2025-03-10T07:00:00Z'), status: 'posted' },
  });
  const result = await finish(datedRequest('payment-date-split', 'customerBilling'));
  assert.equal(result.status, 'blocked');
  assert.match(result.message, /payment activity after the selected date/);
  assert.ok(await read('salesInvoices/payment-date-split'));
  assert.ok(await read('salesPayments/payment-date-split'));
});

test('dated combined reset applies the cutoff to both histories and restores company-wide payroll settings', async () => {
  const company = 'companies/combined-date';
  const earlier = new Date('2025-03-09T12:00:00Z');
  const later = new Date('2025-03-10T12:00:00Z');
  await seed({
    [company]: { timeZone: 'America/Los_Angeles', customerBillingEnabled: true },
    [company + '/paySettings/main']: { payMode: 'hourlyOnly' },
    [company + '/technicianRates/custom']: { amountCents: 2200 },
    [company + '/technicianPayLineItems/old']: { completedDate: earlier },
    [company + '/technicianPayLineItems/new']: { completedDate: later },
    'salesInvoices/combined-date-old': { companyId: 'combined-date', createdAt: earlier },
    'salesInvoices/combined-date-new': { companyId: 'combined-date', createdAt: later },
  });
  const result = await finish(datedRequest('combined-date', 'all'));
  assert.equal(result.status, 'complete');
  assert.equal(await read(company + '/technicianPayLineItems/old'), undefined);
  assert.ok(await read(company + '/technicianPayLineItems/new'));
  assert.equal(await read('salesInvoices/combined-date-old'), undefined);
  assert.ok(await read('salesInvoices/combined-date-new'));
  assert.equal(await read(company + '/technicianRates/custom'), undefined);
  assert.equal((await read(company + '/paySettings/main')).payMode, 'productionOnly');
  assert.equal((await read(company)).customerBillingEnabled, true);
});

after(() => app.delete());
