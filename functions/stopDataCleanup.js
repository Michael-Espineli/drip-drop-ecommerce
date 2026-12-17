const { companyActor, can, documentId, fail, key } = require('./companyActor');
const { HttpsError } = require('./appErrors');
const { hash } = require('./billingMath');
const { date, dateKey, timeZone } = require('./routeState');
const { canAccessCustomerArea } = require('./customerAreaAccess');

const MURDOCK_COMPANY_ID = 'com_b0a2fcda-6eb8-4024-8703-23aa6c53f78e';
const MAX_REMOVALS = 50;
const FIELDS = ['readings', 'dosages'];
const REQUIRED_PERMISSIONS = ['840', '10', '40', '50', '240', '244'];
const UNIT_ALIASES = {
  pound: 'lb', pounds: 'lb', lbs: 'lb',
  gallon: 'gal', gallons: 'gal', gals: 'gal',
  ounce: 'oz', ounces: 'oz',
  'fluid ounce': 'fl oz', 'fluid ounces': 'fl oz', floz: 'fl oz',
  quart: 'qt', quarts: 'qt', qts: 'qt',
};

const clean = value => typeof value === 'string' ? value.trim() : '';
const normalized = value => clean(value).replace(/\s+/g, ' ').toLowerCase();
const snapshotsById = snapshots => new Map(snapshots.flatMap(({ docs }) => docs.map(doc => [doc.id, doc])));
const importedFromSkimmer = (id, data) => id.startsWith('com_sd_skimmer_')
  || [data.migrationSource?.provider, data.importedFrom, data.imported].some(value =>
    ['skimmer', 'fromskimmer'].includes(key(value)));

const hasReportDate = value => typeof value === 'number'
  ? Number.isFinite(value) && value > 0 && value < 2958466 : Boolean(date(value || null));

function identifyItem(item, field, bodyId, index) {
  if (!item || (item.bodyOfWaterId && item.bodyOfWaterId !== bodyId)) return [];
  const name = clean(item.name || item.templateName || item.readingName || item.dosageName);
  const rawAmount = item.amount ?? item.value ?? item.quantity;
  const amount = typeof rawAmount === 'number' ? String(rawAmount) : clean(rawAmount);
  const unit = clean(item.UOM || item.uom || item.unit);
  const normalizedUnit = normalized(unit).replace(/\./g, '');
  const templateIds = [item.templateId, item.universalTemplateId].map(clean).filter(Boolean);
  if (!amount || (!name && !templateIds.length) || (field === 'dosages' && !unit)) return [];
  const numeric = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?$/i.test(amount) && Number.isFinite(Number(amount));
  return [{
    index, name, amount, unit, templateIds,
    normalizedAmount: numeric ? String(Number(amount)) : normalized(amount),
    normalizedUnit: Object.hasOwn(UNIT_ALIASES, normalizedUnit) ? UNIT_ALIASES[normalizedUnit] : normalizedUnit,
  }];
}

function matchingItems(left, right) {
  if (left.normalizedUnit !== right.normalizedUnit || left.normalizedAmount !== right.normalizedAmount) return false;
  if (left.templateIds.length && right.templateIds.length) return left.templateIds.some(id => right.templateIds.includes(id));
  return Boolean(left.name && normalized(left.name) === normalized(right.name));
}

function findMatches(target, keepers, field) {
  const used = new Set();
  const matches = new Map();
  for (const item of target.items[field]) {
    const index = keepers.findIndex((keeper, index) => !used.has(index) && matchingItems(item, keeper.item));
    if (index === -1) continue;
    used.add(index);
    matches.set(item.index, { ...keepers[index], removedItem: item });
  }
  return matches;
}

function recordForCleanup(snapshot, { location, stops, zone }) {
  const data = snapshot.data();
  const imported = importedFromSkimmer(snapshot.id, data);
  const stop = stops.get(data.serviceStopId)?.data();
  const bodyId = clean(data.bodyOfWaterId);
  const customerId = clean(data.customerId || stop?.customerId);
  if (!bodyId || !customerId || (location.data().customerId && location.data().customerId !== customerId)) return null;
  if (data.serviceLocationId && data.serviceLocationId !== location.id) return null;

  // The importer uses a fallback date when the report lacks a valid start time.
  // Only standalone imports with a known visit timestamp are eligible for removal.
  const source = data.migrationSource;
  if (imported && (data.serviceStopId || data.serviceLocationId !== location.id ||
      (source && Object.hasOwn(source, 'sourceStartTime') && !hasReportDate(source.sourceStartTime)))) return null;
  if (!imported && (!stop || (stop.customerId && stop.customerId !== customerId) ||
      ['skipped', 'cancelled', 'canceled'].includes(key(stop.operationStatus || stop.status)))) return null;
  const scheduled = imported ? data.date : stop.serviceDate || stop.date || data.date;
  const visitDate = date(scheduled);
  if (!visitDate) return null;
  const day = typeof scheduled === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(scheduled) ? scheduled : dateKey(visitDate, zone);
  const items = Object.fromEntries(FIELDS.map(field => [field, Array.isArray(data[field])
    ? data[field].flatMap((item, index) => identifyItem(item, field, bodyId, index)) : []]));
  return {
    snapshot, data, bodyId, imported, day, items,
    key: JSON.stringify([customerId, bodyId, day]),
    start: visitDate.toISOString(),
    displayTime: imported ? visitDate.toISOString() : date(stop.startTime || stop.startedAt)?.toISOString() || null,
  };
}

function planCleanup(snapshots, scope) {
  const days = new Map();
  for (const snapshot of snapshots.values()) {
    const record = recordForCleanup(snapshot, scope);
    if (!record) continue;
    if (!days.has(record.key)) days.set(record.key, { native: [], imports: new Map() });
    const group = days.get(record.key);
    if (!record.imported) {
      group.native.push(record);
      continue;
    }
    if (!group.imports.has(record.start)) group.imports.set(record.start, []);
    group.imports.get(record.start).push(record);
  }

  const candidates = [];
  for (const { native, imports } of days.values()) {
    // Avoid inferring which visits correspond when the same pool has multiple visits that day.
    const nativeRecord = native.length === 1 && imports.size === 1 ? native[0] : null;
    for (const records of imports.values()) {
      records.sort((a, b) => a.snapshot.id.localeCompare(b.snapshot.id));
      const firstImport = records[0];
      const retainedImportItems = {};
      for (const target of records) {
        const matches = {};
        const replacement = {};
        for (const field of FIELDS) {
          const keepers = (nativeRecord?.items[field] || []).map(item => ({ record: nativeRecord, item }));
          matches[field] = findMatches(target, [...keepers, ...(retainedImportItems[field] || [])], field);
          if (target === firstImport) {
            retainedImportItems[field] = target.items[field].filter(item => !matches[field].has(item.index))
              .map(item => ({ record: firstImport, item }));
          }
          if (matches[field].size) {
            replacement[field] = target.data[field].filter((_, index) => !matches[field].has(index));
          }
        }
        if (!Object.keys(replacement).length) continue;
        const display = Object.fromEntries(FIELDS.map(field => [field, [...matches[field].values()].map(
          ({ record, removedItem }) => ({
            name: removedItem.name || (field === 'readings' ? 'Reading' : 'Dosage'),
            amount: removedItem.amount,
            unit: removedItem.unit,
            keptSource: record.imported ? 'Skimmer' : 'Drip Drop',
            keptTime: record.displayTime,
          })
        )]));
        const token = hash([
          target.snapshot.id, target.snapshot.updateTime, target.day, target.start,
          ...FIELDS.map(field => [target.data[field], [...matches[field]].map(([index, { record, item }]) =>
            [index, record.snapshot.id, record.snapshot.updateTime, record.displayTime, item])]),
        ]);
        candidates.push({
          ref: target.snapshot.ref,
          replacement,
          preview: {
            token, day: target.day, importedTime: target.displayTime,
            bodyName: scope.bodies.get(target.bodyId)?.data()?.name
              || target.data.bodyOfWaterName || 'Pool or spa',
            fileName: clean(target.data.migrationSource?.fileName),
            ...display,
          },
        });
      }
    }
  }
  return candidates.sort((a, b) => b.preview.importedTime.localeCompare(a.preview.importedTime)
    || a.ref.id.localeCompare(b.ref.id));
}

async function readLocations(get, company, canAccessCustomer) {
  const [locations, customers] = await Promise.all([
    get(company.collection('serviceLocations')), get(company.collection('customers')),
  ]);
  const byId = snapshotsById([customers]);
  return locations.docs.flatMap(doc => {
    const location = doc.data();
    const customer = byId.get(location.customerId)?.data();
    if (!canAccessCustomer(customer)) return [];
    const customerDetails = customer || {};
    const customerName = location.customerName || customerDetails.fullName
      || [customerDetails.firstName, customerDetails.lastName].filter(Boolean).join(' ')
      || customerDetails.name || customerDetails.companyName;
    const address = typeof location.address === 'string' ? location.address
      : [location.address?.streetAddress, location.address?.city].filter(Boolean).join(', ');
    const label = [...new Set([customerName, location.nickName || location.name, address || location.streetAddress].filter(Boolean))]
      .join(' · ') || 'Service location';
    return [{ id: doc.id, label }];
  }).sort((a, b) => a.label.localeCompare(b.label));
}

async function readLocationHistory(get, company, locationId, zone, canAccessCustomer) {
  const location = await get(company.collection('serviceLocations').doc(locationId));
  if (!location.exists) fail('not-found', 'This service location could not be found.');
  const customerId = clean(location.data().customerId);
  const customer = customerId ? (await get(company.collection('customers').doc(customerId))).data() : undefined;
  if (!canAccessCustomer(customer)) fail('permission-denied', 'This service location is outside your customer access.');
  const records = company.collection('stopData');
  const [locationRecords, stopSnapshots, bodySnapshots] = await Promise.all([
    get(records.where('serviceLocationId', '==', locationId)),
    get(company.collection('serviceStops').where('serviceLocationId', '==', locationId)),
    get(company.collection('bodiesOfWater').where('serviceLocationId', '==', locationId)),
  ]);
  const ids = [...new Set([
    ...bodySnapshots.docs.map(doc => doc.id),
    ...locationRecords.docs.map(doc => clean(doc.data().bodyOfWaterId)).filter(Boolean),
  ])];
  // Older native records can omit the location and customer. Resolve them through
  // the actual Drip Drop service stop before comparing them to imported history.
  const bodyQueries = [];
  for (let start = 0; start < ids.length; start += 30) {
    bodyQueries.push(get(records.where('bodyOfWaterId', 'in', ids.slice(start, start + 30))));
  }
  const snapshots = snapshotsById([locationRecords, ...await Promise.all(bodyQueries)]);
  return planCleanup(snapshots, {
    location, zone, stops: snapshotsById([stopSnapshots]), bodies: snapshotsById([bodySnapshots]),
  });
}

function createStopDataCleanup(db) {
  return async request => {
    const { companyId, action, tokens } = request.data || {};
    if (!request.auth?.uid) fail('unauthenticated', 'Sign in first.');
    if (companyId !== MURDOCK_COMPANY_ID) fail('permission-denied', 'This cleanup is available for Murdock Pool Service.');
    if (!['locations', 'preview', 'remove'].includes(action)) fail('invalid-argument', 'Choose a cleanup action.');
    const locationId = action === 'locations' ? null : documentId(request.data?.locationId, 'Service location');
    if (action === 'remove' && (!Array.isArray(tokens) || !tokens.length || tokens.length > MAX_REMOVALS ||
      tokens.some(token => typeof token !== 'string' || !/^[a-f0-9]{40}$/.test(token)) ||
      new Set(tokens).size !== tokens.length)) fail('invalid-argument', `Select up to ${MAX_REMOVALS} previewed records.`);

    return db.runTransaction(async tx => {
      const actor = await companyActor(db, tx, companyId, request.auth.uid, request.auth.token, {
        allowPlatformAdmin: false, includeAccessDetails: true,
      });
      const missingPermission = REQUIRED_PERMISSIONS.find(permission => !can(actor, permission));
      if (missingPermission) {
        throw new HttpsError('permission-denied', 'Your role cannot clean up stop data.', { permissionId: missingPermission });
      }
      const company = db.collection('companies').doc(companyId);
      const get = ref => tx.get(ref);
      const restrictByRegion = (await get(db.collection('featureFlags').doc('feature_flag_014'))).data()?.enabled === true;
      const canAccessCustomer = customer => !restrictByRegion ||
        Boolean(customer && canAccessCustomerArea(customer, actor));
      if (action === 'locations') return { locations: await readLocations(get, company, canAccessCustomer) };

      const zone = timeZone(actor.company, 'America/Los_Angeles');
      const candidates = await readLocationHistory(get, company, locationId, zone, canAccessCustomer);
      if (action === 'preview') return { timeZone: zone, maxRemovals: MAX_REMOVALS, candidates: candidates.map(item => item.preview) };

      const byToken = new Map(candidates.map(candidate => [candidate.preview.token, candidate]));
      const selected = tokens.map(token => byToken.get(token));
      if (selected.some(item => !item)) fail('failed-precondition', 'Stop data changed. Preview the duplicates again before removing them.');
      const removed = { readings: 0, dosages: 0 };
      for (const { ref, replacement, preview } of selected) {
        tx.update(ref, replacement);
        for (const field of FIELDS) removed[field] += preview[field].length;
      }
      return removed;
    }, action === 'remove' ? undefined : { readOnly: true });
  };
}

module.exports = { createStopDataCleanup };
