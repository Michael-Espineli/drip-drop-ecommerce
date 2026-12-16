const {fail} = require('./companyActor');
const {key} = require('./billingMath');
const { assertAgreementServiceActive, readRecurringAgreement } = require('./agreementServiceState');
function estimateOrJob(stop) {
  const category = key(stop.serviceStopTypeUseCaseRawValue || stop.category);
  return Boolean(stop.jobId || stop.workOrderId || ['estimate', 'serviceestimate', 'serviceagreementestimate', 'jobestimate', 'customerrelationship'].includes(category) || /estimate|survey|inspection/.test(key(stop.type)));
}
async function assertServiceOnboardingReady(reader, db, companyId, stop) {
  if (estimateOrJob(stop)) return;
  if (stop.agreementServiceHold) fail('failed-precondition', 'The service agreement is paused or ended for this visit.');
  const company = db.collection('companies').doc(companyId);
  if (!stop.startTime && !stop.startedAt) {
    const template = stop.recurringServiceStopId ? (await reader.get(company.collection('recurringServiceStop').doc(stop.recurringServiceStopId))).data() : null;
    const agreement = await readRecurringAgreement(reader, db, companyId, { ...template, ...stop,
      salesAgreementId: stop.salesAgreementId || template?.salesAgreementId,
      salesBillingSubscriptionId: stop.salesBillingSubscriptionId || template?.salesBillingSubscriptionId });
    assertAgreementServiceActive(agreement);
  }
  const [customer, location] = await Promise.all([
    stop.customerId ? reader.get(company.collection('customers').doc(stop.customerId)) : null,
    stop.serviceLocationId ? reader.get(company.collection('serviceLocations').doc(stop.serviceLocationId)) : null,
  ]);
  const gate = location?.data()?.serviceOnboarding;
  if ((customer?.data()?.onboardingRequired === true || gate?.required === true) && !customer?.data()?.firstServiceCompletedAt && !['ready', 'active'].includes(gate?.status))
    fail('failed-precondition', 'The office must complete agreement, billing, and service setup and release this customer before the first routine service.');
}
module.exports = {estimateOrJob, assertServiceOnboardingReady};
