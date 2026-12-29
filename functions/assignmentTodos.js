const { FieldValue, Timestamp } = require('firebase-admin/firestore');
const { active, can, companyActor, documentId, fail } = require('./companyActor');

const configuredId = value => typeof value === 'string' && value.length <= 500 &&
  !['.', '..'].includes(value.trim()) && !value.includes('/') ? value.trim() : '';

const hasLeadFollowUp = plan => [plan?.ownerUserId, plan?.ownerName, plan?.nextAction].some(value =>
  typeof value === 'string' && value.trim()) || plan?.nextContactAt instanceof Timestamp;

const leadTodoOwnerIds = plan => [plan?.ownerUserId, plan?.plannedByUserId, plan?.updatedByUserId]
  .map(configuredId).filter(Boolean);

const assignment = {
  job: {
    owner: job => configuredId(job?.adminId ?? job?.assignedAdminId ?? job?.assignedAdminUserId),
    label: job => String(job.internalId || 'Job'),
  },
  lead: {
    owner: notes => hasLeadFollowUp(notes?.salesFollowUp) ? leadTodoOwnerIds(notes.salesFollowUp)[0] || '' : '',
    label: (_, lead, member) => can(member, '610') && (lead.homeownerName || lead.customerName || lead.serviceName) || 'Lead',
  },
};

const isAtLeast = (left, right) => left && (left.seconds > right.seconds ||
  (left.seconds === right.seconds && left.nanoseconds >= right.nanoseconds));

const timestampValue = value => value instanceof Timestamp ? value.valueOf() : null;

function leadFollowUpChanged(before = {}, after = {}) {
  return before.nextAction !== after.nextAction ||
    timestampValue(before.nextContactAt) !== timestampValue(after.nextContactAt) ||
    timestampValue(before.updatedAt) !== timestampValue(after.updatedAt) ||
    before.followUpId !== after.followUpId;
}

const followUpId = plan => configuredId(plan?.followUpId);
const unfinishedTodo = task => ['open', 'inProgress'].includes(task?.status);
const todoCompletionAuthor = { authorUserId: '', authorName: 'To Do List' };

function isLeadFollowUpTodo(task, leadId, plan) {
  return task?.source === 'assignmentReview' && task.relatedEntity?.type === 'lead' &&
    task.relatedEntity.id === leadId && configuredId(task.leadFollowUpId) === followUpId(plan);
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

async function leadTodoAssignee(db, tx, company, companyId, plan) {
  for (const ownerId of new Set(leadTodoOwnerIds(plan))) {
    const member = await assignedMember(db, tx, company, companyId, ownerId);
    if (member) return member;
  }
  return null;
}

function leadTaskDetails(lead, leadId, plan, member) {
  const label = assignment.lead.label(null, lead, member);
  return {
    title: label === 'Lead' ? 'Sales follow-up' : `Sales follow-up for ${label}`,
    description: can(member, '610') && typeof plan.nextAction === 'string' ? plan.nextAction.trim() : '',
    dueAt: plan.nextContactAt instanceof Timestamp ? plan.nextContactAt : null,
    relatedEntity: { type: 'lead', id: leadId, label },
    leadFollowUpId: followUpId(plan),
  };
}

function createAssignmentTodo(tx, ref, companyId, member, details, now, completedAt = null) {
  tx.create(ref, {
    id: ref.id, companyId, ...details,
    status: completedAt ? 'done' : 'open',
    ...(completedAt ? { completedAt } : {}),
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

function archiveAssignmentTodo(tx, snapshot, now) {
  tx.update(snapshot.ref, {
    status: 'archived',
    assignedToUserId: '',
    assignedToCompanyUserDocId: '',
    updatedAt: now,
  });
}

async function syncAssignmentTodo(db, type, event) {
  if (!event.data) return;
  const { before, after } = event.data;
  const { companyId, recordId } = event.params;
  const { owner, label } = assignment[type];
  const beforeData = before.data();
  const afterData = after.data();
  if (type === 'lead' && afterData?.salesFollowUp?.status === 'completed') return;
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
    const followUp = source?.salesFollowUp;
    if (type === 'lead' && (followUp?.status === 'completed' ||
      followUpId(followUp) !== followUpId(afterData?.salesFollowUp))) return;
    if (owner(source) !== nextOwnerId || isAtLeast(previous?.version, version)) return;
    if (!nextOwnerId && !previous) return;

    const lead = type === 'lead' && nextOwnerId
      ? (await tx.get(db.collection('homeownerServiceRequests').doc(recordId))).data()
      : null;
    const validSource = record.exists && (type === 'job' || lead?.companyId === companyId);
    const member = !nextOwnerId || !validSource ? null : type === 'lead'
      ? await leadTodoAssignee(db, tx, company, companyId, followUp)
      : await assignedMember(db, tx, company, companyId, nextOwnerId);
    const previousTodo = previous?.todoId ? await tx.get(todos.doc(previous.todoId)) : null;
    const previousTask = previousTodo?.data();
    const unfinished = unfinishedTodo(previousTask);
    const now = FieldValue.serverTimestamp();

    const reviewVersion = type === 'lead' ? { version, followUpId: followUpId(followUp) } : { version };
    const taskDetails = type === 'lead' && member ? leadTaskDetails(lead, recordId, followUp, member) : null;

    if (taskDetails && previousTask?.assignedToUserId === member.uid &&
      isLeadFollowUpTodo(previousTask, recordId, followUp)) {
      if (previousTask.status === 'done') {
        const completedAt = previousTask.completedAt instanceof Timestamp ? previousTask.completedAt : now;
        recordCompletion(tx, { company, notes: recordRef }, recordId, followUp, todoCompletionAuthor, completedAt);
      } else {
        tx.update(previousTodo.ref, { ...taskDetails, updatedAt: now });
      }
      tx.set(reviewRef, { ...reviewVersion, todoId: previousTodo.id });
      return;
    }

    if (unfinished) archiveAssignmentTodo(tx, previousTodo, now);
    if (member) {
      const recordLabel = label(source, lead, member);
      createAssignmentTodo(tx, nextTodoRef, companyId, member, taskDetails || {
        title: recordLabel === 'Job' ? 'Review assigned job' : `Review job ${recordLabel}`,
        description: '',
        relatedEntity: { type, id: recordId, label: recordLabel },
      }, now);
    }
    tx.set(reviewRef, { ...reviewVersion, todoId: member ? nextTodoRef.id : '' });
  });
}

function completionRefs(db, companyId, leadId) {
  const company = db.collection('companies').doc(companyId);
  return {
    company,
    lead: db.collection('homeownerServiceRequests').doc(leadId),
    notes: company.collection('leadPrivateNotes').doc(leadId),
    review: company.collection('todoAssignmentReviews').doc(`lead_${leadId}`),
  };
}

function recordCompletion(tx, refs, leadId, plan, author, completedAt) {
  tx.update(refs.notes, { salesFollowUp: {
    ...plan, status: 'completed', completedAt,
    completedByUserId: author.authorUserId, completedByName: author.authorName,
  } });
  const entry = refs.company.collection('leadFollowUpHistory').doc(leadId).collection('entries').doc();
  tx.create(entry, {
    type: 'followUpCompleted', createdAt: completedAt, ...author,
    plan: {
      ownerUserId: plan.ownerUserId || '',
      ownerName: plan.ownerName || '',
      nextAction: plan.nextAction || '',
      nextContactAt: plan.nextContactAt instanceof Timestamp ? plan.nextContactAt : null,
    },
  });
}

function createLeadFollowUpCompletion(db) {
  return async request => {
    const { companyId: company, leadId: lead, expectedFollowUpId, expectedUpdatedAt } = request.data || {};
    const companyId = documentId(company, 'Company');
    const leadId = documentId(lead, 'Lead');
    const refs = completionRefs(db, companyId, leadId);
    return db.runTransaction(async tx => {
      const actor = await companyActor(db, tx, companyId, request.auth?.uid, {}, { allowPlatformAdmin: false });
      const [leadDoc, notesDoc, reviewDoc] = await Promise.all([tx.get(refs.lead), tx.get(refs.notes), tx.get(refs.review)]);
      const plan = notesDoc.data()?.salesFollowUp;
      const leadData = leadDoc.data();
      if (leadData?.companyId !== companyId || !can(actor, '610')) {
        fail('permission-denied', 'Lead editors and the assigned salesperson can complete a follow-up.');
      }
      const assignee = await leadTodoAssignee(db, tx, refs.company, companyId, plan);
      if (!can(actor, '614') && assignee?.uid !== actor.uid) {
        fail('permission-denied', 'Lead editors and the assigned salesperson can complete a follow-up.');
      }
      if (!hasLeadFollowUp(plan)) {
        fail('failed-precondition', 'Save a follow-up before completing it.');
      }
      if (followUpId(plan) !== expectedFollowUpId || timestampValue(plan.updatedAt) !== expectedUpdatedAt) {
        fail('failed-precondition', 'The follow-up changed. Review the latest plan and try again.');
      }
      if (plan.status === 'completed') return { status: 'completed' };

      const review = reviewDoc.data();
      const todos = refs.company.collection('todoItems');
      const todoDoc = review?.todoId ? await tx.get(todos.doc(review.todoId)) : null;
      const task = todoDoc?.data();
      const member = assignee || actor;
      const linkedTask = followUpId(review) === followUpId(plan) && isLeadFollowUpTodo(task, leadId, plan) &&
        task.assignedToUserId === member.uid;
      const now = FieldValue.serverTimestamp();
      const completedAt = linkedTask && task.status === 'done' && task.completedAt instanceof Timestamp ? task.completedAt : now;
      recordCompletion(tx, refs, leadId, plan, { authorUserId: actor.uid, authorName: actor.name }, completedAt);
      if (linkedTask) {
        if (task.status !== 'done') {
          tx.update(todoDoc.ref, { ...leadTaskDetails(leadData, leadId, plan, member), status: 'done', completedAt, updatedAt: now });
        }
      } else {
        if (unfinishedTodo(task)) archiveAssignmentTodo(tx, todoDoc, now);
        const created = todos.doc();
        createAssignmentTodo(tx, created, companyId, member, leadTaskDetails(leadData, leadId, plan, member), now, completedAt);
        tx.set(refs.review, { version: notesDoc.updateTime || now, followUpId: followUpId(plan), todoId: created.id });
      }
      return { status: 'completed' };
    });
  };
}

async function syncCompletedLeadTodo(db, event) {
  const { before, after } = event.data || {};
  const task = after?.data();
  const leadId = configuredId(task?.relatedEntity?.id);
  if (task?.status !== 'done' || before?.data()?.status === 'done' ||
    task.source !== 'assignmentReview' || task.relatedEntity?.type !== 'lead' || !leadId) return;

  const { companyId, todoId } = event.params;
  const refs = completionRefs(db, companyId, leadId);
  await db.runTransaction(async tx => {
    const [lead, notes, reviewDoc, todo] = await Promise.all([
      tx.get(refs.lead), tx.get(refs.notes), tx.get(refs.review), tx.get(after.ref),
    ]);
    const plan = notes.data()?.salesFollowUp;
    const review = reviewDoc.data();
    const currentTask = todo.data();
    if (lead.data()?.companyId !== companyId || !hasLeadFollowUp(plan) || plan.status === 'completed' ||
      review?.todoId !== todoId || followUpId(review) !== followUpId(plan) || currentTask?.status !== 'done' ||
      !isLeadFollowUpTodo(currentTask, leadId, plan)) return;
    const assignee = await leadTodoAssignee(db, tx, refs.company, companyId, plan);
    if (!assignee || currentTask.assignedToUserId !== assignee.uid) return;

    const completedAt = currentTask.completedAt instanceof Timestamp ? currentTask.completedAt : FieldValue.serverTimestamp();
    recordCompletion(tx, refs, leadId, plan, todoCompletionAuthor, completedAt);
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

module.exports = { syncAssignmentTodo, createLeadReviewAssigneeList, createLeadFollowUpCompletion, syncCompletedLeadTodo };
