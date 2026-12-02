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

async function routeWorker(db, transaction, company, uid, actor) {
  if (uid === actor.uid && actor.user.workerType) return actor.user;
  const accessRef = db.collection('users').doc(uid).collection('userAccess').doc(company.id);
  const [members, access] = await Promise.all([
    uid === actor.uid ? null : transaction.get(company.collection('companyUsers').where('userId', '==', uid)),
    transaction.get(accessRef),
  ]);
  return members?.docs.map(doc => doc.data()).find(member => active(member) && member.workerType) || access.data();
}

function createRouteMileage(db, now = () => new Date()) {
  return async request => {
    const uid = request.auth?.uid;
    if (!uid) fail('unauthenticated', 'Sign in to manage route mileage.');
    const data = request.data || {};
    const companyId = documentId(data.companyId, 'Company');
    const routeId = documentId(data.routeId, 'Route');
    if (!['start', 'finish', 'mileage'].includes(data.action)) fail('invalid-argument', 'Choose a route action.');
    const company = db.collection('companies').doc(companyId);
    const routeRef = company.collection('activeRoutes').doc(routeId);

    return db.runTransaction(async transaction => {
      const [actor, snapshot] = await Promise.all([
        companyActor(db, transaction, companyId, uid, request.auth.token),
        transaction.get(routeRef),
      ]);
      if (!snapshot.exists) fail('not-found', 'This route no longer exists.');
      const route = snapshot.data();
      const ownsRoute = route.techId === uid;
      if (!ownsRoute && (!can(actor, '234') || data.action === 'start')) {
        fail('permission-denied', 'You can only update your own route.');
      }
      if (route.duplicateOf) fail('failed-precondition', 'Open the current route to make changes.');
      const closed = isClosed(route);
      // A lost finish response can be retried without overwriting newer mileage or the original clock.
      if (data.action === 'finish' && closed) return { route: publicFields(route, {}) };
      const savedStart = routeStart(route);
      const savedEnd = routeEnd(route);
      const start = inputReading(data, 'startMileage', savedStart);
      const end = data.action === 'start' ? savedEnd : inputReading(data, 'endMileage', savedEnd);
      if (start !== null && end !== null && end < start) {
        fail('invalid-argument', 'End mileage must be greater than or equal to start mileage.');
      }

      const at = now();
      const patch = {};
      if (data.action === 'start') {
        if (closed) fail('failed-precondition', 'This route has already finished.');
        if (!route.startTime) Object.assign(patch, { startTime: at, status: 'In Progress' });
      } else if (data.action === 'finish' && !closed) {
        const settings = await transaction.get(company.collection('settings').doc('companyWide'));
        if (settings.data()?.requireEmployeeRouteMileage === true && (start === null || end === null)) {
          const worker = route.techId ? await routeWorker(db, transaction, company, documentId(route.techId, 'Technician'), actor) : null;
          if (workerType(worker) === 'employee') {
            fail('failed-precondition', 'Your company requires both starting and ending mileage for employee routes.');
          }
        }
        const startedAt = date(route.startTime);
        let endTime = at;
        const serviceDate = date(route.date);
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

      if (route.vehicleSource === 'Personal' && route.personalVehicle && end !== null &&
          (data.action === 'finish' || (closed && end !== savedEnd))) {
        patch.personalVehicle = { ...route.personalVehicle, miles: end };
      }
      if (route.vehicalId && route.vehicleSource !== 'Personal' && end !== null &&
          (data.action === 'finish' || (closed && end !== savedEnd))) {
        const vehicleRef = company.collection('vehicals').doc(documentId(route.vehicalId, 'Vehicle'));
        const vehicle = await transaction.get(vehicleRef);
        const vehicleData = vehicle.data();
        const lastRouteDate = date(vehicleData?.lastRouteDate);
        const routeDate = date(route.date) || routeClosedAt(route) || at;
        if (vehicleData && (!lastRouteDate || routeDate >= lastRouteDate) && end >= (reading(vehicleData.miles) ?? 0)) {
          transaction.set(vehicleRef, {
            miles: end, lastRouteId: routeId, lastRouteDate: routeDate, lastRouteMileageUpdatedAt: at,
          }, { merge: true });
        }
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
  ];
  return Object.fromEntries(fields.filter(field => Object.hasOwn(data, field)).map(field => [
    field, dateFields.has(field) ? date(data[field])?.getTime() ?? null : data[field],
  ]));
}

const dateFields = new Set(['startTime', 'endTime', 'completedAt', 'completedDate']);

module.exports = { createRouteMileage };
