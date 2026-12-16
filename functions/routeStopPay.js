const { companyActor, can, documentId, fail } = require('./companyActor');
const { calendarDate, date, dateKey, finished, timeZone } = require('./routeState');

const ROUTE_STOP_PAY_COLLECTION = 'routeStopPaySettings';
const modes = ['normal', 'fixed', 'minimum', 'extra'];
const ruleRef = (company, locationId) => company.collection(ROUTE_STOP_PAY_COLLECTION).doc(locationId);

function selectRule(rules, serviceDay, asOf) {
  return rules.reduce((selected, rule) => (
    rule.effectiveDate <= serviceDay && date(rule.savedAt)?.getTime() <= asOf.getTime() &&
      (!selected || rule.effectiveDate >= selected.effectiveDate) ? rule : selected
  ), null);
}

async function loadRouteStopPayRule(transaction, company, stop, now = new Date()) {
  const locationId = typeof stop.serviceLocationId === 'object' ? stop.serviceLocationId?.id : stop.serviceLocationId;
  if (typeof locationId !== 'string' || !locationId || locationId.includes('/') || ['.', '..'].includes(locationId)) return null;
  const snapshot = await transaction.get(ruleRef(company, locationId));
  const rules = snapshot.data()?.rules;
  if (!rules?.length) return null;
  const serviceDate = date(stop.serviceDate);
  const completion = date(stop.completedAt || stop.finishedAt || stop.endTime);
  const asOf = finished(stop) ? completion || serviceDate : now;
  const workDate = serviceDate || completion;
  if (!asOf || !workDate) return null;
  const zone = timeZone((await transaction.get(company)).data());
  return selectRule(rules, dateKey(workDate, zone), asOf);
}

function createRouteStopPaySettings(db, clock = () => new Date()) {
  return async request => {
    const input = request.data || {};
    const companyId = documentId(input.companyId, 'Company');
    const locationId = documentId(input.locationId, 'Service location');
    if (!['get', 'save'].includes(input.action)) fail('invalid-argument', 'Choose a route stop pay action.');
    const saving = input.action === 'save';
    const company = db.collection('companies').doc(companyId);
    const ref = ruleRef(company, locationId);
    return db.runTransaction(async transaction => {
      const actor = await companyActor(db, transaction, companyId, request.auth?.uid, request.auth?.token, { allowPlatformAdmin: false });
      const canEdit = can(actor, '424');
      if (!canEdit && (saving || !can(actor, '420'))) fail('permission-denied', 'Payroll access is required for route stop pay.');
      const [location, settings] = await Promise.all([
        transaction.get(company.collection('serviceLocations').doc(locationId)), transaction.get(ref),
      ]);
      if (!location.exists) fail('not-found', 'This service location is no longer available.');
      const now = clock();
      const zone = timeZone(actor.company);
      const today = dateKey(now, zone);
      let rules = settings.data()?.rules || [];
      if (saving) {
        const { mode, effectiveDate, amountCents, expectedRevision } = input;
        const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
        if (!modes.includes(mode) || reason.length > 160 || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 ||
          (mode !== 'normal' && (!Number.isSafeInteger(amountCents) || amountCents <= 0))) {
          fail('invalid-argument', 'Choose a pay option and enter a positive amount for custom pay.');
        }
        if (typeof effectiveDate !== 'string') fail('invalid-argument', 'Choose an effective date.');
        calendarDate(effectiveDate, zone);
        if (effectiveDate < today) fail('invalid-argument', 'Choose today or a future effective date.');
        const terms = { mode, effectiveDate, amountCents: mode === 'normal' ? 0 : amountCents, reason: mode === 'normal' ? '' : reason };
        const previous = selectRule(rules, effectiveDate, now);
        const same = previous && Object.entries(terms).every(([key, value]) => previous[key] === value);
        if (!same) {
          if (rules.length !== expectedRevision) fail('aborted', 'Route stop pay changed. Reload the setting before saving.');
          rules = [...rules, { ...terms, savedAt: now, savedBy: actor.uid }];
          transaction.set(ref, { rules });
        }
      }
      const summary = rule => rule && ({ mode: rule.mode, amountCents: rule.amountCents, reason: rule.reason, effectiveDate: rule.effectiveDate });
      const futureDays = [...new Set(rules.map(rule => rule.effectiveDate).filter(day => day > today))].sort();
      return { today, canEdit, revision: rules.length, current: summary(selectRule(rules, today, now)),
        scheduled: futureDays.map(day => summary(selectRule(rules, day, now))).filter(Boolean) };
    }, saving ? undefined : { readOnly: true });
  };
}

module.exports = { ROUTE_STOP_PAY_COLLECTION, createRouteStopPaySettings, loadRouteStopPayRule };
