const {fail} = require('./companyActor');
const {key} = require('./billingMath');
const { assertAgreementServiceActive, readRecurringAgreement } = require('./agreementServiceState');
const SERVICE_SETUP_CHECK_FAILED = 'Service setup could not be checked. Review the service stop and its recurring service setup.';
function estimateOrJob(stop) {
  const category = key(stop.serviceStopTypeUseCaseRawValue || stop.category);
  return Boolean(stop.jobId || stop.workOrderId ||
    ['estimate', 'serviceestimate', 'serviceagreementestimate', 'jobestimate', 'customerrelationship', 'startup'].includes(category) ||
    /estimate|survey|inspection|startup|newpool|newservice/.test(key(stop.type)));
}
async function assertServiceOnboardingReady(reader, db, companyId, stop, { checkRecordedVisit = false } = {}) {
  if (estimateOrJob(stop)) return;
  if (stop.agreementServiceHold) fail('failed-precondition', 'The service agreement is paused or ended for this visit.');
  const company = db.collection('companies').doc(companyId);
  if (checkRecordedVisit || (!stop.startTime && !stop.startedAt)) {
    const recurringId = stop.recurringServiceStopId || (checkRecordedVisit ? stop.recurringStopId : null);
    if (recurringId && (typeof recurringId !== 'string' || recurringId.includes('/') || ['.', '..'].includes(recurringId))) {
      fail('failed-precondition', 'The linked recurring service stop could not be verified. Review the recurring service setup.');
    }
    const template = recurringId ? (await reader.get(company.collection('recurringServiceStop').doc(recurringId))).data() : null;
    if (checkRecordedVisit && recurringId && !template) {
      fail('failed-precondition', 'The linked recurring service stop could not be verified. Review the recurring service setup.');
    }
    const record = { ...template, ...stop, salesAgreementId: stop.salesAgreementId || template?.salesAgreementId,
      salesBillingSubscriptionId: stop.salesBillingSubscriptionId || template?.salesBillingSubscriptionId };
    if (checkRecordedVisit) record.salesAgreementId = stop.salesAgreementId || stop.serviceAgreementId || template?.salesAgreementId || template?.serviceAgreementId;
    const agreement = await readRecurringAgreement(reader, db, companyId, record, { verifySubscription: checkRecordedVisit });
    assertAgreementServiceActive(agreement);
  }
  const [customer, location] = await Promise.all([
    stop.customerId ? reader.get(company.collection('customers').doc(stop.customerId)) : null,
    stop.serviceLocationId ? reader.get(company.collection('serviceLocations').doc(stop.serviceLocationId)) : null,
  ]);
  const gate = location?.data()?.serviceOnboarding;
  if ((customer?.data()?.onboardingRequired === true || gate?.required === true) && !customer?.data()?.firstServiceCompletedAt && !['ready', 'active'].includes(gate?.status))
    fail('failed-precondition', 'The office must complete agreement, billing, and service setup to release this customer. Service work can still be recorded.');
}

async function serviceSetupWarning(reader, db, companyId, stop, options) {
  try {
    await assertServiceOnboardingReady(reader, db, companyId, stop, options);
    return '';
  } catch (error) {
    if (error.code !== 'failed-precondition') throw error;
    return error.message;
  }
}

module.exports = {estimateOrJob, assertServiceOnboardingReady, serviceSetupWarning, SERVICE_SETUP_CHECK_FAILED};
