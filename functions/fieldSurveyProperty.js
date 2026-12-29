const { isDeepStrictEqual } = require('node:util');
const { FieldValue } = require('firebase-admin/firestore');

const waterFields = [
  'name', 'gallons', 'material', 'notes', 'shape', 'length', 'depth', 'width', 'lastFilled', 'fieldSurveyProfile', 'isActive',
];
const equipmentFields = [
  'name', 'type', 'customTypeName', 'typeId', 'make', 'makeId', 'model', 'modelId', 'universalEquipmentId', 'manualPdfLink',
  'dateInstalled', 'createdAt', 'status', 'needsService', 'cleanFilterPressure', 'currentPressure', 'lastServiceDate',
  'serviceFrequency', 'serviceFrequencyEvery', 'nextServiceDate', 'notes', 'isActive', 'dateUninstalled', 'fieldSurveyAudit',
  'bodyOfWaterId',
];
const locationFields = ['nickName', 'gateCode', 'notes'];
const contactFields = ['id', 'name', 'phoneNumber', 'email'];
const accessFields = [
  'entry', 'gate', 'lockboxLocation', 'lockboxCode', 'lockbox', 'keyReceived',
  'hoaInstructions', 'hoa', 'parkingInstructions', 'parking', 'petInstructions', 'pets',
];
const stringFields = new Set([
  'nickName', 'gateCode', 'name', 'gallons', 'material', 'notes', 'shape', 'type', 'customTypeName', 'typeId',
  'make', 'makeId', 'model', 'modelId', 'universalEquipmentId', 'manualPdfLink', 'status', 'serviceFrequencyEvery',
  'bodyOfWaterId', 'id', 'phoneNumber', 'email', 'condition', 'recommendReplacement', 'kind', 'count', 'details',
  ...accessFields,
]);
const dateFields = new Set(['lastFilled', 'dateInstalled', 'createdAt', 'lastServiceDate', 'nextServiceDate', 'dateUninstalled']);
const numericFields = new Set(['cleanFilterPressure', 'currentPressure', 'serviceFrequency']);
const booleanFields = new Set(['isActive', 'needsService']);
const documentId = value => typeof value === 'string' && value.length <= 150 && /^[a-z\d][a-z\d_-]*$/i.test(value);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;

class InvalidSurveyDraft extends Error {}

function attributes(value, fields) {
  if (!object(value)) throw new InvalidSurveyDraft('Invalid survey property data.');
  const result = {};
  for (const key of fields) {
    if (value[key] === undefined) continue;
    const field = value[key];
    let valid;
    if (stringFields.has(key)) valid = typeof field === 'string' && field.length <= 20000;
    else if (dateFields.has(key)) valid = field === null || typeof field?.toDate === 'function';
    else if (numericFields.has(key)) valid = field === null || Number.isSafeInteger(field);
    else if (booleanFields.has(key)) valid = typeof field === 'boolean';
    else if (['length', 'depth', 'width'].includes(key)) valid = Array.isArray(field) && field.length <= 16 && field.every(item => typeof item === 'string' && item.length <= 128);
    else valid = object(field);
    if (!valid) throw new InvalidSurveyDraft('Invalid survey property field.');

    if (key === 'fieldSurveyAudit') {
      result[key] = attributes(field, ['condition', 'recommendReplacement']);
    } else if (key === 'fieldSurveyProfile') {
      const profile = attributes(field, ['kind']);
      if (!object(field.features)) throw new InvalidSurveyDraft('Invalid survey water features.');
      profile.features = {};
      for (const name of ['Skimmers', 'Main Drains', 'Water Features', 'Pool Lights']) {
        if (field.features[name] !== undefined) {
          profile.features[name] = attributes(field.features[name], ['count', 'details', 'condition', 'recommendReplacement']);
        }
      }
      result[key] = profile;
    } else {
      result[key] = field;
    }
  }
  return result;
}

function records(rows) {
  if (!Array.isArray(rows)) throw new InvalidSurveyDraft('Invalid survey property records.');
  const indexed = new Map();
  for (const row of rows) {
    if (!object(row) || !documentId(row.id) || indexed.has(row.id)) {
      throw new InvalidSurveyDraft('Invalid survey property record ID.');
    }
    indexed.set(row.id, row);
  }
  return indexed;
}

function changes(before, after, fields) {
  const edited = attributes(after, fields);
  const original = attributes(before || {}, fields);
  const patch = {};
  for (const key of fields) {
    if (isDeepStrictEqual(edited[key], original[key])) continue;
    if (edited[key] !== undefined) patch[key] = edited[key];
    else if (dateFields.has(key) || numericFields.has(key)) patch[key] = null;
    else if (key === 'customTypeName') patch[key] = '';
  }
  return patch;
}

function newSurveyPhotos(before, after, context) {
  if (after === undefined) return [];
  if (!Array.isArray(after)) throw new InvalidSurveyDraft('Invalid survey photos.');
  const previous = new Set((Array.isArray(before) ? before : []).map(photo => photo?.id));
  const accepted = [];
  for (const photo of after) {
    if (previous.has(photo?.id)) continue;
    if (!object(photo) || !documentId(photo.id) || typeof photo.description !== 'string' || photo.description.length > 1024 ||
        typeof photo.imageURL !== 'string' || photo.imageURL.length > 2048) throw new InvalidSurveyDraft('Invalid survey photo.');

    let path;
    let url;
    try {
      url = new URL(photo.imageURL);
      path = decodeURIComponent(url.pathname.split('/o/')[1] || '');
    } catch {
      throw new InvalidSurveyDraft('Invalid survey photo reference.');
    }
    if (url.origin !== 'https://firebasestorage.googleapis.com' ||
        (context.bucket && !url.pathname.startsWith('/v0/b/' + context.bucket + '/o/')) ||
        path !== `companies/${context.companyId}/serviceStops/${context.stopId}/survey/${photo.id}.jpeg`) {
      throw new InvalidSurveyDraft('Survey photos must belong to this visit.');
    }
    previous.add(photo.id);
    accepted.push({ id: photo.id, description: photo.description, imageURL: photo.imageURL });
  }
  return accepted;
}

function applyPhotos(patch, original, draft, saved, context) {
  const photos = newSurveyPhotos(original?.photoUrls, draft.photoUrls, context);
  if (!photos.length) return;
  const existing = Array.isArray(saved?.photoUrls) ? saved.photoUrls : [];
  const known = new Set(existing.map(photo => photo?.id));
  const added = photos.filter(photo => !known.has(photo.id));
  if (added.length) patch.photoUrls = existing.concat(added);
}

const finished = stop => ['finished', 'complete', 'completed', 'done'].includes(
  String(stop.operationStatus || stop.status || '').trim().toLowerCase()
);

function createFieldSurveyPublisher(db, { isSurveyStop, bucket } = {}) {
  return async function publishFieldSurvey(stopRef, expectedRevision) {
    return db.runTransaction(async transaction => {
      const stopSnapshot = await transaction.get(stopRef);
      if (!stopSnapshot.exists) return null;
      const stop = stopSnapshot.data();
      const revision = stop.fieldSurvey?.propertyDraftRevision;
      if (!documentId(revision) || !isSurveyStop(stop) || !finished(stop) || !(stop.startTime || stop.startedAt)) return null;
      if (expectedRevision && expectedRevision !== revision) return null;
      const draftRef = stopRef.collection('fieldSurveyDraft').doc('property');
      const draft = (await transaction.get(draftRef)).data();
      if (!draft || draft.revision !== revision) return null;
      if (draft.publishedRevision === draft.revision) return { status: 'published' };

      const company = stopRef.parent.parent;
      const context = { companyId: company.id, stopId: stopRef.id, bucket };
      try {
        const writes = await planWrites(transaction, company, stop, draft, context);
        for (const { ref, patch, create } of writes) {
          if (create) transaction.create(ref, patch);
          else transaction.update(ref, patch);
        }
        transaction.update(draftRef, {
          publishedRevision: draft.revision,
          publicationError: FieldValue.delete(),
        });
        return { status: 'published', recordsUpdated: writes.length };
      } catch (error) {
        if (!(error instanceof InvalidSurveyDraft)) throw error;
        if (draft.publicationError !== error.message) {
          transaction.update(draftRef, { publicationError: error.message });
        }
        return { status: 'error', message: error.message };
      }
    });
  };
}

async function planWrites(transaction, company, stop, draft, context) {
  if (!documentId(stop.serviceLocationId) || !documentId(stop.customerId) || !object(draft.current) || !object(draft.original)) {
    throw new InvalidSurveyDraft('The survey is missing its property or customer.');
  }
  if (draft.customerId !== stop.customerId || draft.serviceLocationId !== stop.serviceLocationId) {
    throw new InvalidSurveyDraft('The survey was started for a different service location.');
  }

  const locationRef = company.collection('serviceLocations').doc(stop.serviceLocationId);
  const water = company.collection('bodiesOfWater');
  const equipment = company.collection('equipment');
  const desiredWater = records(draft.current.bodiesOfWater);
  const originalWater = records(draft.original.bodiesOfWater);
  const desiredEquipment = records(draft.current.equipment);
  const originalEquipment = records(draft.original.equipment);
  // The location and publication receipt may each use a write in the same transaction.
  if (desiredWater.size + desiredEquipment.size > 498) {
    throw new InvalidSurveyDraft('Too many survey records to publish in one transaction.');
  }
  const referencedWaterIds = [...desiredEquipment.values()].map(row => row.bodyOfWaterId).filter(documentId);
  const waterIds = new Set([...desiredWater.keys(), ...referencedWaterIds]);
  const snapshots = await transaction.getAll(locationRef, ...[...waterIds].map(id => water.doc(id)),
    ...[...desiredEquipment.keys()].map(id => equipment.doc(id)));
  const saved = new Map(snapshots.map(snapshot => [snapshot.ref.path, snapshot.data()]));
  const location = saved.get(locationRef.path);
  if (!location || location.customerId !== stop.customerId) {
    throw new InvalidSurveyDraft('The survey location does not match the customer on the stop.');
  }

  const writes = [];
  const locationPatch = changes(draft.original, draft.current, locationFields);
  const originalAccess = attributes(draft.original.access, accessFields);
  const currentAccess = attributes(draft.current.access, accessFields);
  if (!isDeepStrictEqual(originalAccess, currentAccess)) locationPatch.fieldSurveyAccess = currentAccess;
  const contactPatch = changes(draft.original.contact, draft.current.contact, contactFields);
  for (const [key, value] of Object.entries(contactPatch)) {
    locationPatch[`mainContact.${key}`] = value;
  }
  applyPhotos(locationPatch, draft.original, draft.current, location, context);
  if (Object.keys(locationPatch).length) writes.push({ ref: locationRef, patch: locationPatch });

  function belongsToLocation(row) {
    return row && row.serviceLocationId === stop.serviceLocationId && row.customerId === stop.customerId;
  }

  function planRecords(collection, desired, original, fields, isEquipment) {
    for (const [id, row] of desired) {
      const ref = collection.doc(id);
      const stored = saved.get(ref.path);
      const before = original.get(id);
      const patch = changes(before, row, fields);
      applyPhotos(patch, before, row, stored, context);
      if (!Object.keys(patch).length) continue;
      if ((stored && (!belongsToLocation(stored) || !before)) || (!stored && before)) {
        throw new InvalidSurveyDraft('A surveyed pool or equipment record changed location or no longer exists.');
      }
      if (isEquipment && patch.bodyOfWaterId !== undefined && patch.bodyOfWaterId !== '') {
        const bodyId = patch.bodyOfWaterId;
        if (!documentId(bodyId) || (!belongsToLocation(saved.get(water.doc(bodyId).path)) &&
            (!desiredWater.has(bodyId) || originalWater.has(bodyId)))) {
          throw new InvalidSurveyDraft('A surveyed equipment item refers to a pool outside this location.');
        }
      }
      if (!stored) {
        if (!patch.name || (isEquipment && !patch.type)) throw new InvalidSurveyDraft('A new survey record needs a name and, for equipment, a type.');
        Object.assign(patch, { id, customerId: stop.customerId, serviceLocationId: stop.serviceLocationId });
        if (isEquipment) patch.customerName = stop.customerName || '';
      }
      writes.push({ ref, patch, create: !stored });
    }
  }

  planRecords(water, desiredWater, originalWater, waterFields, false);
  planRecords(equipment, desiredEquipment, originalEquipment, equipmentFields, true);
  return writes;
}

module.exports = { createFieldSurveyPublisher };

