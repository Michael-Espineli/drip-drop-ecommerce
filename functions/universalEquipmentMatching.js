const { randomUUID } = require('node:crypto');
const { FieldValue } = require('firebase-admin/firestore');
const { can, companyActor, documentId, fail } = require('./companyActor');
const { hasPlatformAdminAccess } = require('./platformAccess');

const READY = 'Catalog Ready';
const ACCEPTED = 'Reconciled';
const DECLINED = 'Declined';
const LEGACY_OFFER_ID = 'legacy';
const DECLINE_REASONS = new Set(['wrong_equipment', 'keep_custom']);
const clean = value => String(value ?? '').trim();

function equipmentIdentity(equipment) {
  return {
    type: clean(equipment.type || equipment.category),
    typeId: clean(equipment.typeId),
    make: clean(equipment.make),
    makeId: clean(equipment.makeId),
    model: clean(equipment.model),
    modelId: clean(equipment.universalEquipmentId || equipment.modelId),
  };
}

function snapshotEquipment(equipment) {
  return {
    ...equipmentIdentity(equipment),
    name: clean(equipment.name || equipment.equipmentName),
    manualPdfLink: clean(equipment.manualPdfLink),
  };
}

function catalogSnapshot(doc) {
  if (!doc.exists) fail('failed-precondition', 'This catalog model is no longer available. Ask the admin to choose another match.');
  const model = doc.data();
  return snapshotEquipment({
    ...model,
    model: model.model || model.name,
    universalEquipmentId: doc.id,
  });
}

function sameFields(left, right, fields = Object.keys(left)) {
  return fields.every(field => left[field] === right[field]);
}

function existingOffer(suggestion) {
  if (suggestion.catalogOffer) return suggestion.catalogOffer;
  if (suggestion.status !== READY || !suggestion.reconciledUniversalEquipmentId) return null;

  return {
    id: LEGACY_OFFER_ID,
    original: snapshotEquipment(suggestion),
    match: snapshotEquipment({
      type: suggestion.reconciledType || suggestion.type,
      typeId: suggestion.reconciledTypeId || suggestion.typeId,
      make: suggestion.reconciledMake || suggestion.make,
      makeId: suggestion.reconciledMakeId || suggestion.makeId,
      model: suggestion.reconciledModel || suggestion.model,
      modelId: suggestion.reconciledUniversalEquipmentId,
      manualPdfLink: suggestion.reconciledManualPdfLink,
    }),
  };
}

function alertRefFor(companyRef, suggestionId) {
  return companyRef.collection('alerts').doc(`equipment_catalog_match_${suggestionId}`);
}

function matchAlert({ alertRef, suggestionRef, companyId, offer, userId, now }) {
  const route = `/company/equipment/universal-suggestions?suggestion=${encodeURIComponent(suggestionRef.id)}`;
  const title = 'Equipment catalog match ready for review';
  const message = `Review the proposed catalog match for ${offer.original.name || 'your custom equipment'}.`;
  return {
    id: alertRef.id,
    companyId,
    recipientCompanyId: companyId,
    title,
    name: title,
    message,
    description: message,
    severity: 'info',
    status: 'unread',
    read: false,
    type: 'equipment_catalog_match',
    source: 'universalEquipmentSuggestions',
    sourceId: suggestionRef.id,
    category: 'equipment',
    route,
    targetScope: 'team',
    deliveryTargets: ['web'],
    channels: { dashboard: true, ios: false, push: false },
    createdByUserId: userId,
    createdAt: now,
    date: now,
    updatedAt: now,
  };
}

function copyNewParts(transaction, equipmentRef, catalogParts, existingParts, match, now) {
  const seenIds = new Set();
  const seenSkus = new Set();
  const seenNames = new Set();
  const remember = part => {
    if (part.universalPartId) seenIds.add(part.universalPartId);
    if (part.sku) seenSkus.add(clean(part.sku).toLowerCase());
    if (part.name) seenNames.add(clean(part.name).toLowerCase());
  };
  existingParts.docs.forEach(doc => remember(doc.data()));

  let copied = 0;
  for (const doc of catalogParts.docs) {
    const part = doc.data();
    const universalPartId = clean(part.id) || doc.id;
    const sku = clean(part.sku);
    const name = clean(part.name);
    if (seenIds.has(universalPartId) || seenSkus.has(sku.toLowerCase()) ||
        (!sku && seenNames.has(name.toLowerCase()))) continue;

    const ref = equipmentRef.collection('parts').doc(`com_equ_par_${randomUUID()}`);
    const data = {
      id: ref.id,
      name,
      sku,
      make: clean(part.make) || match.make,
      model: clean(part.model) || match.model,
      manualPdfLink: clean(part.manualPdfLink),
      universalPartId,
      universalEquipmentId: match.modelId,
      createdAt: now,
    };
    transaction.create(ref, data);
    remember(data);
    copied += 1;
  }
  return copied;
}

function createUniversalEquipmentMatching(db) {
  const suggestions = db.collection('universalEquipmentSuggestions');
  const catalog = db.collection('universal').doc('equipment').collection('equipment');

  async function sendMatch({ auth, data = {} }) {
    if (!auth?.uid) fail('unauthenticated', 'Sign in to send equipment matches.');
    if (!(await hasPlatformAdminAccess(auth.uid, auth.token || {}, db))) fail('permission-denied', 'Only Drip Drop admins can send catalog matches.');
    const suggestionRef = suggestions.doc(documentId(data.suggestionId, 'Suggestion'));
    const catalogRef = catalog.doc(documentId(data.catalogEquipmentId, 'Catalog equipment'));
    const offerId = randomUUID();

    return db.runTransaction(async transaction => {
      const [suggestionDoc, catalogDoc] = await Promise.all([
        transaction.get(suggestionRef),
        transaction.get(catalogRef),
      ]);
      if (!suggestionDoc.exists) fail('not-found', 'This equipment submission no longer exists.');
      const suggestion = suggestionDoc.data();
      const companyId = documentId(suggestion.companyId, 'Company');
      const companyRef = db.collection('companies').doc(companyId);
      const equipmentRef = companyRef.collection('equipment').doc(documentId(suggestion.equipmentId, 'Equipment'));
      const equipmentDoc = await transaction.get(equipmentRef);
      if (!equipmentDoc.exists) fail('failed-precondition', 'The company equipment no longer exists.');
      const original = snapshotEquipment(equipmentDoc.data());
      if (original.modelId) fail('failed-precondition', 'The company equipment already has a catalog link.');
      const match = catalogSnapshot(catalogDoc);
      if (!match.typeId || !match.makeId || !match.model) {
        fail('failed-precondition', 'Add a category, make, and model to this catalog entry before sending it.');
      }
      const previous = suggestion.catalogOffer;
      if (suggestion.status === READY && previous &&
          sameFields(original, previous.original) && sameFields(match, previous.match)) {
        return { offerId: previous.id, alreadySent: true };
      }

      const offer = { id: offerId, original, match };
      const now = FieldValue.serverTimestamp();
      const alertRef = alertRefFor(companyRef, suggestionRef.id);
      transaction.update(suggestionRef, {
        status: READY,
        catalogOffer: offer,
        catalogReadyAt: now,
        catalogReadyByUserId: auth.uid,
        catalogResponse: FieldValue.delete(),
        updatedAt: now,
      });
      transaction.set(alertRef, matchAlert({ alertRef, suggestionRef, companyId, offer, userId: auth.uid, now }));
      return { offerId, alreadySent: false };
    });
  }

  async function respondToMatch({ auth, data = {} }) {
    if (!auth?.uid) fail('unauthenticated', 'Sign in to review equipment matches.');
    const suggestionRef = suggestions.doc(documentId(data.suggestionId, 'Suggestion'));
    const companyId = documentId(data.companyId, 'Company');
    const offerId = documentId(data.offerId, 'Offer');
    const { decision } = data;
    const reason = decision === 'no' ? clean(data.reason) : '';
    if (!(decision === 'yes' || (decision === 'no' && DECLINE_REASONS.has(reason)))) {
      fail('invalid-argument', 'Choose Yes, or choose No and select a reason.');
    }
    const companyRef = db.collection('companies').doc(companyId);

    return db.runTransaction(async transaction => {
      const actor = await companyActor(db, transaction, companyId, auth.uid, auth.token, { allowPlatformAdmin: false });
      if (!can(actor, '64')) {
        fail('permission-denied', 'Your role cannot review equipment matches for this company.');
      }
      const suggestionDoc = await transaction.get(suggestionRef);
      const suggestion = suggestionDoc.data();
      if (!suggestion || suggestion.companyId !== companyId) fail('not-found', 'Equipment match not found for this company.');
      const offer = existingOffer(suggestion);
      if (offer?.id !== offerId) fail('failed-precondition', 'This offer changed. Open the latest match before responding.');
      if (suggestion.status !== READY) {
        if (suggestion.catalogResponse?.decision === decision && suggestion.catalogResponse?.reason === reason) {
          return { status: suggestion.status, partsCopied: suggestion.partsCopied || 0 };
        }
        fail('failed-precondition', 'This offer already has a response.');
      }

      const alert = offerId !== LEGACY_OFFER_ID
        ? await transaction.get(alertRefFor(companyRef, suggestionRef.id))
        : null;
      const now = FieldValue.serverTimestamp();
      const status = decision === 'yes' ? ACCEPTED : DECLINED;
      const response = { decision, reason, respondedAt: now, respondedByUserId: auth.uid };
      const updates = { status, catalogOffer: offer, catalogResponse: response, updatedAt: now };
      let partsCopied = 0;

      if (decision === 'yes') {
        const equipmentRef = companyRef.collection('equipment').doc(documentId(suggestion.equipmentId, 'Equipment'));
        const catalogRef = catalog.doc(documentId(offer.match.modelId, 'Catalog equipment'));
        const [equipmentDoc, catalogDoc, catalogParts, existingParts] = await Promise.all([
          transaction.get(equipmentRef),
          transaction.get(catalogRef),
          transaction.get(catalogRef.collection('parts')),
          transaction.get(equipmentRef.collection('parts')),
        ]);
        const equipment = equipmentDoc.data();
        if (!equipment || !sameFields(equipmentIdentity(equipment), offer.original)) {
          fail('failed-precondition', 'Your equipment changed after this match was proposed. Ask the admin to send a new offer.');
        }
        const match = catalogSnapshot(catalogDoc);
        const matchFields = offerId === LEGACY_OFFER_ID ? Object.keys(match).filter(key => key !== 'name') : Object.keys(match);
        if (!sameFields(match, offer.match, matchFields)) {
          fail('failed-precondition', 'The catalog model changed after this match was proposed. Ask the admin to send a new offer.');
        }
        const { type, typeId, make, makeId, model, modelId, manualPdfLink } = match;
        transaction.update(equipmentRef, {
          type, category: type, typeId, make, makeId, model, modelId,
          universalEquipmentId: modelId,
          manualPdfLink: manualPdfLink || clean(equipment.manualPdfLink),
          catalogReconciledAt: now,
          catalogReconciledByUserId: auth.uid,
          updatedAt: now,
        });
        partsCopied = copyNewParts(transaction, equipmentRef, catalogParts, existingParts, match, now);
        Object.assign(updates, {
          reconciledAt: now,
          reconciledByUserId: auth.uid,
          reconciledByEmail: clean(auth.token?.email),
          reconciledEquipmentId: equipmentRef.id,
          reconciledUniversalEquipmentId: modelId,
          reconciledType: type,
          reconciledTypeId: typeId,
          reconciledMake: make,
          reconciledMakeId: makeId,
          reconciledModel: model,
          reconciledModelId: modelId,
          reconciledManualPdfLink: manualPdfLink,
          partsCopied,
        });
      } else {
        updates.lastCatalogDecline = { ...response, catalogEquipmentId: offer.match.modelId };
      }

      transaction.update(suggestionRef, updates);
      if (alert?.exists) {
        transaction.update(alert.ref, {
          status: 'archived', read: true, readAt: now, archivedAt: now, updatedAt: now,
        });
      }
      return { status, partsCopied };
    });
  }

  return { sendMatch, respondToMatch };
}

module.exports = { createUniversalEquipmentMatching };
