const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createCompanyOwnershipTransfer } = require('./companyOwnershipTransfer');
const { MemoryFirestore } = require('./testSupport/memoryFirestore');

const companyPath = 'companies/company';
const previousAccess = 'users/owner/userAccess/company';
const nextAccess = 'users/recipient/userAccess/company';
const previousRow = `${companyPath}/companyUsers/owner-record`;
const nextRow = `${companyPath}/companyUsers/recipient-record`;

function fixture() {
  const db = new MemoryFirestore({
    [companyPath]: { ownerId: 'owner', name: 'Example Pools', stripeConnectedAccountId: 'acct_fixture' },
    [previousAccess]: { roleId: '1', roleName: 'Owner', active: true },
    [nextAccess]: { roleId: 'office', roleName: 'Office', active: true, customerTagAccess: ['north'] },
    [previousRow]: { userId: 'owner', roleId: '1', roleName: 'Owner', status: 'Active' },
    [nextRow]: { userId: 'recipient', roleId: 'office', roleName: 'Office', status: 'Active' },
    [`${companyPath}/roles/1`]: { name: 'Owner', permissionIdList: ['300'] },
    [`${companyPath}/roles/office`]: { name: 'Office', permissionIdList: ['260'] },
    [`${companyPath}/roles/manager`]: { name: 'Manager', permissionIdList: ['264'] },
    [`${companyPath}/companyUsers/unverified`]: { userId: 'unverified', status: 'Active' },
    'users/unverified/userAccess/company': { roleId: 'office', active: true },
  });
  const account = uid => ({ uid, email: `${uid}@example.test`, emailVerified: uid !== 'unverified' });
  const auth = {
    getUser: async uid => account(uid),
    getUsers: async identifiers => ({ users: identifiers.map(({ uid }) => account(uid)) }),
  };
  let time = Date.UTC(2026, 11, 25);
  const handler = createCompanyOwnershipTransfer(db, auth, () => time);
  const call = (uid, action, fields) => handler({ auth: uid ? { uid } : null, data: { companyId: 'company', action, ...fields } });
  const request = (uid = 'owner', recipientId = 'recipient', formerOwnerRoleId = 'office') =>
    call(uid, 'request', { recipientId, formerOwnerRoleId });
  return { db, call, request, expire: () => { time += 8 * 24 * 60 * 60 * 1000; } };
}

test('only the recorded owner can request and only the eligible recipient can accept', async () => {
  const { db, call, request } = fixture();
  await assert.rejects(call(null, 'status'), { code: 'unauthenticated' });
  await assert.rejects(call('recipient', 'options'), { code: 'permission-denied' });
  const options = await call('owner', 'options');
  assert.deepEqual(options.recipients, [{ id: 'recipient', name: 'recipient@example.test', email: 'recipient@example.test' }]);
  assert.deepEqual(options.roles.map(role => role.id), ['manager', 'office']);
  await assert.rejects(request('recipient'), { code: 'permission-denied' });
  await assert.rejects(request('owner', 'owner'), { code: 'invalid-argument' });
  await assert.rejects(request('owner', 'other-company-member'), { code: 'failed-precondition' });
  await assert.rejects(request('owner', 'unverified'), { code: 'failed-precondition' });
  await assert.rejects(request('owner', 'recipient', '1'), { code: 'invalid-argument' });
  assert.equal(db.records.get(companyPath).ownershipTransferId, undefined);

  const { transfer } = await request();
  assert.equal((await request()).transfer.id, transfer.id);
  assert.equal(db.records.get(companyPath).ownerId, 'owner');
  assert.equal((await call('outsider', 'status')).transfer, null);
  assert.equal((await call('recipient', 'status')).transfer.direction, 'incoming');
  assert.equal(db.records.get(`users/recipient/alerts/ownership_transfer_${transfer.id}_request`).status, 'Unread');
  await assert.rejects(call('outsider', 'accept', { transferId: transfer.id }), { code: 'not-found' });
  await assert.rejects(call('owner', 'accept', { transferId: transfer.id }), { code: 'not-found' });
  await assert.rejects(call('recipient', 'cancel', { transferId: transfer.id }), { code: 'not-found' });

  const [accepted, retry] = await Promise.all([
    call('recipient', 'accept', { transferId: transfer.id }),
    call('recipient', 'accept', { transferId: transfer.id }),
  ]);
  assert.equal(accepted.transfer.status, 'accepted');
  assert.deepEqual(retry, accepted);
  assert.equal(db.records.get(companyPath).ownerId, 'recipient');
  assert.equal(db.records.get(companyPath).stripeConnectedAccountId, 'acct_fixture');
  assert.equal(db.records.get(previousAccess).roleName, 'Office');
  assert.equal(db.records.get(previousRow).roleName, 'Office');
  assert.equal(db.records.get(nextRow).roleName, 'Owner');
  assert.equal(db.records.get(nextAccess).roleId, '1');
  assert.deepEqual(db.records.get(nextAccess).customerTagAccess, ['north']);
  assert.equal(db.records.get(`users/recipient/alerts/ownership_transfer_${transfer.id}_request`).status, 'Archived');
  assert.equal(db.records.get(`users/owner/alerts/ownership_transfer_${transfer.id}_accepted`).status, 'Unread');
  await assert.rejects(request(), { code: 'permission-denied' });
});

test('cancelled, declined, expired and inactive-member requests cannot change ownership', async () => {
  const { db, call, request, expire } = fixture();
  const cancelled = (await request()).transfer;
  await assert.rejects(request('owner', 'recipient', 'manager'), { code: 'failed-precondition' });
  await call('owner', 'cancel', { transferId: cancelled.id });
  await assert.rejects(call('recipient', 'accept', { transferId: cancelled.id }), { code: 'failed-precondition' });

  const declined = (await request()).transfer;
  await call('recipient', 'decline', { transferId: declined.id });
  await assert.rejects(call('recipient', 'accept', { transferId: declined.id }), { code: 'failed-precondition' });

  const expired = (await request()).transfer;
  expire();
  assert.equal((await call('recipient', 'status')).transfer.status, 'expired');
  await assert.rejects(call('recipient', 'accept', { transferId: expired.id }), { code: 'failed-precondition' });

  const inactive = (await request()).transfer;
  db.set(nextAccess, { accessStatus: 'Revoked' }, { merge: true });
  await assert.rejects(call('recipient', 'accept', { transferId: inactive.id }), { code: 'failed-precondition' });
  assert.equal(db.records.get(companyPath).ownerId, 'owner');
  assert.equal(db.records.get(previousAccess).roleId, '1');
  assert.equal(db.records.get(nextAccess).roleId, 'office');
});

test('legacy owners without a membership get the selected role and an active membership', async () => {
  const { db, call, request } = fixture();
  db.records.delete(previousRow);
  db.records.delete(previousAccess);
  db.records.delete(`${companyPath}/roles/1`);
  const { transfer } = await request();
  await call('recipient', 'accept', { transferId: transfer.id });
  const access = db.records.get(previousAccess);
  assert.equal(access.active, true);
  assert.equal(access.roleId, 'office');
  assert.equal(db.records.get(`${companyPath}/companyUsers/${access.companyUserDocId}`).userId, 'owner');
  assert.equal(db.records.get(`${companyPath}/roles/1`).name, 'Owner');
});
