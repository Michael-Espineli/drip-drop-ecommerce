const { can, documentId, fail } = require('./companyActor');
const { calendarDate, dateKey, ids, normalized, stable, started, timeZone } = require('./routeState');
const { operationalTask } = require('./taskFields');

const reference = value => typeof value === 'string' ? value : value?.id || '';
const completed = status => ['finished', 'completed', 'complete', 'done'].includes(normalized(status));
const cancelled = status => ['canceled', 'cancelled', 'skipped', 'rejected'].includes(normalized(status));
const copyFields = (value, fields) => Object.fromEntries(fields.filter(field => value[field] != null).map(field => [field, value[field]]));
const defaultType = 'system_job_service_stop';
const payTerms = (plan = {}) => ({
  mode: plan.payrollMode || (plan.manualPayOverrideCents == null ? 'automatic' : 'custom'),
  amount: plan.manualPayOverrideCents ?? null,
  notes: plan.manualPayOverrideNotes || '',
  quantity: plan.payQuantity ?? 1,
  stack: plan.payrollStackBehavior ?? null,
  workType: plan.payTypeId || plan.serviceStopTypeId || defaultType,
  stopType: plan.serviceStopTypeId || defaultType,
});

async function planScheduledJobFollowUp({ t, c, actor, data, at, write, protectedWork }) {
  const sourceId = documentId(data.sourceServiceStopId, 'Completed service stop');
  const requestId = documentId(data.requestId, 'Follow-up request');
  const plannedId = data.plannedServiceStopId ? documentId(data.plannedServiceStopId, 'Planned stop') : '';
  const description = typeof data.description === 'string' ? data.description.trim() : '';
  if (description.length > 500) fail('invalid-argument', 'Use 500 characters or fewer for the visit description.');
  const zone = timeZone(actor.company, data.timeZone);
  const when = calendarDate(data.serviceDateKey, zone, 0);
  const fingerprint = stable(JSON.stringify([data.action, sourceId, plannedId, data.serviceDateKey, zone, description]));
  const stops = c.collection('serviceStops');
  const journal = c.collection('routeMoveRequests').doc(requestId);
  const [sourceDoc, previous] = await Promise.all([t.get(stops.doc(sourceId)), t.get(journal)]);
  const source = sourceDoc.data();
  if (!source || source.techId !== actor.uid || (source.companyId && source.companyId !== c.id)) {
    fail('permission-denied', 'You can schedule follow-ups from your own completed job visits.');
  }
  if (previous.exists) {
    const entry = previous.data();
    if (entry.actorId !== actor.uid || entry.fingerprint !== fingerprint) {
      fail('already-exists', 'This request ID belongs to another scheduling action.');
    }
    return { replay: entry.result };
  }
  const jobId = reference(source.jobId) || reference(source.workOrderId) || reference(source.assignedJobId);
  if (!jobId || !completed(source.operationStatus || source.status) || reference(source.recurringServiceStopId) ||
      source.otherCompany || source.contractedCompanyId || source.laborContractId || source.agreementServiceHold ||
      source.customerDeactivatedAt || protectedWork(source)) {
    fail('failed-precondition', 'Ask the office to schedule a follow-up for this visit.');
  }
  if (data.serviceDateKey < dateKey(at, zone) || data.serviceDateKey < dateKey(source.serviceDate, zone)) {
    fail('invalid-argument', 'Choose a date on or after today and the completed visit.');
  }
  const jobRef = c.collection('workOrders').doc(documentId(jobId, 'Job'));
  const counter = c.collection('settings').doc('recurringServiceStops');
  const planRef = plannedId ? jobRef.collection('plannedServiceStops').doc(plannedId) : null;
  const [jobDoc, counterDoc, planDoc, planStops] = await Promise.all([
    t.get(jobRef), t.get(counter), planRef && t.get(planRef),
    planRef && t.get(stops.where('plannedServiceStopId', '==', plannedId).limit(101)),
  ]);
  const job = jobDoc.data();
  const plan = planDoc?.data();
  if (!job || completed(job.operationStatus) || cancelled(job.operationStatus) || job.otherCompany ||
      ['canceled', 'cancelled', 'customerresolved', 'invoiced', 'paid'].includes(normalized(job.billingStatus))) {
    fail('failed-precondition', 'This job is no longer open for scheduling.');
  }
  if (!source.serviceLocationId || (job.serviceLocationId && job.serviceLocationId !== source.serviceLocationId) ||
      (job.customerId && job.customerId !== source.customerId)) {
    fail('failed-precondition', 'The job location changed. Ask the office to review it.');
  }
  if (plannedId && (!plan || cancelled(plan.status) || completed(plan.status) || normalized(plan.status) === 'scheduled' ||
      reference(plan.serviceStopId) || reference(plan.scheduledServiceStopId) || reference(plan.convertedServiceStopId) ||
      planStops.size > 100 || planStops.docs.some(doc => reference(doc.data().jobId) === jobId && !cancelled(doc.data().operationStatus)))) {
    fail('failed-precondition', 'This planned stop is no longer available. Reopen the job review to refresh it.');
  }
  const taskIds = ids(plan?.taskIds || []);
  if (taskIds.length > 100) fail('resource-exhausted', 'Ask the office to schedule this planned stop in smaller visits.');
  const tasks = await Promise.all(taskIds.map(id => t.get(jobRef.collection('tasks').doc(documentId(id, 'Job task')))));
  if (tasks.some(doc => !doc.exists)) fail('failed-precondition', 'A planned task is missing. Ask the office to review this visit.');
  const remainingTasks = tasks.filter(doc => !completed(doc.data().status) && !cancelled(doc.data().status));
  if (remainingTasks.some(doc => {
    const task = doc.data();
    return started(task) || protectedWork(task) || reference(task.serviceStopId) || task.serviceStopIdString ||
      ['accepted', 'offered', 'scheduled'].includes(normalized(task.status)) || (task.workerId && task.workerId !== actor.uid);
  })) {
    fail('failed-precondition', 'Some planned tasks are already assigned. Ask the office to review this visit.');
  }
  const terms = payTerms(plan);
  const payrollMode = terms.mode;
  if (plan && !can(actor, '424') && JSON.stringify(terms) !== JSON.stringify(payTerms())) {
    const template = job.sourceTemplateId && plan.sourceTemplatePlannedStopId
      ? await t.get(c.collection('jobTemplates').doc(documentId(job.sourceTemplateId, 'Job template'))
        .collection('plannedServiceStops').doc(documentId(plan.sourceTemplatePlannedStopId, 'Template visit')))
      : null;
    if (!template?.exists || JSON.stringify(terms) !== JSON.stringify(payTerms(template.data()))) {
      fail('failed-precondition', 'Ask the office to review this planned visit’s pay settings before scheduling.');
    }
  }
  if (payrollMode === 'custom' && (!Number.isSafeInteger(plan.manualPayOverrideCents) || plan.manualPayOverrideCents < 0)) {
    fail('failed-precondition', 'Ask the office to set the planned visit’s fixed pay before scheduling.');
  }
  const sequence = Number(counterDoc.data()?.increment) || 0;
  const stopId = `comp_ss_${stable(`scheduledJobFollowUp:${sourceId}:${requestId}`)}`;
  const internalId = `SS${sequence}`;
  const stop = {
    ...copyFields(source, ['companyName', 'customerId', 'customerName', 'address', 'serviceLocationId', 'includeReadings', 'includeDosages']),
    id: stopId, internalId, companyId: c.id, companyName: source.companyName || actor.company.name || '',
    dateCreated: at, createdAt: at, updatedAt: at, serviceDate: when, serviceDateKey: data.serviceDateKey,
    startTime: null, endTime: null, duration: 0, estimatedDuration: Math.max(0, Math.round(Number(plan?.estimatedMinutes) || 0)),
    techId: actor.uid, tech: actor.name, recurringServiceStopId: '',
    typeId: plan?.serviceStopTypeId || defaultType, type: plan?.serviceStopTypeName || 'Job Visit',
    typeImage: plan?.serviceStopTypeImage || '', serviceStopTypeUseCaseRawValue: 'jobVisit',
    description: plan?.description || plan?.name || description, jobId, workOrderId: jobId, assignedJobId: jobId,
    jobName: job.type || '', serviceNotes: '', operationStatus: 'Not Finished', billingStatus: 'Not Invoiced',
    otherCompany: false, laborContractId: '', contractedCompanyId: '', isInvoiced: false, assignmentRevision: 0,
    followUpOfServiceStopId: sourceId, source: 'technicianJobFollowUp', payrollMode,
    ...(plan && { plannedServiceStopId: plannedId, payWorkTypeId: plan.payTypeId || '',
      payWorkTypeName: plan.payTypeName || '', ...copyFields(plan, ['payrollStackBehavior', 'payQuantity']) }),
    ...(payrollMode === 'custom' && copyFields(plan, ['manualPayOverrideCents', 'manualPayOverrideNotes'])),
  };
  const nextRef = stops.doc(stopId);
  const assignment = {
    workerId: actor.uid, workerName: actor.name, workerType: actor.workerType, workerAssignmentMode: 'stop',
    serviceStopId: { id: stopId, internalId }, serviceStopIdString: stopId, status: 'Scheduled', updatedAt: at,
  };
  for (const doc of remainingTasks) {
    const taskId = `comp_ss_task_${stable(`${stopId}:${doc.id}`)}`;
    write(nextRef.collection('tasks').doc(taskId), {
      ...operationalTask(doc.data()), ...assignment, id: taskId, jobTaskId: doc.id, workOrderTaskId: doc.id,
      jobId: { id: jobId, internalId: job.internalId || '' }, recurringServiceStopId: { id: '', internalId: '' }, actualTime: 0,
    });
    write(doc.ref, assignment);
  }
  write(nextRef, stop);
  write(jobRef, { serviceStopIds: ids([...([job.serviceStopIds].flat()), sourceId, stopId]), operationStatus: 'Scheduled', updatedAt: at });
  write(counter, { increment: sequence + 1 });
  if (planRef) write(planRef, { serviceStopId: stopId, scheduledServiceStopId: stopId, scheduledServiceStopInternalId: internalId, status: 'Scheduled', updatedAt: at });
  return { stop, zone, journal, fingerprint };
}

module.exports = { planScheduledJobFollowUp };
