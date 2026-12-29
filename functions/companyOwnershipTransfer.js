const { randomUUID } = require('node:crypto');
const { FieldValue } = require('firebase-admin/firestore');
const { active, documentId, fail, key } = require('./companyActor');
const { seedPermissions } = require('./companyRoleSeeds');
const { signalAlertInbox } = require('./alertInbox');

const OWNER_ROLE_ID = '1';
const TRANSFER_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
const SETTINGS_PATH = '/company/settings#company-ownership';

const clean = value => typeof value === 'string' ? value.trim() : '';
const nameOf = user => clean(user.userName) || clean(user.displayName) ||
  [clean(user.firstName), clean(user.lastName)].filter(Boolean).join(' ') || clean(user.name);
const memberId = member => clean(member.userId) || clean(member.uid);
const accessRef = (db, uid, companyId) => db.collection('users').doc(uid).collection('userAccess').doc(companyId);
const validRole = role => clean(role?.name) && Array.isArray(role?.permissionIdList) &&
  role.permissionIdList.every(permission => typeof permission === 'string');
const formerOwnerRole = (id, role) => id !== OWNER_ROLE_ID && validRole(role) && key(role.name) !== 'owner';

function requireCurrentOwner(company, uid) {
  if (company.ownerId !== uid) fail('permission-denied', 'Only the current company owner can start or cancel an ownership transfer.');
}

function transferView(snapshot, uid, now) {
  const transfer = snapshot?.data();
  if (!transfer || ![transfer.fromUserId, transfer.toUserId].includes(uid)) return null;
  return {
    id: snapshot.id,
    direction: transfer.toUserId === uid ? 'incoming' : 'outgoing',
    status: transfer.status === 'pending' && transfer.expiresAtMs <= now ? 'expired' : transfer.status,
    recipientName: transfer.recipientName,
    recipientEmail: transfer.recipientEmail,
    formerOwnerRoleName: transfer.formerOwnerRoleName,
    expiresAtMs: transfer.expiresAtMs,
  };
}

async function memberRows(reader, companyRef, uid) {
  const users = companyRef.collection('companyUsers');
  const [canonical, legacy] = await Promise.all([
    reader.get(users.where('userId', '==', uid)),
    reader.get(users.where('uid', '==', uid)),
  ]);
  return [...new Map([...canonical.docs, ...legacy.docs]
    .filter(row => memberId(row.data()) === uid)
    .map(row => [row.id, row])).values()];
}

async function recipientMembership(db, reader, companyRef, uid) {
  const [access, rows] = await Promise.all([
    reader.get(accessRef(db, uid, companyRef.id)),
    memberRows(reader, companyRef, uid),
  ]);
  const activeRows = rows.filter(row => active(row.data()));
  if (!access.exists || !active(access.data()) || !activeRows.length) {
    fail('failed-precondition', 'The recipient must have an active company membership.');
  }
  const linkedRow = activeRows.find(row => row.id === (access.data().companyUserDocId || access.data().companyUserId));
  return { access, rows, primary: linkedRow || activeRows[0] };
}

async function verifiedRecipient(auth, uid) {
  const account = await auth.getUser(uid).catch(error => {
    if (error.code === 'auth/user-not-found') fail('failed-precondition', 'The recipient needs a Drip Drop account.');
    throw error;
  });
  if (!eligibleAccount(account)) {
    fail('failed-precondition', 'The recipient needs an active account with a verified email.');
  }
  return account;
}

const eligibleAccount = account => !account.disabled && account.emailVerified && clean(account.email);

function sendTransferAlert(db, tx, companyId, transferId, recipientUserId, title, message, event) {
  const id = `ownership_transfer_${transferId}_${event}`;
  const timestamp = FieldValue.serverTimestamp();
  tx.set(db.doc(`users/${recipientUserId}/alerts/${id}`), {
    id, companyId, recipientUserId, title, message, source: 'companyOwnershipTransfer',
    route: SETTINGS_PATH, status: 'Unread', read: false, createdAt: timestamp, date: timestamp,
    deliveryTargets: ['web'],
  });
  signalAlertInbox(db, 'users', recipientUserId, tx);
}

function setMembershipRole(tx, rows, primary, access, companyId, companyName, uid, roleId, roleName, timestamp) {
  const role = { roleId, roleName, accessUpdatedAt: timestamp };
  for (const row of rows) tx.set(row.ref, role, { merge: true });
  tx.set(access.ref, {
    ...role, id: companyId, companyId, companyName, userId: uid,
    companyUserId: primary.id, companyUserDocId: primary.id,
    ...(access.data()?.dateCreated ? {} : { dateCreated: timestamp }),
  }, { merge: true });
}

function createCompanyOwnershipTransfer(db, auth, now = Date.now) {
  return async request => {
    const uid = request.auth?.uid;
    if (!uid) fail('unauthenticated', 'Sign in to manage company ownership.');
    const data = request.data || {};
    const action = data.action;
    const companyRef = db.collection('companies').doc(documentId(data.companyId, 'Company'));
    const transfers = companyRef.collection('ownershipTransfers');
    const roles = companyRef.collection('roles');

    if (action === 'status' || action === 'options' || action === 'request') {
      const company = (await companyRef.get()).data();
      if (!company) fail('not-found', 'Company not found.');
      const isOwner = company.ownerId === uid;
      if (action === 'status') {
        const current = company.ownershipTransferId && await transfers.doc(company.ownershipTransferId).get();
        return { isOwner, transfer: transferView(current || null, uid, now()) };
      }
      requireCurrentOwner(company, uid);
    }

    if (action === 'options') {
      const [users, roleDocs] = await Promise.all([companyRef.collection('companyUsers').get(), roles.get()]);
      const names = new Map();
      for (const row of users.docs) {
        const person = row.data();
        const id = memberId(person);
        if (id && id !== uid && id.length <= 128 && !id.includes('/') && active(person)) names.set(id, nameOf(person));
      }
      const memberIds = await Promise.all([...names.keys()].map(async id => {
        const access = await accessRef(db, id, companyRef.id).get();
        return access.exists && active(access.data()) ? { uid: id } : null;
      }));
      const identifiers = memberIds.filter(Boolean);
      const accountBatches = [];
      for (let offset = 0; offset < identifiers.length; offset += 100) {
        accountBatches.push(auth.getUsers(identifiers.slice(offset, offset + 100)));
      }
      const accounts = (await Promise.all(accountBatches)).flatMap(result => result.users).filter(eligibleAccount);
      return {
        recipients: accounts.map(account => ({
          id: account.uid, name: names.get(account.uid) || clean(account.displayName) || account.email, email: account.email,
        })).sort((a, b) => a.name.localeCompare(b.name)),
        roles: roleDocs.docs.filter(role => formerOwnerRole(role.id, role.data()))
          .map(role => ({ id: role.id, name: role.data().name })).sort((a, b) => a.name.localeCompare(b.name)),
      };
    }

    if (action === 'request') {
      const recipientId = documentId(data.recipientId, 'Recipient');
      const roleId = documentId(data.formerOwnerRoleId, 'Your role');
      if (recipientId === uid) fail('invalid-argument', 'Choose another company member.');
      const { primary } = await recipientMembership(db, { get: ref => ref.get() }, companyRef, recipientId);
      const account = await verifiedRecipient(auth, recipientId);
      const ref = transfers.doc(randomUUID());
      return db.runTransaction(async tx => {
        const company = (await tx.get(companyRef)).data();
        if (!company) fail('not-found', 'Company not found.');
        requireCurrentOwner(company, uid);
        const current = company.ownershipTransferId && await tx.get(transfers.doc(company.ownershipTransferId));
        const pending = current && current.data();
        if (pending?.status === 'pending' && pending.expiresAtMs > now()) {
          if (pending.toUserId === recipientId && pending.formerOwnerRoleId === roleId) {
            return { isOwner: true, transfer: transferView(current, uid, now()) };
          }
          fail('failed-precondition', 'Cancel the pending transfer before starting another one.');
        }
        const [role] = await Promise.all([tx.get(roles.doc(roleId)), recipientMembership(db, tx, companyRef, recipientId)]);
        if (!formerOwnerRole(roleId, role.data())) fail('invalid-argument', 'Choose an existing non-owner role for your access.');
        const timestamp = FieldValue.serverTimestamp();
        const transfer = {
          fromUserId: uid, toUserId: recipientId, status: 'pending', createdAt: timestamp,
          recipientName: clean(account.displayName) || nameOf(primary.data()) || account.email,
          recipientEmail: account.email, formerOwnerRoleId: roleId, formerOwnerRoleName: role.data().name,
          expiresAtMs: now() + TRANSFER_LIFETIME_MS,
        };
        tx.set(ref, transfer);
        tx.update(companyRef, { ownershipTransferId: ref.id });
        sendTransferAlert(db, tx, companyRef.id, ref.id, recipientId, 'Company ownership transfer requested',
          'Open Company Settings to review and accept or decline the transfer.', 'request');
        return { isOwner: true, transfer: transferView({ id: ref.id, data: () => transfer }, uid, now()) };
      });
    }

    if (!['accept', 'cancel', 'decline'].includes(action)) fail('invalid-argument', 'Choose an ownership transfer action.');
    const ref = transfers.doc(documentId(data.transferId, 'Ownership transfer'));
    if (action === 'accept') await verifiedRecipient(auth, uid);

    return db.runTransaction(async tx => {
      const [companyDoc, transferDoc] = await Promise.all([tx.get(companyRef), tx.get(ref)]);
      const company = companyDoc.data();
      const transfer = transferDoc.data();
      const actorId = action === 'cancel' ? transfer?.fromUserId : transfer?.toUserId;
      if (!company || actorId !== uid) fail('not-found', 'Ownership transfer not found.');
      const status = { accept: 'accepted', cancel: 'cancelled', decline: 'declined' }[action];
      const view = transferView(transferDoc, uid, now());
      if (view.status === status) return { isOwner: company.ownerId === uid, transfer: view };
      if (view.status !== 'pending' || company.ownershipTransferId !== ref.id || company.ownerId !== transfer.fromUserId) {
        fail('failed-precondition', 'This transfer is no longer pending.');
      }

      const timestamp = FieldValue.serverTimestamp();
      if (action === 'accept') {
        const [recipient, previousRows, oldRole, ownerRole, previousAccess, previousProfile] = await Promise.all([
          recipientMembership(db, tx, companyRef, uid), memberRows(tx, companyRef, transfer.fromUserId),
          tx.get(roles.doc(transfer.formerOwnerRoleId)), tx.get(roles.doc(OWNER_ROLE_ID)),
          tx.get(accessRef(db, transfer.fromUserId, companyRef.id)),
          tx.get(db.collection('users').doc(transfer.fromUserId)),
        ]);
        if (!formerOwnerRole(oldRole.id, oldRole.data()) || oldRole.data().name !== transfer.formerOwnerRoleName) {
          fail('failed-precondition', 'The outgoing owner’s role changed. Ask the current owner to start a new transfer.');
        }
        if (ownerRole.exists && !validRole(ownerRole.data())) fail('failed-precondition', 'The company owner role needs to be repaired before transferring ownership.');
        if (!ownerRole.exists) {
          tx.set(ownerRole.ref, {
            id: OWNER_ROLE_ID, name: 'Owner', description: 'All Permissions Enabled', color: 'red',
            listOfUserIdsToManage: [], permissionIdList: seedPermissions('Owner'), workspacePermissionsConfigured: true,
          });
        }

        const companyName = clean(company.name) || clean(company.companyName) || clean(company.displayName) || clean(company.businessName);
        const previousActiveRows = previousRows.filter(row => active(row.data()));
        const previousLinkedId = previousAccess.data()?.companyUserDocId || previousAccess.data()?.companyUserId;
        let primary = previousActiveRows.find(row => row.id === previousLinkedId) || previousActiveRows[0];
        if (!primary) {
          const memberRef = companyRef.collection('companyUsers').doc(`com_cu_${ref.id}`);
          primary = { id: memberRef.id, ref: memberRef };
          const profile = previousProfile.data() || {};
          tx.set(memberRef, {
            id: memberRef.id, userId: transfer.fromUserId, status: 'Active', dateCreated: timestamp,
            userName: nameOf(profile) || clean(previousAccess.data()?.userName) || clean(profile.email) || transfer.fromUserId,
            workerType: clean(previousAccess.data()?.workerType),
          });
          previousRows.push(primary);
        }
        const previousAccessState = { status: 'Active', active: true, isActive: true, accessActive: true, revoked: false };
        for (const field of ['userStatus', 'companyUserStatus', 'accessStatus', 'userAccessStatus']) {
          if (previousAccess.data()?.[field] !== undefined) previousAccessState[field] = 'Active';
        }
        tx.set(previousAccess.ref, previousAccessState, { merge: true });
        setMembershipRole(tx, previousRows, primary, previousAccess, companyRef.id, companyName,
          transfer.fromUserId, oldRole.id, oldRole.data().name, timestamp);
        setMembershipRole(tx, recipient.rows, recipient.primary, recipient.access, companyRef.id, companyName,
          uid, OWNER_ROLE_ID, ownerRole.data()?.name || 'Owner', timestamp);
        tx.update(companyRef, { ownerId: uid, updatedAt: timestamp });
      }

      tx.update(ref, { status, resolvedAt: timestamp, resolvedByUserId: uid });
      tx.set(db.doc(`users/${transfer.toUserId}/alerts/ownership_transfer_${ref.id}_request`),
        { status: 'Archived', read: true, archivedAt: timestamp }, { merge: true });
      signalAlertInbox(db, 'users', transfer.toUserId, tx);
      if (action === 'accept' || action === 'decline') {
        sendTransferAlert(db, tx, companyRef.id, ref.id, transfer.fromUserId,
          action === 'accept' ? 'Company ownership transferred' : 'Company ownership transfer declined',
          'Open Company Settings to see the outcome.', status);
      }
      return { isOwner: action === 'accept' || company.ownerId === uid, transfer: { ...view, status } };
    });
  };
}

module.exports = { createCompanyOwnershipTransfer };
