const { companyActor, can, documentId, fail, key } = require('./companyActor');
const { HttpsError } = require('./appErrors');
const { billingActor } = require('./billingAccess');
const { createSalesSubscriptionCancellation } = require('./salesSubscriptionCancellation');
const { assertCustomerBillingResetIdle } = require('./companyBillingResetState');
const { protectedWork } = require('./routeWork');
const { addCalendarDays, calendarDate, date, dateKey, recurringIds, recurringOrder, routeStopIds, started, timeZone } = require('./routeState');

const REASON = 'Customer marked inactive';
const AGREEMENT_STATUSES = new Set(['', 'draft', 'sent', 'revised', 'accepted', 'active', 'pending']);
const CLOSED_BILLING_STATUSES = new Set(['canceled', 'cancelled', 'expired', 'superseded', 'incompleteexpired']);

function billingIsOpen(plan) {
  if (plan.checkoutCancellationStatus === 'complete') return false;
  if (plan.checkoutCancellationRequested || plan.checkoutHold || plan.manualBillingEnabled || plan.autopayEnabled) return true;
  return !CLOSED_BILLING_STATUSES.has(key(plan.stripeSubscriptionId ? plan.stripeStatus : plan.status));
}

function serviceAgreementIsOpen(agreement) {
  return AGREEMENT_STATUSES.has(key(agreement.status)) && key(agreement.sourceType) !== 'oneoffjob' &&
    !agreement.jobId && !agreement.workOrderId && !agreement.sourceJobId &&
    key(agreement.rateType) !== 'onetime' && key(agreement.serviceCadence) !== 'onetime';
}

function hasJob(visit) {
  const job = visit.jobId;
  return Boolean((typeof job === 'string' ? job : job?.id) || visit.workOrderId || visit.assignedJobId);
}

const distinct = docs => [...new Map(docs.map(doc => [doc.ref.path, doc])).values()];
const byCustomer = (collection, customerId) => collection.where('customerId', '==', customerId);
const byCompanyCustomer = (db, name, companyId, customerId) =>
  byCustomer(db.collection(name).where('companyId', '==', companyId), customerId);

async function legacyServiceContracts(tx, db, companyId, customerId) {
  const web = db.collection('recurringContracts');
  const native = db.collection('recurringContract');
  const matches = await Promise.all([
    tx.get(byCompanyCustomer(db, 'recurringContracts', companyId, customerId)),
    tx.get(web.where('senderId', '==', companyId).where('receiverId', '==', customerId)),
    tx.get(native.where('companyId', '==', companyId).where('internalCustomerId', '==', customerId)),
  ]);
  return distinct(matches.flatMap(snapshot => snapshot.docs)).filter(doc => {
    const record = doc.data();
    return (!record.companyId || record.companyId === companyId) && (!record.senderId || record.senderId === companyId) &&
      (!record.customerId || record.customerId === customerId) && (!record.internalCustomerId || record.internalCustomerId === customerId);
  });
}

async function endRoutes(tx, company, customerId, zone, at, uid) {
  const templates = company.collection('recurringServiceStop');
  const visits = company.collection('serviceStops');
  const [locations, directTemplates, directVisits] = await Promise.all([
    tx.get(byCustomer(company.collection('serviceLocations'), customerId)),
    tx.get(byCustomer(templates, customerId)),
    tx.get(byCustomer(visits, customerId)),
  ]);
  const locationIds = new Set(locations.docs.map(doc => doc.id));
  const [templatesByLocation, visitsByLocation] = await Promise.all([templates, visits].map(async collection => (
    await Promise.all([...locationIds].map(id => tx.get(collection.where('serviceLocationId', '==', id))))
  )));
  const belongs = data => data.customerId === customerId || (!data.customerId && locationIds.has(data.serviceLocationId));
  const templateDocs = distinct([...directTemplates.docs, ...templatesByLocation.flatMap(snap => snap.docs)])
    .filter(doc => belongs(doc.data()) && (!doc.data().mainCompanyId || doc.data().mainCompanyId === company.id));
  const templateIds = new Set(templateDocs.map(doc => doc.id));
  const visitsByTemplate = await Promise.all([...templateIds].map(id => tx.get(visits.where('recurringServiceStopId', '==', id))));
  const today = dateKey(at, zone);
  const candidates = distinct([...directVisits.docs, ...visitsByLocation.flatMap(snap => snap.docs), ...visitsByTemplate.flatMap(snap => snap.docs)])
    .filter(doc => {
      const visit = doc.data();
      return (belongs(visit) || (!visit.customerId && templateIds.has(visit.recurringServiceStopId))) &&
        date(visit.serviceDate) && dateKey(visit.serviceDate, zone) >= today && !started(visit);
    });

  const cancellation = { operationStatus: 'Canceled', status: 'Canceled', canceledAt: at, cancelledAt: at,
    canceledByUserId: uid, cancelReason: REASON, updatedAt: at };
  const cancelled = [];
  const tasksToCancel = [];
  for (const doc of candidates) {
    const visit = doc.data();
    // Jobs and accepted coverage have their own cancellation workflows and financial records.
    if (hasJob(visit) || protectedWork(visit)) continue;
    const tasks = await tx.get(doc.ref.collection('tasks'));
    const openTasks = tasks.docs.filter(task => {
      const data = task.data();
      return !['canceled', 'cancelled', 'skipped', 'rejected'].includes(key(data.operationStatus || data.status));
    });
    if (openTasks.some(task => started(task.data()) || protectedWork(task.data()))) continue;
    cancelled.push(doc);
    tasksToCancel.push(...openTasks);
  }

  const recurringRoutes = templateIds.size ? (await tx.get(company.collection('recurringRoutes'))).docs : [];
  const recurringRoutesToUpdate = recurringRoutes.filter(doc => recurringIds(doc.data()).some(id => templateIds.has(id)));
  const activeRoutes = company.collection('activeRoutes');
  const routeReads = [];
  const dayQueries = new Set();
  for (const doc of cancelled) {
    const visit = doc.data();
    routeReads.push(tx.get(activeRoutes.where('serviceStopsIds', 'array-contains', doc.id)));
    routeReads.push(tx.get(activeRoutes.where('serviceStopIds', 'array-contains', doc.id)));
    const day = dateKey(visit.serviceDate, zone);
    const workerDay = `${visit.techId}|${day}`;
    if (!visit.techId || dayQueries.has(workerDay)) continue;
    dayQueries.add(workerDay);
    routeReads.push(tx.get(activeRoutes.where('techId', '==', visit.techId)
      .where('date', '>=', calendarDate(day, zone, 0)).where('date', '<', calendarDate(addCalendarDays(day, 1), zone, 0))));
  }
  const cancelledIds = new Set(cancelled.map(doc => doc.id));
  const activeRoutesToUpdate = distinct((await Promise.all(routeReads)).flatMap(snap => snap.docs))
    .filter(doc => routeStopIds(doc.data()).some(id => cancelledIds.has(id)));
  const templatesToEnd = templateDocs.filter(doc => {
    const template = doc.data();
    const end = date(template.endDate);
    return !template.customerDeactivatedAt && (template.noEndDate || !end || dateKey(end, zone) >= today);
  });
  if (templatesToEnd.length + recurringRoutesToUpdate.length + activeRoutesToUpdate.length + cancelled.length + tasksToCancel.length > 450) {
    fail('resource-exhausted', 'This customer has too many upcoming route records for one update. End some recurring stops or visits from the route pages, then retry.');
  }

  for (const doc of templatesToEnd) {
    const template = doc.data();
    const templateZone = template.routeScheduleTimeZone || zone;
    const endDate = calendarDate(addCalendarDays(dateKey(at, templateZone), -1), templateZone);
    tx.update(doc.ref, { endDate, noEndDate: false, active: false, isActive: false, customerDeactivatedAt: at,
      recurringRouteId: '', recurringRouteDocId: '', plannedRouteId: '',
      routeScheduleRevision: (template.routeScheduleRevision || 0) + 1, updatedAt: at });
  }
  for (const doc of recurringRoutesToUpdate) {
    const route = doc.data();
    const order = recurringOrder(route).filter(item => !templateIds.has(item.recurringServiceStopId))
      .map((item, index) => ({ ...item, order: index + 1 }));
    const rssIds = recurringIds(route).filter(id => !templateIds.has(id));
    if (!order.length && !rssIds.length) tx.delete(doc.ref);
    else tx.update(doc.ref, { order, recurringRouteOrder: order, rssIds, updatedAt: at });
  }
  for (const doc of activeRoutesToUpdate) {
    const route = doc.data();
    const serviceStopsIds = routeStopIds(route).filter(id => !cancelledIds.has(id));
    const order = (route.order || []).filter(item => !cancelledIds.has(item.serviceStopId || item.id))
      .map((item, index) => ({ ...item, order: index + 1 }));
    tx.update(doc.ref, { serviceStopsIds, ...(route.serviceStopIds ? { serviceStopIds: serviceStopsIds } : {}),
      order, totalStops: serviceStopsIds.length, membershipState: serviceStopsIds.length ? 'Active' : 'Empty', updatedAt: at });
  }
  for (const doc of cancelled) {
    const { techId, tech, assignmentRevision } = doc.data();
    tx.update(doc.ref, { ...cancellation, customerDeactivatedAt: at, billingStatus: 'Canceled', techId: '', tech: '',
      canceledAssignment: { techId: techId || '', tech: tech || '' }, assignmentRevision: (assignmentRevision || 0) + 1 });
  }
  tasksToCancel.forEach(doc => tx.update(doc.ref, cancellation));
  return { routes: templatesToEnd.length, visits: cancelled.length, visitsForReview: candidates.length - cancelled.length };
}

function createCustomerDeactivation(db, stripe, now = () => new Date()) {
  return async request => {
    const { action, companyId: rawCompanyId, customerId: rawCustomerId } = request.data || {};
    const uid = request.auth?.uid;
    if (!uid) fail('unauthenticated', 'Sign in to make a customer inactive.');
    const companyId = documentId(rawCompanyId, 'Company');
    const customerId = documentId(rawCustomerId, 'Customer');
    const company = db.collection('companies').doc(companyId);
    const at = now();
    const result = await db.runTransaction(async tx => {
      const actor = await companyActor(db, tx, companyId, uid, request.auth.token);
      if (!can(actor, '14')) fail('permission-denied', 'Update Customers permission is required.');
      const customer = await tx.get(company.collection('customers').doc(customerId));
      if (!customer.exists) fail('not-found', 'This customer no longer exists.');

      if (action === 'routes') {
        if (!can(actor, '244')) fail('permission-denied', 'Update Service Stops permission is required.');
        return endRoutes(tx, company, customerId, timeZone(actor.company, request.data.timeZone), at, uid);
      }

      if (action === 'repairRequests') {
        if (!can(actor, '34')) fail('permission-denied', 'Update Repair Requests permission is required.');
        const [office, portal] = await Promise.all([
          tx.get(byCustomer(company.collection('repairRequests'), customerId)),
          tx.get(byCompanyCustomer(db, 'homeownerRepairRequests', companyId, customerId)),
        ]);
        const open = [...office.docs, ...portal.docs].filter(doc => {
          const data = doc.data();
          return (!data.companyId || data.companyId === companyId) && ['', 'unresolved', 'pending'].includes(key(data.status));
        });
        if (open.length > 450) fail('resource-exhausted', 'Close some repair requests from Operations, then retry.');
        open.forEach(doc => tx.update(doc.ref, { status: 'Cancelled', cancelledAt: at, cancelledByUserId: uid,
          cancelReason: REASON, updatedAt: at }));
        return { repairRequests: open.length };
      }

      if (action === 'billing') {
        await billingActor(db, tx, companyId, uid);
        await assertCustomerBillingResetIdle(db, tx, companyId);
        const [plans, legacy] = await Promise.all([
          tx.get(byCompanyCustomer(db, 'salesBillingSubscriptions', companyId, customerId)),
          legacyServiceContracts(tx, db, companyId, customerId),
        ]);
        const verifiedStripeIds = new Set(plans.docs.map(doc => doc.data().stripeSubscriptionId).filter(Boolean));
        const olderStripeIds = new Set(legacy.map(doc => doc.data().subscriptionId || doc.data().stripeSubscriptionId).filter(Boolean));
        return { planIds: plans.docs.filter(doc => billingIsOpen(doc.data())).map(doc => doc.id),
          legacySubscriptionsForReview: [...olderStripeIds].filter(id => !verifiedStripeIds.has(id)).length };
      }

      if (action !== 'agreements') fail('invalid-argument', 'Choose a customer deactivation action.');
      if (!can(actor, '434') && !can(actor, '404')) fail('permission-denied', 'Update Service Agreements permission is required.');
      await assertCustomerBillingResetIdle(db, tx, companyId);
      const [agreements, plans, legacy] = await Promise.all([
        tx.get(byCompanyCustomer(db, 'salesAgreements', companyId, customerId)),
        tx.get(byCompanyCustomer(db, 'salesBillingSubscriptions', companyId, customerId)),
        legacyServiceContracts(tx, db, companyId, customerId),
      ]);
      const livePlans = plans.docs.filter(doc => billingIsOpen(doc.data()));
      const activeAgreements = agreements.docs.filter(doc => serviceAgreementIsOpen(doc.data()));
      const activeLegacyContracts = legacy.filter(doc => serviceAgreementIsOpen(doc.data()));
      const linkedPlanIds = new Set(activeAgreements.map(doc => doc.data().billingSubscriptionId).filter(Boolean));
      const linkedAgreementIds = new Set(livePlans.map(doc => doc.data().agreementId).filter(Boolean));
      const linkedPlans = await Promise.all([...linkedPlanIds].map(id => tx.get(db.collection('salesBillingSubscriptions').doc(id))));
      if (activeAgreements.some(doc => linkedAgreementIds.has(doc.id)) ||
          linkedPlans.some(doc => doc.exists && billingIsOpen(doc.data()))) {
        fail('failed-precondition', 'A selected agreement still has recurring billing. Select Stop recurring billing as well, or clear End service agreements.');
      }
      const agreementsToEnd = [...activeAgreements, ...activeLegacyContracts];
      if (agreementsToEnd.length > 450) fail('resource-exhausted', 'End some agreements from Sales, then retry.');
      for (const doc of agreementsToEnd) {
        const previousEnd = date(doc.data().endDate);
        const status = doc.ref.path.startsWith('salesAgreements/') ? 'canceled' : 'Past';
        tx.update(doc.ref, { status, endDate: previousEnd && previousEnd < at ? previousEnd : at,
          canceledAt: at, canceledByUserId: uid, statusChangedAt: at, statusChangedByUserId: uid,
          statusChangeReason: REASON, updatedAt: at });
      }
      return { agreements: agreementsToEnd.length };
    });

    if (action !== 'billing') return result;
    const cancellation = createSalesSubscriptionCancellation(db, stripe, now);
    let paymentsForReview = 0;
    for (const subscriptionId of result.planIds) {
      try {
        const outcome = await cancellation.cancelPending({ companyId, subscriptionId, uid, expectedCustomerId: customerId });
        if (outcome.paymentReviewRequired) paymentsForReview++;
      } catch (error) {
        if (error instanceof HttpsError) throw error;
        console.error('Customer billing cancellation could not be confirmed', { companyId, subscriptionId, code: error?.code });
        fail('unavailable', 'Billing cancellation could not be confirmed. Retry to finish checking the payment processor.');
      }
    }
    return { billing: result.planIds.length, paymentsForReview, legacySubscriptionsForReview: result.legacySubscriptionsForReview };
  };
}

module.exports = { createCustomerDeactivation };
