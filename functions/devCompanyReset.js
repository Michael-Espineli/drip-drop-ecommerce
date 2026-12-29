const { getAuth } = require('firebase-admin/auth');
const { getStorage } = require('firebase-admin/storage');
const { FieldValue } = require('firebase-admin/firestore');
const { documentId, fail } = require('./companyActor');
const { mockCompanyKey, requireDevProject } = require('./devCompanyMockData');
const { withDevCompanyDataLock } = require('./devCompanyDataLock');

const PAGE_SIZE = 100;
const sharedCompanyCollections = [
  'linkedInvite', 'invites', 'chats', 'messages',
  'homeownerServiceRequests', 'homeownerRepairRequests', 'customerPartApprovals',
  'salesInvoices', 'salesPayments', 'salesPaymentProfiles', 'salesBillingProfiles',
  'salesBillingSubscriptions', 'salesAgreements', 'salesInvoiceEvents', 'salesPaymentEvents',
  'salesPaymentAdjustments', 'billingEmailQueue', 'recurringPartCharges', 'recurringChemicalCharges',
  'recurringChemicalInvoiceBatches', 'contracts', 'recurringContracts', 'laborContracts',
  'invoices', 'serviceStops', 'workOrders', 'poolHistoryShares', 'quickBooksSandboxOAuthStates',
];
const companyProjections = [
  'homeownerServiceLocations', 'homeownerBodiesOfWater', 'homeownerEquipment',
  'homeownerServiceStops', 'homeownerStopData', 'stopData',
];
const companyDocuments = [
  'billingReminderPolicies', 'chemicalBillingPolicies', 'chemicalInvoiceReviewPolicies', 'devMockBillingScenarios',
  'quickBooksSandboxConnections', 'companyUserPerformanceReviews', 'companyEmailVerifications',
];
const platformCollections = new Set(['subscriptions', 'checkoutAttempts']);
const adminCollections = ['adminNotes', 'companyHistory'];

async function deleteMatching(db, query, predicate = () => true) {
  let cursor = null;
  do {
    const page = await (cursor ? query.startAfter(cursor) : query).limit(PAGE_SIZE).get();
    for (let index = 0; index < page.docs.length; index += 10) {
      const results = await Promise.allSettled(page.docs.slice(index, index + 10).filter(doc => predicate(doc.data()))
        .map(doc => db.recursiveDelete(doc.ref)));
      const failure = results.find(result => result.status === 'rejected');
      if (failure) throw failure.reason;
    }
    cursor = page.size === PAGE_SIZE ? page.docs.at(-1) : null;
  } while (cursor);
}

function createCompanyWorkspaceReset(db, {
  restoreDefaults, authAdmin = getAuth, adminDemo = false,
  deleteCompanyFiles = companyId => getStorage().bucket().deleteFiles({ prefix: `companies/${companyId}/` }),
}) {
  async function removeMemberAccess(companyRef, ownerId) {
    const members = await companyRef.collection('companyUsers').get();
    for (let index = 0; index < members.docs.length; index += 100) {
      const batch = db.batch();
      for (const member of members.docs.slice(index, index + 100)) {
        const uid = member.data().userId;
        if (typeof uid !== 'string' || !uid || uid === ownerId || uid.includes('/') || ['.', '..'].includes(uid)) continue;
        batch.delete(db.doc(`users/${uid}/userAccess/${companyRef.id}`));
      }
      await batch.commit();
    }
  }

  async function removeMockHomeowner(companyId) {
    const key = mockCompanyKey(companyId), uid = `dev_mock_${key}_homeowner`;
    const profile = db.collection('users').doc(uid);
    const email = `peter.parker@${key}.example.test`;
    const saved = (await profile.get()).data();
    if (saved && (saved.devMockData !== true || saved.email !== email)) return;
    const auth = authAdmin();
    const user = await auth.getUser(uid).catch(error => {
      if (error.code === 'auth/user-not-found') return null;
      throw error;
    });
    if (user && user.email !== email) return;
    if (user) await auth.deleteUser(uid);
    if (saved) await db.recursiveDelete(profile);
  }

  return async (companyId, company) => {
    const ownerId = company.ownerId;
    const companyRef = db.collection('companies').doc(companyId);
    await removeMemberAccess(companyRef, ownerId);
    // Remove sources first so delayed publishing, scheduling and pipeline events cannot repopulate the reset company.
    await deleteMatching(db, db.collection('customerCompanyRelationships').where('companyId', '==', companyId));
    for (const name of sharedCompanyCollections) {
      await deleteMatching(db, db.collection(name).where('companyId', '==', companyId));
    }
    for (const name of ['recurringServiceStop', 'customers', 'workOrders']) {
      await db.recursiveDelete(companyRef.collection(name));
    }
    const nested = await companyRef.listCollections();
    for (const collection of nested) {
      if (!platformCollections.has(collection.id) && !(adminDemo && adminCollections.includes(collection.id))) {
        await db.recursiveDelete(collection);
      }
    }
    for (const name of companyProjections) {
      await deleteMatching(db, db.collection(name).where('companyId', '==', companyId),
        value => value.source === 'company' || value.devMockData === true);
    }
    for (const name of companyDocuments) await db.recursiveDelete(db.collection(name).doc(companyId));
    if (!adminDemo) await removeMockHomeowner(companyId);
    await deleteCompanyFiles(companyId);

    const companyName = company.name || company.companyName || (adminDemo ? 'Demo company' : 'Development company');
    const now = FieldValue.serverTimestamp(), dateCreated = new Date();
    const batch = db.batch();
    await restoreDefaults({
      firestore: db, batch, companyRef, companyName, ownerId, ownerName: company.ownerName || '',
      now, dateCreated, startupOptions: { mode: 'defaults', defaults: { userOnboarding: true, weeklyService: true, waterChemistry: true, payroll: true } },
      ...(adminDemo ? { refreshUniversalTemplates: false } : {}),
    });
    batch.set(companyRef, {
      customerBillingEnabled: false, salesBillingEnabled: false, salesBillingAutomationEnabled: false,
      partApprovalAutoSendInvoices: false, shoppingItemInstallInvoiceAutomationEnabled: false,
      salesCreateBillingSubscriptionOnAcceptanceDefault: true, payrollEnabled: true,
      companyPayrollEnabled: FieldValue.delete(), payrollDisabled: FieldValue.delete(),
      customerPortalConfigurationId: FieldValue.delete(),
      [adminDemo ? 'demoLastResetAt' : 'devLastResetAt']: now, hideFromBrowse: true,
    }, { merge: true });
    batch.set(db.doc(`users/${ownerId}/userAccess/${companyId}`), {
      id: companyId, companyId, companyName, roleId: '1', roleName: 'Owner', dateCreated,
    });
    await batch.commit();
    return { reset: true };
  };
}

function createDevCompanyReset(db, { projectId, ...options }) {
  const reset = createCompanyWorkspaceReset(db, options);
  return async ({ auth, data = {} }) => {
    requireDevProject(projectId);
    if (!auth?.uid) fail('unauthenticated', 'Sign in to reset the development company.');
    const companyId = documentId(data.companyId, 'Company');
    if (data.confirmation !== 'RESET') fail('invalid-argument', 'Type RESET to confirm the company reset.');
    return withDevCompanyDataLock(db, companyId, auth.uid, 'reset', company => reset(companyId, company));
  };
}

module.exports = {
  createDevCompanyReset, createCompanyWorkspaceReset, adminCollections,
  sharedCompanyCollections, companyProjections, companyDocuments,
};
