const { FieldPath } = require('firebase-admin/firestore');
const { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } = require('./developerApiContract');

const OWNERSHIP_FIELDS = ['mainCompanyId', 'companyId', 'otherCompany'];
const FINISHED = new Set(['finished', 'completed', 'complete', 'done']);
const text = (value, max = 150) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const id = value => typeof value === 'string' && value.length && !value.includes('/') ? value : null;

function date(value) {
  if (value == null || value === '') return null;
  const seconds = value.seconds ?? value._seconds;
  const source = typeof seconds === 'number' ? seconds * 1000 : value;
  const result = typeof value.toDate === 'function' ? value.toDate() :
    (source instanceof Date || typeof source === 'string' || typeof source === 'number' ? new Date(source) : null);
  if (!result) return null;
  return Number.isFinite(result.getTime()) ? result : null;
}

const iso = value => date(value)?.toISOString() ?? null;

function boolean(value, fallback) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  const normalized = text(value).toLowerCase();
  if (['0', 'false', 'no'].includes(normalized)) return false;
  if (['1', 'true', 'yes'].includes(normalized)) return true;
  return fallback;
}

const active = row => boolean(row.isActive, boolean(row.active, true));

function belongsToCompany(row, companyId) {
  if (row.mainCompanyId) return row.mainCompanyId === companyId;
  if (boolean(row.otherCompany, false)) return false;
  return !row.companyId || row.companyId === companyId;
}

function sampleReadings(records) {
  return records.flatMap(record => {
    if (!Array.isArray(record.readings)) return [];
    return record.readings.flatMap(reading => {
      const amount = [reading?.amount, reading?.value]
        .map(value => Number.isFinite(value) ? String(value) : text(value, 50)).find(Boolean);
      if (!amount) return [];
      return [{
        poolId: id(reading.bodyOfWaterId || record.bodyOfWaterId),
        name: text(reading.name || reading.templateName || reading.readingName) || 'Reading',
        amount,
        unit: text(reading.UOM || reading.uom || reading.unit, 40) || null,
      }];
    });
  });
}

async function serviceStop(snapshot, row, company) {
  const fields = ['readings', 'bodyOfWaterId', 'customerId', 'serviceLocationId', ...OWNERSHIP_FIELDS];
  const [copies, canonical] = await Promise.all([
    snapshot.ref.collection('stores').select(...fields).get(),
    company.collection('stopData').where('serviceStopId', '==', snapshot.id).select(...fields).get(),
  ]);
  const records = new Map([...copies.docs, ...canonical.docs].map(doc => [doc.id, doc.data()]));
  const owned = [...records.values()].filter(record =>
    belongsToCompany(record, company.id) &&
    (!record.customerId || record.customerId === row.customerId) &&
    (!record.serviceLocationId || record.serviceLocationId === row.serviceLocationId)
  );
  return {
    id: snapshot.id,
    serviceLocationId: id(row.serviceLocationId),
    serviceDate: iso(row.serviceDate),
    completedAt: (date(row.completedAt) || date(row.finishedAt) || date(row.endTime))?.toISOString() ?? null,
    updatedAt: iso(snapshot.updateTime),
    readings: sampleReadings(owned),
  };
}

const resources = {
  customers: {
    fields: ['firstName', 'lastName', 'customerName', 'displayName', 'name', 'company', 'companyName', 'businessName', 'displayAsCompany', 'active', 'isActive'],
    project: (snapshot, row) => {
      const business = text(row.company || row.companyName || row.businessName);
      const person = [row.firstName, row.lastName].map(value => text(value)).filter(Boolean).join(' ');
      const label = (boolean(row.displayAsCompany, false) && business) ||
        person || text(row.customerName || row.displayName || row.name) || business;
      return { id: snapshot.id, name: label || 'Customer', active: active(row) };
    },
  },
  serviceLocations: {
    fields: ['nickName', 'nickname', 'name', 'customerId', 'address.city', 'address.state', 'address.City', 'address.State', 'city', 'state', 'active', 'isActive'],
    project: (snapshot, row) => ({
      id: snapshot.id, name: text(row.nickName || row.nickname || row.name) || 'Service location',
      customerId: id(row.customerId), city: text(row.address?.city || row.address?.City || row.city) || null,
      state: text(row.address?.state || row.address?.State || row.state) || null, active: active(row),
    }),
  },
  bodiesOfWater: {
    fields: ['name', 'serviceLocationId', 'waterType', 'gallons', 'isActive', 'active'],
    project: (snapshot, row) => {
      const gallons = typeof row.gallons === 'number' ? row.gallons : Number(text(row.gallons) || NaN);
      return {
        id: snapshot.id, name: text(row.name) || 'Pool', serviceLocationId: id(row.serviceLocationId),
        waterType: text(row.waterType) || null, gallons: Number.isFinite(gallons) && gallons >= 0 ? gallons : null, active: active(row),
      };
    },
  },
  equipment: {
    fields: ['name', 'type', 'make', 'model', 'serviceLocationId', 'bodyOfWaterId', 'dateInstalled', 'installedAt', 'isActive', 'active'],
    project: (snapshot, row) => ({
      id: snapshot.id, name: text(row.name) || 'Equipment', type: text(row.type) || null,
      make: text(row.make) || null, model: text(row.model) || null, serviceLocationId: id(row.serviceLocationId),
      bodyOfWaterId: id(row.bodyOfWaterId), installedAt: iso(row.dateInstalled) || iso(row.installedAt), active: active(row),
    }),
  },
  workOrders: {
    fields: ['internalId', 'type', 'operationStatus', 'status', 'customerId', 'serviceLocationId', 'createdAt', 'dateCreated', 'receivedLaborContractId'],
    visible: row => !row.receivedLaborContractId,
    project: (snapshot, row) => ({
      id: snapshot.id, number: text(row.internalId) || null, type: text(row.type) || null,
      status: text(row.operationStatus || row.status) || null, customerId: id(row.customerId),
      serviceLocationId: id(row.serviceLocationId), createdAt: iso(row.createdAt) || iso(row.dateCreated),
    }),
  },
  serviceStops: {
    fields: ['customerId', 'serviceLocationId', 'operationStatus', 'status', 'serviceDate', 'completedAt', 'finishedAt', 'endTime'],
    visible: (row, snapshot, since) => FINISHED.has(text(row.operationStatus || row.status).toLowerCase()) &&
      (!since || snapshot.updateTime?.toMillis() >= since.getTime()),
    project: serviceStop,
  },
};

async function readCompanyPage(company, resourceName, { size, since, after, cursorScope }) {
  const { fields, visible, project } = resources[resourceName];
  const scanLimit = Math.min(MAX_PAGE_SIZE, Math.max(DEFAULT_PAGE_SIZE, size * 2));
  let query = company.collection(resourceName).orderBy(FieldPath.documentId());
  if (after) query = query.startAfter(after);
  const { docs } = await query.select(...OWNERSHIP_FIELDS, ...fields).limit(scanLimit + 1).get();
  const selected = [];
  let index = 0;
  for (; index < Math.min(docs.length, scanLimit) && selected.length < size; index += 1) {
    const snapshot = docs[index];
    const row = snapshot.data();
    if (belongsToCompany(row, company.id) && (!visible || visible(row, snapshot, since))) selected.push([snapshot, row]);
  }
  const nextCursor = index < docs.length
    ? Buffer.from(JSON.stringify([cursorScope, docs[index - 1].id])).toString('base64url')
    : null;
  const data = await Promise.all(selected.map(([snapshot, row]) => project(snapshot, row, company)));
  return { data, nextCursor };
}

module.exports = { date, id, readCompanyPage, text };
