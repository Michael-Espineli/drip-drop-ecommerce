const { fail, key } = require('./companyActor');

const agreementServiceHeld = record => ['pausing', 'paused', 'resuming', 'ending', 'ended'].includes(record?.serviceLifecycle?.status || record?.agreementServiceStatus);
const agreementServiceClosed = agreement => ['canceled', 'cancelled', 'expired', 'superseded', 'rejected'].includes(key(agreement?.status));
const customerBillingEnabled = company => company?.customerBillingEnabled ?? (company?.salesBillingEnabled === true || company?.salesBillingAutomationEnabled === true);

function assertAgreementServiceActive(agreement) {
  if (agreementServiceHeld(agreement) || agreementServiceClosed(agreement)) {
    fail('failed-precondition', 'This service agreement is paused or ended. Review the agreement before starting service or billing.');
  }
}

const usableLinkId = id => typeof id === 'string' && id.length > 0 && id.length <= 500 && !id.includes('/') && !['.', '..'].includes(id);
const invalidAgreementLinkMessage = 'The linked service agreement could not be verified. Review the recurring service setup.';
const invalidBillingLinkMessage = 'The linked billing plan could not be verified. Review the recurring service setup.';
const invalidAgreementLink = () => fail('failed-precondition', invalidAgreementLinkMessage);
const isInvalidRecurringAgreementLink = error => error?.code === 'failed-precondition' &&
  [invalidAgreementLinkMessage, invalidBillingLinkMessage].includes(error.message);
const recurringServiceLinksMatch = (before, after) =>
  ['customerId', 'serviceLocationId', 'salesAgreementId', 'serviceAgreementId', 'salesBillingSubscriptionId']
    .every(field => (before[field] ?? '') === (after[field] ?? ''));

async function readRecurringAgreement(reader, db, companyId, record, { allowMissing = false, verifySubscription = false } = {}) {
  const subscriptionId = record.salesBillingSubscriptionId;
  let agreementId = record.salesAgreementId || record.serviceAgreementId;
  if (subscriptionId && (!agreementId || verifySubscription)) {
    if (!usableLinkId(subscriptionId)) fail('failed-precondition', invalidBillingLinkMessage);
    const sub = (await reader.get(db.collection('salesBillingSubscriptions').doc(subscriptionId))).data();
    const validSubscription = sub && sub.companyId === companyId && (!record.customerId || sub.customerId === record.customerId);
    if (verifySubscription && (!validSubscription || (agreementId && sub.agreementId && sub.agreementId !== agreementId))) {
      fail('failed-precondition', invalidBillingLinkMessage);
    }
    if (!agreementId && validSubscription) agreementId = sub.agreementId;
  }
  if (!agreementId) return null;
  if (!usableLinkId(agreementId)) invalidAgreementLink();
  const agreement = await reader.get(db.collection('salesAgreements').doc(agreementId));
  if (!agreement.exists && allowMissing) return null;
  if (!agreement.exists || agreement.data().companyId !== companyId || (record.customerId && agreement.data().customerId !== record.customerId)) {
    invalidAgreementLink();
  }
  return agreement.data();
}

async function readAgreementForExistingSchedule(reader, db, companyId, record) {
  try {
    // Resolve a direct agreement independently so a stale billing link can't hide a pause.
    const verifySubscription = !record.salesAgreementId && !record.serviceAgreementId;
    return { agreement: await readRecurringAgreement(reader, db, companyId, record, { verifySubscription }) };
  } catch (error) {
    if (!isInvalidRecurringAgreementLink(error)) throw error;
    return { agreement: null, warning: error.message };
  }
}

module.exports = { agreementServiceHeld, agreementServiceClosed, assertAgreementServiceActive, readRecurringAgreement, readAgreementForExistingSchedule, recurringServiceLinksMatch, usableLinkId, customerBillingEnabled };
