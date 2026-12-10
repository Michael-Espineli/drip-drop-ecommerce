const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { active, can, companyActor } = require('./companyActor');

const text = value => typeof value === 'string' ? value.trim() : '';
const recordId = value => {
  const id = text(value);
  return id && id !== '.' && id !== '..' && !id.includes('/') && id.length <= 500 ? id : '';
};

const statusLabels = {
  unresolved: 'Unresolved',
  'converted to job': 'Converted To Job',
  'suggested work': 'Suggested Work',
  resolved: 'Resolved',
  cancelled: 'Cancelled',
};

function normalizeStatus(status) {
  const value = text(status).toLowerCase();
  if (!value || value === 'pending') return 'unresolved';
  if (value === 'in progress' || value === 'in-progress') return 'converted to job';
  return value;
}

function linkedIds(values) {
  return Array.isArray(values) ? [...new Set(values.map(recordId).filter(Boolean))].sort() : [];
}

function requestDetails(request) {
  const savedPriority = request.issuePriorityLevel ?? request.priorityLevel;
  const priority = typeof savedPriority === 'number' ? savedPriority : Number(text(savedPriority));
  return {
    description: text(request.description) || text(request.issueDescription),
    priority: [1, 2, 3, 4].includes(priority) ? priority : 2,
    photoUrls: Array.isArray(request.photoUrls) ? request.photoUrls.map(photo => text(photo?.imageURL ?? photo)) : [],
    customerId: text(request.customerId),
    locationId: text(request.locationId) || text(request.serviceLocationId),
    bodyOfWaterId: text(request.bodyOfWaterId),
    equipmentId: text(request.equipmentId),
    jobIds: linkedIds(request.jobIds),
    partApprovalIds: linkedIds(request.partApprovalIds),
    suggestedWorkId: text(request.suggestedWorkId),
  };
}

function recordedRequesterId(request) {
  return [
    request.requesterId, request.userId, request.uid,
    request.createdBy, request.createdById, request.createdByUid, request.createdByUserId,
    request.requestedBy, request.requestedByUid, request.requestedByUserId,
    request.submittedBy, request.submittedByUserId, request.authorId,
  ].map(recordId).find(Boolean) || '';
}

async function getSubmitter(db, transaction, companyId, request) {
  const requesterId = recordedRequesterId(request);
  if (!requesterId) return null;

  const companyUserId = recordId(request.requesterCompanyUserId);
  const users = db.collection('companies').doc(companyId).collection('companyUsers');
  const rosterEntry = await transaction.get(users.doc(companyUserId || requesterId));
  const membership = rosterEntry.data();
  if ((companyUserId && !membership) || (membership && !active(membership))) return null;

  const linkedUserId = [membership?.userId, membership?.uid, membership?.authUserId].map(recordId).find(Boolean);
  // A public form selection can include both IDs. Keep it tied to the original selection.
  if (companyUserId && linkedUserId && requesterId !== linkedUserId && requesterId !== companyUserId) return null;

  try {
    return await companyActor(db, transaction, companyId, linkedUserId || requesterId, {}, { allowPlatformAdmin: false });
  } catch (error) {
    if (error.code === 'permission-denied') return null;
    throw error;
  }
}

function createRepairRequestNotifications(db) {
  async function notify(transaction, context, request, details, { status, statusChanged, comment } = {}) {
    const { companyId, repairRequestId } = context.params;
    const submitter = await getSubmitter(db, transaction, companyId, request);
    if (!submitter || (comment && (comment.authorId || comment.userId) === submitter.uid)) return;

    const eventKey = createHash('sha256')
      .update(JSON.stringify([companyId, repairRequestId, context.eventId]))
      .digest('hex');
    const id = `repair_request_update_${eventKey}`;
    const ref = db.collection('users').doc(submitter.uid).collection('alerts').doc(id);
    if ((await transaction.get(ref)).exists) return;

    const customerName = can(submitter, '30') ? text(details.customerName).slice(0, 160) : '';
    const label = customerName ? `Repair request for ${customerName}` : 'Repair request';
    const resolved = statusChanged && status === 'resolved';
    const statusLabel = statusChanged && Object.hasOwn(statusLabels, status) ? statusLabels[status] : '';
    let title = resolved ? 'Repair request resolved' : 'Repair request updated';
    let message = customerName ? `Your repair request for ${customerName}` : 'Your repair request';
    if (comment) {
      title = 'New repair request comment';
      message += ' has a new comment.';
    } else {
      message += statusLabel ? ` was marked ${statusLabel}.` : ' was updated.';
    }

    const route = `/company/repair-requests/detail/${encodeURIComponent(repairRequestId)}`;
    const date = new Date(context.timestamp);
    transaction.set(ref, {
      id, companyId, recipientUserId: submitter.uid, targetScope: 'specific',
      title, message, status: 'unread', read: false, severity: resolved ? 'success' : 'info',
      source: 'repairRequestUpdates', sourceId: eventKey, route, date, createdAt: date,
      relatedEntity: { type: 'repairRequest', id: repairRequestId, companyId, label, webPath: route },
    });
  }

  async function onRequestUpdated(change, context) {
    const before = change.before.data();
    const after = change.after.data();
    const status = normalizeStatus(after.status);
    const statusChanged = normalizeStatus(before.status) !== status;
    if (!statusChanged && isDeepStrictEqual(requestDetails(before), requestDetails(after))) return;
    await db.runTransaction(transaction => notify(transaction, context, before, after, { status, statusChanged }));
  }

  async function onCommentCreated(snapshot, context) {
    const comment = snapshot.data();
    if (!text(comment.comment)) return;
    const { companyId, repairRequestId } = context.params;
    const ref = db.doc(`companies/${companyId}/repairRequests/${repairRequestId}`);
    await db.runTransaction(async transaction => {
      const request = (await transaction.get(ref)).data();
      if (request) await notify(transaction, context, request, request, { comment });
    });
  }

  return { onRequestUpdated, onCommentCreated };
}

module.exports = { createRepairRequestNotifications };
