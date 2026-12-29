const { FieldValue } = require('firebase-admin/firestore');
const { fail, documentId } = require('./companyActor');
const { alertId, alertRecord, createAlertAudience, isSharedAlertCopy, linkedCompanyId } = require('./alertAudience');
const { hasPlatformAdminAccess } = require('./platformAccess');

const millis = value => value?.toMillis?.() ?? (value instanceof Date ? value.getTime() : value);
const timestampFields = ['date', 'createdAt', 'updatedAt', 'readAt', 'archivedAt', 'scheduledFor', 'deliveryAt', 'dueAt'];
const companyAlertState = (db, companyId, uid) =>
  db.collection(`companies/${companyId}/alertReaders/${uid}/states`);
const currentAlertState = (alert, state) => state?.status &&
  (!alert.reopenedAt || millis(state.updatedAt) >= millis(alert.reopenedAt)) ? state : null;
const isArchived = alert => ['archived', 'dismissed', 'cancelled', 'canceled'].includes(String(alert.status).toLowerCase()) || Boolean(alert.archivedAt);

function alertForClient(snapshot, scope, state, companyId, uid) {
  const alert = snapshot.data();
  const readerState = !isArchived(alert) && currentAlertState(alert, state);
  const payload = {
    ...alert,
    ...(readerState ? {
      status: readerState.status, read: readerState.status === 'read', readAt: readerState.readAt, archivedAt: readerState.archivedAt,
    } : {}),
    ...(scope === 'company' ? { companyId } : {}),
    id: snapshot.id,
    notificationScope: scope,
  };
  delete payload.recipientUserIds;
  delete payload.findingKeys;
  if (uid && scope === "company" && alert.targetScope === "specific") payload.recipientUserId = uid;
  for (const field of timestampFields) {
    if (payload[field] != null) payload[field] = millis(payload[field]);
  }
  return payload;
}

function visibleOn(alert, channel) {
  return (!Array.isArray(alert.deliveryTargets) || !alert.deliveryTargets.length || alert.deliveryTargets.includes(channel)) &&
    (channel === 'web' ? alert.channels?.dashboard !== false : alert.channels?.ios !== false);
}

function signalAlertInbox(db, collection, id, writer = db) {
  const ref = db.doc(`${collection}/${id}/alertInbox/version`);
  const update = { updatedAt: FieldValue.serverTimestamp() };
  return writer === db ? ref.set(update) : writer.set(ref, update);
}

function createAlertInbox(db) {
  return async request => {
    const uid = request.auth?.uid;
    if (!uid) fail('unauthenticated', 'Sign in to open alerts.');
    const { action = 'list', companyId: inputCompanyId, alertId: inputId, scope, status, platformPreview } = request.data || {};
    const channel = request.data?.channel === 'ios' ? 'ios' : 'web';
    const companyId = inputCompanyId ? documentId(inputCompanyId, 'Company') : '';
    const personal = db.collection(`users/${uid}/alerts`);
    const company = companyId && db.doc(`companies/${companyId}`);
    const companyAlerts = company && company.collection('alerts');
    const states = company && companyAlertState(db, companyId, uid);
    const audience = createAlertAudience(db);

    if (platformPreview === true) {
      if (action !== 'list' || !company || !(await hasPlatformAdminAccess(uid, request.auth.token || {}, db))) fail('permission-denied', 'Platform admin access is required.');
      const snapshot = await companyAlerts.orderBy('createdAt', 'desc').limit(4).get();
      return { alerts: snapshot.docs.map(doc => alertForClient(doc, 'company', null, companyId)) };
    }

    const actor = company && await audience.actorFor(companyId, uid);
    if (company && !actor) fail('permission-denied', 'Active company access is required.');

    const canReviewSent = alert => Boolean(actor?.admin && alert.source === 'alerts' &&
      alert.manualAudienceConfigured && alert.createdByUserId === uid);
    const canReviewSentRecord = alert => canReviewSent(alert) && (!alert.relatedEntity ||
      audience.canReadLinkedRecord(actor, alertRecord(alert)));

    if (action === 'list') {
      const [own, shared, readStates] = await Promise.all([
        personal.get(), companyAlerts && companyAlerts.get(), states && states.get(),
      ]);
      const stateById = new Map((readStates?.docs || []).map(doc => [doc.id, doc.data()]));
      // Earlier workflow versions wrote copies with their own read state. The shared alert now controls access.
      const legacyStates = new Map();
      const ownAlerts = [];
      for (const doc of own.docs) {
        const alert = doc.data();
        if (isSharedAlertCopy(alert)) {
          if (companyId && linkedCompanyId(alert) === companyId && alertId(alert.notificationGroupId)) {
            legacyStates.set(alert.notificationGroupId, alert);
          }
        } else if ((!companyId || linkedCompanyId(alert) === companyId) && visibleOn(alert, channel) &&
          await audience.forPersonal(uid, alert)) {
          ownAlerts.push(alertForClient(doc, 'personal'));
        }
      }

      const eligibleShared = [];
      const sent = [];
      for (const doc of shared?.docs || []) {
        const alert = doc.data();
        if (channel === 'web' && await canReviewSentRecord(alert)) {
          sent.push(alertForClient(doc, 'company', null, companyId));
        }
        if (visibleOn(alert, channel) && await audience.forCompany(companyId, uid, alert)) {
          eligibleShared.push(alertForClient(doc, 'company', stateById.get(doc.id) || legacyStates.get(doc.id), companyId, uid));
        }
      }
      return { alerts: [...ownAlerts, ...eligibleShared], sent, canManage: actor?.admin === true };
    }

    if (['countCustomerLinks', 'deleteCustomerLinks'].includes(action)) {
      const customerId = documentId(request.data.customerId, 'Customer');
      if (!actor || (!actor.admin && !actor.permissions.includes('16')) ||
          !await audience.inCustomerArea(actor, { collection: 'customers', id: customerId, regional: true })) {
        fail('permission-denied', 'Customer deletion access is required.');
      }
      const snapshot = await companyAlerts.where('relatedEntity.id', '==', customerId).get();
      const links = snapshot.docs.filter(doc => doc.data().relatedEntity?.type === 'customer');
      if (action === 'deleteCustomerLinks') {
        const writer = db.bulkWriter();
        const writes = links.map(doc => writer.delete(doc.ref, { lastUpdateTime: doc.updateTime }));
        // Observe individual failures and ensure all queued deletions are flushed.
        await Promise.all([Promise.all(writes), writer.close()]);
      }
      return { count: links.length };
    }

    const id = documentId(inputId, 'Alert');
    if (scope !== 'personal' && (scope !== 'company' || !company)) fail('invalid-argument', 'Choose a valid alert scope.');
    const ref = scope === 'company' ? companyAlerts.doc(id) : personal.doc(id);
    const snapshot = await ref.get();
    const alert = snapshot.data();
    if (action === 'reviewAudience') {
      if (scope !== 'company' || !actor?.admin) fail('permission-denied', 'Company admin access is required.');
      if (!alert || (!await canReviewSentRecord(alert) && !await audience.forCompany(companyId, uid, alert))) {
        fail('not-found', 'This alert is unavailable.');
      }
      const uids = await audience.recipients(companyId, alert);
      const recipients = await Promise.all(uids.map(async recipient => {
        const staff = await audience.actorFor(companyId, recipient);
        return { uid: recipient, name: staff.name, role: staff.role?.name || (staff.company.ownerId === recipient ? 'Owner' : '') };
      }));
      return { recipients: recipients.sort((a, b) => a.name.localeCompare(b.name)) };
    }
    const eligible = alert && visibleOn(alert, channel) && (scope === 'company'
      ? await audience.forCompany(companyId, uid, alert)
      : await audience.forPersonal(uid, alert));
    if (!eligible) fail('not-found', 'This alert is unavailable.');
    const state = scope === 'company' ? states.doc(id) : null;

    if (action === 'get') {
      return { alert: alertForClient(snapshot, scope, state ? (await state.get()).data() : null, companyId, uid) };
    }
    if (action !== 'updateStatus' || !['read', 'archived', 'unread'].includes(status)) {
      fail('invalid-argument', 'Choose a valid alert action and status.');
    }

    if (isArchived(alert) && scope === 'company') return { ok: true };
    const now = FieldValue.serverTimestamp();
    const patch = { status, read: status === 'read', readAt: status === 'read' ? now : null,
      archivedAt: status === 'archived' ? now : null, updatedAt: now };
    if (state) {
      const batch = db.batch();
      batch.set(state, patch);
      signalAlertInbox(db, 'users', uid, batch);
      await batch.commit();
    } else {
      await ref.update(patch);
    }
    return { ok: true };
  };
}

module.exports = { createAlertInbox, signalAlertInbox, companyAlertState, currentAlertState };
