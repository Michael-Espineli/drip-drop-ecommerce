const { date } = require('./routeState');
const { fail } = require('./companyActor');

const resetStateRef = (db, companyId) => db.collection('adminCompanyBillingResets').doc(companyId);
const resetsLabor = scope => scope === 'all' || scope === 'laborHistory';
const resetsPayrollSettings = scope => scope === 'all' || scope === 'payrollSettings';
const resetsCustomerBilling = scope => scope === 'all' || scope === 'customerBilling';

async function customerBillingResetActive(db, reader, companyId) {
  const state = (await reader.get(resetStateRef(db, companyId))).data();
  return Boolean(state?.activeRequestId && resetsCustomerBilling(state.activeScope));
}

async function assertCustomerBillingResetIdle(db, reader, companyId) {
  if (await customerBillingResetActive(db, reader, companyId)) {
    fail('failed-precondition', 'Customer billing is being reset. Try again after the reset completes.');
  }
}

async function skipPayrollSettingsResetEvent(db, event) {
  const { companyId } = event.params;
  const eventTime = date(event.data?.after?.updateTime || event.time);
  if (!eventTime) return false;
  const state = (await resetStateRef(db, companyId).get()).data();
  const startedAt = date(state?.payrollSettingsResetStartedAt);
  const completedAt = date(state?.payrollSettingsResetCompletedAt);
  return Boolean(startedAt && eventTime >= startedAt && (!completedAt || eventTime <= completedAt));
}

module.exports = {
  resetStateRef, resetsLabor, resetsPayrollSettings, resetsCustomerBilling,
  customerBillingResetActive, assertCustomerBillingResetIdle, skipPayrollSettingsResetEvent,
};
