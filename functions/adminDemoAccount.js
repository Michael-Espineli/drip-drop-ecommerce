const { createHash } = require('node:crypto');
const { getAuth } = require('firebase-admin/auth');
const { FieldValue } = require('firebase-admin/firestore');
const { fail } = require('./companyActor');
const { companyDemoOperationRef } = require('./devCompanyDataLock');
const { requireAdminCompanyDemoAccess } = require('./adminCompanyDemoData');

const digest = values => createHash('sha256').update(JSON.stringify(values)).digest('hex');
const clean = value => typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';

async function findLogin(auth, uid) {
  try {
    return await auth.getUser(uid);
  } catch (error) {
    if (error.code !== 'auth/user-not-found') throw error;
    return null;
  }
}

async function prepareLogin(auth, { ownerId, email, password, ownerName, activated }) {
  let login = await findLogin(auth, ownerId);
  if (!login && !activated) {
    try {
      return await auth.createUser({ uid: ownerId, email, password, displayName: ownerName, disabled: true, emailVerified: true });
    } catch (error) {
      if (!['auth/uid-already-exists', 'auth/email-already-exists'].includes(error.code)) throw error;
      login = await findLogin(auth, ownerId);
    }
  }
  if (login?.email !== email || login.emailVerified !== true || login.customClaims?.admin === true || (activated && login.disabled)) {
    fail('failed-precondition', 'The demo login is unavailable or has been changed. Start a new demo account.');
  }
  return login;
}

function createAdminDemoAccount(db, { projectId, restoreDefaults, authAdmin = getAuth }) {
  return async ({ auth, data }) => {
    await requireAdminCompanyDemoAccess(projectId, auth, db);
    const { requestId, password } = data || {};
    const companyName = clean(data?.companyName);
    const ownerName = clean(data?.ownerName);
    if (!companyName || companyName.length > 120 || !ownerName || ownerName.length > 120) {
      fail('invalid-argument', 'Enter a company name and demo owner name of up to 120 characters each.');
    }
    if (typeof requestId !== 'string' || !/^[a-f0-9-]{36}$/i.test(requestId) ||
        typeof password !== 'string' || !/^[a-f0-9]{48}!aA1$/.test(password)) {
      fail('invalid-argument', 'Open the demo account form again to generate new credentials.');
    }

    const seed = digest([auth.uid, requestId]).slice(0, 32);
    const companyId = `com_demo_${seed}`;
    const ownerId = `demo_owner_${seed}`;
    const email = `owner-${seed}@demo.example.test`;
    const fingerprint = digest([requestId, companyName, ownerName, password]);
    const companyRef = db.collection('companies').doc(companyId);
    const ownerRef = db.collection('users').doc(ownerId);
    const operationRef = companyDemoOperationRef(db, companyId);
    const now = FieldValue.serverTimestamp();
    const dateCreated = new Date();

    const activated = await db.runTransaction(async tx => {
      const [operation, company, owner] = await Promise.all([tx.get(operationRef), tx.get(companyRef), tx.get(ownerRef)]);
      if (operation.exists) {
        const creation = operation.data().accountCreation;
        if (creation?.fingerprint !== fingerprint) fail('already-exists', 'This creation request already uses different details.');
        if (company.exists && (company.data().ownerId !== ownerId || company.data().deleted === true || !owner.exists)) {
          fail('failed-precondition', 'The demo company or owner has changed.');
        }
        if (creation.activatedAt && !company.exists) fail('failed-precondition', 'The demo company is unavailable.');
        return Boolean(creation.activatedAt);
      }
      if (company.exists || owner.exists) fail('already-exists', 'These demo records are already in use.');
      tx.create(operationRef, { accountCreation: { fingerprint, createdBy: auth.uid, createdAt: now } });
      return false;
    });

    const firebaseAuth = authAdmin();
    const login = await prepareLogin(firebaseAuth, { ownerId, email, password, ownerName, activated });
    await db.runTransaction(async tx => {
      const [company, owner] = await Promise.all([tx.get(companyRef), tx.get(ownerRef)]);
      if (company.exists && company.data().ownerId === ownerId && company.data().deleted !== true && owner.exists) return;
      if (company.exists || owner.exists || activated) fail('failed-precondition', 'The demo company or owner has changed.');

      const freePlan = await tx.get(db.collection('subscriptions').where('name', '==', 'Free').limit(1));
      const startupOptions = { mode: 'defaults', defaults: { userOnboarding: true, weeklyService: true, waterChemistry: true, payroll: true } };
      await restoreDefaults({ firestore: db, batch: tx, companyRef, ownerId, ownerName, companyName, dateCreated, now,
        startupOptions, refreshUniversalTemplates: false });

      const [firstName, ...lastName] = ownerName.split(' ');
      tx.create(ownerRef, {
        id: ownerId, firstName, lastName: lastName.join(' '), email, accountType: 'Company',
        photoUrl: null, exp: 0, recentlySelectedCompany: companyId, dateCreated,
      });
      tx.create(ownerRef.collection('userAccess').doc(companyId), {
        id: companyId, companyId, companyName, roleId: '1', roleName: 'Owner', dateCreated,
      });
      tx.create(companyRef, {
        id: companyId, name: companyName, ownerId, ownerName, email, dateCreated,
        photoUrl: null, phoneNumber: '', serviceZipCodes: [], services: [], status: 'Free', accountType: 'Free', paidUntil: dateCreated,
        stripeConnectAccountStatus: 'Not Started', yelpURL: '', websiteURL: '',
        verified: false, hideFromBrowse: true, publicProfileDisabled: true, payrollEnabled: true, customerBillingEnabled: false,
      });
      const freeRef = companyRef.collection('subscriptions').doc('demo-free');
      tx.create(freeRef, {
        id: freeRef.id, name: 'Free', status: 'active', price: 0, currentPeriodStart: dateCreated, currentPeriodEnd: null,
        description: '', stripeCustomerId: '', stripePriceId: '', stripeProductId: '', stripeSubscriptionId: '',
        started: dateCreated, userId: ownerId, dripDropSubscriptionId: freePlan.docs[0]?.data().id || freePlan.docs[0]?.id || '',
      });
      tx.set(operationRef, { demoOwnerId: ownerId }, { merge: true });
    });

    if (!activated) {
      if (login.disabled) await firebaseAuth.updateUser(ownerId, { disabled: false });
      await operationRef.update({ 'accountCreation.activatedAt': now });
    }
    return { companyId, email };
  };
}

module.exports = { createAdminDemoAccount };
