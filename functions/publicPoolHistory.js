const { createHash, randomBytes } = require('node:crypto');
const { companyActor, can, documentId, fail } = require('./companyActor');
const { addCalendarDays, calendarDate, date, dateKey } = require('./routeState');

const DEFAULT_DAYS = 30;
const MAX_DAYS = 90;
const DEFAULT_LABEL = 'Pool';
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32}$/;
const COLLECTION = 'poolHistoryShares';

const positiveDays = (value) => Number.isInteger(value) && value >= 1;
const validDays = (value) => positiveDays(value) && value <= MAX_DAYS;
const activeRecord = (record) => ![false, 0, 'false', 'no', '0'].includes(record?.isActive ?? record?.active);
const publicLabel = (value) => typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
const notAvailable = () => fail('not-found', 'This pool history link is unavailable.');

function reportingZone(...candidates) {
  for (const zone of candidates) {
    if (typeof zone !== 'string' || !zone) continue;
    try {
      return new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone;
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
    }
  }
  return 'UTC';
}

const tags = (value) => (Array.isArray(value) ? value : String(value || '').split(','))
  .map((tag) => String(tag || '').trim().toLowerCase()).filter(Boolean);
const areaTags = (source = {}) => tags(source.customerRegionTags || source.regionalCustomerTags ||
  source.regionalTags || source.customerTagAccess || source.allowedCustomerTags || source.customerTags);

// The customer screen uses user-level regional settings first, then the company role.
function canAccessCustomerArea(customer, { access, role }) {
  const hasUserOverride = access.fullCustomerRegionAccess !== undefined || access.fullRegionalAccess !== undefined ||
    access.regionalAccessMode || access.customerRegionAccessMode || areaTags(access).length;
  const source = (hasUserOverride ? access : role) || {};
  const modes = [source.regionalAccessMode, source.customerRegionAccessMode];
  const full = [source.fullCustomerRegionAccess, source.fullRegionalAccess];
  if (full.includes(true) || modes.includes('all')) return true;
  const allowedTags = areaTags(source);
  if (!full.includes(false) && !modes.includes('limited') && !allowedTags.length) return true;
  return tags(customer.tags).some((tag) => allowedTags.includes(tag));
}

const shareSettings = (share = {}) => ({
  days: positiveDays(share.days) ? Math.min(share.days, MAX_DAYS) : DEFAULT_DAYS,
  label: publicLabel(share.label) || DEFAULT_LABEL,
  token: TOKEN_PATTERN.test(share.token ?? '') ? share.token : null,
});

async function readScope(transaction, company, { bodyOfWaterId, serviceLocationId, customerId }) {
  const [body, location, customer] = await Promise.all([
    transaction.get(company.collection('bodiesOfWater').doc(bodyOfWaterId)),
    transaction.get(company.collection('serviceLocations').doc(serviceLocationId)),
    transaction.get(company.collection('customers').doc(customerId)),
  ]);
  if (!body.exists || !location.exists || !customer.exists ||
    body.data().serviceLocationId !== serviceLocationId ||
    (body.data().customerId && body.data().customerId !== customerId) ||
    location.data().customerId !== customerId) return null;
  return {
    customer: customer.data(),
    active: [body, location, customer].every((snapshot) => activeRecord(snapshot.data())),
  };
}

const textValue = (value) => (typeof value === 'string' ? value.trim() : Number.isFinite(value) ? String(value) : '');

function publicMeasurements(items, bodyOfWaterId, kind) {
  if (!Array.isArray(items)) return [];
  return items.flatMap((item) => {
    if (!item || (item.bodyOfWaterId && item.bodyOfWaterId !== bodyOfWaterId)) return [];
    const amount = textValue(item.amount) || textValue(item.value);
    if (!amount) return [];
    return [{
      name: textValue(item.name || item.templateName || item[`${kind.toLowerCase()}Name`]) || kind,
      amount,
      unit: textValue(item.UOM || item.uom || item.unit),
    }];
  });
}

function createPublicPoolHistory(db, { now = () => new Date() } = {}) {
  const shares = db.collection(COLLECTION);

  async function manage(request) {
    if (!request.auth?.uid) fail('unauthenticated', 'Sign in first.');
    const data = request.data || {};
    const action = data.action;
    if (!['get', 'save', 'disable'].includes(action)) fail('invalid-argument', 'Choose a sharing action.');
    const companyId = documentId(data.companyId, 'Company');
    const customerId = documentId(data.customerId, 'Customer');
    const serviceLocationId = documentId(data.serviceLocationId, 'Service location');
    const bodyOfWaterId = documentId(data.bodyOfWaterId, 'Body of water');
    const scopeIds = { companyId, customerId, serviceLocationId, bodyOfWaterId };
    const shareRef = shares.doc(createHash('sha256').update(JSON.stringify([companyId, bodyOfWaterId])).digest('hex'));
    const company = db.collection('companies').doc(companyId);

    return db.runTransaction(async (transaction) => {
      const actor = await companyActor(db, transaction, companyId, request.auth.uid, request.auth.token, {
        includeAccessDetails: true,
        allowPlatformAdmin: false,
      });
      if (!['10', '40', '50', '54', '240'].every((permission) => can(actor, permission))) {
        fail('permission-denied', 'Your role cannot manage public pool history.');
      }
      const [scope, saved, areaFlag] = await Promise.all([
        readScope(transaction, company, scopeIds),
        transaction.get(shareRef),
        transaction.get(db.collection('featureFlags').doc('feature_flag_014')),
      ]);
      if (!scope || (areaFlag.data()?.enabled && !canAccessCustomerArea(scope.customer, actor))) {
        fail('permission-denied', 'This pool is outside your customer access.');
      }

      const existing = saved.data();
      const sameScope = existing?.customerId === customerId && existing?.serviceLocationId === serviceLocationId;
      const current = shareSettings(sameScope ? existing : undefined);
      if (action === 'get') return { ...current, available: scope.active };
      if (action === 'disable') {
        if (current.token) {
          transaction.set(shareRef, { ...scopeIds, label: current.label, days: current.days, zone: existing.zone || 'UTC' });
        }
        return { ...current, token: null, available: scope.active };
      }
      if (!scope.active) fail('failed-precondition', 'Activate this pool and location before sharing history.');
      const days = data.days ?? DEFAULT_DAYS;
      if (!validDays(days)) fail('invalid-argument', `Choose between 1 and ${MAX_DAYS} days.`);
      const label = publicLabel(data.label) || DEFAULT_LABEL;
      if (label.length > 80) fail('invalid-argument', 'The public pool name must be 80 characters or fewer.');
      const token = current.token || randomBytes(24).toString('base64url');
      const zone = reportingZone(actor.company.timeZone, actor.company.timezone, actor.company.timeZoneId,
        sameScope ? existing.zone : null, data.timeZone);
      transaction.set(shareRef, { ...scopeIds, label, days, token, zone });
      return { days, label, token, available: true };
    });
  }

  async function read(request) {
    const { token, days: requestedDays } = request.data || {};
    if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) return notAvailable();
    if (requestedDays !== undefined && !validDays(requestedDays)) fail('invalid-argument', 'Choose a valid history range.');

    return db.runTransaction(async (transaction) => {
      const matches = await transaction.get(shares.where('token', '==', token).limit(1));
      if (matches.empty) return notAvailable();
      const share = matches.docs[0].data();
      const company = db.collection('companies').doc(share.companyId);
      const [companySnapshot, scope] = await Promise.all([
        transaction.get(company), readScope(transaction, company, share),
      ]);
      if (!companySnapshot.exists || !scope?.active) return notAvailable();

      const { label, days: maxDays } = shareSettings(share);
      const days = Math.min(requestedDays ?? maxDays, maxDays);
      const zone = reportingZone(share.zone);
      const formatTime = new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit' });
      const end = now();
      const throughDate = dateKey(end, zone);
      const fromDate = addCalendarDays(throughDate, 1 - days);
      const records = await transaction.get(company.collection('stopData')
        .where('bodyOfWaterId', '==', share.bodyOfWaterId)
        .where('date', '>=', calendarDate(fromDate, zone, 0))
        .where('date', '<=', end)
        .orderBy('date', 'desc')
        .select('date', 'customerId', 'serviceLocationId', 'readings', 'dosages'));

      const entries = records.docs.flatMap((snapshot) => {
        const record = snapshot.data();
        // Require ownership on historical records as a body of water can be reassigned.
        if (record.customerId !== share.customerId || record.serviceLocationId !== share.serviceLocationId) return [];
        const recordedAt = date(record.date);
        if (!recordedAt) return [];
        const readings = publicMeasurements(record.readings, share.bodyOfWaterId, 'Reading');
        const dosages = publicMeasurements(record.dosages, share.bodyOfWaterId, 'Dosage');
        if (!readings.length && !dosages.length) return [];
        return [{ date: dateKey(recordedAt, zone), time: formatTime.format(recordedAt), readings, dosages }];
      });

      return { label, days, maxDays, fromDate, throughDate, entries };
    }, { readOnly: true });
  }

  return { manage, read };
}

module.exports = { createPublicPoolHistory };
