const { createHash, randomUUID } = require('node:crypto');
const { FieldValue, Timestamp } = require('firebase-admin/firestore');
const { HttpsError } = require('./appErrors');
const { active, companyActor } = require('./companyActor');

const minute = 60 * 1000;
const day = 24 * 60 * minute;
const leaseDuration = 5 * minute;
const batchSize = 25;
const digest = value => createHash('sha256').update(value).digest('hex');
const timestamp = value => value?.toMillis?.() || 0;

function id(value) {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed.length <= 1500 && !trimmed.includes('/') && trimmed !== '.' && trimmed !== '..' ? trimmed : '';
}

function allowsPush(alert) {
  const status = String(alert.status || '').trim().toLowerCase();
  return alert.channels?.ios !== false && alert.channels?.push !== false &&
    (!Array.isArray(alert.deliveryTargets) || !alert.deliveryTargets.length || alert.deliveryTargets.includes('ios')) &&
    !alert.read && !alert.readAt && !alert.archivedAt && !['read', 'archived', 'dismissed', 'cancelled', 'canceled'].includes(status);
}

function scheduledTime(alert) {
  return timestamp(alert.scheduledFor ?? alert.deliveryAt ?? alert.dueAt);
}

function notificationKey(ref, alert) {
  const [scope, ownerId, , alertId] = ref.path.split('/');
  const companyId = scope === 'companies' ? ownerId : id(alert.companyId || alert.recipientCompanyId);
  if (alert.source === 'chat' && id(alert.chatId) && id(alert.sourceId)) {
    return digest(JSON.stringify(['chat', alert.chatId, alert.sourceId]));
  }
  const groupId = id(alert.notificationGroupId) || (scope === 'companies' ? alertId : '');
  return digest(JSON.stringify(companyId && groupId ? [companyId, groupId] : [ref.path]));
}

async function inBatches(items, action) {
  for (let index = 0; index < items.length; index += batchSize) {
    const results = await Promise.allSettled(items.slice(index, index + batchSize).map(action));
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
  }
}

function createIosAlertPush(db, messaging, { now = Date.now, logger = console } = {}) {
  const devices = db.collection('iosAlertDevices');
  const jobs = db.collection('iosAlertPushQueue');
  const deliveries = db.collection('iosAlertPushDeliveries');
  const featureFlag = db.doc('featureFlags/feature_flag_011');

  async function syncDevice(request) {
    const { installationKey, revision, token } = request.data || {};
    if (typeof installationKey !== 'string' || !/^[a-f0-9]{64}$/.test(installationKey) ||
        !Number.isSafeInteger(revision) || revision < 1 ||
        !(token === null || (typeof token === 'string' && /^[A-Za-z0-9_:\-]{20,4096}$/.test(token)))) {
      throw new HttpsError('invalid-argument', 'Invalid iOS push registration.');
    }

    const uid = request.auth?.uid;
    if (token && (!uid || request.auth.token?.firebase?.sign_in_provider === 'anonymous')) {
      throw new HttpsError('unauthenticated', 'Sign in to register for push notifications.');
    }

    // Possession of the installation key allows this device to clear its registration after sign-out.
    // A cleared record retains the revision so an earlier request cannot restore the old account.
    const ref = devices.doc(digest(installationKey));
    await db.runTransaction(async transaction => {
      const current = (await transaction.get(ref)).data();
      if (current?.revision >= revision) return;
      transaction.set(ref, {
        revision,
        updatedAt: FieldValue.serverTimestamp(),
        ...(token ? { userId: uid, token } : {}),
      });
    });
    return { ok: true };
  }

  async function canReceiveCompanyAlert(companyId, uid, alert) {
    try {
      const actor = await companyActor(db, { get: ref => ref.get() }, companyId, uid, {}, { allowPlatformAdmin: false });
      return !alert.managementOnly || actor.admin;
    } catch (error) {
      if (error.code === 'permission-denied' || error.code === 'invalid-argument') return false;
      throw error;
    }
  }

  async function companyRecipients(companyId, alert) {
    const company = db.collection('companies').doc(companyId);
    const snapshot = await company.get();
    if (!snapshot.exists) return [];

    const candidates = new Set([id(alert.recipientUserId), id(alert.assignedToUserId)].filter(Boolean));
    if (!candidates.size && String(alert.targetScope).trim().toLowerCase() !== 'specific') {
      const members = await company.collection('companyUsers').get();
      for (const member of members.docs) {
        const data = member.data();
        const uid = id(data.userId || data.uid || data.authUserId || member.id);
        if (uid && active(data)) candidates.add(uid);
      }
      const ownerId = id(snapshot.data().ownerId);
      if (ownerId) candidates.add(ownerId);
    }

    const recipients = [];
    await inBatches([...candidates], async uid => {
      if (await canReceiveCompanyAlert(companyId, uid, alert)) recipients.push(uid);
    });
    return recipients;
  }

  async function sendToDevice(device, key, route) {
    const registration = device.data();
    const ref = deliveries.doc(digest(`${key}:${device.id}:${route.recipientUserId}`));
    const leaseId = randomUUID();
    const claim = await db.runTransaction(async transaction => {
      const [savedDevice, savedDelivery] = await Promise.all([transaction.get(device.ref), transaction.get(ref)]);
      const current = savedDevice.data();
      const delivery = savedDelivery.data();
      if (current?.userId !== route.recipientUserId || current.token !== registration.token || delivery?.sentAt) return 'skip';
      if (timestamp(delivery?.leaseUntil) > now()) return 'busy';
      transaction.set(ref, { leaseId, leaseUntil: Timestamp.fromMillis(now() + leaseDuration) });
      return 'send';
    });
    if (claim === 'skip') return;
    if (claim === 'busy') throw new Error('Push delivery is already in progress.');

    try {
      await messaging.send({
        token: registration.token,
        data: { notificationIntent: 'dripDropAlert', ...route },
        apns: {
          headers: {
            'apns-push-type': 'alert',
            'apns-priority': '10',
            'apns-collapse-id': key,
            'apns-expiration': String(Math.floor((now() + day) / 1000)),
          },
          payload: { aps: { alert: { title: 'DripDrop', body: 'You have a new alert.' }, sound: 'default' } },
        },
      });
    } catch (error) {
      const invalidToken = ['messaging/registration-token-not-registered', 'messaging/invalid-registration-token'].includes(error.code);
      await db.runTransaction(async transaction => {
        const [savedDevice, savedDelivery] = await Promise.all([transaction.get(device.ref), transaction.get(ref)]);
        if (invalidToken && savedDevice.data()?.revision === registration.revision) {
          transaction.set(device.ref, { revision: registration.revision, updatedAt: FieldValue.serverTimestamp() });
        }
        if (savedDelivery.data()?.leaseId === leaseId) transaction.delete(ref);
      });
      if (!invalidToken) throw error;
      return;
    }

    await db.runTransaction(async transaction => {
      if ((await transaction.get(ref)).data()?.leaseId === leaseId) {
        transaction.set(ref, { sentAt: FieldValue.serverTimestamp() });
      }
    });
  }

  async function deliver(alertSnapshot) {
    const [scope, ownerId, , alertId] = alertSnapshot.ref.path.split('/');
    const alert = alertSnapshot.data();
    // Company workflow and manual alert copies can live in a personal inbox.
    // Validate current company access before notifying a device about a copy.
    const linkedCompanyId = id(alert.companyId || alert.recipientCompanyId);
    if (scope === 'users' && linkedCompanyId && id(alert.notificationGroupId) &&
        !await canReceiveCompanyAlert(linkedCompanyId, ownerId, alert)) return;

    const recipients = scope === 'users' ? [ownerId] : await companyRecipients(ownerId, alert);
    const key = notificationKey(alertSnapshot.ref, alert);
    await inBatches(recipients, async recipientUserId => {
      const registrations = await devices.where('userId', '==', recipientUserId).get();
      await inBatches(registrations.docs, device => sendToDevice(device, key, { scope, ownerId, alertId, recipientUserId }));
    });
  }

  async function processJob(ref) {
    const leaseId = randomUUID();
    const job = await db.runTransaction(async transaction => {
      const current = (await transaction.get(ref)).data();
      if (!current?.nextAttemptAt || timestamp(current.nextAttemptAt) > now()) return null;
      transaction.update(ref, { leaseId, nextAttemptAt: Timestamp.fromMillis(now() + leaseDuration) });
      return current;
    });
    if (!job) return;

    let nextAttemptAt;
    const attempts = job.attempts + 1;
    try {
      const alert = await db.doc(job.alertPath).get();
      if (alert.exists && allowsPush(alert.data())) {
        const dueAt = scheduledTime(alert.data());
        if (dueAt > now()) nextAttemptAt = dueAt;
        else if (now() - Math.max(dueAt, timestamp(job.createdAt)) < day &&
            (await featureFlag.get()).data()?.enabled === true) await deliver(alert);
      }
    } catch (error) {
      // Never log the FCM request or error message, which can include a device token.
      logger.warn('iOS alert push delivery failed', { jobId: ref.id, code: error.code || 'retry', attempts });
      nextAttemptAt = now() + Math.min(2 ** Math.min(attempts - 1, 5), 30) * minute;
    }

    await db.runTransaction(async transaction => {
      if ((await transaction.get(ref)).data()?.leaseId !== leaseId) return;
      transaction.update(ref, {
        attempts,
        leaseId: FieldValue.delete(),
        nextAttemptAt: nextAttemptAt ? Timestamp.fromMillis(nextAttemptAt) : FieldValue.delete(),
      });
    });
  }

  async function enqueue(snapshot) {
    if (!snapshot) return;
    const alert = snapshot.data();
    if (!allowsPush(alert)) return;
    const ref = jobs.doc(digest(snapshot.ref.path));
    await db.runTransaction(async transaction => {
      if ((await transaction.get(ref)).exists) return;
      transaction.set(ref, {
        alertPath: snapshot.ref.path,
        createdAt: snapshot.createTime || Timestamp.fromMillis(now()),
        nextAttemptAt: Timestamp.fromMillis(Math.max(now(), scheduledTime(alert))),
        attempts: 0,
      });
    });
    await processJob(ref);
  }

  async function processDue() {
    const due = await jobs.where('nextAttemptAt', '<=', Timestamp.fromMillis(now())).orderBy('nextAttemptAt').limit(100).get();
    await inBatches(due.docs, job => processJob(job.ref));
  }

  return { syncDevice, enqueue, processDue };
}

module.exports = { createIosAlertPush };
