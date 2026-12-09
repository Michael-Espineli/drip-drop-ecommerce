const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const { after, test } = require('node:test');
const admin = require('firebase-admin');
const { transformFileSync } = require('@babel/core');
const { initializeApp, deleteApp } = require('firebase/app');
const { connectFirestoreEmulator, doc, getFirestore, setDoc, terminate, updateDoc, writeBatch } = require('firebase/firestore');
const { createUniversalEquipmentMatching } = require('./universalEquipmentMatching');

const projectId = 'demo-drip-drop-equipment-matching';
const enabled = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
const app = enabled ? admin.initializeApp({ projectId }, 'equipment-matching-test') : null;
const db = app?.firestore();
const clients = [];
const matching = db && createUniversalEquipmentMatching(db);
const platform = { uid: 'platform', token: { admin: true } };
const owner = { uid: 'owner' };
const original = {
  name: 'My equipment', type: 'Pump', typeId: 'pump', make: 'Entered make', makeId: '',
  model: 'Entered model', modelId: '', universalEquipmentId: '', notes: 'Keep my equipment notes.',
};
const catalog = db?.doc('universal/equipment');
const official = {
  name: 'Manufacturer model', type: 'Pump', typeId: 'pump', make: 'Manufacturer',
  makeId: 'maker', model: 'Catalog model', manualPdfLink: 'https://example.test/manual.pdf',
};

function client(uid) {
  const app = initializeApp({ projectId, apiKey: 'emulator-only' }, `${uid}-${clients.length}`);
  const db = getFirestore(app);
  const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
  connectFirestoreEmulator(db, host, Number(port), { mockUserToken: { sub: uid, user_id: uid } });
  clients.push({ app, db });
  return db;
}

function loadWebQueue() {
  const filename = path.resolve(__dirname, '../src/utils/universalEquipmentSuggestions.js');
  const js = transformFileSync(filename, { configFile: false, babelrc: false, plugins: ['@babel/plugin-transform-modules-commonjs'] });
  const script = new Module(filename, module);
  script.filename = filename;
  script.paths = module.paths;
  script._compile(js.code, filename);
  return script.exports.queueUniversalEquipmentSuggestion;
}

async function fixture(id, { seedEquipment = true, seedSuggestion = true } = {}) {
  const company = db.doc(`companies/${id}`);
  const equipment = company.collection('equipment').doc(id);
  const model = catalog.collection('equipment').doc(id);
  const suggestion = db.doc(`universalEquipmentSuggestions/unv_equ_sug_${id}`);
  const alert = company.collection('alerts').doc(`equipment_catalog_match_${suggestion.id}`);
  const originalValue = { ...original, id };
  const batch = db.batch()
    .set(company, { ownerId: owner.uid })
    .set(model, official);
  if (seedEquipment) batch.set(equipment, originalValue);
  if (seedSuggestion) batch.set(suggestion, { ...originalValue, id: suggestion.id, equipmentId: id, companyId: company.id, status: 'New' });
  await batch.commit();

  return {
    company, equipment, model, suggestion, alert, originalValue,
    send: (auth = platform, catalogEquipmentId = model.id) =>
      matching.sendMatch({ auth, data: { suggestionId: suggestion.id, catalogEquipmentId } }),
    respond: (offerId, decision, reason, auth = owner, companyId = company.id) =>
      matching.respondToMatch({ auth, data: { companyId, suggestionId: suggestion.id, offerId, decision, reason } }),
  };
}

after(async () => {
  for (const { app, db } of clients) {
    await terminate(db);
    await deleteApp(app);
  }
  if (app) await app.delete();
});

test('the web equipment form can save its first custom suggestion in the same batch', { skip: !enabled }, async () => {
  const f = await fixture('first-web', { seedEquipment: false, seedSuggestion: false });
  const member = client('first-web-creator');
  await Promise.all([
    db.doc('users/first-web-creator/userAccess/first-web').set({ roleId: 'equipment-creator', status: 'Active' }),
    f.company.collection('roles').doc('equipment-creator').set({ name: 'Custom', permissionIdList: ['62'] }),
  ]);

  const batch = writeBatch(member);
  batch.set(doc(member, f.equipment.path), f.originalValue);
  await loadWebQueue()({
    db: member, batch, companyId: f.company.id, equipment: f.originalValue, user: { uid: 'first-web-creator' },
  });
  await batch.commit();
  assert.equal((await f.equipment.get()).data().modelId, '');
  const suggestion = (await f.suggestion.get()).data();
  assert.equal(suggestion.status, 'New');
  assert.equal(suggestion.model, original.model);
});

test('the web queue can submit an existing custom item and retain queue fields after retry', { skip: !enabled }, async () => {
  const f = await fixture('existing-web', { seedSuggestion: false });
  const member = client(owner.uid);
  const queue = loadWebQueue();
  const options = { db: member, companyId: f.company.id, equipment: f.originalValue, user: owner };
  assert.equal(await queue(options), true);
  const created = (await f.suggestion.get()).data().createdAt;
  assert.equal(await queue({ ...options, equipment: { ...f.originalValue, notes: 'Updated' } }), true);
  const suggestion = (await f.suggestion.get()).data();
  assert.ok(suggestion.createdAt.isEqual(created));
  assert.equal(suggestion.notes, 'Updated');
});

test('legacy direct intake remains available and company clients cannot edit pending offers', { skip: !enabled }, async () => {
  const f = await fixture('native-intake', { seedSuggestion: false });
  const member = client(owner.uid);
  const ref = doc(member, f.suggestion.path);
  await setDoc(ref, {
    id: f.suggestion.id, equipmentId: f.equipment.id, companyId: f.company.id,
    source: 'iosEquipmentManagerCreate', status: 'New', model: f.originalValue.model,
  }, { merge: true });
  const { offerId } = await f.send();
  await assert.rejects(updateDoc(ref, { status: 'Reconciled' }), { code: 'permission-denied' });
  assert.equal((await f.suggestion.get()).data().catalogOffer.id, offerId);
});

test('send requires platform admin and publishes a review alert without changing equipment', { skip: !enabled }, async () => {
  const f = await fixture('send');
  await assert.rejects(f.send(owner), { code: 'permission-denied' });
  const [first, second] = await Promise.all([f.send(), f.send()]);
  assert.equal(first.offerId, second.offerId);
  assert.deepEqual((await f.equipment.get()).data(), f.originalValue);

  const offers = await f.company.collection('alerts').get();
  assert.equal(offers.size, 1);
  assert.equal(offers.docs[0].data().status, 'unread');
  assert.equal(offers.docs[0].data().route, `/company/equipment/universal-suggestions?suggestion=${f.suggestion.id}`);
  const { catalogOffer } = (await f.suggestion.get()).data();
  assert.equal(catalogOffer.original.model, original.model);
  assert.equal(catalogOffer.match.model, official.model);
});

test('only the company can approve, and retries link once, preserve their fields and copy missing resources', { skip: !enabled }, async () => {
  const f = await fixture('approve');
  await Promise.all([
    f.model.collection('parts').doc('new-part').set({ name: 'Seal', sku: 'SKU-NEW' }),
    f.model.collection('parts').doc('existing-sku').set({ name: 'Housing', sku: 'SKU-EXISTING' }),
    f.equipment.collection('parts').doc('local-part').set({ name: 'My housing', sku: 'sku-existing' }),
    db.doc('users/viewer/userAccess/approve').set({ roleId: 'viewer', status: 'Active' }),
    f.company.collection('roles').doc('viewer').set({ name: 'Custom', permissionIdList: ['60'] }),
    db.doc('companies/other').set({ ownerId: owner.uid }),
  ]);
  const { offerId } = await f.send();
  await assert.rejects(f.respond(offerId, 'yes', '', platform), { code: 'permission-denied' });
  await assert.rejects(f.respond(offerId, 'yes', '', { uid: 'viewer' }), { code: 'permission-denied' });
  await assert.rejects(f.respond(offerId, 'yes', '', owner, 'other'), { code: 'not-found' });

  const results = await Promise.all([f.respond(offerId, 'yes'), f.respond(offerId, 'yes')]);
  assert.deepEqual(results, [{ status: 'Reconciled', partsCopied: 1 }, { status: 'Reconciled', partsCopied: 1 }]);
  const saved = (await f.equipment.get()).data();
  assert.equal(saved.universalEquipmentId, f.model.id);
  assert.equal(saved.manualPdfLink, official.manualPdfLink);
  assert.equal(saved.name, original.name);
  assert.equal(saved.notes, original.notes);
  assert.equal((await f.equipment.collection('parts').get()).size, 2);
  assert.equal((await f.alert.get()).data().status, 'archived');
  await assert.rejects(f.respond(offerId, 'no', 'wrong_equipment'), { code: 'failed-precondition' });
});

for (const reason of ['wrong_equipment', 'keep_custom']) {
  test(`No records ${reason} and preserves the company equipment`, { skip: !enabled }, async () => {
    const f = await fixture(reason);
    const { offerId } = await f.send();
    await assert.rejects(f.respond(offerId, 'no'), { code: 'invalid-argument' });
    const { status } = await f.respond(offerId, 'no', reason);
    assert.equal(status, 'Declined');
    assert.deepEqual((await f.equipment.get()).data(), f.originalValue);
    const saved = (await f.suggestion.get()).data();
    assert.equal(saved.catalogResponse.reason, reason);
    assert.equal(saved.lastCatalogDecline.catalogEquipmentId, f.model.id);
    assert.equal((await f.alert.get()).data().status, 'archived');
  });
}

test('alternating matches and changed equipment require a fresh offer before approval', { skip: !enabled }, async () => {
  const f = await fixture('stale');
  const secondModel = f.model.parent.doc('second');
  await secondModel.set({ ...official, model: 'Second model' });
  const first = await f.send();
  const second = await f.send(platform, secondModel.id);
  await assert.rejects(f.respond(first.offerId, 'yes'), { code: 'failed-precondition' });
  await f.equipment.update({ model: 'Corrected custom model' });
  await assert.rejects(f.respond(second.offerId, 'yes'), { code: 'failed-precondition' });
  assert.equal((await f.equipment.get()).data().modelId, '');
  const latest = await f.send(platform, secondModel.id);
  await secondModel.update({ model: 'Edited catalog model' });
  await assert.rejects(f.respond(latest.offerId, 'yes'), { code: 'failed-precondition' });
  assert.equal((await f.alert.get()).data().status, 'unread');
});

test('older ready offers can still be reviewed and approved without a pre-existing alert', { skip: !enabled }, async () => {
  const f = await fixture('legacy');
  await f.suggestion.update({
    status: 'Catalog Ready',
    reconciledUniversalEquipmentId: f.model.id,
    reconciledType: official.type,
    reconciledTypeId: official.typeId,
    reconciledMake: official.make,
    reconciledMakeId: official.makeId,
    reconciledModel: official.model,
    reconciledManualPdfLink: official.manualPdfLink,
  });
  assert.equal((await f.respond('legacy', 'yes')).status, 'Reconciled');
  assert.equal((await f.equipment.get()).data().modelId, f.model.id);
  assert.equal((await f.alert.get()).exists, false);
});
