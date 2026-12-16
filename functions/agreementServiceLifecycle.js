const { randomUUID } = require('node:crypto');
const { companyActor, can, documentId, fail, key } = require('./companyActor');
const { billingActor } = require('./billingAccess');
const { assertCustomerBillingResetIdle } = require('./companyBillingResetState');
const { createSalesSubscriptionCancellation } = require('./salesSubscriptionCancellation');
const { isRecurringAgreement } = require('./onboardingPolicy');
const { protectedWork } = require('./routeWork');
const { date, dateKey, calendarDate, addCalendarDays, routeStopIds, recurringIds, recurringOrder, started, timeZone } = require('./routeState');
const { billingPeriod } = require('./billingCalendar');
const { agreementTerms } = require('./billingAgreementTerms');

const transitions = {
  pause: { from: 'active', pending: 'pausing', complete: 'paused' },
  resume: { from: 'paused', pending: 'resuming', complete: 'active' },
  end: { from: ['active', 'paused'], pending: 'ending', complete: 'ended' },
};
const distinct = docs => [...new Map(docs.filter(doc => doc.exists).map(doc => [doc.ref.path, doc])).values()];
const hasJob = visit => Boolean(visit.jobId?.id || typeof visit.jobId === 'string' && visit.jobId || visit.workOrderId || visit.assignedJobId);
const terminalProcessorStatus = status => ['canceled', 'incomplete_expired'].includes(status);

async function linkedPlans(tx, db, agreement) {
  const plans = db.collection('salesBillingSubscriptions');
  const [reverse, forward] = await Promise.all([
    tx.get(plans.where('agreementId', '==', agreement.id)),
    agreement.billingSubscriptionId ? tx.get(plans.doc(agreement.billingSubscriptionId)) : null,
  ]);
  const matches = distinct([...reverse.docs, ...(forward ? [forward] : [])]);
  if (matches.some(doc => {
    const plan = doc.data();
    return plan.companyId !== agreement.companyId || plan.customerId !== agreement.customerId || plan.agreementId && plan.agreementId !== agreement.id;
  })) fail('failed-precondition', 'A billing subscription belongs to a different agreement or customer. Review the billing links.');
  return matches;
}

async function linkedTemplates(tx, db, company, agreement, plans) {
  const templates = company.collection('recurringServiceStop');
  const pinnedIds = new Set([agreement.recurringServiceStopId, ...plans.map(doc => doc.data().recurringServiceStopId)].filter(Boolean));
  const coveredSites = new Set([...(agreement.serviceLocationIds || []), agreement.serviceLocationId].filter(Boolean));
  const [owned, sameCustomer, ...pinned] = await Promise.all([
    tx.get(templates.where('customerId', '==', agreement.customerId)),
    coveredSites.size ? tx.get(db.collection('salesAgreements').where('customerId', '==', agreement.customerId)) : null,
    ...[...pinnedIds].map(id => tx.get(templates.doc(id))),
  ]);
  const planIds = new Set(plans.map(doc => doc.id));
  const otherCoverage = (sameCustomer?.docs || []).filter(doc => doc.id !== agreement.id && doc.data().companyId === agreement.companyId &&
    key(doc.data().status) === 'accepted' && isRecurringAgreement(doc.data())).map(doc => new Set([...(doc.data().serviceLocationIds || []), doc.data().serviceLocationId].filter(Boolean)));
  return distinct([...owned.docs, ...pinned]).filter(doc => {
    const template = doc.data();
    return template.customerId === agreement.customerId && (!template.mainCompanyId || template.mainCompanyId === company.id) &&
      (template.salesAgreementId ? template.salesAgreementId === agreement.id :
        pinnedIds.has(doc.id) || (template.salesBillingSubscriptionId ? planIds.has(template.salesBillingSubscriptionId) :
          coveredSites.has(template.serviceLocationId) && !otherCoverage.some(sites => !sites.size || sites.has(template.serviceLocationId))));
  });
}

async function routeChanges(tx, db, company, agreement, plans, operation, at, zone) {
  const resume = operation.action === 'resume';
  const templates = await linkedTemplates(tx, db, company, agreement, plans);
  const visits = company.collection('serviceStops');
  const linked = await Promise.all([
    ...templates.map(template => tx.get(visits.where('recurringServiceStopId', '==', template.id))),
    tx.get(visits.where('salesAgreementId', '==', agreement.id)),
    tx.get(visits.where('agreementServiceHold.agreementId', '==', agreement.id)),
  ]);
  const candidates = distinct(linked.flatMap(snapshot => snapshot.docs)).filter(doc => {
    const visit = doc.data();
    return (!visit.customerId || visit.customerId === agreement.customerId) && !hasJob(visit) &&
      (!visit.salesAgreementId || visit.salesAgreementId === agreement.id) &&
      date(visit.serviceDate) && dateKey(visit.serviceDate, zone) >= operation.effectiveDate;
  });
  const changes = [];
  let visitsForReview = 0;
  for (const doc of candidates) {
    const visit = doc.data(), hold = visit.agreementServiceHold;
    if (resume) {
      if (hold?.agreementId === agreement.id && hold?.status === 'paused' && !visit.customerDeactivatedAt && key(visit.operationStatus) === 'canceled') changes.push({ doc, hold });
      continue;
    }
    if (hold?.agreementId === agreement.id && hold.status === 'paused') {
      if (operation.action === 'end') changes.push({ doc, hold });
      continue;
    }
    if (started(visit)) continue;
    const tasks = await tx.get(doc.ref.collection('tasks'));
    if (protectedWork(visit) || tasks.docs.some(task => pastOrProtected(task.data()))) visitsForReview++;
    changes.push({ doc, hold: null });
  }
  const routes = company.collection('activeRoutes');
  const routeReads = resume
    ? [...new Set(changes.flatMap(change => change.hold.routeIds))].map(id => tx.get(routes.doc(id)))
    : changes.filter(change => !change.hold).flatMap(({ doc }) => [
      tx.get(routes.where('serviceStopsIds', 'array-contains', doc.id)),
      tx.get(routes.where('serviceStopIds', 'array-contains', doc.id)),
      ...(doc.data().activeRouteId ? [tx.get(routes.doc(doc.data().activeRouteId)).then(route => ({ docs: [route] }))] : []),
    ]);
  const activeRoutes = distinct((await Promise.all(routeReads)).flatMap(value => resume ? [value] : value.docs));
  const affectedIds = new Set(changes.map(change => change.doc.id));
  const templateIds = new Set(templates.map(template => template.id));
  const recurringRoutes = operation.action === 'end' && templateIds.size
    ? (await tx.get(company.collection('recurringRoutes'))).docs.filter(doc => recurringIds(doc.data()).some(id => templateIds.has(id))) : [];
  if (templates.length + changes.length + activeRoutes.length + recurringRoutes.length + plans.length > 450) {
    fail('resource-exhausted', 'This agreement has too many future route records for a single update. Contact the office before changing service.');
  }
  return {
    visits: changes.length, visitsForReview, templates: templates.length,
    apply() {
      for (const template of templates) {
        const record = template.data();
        const patch = { salesAgreementId: agreement.id, agreementServiceStatus: resume ? 'active' : operation.action === 'end' ? 'ended' : 'paused',
          routeScheduleRevision: (record.routeScheduleRevision || 0) + 1, updatedAt: at };
        if (resume) {
          // The schedule keeps its original cadence anchor. Its cursor skips past dates.
          const today = calendarDate(operation.effectiveDate, record.routeScheduleTimeZone || zone, 0);
          patch.agreementServiceResumeAt = today;
        } else if (operation.action === 'end') {
          const lastServiceDate = calendarDate(addCalendarDays(operation.effectiveDate, -1), record.routeScheduleTimeZone || zone);
          const savedEnd = !record.noEndDate && date(record.endDate);
          Object.assign(patch, { active: false, isActive: false, noEndDate: false,
            endDate: savedEnd && savedEnd < lastServiceDate ? savedEnd : lastServiceDate });
        }
        tx.update(template.ref, patch);
      }
      for (const { doc, hold } of changes) {
        const visit = doc.data();
        if (resume) {
          tx.update(doc.ref, { operationStatus: hold.operationStatus, status: hold.visitStatus,
            agreementServiceHold: null, updatedAt: at });
        } else {
          const routeIds = activeRoutes.filter(route => routeStopIds(route.data()).includes(doc.id)).map(route => route.id);
          tx.update(doc.ref, { operationStatus: 'Canceled', status: 'Canceled', updatedAt: at,
            agreementServiceHold: { agreementId: agreement.id, status: operation.action === 'end' ? 'ended' : 'paused',
              effectiveDate: hold?.effectiveDate || operation.effectiveDate, routeIds: hold?.routeIds || routeIds,
              operationStatus: hold?.operationStatus || visit.operationStatus || 'Not Finished', visitStatus: hold?.visitStatus ?? visit.status ?? null } });
        }
      }
      for (const snapshot of activeRoutes) {
        const route = snapshot.data(), previous = routeStopIds(route);
        const restore = resume && !route.endTime && !['finished', 'closed', 'completed'].includes(key(route.status))
          ? changes.filter(({ doc, hold }) => hold.routeIds.includes(snapshot.id) && route.techId === doc.data().techId &&
            route.date && dateKey(route.date, zone) === dateKey(doc.data().serviceDate, zone)) : [];
        const ids = resume ? [...new Set([...previous, ...restore.map(({ doc }) => doc.id)])] : previous.filter(id => !affectedIds.has(id));
        if (ids.length === previous.length) continue;
        const entries = new Map((route.order || []).map(item => [item.serviceStopId || item.id, item]));
        for (const { doc } of restore) if (!entries.has(doc.id)) entries.set(doc.id, { id: doc.id, serviceStopId: doc.id, recurringServiceStopId: doc.data().recurringServiceStopId || '' });
        tx.update(snapshot.ref, { serviceStopsIds: ids, ...(route.serviceStopIds ? { serviceStopIds: ids } : {}),
          order: ids.map((id, index) => ({ ...(entries.get(id) || { id, serviceStopId: id }), order: index + 1 })),
          totalStops: ids.length, membershipState: ids.length ? 'Active' : 'Empty', updatedAt: at });
      }
      for (const doc of recurringRoutes) {
        const route = doc.data();
        const rssIds = recurringIds(route).filter(id => !templateIds.has(id));
        const order = recurringOrder(route).filter(entry => !templateIds.has(entry.recurringServiceStopId))
          .map((entry, index) => ({ ...entry, order: index + 1 }));
        if (!rssIds.length && !order.length) tx.delete(doc.ref);
        else tx.update(doc.ref, { rssIds, order, recurringRouteOrder: order, updatedAt: at });
      }
    },
  };
}

function pastOrProtected(task) {
  return !['canceled', 'cancelled', 'skipped', 'rejected'].includes(key(task.operationStatus || task.status)) && (started(task) || protectedWork(task));
}

function nextBillablePeriod(plan, company, operation, at) {
  if (plan.manualBillingEnabled !== true || plan.stripeSubscriptionId) return {};
  let period = billingPeriod(plan, company, at);
  const lowerBound = calendarDate(operation.effectiveDate, period.timeZone, 0);
  while (period.periodStart < lowerBound) {
    period = billingPeriod({ ...plan, billingAnchorDay: period.anchorDay, billingSendAnchorDay: period.sendAnchorDay,
      manualBillingNextPeriodStart: period.nextPeriodStart, manualBillingNextPeriodEnd: period.nextPeriodEnd,
      manualBillingNextInvoiceAt: period.nextInvoiceAt }, company, at);
  }
  return { manualBillingNextPeriodStart: period.periodStart, manualBillingNextPeriodEnd: period.periodEnd,
    manualBillingNextInvoiceAt: period.invoiceSendAt < lowerBound ? period.periodStart : period.invoiceSendAt,
    billingAnchorDay: period.anchorDay, billingSendAnchorDay: period.sendAnchorDay };
}

function createAgreementServiceLifecycle(db, stripe, now = () => new Date()) {
  return async request => {
    const action = request.data?.action, transition = Object.hasOwn(transitions, action) && transitions[action];
    if (!transition) fail('invalid-argument', 'Choose Pause, Resume, or End.');
    const companyId = documentId(request.data.companyId, 'Company'), agreementId = documentId(request.data.agreementId, 'Agreement');
    const uid = request.auth?.uid;
    const companyRef = db.collection('companies').doc(companyId), ref = db.collection('salesAgreements').doc(agreementId);
    const at = now(), operationId = randomUUID();
    const reserved = await db.runTransaction(async tx => {
      const actor = await companyActor(db, tx, companyId, uid, request.auth?.token);
      if (!can(actor, '434') && !can(actor, '404')) fail('permission-denied', 'Update Service Agreements permission is required.');
      const snap = await tx.get(ref), agreement = { ...snap.data(), id: snap.id };
      if (!snap.exists) fail('not-found', 'The service agreement was not found.');
      if (agreement.companyId !== companyId) fail('permission-denied', 'Select the company that owns this agreement.');
      const current = agreement.serviceLifecycle || {};
      const state = current.status || 'active';
      if (current.action === action && state === transition.complete) return { done: current };
      const hasAcceptedService = key(agreement.status) === 'accepted' || key(agreement.status) === 'revised' && Boolean(agreement.acceptedAt);
      if (!hasAcceptedService || !isRecurringAgreement(agreement) || !agreement.customerId) {
        fail('failed-precondition', 'Select an accepted recurring service agreement with a customer.');
      }
      const terms = agreementTerms({}, agreement, actor.company);
      if (action === 'resume' && terms.endAt && terms.endAt <= at.getTime()) fail('failed-precondition', 'The agreement term has ended. Review a new agreement before restarting service.');
      if (state !== transition.pending && ![transition.from].flat().includes(state)) fail('failed-precondition', 'Complete the current agreement change before starting another.');
      await assertCustomerBillingResetIdle(db, tx, companyId);
      const plans = await linkedPlans(tx, db, agreement);
      if (plans.length) await billingActor(db, tx, companyId, uid);
      if (action === 'pause' && plans.some(doc => {
        const plan = doc.data();
        return !plan.stripeSubscriptionId && (plan.checkoutHold || plan.checkoutSessionId && !['expired', 'canceled'].includes(plan.checkoutStatus));
      })) fail('failed-precondition', 'Finish or cancel the open autopay setup before pausing the agreement.');
      const zone = current.status === transition.pending ? current.timeZone : timeZone({}, actor.company.billingTimeZone || actor.company.timeZone || actor.company.timezone);
      const operation = state === transition.pending ? current : { id: operationId, action, status: transition.pending,
        effectiveDate: dateKey(at, zone), timeZone: zone, startedAt: at, requestedByUserId: uid,
        ...(action === 'resume' ? { pauseOperationId: current.id } : {}) };
      if (state !== transition.pending) {
        const route = action === 'resume' ? null : await routeChanges(tx, db, companyRef, agreement, plans, operation, at, zone);
        if (route) Object.assign(operation, { visits: route.visits, visitsForReview: route.visitsForReview, templates: route.templates });
        route?.apply();
        tx.update(ref, { serviceLifecycle: operation, updatedAt: at });
        plans.forEach(doc => tx.update(doc.ref, { serviceLifecycle: operation, updatedAt: at }));
      }
      return { operation, agreement, plans, company: actor.company };
    });
    if (reserved.done) return reserved.done;
    const { operation, agreement, plans, company } = reserved;
    for (const doc of plans) {
      const plan = doc.data();
      if (action === 'end') {
        await createSalesSubscriptionCancellation(db, stripe, now).cancelPending({ companyId, subscriptionId: doc.id, uid,
          expectedCustomerId: agreement.customerId, markCustomerDeactivated: false });
      } else if (plan.stripeSubscriptionId && !terminalProcessorStatus(plan.stripeStatus)) {
        const account = company.stripeConnectedAccountId || company.stripeConnectAccountId;
        if (!account || plan.stripeConnectedAccountId !== account) fail('failed-precondition', 'Verify the Stripe account before completing this change.');
        const options = { stripeAccount: account };
        const provider = await stripe.subscriptions.retrieve(plan.stripeSubscriptionId, {}, options);
        if (terminalProcessorStatus(provider.status)) continue;
        const expectedPauseId = action === 'pause' ? operation.id : operation.pauseOperationId;
        const matchingPause = provider.pause_collection?.behavior === 'void' && provider.metadata?.dripDropAgreementPause === expectedPauseId;
        if (provider.pause_collection && !matchingPause) {
          fail('failed-precondition', 'Review the existing collection pause in Stripe before continuing.');
        }
        if (provider.metadata?.salesBillingSubscriptionId && provider.metadata.salesBillingSubscriptionId !== doc.id ||
            provider.metadata?.companyId && provider.metadata.companyId !== companyId ||
            plan.stripeCustomerId && (typeof provider.customer === 'string' ? provider.customer : provider.customer?.id) !== plan.stripeCustomerId) {
          fail('failed-precondition', 'The Stripe subscription does not match this agreement’s billing plan.');
        }
        if (action === 'pause' && !matchingPause || action === 'resume' && provider.pause_collection) {
          await stripe.subscriptions.update(provider.id, {
            pause_collection: action === 'pause' ? { behavior: 'void' } : '',
            metadata: { dripDropAgreementPause: action === 'pause' ? operation.id : '' },
          }, { ...options, idempotencyKey: `agreement-${operation.id}-${doc.id}` });
        }
      }
    }
    return db.runTransaction(async tx => {
      const fresh = { ...(await tx.get(ref)).data(), id: agreementId }, current = fresh.serviceLifecycle;
      if (current?.id !== operation.id) fail('aborted', 'The service agreement changed. Reload it to review the current state.');
      if (current.status === transition.complete) return current;
      const currentPlans = await linkedPlans(tx, db, fresh);
      if (currentPlans.some(doc => doc.data().serviceLifecycle?.id !== operation.id)) fail('aborted', 'Billing links changed. Review the subscription before completing the agreement change.');
      const completedAt = now();
      const effective = action === 'resume' ? { ...operation, effectiveDate: dateKey(completedAt, operation.timeZone) } : operation;
      const route = action === 'resume' ? await routeChanges(tx, db, companyRef, fresh, currentPlans, effective, completedAt, operation.timeZone) : null;
      const final = { ...effective, status: transition.complete, completedAt, ...(route ? { templates: route.templates, visits: route.visits } : {}) };
      route?.apply();
      tx.update(ref, { serviceLifecycle: final, updatedAt: at,
        ...(action === 'end' ? { status: 'canceled', endDate: calendarDate(final.effectiveDate, final.timeZone, 0),
          canceledAt: at, canceledByUserId: uid, statusChangeReason: 'Service agreement ended by the office' } : {}) });
      currentPlans.forEach(doc => tx.update(doc.ref, { serviceLifecycle: final, updatedAt: at,
        ...(action === 'resume' ? nextBillablePeriod(doc.data(), company, effective, completedAt) : {}) }));
      return final;
    });
  };
}

module.exports = { createAgreementServiceLifecycle, linkedPlans };
