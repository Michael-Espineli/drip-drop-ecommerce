const { fail, key } = require('./companyActor');

const agreementServiceHeld = record => ['pausing', 'paused', 'resuming', 'ending', 'ended'].includes(record?.serviceLifecycle?.status || record?.agreementServiceStatus);
const agreementServiceClosed = agreement => ['canceled', 'cancelled', 'expired', 'superseded', 'rejected'].includes(key(agreement?.status));
const customerBillingEnabled = company => company?.customerBillingEnabled ?? (company?.salesBillingEnabled === true || company?.salesBillingAutomationEnabled === true);

function assertAgreementServiceActive(agreement) {
  if (agreementServiceHeld(agreement) || agreementServiceClosed(agreement)) {
    fail('failed-precondition', 'This service agreement is paused or ended. Review the agreement before starting service or billing.');
  }
}

async function readRecurringAgreement(reader, db, companyId, record, { allowMissing = false } = {}) {
  const subscriptionId = record.salesBillingSubscriptionId;
  let agreementId = record.salesAgreementId || record.serviceAgreementId;
  if (!agreementId && subscriptionId) {
    const sub = (await reader.get(db.collection('salesBillingSubscriptions').doc(subscriptionId))).data();
    if (sub && sub.companyId === companyId && (!record.customerId || sub.customerId === record.customerId)) agreementId = sub.agreementId;
  }
  if (!agreementId) return null;
  const agreement = await reader.get(db.collection('salesAgreements').doc(agreementId));
  if (!agreement.exists && allowMissing) return null;
  if (!agreement.exists || agreement.data().companyId !== companyId || (record.customerId && agreement.data().customerId !== record.customerId)) {
    fail('failed-precondition', 'The linked service agreement could not be verified. Review the recurring service setup.');
  }
  return agreement.data();
}

module.exports = { agreementServiceHeld, agreementServiceClosed, assertAgreementServiceActive, readRecurringAgreement, customerBillingEnabled };
