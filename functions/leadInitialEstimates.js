const { Timestamp } = require('firebase-admin/firestore');
const { can, companyActor, documentId, fail, key } = require('./companyActor');

const appointmentBatchSize = 30;
const estimateTypes = new Set(['estimate', 'initialestimate', 'initialsurvey', 'newpool', 'preestimate', 'startup', 'startuppool', 'startups', 'startupservice']);
const closingStatuses = new Set(['cancelled', 'canceled', 'voided', 'skipped', 'deleted']);
const finishedStatuses = new Set(['finished', 'completed', 'complete', 'done']);
const leadStopFields = ['serviceEstimateServiceStopId', 'initialEstimateServiceStopId'];
const activityText = {
  estimateScheduled: 'Initial estimate scheduled',
  estimateRescheduled: 'Initial estimate rescheduled',
  estimateReassigned: 'Initial estimate reassigned',
  estimateFinished: 'Initial estimate finished',
};

const validId = value => typeof value === 'string' && value.length > 0 && value.length <= 500
  && !value.includes('/') && !['.', '..'].includes(value);
const technicianName = stop => [stop?.tech, stop?.technicianName, stop?.workerName]
  .find(value => typeof value === 'string' && value.trim())?.trim() || '';
const explicitStopIds = lead => leadStopFields.map(field => lead[field]).filter(validId);
const statusOf = stop => key(stop?.operationStatus || stop?.status || stop?.routeStatus);
const isEstimateStop = stop => [stop.serviceStopTypeUseCaseRawValue, stop.category, stop.typeId, stop.type]
  .map(key)
  .some(type => estimateTypes.has(type) || /serviceestimate|serviceagreementestimate|initialestimate/.test(type));

function dateMillis(value) {
  const millis = value?.toMillis?.() ?? (value instanceof Date ? value.getTime()
    : typeof value === 'number' ? value : Date.parse(value));
  return Number.isFinite(millis) ? millis : null;
}

const scheduledDate = stop => dateMillis(stop?.serviceDate) ?? dateMillis(stop?.scheduledDate) ?? dateMillis(stop?.date);

function appointment(stop) {
  const scheduledAt = scheduledDate(stop);
  const status = statusOf(stop);
  if (scheduledAt === null || closingStatuses.has(status)) return null;
  return { scheduledAt, technicianName: technicianName(stop), finished: finishedStatuses.has(status) };
}

function createLeadInitialEstimateList(db) {
  return async ({ auth, data = {} }) => {
    if (!auth?.uid) fail('unauthenticated', 'Sign in to view estimate appointments.');
    const companyId = documentId(data?.companyId, 'Company');
    if (!Array.isArray(data.leadIds) || !data.leadIds.length || data.leadIds.length > appointmentBatchSize) {
      fail('invalid-argument', `Request between 1 and ${appointmentBatchSize} lead IDs.`);
    }
    const leadIds = [...new Set(data.leadIds.map(id => documentId(id, 'Lead')))];
    const actor = await companyActor(db, { get: ref => ref.get() }, companyId, auth.uid, {}, { allowPlatformAdmin: false });
    if (!can(actor, '610')) fail('permission-denied', 'Viewing estimate appointments requires lead view access.');

    const leads = (await db.getAll(...leadIds.map(id => db.doc(`homeownerServiceRequests/${id}`))))
      .filter(snapshot => snapshot.data()?.companyId === companyId);
    const stops = db.collection(`companies/${companyId}/serviceStops`);
    const stopIds = [...new Set(leads.flatMap(snapshot => explicitStopIds(snapshot.data())))];
    const directStops = new Map(stopIds.length
      ? (await db.getAll(...stopIds.map(id => stops.doc(id)))).map(snapshot => [snapshot.id, snapshot.data()])
      : []);
    const appointments = new Map();

    for (const lead of leads) {
      const direct = explicitStopIds(lead.data()).map(id => directStops.get(id)).find(stop =>
        stop && (!stop.companyId || stop.companyId === companyId) && (!stop.leadId || stop.leadId === lead.id) && appointment(stop));
      appointments.set(lead.id, direct ? appointment(direct) : null);
    }

    const unresolved = leads.map(lead => lead.id).filter(id => !appointments.get(id));
    if (unresolved.length) {
      const matches = await stops.where('leadId', 'in', unresolved).get();
      const latestByLead = new Map();
      for (const doc of matches.docs) {
        const stop = doc.data();
        if ((stop.companyId && stop.companyId !== companyId) || !isEstimateStop(stop) || !appointment(stop)) continue;
        const rank = dateMillis(stop.dateCreated ?? stop.createdAt) ?? scheduledDate(stop);
        if (!latestByLead.has(stop.leadId) || rank >= latestByLead.get(stop.leadId)) {
          latestByLead.set(stop.leadId, rank);
          appointments.set(stop.leadId, appointment(stop));
        }
      }
    }

    return { appointments: [...appointments].map(([leadId, estimate]) => ({ leadId, estimate })) };
  };
}

async function recordLeadInitialEstimateActivity(db, event) {
  const after = event.data?.after;
  const stop = after?.data();
  const before = event.data?.before?.data();
  const { companyId, stopId } = event.params;
  if (!stop || (stop.companyId && stop.companyId !== companyId)) return;
  if (!validId(stop.leadId) && !isEstimateStop(stop)) return;

  const current = appointment(stop);
  const previous = before?.leadId === stop.leadId ? appointment(before) : null;
  const events = [];
  if (current && !previous) events.push('estimateScheduled');
  if (current && previous && !current.finished) {
    if (current.scheduledAt !== previous.scheduledAt) events.push('estimateRescheduled');
    else if (stop.techId !== before?.techId || current.technicianName !== previous.technicianName) events.push('estimateReassigned');
  }
  if (finishedStatuses.has(statusOf(stop)) && !finishedStatuses.has(statusOf(before))) events.push('estimateFinished');
  if (!events.length) return;

  const leads = db.collection('homeownerServiceRequests');
  const candidateIds = validId(stop.leadId) ? [stop.leadId] : [...new Set((await Promise.all(leadStopFields.map(field =>
    leads.where('companyId', '==', companyId).where(field, '==', stopId).get()
  ))).flatMap(snapshot => snapshot.docs.map(doc => doc.id)))];
  const createdAt = after.updateTime || Timestamp.fromDate(new Date(event.time));
  const scheduledAt = scheduledDate(stop);
  const completedAt = dateMillis(stop.completedAt) ?? dateMillis(stop.finishedAt) ?? dateMillis(stop.endTime) ?? dateMillis(stop.dateFinished);
  const estimate = {
    serviceStopId: stopId,
    technicianName: technicianName(stop),
    scheduledAt: scheduledAt === null ? null : Timestamp.fromMillis(scheduledAt),
    completedAt: completedAt === null ? null : Timestamp.fromMillis(completedAt),
  };

  await Promise.all(candidateIds.map(leadId => db.runTransaction(async transaction => {
    const lead = (await transaction.get(leads.doc(leadId))).data();
    if (!lead || lead.companyId !== companyId || (!isEstimateStop(stop) && !explicitStopIds(lead).includes(stopId))) return;
    const entries = db.collection(`companies/${companyId}/leadFollowUpHistory/${leadId}/entries`);
    const snapshots = await Promise.all(events.map(type =>
      transaction.get(entries.doc(`initial_estimate_${encodeURIComponent(event.id)}_${type}`))));
    snapshots.forEach((snapshot, index) => {
      if (snapshot.exists) return;
      const type = events[index];
      transaction.set(snapshot.ref, { type, text: activityText[type], createdAt, estimate });
    });
  })));
}

module.exports = { createLeadInitialEstimateList, recordLeadInitialEstimateActivity };
