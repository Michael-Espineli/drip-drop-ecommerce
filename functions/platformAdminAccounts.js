const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { getAuth } = require('firebase-admin/auth');
const { FieldValue } = require('firebase-admin/firestore');
const { documentId, fail } = require('./companyActor');
const { PLATFORM_OWNER_UID, isPlatformAdmin, hasPlatformAdminAccess, platformAdminAccessRef } = require('./platformAccess');

const WORK_EMAIL = /^[^\s@<>]+@(dripdrop-poolapp\.com|espinelicapital\.com)$/;
const clean = value => typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
const invitationRequests = db => db.collection('platformAdminAccountRequests');
const accessChanges = db => db.collection('platformAdminAccessChanges');

async function findUser(read) {
  try {
    return await read();
  } catch (error) {
    if (error.code !== 'auth/user-not-found') throw error;
    return null;
  }
}

function hasSignedIn(login) {
  const { lastSignInTime, creationTime, lastRefreshTime } = login?.metadata || {};
  // Some Auth records initialize the last sign-in time to the account creation time.
  return Boolean(lastRefreshTime || (lastSignInTime && lastSignInTime !== creationTime));
}

function isPendingInvite(login, invitation) {
  return Boolean(invitation?.activatedAt && login && !login.disabled && login.customClaims?.admin === true &&
    login.email === invitation.email && !hasSignedIn(login));
}

async function getInvitation(db, uid) {
  const { docs } = await invitationRequests(db).where('uid', '==', uid).limit(1).get();
  return docs[0]?.data();
}

async function withAccessChange(db, uid, work) {
  // Keep Auth updates from an invitation retry from racing with a removal.
  const ref = platformAdminAccessRef(db, uid);
  const token = randomUUID();
  const change = await db.runTransaction(async tx => {
    const current = (await tx.get(ref)).data() || {};
    if (current.leaseUntil > Date.now()) fail('aborted', 'Another change is in progress for this admin account. Try again shortly.');
    tx.set(ref, { leaseToken: token, leaseUntil: Date.now() + 120000 }, { merge: true });
    return current;
  });
  try {
    return await work(ref, change.revocation);
  } finally {
    await db.runTransaction(async tx => {
      if ((await tx.get(ref)).data()?.leaseToken === token) {
        tx.update(ref, { leaseToken: FieldValue.delete(), leaseUntil: FieldValue.delete() });
      }
    });
  }
}

async function listAccounts(db, firebaseAuth, canInvite) {
  const [invitations, changes] = await Promise.all([invitationRequests(db).get(), accessChanges(db).get()]);
  const byUid = new Map(invitations.docs.map(doc => doc.data()).map(invitation => [invitation.uid, invitation]));
  const revocations = new Map(changes.docs.map(doc => [doc.id, doc.data().revocation]));
  const admins = [];
  const pendingInvites = [];
  let pageToken;
  do {
    const page = await firebaseAuth.listUsers(1000, pageToken);
    for (const login of page.users) {
      const invitation = byUid.get(login.uid);
      const revocation = revocations.get(login.uid);
      const removing = Boolean(revocation && !revocation.completedAt);
      if (!isPlatformAdmin(login.uid, login.customClaims) && !removing) continue;
      const pending = removing ? revocation.pending : !revocation && isPendingInvite(login, invitation);
      const name = login.displayName || (invitation ? `${invitation.firstName} ${invitation.lastName}` : '');
      const status = login.uid === PLATFORM_OWNER_UID ? 'owner' : removing ? 'removing' : pending ? 'pending' : login.disabled ? 'disabled' : 'active';
      (pending ? pendingInvites : admins).push({ uid: login.uid, name, email: login.email || '', status });
    }
    pageToken = page.pageToken;
  } while (pageToken);
  const sort = (left, right) => Number(right.status === 'owner') - Number(left.status === 'owner') ||
    (left.name || left.email).localeCompare(right.name || right.email);
  return { canInvite, admins: admins.sort(sort), pendingInvites: pendingInvites.sort(sort) };
}

async function createAccount(db, firebaseAuth, actorId, data) {
  const email = typeof data.email === 'string' ? data.email.trim().toLowerCase() : '';
  if (email.length > 254 || !WORK_EMAIL.test(email)) {
    fail('invalid-argument', 'Enter a @dripdrop-poolapp.com or @espinelicapital.com email address.');
  }
  const firstName = clean(data.firstName);
  const lastName = clean(data.lastName);
  if (!firstName || !lastName || firstName.length > 80 || lastName.length > 80) {
    fail('invalid-argument', 'Enter a first and last name of up to 80 characters each.');
  }

  const request = invitationRequests(db).doc(createHash('sha256').update(email).digest('hex'));
  const reservedUid = `platform_admin_${randomUUID()}`;
  const now = FieldValue.serverTimestamp();
  const existingLogin = await findUser(() => firebaseAuth.getUserByEmail(email));
  const reservation = await db.runTransaction(async tx => {
    const current = (await tx.get(request)).data();
    if (current) return current;
    if (existingLogin) fail('already-exists', 'This email already belongs to a Drip Drop account. Use a dedicated admin email.');
    const reserved = { uid: reservedUid, email, firstName, lastName, createdBy: actorId, createdAt: now };
    tx.create(request, reserved);
    return reserved;
  });

  const { uid } = reservation;
  if (reservation.email !== email || typeof uid !== 'string' || !uid.startsWith('platform_admin_')) {
    fail('failed-precondition', 'The admin account reservation is unavailable.');
  }
  if (reservation.firstName !== firstName || reservation.lastName !== lastName) {
    fail('already-exists', 'An admin account was already requested for this email with a different name.');
  }

  return withAccessChange(db, uid, async (_, revocation) => {
    if (revocation) fail('failed-precondition', 'Administrator access was removed for this account.');
    const { activatedAt } = (await request.get()).data();
    let login = await findUser(() => firebaseAuth.getUser(uid));
    if (activatedAt && hasSignedIn(login)) fail('already-exists', 'This administrator has already signed in.');
    if (!login && !activatedAt) {
      try {
        // Only the recipient can set a usable password through the Firebase email action.
        login = await firebaseAuth.createUser({ uid, email, displayName: `${firstName} ${lastName}`,
          password: randomBytes(32).toString('base64url') + '!aA1', disabled: true });
      } catch (error) {
        if (!['auth/uid-already-exists', 'auth/email-already-exists'].includes(error.code)) throw error;
        login = await findUser(() => firebaseAuth.getUserByEmail(email));
      }
    }
    if (login?.uid !== uid || login.email !== email) {
      fail('failed-precondition', 'The reserved login is unavailable. Use a dedicated admin email.');
    }

    const profile = db.collection('users').doc(uid);
    await db.runTransaction(async tx => {
      const current = (await tx.get(profile)).data();
      if (current) {
        if (current.id !== uid || current.accountType !== 'Admin' || current.email !== email) {
          fail('failed-precondition', 'The reserved admin profile has changed.');
        }
        return;
      }
      if (!login.disabled || activatedAt) fail('failed-precondition', 'The admin account is missing its profile.');
      tx.create(profile, { id: uid, firstName, lastName, email, accountType: 'Admin', photoUrl: null, dateCreated: now });
    });

    if (login.disabled && !activatedAt) {
      await firebaseAuth.setCustomUserClaims(uid, { ...login.customClaims, admin: true });
      await firebaseAuth.updateUser(uid, { disabled: false });
    } else if (login.disabled || login.customClaims?.admin !== true) {
      fail('failed-precondition', 'This account’s administrator access has been changed.');
    }
    if (!activatedAt) await request.update({ activatedAt: now });
    return { email, uid };
  });
}

async function removeAccess(db, firebaseAuth, actorId, uid, pendingOnly) {
  if (uid === PLATFORM_OWNER_UID) fail('failed-precondition', 'The platform owner’s access cannot be removed here.');
  return withAccessChange(db, uid, async (ref, prior) => {
    const [login, invitation] = await Promise.all([findUser(() => firebaseAuth.getUser(uid)), getInvitation(db, uid)]);
    if (prior?.completedAt && login?.customClaims?.admin !== true) return { removed: true };
    if (!login || (login.customClaims?.admin !== true && !prior)) fail('not-found', 'The administrator account was not found.');
    if (invitation && !invitation.activatedAt) fail('failed-precondition', 'This account is still being set up. Retry the invitation first.');

    const pending = prior && !prior.completedAt ? prior.pending : isPendingInvite(login, invitation);
    if (pendingOnly && !pending) fail('failed-precondition', 'This invitation is no longer pending. Refresh to see the current account status.');
    await ref.set({ revocation: { pending, requestedBy: actorId, requestedAt: prior?.completedAt ? FieldValue.serverTimestamp()
      : prior?.requestedAt || FieldValue.serverTimestamp(), completedAt: null } }, { merge: true });

    if (invitation && !login.disabled) await firebaseAuth.updateUser(uid, { disabled: true });
    if (Object.hasOwn(login.customClaims || {}, 'admin')) {
      const claims = { ...login.customClaims };
      delete claims.admin;
      await firebaseAuth.setCustomUserClaims(uid, Object.keys(claims).length ? claims : null);
    }
    await firebaseAuth.revokeRefreshTokens(uid);
    await ref.update({ 'revocation.completedAt': FieldValue.serverTimestamp() });
    return { removed: true };
  });
}

function createPlatformAdminAccounts(db, authAdmin = getAuth) {
  return async ({ auth, data }) => {
    if (!auth?.uid) fail('unauthenticated', 'Sign in to manage admin accounts.');
    if (!(await hasPlatformAdminAccess(auth.uid, auth.token || {}, db))) fail('permission-denied', 'Platform admin access is required.');
    const firebaseAuth = authAdmin();
    const caller = await findUser(() => firebaseAuth.getUser(auth.uid));
    if (!caller || caller.disabled || !isPlatformAdmin(caller.uid, caller.customClaims)) {
      fail('permission-denied', 'An active platform admin login is required.');
    }
    const canInvite = caller.uid === PLATFORM_OWNER_UID;
    const action = data?.action;
    if (action === 'status') return { canInvite };
    if (action === 'list') return listAccounts(db, firebaseAuth, canInvite);
    if (!canInvite) fail('permission-denied', 'Only the platform owner can change administrator access.');
    if (action === 'create') return createAccount(db, firebaseAuth, caller.uid, data);
    if (action === 'remove' || action === 'cancel') {
      return removeAccess(db, firebaseAuth, caller.uid, documentId(data.uid, 'Admin account'), action === 'cancel');
    }
    if (action === 'resend') {
      const uid = documentId(data.uid, 'Admin account');
      const [login, invitation, change] = await Promise.all([
        findUser(() => firebaseAuth.getUser(uid)), getInvitation(db, uid), accessChanges(db).doc(uid).get(),
      ]);
      if (change.data()?.revocation || !isPendingInvite(login, invitation)) {
        fail('failed-precondition', 'This invitation is no longer pending. Refresh to see the current account status.');
      }
      return { email: login.email };
    }
    fail('invalid-argument', 'Choose an admin account action.');
  };
}

module.exports = { createPlatformAdminAccounts };
