const { documentId, fail } = require('./companyActor');
const { date, normalized, started, stable } = require('./routeState');

const referenceId = value => typeof value === 'string' ? value : value?.id;
const actualStart = stop => date(stop.startTime || stop.startedAt);
const actualEnd = stop => date(stop.endTime || stop.completedAt || stop.finishedAt || stop.completionDate || stop.dateFinished);
const isCompleted = stop => ['finished', 'completed', 'complete', 'done'].includes(normalized(stop.operationStatus || stop.status));
const isTerminalTask = task => isCompleted(task) || Boolean(actualEnd(task)) ||
  ['skipped', 'cancelled', 'canceled', 'deleted', 'voided'].includes(normalized(task.status || task.operationStatus));
const recorded = value => Array.isArray(value) ? value.length > 0 : Boolean(typeof value === 'string' ? value.trim() : value);
const executionData = record => [record.photoUrls, record.photos, record.serviceNotes, record.timeLogIds,
  record.completedAt, record.finishedAt, record.completionDate, record.dateFinished, record.fieldSurvey, record.fieldEstimateWorkflow,
  record.readings, record.dosages, record.observations, record.equipmentMeasurements].some(recorded) ||
  Number(record.actualTime || record.actualDuration) > 0 ||
  (Array.isArray(record.checkList) && record.checkList.some(item => item?.finished || item?.completed || isCompleted(item || {})));
const clearedCompletion = {
  endTime: null, completedAt: null, finishedAt: null, completionDate: null, dateFinished: null,
  completedByUserId: null, completedByUserName: null, completionWorkRequestId: null,
  completionWorkQueuedAt: null, completionWorkQueuedByUserId: null, completionWorkStatus: null,
  completionWorkErrorMessages: [], completionWorkSendServiceReport: false,
  manuallyFinished: false, manualFinishSource: null,
};
const isJobStop = stop => Boolean(referenceId(stop.jobId) || referenceId(stop.workOrderId));
const assertReschedulableJobStop = stop => {
  if (!isJobStop(stop)) fail('failed-precondition', 'Open a scheduled job stop to use this action.');
  if (stop.recurringServiceStopId?.id || typeof stop.recurringServiceStopId === 'string' && stop.recurringServiceStopId ||
      stop.otherCompany || stop.contractedCompanyId || stop.laborContractId || stop.agreementServiceHold || stop.customerDeactivatedAt) {
    fail('failed-precondition', 'This visit has recurring, contract, or service restrictions. Review it before rescheduling.');
  }
};

async function planResetStart({ t, c, stop }) {
  assertReschedulableJobStop(stop);
  if (!actualStart(stop) || isCompleted(stop) || actualEnd(stop) || stop.reopenedVisit || stop.isInvoiced ||
      ['invoiced', 'paid'].includes(normalized(stop.billingStatus)) ||
      ['skipped', 'cancelled', 'canceled'].includes(normalized(stop.operationStatus || stop.status)) || executionData(stop)) {
    fail('failed-precondition', 'This visit has recorded work or no accidental start to reset. Schedule a follow-up for remaining work.');
  }
  const stopRef = c.collection('serviceStops').doc(stop.id);
  const exists = collection => t.get(collection.limit(1)).then(snap => !snap.empty);
  const [stopData, hasPay, hasWorkLog, hasRouteLog, hasMaterialUsage] = await Promise.all([
    t.get(c.collection('stopData').where('serviceStopId', '==', stop.id)),
    exists(c.collection('technicianPayLineItems').where('serviceStopId', '==', stop.id)),
    exists(c.collection('workLogs').where('serviceStopId', '==', stop.id)),
    exists(c.collection('activeRouteLogs').where('serviceStopId', '==', stop.id)),
    exists(stopRef.collection('materialUsageRequests')),
  ]);
  if (hasPay || hasWorkLog || hasRouteLog || hasMaterialUsage || stopData.docs.some(doc => {
    const item = doc.data();
    return executionData(item) || recorded(item.observation) || recorded(item.testerStripScans);
  })) fail('failed-precondition', 'This visit has recorded work or payroll. Schedule a follow-up for remaining work.');
  return { ...clearedCompletion, operationStatus: 'Not Finished', status: 'Not Finished', startTime: null, startedAt: null,
    actualTime: null, actualDuration: null, duration: 0 };
}

function reopenPatch(stop, at) {
  const endTime = actualEnd(stop);
  if (!endTime && !isCompleted(stop)) fail('failed-precondition', 'This visit is already open. Refresh it and try again.');
  if (stop.followUpServiceStopId || stop.agreementServiceHold || stop.customerDeactivatedAt ||
      ['skipped', 'cancelled', 'canceled'].includes(normalized(stop.operationStatus || stop.status))) {
    fail('failed-precondition', 'This visit is closed. Review the follow-up or service hold before changing completion.');
  }
  const startTime = actualStart(stop);
  // Legacy completions may lack a finish timestamp. Preserve any existing duration
  // and leave the completion date to the original scheduled day for those records.
  const duration = Number(stop.duration) > 0 ? Number(stop.duration)
    : startTime && endTime && endTime > startTime ? Math.ceil((endTime - startTime) / 60000) : 0;
  return { ...clearedCompletion, operationStatus: 'Not Finished', status: 'Not Finished',
    reopenedVisit: { endTime: endTime || date(stop.serviceDate), duration },
    actualTime: null, actualDuration: null, duration: 0,
    assignmentRevision: (stop.assignmentRevision || 0) + 1, updatedAt: at };
}

const followUpStopFields = [
  'companyId', 'companyName', 'customerId', 'customerName', 'address', 'serviceLocationId', 'jobName',
  'description', 'typeId', 'type', 'typeImage', 'category', 'serviceStopTypeUseCaseRawValue',
  'includeReadings', 'includeDosages', 'payTypeId', 'payTypeName', 'payWorkTypeId', 'payWorkTypeName',
  'workTypeId', 'workTypeName', 'defaultWorkTypeIds',
];
const followUpTaskFields = [
  'name', 'description', 'type', 'workerId', 'workerName', 'workerType', 'workerAssignmentMode', 'bodyOfWaterId',
  'bodyOfWaterName', 'equipmentId', 'equipmentName', 'estimatedTime', 'estimatedMinutes', 'estimatedDuration', 'priority',
  'customerId', 'customerName', 'serviceLocationId', 'dataBaseItemId', 'databaseItemId', 'productId', 'productName',
  'productQuantity', 'quantity', 'partApprovalId', 'purchasedItemId', 'shoppingListItemId', 'jobTemplateTaskId', 'order', 'sortOrder', 'customerApproval',
];
const selectFields = (record, fields) => Object.fromEntries(fields.filter(key => record[key] !== undefined).map(key => [key, record[key]]));

async function planFollowUp({ t, c, stop, destination, endTimeMillis, at, workerType, requestId, write, remove, protectedWork }) {
  assertReschedulableJobStop(stop);
  if (!started(stop) || stop.followUpServiceStopId || ['skipped', 'cancelled', 'canceled'].includes(normalized(stop.operationStatus || stop.status))) {
    fail('failed-precondition', 'Choose a started job visit with remaining work and no existing follow-up.');
  }
  const recordedEnd = actualEnd(stop) || date(stop.reopenedVisit?.endTime);
  const endTime = recordedEnd || (Number.isFinite(endTimeMillis) ? new Date(endTimeMillis) : null);
  const startTime = actualStart(stop);
  if (!recordedEnd && (!startTime || !endTime || !(endTime > startTime && endTime <= at))) {
    fail('failed-precondition', 'Enter the actual time work ended after the recorded start and at or before now.');
  }
  const id = `comp_ss_${stable(`followUp:${stop.id}:${requestId}`)}`;
  const jobId = documentId(referenceId(stop.jobId) || referenceId(stop.workOrderId), 'Job');
  const stops = c.collection('serviceStops');
  const original = stops.doc(stop.id), next = stops.doc(id);
  const job = c.collection('workOrders').doc(jobId);
  const counter = c.collection('settings').doc('recurringServiceStops');
  const [tasks, counterSnap, jobSnap, nextSnap] = await Promise.all([
    t.get(original.collection('tasks').limit(401)), t.get(counter), t.get(job), t.get(next),
  ]);
  if (!jobSnap.exists || nextSnap.exists) fail('failed-precondition', 'The job or follow-up changed. Refresh and try again.');
  if (tasks.size > 400) fail('resource-exhausted', 'This visit has too many tasks to move in one follow-up.');
  const sequence = Number(counterSnap.data()?.increment) || 0;
  const internalId = `SS${sequence}`;
  const serviceStopId = { id, internalId };
  const seen = new Set();
  const materialIds = new Set();
  let estimatedDuration = 0;
  let movedTaskCount = 0;
  for (const snapshot of tasks.docs) {
    const task = snapshot.data();
    if (isTerminalTask(task)) continue;
    const jobTaskId = referenceId(task.jobTaskId || task.workOrderTaskId);
    const linked = jobTaskId ? await t.get(job.collection('tasks').doc(documentId(jobTaskId, 'Job task'))) : null;
    if (linked && !linked.exists) fail('failed-precondition', 'A linked job task is missing. Review this visit before moving it.');
    const canonical = linked?.data();
    if (canonical && isTerminalTask(canonical)) continue;
    if (protectedWork(task) || canonical && protectedWork(canonical)) fail('failed-precondition', 'A remaining task has an accepted work agreement. Review it before moving it.');
    if (jobTaskId && seen.has(jobTaskId)) fail('failed-precondition', 'A job task appears twice on the visit. Review its links before moving it.');
    if (jobTaskId) seen.add(jobTaskId);
    const materialId = referenceId(task.shoppingListItemId || canonical?.shoppingListItemId);
    if (materialId) materialIds.add(materialId);
    const linkedStopId = referenceId(canonical?.serviceStopId) || canonical?.serviceStopIdString;
    if (linkedStopId && linkedStopId !== stop.id) fail('failed-precondition', 'A remaining task is already assigned to another visit.');
    const inherited = task.workerAssignmentMode !== 'task' && canonical?.workerAssignmentMode !== 'task' &&
      (!task.workerId || task.workerId === stop.techId || task.workerAssignmentMode === 'stop');
    const worker = inherited ? { workerId: destination.techId, workerName: destination.tech, workerType, workerAssignmentMode: 'stop' }
      : { ...selectFields(task, ['workerId', 'workerName', 'workerType']), workerAssignmentMode: 'task' };
    const patch = { ...worker, serviceStopId, serviceStopIdString: id, status: 'Scheduled', updatedAt: at };
    write(next.collection('tasks').doc(snapshot.id), { ...selectFields(task, followUpTaskFields), ...patch,
      id: snapshot.id, jobId: { id: jobId, internalId: jobSnap.data().internalId || '' },
      recurringServiceStopId: { id: '', internalId: '' }, ...(jobTaskId && { jobTaskId, workOrderTaskId: jobTaskId }) });
    const hasEvidence = started(task) || executionData(task) || canonical && (started(canonical) || executionData(canonical));
    if (hasEvidence) {
      write(snapshot.ref, { movedToServiceStopId: id, ...(canonical && { priorJobTaskExecution: selectFields(canonical,
        ['startTime', 'startedAt', 'endTime', 'finishedAt', 'completedAt', 'duration', 'actualTime', 'actualDuration', 'status', 'workerId', 'workerName']) }) });
    } else remove(snapshot.ref);
    if (linked) write(linked.ref, { ...patch, startTime: null, startedAt: null, actualTime: 0, actualDuration: null, duration: null });
    estimatedDuration += Math.max(0, Number(task.estimatedTime ?? task.estimatedDuration ?? task.estimatedMinutes) || 0);
    movedTaskCount++;
  }
  if (!movedTaskCount) fail('failed-precondition', 'This visit has no remaining tasks to move.');
  const shopping = c.collection('shoppingList');
  const allocations = await Promise.all(['serviceStopId', 'scheduledServiceStopId', 'serviceStopId.id', 'scheduledServiceStopId.id']
    .map(field => t.get(shopping.where(field, '==', stop.id).limit(401))));
  if (allocations.some(snap => snap.size > 400)) fail('resource-exhausted', 'This visit has too many material allocations to review in one move.');
  const linkedMaterials = new Map(allocations.flatMap(snap => snap.docs).map(doc => [doc.id, doc]));
  linkedMaterials.forEach(doc => {
    const item = doc.data();
    const allocatedStop = referenceId(item.serviceStopId) || referenceId(item.scheduledServiceStopId);
    if (allocatedStop !== stop.id || referenceId(item.jobId) && referenceId(item.jobId) !== jobId ||
        item.materialUsageOnly || item.actualUsageRecordedAt || Number(item.installedQuantity) > 0 ||
        item.installedAt || item.returned || item.planWorkspaceOnly || item.shoppingListActive === false ||
        ['installed', 'completed', 'finished', 'cancelled', 'canceled'].includes(normalized(item.status))) return;
    if (materialIds.has(doc.id) || seen.has(referenceId(item.linkedTaskId || item.jobTaskId))) {
      write(doc.ref, { serviceStopId: id, scheduledServiceStopId: id, serviceStopInternalId: internalId,
        scheduledServiceStopInternalId: internalId, scheduledDate: destination.serviceDate, updatedAt: at });
    }
  });
  const previousIds = jobSnap.data().serviceStopIds;
  write(job, { serviceStopIds: [...new Set([...(Array.isArray(previousIds) ? previousIds : []), stop.id, id])], updatedAt: at });
  write(counter, { increment: sequence + 1 });
  const duration = recordedEnd && Number(stop.reopenedVisit?.duration ?? stop.duration) > 0
    ? Number(stop.reopenedVisit?.duration ?? stop.duration)
    : startTime && endTime > startTime ? Math.ceil((endTime - startTime) / 60000) : 0;
  const originalPatch = { ...clearedCompletion, operationStatus: 'Finished', status: 'Finished', endTime, completedAt: endTime,
    finishedAt: endTime, duration, followUpServiceStopId: id, assignmentRevision: (stop.assignmentRevision || 0) + 1, updatedAt: at };
  write(original, originalPatch);
  const followUp = { ...selectFields(stop, followUpStopFields), ...destination, id, internalId, companyId: c.id, jobId, workOrderId: jobId,
    assignedJobId: jobId, dateCreated: at, createdAt: at, updatedAt: at, startTime: null, endTime: null, duration: 0,
    estimatedDuration: Math.ceil(estimatedDuration), operationStatus: 'Not Finished', billingStatus: 'Not Invoiced', isInvoiced: false,
    recurringServiceStopId: '', contractedCompanyId: '', mainCompanyId: '', laborContractId: '', otherCompany: false,
    serviceNotes: '', assignmentRevision: 0, source: 'jobVisitFollowUp', followUpOfServiceStopId: stop.id,
    payrollMode: ['included', 'unpaid'].includes(stop.payrollMode) ? stop.payrollMode : 'automatic' };
  write(next, followUp);
  return { followUp, original: { ...stop, ...originalPatch }, movedTaskCount };
}

module.exports = { planResetStart, planFollowUp, reopenPatch, executionData, actualStart, actualEnd };
