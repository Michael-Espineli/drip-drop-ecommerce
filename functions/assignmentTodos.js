const { FieldValue, Timestamp } = require('firebase-admin/firestore');
const { active, can, companyActor, documentId, fail } = require('./companyActor');

const configuredId = value => typeof value === 'string' && value.length <= 500 &&
  !['.', '..'].includes(value.trim()) && !value.includes('/') ? value.trim() : '';

const assignment = {
  job: {
    owner: job => configuredId(job?.adminId ?? job?.assignedAdminId ?? job?.assignedAdminUserId),
    label: job => String(job.internalId || 'Job'),
  },
  lead: {
    owner: notes => configuredId(notes?.salesFollowUp?.ownerUserId),
    label: (_, lead, member) => can(member, '610') && (lead.homeownerName || lead.customerName || lead.serviceName) || 'Lead',
  },
};

const isAtLeast = (left, right) => left && (left.seconds > right.seconds ||
  (left.seconds === right.seconds && left.nanoseconds >= right.nanoseconds));

const timestampValue = value => value instanceof Timestamp ? value.valueOf() : null;

function leadFollowUpChanged(before = {}, after = {}) {
  return before.nextAction !== after.nextAction ||
    timestampValue(before.nextContactAt) !== timestampValue(after.nextContactAt) ||
    timestampValue(before.updatedAt) !== timestampValue(after.updatedAt);
}

const displayName = (member, fallback) => member.userName || member.displayName ||
  [member.firstName, member.lastName].filter(Boolean).join(' ') || member.name || fallback;

async function assignedMember(db, tx, company, companyId, ownerId) {
  const rosterDoc = await tx.get(company.collection('companyUsers').doc(ownerId));
  const uid = configuredId(rosterDoc.data()?.userId) || ownerId;
  try {
    return await companyActor(db, tx, companyId, uid, {}, { allowPlatformAdmin: false });
  } catch (error) {
    if (['permission-denied', 'invalid-argument'].includes(error.code)) return null;
    throw error;
  }
}

async function syncAssignmentTodo(db, type, event) {
  if (!event.data) return;
  const { before, after } = event.data;
  const { companyId, recordId } = event.params;
  const { owner, label } = assignment[type];
  const beforeData = before.data();
  const afterData = after.data();
  const nextOwnerId = owner(afterData);
  if (nextOwnerId === owner(beforeData) && !(type === 'lead' && nextOwnerId &&
    leadFollowUpChanged(beforeData?.salesFollowUp, afterData?.salesFollowUp))) return;

  const version = after.updateTime || Timestamp.fromDate(new Date(event.time));
  const company = db.collection('companies').doc(companyId);
  const recordRef = after.ref;
  const reviews = company.collection('todoAssignmentReviews');
  const reviewRef = reviews.doc(`${type}_${recordId}`);
  const todos = company.collection('todoItems');
  const nextTodoRef = todos.doc();

  await db.runTransaction(async tx => {
    const [record, review] = await Promise.all([tx.get(recordRef), tx.get(reviewRef)]);
    const source = record.data();
    const previous = review.data();
    if (owner(source) !== nextOwnerId || isAtLeast(previous?.version, version)) return;
    if (!nextOwnerId && !previous) return;

    const lead = type === 'lead' && nextOwnerId
      ? (await tx.get(db.collection('homeownerServiceRequests').doc(recordId))).data()
      : null;
    const validSource = record.exists && (type === 'job' || lead?.companyId === companyId);
    const member = nextOwnerId && validSource
      ? await assignedMember(db, tx, company, companyId, nextOwnerId)
      : null;
    const previousTodo = previous?.todoId ? await tx.get(todos.doc(previous.todoId)) : null;
    const previousTask = previousTodo?.data();
    const unfinished = ['open', 'inProgress'].includes(previousTask?.status);
    const now = FieldValue.serverTimestamp();

    const recordLabel = member ? label(source, lead, member) : '';
    const followUp = source?.salesFollowUp;
    const leadTaskDetails = type === 'lead' && member ? {
      title: recordLabel === 'Lead' ? 'Sales follow-up' : `Sales follow-up for ${recordLabel}`,
      description: can(member, '610') && typeof followUp?.nextAction === 'string' ? followUp.nextAction.trim() : '',
      dueAt: followUp?.nextContactAt instanceof Timestamp ? followUp.nextContactAt : null,
      relatedEntity: { type, id: recordId, label: recordLabel },
    } : null;

    if (leadTaskDetails && previousTask?.assignedToUserId === member.uid) {
      if (unfinished) tx.update(previousTodo.ref, { ...leadTaskDetails, updatedAt: now });
      tx.set(reviewRef, { version, todoId: previousTodo.id });
      return;
    }

    if (unfinished) {
      tx.update(previousTodo.ref, {
        status: 'archived',
        assignedToUserId: '',
        assignedToCompanyUserDocId: '',
        updatedAt: now,
      });
    }
    if (member) {
      tx.create(nextTodoRef, {
        id: nextTodoRef.id,
        companyId,
        ...(leadTaskDetails || {
          title: recordLabel === 'Job' ? 'Review assigned job' : `Review job ${recordLabel}`,
          description: '',
          relatedEntity: { type, id: recordId, label: recordLabel },
        }),
        status: 'open',
        priority: 'normal',
        boardId: '',
        boardShared: false,
        scope: 'specific',
        assignmentType: 'specific',
        assignedToUserId: member.uid,
        assignedToCompanyUserDocId: member.user.id || '',
        assignedToName: member.name,
        assignedByUserId: '',
        createdByName: 'Assignment',
        source: 'assignmentReview',
        createdAt: now,
        updatedAt: now,
      });
    }
    tx.set(reviewRef, { version, todoId: member ? nextTodoRef.id : '' });
  });
}

function createLeadReviewAssigneeList(db) {
  return async request => {
    const companyId = documentId(request.data?.companyId, 'Company');
    const caller = await companyActor(db, { get: ref => ref.get() }, companyId,
      request.auth?.uid, {}, { allowPlatformAdmin: false });
    if (!can(caller, '614')) fail('permission-denied', 'Editing lead follow-up requires lead edit access.');

    const roster = await db.collection('companies').doc(companyId).collection('companyUsers').get();
    const members = new Map();
    for (const snapshot of roster.docs) {
      const member = snapshot.data();
      const uid = configuredId(member.userId);
      if (uid && active(member)) members.set(uid, { userId: uid, name: displayName(member, 'Team member') });
    }
    if (!members.has(caller.uid)) members.set(caller.uid, { userId: caller.uid, name: caller.name });
    return { members: [...members.values()].sort((left, right) => left.name.localeCompare(right.name)) };
  };
}

module.exports = { syncAssignmentTodo, createLeadReviewAssigneeList };
