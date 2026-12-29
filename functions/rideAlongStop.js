const { fail, documentId, key } = require('./companyActor');
const { date, stable } = require('./routeState');
const { getCompanyCustomerEmailBlock } = require('./emailDelivery');

const text = value => typeof value === 'string' ? value.trim() : '';
const rows = snapshot => snapshot.docs.map(doc => ({ ...doc.data(), id: doc.id }));
const sectionNames = ['customer', 'address', 'access', 'tasks', 'readings', 'dosages', 'photos', 'equipment', 'instructions', 'notes'];
const recordSections = ['tasks', 'readings', 'dosages', 'photos', 'notes'];

function cleanSharing(input = {}) {
  const view = sectionNames.filter(section => input.view?.includes?.(section));
  const record = recordSections.filter(section => view.includes(section) && input.record?.includes?.(section));
  return { view, record };
}

function visitStatus(stop) {
  const status = key(stop.operationStatus || stop.status);
  if (['skipped', 'cancelled', 'canceled'].includes(status) || stop.followUpServiceStopId || stop.customerDeactivatedAt) return 'skipped';
  if (['finished', 'done', 'completed', 'complete'].includes(status) || stop.endTime || stop.completedAt) return 'finished';
  return stop.startTime || ['started', 'inprogress'].includes(status) ? 'in progress' : 'upcoming';
}

function addressLabel(address) {
  return [address?.streetAddress, address?.city, address?.state, address?.zip || address?.zipCode].map(text).filter(Boolean).join(', ');
}

function projectVisit(stop, selection, enabled) {
  return {
    id: selection.id, ordinal: selection.ordinal, status: visitStatus(stop),
    ...(enabled.includes('customer') ? { customer: text(stop.customerName) } : {}),
    ...(enabled.includes('address') ? { address: addressLabel(stop.address) } : {}),
  };
}

function makeEntry(section, label, current = '', parts = {}) {
  return { id: stable([section, parts.bodyId, parts.templateId, parts.taskId, parts.photoId].join('|')),
    section, label, current: String(current ?? ''), ...parts };
}

function scopedStopDataRef(company, stop, bodyId) {
  // Match the canonical iOS/Android stop data IDs. Prefer any earlier legacy record for the same scoped body.
  const idPart = value => value.replace(/[^a-zA-Z0-9_-]/g, '_');
  return company.collection('stopData').doc(`com_sd_${idPart(stop.id)}_${idPart(bodyId)}`);
}

async function loadStopWork(reader, company, stop, enabled) {
  const location = text(stop.serviceLocationId);
  const locationFilter = name => reader.get(company.collection(name).where('serviceLocationId', '==', location).limit(50));
  const stopRef = company.collection('serviceStops').doc(stop.id);
  const showWater = enabled.includes('readings') || enabled.includes('dosages');
  const [tasks, records, bodies, readingTemplates, dosageTemplates, equipment] = await Promise.all([
    enabled.includes('tasks') ? reader.get(stopRef.collection('tasks').limit(100)).then(rows) : [],
    showWater ? reader.get(company.collection('stopData').where('serviceStopId', '==', stop.id).limit(50)).then(rows) : [],
    showWater && location ? locationFilter('bodiesOfWater').then(rows) : [],
    enabled.includes('readings') ? reader.get(company.collection('settings').doc('readings').collection('readings').limit(60)).then(rows) : [],
    enabled.includes('dosages') ? reader.get(company.collection('settings').doc('dosages').collection('dosages').limit(60)).then(rows) : [],
    enabled.includes('equipment') && location ? locationFilter('equipment').then(rows) : [],
  ]);
  const entries = tasks.filter(task => !task.movedToServiceStopId).map(task => makeEntry('tasks', text(task.name) || 'Task', task.status, { taskId: task.id }));
  const waterById = new Map(bodies.map(body => [body.id, body]));
  for (const bodyId of [text(stop.bodyOfWaterId), ...records.map(row => text(row.bodyOfWaterId))].filter(Boolean)) {
    if (!waterById.has(bodyId)) waterById.set(bodyId, { id: bodyId, name: 'Pool' });
  }
  for (const [bodyId, body] of waterById) {
    const record = records.find(row => row.bodyOfWaterId === bodyId);
    for (const [section, templates] of [['readings', readingTemplates], ['dosages', dosageTemplates]]) {
      if (!enabled.includes(section)) continue;
      const values = record?.[section] || [];
      const options = new Map(templates.filter(template => !template.archived && template.active !== false).map(template => [template.id, template]));
      for (const value of values) {
        if (value.templateId && !options.has(value.templateId)) options.set(value.templateId, { ...value, id: value.templateId });
      }
      for (const [templateId, template] of options) {
        if (entries.length >= 180) break;
        const value = values.find(item => item.templateId === templateId);
        entries.push(makeEntry(section, `${text(body.name || body.type) || 'Pool'} · ${text(template.name) || 'Water entry'}`, value?.amount, {
          bodyId, templateId, name: text(template.name), unit: text(template.UOM),
          universalId: text(template.readingsTemplateId || template.dosageTemplateId || template.universalTemplateId),
          chemType: text(template.chemType), rate: text(template.rate), linkedItem: text(template.linkedItem),
        }));
      }
    }
  }
  if (enabled.includes('notes')) entries.push(makeEntry('notes', 'Service notes', stop.serviceNotes));
  return {
    entries, records, equipment: equipment.map(value => [value.name, value.make, value.model].map(text).filter(Boolean).join(' ')).filter(Boolean),
    ...(enabled.includes('instructions') ? { instructions: text(stop.serviceInstructions || stop.instructions) } : {}),
    ...(enabled.includes('access') ? { access: [stop.accessNotes, stop.gateCode].map(text).filter(Boolean).join('\n') } : {}),
    ...(enabled.includes('photos') ? { photos: (stop.photoUrls || []).slice(0, 40).map(photo => ({ id: text(photo.id),
      label: text(photo.description) || 'Service photo', url: text(photo.imageURL) })).filter(photo => photo.url.startsWith('https://')) } : {}),
  };
}

function validateDraft(input, work, allowed) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('invalid-argument', 'Enter the stop work.');
  const available = new Map(work.entries.filter(entry => allowed.includes(entry.section)).map(entry => [entry.id, entry]));
  return Object.entries(input).map(([id, value]) => {
    const entry = available.get(id);
    if (!entry || typeof value !== 'string') fail('invalid-argument', 'This field cannot be changed. Refresh the stop.');
    const limit = entry.section === 'notes' ? 1600 : 48;
    if (!text(value) || value.length > limit) fail('invalid-argument', `Enter a valid value for ${entry.label}.`);
    if (entry.section === 'tasks' && value !== 'Finished') fail('invalid-argument', 'Select a task to finish.');
    if (['readings', 'dosages'].includes(entry.section) && (!/^\d+(\.\d+)?$/.test(text(value)) || Number(value) > 1e6)) {
      fail('invalid-argument', `Enter a valid numeric value for ${entry.label}.`);
    }
    return { id, value: text(value), base: entry.current };
  });
}

function writeStopWork(transaction, company, stop, work, drafts, actor, authorId, at) {
  if (visitStatus(stop) === 'finished' || visitStatus(stop) === 'skipped' || stop.agreementServiceHold) {
    fail('failed-precondition', 'Use the service stop correction workflow for closed or held stops.');
  }
  const stopRef = company.collection('serviceStops').doc(stop.id);
  const entries = new Map(work.entries.map(entry => [entry.id, entry]));
  const pendingWater = new Map();
  for (const draft of drafts) {
    const entry = entries.get(draft.id);
    if (!entry || entry.current !== draft.base) fail('aborted', 'An entry on the live stop changed. Refresh and review it before applying.');
    if (entry.section === 'notes') {
      transaction.update(stopRef, { serviceNotes: [text(stop.serviceNotes), draft.value].filter(Boolean).join('\n') });
    } else if (entry.section === 'tasks') {
      transaction.update(stopRef.collection('tasks').doc(documentId(entry.taskId)), {
        status: 'Finished', completedAt: at, completedByUserId: actor.uid, rideAlongEnteredByUserId: authorId,
      });
    } else {
      const previous = work.records.find(record => record.bodyOfWaterId === entry.bodyId);
      const ref = previous ? company.collection('stopData').doc(previous.id) : scopedStopDataRef(company, stop, entry.bodyId);
      const data = pendingWater.get(ref.id)?.data || { id: ref.id, date: date(stop.serviceDate) || at,
        serviceStopId: stop.id, companyId: company.id, bodyOfWaterId: entry.bodyId, serviceLocationId: text(stop.serviceLocationId),
        customerId: text(stop.customerId), userId: actor.uid, equipmentMeasurements: [], observation: [],
        readings: [...(previous?.readings || [])], dosages: [...(previous?.dosages || [])] };
      const options = data[entry.section];
      const index = options.findIndex(value => value.templateId === entry.templateId);
      const value = { id: options[index]?.id || stable(`${ref.id}|${entry.section}|${entry.templateId}`),
        templateId: entry.templateId, universalTemplateId: entry.universalId, name: entry.name, amount: draft.value,
        UOM: entry.unit, bodyOfWaterId: entry.bodyId, rideAlongEnteredByUserId: authorId,
        ...(entry.section === 'readings' ? { dosageType: entry.chemType } : { rate: entry.rate, linkedItem: entry.linkedItem }) };
      if (index < 0) options.push(value); else options[index] = { ...options[index], ...value };
      pendingWater.set(ref.id, { ref, data });
    }
  }
  for (const { ref, data } of pendingWater.values()) transaction.set(ref, data, { merge: true });
}

function queueLiveCompletion(transaction, company, stop, actor, at, config, requestId) {
  if (visitStatus(stop) === 'finished') return;
  if (visitStatus(stop) === 'skipped' || stop.agreementServiceHold) fail('failed-precondition', 'This service stop cannot be finished.');
  const policy = config.serviceStopCategorySettings?.Route || {};
  if ((policy.requirePhotoOnFinish ?? config.requirePhoto) === true && !stop.photoUrls?.length) {
    fail('failed-precondition', 'Attach a service photo before finishing.');
  }
  const reopened = stop.reopenedVisit;
  const endTime = reopened?.endTime || at;
  const startTime = date(stop.startTime);
  const duration = reopened?.duration ?? (startTime ? Math.max(0, Math.round((at - startTime) / 60000)) : 0);
  const sendServiceReport = !reopened && !getCompanyCustomerEmailBlock(config) && policy.sendEmailOnFinish !== false;
  transaction.update(company.collection('serviceStops').doc(stop.id), {
    operationStatus: 'Finished', endTime, duration, completionWorkStatus: 'queued', completionWorkRequestId: requestId,
    completionWorkQueuedAt: at, completionWorkQueuedByUserId: actor.uid, completionWorkSendServiceReport: sendServiceReport,
  });
  transaction.set(company.collection('serviceStopCompletionWork').doc(stop.id), {
    id: stop.id, requestId, companyId: company.id, serviceStopId: stop.id, status: 'queued', queuedAt: at,
    queuedByUserId: actor.uid, sendServiceReport, operationStatus: 'Finished', serviceDate: stop.serviceDate,
    techId: stop.techId, techName: text(stop.tech), attempts: 0,
  });
}

module.exports = { text, rows, sectionNames, recordSections, cleanSharing, visitStatus, projectVisit,
  loadStopWork, validateDraft, writeStopWork, queueLiveCompletion };
