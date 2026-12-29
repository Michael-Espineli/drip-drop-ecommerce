const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test, before, after } = require('node:test');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');
const { createIosAlertPush } = require('./iosAlertPush');

const app = process.env.FIRESTORE_EMULATOR_HOST
  ? initializeApp({ projectId: 'demo-ios-alert-push' }, 'ios-alert-push-tests') : null;
const db = app && getFirestore(app);
const skip = !db;
const flag = db?.doc('featureFlags/feature_flag_011');
before(async () => { if (flag) await flag.set({ enabled: true }); });
after(async () => { if (app) await deleteApp(app); });

function fixture() {
  const suffix = randomUUID();
  const messages = [];
  let time = Date.now();
  let send = async message => { messages.push(message); };
  const push = createIosAlertPush(db, { send: message => send(message) }, { now: () => time, logger: { warn() {} } });
  return {
    push,
    messages,
    user: label => `${label}-${suffix}`,
    later: delta => { time += delta; },
    timestamp: delta => Timestamp.fromMillis(time + delta),
    sender: action => { send = action; },
    async register(userId, token, platform = 'ios') {
      const installationKey = (randomUUID() + randomUUID()).replaceAll('-', '');
      const register = platform === 'android' ? push.syncAndroidDevice : push.syncDevice;
      await register({ auth: { uid: userId }, data: { installationKey, revision: 1, token } });
      return installationKey;
    },
    async create(path, fields = {}) {
      const ref = db.doc(path);
      await ref.create({ status: 'unread', ...fields });
      return ref.get();
    },
  };
}

test('a personal alert targets only its recipient, with a visible APNs payload and no alert content', { skip }, async () => {
  const f = fixture();
  const recipient = f.user('recipient');
  const token = 'example-personal-token-123';
  await f.register(recipient, token);
  await f.register(f.user('other'), 'example-unrelated-token-123');
  const alert = await f.create(`users/${recipient}/alerts/personal`, { title: 'Confidential title', message: 'Confidential body' });
  await Promise.all([f.push.enqueue(alert), f.push.enqueue(alert)]);
  await f.push.enqueue(alert);
  assert.equal(f.messages.length, 1);
  const [message] = f.messages;
  assert.equal(message.token, token);
  assert.deepEqual(message.data, {
    notificationIntent: 'dripDropAlert', scope: 'users', ownerId: recipient, alertId: 'personal', recipientUserId: recipient,
  });
  assert.equal(message.apns.headers['apns-push-type'], 'alert');
  assert.equal(message.apns.payload.aps.sound, 'default');
  assert.doesNotMatch(JSON.stringify(message), /Confidential/);
});

test('chat alerts route to both mobile platforms without including the message content', { skip }, async () => {
  const f = fixture();
  const recipient = f.user('chat-recipient'), sender = f.user('chat-sender'), chatId = f.user('chat');
  await db.doc('featureFlags/feature_flag_001').set({ enabled: true });
  await f.create(`chats/${chatId}`, { participantIds: [sender, recipient] });
  await f.register(recipient, 'example-ios-chat-token-123');
  await f.register(recipient, 'example-android-chat-token-123', 'android');
  await f.register(f.user('unrelated'), 'example-unrelated-android-token', 'android');
  const root = `users/${recipient}/alerts`;
  const alert = await f.create(`${root}/chat`, {
    source: 'chat', sourceId: 'message-1', chatId, recipientUserId: recipient,
    deliveryTargets: ['web', 'ios'], message: 'Confidential chat content.',
  });
  await f.push.enqueue(alert);
  await f.push.enqueue(alert);
  assert.equal(f.messages.length, 2);
  const android = f.messages.find(message => message.token === 'example-android-chat-token-123');
  const ios = f.messages.find(message => message.token === 'example-ios-chat-token-123');
  assert.equal(android?.data.notificationIntent, 'dripDropAndroidChat');
  assert.equal(android?.data.recipientUserId, recipient);
  assert.equal(android?.android.priority, 'high');
  assert.ok(ios?.apns.payload.aps.alert);
  assert.doesNotMatch(JSON.stringify(f.messages), /Confidential/);
  f.messages.length = 0;
  await f.push.enqueue(await f.create(`${root}/non-chat`, { source: 'other' }));
  assert.deepEqual(f.messages.map(message => message.token), ['example-ios-chat-token-123']);
});

test('team alerts use current membership, respect management-only visibility and deduplicate personal copies', { skip }, async () => {
  const f = fixture();
  const companyId = f.user('company');
  const owner = f.user('owner');
  const member = f.user('member');
  const revoked = f.user('revoked');
  const company = `companies/${companyId}`;
  await Promise.all([
    f.create(company, { ownerId: owner }),
    f.create(`${company}/companyUsers/member`, { userId: member, status: 'active' }),
    f.create(`${company}/companyUsers/revoked`, { userId: revoked, status: 'inactive' }),
    f.create(`users/${member}/userAccess/${companyId}`, { status: 'active' }),
    f.create(`users/${revoked}/userAccess/${companyId}`, { status: 'active' }),
    f.register(owner, 'example-owner-token-123'),
    f.register(member, 'example-member-token-123'),
    f.register(revoked, 'example-revoked-token-123'),
  ]);
  const team = await f.create(`${company}/alerts/team`, { source: 'alerts', targetScope: 'team', manualAudienceConfigured: true });
  const personal = await f.create(`users/${owner}/alerts/team-copy`, { companyId, source: 'alerts', targetScope: 'specific', recipientUserId: owner, notificationGroupId: 'team' });
  const staleCopy = await f.create(`users/${revoked}/alerts/team-copy`, { companyId, source: 'alerts', targetScope: 'specific', recipientUserId: revoked, notificationGroupId: 'team' });
  await f.push.enqueue(personal);
  await f.push.enqueue(team);
  await f.push.enqueue(staleCopy);
  assert.deepEqual(f.messages.map(message => message.data.recipientUserId).sort(), [member, owner].sort());
  f.messages.length = 0;
  await f.push.enqueue(await f.create(`${company}/alerts/management`, { managementOnly: true }));
  assert.deepEqual(f.messages.map(message => message.data.recipientUserId), [owner]);
});

test('scheduled alerts wait, then recheck dismissal and push preferences', { skip }, async () => {
  const f = fixture();
  const recipient = f.user('scheduled');
  await f.register(recipient, 'example-scheduled-token-123');
  const root = `users/${recipient}/alerts`;
  const scheduledFor = f.timestamp(90_000);
  const scheduled = await f.create(`${root}/scheduled`, { scheduledFor });
  const dismissed = await f.create(`${root}/dismissed`, { scheduledFor });
  await f.push.enqueue(scheduled);
  await f.push.enqueue(dismissed);
  await f.push.enqueue(await f.create(`${root}/disabled`, { channels: { push: false } }));
  assert.equal(f.messages.length, 0);
  await dismissed.ref.update({ status: 'archived' });
  f.later(90_000);
  await f.push.processDue();
  assert.deepEqual(f.messages.map(message => message.data.alertId), ['scheduled']);
});

test('transient messaging failures retry only unfinished devices and discard unregistered tokens', { skip }, async () => {
  const f = fixture();
  const recipient = f.user('retry');
  const valid = 'example-valid-device-token-123';
  const transient = 'example-retry-device-token-123';
  const expired = 'example-expired-device-token-123';
  await Promise.all([valid, transient, expired].map(token => f.register(recipient, token)));
  let failedOnce = false;
  f.sender(async message => {
    if (message.token === expired) throw Object.assign(new Error(), { code: 'messaging/registration-token-not-registered' });
    if (message.token === transient && !failedOnce) {
      failedOnce = true;
      throw Object.assign(new Error(), { code: 'messaging/server-unavailable' });
    }
    f.messages.push(message);
  });
  const alert = await f.create(`users/${recipient}/alerts/retry`);
  await f.push.enqueue(alert);
  assert.deepEqual(f.messages.map(message => message.token), [valid]);
  f.later(60_000);
  await f.push.processDue();
  assert.deepEqual(f.messages.map(message => message.token), [valid, transient]);
  const registrations = await db.collection('iosAlertDevices').where('userId', '==', recipient).get();
  assert.deepEqual(registrations.docs.map(doc => doc.data().token).sort(), [transient, valid]);
});

test('an installation can change accounts, clear on sign-out and reject stale registrations', { skip }, async () => {
  const f = fixture();
  const oldUser = f.user('old');
  const newUser = f.user('new');
  const token = 'example-reassigned-device-token-123';
  const installationKey = await f.register(oldUser, token);
  await assert.rejects(f.push.syncDevice({ data: { installationKey, revision: 2, token } }), { code: 'unauthenticated' });
  await f.push.syncDevice({ auth: { uid: newUser }, data: { installationKey, revision: 2, token } });
  await f.push.enqueue(await f.create(`users/${oldUser}/alerts/after-switch`));
  await f.push.enqueue(await f.create(`users/${newUser}/alerts/after-switch`));
  await f.push.syncDevice({ data: { installationKey, revision: 3, token: null } });
  await f.push.syncDevice({ auth: { uid: newUser }, data: { installationKey, revision: 2, token } });
  await f.push.enqueue(await f.create(`users/${newUser}/alerts/after-sign-out`));
  assert.deepEqual(f.messages.map(message => message.data.recipientUserId), [newUser]);
});

test('the existing Alerts and Notifications switch stops push delivery', { skip }, async () => {
  const f = fixture();
  const recipient = f.user('feature-disabled');
  await f.register(recipient, 'example-feature-disabled-token-123');
  await flag.update({ enabled: false });
  try {
    await f.push.enqueue(await f.create(`users/${recipient}/alerts/feature-disabled`));
    assert.deepEqual(f.messages, []);
  } finally {
    await flag.update({ enabled: true });
  }
});
