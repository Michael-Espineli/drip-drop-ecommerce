const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const admin = require('firebase-admin');
const { initializeApp, deleteApp } = require('firebase/app');
const { connectFirestoreEmulator, doc, getDoc, getDocs, collection, getFirestore, setDoc, terminate } = require('firebase/firestore');
const { createAlertInbox } = require('./alertInbox');
const { createIosAlertPush } = require('./iosAlertPush');

const projectId = 'demo-alert-routing';
const enabled = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
const adminApp = enabled && admin.initializeApp({ projectId });
const db = adminApp && adminApp.firestore();
const command = db && createAlertInbox(db);
const root = 'companies/pool';
const state = id => `${root}/alertReaders/north/states/${id}`;
const alert = id => `${root}/alerts/${id}`;
const access = uid => `users/${uid}/userAccess/pool`;
const personal = (uid, id) => `users/${uid}/alerts/${id}`;
const request = (uid, data = {}) => command({ auth: { uid }, data: { companyId: 'pool', ...data } });
const ids = result => result.alerts.map(item => item.id).sort();
const denied = (operation, code = 'permission-denied') => assert.rejects(operation, { code });

before(async () => {
  if (!db) return;
  const records = {
    [root]: { ownerId: 'owner' },
    'companies/otherPool': { ownerId: 'other-owner' },
    'featureFlags/feature_flag_001': { enabled: true },
    'featureFlags/feature_flag_011': { enabled: true },
    'featureFlags/feature_flag_014': { enabled: true },
    [`${root}/customers/pool-north`]: { tags: ['North'] },
    [`${root}/customers/pool-south`]: { tags: ['South'] },
    [`${root}/repairRequests/north-request`]: { customerId: 'pool-north' },
    [`${root}/repairRequests/south-request`]: { customerId: 'pool-south' },
    [`${root}/roles/dispatch`]: { name: 'Dispatch', permissionIdList: ['30'], regionalAccessMode: 'limited', customerRegionTags: ['North'] },
    [`${root}/roles/payroll`]: { name: 'Payroll', permissionIdList: ['424'] },
    [`${root}/roles/billing`]: { name: 'Billing', permissionIdList: ['404'] },
    [`${root}/roles/tech`]: { name: 'Tech', permissionIdList: ['240'] },
    [`${root}/roles/messages`]: { name: 'Message reviewer', permissionIdList: ['300'] },
    [alert('repair-north')]: { source: 'repairRequests', sourceId: 'north-request', title: 'North repair', status: 'unread' },
    [alert('repair-south')]: { source: 'repairRequests', sourceId: 'south-request', title: 'South repair', status: 'unread' },
    [alert('repair-unlinked')]: { source: 'repairRequests', sourceId: 'missing', title: 'Unlinked repair', status: 'unread' },
    [alert('billing')]: { source: 'monthlyBillingReview', managementOnly: true, deliveryTargets: ['web'], createdAt: new Date() },
    [alert('pay')]: { source: 'payChangeRequest', title: 'Pay request' },
    [alert('legacy')]: { title: 'Legacy company record' },
    [alert('private-todo')]: { source: 'todoList', title: 'Old private note' },
    [alert('manual-role')]: { source: 'alerts', manualAudienceConfigured: true, targetScope: 'role', recipientRoleId: 'dispatch' },
    [alert('direct')]: { source: 'alerts', manualAudienceConfigured: true, targetScope: 'specific', recipientUserIds: ['tech'] },
    [alert('chat')]: { source: 'chat', chatId: 'conversation' },
    'chats/conversation': { companyId: 'pool', participantIds: ['tech', 'homeowner'] },
    [personal('tech', 'old-repair-copy')]: { companyId: 'pool', source: 'repairRequests', sourceId: 'north-request', notificationGroupId: 'repair-north', title: 'Out of role copy' },
    [personal('homeowner', 'setup')]: { companyId: 'pool', source: 'salesAgreements', type: 'sales_agreement_service_setup', recipientUserId: 'homeowner' },
    [personal('tech', 'my-pay')]: { source: 'payChangeRequest', recipientUserId: 'tech', companyId: 'pool', route: '/company/my-pay?tab=requests' },
    [personal('tech', 'private-chat')]: { source: 'chat', chatId: 'conversation', companyId: 'pool', recipientUserId: 'tech' },
  };
  for (const [uid, roleId, overrides] of [
    ['north', 'dispatch', {}], ['south', 'dispatch', { customerRegionTags: ['South'] }],
    ['billing', 'billing', {}], ['payroll', 'payroll', {}], ['tech', 'tech', {}],
    ['reviewer', 'messages', {}], ['revoked', 'dispatch', { status: 'Revoked' }],
  ]) {
    records[access(uid)] = { roleId, roleName: uid === 'tech' ? 'Manager' : 'Custom', ...overrides };
    records[`${root}/companyUsers/${uid}`] = { userId: uid, userName: uid };
  }
  const batch = db.batch();
  for (const [path, fields] of Object.entries(records)) batch.set(db.doc(path), fields);
  await batch.commit();
});
after(async () => { if (adminApp) await adminApp.delete(); });

test('the inbox requires an active membership, current grants, and customer area', { skip: !enabled }, async () => {
  assert.deepEqual(ids(await request('north')), ['manual-role', 'repair-north']);
  assert.deepEqual(ids(await request('south')), ['manual-role', 'repair-south']);
  assert.deepEqual(ids(await request('billing')), ['billing']);
  assert.deepEqual(ids(await request('billing', { channel: 'ios' })), []);
  assert.deepEqual(ids(await request('payroll')), ['pay']);
  assert.deepEqual(ids(await request('tech')), ['chat', 'direct', 'my-pay', 'private-chat']);
  assert.deepEqual(ids(await request('reviewer')), ['chat']);
  assert.deepEqual(ids(await request('homeowner', { companyId: '' })), ['setup']);
  assert.ok(ids(await request('owner')).includes('legacy'));
  assert.ok(!ids(await request('owner')).includes('private-todo'));
  await denied(request('revoked'));
  await denied(request('other-owner'));
  await denied(request('tech', { action: 'get', scope: 'company', alertId: 'repair-north' }), 'not-found');
  await denied(request('tech', { action: 'get', companyId: '', scope: 'personal', alertId: 'old-repair-copy' }), 'not-found');
});

test('recipient review agrees with delivery and shared read state belongs to one reader', { skip: !enabled }, async () => {
  const review = { action: 'reviewAudience', scope: 'company', alertId: 'repair-north' };
  const result = await request('owner', review);
  assert.deepEqual(result.recipients.map(recipient => recipient.uid).sort(), ['north', 'owner']);
  await denied(request('north', review));

  await request('north', { action: 'updateStatus', scope: 'company', alertId: 'repair-north', status: 'archived' });
  assert.equal((await db.doc(state('repair-north')).get()).data().status, 'archived');
  assert.equal((await request('north')).alerts.find(item => item.id === 'repair-north').status, 'archived');
  assert.equal((await request('owner')).alerts.find(item => item.id === 'repair-north').status, 'unread');
  assert.equal((await db.doc(alert('repair-north')).get()).data().status, 'unread');
});

test('queued pushes check the latest role and ignore accounts outside the audience', { skip: !enabled }, async () => {
  let now = Date.now();
  const messages = [];
  const push = createIosAlertPush(db, { send: async message => messages.push(message) }, { now: () => now });
  for (const [index, uid] of ['north', 'tech', 'owner', 'revoked', 'other-owner'].entries()) {
    await push.syncDevice({ auth: { uid }, data: {
      installationKey: String(index + 1).repeat(64), revision: 1, token: `sample-token-installation-${index}`,
    } });
  }
  await db.doc(alert('queued')).set({
    source: 'repairRequests', sourceId: 'north-request', title: 'Private repair details',
    scheduledFor: admin.firestore.Timestamp.fromMillis(now + 30_000),
  });
  await push.enqueue(await db.doc(alert('queued')).get());
  assert.equal(messages.length, 0);
  await db.doc(access('north')).update({ roleId: 'tech' });
  try {
    now += 31_000;
    await push.processDue();
    assert.deepEqual(messages.map(message => message.data.recipientUserId), ['owner']);
    assert.doesNotMatch(JSON.stringify(messages), /Private repair details/);
    await denied(request('north', { action: 'get', scope: 'company', alertId: 'queued', channel: 'ios' }), 'not-found');
    await db.doc(access('north')).update({ roleId: 'dispatch' });
    await push.enqueue(await db.doc(alert('repair-north')).get());
    assert.deepEqual(messages.map(message => message.data.recipientUserId), ['owner', 'owner']);
  } finally {
    await db.doc(access('north')).update({ roleId: 'dispatch' });
  }
});

test('manual sends require company administration and respect user and role audiences', { skip: !enabled }, async () => {
  const { createCompanyAlertNotification } = require('./callableFunctions/general');
  const create = (uid, data) => createCompanyAlertNotification.run({ companyId: 'pool', title: 'Test notice', ...data }, { auth: { uid } });
  await denied(create('tech', { targetScope: 'team' }));
  await denied(create('owner', { targetScope: 'specific', recipientUserIds: ['revoked'] }), 'invalid-argument');
  await denied(create('owner', { targetScope: 'role', recipientRoleId: 'missing' }), 'invalid-argument');
  const { alertId: id, recipientCount } = await create('owner', {
    targetScope: 'role', recipientRoleId: 'dispatch',
    relatedEntity: { type: 'repairRequest', id: 'north-request', companyId: 'pool' },
  });
  assert.equal(recipientCount, 1);
  assert.ok(ids(await request('north')).includes(id));
  assert.ok(!ids(await request('south')).includes(id));
  const ownerInbox = await request('owner');
  assert.ok(!ids(ownerInbox).includes(id));
  assert.ok(ownerInbox.sent.some(item => item.id === id));
  const review = await request('owner', { action: 'reviewAudience', scope: 'company', alertId: id });
  assert.deepEqual(review.recipients.map(recipient => recipient.uid), ['north']);
});

test('role mutes apply to inboxes, recipient review, and scheduled delivery', { skip: !enabled }, async () => {
  const role = db.doc(`${root}/roles/dispatch`);
  const ownerRole = db.doc(`${root}/roles/1`);
  const scheduled = db.doc(alert('role-mute-scheduled'));
  const repair = { scope: 'company', alertId: 'repair-north' };
  const review = { action: 'reviewAudience', ...repair };
  const messages = [];
  let now = Date.now();
  const push = createIosAlertPush(db, { send: async message => messages.push(message) }, { now: () => now });
  await Promise.all(['north', 'owner'].map((uid, index) => push.syncDevice({ auth: { uid }, data: {
    installationKey: ['a', 'b'][index].repeat(64), revision: 1, token: `role-mute-sample-token-${uid}`,
  } })));
  await scheduled.set({
    source: 'repairRequests', sourceId: 'north-request', scheduledFor: new Date(now + 30_000),
  });
  await push.enqueue(await scheduled.get());
  try {
    await role.update({ mutedAlertCategories: { repairRequests: true } });
    assert.equal((await role.get()).data().permissionIdList[0], '30');
    assert.ok(!ids(await request('north')).includes('repair-north'));
    assert.ok(!ids(await request('south', { channel: 'ios' })).includes('repair-south'));
    assert.ok(ids(await request('north')).includes('manual-role'));
    await denied(request('north', { action: 'get', ...repair }), 'not-found');
    await denied(request('north', { action: 'updateStatus', status: 'unread', ...repair }), 'not-found');
    assert.deepEqual((await request('owner', review)).recipients.map(({ uid }) => uid), ['owner']);

    now += 31_000;
    await push.processDue();
    assert.deepEqual([...new Set(messages.map(message => message.data.recipientUserId))], ['owner']);

    await ownerRole.set({ name: 'Owner', permissionIdList: [], mutedAlertCategories: { repairRequests: true } });
    assert.ok(!ids(await request('owner')).includes('repair-north'));
    await role.update({ 'mutedAlertCategories.repairRequests': admin.firestore.FieldValue.delete() });
    assert.ok(ids(await request('north')).includes('repair-north'));
    assert.ok(!ids(await request('north')).includes('repair-south'));
    assert.ok(!ids(await request('tech')).includes('repair-north'));
  } finally {
    await Promise.all([role.update({ mutedAlertCategories: admin.firestore.FieldValue.delete() }), ownerRole.delete(), scheduled.delete()]);
  }
});

test('Firestore denies direct alert reads and recipient state changes', { skip: !enabled }, async () => {
  const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
  const clients = ['north', 'tech', 'owner', 'other-owner'].map(uid => {
    const app = initializeApp({ apiKey: 'local', projectId }, uid);
    const store = getFirestore(app);
    connectFirestoreEmulator(store, host, Number(port), { mockUserToken: { sub: uid, user_id: uid } });
    return { app, store };
  });
  try {
    for (const { store } of clients) {
      await denied(getDoc(doc(store, alert('repair-north'))));
      await denied(getDocs(collection(store, `${root}/alerts`)));
      await denied(setDoc(doc(store, state('repair-north')), { status: 'unread' }));
    }
    await denied(getDoc(doc(clients[1].store, personal('tech', 'old-repair-copy'))));
    await denied(getDocs(collection(clients[1].store, 'users/tech/alerts')));
    assert.equal((await getDoc(doc(clients[0].store, 'users/north/alertInbox/version'))).exists(), true);
    await denied(getDoc(doc(clients[1].store, 'users/north/alertInbox/version')));
    await getDoc(doc(clients[0].store, `${root}/alertInbox/version`));
    await denied(getDoc(doc(clients[3].store, `${root}/alertInbox/version`)));
    await denied(setDoc(doc(clients[2].store, `${root}/alertInbox/version`), { updatedAt: new Date() }));
    await denied(setDoc(doc(clients[1].store, alert('forged-manual')), { title: 'Fake notice' }));
    await setDoc(doc(clients[1].store, alert('native-labor-contract')), {
      category: 'receivedLaborContracts', route: 'recurringLaborContractDetailView', itemId: 'contract',
    });
  } finally {
    await Promise.all(clients.map(async ({ app, store }) => { await terminate(store); await deleteApp(app); }));
  }
});
