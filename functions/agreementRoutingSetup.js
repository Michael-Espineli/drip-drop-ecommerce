const admin = require('firebase-admin');
const { onCall } = require('firebase-functions/v2/https');
const { onDocumentWritten } = require('firebase-functions/v2/firestore');
const { active, can, companyActor, documentId, fail, key } = require('./companyActor');
const { agreementServiceHeld } = require('./agreementServiceState');
const { isRecurringAgreement } = require('./onboardingPolicy');
const { calendarDate, date, dateKey, ids, recurringIds, shiftDay, stable, timeZone, weekdays } = require('./routeState');

const frequencies = { weekly: 'Weekly', biweekly: 'Bi-Weekly', everyotherweek: 'Bi-Weekly' };
const getFrequency = agreement => Number(agreement.serviceCadenceCount || 1) === 1 &&
  frequencies[key(agreement.serviceCadence)];
const locationIds = agreement => ids([agreement.serviceLocationId, ...(agreement.serviceLocationIds || [])]);
const serviceDateKey = (value, zone) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  ? dateKey(value + 'T12:00:00Z', 'UTC') : date(value) && dateKey(value, zone);

async function readTechnician(tx, company, technicianId) {
  const workers = company.collection('companyUsers');
  const [direct, byUser] = await Promise.all([tx.get(workers.doc(technicianId)), tx.get(workers.where('userId', '==', technicianId))]);
  const worker = [direct, ...byUser.docs].find(snapshot => snapshot.exists && active(snapshot.data()) &&
    (!snapshot.data().companyId || snapshot.data().companyId === company.id));
  if (!worker) return null;
  const record = worker.data();
  return { id: record.userId || worker.id, documentId: worker.id,
    name: record.userName || [record.firstName, record.lastName].filter(Boolean).join(' ') || record.name || 'Technician' };
}

async function savePredictedRouteAssignment(db, request) {
  const agreementId = documentId(request.data?.agreementId, 'Agreement');
  const companyId = documentId(request.data?.companyId, 'Company');
  const ref = db.collection('salesAgreements').doc(agreementId);
  return db.runTransaction(async tx => {
    const [snapshot, actor] = await Promise.all([tx.get(ref), companyActor(db, tx, companyId, request.auth?.uid, request.auth?.token)]);
    if (!snapshot.exists || snapshot.data().companyId !== companyId ||
        !can(actor, '434') || !can(actor, '242') || (!can(actor, '234') && !can(actor, '244'))) {
      fail('permission-denied', 'Agreement editing and recurring routing permissions are required.');
    }
    const agreement = snapshot.data();
    if (!isRecurringAgreement(agreement) || !['draft', 'sent', 'revised', 'accepted'].includes(key(agreement.status)) || agreementServiceHeld(agreement) || agreement.recurringServiceStopId) {
      fail('failed-precondition', 'This agreement is no longer available for automatic route setup.');
    }
    let predictedRouteAssignment = null;
    if (request.data.assignment != null) {
      if (locationIds(agreement).length !== 1 || !getFrequency(agreement)) fail('failed-precondition', 'Select one service location and a weekly or every-other-week schedule.');
      const { day } = request.data.assignment;
      if (!weekdays.includes(day)) fail('invalid-argument', 'Select a service day.');
      const technicianId = documentId(request.data.assignment.technicianId, 'Technician');
      const technician = await readTechnician(tx, db.collection('companies').doc(companyId), technicianId);
      if (!technician) fail('failed-precondition', 'Select an active technician in this company.');
      predictedRouteAssignment = { day, technicianId: technician.id, technicianName: technician.name, savedAt: new Date() };
    }
    tx.update(ref, { predictedRouteAssignment, routingSetupIssue: '', updatedAt: new Date() });
    return { predictedRouteAssignment };
  });
}

async function readSetup(db, tx, ref, now) {
  const snapshot = await tx.get(ref);
  if (!snapshot.exists) return {};
  const agreement = { ...snapshot.data(), id: ref.id };
  if (key(agreement.status) !== 'accepted' || !isRecurringAgreement(agreement) || agreementServiceHeld(agreement)) return {};
  const properties = locationIds(agreement);
  if (properties.length !== 1 || !agreement.companyId || !agreement.customerId) return {};

  const company = db.collection('companies').doc(agreement.companyId);
  const subscriptionId = agreement.billingSubscriptionId;
  const [location, templates, subscription, companyDoc, customer] = await Promise.all([
    tx.get(company.collection('serviceLocations').doc(properties[0])),
    tx.get(company.collection('recurringServiceStop').where('customerId', '==', agreement.customerId)),
    subscriptionId ? tx.get(db.collection('salesBillingSubscriptions').doc(subscriptionId)) : null,
    tx.get(company),
    tx.get(company.collection('customers').doc(agreement.customerId)),
  ]);
  if (!location.exists || location.data().customerId !== agreement.customerId || !companyDoc.exists) return {};
  if (!customer.exists || !active(customer.data())) return { agreement, issue: 'The agreement’s customer is inactive or unavailable.' };
  const billing = subscription?.data();
  if (subscriptionId && (!billing || billing.agreementId !== ref.id || billing.companyId !== agreement.companyId || billing.customerId !== agreement.customerId)) {
    return { agreement, issue: 'Review the agreement’s billing subscription link.' };
  }

  const zone = timeZone(companyDoc.data(), companyDoc.data().billingTimeZone);
  const today = dateKey(now, zone);
  const onSite = templates.docs.filter(doc => {
    const stop = doc.data();
    return stop.serviceLocationId === location.id && active(stop) &&
      (!date(stop.endDate) || stop.noEndDate || dateKey(stop.endDate, zone) >= today);
  });
  const pinnedIds = ids([agreement.recurringServiceStopId, billing?.recurringServiceStopId]);
  const own = onSite.filter(doc => doc.data().salesAgreementId === ref.id || pinnedIds.includes(doc.id));
  const candidates = own.length ? own : onSite;
  const base = { agreement, subscription, location };
  if (pinnedIds.length > 1 || pinnedIds.some(id => !own.some(doc => doc.id === id))) {
    return { ...base, issue: 'Review the agreement’s existing recurring stop link.' };
  }
  if (candidates.length > 1) return { ...base, issue: 'Multiple recurring stops match this property. Review its route assignment.' };
  if (candidates.length === 1) {
    const stop = candidates[0], data = stop.data();
    if (agreementServiceHeld(data)) return { ...base, issue: 'The recurring stop is on hold. Review its service status.' };
    if ((data.mainCompanyId && data.mainCompanyId !== company.id) || (data.salesAgreementId && data.salesAgreementId !== ref.id) ||
        (data.salesBillingSubscriptionId && data.salesBillingSubscriptionId !== subscriptionId)) {
      return { ...base, issue: 'The recurring stop already has another service agreement or billing link.' };
    }
    if (!own.length) {
      const agreements = await tx.get(db.collection('salesAgreements').where('customerId', '==', agreement.customerId));
      const overlapping = agreements.docs.some(doc => {
        const other = doc.data();
        return doc.id !== ref.id && other.companyId === company.id && key(other.status) === 'accepted' && isRecurringAgreement(other) &&
          (!locationIds(other).length || locationIds(other).includes(location.id));
      });
      if (overlapping) return { ...base, issue: 'More than one accepted agreement covers this property. Review its recurring stop link.' };
    }
    const routes = await tx.get(company.collection('recurringRoutes'));
    const memberships = routes.docs.filter(doc => active(doc.data()) && recurringIds(doc.data()).includes(stop.id));
    const route = memberships.find(doc => doc.id === (data.plannedRouteId || data.recurringRouteDocId || data.recurringRouteId)) ||
      (memberships.length === 1 ? memberships[0] : null);
    return { ...base, stop, routeId: route?.id || '', issue: memberships.length > 1 && !route ? 'The recurring stop is on multiple routes. Review its route assignment.' : '' };
  }

  const assignment = agreement.predictedRouteAssignment;
  if (!assignment) return base;
  const frequency = getFrequency(agreement);
  if (!frequency || !weekdays.includes(assignment.day)) return { ...base, issue: 'Review the predicted day and service frequency.' };
  const technician = await readTechnician(tx, company, documentId(assignment.technicianId, 'Technician'));
  if (!technician) return { ...base, issue: 'The predicted technician is no longer active. Choose another technician.' };
  const routes = await tx.get(company.collection('recurringRoutes').where('day', '==', assignment.day));
  const matching = routes.docs.filter(doc => active(doc.data()) && [technician.id, technician.documentId].includes(doc.data().techId));
  if (matching.length > 1) return { ...base, issue: 'Multiple routes match the predicted day and technician. Choose the route in Planned Routes.' };

  const startDay = serviceDateKey(agreement.startDate, zone) || today;
  const firstDay = shiftDay(startDay > today ? startDay : today, assignment.day);
  const endDay = agreement.atWill === true ? null : serviceDateKey(agreement.endDate, zone);
  if (endDay && endDay < firstDay) {
    return { ...base, issue: 'There is no service date within the agreement’s start and end dates. Review its schedule.' };
  }
  const routeId = matching[0]?.id || `com_rr_${stable(`${company.id}:${assignment.day}:${technician.id}`)}`;
  if (!matching.length && routes.docs.some(doc => doc.id === routeId)) {
    return { ...base, issue: 'The predicted route is inactive. Review it in Planned Routes.' };
  }
  const setup = {
    id: `com_rss_${stable(`${ref.id}:${location.id}`)}`, companyId: company.id, mainCompanyId: company.id,
    customerId: agreement.customerId, customerName: agreement.customerName || 'Customer',
    serviceLocationId: location.id, address: location.data().address || {},
    day: assignment.day, daysOfWeek: assignment.day, techId: technician.id, tech: technician.name, frequency,
    startDate: calendarDate(firstDay, 'UTC'), endDate: endDay ? calendarDate(endDay, 'UTC') : null,
    noEndDate: !endDay, dateCreated: now, estimatedTime: 15,
    salesAgreementId: ref.id, salesBillingSubscriptionId: subscriptionId || '',
    serviceStopTypeUseCaseRawValue: 'recurringRoute',
  };
  return { ...base, setup, routeId, technicianDocumentId: technician.documentId, newRoute: matching.length ? null : {
    id: routeId, companyId: company.id, techId: technician.id, tech: technician.name, day: assignment.day,
    isValid: true, createdAt: now,
  } };
}

function linkSetup(tx, ref, state, recurringServiceStopId, now) {
  const { agreement, subscription, stop, routeId, issue = '' } = state;
  const links = { recurringServiceStopId, recurringRouteId: routeId,
    operationsSetupStatus: routeId ? 'recurringRouteAssigned' : 'recurringServiceStopCreated' };
  const update = { ...links, operationsSetupUpdatedAt: now, updatedAt: now };
  if (Object.entries(links).some(([field, value]) => (agreement[field] || '') !== value) || (agreement.routingSetupIssue || '') !== issue) {
    tx.update(ref, { ...update, routingSetupIssue: issue });
  }
  if (subscription?.exists && Object.entries(links).some(([field, value]) => (subscription.data()[field] || '') !== value)) {
    tx.update(subscription.ref, update);
  }
  if (stop) {
    const data = stop.data();
    const stopLinks = { salesAgreementId: ref.id, salesBillingSubscriptionId: subscription?.id || '' };
    if (routeId) Object.assign(stopLinks, { recurringRouteId: routeId, recurringRouteDocId: routeId, plannedRouteId: routeId });
    if (Object.entries(stopLinks).some(([field, value]) => (data[field] || '') !== value)) {
      tx.update(stop.ref, { ...stopLinks, updatedAt: now });
    }
  }
}

async function syncAgreementRouting(db, agreementId, seedStop, now = new Date()) {
  const ref = db.collection('salesAgreements').doc(agreementId);
  const state = await db.runTransaction(async tx => {
    const plan = await readSetup(db, tx, ref, now);
    if (plan.stop) linkSetup(tx, ref, plan, plan.stop.id, now);
    else if (!plan.setup && plan.agreement && (plan.agreement.routingSetupIssue || '') !== (plan.issue || '')) {
      tx.update(ref, { routingSetupIssue: plan.issue || '' });
    }
    return plan;
  });
  if (!state.setup) return;

  try {
    await seedStop({ companyId: state.agreement.companyId, recurringServiceStop: state.setup,
      destinationRouteId: state.routeId, technicianDocumentId: state.technicianDocumentId }, async tx => {
      // Read again inside the stop/visit transaction so a new manual stop, a
      // different assignment, or a concurrent acceptance cannot seed twice.
      const fresh = await readSetup(db, tx, ref, now);
      if (!fresh.setup || fresh.routeId !== state.routeId || JSON.stringify(fresh.setup) !== JSON.stringify(state.setup)) {
        fail('aborted', 'Recurring service setup changed while accepting the agreement.');
      }
      return { newRoute: fresh.newRoute, linkAgreement: () => linkSetup(tx, ref, fresh, fresh.setup.id, now) };
    });
  } catch (error) {
    if (error.code !== 'failed-precondition') throw error;
    await db.runTransaction(async tx => {
      const fresh = await readSetup(db, tx, ref, now);
      if (fresh.setup && JSON.stringify(fresh.setup) === JSON.stringify(state.setup) && fresh.agreement.routingSetupIssue !== error.message) {
        tx.update(ref, { routingSetupIssue: error.message });
      }
    });
  }
}

function shouldSync(before, after) {
  return key(after?.status) === 'accepted' && isRecurringAgreement(after) && (
    key(before?.status) !== 'accepted' || before.billingSubscriptionId !== after.billingSubscriptionId ||
    before.predictedRouteAssignment?.day !== after.predictedRouteAssignment?.day ||
    before.predictedRouteAssignment?.technicianId !== after.predictedRouteAssignment?.technicianId ||
    date(before.predictedRouteAssignment?.savedAt)?.getTime() !== date(after.predictedRouteAssignment?.savedAt)?.getTime() ||
    before.onboardingRequirePaymentBeforeRouting !== after.onboardingRequirePaymentBeforeRouting ||
    Boolean(before.onboardingReleasedAt) !== Boolean(after.onboardingReleasedAt) ||
    (Boolean(after.predictedRouteAssignment) && before.onboardingReadiness?.routingPaymentBlocked !== false && after.onboardingReadiness?.routingPaymentBlocked === false)
  );
}

exports.savePredictedRouteAssignment = onCall({ cors: true }, request => savePredictedRouteAssignment(admin.firestore(), request));
exports.onAcceptedAgreementRouting = onDocumentWritten({ document: 'salesAgreements/{agreementId}', retry: true }, event => {
  if (!shouldSync(event.data?.before?.data(), event.data?.after?.data())) return null;
  const { seedAgreementRecurringStop } = require('./callableFunctions/general');
  return syncAgreementRouting(admin.firestore(), event.params.agreementId, seedAgreementRecurringStop);
});
exports.syncAgreementRouting = syncAgreementRouting;
exports.shouldSync = shouldSync;
