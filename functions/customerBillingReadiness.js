const { onCall } = require('firebase-functions/v2/https');
const admin = require('firebase-admin');
const { requireBillingActor } = require('./billingAccess');
const { documentId, key } = require('./companyActor');

const excludedLegacyStatuses = new Set([
  'archived', 'canceled', 'cancelled', 'deleted', 'disabled', 'draft', 'expired', 'inactive', 'pending', 'revoked', 'void',
]);
const methodLookupBatchSize = 20;
const text = (value) => typeof value === 'string' ? value.trim() : '';

const createCustomerBillingReadiness = (db) => async (request) => {
  const companyId = documentId(request.data?.companyId, 'Company');
  const { company } = await requireBillingActor(db, companyId, request.auth?.uid, { manage: false });
  const accountId = text(company.stripeConnectedAccountId) || text(company.stripeConnectAccountId);
  const [legacy, saved] = await Promise.all([
    db.collection('salesBillingProfiles').where('companyId', '==', companyId)
      .select('customerId', 'customerUserId', 'status', 'active', 'isActive').get(),
    accountId ? db.collection('salesPaymentProfiles').where('companyId', '==', companyId)
      .where('stripeConnectedAccountId', '==', accountId).select('customerId', 'stripeCustomerId').get() : null,
  ]);

  const savedMethodCustomers = new Set();
  const savedProfiles = (saved?.docs || []).filter((doc) => text(doc.data().customerId) && text(doc.data().stripeCustomerId));
  for (let start = 0; start < savedProfiles.length; start += methodLookupBatchSize) {
    await Promise.all(savedProfiles.slice(start, start + methodLookupBatchSize).map(async (doc) => {
      // A setup attempt creates the profile before the processor confirms a method.
      const methods = await doc.ref.collection('methods').where('status', '==', 'ready').limit(1).select().get();
      if (!methods.empty) savedMethodCustomers.add(text(doc.data().customerId));
    }));
  }

  const profileCustomers = new Set(savedMethodCustomers);
  const legacyProfiles = legacy.docs.map((doc) => doc.data()).filter((profile) => (
    profile.active !== false && profile.isActive !== false && !excludedLegacyStatuses.has(key(profile.status))
  ));
  const customersByUserId = new Map(legacyProfiles.filter((profile) => text(profile.customerId) && text(profile.customerUserId))
    .map((profile) => [text(profile.customerUserId), text(profile.customerId)]));
  for (const profile of legacyProfiles) {
    const userId = text(profile.customerUserId);
    const customerId = text(profile.customerId) || customersByUserId.get(userId);
    if (customerId) profileCustomers.add(customerId);
    else if (userId) profileCustomers.add(`user/${userId}`);
  }

  return { billingProfileCount: profileCustomers.size, savedMethodCustomerCount: savedMethodCustomers.size };
};

exports.createCustomerBillingReadiness = createCustomerBillingReadiness;
exports.getCustomerBillingReadiness = onCall({ cors: true },
  (request) => createCustomerBillingReadiness(admin.firestore())(request));
