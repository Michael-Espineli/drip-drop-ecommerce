const { documentId, fail, key } = require('./companyActor');
const { hasPlatformAdminAccess } = require('./platformAccess');
const { withDevCompanyDataLock } = require('./devCompanyDataLock');
const { DEV_PROJECT, seedMockCompany, validateHistoryDays } = require('./devCompanyMockData');
const {
  createCompanyWorkspaceReset, adminCollections, sharedCompanyCollections, companyProjections, companyDocuments,
} = require('./devCompanyReset');

const PRODUCTION_PROJECT = 'the-pool-app-3e652';
const starterCollections = new Set([
  ...adminCollections, 'companyUsers', 'roles', 'settings', 'paySettings', 'companyPayTypes', 'subscriptions',
]);

async function requireAdminCompanyDemoAccess(projectId, auth, db) {
  if (![DEV_PROJECT, PRODUCTION_PROJECT].includes(projectId)) fail('failed-precondition', 'Demo company tools are unavailable in this app.');
  if (!auth?.uid) fail('unauthenticated', 'Sign in to manage demo company data.');
  if (!(await hasPlatformAdminAccess(auth.uid, auth.token || {}, db))) fail('permission-denied', 'Only platform administrators can manage demo company data.');
}

async function assertUnusedCompany(db, tx, companyRef, ownerId) {
  const collections = await companyRef.listCollections();
  if (collections.some(collection => !starterCollections.has(collection.id))) {
    fail('failed-precondition', 'Choose a newly created company without workspace records for this demo.');
  }

  const companyId = companyRef.id;
  const [members, subscriptions, ...shared] = await Promise.all([
    tx.get(companyRef.collection('companyUsers').limit(2)),
    tx.get(companyRef.collection('subscriptions').limit(2)),
    ...['customerCompanyRelationships', ...sharedCompanyCollections, ...companyProjections]
      .map(name => tx.get(db.collection(name).where('companyId', '==', companyId).limit(1))),
    ...companyDocuments.map(name => tx.get(db.collection(name).doc(companyId))),
  ]);
  if (members.size > 1 || members.docs.some(member => member.data().userId !== ownerId) ||
      subscriptions.size > 1 || subscriptions.docs.some(plan => key(plan.data().name) !== 'free' || plan.data().stripeSubscriptionId) ||
      shared.some(snapshot => snapshot.exists || snapshot.size > 0)) {
    fail('failed-precondition', 'Choose a newly created company without staff, billing, or customer activity for this demo.');
  }
}

function createAdminCompanyDemoData(db, { projectId, now = () => new Date(), ...resetOptions }) {
  const reset = createCompanyWorkspaceReset(db, { ...resetOptions, adminDemo: true });

  return async ({ auth, data }) => {
    await requireAdminCompanyDemoAccess(projectId, auth, db);
    const { action, companyId: requestedCompanyId, days: requestedDays, confirmation } = data || {};
    const companyId = documentId(requestedCompanyId, 'Company');
    if (!['setup', 'history', 'reset'].includes(action)) fail('invalid-argument', 'Choose demo setup, history, or reset.');
    const days = action === 'history' ? validateHistoryDays(requestedDays) : 0;
    if (action === 'reset' && confirmation !== `RESET ${companyId}`) {
      fail('invalid-argument', 'Enter the confirmation for this demo company.');
    }

    return withDevCompanyDataLock(db, companyId, auth.uid, action,
      company => action === 'reset' ? reset(companyId, company) : seedMockCompany(db, companyId, company, days, now(), action),
      async (tx, companyRef, company, current) => {
        if (!company || company.deleted === true) fail('not-found', 'Company not found.');
        const ownerId = documentId(company.ownerId, 'Company owner');
        const demoOwnerId = current?.demoOwnerId;
        if ((action === 'reset' || demoOwnerId) && demoOwnerId !== ownerId) {
          fail('failed-precondition', 'This company has not been set up as a demo for its current owner.');
        }
        if (company.stripeSubscriptionId || company.stripeConnectedAccountDetailsSubmitted ||
            company.stripeConnectedAccountChargesEnabled || company.stripeConnectedAccountPayoutsEnabled ||
            [company.stripeConnectedAccountStatus, company.stripeConnectAccountStatus]
              .some(status => status && key(status) !== 'notstarted')) {
          fail('failed-precondition', 'Demo tools require a company without an active billing connection.');
        }
        const mail = (await tx.get(db.collection('emailWorkflowConnections').doc(companyId))).data();
        if (mail?.gmail || (mail?.deliveryMethod && mail.deliveryMethod !== 'off') ||
            Object.values(company.emailWorkflowFlags || {}).includes(true)) {
          fail('failed-precondition', 'Demo tools require a company without an active email connection.');
        }
        if (!demoOwnerId) await assertUnusedCompany(db, tx, companyRef, ownerId);
        if (company.hideFromBrowse !== true) tx.update(companyRef, { hideFromBrowse: true });
        return { demoOwnerId: ownerId };
      });
  };
}

module.exports = { createAdminCompanyDemoData, requireAdminCompanyDemoAccess };
