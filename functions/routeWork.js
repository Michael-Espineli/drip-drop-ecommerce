const { companyActor, active, can, documentId, fail } = require('./companyActor');
const { ids, date, started, timeZone, dateKey, calendarDate, addCalendarDays, routeStopIds, stable, newActiveRoute, orderedRoute } = require('./routeState');
const { planResetStart, planFollowUp, reopenPatch, executionData, actualStart, actualEnd } = require('./serviceStopTransitions');
const { planScheduledJobFollowUp } = require('./scheduledJobFollowUp');
const rows = snap => snap.docs.map(doc => ({ ...doc.data(), id:doc.id }));
const protectedWork = value => Boolean(value.workOfferId || value.pendingWorkOfferId || value.workOfferClaimId || value.claimedWorkOfferId || value.assignedFromWorkOffer || value.payrollAgreement && Object.keys(value.payrollAgreement).length);
const assertMovable = value => {
  if (started(value)) fail('failed-precondition', 'Work has already started or finished. Review the work before moving it.');
  if (protectedWork(value)) fail('failed-precondition', 'This work has accepted or pending coverage. Resolve or transfer that agreement before moving it.');
};

function activeRouteDay(route, zone) {
  const timestamp = date(route.date)?.toISOString();
  // Older schedule writes stored the calendar day as UTC midnight.
  if (timestamp?.endsWith('T00:00:00.000Z') && timestamp.slice(0, 10) === route.serviceDateKey) {
    return route.serviceDateKey;
  }
  return dateKey(route.date, zone);
}

async function resolveRouteForDay(transaction, collection, newRoute, zone) {
  const canonical = await transaction.get(collection.doc(newRoute.id));
  if (!canonical.exists) return newRoute;

  const conflict = () => fail('failed-precondition', 'The destination route ID conflicts with another route. Review it before moving stops.');
  const route = { ...canonical.data(), id: canonical.id };
  if (route.techId !== newRoute.techId) conflict();
  if (activeRouteDay(route, zone) === newRoute.serviceDateKey) {
    if (route.duplicateOf) conflict();
    return route;
  }

  // Preserve the existing route and its clock, mileage, and map references.
  const alternate = await transaction.get(collection.doc(`${newRoute.id}_2`));
  if (!alternate.exists) return { ...newRoute, id: alternate.id };
  const alternateRoute = { ...alternate.data(), id: alternate.id };
  if (alternateRoute.techId !== newRoute.techId || alternateRoute.duplicateOf ||
      activeRouteDay(alternateRoute, zone) !== newRoute.serviceDateKey) conflict();
  return alternateRoute;
}

async function planStopTaskMove({ t, c, stop, worker, workerId, workerName, at, write, tasks, reset = false }) {
  tasks ??= rows(await t.get(c.collection('serviceStops').doc(stop.id).collection('tasks')));
  for (const task of tasks) {
    assertMovable(task);
    if (reset && executionData(task)) fail('failed-precondition', 'A task has recorded work. Schedule a follow-up for the remaining work.');
    const inherited = task.workerAssignmentMode !== 'task' && (!task.workerId || task.workerId===stop.techId || task.workerAssignmentMode==='stop');
    const assignment = { workerId, workerName, workerType:worker.workerType || 'Not Assigned', workerAssignmentMode:'stop', updatedAt:at };
    if (inherited) write(c.collection('serviceStops').doc(stop.id).collection('tasks').doc(task.id),assignment);
    const taskLink = task.jobTaskId || task.workOrderTaskId;
    const linkedId = taskLink?.id || taskLink;
    const job = stop.jobId || stop.workOrderId;
    if (linkedId && job) {
      const linked = c.collection('workOrders').doc(documentId(job?.id || job,'Job')).collection('tasks').doc(documentId(linkedId,'Job task'));
      const snap = await t.get(linked);
      if (!snap.exists) fail('failed-precondition','A linked job task is missing. Review this stop before moving it.');
      assertMovable(snap.data());
      const jobTask = snap.data();
      if (reset && executionData(jobTask)) fail('failed-precondition', 'A linked job task has recorded work. Schedule a follow-up for the remaining work.');
      if (inherited && jobTask.workerAssignmentMode!=='task' && (!jobTask.workerId || jobTask.workerId===stop.techId || jobTask.workerAssignmentMode==='stop')) write(linked,assignment);
    }
  }
}

async function planDailyRouteChanges({ t, c, companyId, zone, at, originals, moved, write, removeStale = true }) {
  // Query affected workers/days, not the company's lifetime of routes or
  // every technician's visits. These compound indexes ship with the workflow.
  // Keep every read before the first transaction write.
  const affected = new Map();
  for (const stop of [...originals, ...moved.values()]) {
    if (!stop.techId) continue;
    const dayKey = dateKey(stop.serviceDate, zone);
    affected.set(stop.techId+'|'+dayKey, {workerId:stop.techId, workerName:stop.tech || stop.techId, dayKey});
  }
  const routes = new Map(), dayStops = new Map();
  for (const scope of affected.values()) {
    const start=calendarDate(scope.dayKey,zone,0), end=calendarDate(addCalendarDays(scope.dayKey,1),zone,0);
    for (const [name,target] of [['serviceStops',dayStops],['activeRoutes',routes]]) {
      const field=name==='activeRoutes'?'date':'serviceDate';
      const snap = await t.get(c.collection(name).where('techId','==',scope.workerId).where(field,'>=',start).where(field,'<',end).limit(401));
      if (snap.size>400) fail('resource-exhausted','This technician/day needs a larger route reconciliation. No stops were moved.');
      rows(snap).forEach(value=>target.set(value.id,value));
    }
  }
  for (const stop of originals) {
    const snap=await t.get(c.collection('activeRoutes').where('serviceStopsIds','array-contains',stop.id).limit(401));
    if(snap.size>400) fail('resource-exhausted','This stop needs route reconciliation. No stops were moved.');
    rows(snap).forEach(route=>routes.set(route.id,route));
  }
  moved.forEach((stop,id)=>dayStops.set(id,stop));
  const routeIds = [], handled = new Set();
  const routeCollection = c.collection('activeRoutes');
  for (const scope of affected.values()) {
    const matches=[...routes.values()].filter(route=>route.techId===scope.workerId && activeRouteDay(route,zone)===scope.dayKey);
    matches.sort((a,b)=>Number(Boolean(a.duplicateOf))-Number(Boolean(b.duplicateOf)) || Number(Boolean(b.startTime || b.endTime))-Number(Boolean(a.startTime || a.endTime)) || a.id.localeCompare(b.id));
    const members=[...dayStops.values()].filter(stop=>stop.techId===scope.workerId && dateKey(stop.serviceDate,zone)===scope.dayKey);
    if (!matches.length && !members.length) continue;
    const route = matches[0] || await resolveRouteForDay(t, routeCollection, newActiveRoute({companyId,...scope,zone}), zone);
    const incoming=members.some(stop=>moved.has(stop.id) && !routeStopIds(route).includes(stop.id));
    const closed = route.endTime || route.endMilage!=null || route.endMileage!=null || ['finished','completed'].includes(String(route.status).toLowerCase());
    if (incoming && closed) fail('failed-precondition','The destination route is closed. Reopen it before adding stops.');
    write(routeCollection.doc(route.id), {
      ...orderedRoute(route, members),
      ...(route.serviceDateKey && route.serviceDateKey !== scope.dayKey && { serviceDateKey: scope.dayKey }),
      ...(dateKey(route.date, zone) !== scope.dayKey && { date: calendarDate(scope.dayKey, zone, 0) }),
      ...(closed && { status: route.status || 'Finished' }),
      updatedAt: at,
    });
    routeIds.push(route.id); handled.add(route.id);
    matches.slice(1).forEach(duplicate=>{
      write(c.collection('activeRoutes').doc(duplicate.id),{...orderedRoute(duplicate,[]),duplicateOf:route.id,updatedAt:at}); handled.add(duplicate.id);
    });
  }
  // Strip stale extra membership without rewriting historical clock evidence.
  for (const route of routes.values()) if (removeStale && !handled.has(route.id) && routeStopIds(route).some(id=>moved.has(id))) {
    const patch = { serviceStopsIds:routeStopIds(route).filter(id=>!moved.has(id)), order:(route.order || []).filter(v=>!moved.has(v.serviceStopId)).map((v,i)=>({...v,order:i+1})), updatedAt:at };
    patch.totalStops=patch.serviceStopsIds.length;
    write(c.collection('activeRoutes').doc(route.id),patch);
  }
  return routeIds;
}

function createRouteWork(db, now = () => new Date()) {
  async function saveDailyOrder(request, data, companyId) {
    const routeId = documentId(data.routeId, 'Route');
    if (!Array.isArray(data.stopIds) || !data.stopIds.length || data.stopIds.length > 400) {
      fail('invalid-argument', 'Select between 1 and 400 stops to order.');
    }
    const stopIds = data.stopIds.map(id => documentId(id, 'Service stop'));
    if (new Set(stopIds).size !== stopIds.length) fail('invalid-argument', 'Each stop must appear once.');

    const company = db.collection('companies').doc(companyId);
    const routeRef = company.collection('activeRoutes').doc(routeId);
    return db.runTransaction(async transaction => {
      const [actor, snapshot] = await Promise.all([
        companyActor(db, transaction, companyId, request.auth.uid, request.auth.token),
        transaction.get(routeRef),
      ]);
      if (!snapshot.exists) fail('not-found', 'The route is still loading or no longer exists. Refresh and try again.');
      const route = snapshot.data();
      if (route.techId !== actor.uid && !can(actor, '234')) {
        fail('permission-denied', 'You can only reorder your assigned route.');
      }
      if (route.duplicateOf) fail('failed-precondition', 'Open the current route before saving its order.');

      const members = new Set(routeStopIds(route));
      if (stopIds.length !== members.size || stopIds.some(id => !members.has(id))) {
        fail('failed-precondition', 'Route stops changed. Close the reorder screen and reopen it to see the current stops.');
      }

      const zone = timeZone(actor.company, data.timeZone);
      const day = activeRouteDay(route, zone);
      const snapshots = await Promise.all(stopIds.map(id => transaction.get(company.collection('serviceStops').doc(id))));
      const stops = snapshots.map(snapshot => snapshot.data());
      if (stops.some(stop => !stop?.serviceDate || stop.techId !== route.techId || dateKey(stop.serviceDate, zone) !== day)) {
        fail('failed-precondition', 'A stop’s date or assignment changed. Close the reorder screen and reopen it to see the current stops.');
      }

      const previousOrder = new Map((route.order || []).map(item => [item.serviceStopId, item]));
      const order = stopIds.map((id, index) => ({
        id: previousOrder.get(id)?.id || `route_order_${id}`,
        serviceStopId: id,
        recurringServiceStopId: stops[index].recurringServiceStopId || '',
        order: index + 1,
      }));
      transaction.update(routeRef, {
        order,
        serviceStopsIds: stopIds,
        ...(route.serviceDateKey && route.serviceDateKey !== day && { serviceDateKey: day }),
        dailyOrderOverride: true,
        updatedAt: now(),
      });
      return { order };
    });
  }

  async function command(request) {
    if (!request.auth?.uid) fail('unauthenticated', 'Sign in first.');
    const data = request.data || {};
    const companyId = documentId(data.companyId, 'Company');
    if (data.action === 'scheduleJobFollowUp') {
      return db.runTransaction(async t => {
        const actor = await companyActor(db, t, companyId, request.auth.uid, request.auth.token, { allowPlatformAdmin: false });
        const c = db.collection('companies').doc(companyId);
        const at = now();
        const updates = new Map();
        const write = (ref, patch) => updates.set(ref.path, { ref, patch });
        const scheduled = await planScheduledJobFollowUp({ t, c, actor, data, at, write, protectedWork });
        if (scheduled.replay) return { ...scheduled.replay, alreadyApplied: true };
        const { stop, zone, journal, fingerprint } = scheduled;
        const routeIds = await planDailyRouteChanges({ t, c, companyId, zone, at, originals: [], moved: new Map([[stop.id, stop]]), write });
        if (updates.size > 440) fail('resource-exhausted', 'This follow-up has too much work to schedule in one visit.');
        for (const { ref, patch } of updates.values()) t.set(ref, patch, { merge: true });
        const result = { serviceStopId: stop.id, serviceDateKey: stop.serviceDateKey, routeIds };
        t.set(journal, { actorId: actor.uid, action: data.action, fingerprint, result, createdAt: at });
        return result;
      });
    }
    if (data.action === 'saveDailyOrder') return saveDailyOrder(request, data, companyId);
    if (data.action === 'skipStop' || data.action === 'unskipStop') {
      return setVisitSkipped(request, data, companyId);
    }
    const requestId = documentId(data.requestId, 'Move request');
    const { action } = data;
    if (!['oneTime', 'resetAndMove', 'followUp', 'reopenStop'].includes(action)) fail('invalid-argument', 'Select a supported route move.');
    const reopen = action === 'reopenStop';
    const reset = action === 'resetAndMove';
    const followUp = action === 'followUp';
    const reason = reset && typeof data.reason === 'string' ? data.reason.trim() : '';
    if (reset && (!reason || reason.length > 500)) fail('invalid-argument', 'Enter a reason for the accidental start, up to 500 characters.');
    const workerId = reopen ? null : documentId(data.techId, 'Technician');
    if (!Array.isArray(data.stops) || !data.stops.length || data.stops.length > 100) fail('invalid-argument', 'Select between 1 and 100 stops per move.');
    if (action !== 'oneTime' && data.stops.length !== 1) fail('invalid-argument', 'Select one visit for this action.');
    const expected = data.stops.map(value => {
      const id = documentId(value.id, 'Service stop');
      if (typeof value.techId !== 'string' || !Number.isFinite(value.serviceDateMillis)) fail('invalid-argument', 'Refresh the stops before moving them.');
      if (value.assignmentRevision != null && (!Number.isInteger(value.assignmentRevision) || value.assignmentRevision < 0)) fail('invalid-argument', 'Invalid assignment revision.');
      return { id, techId:value.techId, serviceDateMillis:value.serviceDateMillis, assignmentRevision:value.assignmentRevision ?? null };
    }).sort((a,b)=>a.id.localeCompare(b.id));
    if (ids(expected).length !== expected.length) fail('invalid-argument', 'A stop may only be selected once.');
    const fingerprint = stable(JSON.stringify({ action, expected, workerId, serviceDateKey:data.serviceDateKey, timeZone:data.timeZone || 'UTC',
      ...(reset && { reason }), ...(followUp && { endTimeMillis: data.endTimeMillis ?? null }) }));
    const c = db.collection('companies').doc(companyId);
    return db.runTransaction(async t => {
      const actor = await companyActor(db,t,companyId,request.auth.uid,request.auth.token);
      const managesStops = can(actor, '244');
      if (!reopen && !managesStops && (action !== 'oneTime' || !can(actor,'234'))) fail('permission-denied', 'Service-stop management permission is required for this action.');
      if (reopen && !managesStops && expected[0].techId !== actor.uid) fail('permission-denied', 'You can only reopen your assigned visits.');
      const journal = c.collection('routeMoveRequests').doc(requestId), previous = await t.get(journal);
      if (previous.exists) {
        const old = previous.data();
        if (old.actorId !== actor.uid || old.fingerprint !== fingerprint) fail('already-exists', 'This request ID belongs to a different move.');
        return { ...old.result, alreadyApplied:true };
      }
      const zone = timeZone(actor.company,data.timeZone);
      const stops = await Promise.all(expected.map(async value => {
        const snap = await t.get(c.collection('serviceStops').doc(value.id));
        if (!snap.exists) fail('not-found', 'A selected service stop no longer exists.');
        const stop = { ...snap.data(), id:snap.id };
        if (stop.companyId && stop.companyId!==companyId) fail('permission-denied','The stop belongs to another company.');
        if (stop.techId!==value.techId || date(stop.serviceDate)?.getTime()!==value.serviceDateMillis || value.assignmentRevision!=null && (stop.assignmentRevision || 0)!==value.assignmentRevision) fail('failed-precondition', 'A selected stop changed. Refresh the route and try again.');
        if (action === 'oneTime') assertMovable(stop);
        if ((reset || followUp) && protectedWork(stop)) fail('failed-precondition', 'This work has accepted or pending coverage. Resolve or transfer that agreement before moving it.');
        return stop;
      }));
      const at = now(), updates = new Map(), before = [];
      const write = (ref,patch) => updates.set(ref.path,{ref,patch:{...(updates.get(ref.path)?.patch || {}),...patch}});
      const remove = ref => updates.set(ref.path, { ref, remove: true });
      const audit = stop => ({ id:stop.id, techId:stop.techId, serviceDateMillis:date(stop.serviceDate).getTime(),
        assignmentRevision:stop.assignmentRevision || 0, ...(action !== 'oneTime' && {
          status: stop.operationStatus || stop.status || '', startTime: actualStart(stop), endTime: actualEnd(stop), duration: stop.duration ?? null,
        }) });
      const commit = (result, after, explanation) => {
        if (updates.size > 440) fail('resource-exhausted','Split this move into fewer stops. No changes were saved.');
        updates.forEach(entry => entry.remove ? t.delete(entry.ref) : t.set(entry.ref, entry.patch, {merge:true}));
        t.set(journal,{id:requestId,actorId:actor.uid,action,reason:explanation,fingerprint,before,after,result,timeZone:zone,createdAt:at});
        return result;
      };
      if (reopen) {
        const stop = stops[0];
        const patch = reopenPatch(stop, at);
        write(c.collection('serviceStops').doc(stop.id), patch);
        const updated = { ...stop, ...patch };
        const routeIds = await planDailyRouteChanges({ t, c, companyId, zone, at, originals: [stop], moved: new Map([[stop.id, updated]]), write, removeStale: false });
        before.push(audit(stop));
        return commit({ status: 200, companyId, requestId, reopenedStopId: stop.id, routeIds }, [audit(updated)], 'Reopened visit for correction');
      }
      const destinationDate = calendarDate(data.serviceDateKey,zone,0);
      const [staff, access, direct] = await Promise.all([
        t.get(c.collection('companyUsers').where('userId','==',workerId)),
        t.get(db.collection('users').doc(workerId).collection('userAccess').doc(companyId)),
        t.get(c.collection('companyUsers').doc(workerId)),
      ]);
      const worker = [...rows(staff),...(direct.exists && (!direct.data().userId || direct.data().userId===workerId) ? [{...direct.data(),id:direct.id}] : [])]
        .find(value=>active(value) && (!value.companyId || value.companyId===companyId));
      if (!worker || access.exists && !active(access.data())) fail('failed-precondition', 'Select an active technician in this company.');
      const workerName = worker.userName || [worker.firstName,worker.lastName].filter(Boolean).join(' ') || workerId;
      if (followUp) {
        const stop = stops[0];
        if (data.serviceDateKey <= dateKey(stop.serviceDate, zone)) fail('failed-precondition', 'Choose a follow-up day after the original visit.');
        const destination = { techId: workerId, tech: workerName, serviceDate: destinationDate, serviceDateKey: data.serviceDateKey };
        const { original, followUp: next, movedTaskCount } = await planFollowUp({ t, c, stop, destination, endTimeMillis: data.endTimeMillis,
          at, workerType: worker.workerType || 'Not Assigned', requestId, write, remove, protectedWork });
        const routeIds = await planDailyRouteChanges({ t, c, companyId, zone, at, originals: [stop], moved: new Map([[stop.id, original], [next.id, next]]), write, removeStale: false });
        before.push(audit(stop));
        return commit({ status: 200, companyId, requestId, originalStopId: stop.id, followUpStopId: next.id, movedTaskCount, routeIds },
          [audit(original), audit(next)], 'Moved remaining job work to a follow-up');
      }
      const moving = stops.filter(stop=>stop.techId!==workerId || dateKey(stop.serviceDate,zone)!==data.serviceDateKey);
      if (!moving.length) fail('failed-precondition', 'The selected stops already have this technician and date.');
      const moved = new Map();
      for (const stop of moving) {
        const resetPatch = reset ? await planResetStart({t,c,stop}) : {};
        await planStopTaskMove({t,c,stop,worker,workerId,workerName,at,write,reset});
        const patch = { ...resetPatch, techId:workerId, tech:workerName, serviceDate:destinationDate, serviceDateKey:data.serviceDateKey,
          assignmentRevision:(stop.assignmentRevision || 0)+1, updatedAt:at,
          oneTimeRouteMove:{ requestId, movedAt:at, actorId:actor.uid, originalTechId:stop.techId || '', originalServiceDate:stop.serviceDate } };
        write(c.collection('serviceStops').doc(stop.id),patch);
        moved.set(stop.id,{...stop,...patch});
        before.push(audit(stop));
      }
      const routeIds = await planDailyRouteChanges({t,c,companyId,zone,at,originals:moving,moved,write});
      const result={ status:200,companyId,requestId,movedStopIds:[...moved.keys()],unchangedStopIds:stops.filter(s=>!moved.has(s.id)).map(s=>s.id),routeIds,serviceDateKey:data.serviceDateKey,techId:workerId };
      return commit(result, [...moved.values()].map(audit), reset ? reason : 'One-time route move');
    });
  }

  async function setVisitSkipped(request, data, companyId) {
    const stopId = documentId(data.stopId, 'Service stop');
    const skip = data.action === 'skipStop';
    const reason = typeof data.reason === 'string' ? data.reason.trim() : '';
    if (skip && (!reason || reason.length > 500)) fail('invalid-argument', 'Enter a skip reason, up to 500 characters.');
    const company = db.collection('companies').doc(companyId);
    const ref = company.collection('serviceStops').doc(stopId);
    return db.runTransaction(async transaction => {
      await companyActor(db, transaction, companyId, request.auth.uid, request.auth.token);
      const stop = (await transaction.get(ref)).data();
      if (!stop || stop.techId !== request.auth.uid) fail('permission-denied', 'This visit is no longer assigned to you.');
      if (stop.agreementServiceHold || stop.followUpServiceStopId || stop.otherCompany || stop.contractedCompanyId) {
        fail('failed-precondition', 'This visit needs office review before its status can change.');
      }
      const status = String(stop.operationStatus || stop.status || '').trim().toLowerCase();
      const notes = typeof stop.serviceNotes === 'string' ? stop.serviceNotes : '';
      const operationStatus = skip ? 'Skipped' : 'Not Finished';
      if (actualEnd(stop) || ['finished', 'completed', 'complete', 'done', 'cancelled', 'canceled'].includes(status)) {
        fail('failed-precondition', 'This visit is closed.');
      }
      if (status === operationStatus.toLowerCase()) return { operationStatus, serviceNotes: notes };
      if (!skip && status !== 'skipped') fail('failed-precondition', 'This visit is no longer skipped.');
      const line = `Skipped: ${reason}`;
      const serviceNotes = skip && !notes.split('\n').includes(line) ? [notes, line].filter(Boolean).join('\n\n') : notes;
      transaction.update(ref, { operationStatus, serviceNotes, updatedAt: now() });
      return { operationStatus, serviceNotes };
    });
  }
  return { command };
}
module.exports={createRouteWork,assertMovable,protectedWork,planStopTaskMove,planDailyRouteChanges};
