const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { setTimeout: pause } = require('node:timers/promises');
const admin = require('firebase-admin');
const { PLATFORM_OWNER_UID, hasPlatformAdminAccess } = require('./platformAccess');
const { createPlatformAdminAccounts } = require('./platformAdminAccounts');

const projectId = 'demo-dripdrop-platform-admin-accounts';
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const onLoopback = value => /^(localhost|127\.0\.0\.1):\d+$/.test(value || '');

test('the platform owner can list, resend, and revoke admin access while failed operations can be retried', {
  skip: !onLoopback(authHost) || !onLoopback(process.env.FIRESTORE_EMULATOR_HOST),
  timeout: 60000,
}, async () => {
  const app = admin.initializeApp({ projectId });
  const auth = app.auth();
  const db = app.firestore();
  let failClaim = true;
  let failRevocation = false;
  const manage = createPlatformAdminAccounts(db, () => ({
    getUser: (...args) => auth.getUser(...args),
    getUserByEmail: (...args) => auth.getUserByEmail(...args),
    createUser: (...args) => auth.createUser(...args),
    updateUser: (...args) => auth.updateUser(...args),
    listUsers: (...args) => auth.listUsers(...args),
    revokeRefreshTokens: (...args) => {
      if (failRevocation) throw new Error('Test session revocation failure');
      return auth.revokeRefreshTokens(...args);
    },
    setCustomUserClaims: (...args) => {
      if (failClaim) throw new Error('Test claim failure');
      return auth.setCustomUserClaims(...args);
    },
  }));
  const suffix = randomBytes(6).toString('hex');
  const email = `invite-${suffix}@dripdrop-poolapp.com`;
  const takenEmail = `existing-${suffix}@dripdrop-poolapp.com`;
  const owner = { uid: PLATFORM_OWNER_UID };
  const other = { uid: 'another-admin', token: { admin: true } };
  const data = { action: 'create', email: email.toUpperCase(), firstName: 'Jordan', lastName: 'Tester' };

  try {
    await auth.createUser({ uid: PLATFORM_OWNER_UID, email: `owner-${suffix}@example.test` });
    const otherPassword = randomBytes(20).toString('hex') + '!aA1';
    const otherEmail = `other-admin-${suffix}@example.test`;
    await auth.createUser({ uid: other.uid, email: otherEmail, password: otherPassword });
    await auth.setCustomUserClaims(other.uid, { admin: true, dispatch: true });
    const otherProfile = db.collection('users').doc(other.uid);
    await otherProfile.set({ id: other.uid, accountType: 'Company' });
    const existing = await auth.createUser({ email: takenEmail });
    const existingProfile = db.collection('users').doc(existing.uid);
    await existingProfile.set({ id: existing.uid, accountType: 'Company', email: takenEmail });
    assert.deepEqual(await manage({ auth: owner, data: { action: 'status' } }), { canInvite: true });
    assert.deepEqual(await manage({ auth: other, data: { action: 'status' } }), { canInvite: false });
    await assert.rejects(manage({ data }), { code: 'unauthenticated' });
    await assert.rejects(manage({ auth: other, data }), { code: 'permission-denied' });
    await assert.rejects(manage({ auth: owner, data: { ...data, email: 'jordan@example.test' } }), { code: 'invalid-argument' });
    await assert.rejects(manage({ auth: owner, data: { ...data, email: takenEmail } }), { code: 'already-exists' });
    assert.equal((await existingProfile.get()).data().accountType, 'Company');
    assert.equal((await auth.getUser(existing.uid)).customClaims?.admin, undefined);
    const list = () => manage({ auth: owner, data: { action: 'list' } });
    const action = (name, uid, caller = owner) => manage({ auth: caller, data: { action: name, uid } });
    assert.deepEqual((await list()).admins.map(row => row.uid), [PLATFORM_OWNER_UID, other.uid]);
    await assert.rejects(action('remove', PLATFORM_OWNER_UID), { code: 'failed-precondition' });

    await assert.rejects(manage({ auth: owner, data }), /Test claim failure/);
    const disabled = await auth.getUserByEmail(email);
    assert.equal(disabled.disabled, true);
    assert.equal(disabled.customClaims?.admin, undefined);
    failClaim = false;
    const attempts = await Promise.allSettled([manage({ auth: owner, data }), manage({ auth: owner, data })]);
    assert.ok(attempts.some(attempt => attempt.status === 'fulfilled'));
    for (const attempt of attempts) {
      if (attempt.status === 'rejected') assert.equal(attempt.reason.code, 'aborted');
    }
    assert.deepEqual(await manage({ auth: owner, data }), { email, uid: disabled.uid });
    const created = await auth.getUserByEmail(email);
    assert.equal(created.uid, disabled.uid);
    assert.equal(created.disabled, false);
    assert.equal(created.customClaims?.admin, true);
    const profile = (await db.collection('users').doc(created.uid).get()).data();
    assert.equal(profile.accountType, 'Admin');
    assert.equal(profile.email, email);
    assert.deepEqual((await list()).pendingInvites, [{ uid: created.uid, name: 'Jordan Tester', email, status: 'pending' }]);
    await assert.rejects(action('resend', created.uid, other), { code: 'permission-denied' });
    await assert.rejects(action('remove', created.uid, other), { code: 'permission-denied' });
    assert.deepEqual(await action('resend', created.uid), { email });

    const cancelled = await manage({ auth: owner, data: { ...data, email: `cancel-${suffix}@dripdrop-poolapp.com` } });
    assert.deepEqual(await action('cancel', cancelled.uid), { removed: true });
    assert.equal((await auth.getUser(cancelled.uid)).disabled, true);
    await assert.rejects(action('resend', cancelled.uid), { code: 'failed-precondition' });

    const post = (action, body) => fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:${action}?key=demo`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const reset = await post('sendOobCode', { requestType: 'PASSWORD_RESET', email });
    assert.equal(reset.status, 200);
    const codes = await fetch(`http://${authHost}/emulator/v1/projects/${projectId}/oobCodes`).then(response => response.json());
    const oobCode = codes.oobCodes.find(entry => entry.email === email && entry.requestType === 'PASSWORD_RESET')?.oobCode;
    assert.ok(oobCode);
    const password = randomBytes(20).toString('hex') + '!aA1';
    assert.equal((await post('resetPassword', { oobCode, newPassword: password })).status, 200);
    // The Admin SDK exposes whole-second Auth timestamps.
    await pause(Math.max(0, Date.parse(created.metadata.creationTime) + 1000 - Date.now()));
    const signIn = await post('signInWithPassword', { email, password, returnSecureToken: true });
    assert.equal(signIn.status, 200);
    const { idToken, localId } = await signIn.json();
    assert.equal(localId, created.uid);
    const token = await auth.verifyIdToken(idToken);
    assert.equal(token.admin, true);
    assert.equal(await hasPlatformAdminAccess(created.uid, token, db), true);
    assert.equal((await list()).admins.find(row => row.uid === created.uid).status, 'active');
    assert.deepEqual((await list()).pendingInvites, []);
    await assert.rejects(action('resend', created.uid), { code: 'failed-precondition' });
    await assert.rejects(action('cancel', created.uid), { code: 'failed-precondition' });

    failRevocation = true;
    await assert.rejects(action('remove', created.uid), /Test session revocation failure/);
    assert.equal(await hasPlatformAdminAccess(created.uid, token, db), false);
    assert.equal((await list()).admins.find(row => row.uid === created.uid).status, 'removing');
    await assert.rejects(action('list', created.uid, { uid: created.uid, token: { admin: true } }), { code: 'permission-denied' });
    failRevocation = false;
    assert.deepEqual(await action('remove', created.uid), { removed: true });
    assert.deepEqual(await action('remove', created.uid), { removed: true });
    assert.equal((await auth.getUser(created.uid)).disabled, true);
    assert.equal((await auth.getUser(created.uid)).customClaims?.admin, undefined);
    assert.ok(!(await list()).admins.some(row => row.uid === created.uid));
    await assert.rejects(manage({ auth: owner, data }), { code: 'failed-precondition' });
    assert.ok(!(await post('signInWithPassword', { email, password, returnSecureToken: true })).ok);

    // An existing Company login remains enabled, so its old admin token
    // demonstrates that Firestore enforces the server record independently of Auth.
    const otherSignIn = await post('signInWithPassword', { email: otherEmail, password: otherPassword, returnSecureToken: true });
    assert.equal(otherSignIn.status, 200);
    const { idToken: oldAdminToken } = await otherSignIn.json();
    const firestore = (path, options = {}) => fetch(
      `http://${process.env.FIRESTORE_EMULATOR_HOST}/v1/projects/${projectId}/databases/(default)/documents/${path}`,
      { ...options, headers: { Authorization: `Bearer ${oldAdminToken}`, 'Content-Type': 'application/json' } },
    );
    const protectedDoc = 'adminDashboardSettings/operatingCosts';
    const ownAccess = `platformAdminAccessChanges/${other.uid}`;
    await db.doc(protectedDoc).set({ otherCostsCents: 0 });
    assert.equal((await firestore(protectedDoc)).status, 200);
    assert.equal((await firestore(ownAccess)).status, 404);
    assert.equal((await firestore(`platformAdminAccessChanges/${created.uid}`)).status, 403);
    failRevocation = true;
    await assert.rejects(action('remove', other.uid), /Test session revocation failure/);
    assert.equal((await auth.verifyIdToken(oldAdminToken)).admin, true);
    assert.equal((await firestore(protectedDoc)).status, 403);
    assert.equal((await firestore(ownAccess)).status, 200);
    assert.equal((await firestore(ownAccess, { method: 'DELETE' })).status, 403);
    assert.equal((await firestore(`users/${other.uid}`)).status, 200);
    failRevocation = false;
    assert.deepEqual(await action('remove', other.uid), { removed: true });
    assert.equal((await auth.getUser(other.uid)).disabled, false);
    assert.deepEqual((await auth.getUser(other.uid)).customClaims, { dispatch: true });
    assert.equal((await otherProfile.get()).data().accountType, 'Company');
    assert.deepEqual((await list()).admins.map(row => row.uid), [PLATFORM_OWNER_UID]);
  } finally {
    await app.delete();
  }
});
