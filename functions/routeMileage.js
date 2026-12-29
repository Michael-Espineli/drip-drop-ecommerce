const { randomUUID } = require('node:crypto');
const { active, can, companyActor, documentId, fail, key } = require('./companyActor');
const { addCalendarDays, calendarDate, date, dateKey, timeZone } = require('./routeState');

const reading = value => {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const result = Number(value);
  return Number.isFinite(result) && result >= 0 ? result : null;
};

const routeStart = route => reading(route.startMilage ?? route.startMileage);
const routeEnd = route => reading(route.endMilage ?? route.endMileage);
const routeClosedAt = route => date(route.endTime || route.completedAt || route.completedDate);
const isClosed = route => Boolean(routeClosedAt(route) ||
  (['finished', 'completed'].includes(key(route.status)) && routeEnd(route) !== null));

const workerType = worker => key(worker?.workerType?.rawValue ?? worker?.workerType?.value ?? worker?.workerType);
const vehicleFields = ['nickName', 'vehicalType', 'year', 'make', 'model', 'color', 'plate'];
const vehicleDetails = vehicle => Object.fromEntries(vehicleFields.map(field => [
  field, typeof vehicle?.[field] === 'string' ? vehicle[field].trim() : '',
]));
const vehicleLabel = vehicle => {
  const details = vehicleDetails(vehicle);
  return details.nickName || [details.year, details.make, details.model].filter(Boolean).join(' ') || details.plate;
};
const currentSelection = route => route.vehicleSource === 'Personal' ? 'personal'
  : route.vehicalId ? `fleet:${route.vehicalId}` : '';

function vehicleAccess(member) {
  const mode = String(member?.routeVehicleAccess ?? '').trim().toLowerCase();
  return ['company', 'personal', 'both'].includes(mode) ? mode : member?.allowPersonalVehicle ? 'both' : 'company';
}

function canSelectVehicle(selection, member) {
  const access = vehicleAccess(member);
  return selection === 'personal' ? access !== 'company' : access !== 'personal';
}

function samePersonalVehicle(first, second) {
  if (!vehicleLabel(first) || !vehicleLabel(second)) return false;
  const identity = vehicle => {
    const { plate, year, make, model, nickName } = vehicleDetails(vehicle);
    return [plate, year, make, model, plate || make || model ? '' : nickName].map(value => value.toLowerCase());
  };
  const other = identity(second);
  return identity(first).every((value, index) => value === other[index]);
}

function previousMileage(vehicle, route, company, data, at) {
  const serviceDate = date(route.date);
  if (!serviceDate) return null;
  const lastRouteDate = date(vehicle.lastRouteDate);
  if (lastRouteDate && lastRouteDate < serviceDate) return reading(vehicle.miles);
  if (lastRouteDate) {
    const lastEnd = date(vehicle.lastRouteEndTime);
    const routeStartTime = date(route.startTime) || (!isClosed(route) ? at : null);
    return lastRouteDate.getTime() === serviceDate.getTime() && lastEnd && routeStartTime &&
      vehicle.lastRouteId !== route.id && lastEnd <= routeStartTime ? reading(vehicle.miles) : null;
  }
  const zone = timeZone(company, data.timeZone);
  return !isClosed(route) && dateKey(serviceDate, zone) === dateKey(at, zone) ? reading(vehicle.miles) : null;
}

function vehicleSummary(selection, vehicle, route, company, data, now) {
  const label = vehicleLabel(vehicle) || 'Company Vehicle';
  const plate = vehicleDetails(vehicle).plate;
  return {
    selection,
    label: plate && plate !== label ? `${label} (${plate})` : label,
    previousMileage: previousMileage(vehicle, route, company, data, now),
  };
}

function vehiclePatch(selection, vehicle, uid) {
  const personal = selection === 'personal';
  const details = vehicleDetails(vehicle);
  return {
    vehicalId: personal ? '' : selection.slice('fleet:'.length),
    vehicleSource: personal ? 'Personal' : 'Company Fleet',
    personalVehicleOwnerId: personal ? uid : '',
    vehicleLabel: vehicleLabel(vehicle) || 'Company Vehicle',
    vehiclePlate: details.plate,
    vehicleKind: details.vehicalType,
    vehicleMake: details.make,
    vehicleModel: details.model,
    personalVehicle: personal ? { ...details, miles: reading(vehicle.miles) } : null,
  };
}

function updatesOdometer(vehicle, routeDate, routeEndTime, routeId, end) {
  if (!vehicle || end < (reading(vehicle.miles) ?? 0)) return false;
  const lastRouteDate = date(vehicle.lastRouteDate);
  const lastEnd = date(vehicle.lastRouteEndTime);
  return !lastRouteDate || routeDate > lastRouteDate || vehicle.lastRouteId === routeId ||
    (routeDate.getTime() === lastRouteDate.getTime() && lastEnd && routeEndTime > lastEnd);
}

function inputReading(data, field, saved) {
  if (!Object.hasOwn(data, field)) return saved;
  const value = reading(data[field]);
  if (value === null) fail('invalid-argument', 'Enter a valid, non-negative odometer reading.');
  return value;
}

function mileageFields(start, end) {
  const fields = {};
  if (start !== null) Object.assign(fields, { startMilage: start, startMileage: start });
  if (end !== null) Object.assign(fields, { endMilage: end, endMileage: end });
  if (start !== null && end !== null) {
    const distance = Number((end - start).toFixed(1));
    Object.assign(fields, { distance, distanceMiles: distance, mileageStatus: 'Complete' });
  }
  return fields;
}

async function routeMember(transaction, company, uid, actor) {
  if (!uid) return {};
  if (uid === actor.uid) return actor.user;
  const members = await transaction.get(company.collection('companyUsers').where('userId', '==', uid));
  return members.docs.map(doc => ({ ...doc.data(), id: doc.id })).find(active) || {};
}

async function prepareRouteActivity(transaction, company, actor, route, type, at) {
  const logs = company.collection('activeRouteLogs');
  const oldId = route.activeRouteLogId;
  const oldRef = typeof oldId === 'string' && oldId && !oldId.includes('/') ? logs.doc(oldId) : null;
  const old = oldRef && (await transaction.get(oldRef)).data();
  const ownsLog = old?.activeRouteId === route.id && old.userId === route.techId && old.current === true && !old.endTime;
  if (type && ownsLog && old.type === type) return { id: oldId, write() {} };
  const id = type ? `com_ar_log_${randomUUID()}` : null;
  return {
    id,
    write(endAt = at) {
      if (ownsLog) {
        const start = date(old.startTime);
        transaction.update(oldRef, { current: false, endTime: start && start > endAt ? start : endAt });
      }
      if (type) transaction.set(logs.doc(id), {
        id, activeRouteId: route.id, startTime: at, startLatitude: 0, startLongitude: 0,
        type, companyId: company.id, companyName: actor.company.name || '', userId: route.techId,
        userName: route.tech || route.techName || (actor.uid === route.techId ? actor.name : ''),
        current: true,
      });
    },
  };
}

function createRouteMileage(db, now = () => new Date()) {
  return async request => {
    const uid = request.auth?.uid;
    if (!uid) fail('unauthenticated', 'Sign in to manage route mileage.');
    const data = request.data || {};
    const companyId = documentId(data.companyId, 'Company');
    const company = db.collection('companies').doc(companyId);
    if (data.action === 'savePersonalVehicle') {
      return db.runTransaction(async transaction => {
        const actor = await companyActor(db, transaction, companyId, uid, request.auth.token);
        if (!actor.user.id) fail('failed-precondition', 'Your company membership is unavailable.');
        const details = vehicleDetails(data.personalVehicle);
        if (!vehicleLabel(details) || Object.values(details).some(value => value.length > 100)) {
          fail('invalid-argument', 'Enter a vehicle nickname, make, model, or plate. Use 100 characters or fewer per field.');
        }
        const miles = data.personalVehicle?.miles;
        const vehicle = { ...details, plate: details.plate.toUpperCase() };
        if (miles != null && miles !== '') vehicle.miles = inputReading(data.personalVehicle, 'miles', null);
        const saved = actor.user.personalVehicle;
        if (samePersonalVehicle(vehicle, saved)) {
          if (vehicle.miles == null && reading(saved.miles) !== null) vehicle.miles = reading(saved.miles);
          if (saved.lastRouteDate) vehicle.lastRouteDate = saved.lastRouteDate;
          if (saved.lastRouteId) vehicle.lastRouteId = saved.lastRouteId;
          if (saved.lastRouteEndTime) vehicle.lastRouteEndTime = saved.lastRouteEndTime;
        }
        transaction.update(company.collection('companyUsers').doc(actor.user.id), { personalVehicle: vehicle });
        return { personalVehicle: { ...details, plate: vehicle.plate, miles: vehicle.miles ?? null } };
      });
    }
    const routeId = documentId(data.routeId, 'Route');
    if (!['start', 'finish', 'mileage', 'vehicles', 'pause', 'resume', 'reopen'].includes(data.action)) fail('invalid-argument', 'Choose a route action.');
    const routeRef = company.collection('activeRoutes').doc(routeId);

    return db.runTransaction(async transaction => {
      const [actor, snapshot] = await Promise.all([
        companyActor(db, transaction, companyId, uid, request.auth.token),
        transaction.get(routeRef),
      ]);
      if (!snapshot.exists) fail('not-found', 'This route no longer exists.');
      const route = { ...snapshot.data(), id: routeId };
      const ownsRoute = route.techId === uid;
      if (!ownsRoute && (!can(actor, '234') || ['start', 'pause', 'resume', 'reopen'].includes(data.action))) {
        fail('permission-denied', 'You can only update your own route.');
      }
      if (route.duplicateOf) fail('failed-precondition', 'Open the current route to make changes.');
      const closed = isClosed(route);
      const at = now();
      const dateForRoute = date(route.date);
      let recordToday = false;
      if (data.recordRouteActivity === true && ownsRoute && dateForRoute) {
        const zone = timeZone(actor.company, data.timeZone);
        recordToday = (route.serviceDateKey || dateKey(dateForRoute, zone)) === dateKey(at, zone);
      }
      const selected = currentSelection(route);
      const savedStart = routeStart(route);
      const savedEnd = routeEnd(route);
      const selectionLocked = Boolean(selected && (savedStart !== null || savedEnd !== null));
      if (data.action === 'vehicles') {
        const member = await routeMember(transaction, company, route.techId, actor);
        const fleet = canSelectVehicle('fleet:', member) && !selectionLocked
          ? await transaction.get(company.collection('vehicals')) : null;
        const options = (fleet?.docs || []).filter(doc => key(doc.data().status) !== 'retired')
          .map(doc => vehicleSummary(`fleet:${doc.id}`, doc.data(), route, actor.company, data, at));
        if (canSelectVehicle('personal', member) && vehicleLabel(member.personalVehicle) && !selectionLocked) {
          options.push(vehicleSummary('personal', member.personalVehicle, route, actor.company, data, at));
        }
        if (selected && !options.some(option => option.selection === selected)) {
          options.push({ selection: selected, label: route.vehicleLabel ||
            (selected === 'personal' ? 'Personal Vehicle' : 'Assigned Company Vehicle'), previousMileage: null });
        }
        return { options, selectionLocked, canEditPersonalVehicle: ownsRoute && Boolean(member.id),
          companyAllowed: canSelectVehicle('fleet:', member),
          personalAllowed: canSelectVehicle('personal', member), personalVehicle: ownsRoute && member.personalVehicle
            ? { ...vehicleDetails(member.personalVehicle), miles: reading(member.personalVehicle.miles) } : null };
      }
      if (['pause', 'resume', 'reopen'].includes(data.action)) {
        const status = key(route.status);
        const pause = data.action === 'pause';
        const reopen = data.action === 'reopen';
        const paused = ['break', 'onbreak', 'paused'].includes(status);
        const running = ['inprogress', 'traveling'].includes(status);
        if (reopen ? !closed && !['finished', 'completed'].includes(status) : closed || (!paused && !running)) {
          fail('failed-precondition', 'Refresh this route before changing its status.');
        }
        if (!reopen && (pause && paused || !pause && running)) return { route: publicFields(route, {}) };
        const patch = { status: pause ? 'Break' : 'In Progress', startTime: date(route.startTime) || at };
        if (reopen) Object.assign(patch, {
          endTime: null, completedAt: null, completedDate: null, operationStatus: null, mileageStatus: null,
          endMilage: null, endMileage: null, distance: null, distanceMiles: 0, durationSeconds: null,
        });
        if (recordToday || route.activeRouteLogId) {
          const activity = await prepareRouteActivity(transaction, company, actor, route,
            recordToday ? (pause ? 'On Break' : 'Working') : null, at);
          activity.write();
          patch.activeRouteLogId = activity.id;
        }
        transaction.update(routeRef, { ...patch, updatedAt: at });
        return { route: publicFields(route, patch) };
      }
      // A lost finish response can be retried without overwriting newer mileage or the original clock.
      if (data.action === 'finish' && closed) return { route: publicFields(route, {}) };
      if (data.action === 'start' && recordToday && ['break', 'onbreak', 'paused'].includes(key(route.status))) {
        fail('failed-precondition', 'Resume this route from its break.');
      }
      const start = inputReading(data, 'startMileage', savedStart);
      const end = data.action === 'start' ? savedEnd : inputReading(data, 'endMileage', savedEnd);
      if (start !== null && end !== null && end < start) {
        fail('invalid-argument', 'End mileage must be greater than or equal to start mileage.');
      }

      const patch = {};
      const activity = data.action === 'start' && recordToday
        ? await prepareRouteActivity(transaction, company, actor, route, 'Working', at)
        : data.action === 'finish' && route.activeRouteLogId
          ? await prepareRouteActivity(transaction, company, actor, route, null, at)
          : null;
      const selection = data.vehicleSelection;
      const changedVehicle = Object.hasOwn(data, 'vehicleSelection') && selection !== (selected || 'none');
      let member;
      let fleetRef;
      let fleetVehicle;
      if (changedVehicle) {
        if (selectionLocked) fail('failed-precondition', 'This route already has mileage for its assigned vehicle.');
        if (typeof selection !== 'string' || (!['personal', 'none'].includes(selection) && !selection.startsWith('fleet:'))) {
          fail('invalid-argument', 'Choose a valid route vehicle.');
        }
        if (selection !== 'none') member = await routeMember(transaction, company, route.techId, actor);
        if (selection !== 'none' && !canSelectVehicle(selection, member)) {
          fail('failed-precondition', 'Company settings do not allow this vehicle for the assigned technician.');
        }
        if (selection === 'none') {
          Object.assign(patch, {
            vehicalId: '', vehicleSource: '', personalVehicleOwnerId: '', vehicleLabel: '',
            vehiclePlate: '', vehicleKind: '', vehicleMake: '', vehicleModel: '', personalVehicle: null,
          });
        } else if (selection === 'personal') {
          if (!vehicleLabel(member.personalVehicle)) fail('failed-precondition', 'Save a personal vehicle first.');
          Object.assign(patch, vehiclePatch(selection, member.personalVehicle, route.techId));
        } else {
          const id = documentId(selection.slice('fleet:'.length), 'Vehicle');
          fleetRef = company.collection('vehicals').doc(id);
          fleetVehicle = (await transaction.get(fleetRef)).data();
          if (!fleetVehicle || key(fleetVehicle.status) === 'retired') {
            fail('failed-precondition', 'This company vehicle is no longer available.');
          }
          Object.assign(patch, vehiclePatch(`fleet:${id}`, fleetVehicle, route.techId));
        }
      }
      if (data.action === 'start') {
        if (closed) fail('failed-precondition', 'This route has already finished.');
        if (!route.startTime) patch.startTime = at;
        if (!route.startTime || key(route.status) === 'didnotstart') patch.status = 'In Progress';
      } else if (data.action === 'finish' && !closed) {
        const settings = await transaction.get(company.collection('settings').doc('companyWide'));
        if (settings.data()?.requireEmployeeRouteMileage === true && (start === null || end === null)) {
          let worker = route.techId ? member || await routeMember(transaction, company, route.techId, actor) : null;
          if (route.techId && !worker?.workerType) {
            const access = db.collection('users').doc(documentId(route.techId, 'Technician')).collection('userAccess').doc(companyId);
            worker = (await transaction.get(access)).data();
          }
          if (workerType(worker) === 'employee') {
            fail('failed-precondition', 'Your company requires both starting and ending mileage for employee routes.');
          }
        }
        const startedAt = date(route.startTime);
        let endTime = at;
        const serviceDate = dateForRoute;
        if (serviceDate) {
          const zone = timeZone(actor.company, data.timeZone);
          const day = route.serviceDateKey || dateKey(serviceDate, zone);
          const endOfDay = calendarDate(addCalendarDays(day, 1), zone, 0).getTime() - 1000;
          endTime = new Date(Math.min(at.getTime(), Math.max(endOfDay, startedAt?.getTime() ?? 0)));
        }
        Object.assign(patch, { status: 'Finished', operationStatus: 'Finished', endTime, completedAt: at, completedDate: endTime });
        if (startedAt) patch.durationSeconds = Math.max(0, Math.round((endTime - startedAt) / 1000));
        if (start === null || end === null) patch.mileageStatus = 'Optional';
      }

      if (start !== savedStart || end !== savedEnd || (data.action === 'finish' && start !== null && end !== null)) {
        Object.assign(patch, mileageFields(start, end));
      }
      if (can(actor, '234') && typeof data.completionNotes === 'string' && data.action !== 'start' && data.completionNotes !== (route.completionNotes || '')) {
        patch.completionNotes = data.completionNotes.slice(0, 10000);
      }

      if (end !== null && (data.action === 'finish' || (closed && (end !== savedEnd || changedVehicle)))) {
        const savedRoute = { ...route, ...patch };
        const routeDate = date(route.date) || routeClosedAt(route) || at;
        const routeEndTime = routeClosedAt(savedRoute) || at;
        const odometer = { miles: end, lastRouteId: routeId, lastRouteDate: routeDate, lastRouteEndTime: routeEndTime };
        if (savedRoute.vehicleSource === 'Personal' && savedRoute.personalVehicle) {
          patch.personalVehicle = { ...savedRoute.personalVehicle, miles: end };
          if (!savedRoute.personalVehicleOwnerId || savedRoute.personalVehicleOwnerId === route.techId) {
            member ||= await routeMember(transaction, company, route.techId, actor);
            const vehicle = member.personalVehicle;
            if (member.id && samePersonalVehicle(vehicle, savedRoute.personalVehicle) && updatesOdometer(vehicle, routeDate, routeEndTime, routeId, end)) {
              transaction.update(company.collection('companyUsers').doc(member.id), { personalVehicle: { ...vehicle, ...odometer } });
            }
          }
        } else if (savedRoute.vehicalId) {
          fleetRef ||= company.collection('vehicals').doc(documentId(savedRoute.vehicalId, 'Vehicle'));
          fleetVehicle ||= (await transaction.get(fleetRef)).data();
          if (updatesOdometer(fleetVehicle, routeDate, routeEndTime, routeId, end)) {
            transaction.set(fleetRef, { ...odometer, lastRouteMileageUpdatedAt: at }, { merge: true });
          }
        }
      }
      if (activity) {
        activity.write(patch.endTime || at);
        if (route.activeRouteLogId !== activity.id) patch.activeRouteLogId = activity.id;
      }
      if (Object.keys(patch).length) transaction.set(routeRef, { ...patch, updatedAt: at }, { merge: true });
      return { route: publicFields(route, patch) };
    });
  };
}

function publicFields(route, patch) {
  const data = { ...route, ...patch };
  const fields = [
    'status', 'operationStatus', 'startTime', 'endTime', 'completedAt', 'completedDate', 'durationSeconds',
    'startMilage', 'startMileage', 'endMilage', 'endMileage', 'distance', 'distanceMiles', 'mileageStatus', 'completionNotes',
    'vehicalId', 'vehicleSource', 'personalVehicleOwnerId', 'vehicleLabel', 'vehiclePlate', 'vehicleKind', 'vehicleMake', 'vehicleModel', 'personalVehicle',
  ];
  return Object.fromEntries(fields.filter(field => Object.hasOwn(data, field)).map(field => [
    field, dateFields.has(field) ? date(data[field])?.getTime() ?? null : data[field],
  ]));
}

const dateFields = new Set(['startTime', 'endTime', 'completedAt', 'completedDate']);

module.exports = { createRouteMileage };
