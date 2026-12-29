const { randomUUID } = require('node:crypto');
const { companyActor, documentId, fail, key } = require('./companyActor');
const { routeStopIds, stable, date, timeZone, dateKey } = require('./routeState');
const { evaluationForm, auditForm, validateAnswers, formNotes } = require('./rideAlongForms');
const { ensureRideAlongDefaults, resolveRideAlongRate, rideAlongLedgerRef, rideAlongPayLine } = require('./rideAlongPay');
const { assertServiceOnboardingReady } = require('./serviceOnboardingGate');
const { text, rows, sectionNames, recordSections, cleanSharing, visitStatus, projectVisit,
  loadStopWork, validateDraft, writeStopWork, queueLiveCompletion } = require('./rideAlongStop');

const FLAG_ID = 'feature_flag_026';
const MAX_STOPS = 120;
const ALLOWED_MODES = ['training', 'audit'];
const permissions = { training: '248', audit: '249' };
const signedOptions = { allowPlatformAdmin: false, includeAccessDetails: true };
const reader = { get: ref => ref.get() };
const listIds = (value, limit) => {
  if (!Array.isArray(value) || value.length > limit) fail('invalid-argument', 'Select a valid set of records.');
  return [...new Set(value.map(id => documentId(id)))];
};
const may = (actor, permission) => actor.company.ownerId === actor.uid || actor.permissions.includes(permission);
const member = (session, uid) => session.participants.find(value => value.uid === uid);
const visitRefFor = (session, stopId, uid) => session.collection('visits').doc(stable(`${stopId}|${uid}`));
const evaluationRefFor = (session, uid, kind) => session.collection('evaluations').doc(stable(`${uid}|${kind}`));
const auditRefFor = (session, stop) => session.collection('audits').doc(stable(stop.locationId || stop.id));
const dateISO = value => date(value)?.toISOString() || '';

function regionScope(actor) {
  const tags = source => {
    const value = source?.customerRegionTags || source?.regionalCustomerTags || source?.regionalTags ||
      source?.customerTagAccess || source?.allowedCustomerTags || source?.customerTags;
    return (Array.isArray(value) ? value : text(value).split(',')).map(tag => text(tag).toLowerCase()).filter(Boolean);
  };
  const explicit = source => source && (source.fullCustomerRegionAccess != null || source.fullRegionalAccess != null ||
    source.regionalAccessMode || source.customerRegionAccessMode || tags(source).length);
  const source = explicit(actor.access) ? actor.access : actor.role;
  const mode = source?.regionalAccessMode || source?.customerRegionAccessMode;
  if (actor.company.ownerId === actor.uid || source?.fullCustomerRegionAccess === true || source?.fullRegionalAccess === true || mode === 'all') return null;
  const allowed = tags(source);
  if (source?.fullCustomerRegionAccess === false || source?.fullRegionalAccess === false || mode === 'limited' || allowed.length) return allowed;
  return null;
}

async function inScope(store, company, actor, stop) {
  const region = regionScope(actor);
  if (region === null || stop.techId === actor.uid) return true;
  if (!region.length || !text(stop.customerId)) return false;
  const customer = await store.get(company.collection('customers').doc(documentId(stop.customerId)));
  const tags = customer.get('tags') || [];
  return Array.isArray(tags) && tags.some(tag => region.includes(text(tag).toLowerCase()));
}

function modeCheck(actor, mode) {
  if (!ALLOWED_MODES.includes(mode) || !may(actor, permissions[mode])) {
    fail('permission-denied', 'Your role does not have access to this ride-along action.');
  }
}

function assertActiveRoute(route, actor, mode, at) {
  if (!route?.techId) fail('not-found', 'This active route was not found.');
  if (mode === 'training' && route.techId !== actor.uid) fail('permission-denied', 'Share stops from your own active route.');
  const zone = timeZone(actor.company);
  const day = route.serviceDateKey || (date(route.date) && dateKey(route.date, zone));
  if (day !== dateKey(at, zone) || route.endTime || route.completedAt || route.completedDate ||
      !(route.startTime || ['inprogress', 'traveling', 'break', 'onbreak'].includes(key(route.status)))) {
    fail('failed-precondition', 'Choose a route that is currently in progress.');
  }
}

function availableSelection(stop, route) {
  return stop?.techId === route.techId && ['upcoming', 'in progress'].includes(visitStatus(stop));
}

function eligibleToOperate(stop, route, session, selection) {
  return stop?.techId === session.assignedUid && route?.techId === session.assignedUid && routeStopIds(route).includes(selection.id) &&
    Number(stop.assignmentRevision || 0) === selection.assignmentRevision && dateISO(stop.serviceDate) === selection.serviceDate &&
    visitStatus(stop) !== 'skipped';
}

function assertOrganizer(session, actor) {
  if (session.organizerUid !== actor.uid) fail('permission-denied', 'Only the session organizer can do this.');
  modeCheck(actor, session.mode);
}

function sessionView(session, actor) {
  const organizer = session.organizerUid === actor.uid;
  return { id: session.id, routeId: session.routeId, mode: session.mode, status: session.status,
    routeName: session.routeName, routeDate: dateISO(session.routeDate), organizer, organizerName: session.organizerName,
    assignedName: session.assignedName, reportStatus: session.reportStatus || '',
    ...(organizer ? { participants: session.participants } : {}),
    sharing: session.sharing, rateCents: session.rates[actor.uid]?.amountCents ?? null };
}

function createRideAlongs(db, { bucket, now = () => new Date() } = {}) {
  async function scope(store, request) {
    const companyId = documentId(request.data?.companyId, 'Company');
    const [actor, feature] = await Promise.all([
      companyActor(db, store, companyId, request.auth?.uid, {}, signedOptions),
      store.get(db.collection('featureFlags').doc(FLAG_ID)),
    ]);
    if (feature.get('enabled') !== true) fail('failed-precondition', 'Management Routes is unavailable.');
    return { actor, company: db.collection('companies').doc(companyId) };
  }

  async function loadSession(store, company, actor, id) {
    const ref = company.collection('rideAlongSessions').doc(documentId(id, 'Ride-along'));
    const session = (await store.get(ref)).data();
    if (!session || !session.participantIds.includes(actor.uid) || !member(session, actor.uid)) {
      fail('permission-denied', 'This ride-along is not shared with you.');
    }
    if (session.organizerUid === actor.uid) modeCheck(actor, session.mode);
    return { ref, session };
  }

  async function loadLiveStop(store, company, actor, session, stopId) {
    const selection = session.stops.find(value => value.id === stopId);
    if (!selection) fail('permission-denied', 'This stop is not on the ride-along.');
    const [snapshot, route] = await Promise.all([
      store.get(company.collection('serviceStops').doc(selection.id)),
      store.get(company.collection('activeRoutes').doc(session.routeId)),
    ]);
    const stop = snapshot.exists ? { ...snapshot.data(), id: snapshot.id } : null;
    if (!eligibleToOperate(stop, route.data(), session, selection)) fail('failed-precondition', 'The live stop moved or is no longer available.');
    if (session.organizerUid === actor.uid && !(await inScope(store, company, actor, stop))) fail('permission-denied', 'This stop is outside your area.');
    return { stop, selection };
  }

  async function setup(store, company, actor, input) {
    modeCheck(actor, input.mode);
    const routeId = documentId(input.routeId, 'Active route');
    const route = (await store.get(company.collection('activeRoutes').doc(routeId))).data();
    assertActiveRoute(route, actor, input.mode, now());
    const order = [...(route.order || [])].sort((a, b) => Number(a.order || 0) - Number(b.order || 0)).map(item => item.serviceStopId);
    const all = routeStopIds(route);
    const stopIds = [...new Set([...order.filter(id => all.includes(id)), ...all])];
    const snapshots = await Promise.all(stopIds.map(id => store.get(company.collection('serviceStops').doc(documentId(id)))));
    const possible = snapshots.filter(doc => availableSelection(doc.data(), route)).map(doc => ({ ...doc.data(), id: doc.id }));
    const scoped = await Promise.all(possible.map(stop => inScope(store, company, actor, stop)));
    const eligible = possible.filter((_, index) => scoped[index]);
    return { routeId, route, eligible };
  }

  async function preview(company, actor, input) {
    const { route, eligible } = await setup(reader, company, actor, input);
    const existing = rows(await company.collection('rideAlongSessions').where('participantIds', 'array-contains', actor.uid).limit(100).get());
    const candidates = input.mode === 'training' ? rows(await company.collection('companyUsers').limit(250).get()) : [];
    const { active } = require('./companyActor');
    return { routeName: text(route.name || route.techName || route.tech) || 'Active route',
      sessions: existing.filter(item => item.routeId === input.routeId && item.mode === input.mode && item.organizerUid === actor.uid)
        .sort((a, b) => String(b.id).localeCompare(String(a.id))).map(item => sessionView(item, actor)),
      stops: eligible.map((stop, i) => projectVisit(stop, { id: stop.id, ordinal: i + 1 }, ['customer', 'address'])),
      candidates: candidates.filter(item => item.userId && item.userId !== actor.uid && active(item)).map(item => ({
        uid: item.userId, name: text(item.userName) || [item.firstName, item.lastName].map(text).filter(Boolean).join(' ') || 'Company member',
      })) };
  }

  async function create(transaction, company, actor, input) {
    const { routeId, route, eligible } = await setup(transaction, company, actor, input);
    const ids = input.all === true ? eligible.map(stop => stop.id) : listIds(input.stopIds, MAX_STOPS);
    const selected = eligible.filter(stop => ids.includes(stop.id));
    if (!selected.length || selected.length !== ids.length || selected.length > MAX_STOPS) {
      fail('failed-precondition', `Select up to ${MAX_STOPS} available stops.`);
    }
    const ref = company.collection('rideAlongSessions').doc(`ride_${stable(`${actor.uid}|${documentId(input.requestId, 'Request')}`)}`);
    const saved = (await transaction.get(ref)).data();
    if (saved) return sessionView(saved, actor);
    const selectedPeople = input.mode === 'training' ? listIds(input.traineeIds, 8) : [route.techId];
    if (!selectedPeople.length || selectedPeople.includes(actor.uid)) fail('invalid-argument', 'Select an eligible coworker.');
    const people = await Promise.all(selectedPeople.map(uid => companyActor(db, transaction, company.id, uid, {}, signedOptions)));
    if (people.some(person => !person.user.id)) fail('failed-precondition', 'Each evaluated technician needs a company profile.');
    const participants = [{ uid: actor.uid, name: actor.name, profileId: actor.user.id || '', role: 'organizer' },
      ...people.map(person => ({ uid: person.uid, name: person.name, profileId: person.user.id, role: input.mode === 'training' ? 'trainee' : 'technician' }))];
    const workers = input.mode === 'training' ? people : [actor];
    const at = now();
    const workerRates = await Promise.all(workers.map(worker => resolveRideAlongRate(transaction, company, input.mode, worker.uid, date(route.date) || at)));
    const session = {
      id: ref.id, companyId: company.id, routeId, routeName: text(route.name) || 'Active route', routeDate: date(route.date) || at,
      assignedUid: route.techId, assignedName: text(route.techName || route.tech) || (people.find(person => person.uid === route.techId)?.name ?? actor.name),
      organizerUid: actor.uid, organizerName: actor.name, mode: input.mode, status: 'active',
      participants, participantIds: participants.map(value => value.uid), rates: Object.fromEntries(workers.map((worker, i) => [worker.uid, workerRates[i]])),
      sharing: input.mode === 'training' ? cleanSharing(input.sharing) : { view: sectionNames, record: recordSections },
      stops: selected.map((stop, index) => ({ id: stop.id, ordinal: index + 1, assignmentRevision: Number(stop.assignmentRevision || 0),
        serviceDate: dateISO(stop.serviceDate), customerId: text(stop.customerId), customer: text(stop.customerName),
        locationId: text(stop.serviceLocationId), address: projectVisit(stop, { id: stop.id }, ['address']).address || '',
        poolCount: Math.max(0, Number(stop.bodyOfWaterCount) || (stop.bodyOfWaterId ? 1 : 0)),
      })), createdAt: at,
    };
    transaction.create(ref, session);
    return sessionView(session, actor);
  }

  async function detail(company, actor, ref, session) {
    const organizer = session.organizerUid === actor.uid;
    const isTrainee = member(session, actor.uid).role === 'trainee';
    const [visits, route, snapshots, evaluations, personal] = await Promise.all([
      (organizer ? ref.collection('visits') : ref.collection('visits').where('uid', '==', actor.uid)).get().then(rows),
      company.collection('activeRoutes').doc(session.routeId).get(),
      Promise.all(session.stops.map(selection => company.collection('serviceStops').doc(selection.id).get())),
      (organizer ? ref.collection('evaluations') : ref.collection('evaluations').where('uid', '==', actor.uid)).get().then(rows),
      organizer ? null : ref.collection('personalNotes').doc(actor.uid).get(),
    ]);
    const result = [];
    for (const [index, selection] of session.stops.entries()) {
      const stop = snapshots[index].data();
      const available = eligibleToOperate(stop, route.data(), session, selection) &&
        (!organizer || await inScope(reader, company, actor, stop));
      // Include only an ordinal for unavailable stops, even if a prior response allowed the address.
      const summary = available ? projectVisit(stop, selection, isTrainee ? session.sharing.view : ['customer', 'address']) :
        { id: selection.id, ordinal: selection.ordinal, status: 'unavailable' };
      result.push({ ...summary, available, participation: visits.filter(value => value.stopId === selection.id).map(value => ({
        uid: value.uid, status: value.status,
      })) });
    }
    return { ...sessionView(session, actor), stops: result, evaluations: evaluations.map(value => ({ uid: value.uid,
      kind: value.kind, submitted: true, ...((organizer || value.kind === 'reflection') ? { answers: value.answers } : {}) })),
      personalNotes: personal?.get('note') || '',
      forms: { reflection: evaluationForm(session.mode, 'reflection'), evaluation: evaluationForm(session.mode, 'evaluation') } };
  }

  function fieldAccess(session, actor, write = false) {
    const organizer = session.organizerUid === actor.uid;
    if (organizer) return sectionNames;
    if (member(session, actor.uid).role === 'trainee') return write ? session.sharing.record : session.sharing.view;
    return write ? [] : ['customer', 'address'];
  }

  async function stopDetail(company, actor, ref, session, input) {
    const { stop, selection } = await loadLiveStop(reader, company, actor, session, input.stopId);
    const organizer = session.organizerUid === actor.uid;
    const enabled = fieldAccess(session, actor);
    const [work, snapshots, audit] = await Promise.all([
      loadStopWork(reader, company, stop, enabled),
      (organizer ? ref.collection('visits').where('stopId', '==', stop.id) : ref.collection('visits').where('uid', '==', actor.uid)).get().then(rows),
      organizer && session.mode === 'audit' ? auditRefFor(ref, selection).get().then(doc => doc.data()) : null,
    ]);
    const rowsForStop = snapshots.filter(value => value.stopId === stop.id).map(value => ({ uid: value.uid, status: value.status,
      revision: value.revision || 0, author: value.author, drafts: (value.drafts || []).filter(draft => work.entries.some(entry => entry.id === draft.id)),
      applied: value.applied || [], photos: enabled.includes('photos') ? (value.photos || []).map(photo => ({ id: photo.id })) : [],
      note: value.note || '' }));
    const { records, ...visibleWork } = work;
    return { ...projectVisit(stop, selection, enabled), ...visibleWork, recordsAllowed: fieldAccess(session, actor, true), visits: rowsForStop,
      ...(organizer && session.mode === 'audit' ? { auditForm, audit: audit?.answers || {}, auditRevision: audit?.revision || 0 } : {}) };
  }

  async function saveStop(transaction, company, actor, ref, session, input) {
    const { stop, selection } = await loadLiveStop(transaction, company, actor, session, input.stopId);
    const organizer = session.organizerUid === actor.uid;
    const trainee = member(session, actor.uid).role === 'trainee';
    const auditManager = organizer && session.mode === 'audit';
    const at = now();
    if (input.action === 'saveAudit') {
      if (!auditManager) fail('permission-denied', 'Only the auditor can save this form.');
      const audit = auditRefFor(ref, selection);
      const current = (await transaction.get(audit)).data();
      if (Number(input.revision || 0) !== Number(current?.revision || 0)) fail('aborted', 'This audit changed. Reopen it before saving.');
      const answers = validateAnswers(auditForm, input.answers, fail);
      const suppliedPhotos = auditForm.filter(field => field.type === 'photo' && answers[field.id]).map(field => answers[field.id]);
      const photos = await Promise.all(suppliedPhotos.map(id => transaction.get(ref.collection('photos').doc(id))));
      if (photos.some(photo => photo.get('uid') !== actor.uid || photo.get('stopId') !== stop.id || photo.get('purpose') !== 'audit')) {
        fail('permission-denied', 'Select an audit photo from this stop.');
      }
      transaction.set(audit, { locationId: selection.locationId, stopId: stop.id, answers, revision: (current?.revision || 0) + 1,
        authorUid: actor.uid, updatedAt: at });
      return { saved: true };
    }
    if (input.action === 'apply') {
      assertOrganizer(session, actor);
      if (session.mode !== 'training' || member(session, input.traineeId)?.role !== 'trainee') fail('permission-denied', 'Select a trainee submission.');
      const visit = visitRefFor(ref, stop.id, input.traineeId);
      const drafts = (await transaction.get(visit)).data();
      if (!drafts || drafts.status !== 'completed') fail('failed-precondition', 'Review work after the trainee finishes the training stop.');
      if (Number(input.revision || 0) !== Number(drafts.revision || 0)) fail('aborted', 'The trainee submission changed. Reopen Review.');
      const selected = listIds(input.entryIds, 180);
      const work = await loadStopWork(transaction, company, stop, session.sharing.view);
      const applied = new Set(drafts.applied || []);
      const eligible = [...(drafts.drafts || [])].filter(draft => selected.includes(draft.id) && !applied.has(draft.id));
      const photos = (drafts.photos || []).filter(photo => selected.includes(photo.id) && !applied.has(photo.id));
      if (photos.length && !session.sharing.record.includes('photos')) fail('permission-denied', 'Photo sharing was removed from this stop.');
      if (selected.some(id => !applied.has(id) && !eligible.some(draft => draft.id === id) && !photos.some(photo => photo.id === id))) {
        fail('invalid-argument', 'Some entries are no longer available.');
      }
      if (!eligible.length && !photos.length) return { saved: true };
      if (eligible.some(draft => !work.entries.some(entry => entry.id === draft.id && session.sharing.record.includes(entry.section)))) {
        fail('permission-denied', 'A field is no longer shared for recording.');
      }
      writeStopWork(transaction, company, stop, work, eligible, actor, input.traineeId, at);
      if (photos.length) attachPhotos(transaction, company, stop, photos, actor.uid);
      transaction.update(visit, { applied: [...new Set([...applied, ...eligible.map(entry => entry.id), ...photos.map(photo => photo.id)])], appliedByUid: actor.uid, appliedAt: at });
      return { saved: true };
    }

    if (!trainee && !auditManager) fail('permission-denied', 'This stop is read-only for you.');
    const visit = visitRefFor(ref, stop.id, actor.uid);
    const current = (await transaction.get(visit)).data();
    if (input.action === 'skip' && current?.status === 'completed') fail('failed-precondition', 'This visit is already completed.');
    if (input.action === 'draft' || input.action === 'assist') {
      const assisting = input.action === 'assist';
      if (assisting !== auditManager) fail('permission-denied', 'Choose the appropriate ride-along mode.');
      if (!assisting && current?.status === 'completed') fail('failed-precondition', 'The trainee has already submitted this stop.');
      if (!assisting && Number(input.revision || 0) !== Number(current?.revision || 0)) fail('aborted', 'This draft changed. Reopen the stop.');
      const work = await loadStopWork(transaction, company, stop, fieldAccess(session, actor));
      const submitted = validateDraft(input.entries || {}, work, fieldAccess(session, actor, true));
      if (assisting && submitted.length) writeStopWork(transaction, company, stop, work, submitted, actor, actor.uid, at);
      transaction.set(visit, { uid: actor.uid, author: actor.name, stopId: stop.id,
        status: current?.status === 'completed' ? 'completed' : 'started', revision: (current?.revision || 0) + 1,
        ...(assisting ? { assisted: [...new Set([...(current?.assisted || []), ...submitted.map(entry => entry.id)])] } : { drafts: submitted }),
        ...(typeof input.note === 'string' ? { note: input.note.trim().slice(0, 1600) } : {}), updatedAt: at }, { merge: true });
      return { saved: true };
    }
    if (input.action === 'start' || input.action === 'skip') {
      if (current?.status === 'completed') return { saved: true };
      transaction.set(visit, { uid: actor.uid, author: actor.name, stopId: stop.id,
        status: input.action === 'start' ? 'started' : 'skipped', updatedAt: at }, { merge: true });
      return { saved: true };
    }
    if (!['finish', 'finishLive'].includes(input.action)) fail('invalid-argument', 'Choose a stop action.');
    const finishLive = input.action === 'finishLive';
    if (finishLive && (!auditManager || !may(actor, '244'))) fail('permission-denied', 'You need permission to finish a company service stop.');
    const ledger = rideAlongLedgerRef(company, session, stop.id, actor.uid);
    const [existing, config] = await Promise.all([transaction.get(ledger),
      finishLive ? transaction.get(company.collection('settings').doc('emailConfiguration')).then(doc => doc.data() || {}) : {}]);
    if (finishLive && visitStatus(stop) !== 'finished') {
      await assertServiceOnboardingReady(transaction, db, company.id, stop);
      queueLiveCompletion(transaction, company, stop, actor, at, config, `ride_${stable(`${session.id}|${stop.id}`)}`);
    }
    if (current?.status !== 'completed') {
      if (current?.status !== 'started' && !finishLive) fail('failed-precondition', 'Start this ride-along stop before finishing.');
      transaction.set(visit, { uid: actor.uid, author: actor.name, stopId: stop.id, status: 'completed', completedAt: at,
        revision: (current?.revision || 0) + 1 }, { merge: true });
      if (!existing.exists) transaction.create(ledger, rideAlongPayLine(ledger, session, stop, actor, at));
    }
    return { saved: true };
  }

  function attachPhotos(transaction, company, stop, photos, approver) {
    const stored = [...(stop.photoUrls || [])];
    const bucketName = bucket?.().name;
    for (const photo of photos) {
      if (!bucketName || !photo.publicToken) fail('failed-precondition', 'This photo cannot be applied.');
      const object = photo.path;
      if (!stored.some(value => value.id === photo.id)) stored.push({ id: photo.id, description: '',
        imageURL: `https://firebasestorage.googleapis.com/v0/b/${bucketName}/o/${encodeURIComponent(object)}?alt=media&token=${photo.publicToken}`,
        appliedByUserId: approver });
    }
    transaction.update(company.collection('serviceStops').doc(stop.id), { photoUrls: stored });
  }

  async function photoAction(request, company, actor, ref, session, input) {
    const { stop } = await loadLiveStop(reader, company, actor, session, input.stopId);
    const owner = session.organizerUid === actor.uid;
    if (!bucket) fail('failed-precondition', 'Photo storage is unavailable.');
    const storage = bucket();
    if (input.action === 'readPhoto') {
      const photo = (await ref.collection('photos').doc(documentId(input.photoId, 'Photo')).get()).data();
      if (!photo || photo.stopId !== stop.id || (!owner && (photo.uid !== actor.uid || !fieldAccess(session, actor).includes('photos')))) {
        fail('permission-denied', 'This photo is not shared with you.');
      }
      const [buffer] = await storage.file(photo.path).download();
      return { jpeg: buffer.toString('base64') };
    }
    if (session.status !== 'active') fail('failed-precondition', 'This session is closed.');
    const auditPhoto = owner && session.mode === 'audit' && input.purpose === 'audit';
    const trainingPhoto = !owner && session.mode === 'training' && input.purpose === 'work' && fieldAccess(session, actor, true).includes('photos');
    const managerPhoto = owner && session.mode === 'audit' && input.purpose === 'work';
    if (!auditPhoto && !trainingPhoto && !managerPhoto) fail('permission-denied', 'Photos cannot be added to this stop.');
    if (typeof input.jpeg !== 'string' || input.jpeg.length > 1000000) fail('invalid-argument', 'Choose a smaller JPEG.');
    const bytes = Buffer.from(input.jpeg, 'base64');
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) fail('invalid-argument', 'Select a JPEG image.');
    const at = now();
    const id = stable(`${ref.id}|${stop.id}|${actor.uid}|${randomUUID()}`);
    const path = `companies/${company.id}/rideAlongPhotos/${ref.id}/${id}.jpg`;
    const publicToken = auditPhoto ? null : randomUUID();
    // The token is returned only through the ordinary service stop after an authorized apply.
    await storage.file(path).save(bytes, { contentType: 'image/jpeg', resumable: false,
      ...(publicToken ? { metadata: { metadata: { firebaseStorageDownloadTokens: publicToken } } } : {}) });
    try {
      await db.runTransaction(async transaction => {
        const { actor: currentActor } = await scope(transaction, request);
        const current = (await loadSession(transaction, company, currentActor, ref.id)).session;
        const access = await loadLiveStop(transaction, company, currentActor, current, stop.id);
        const visit = visitRefFor(ref, stop.id, actor.uid);
        const saved = (await transaction.get(visit)).data();
        if (current.status !== 'active' || trainingPhoto && (!fieldAccess(current, currentActor, true).includes('photos') || saved?.status === 'completed')) {
          fail('failed-precondition', 'This stop can no longer accept a photo.');
        }
        if (managerPhoto && ['finished', 'skipped'].includes(visitStatus(access.stop))) fail('failed-precondition', 'The stop is closed.');
        if ((saved?.photos?.length || 0) >= 12 && !auditPhoto) fail('resource-exhausted', 'This stop already has 12 ride-along photos.');
        transaction.create(ref.collection('photos').doc(id), { id, path, uid: actor.uid, stopId: stop.id, purpose: input.purpose, createdAt: at });
        if (!auditPhoto) transaction.set(visit, { uid: actor.uid, author: actor.name, stopId: stop.id, status: saved?.status || 'started',
          photos: [...(saved?.photos || []), { id, path, publicToken }], updatedAt: at }, { merge: true });
        if (managerPhoto) attachPhotos(transaction, company, access.stop, [{ id, path, publicToken }], actor.uid);
      });
    } catch (error) {
      await storage.file(path).delete().catch(() => {});
      throw error;
    }
    return { id };
  }

  return async function manageRideAlong(request) {
    const input = request.data || {};
    if (['list', 'preview', 'detail', 'stop', 'uploadPhoto', 'readPhoto', 'reports'].includes(input.action)) {
      const { company, actor } = await scope(reader, request);
      if (input.action === 'list') return { sessions: rows(await company.collection('rideAlongSessions')
        .where('participantIds', 'array-contains', actor.uid).limit(200).get())
        .filter(session => session.organizerUid !== actor.uid || may(actor, permissions[session.mode]))
        .sort((a, b) => (date(b.createdAt) || 0) - (date(a.createdAt) || 0)).map(session => sessionView(session, actor)) };
      if (input.action === 'preview') return preview(company, actor, input);
      const { ref, session } = await loadSession(reader, company, actor, input.sessionId);
      if (input.action === 'reports') {
        assertOrganizer(session, actor);
        if (session.reportStatus !== 'ready') return { reports: [] };
        const matches = await Promise.all(session.stops.map(stop => inScope(reader, company, actor, { customerId: stop.customerId, techId: session.assignedUid })));
        if (matches.some(allowed => !allowed)) fail('permission-denied', 'This report includes stops outside your current area.');
        const reports = rows(await ref.collection('reports').get());
        return { reports: await Promise.all(reports.map(async ({ id, technicianName, technicianId, title, note, blockCount }) => {
          const blocks = blockCount > 1 ? rows(await ref.collection('reports').doc(id).collection('blocks').orderBy('__name__').limit(blockCount - 1).get()) : [];
          return { id, technicianName, technicianId, title, note: note + blocks.map(block => block.text).join('') };
        })) };
      }
      if (input.action === 'detail') return detail(company, actor, ref, session);
      if (input.action === 'stop') return stopDetail(company, actor, ref, session, input);
      return photoAction(request, company, actor, ref, session, input);
    }
    if (input.action === 'ensureDefaults') {
      const { company, actor } = await scope(reader, request);
      if (!may(actor, '424')) fail('permission-denied', 'Manage Payroll permission is required.');
      return { seeded: await ensureRideAlongDefaults(db, company, actor.uid) };
    }
    return db.runTransaction(async transaction => {
      const { company, actor } = await scope(transaction, request);
      if (input.action === 'create') return create(transaction, company, actor, input);
      const { ref, session } = await loadSession(transaction, company, actor, input.sessionId);
      if (input.action === 'finalize') {
        assertOrganizer(session, actor);
        if (session.status === 'finished') return { status: session.reportStatus || 'queued' };
        const at = now();
        transaction.update(ref, { status: 'finished', reportStatus: 'queued', finishedAt: at });
        transaction.create(company.collection('rideAlongReportWork').doc(session.id), { createdAt: at, sessionId: session.id });
        return { status: 'queued' };
      }
      if (input.action === 'correctReport' || input.action === 'shareReport') {
        assertOrganizer(session, actor);
        if (!may(actor, '274')) fail('permission-denied', 'Performance review write permission is required.');
        const target = member(session, documentId(input.technicianId, 'Technician'));
        if (session.status !== 'finished' || !target?.profileId || !['trainee', 'technician'].includes(target.role)) {
          fail('failed-precondition', 'Choose an evaluated technician from a finished ride-along.');
        }
        const scopes = await Promise.all(session.stops.map(stop => inScope(transaction, company, actor, { customerId: stop.customerId, techId: session.assignedUid })));
        if (scopes.some(allowed => !allowed)) fail('permission-denied', 'This report includes stops outside your current area.');
        const at = now();
        if (input.action === 'correctReport') {
          const note = text(input.note);
          if (!note || note.length > 1600) fail('invalid-argument', 'Enter a correction under 1,600 characters.');
          const id = stable(`${actor.uid}|${documentId(input.requestId, 'Request')}`);
          const correction = ref.collection('corrections').doc(id);
          if ((await transaction.get(correction)).exists) return { status: session.reportStatus };
          transaction.create(correction, { uid: target.uid, note, authoredByName: actor.name, at });
          transaction.update(ref, { reportStatus: 'queued', reportRevision: (session.reportRevision || 0) + 1 });
          transaction.create(company.collection('rideAlongReportWork').doc(`${session.id}_${id}`), { createdAt: at, sessionId: session.id });
          return { status: 'queued' };
        }
        if (session.reportStatus !== 'ready') fail('failed-precondition', 'Wait for the report to finish generating.');
        const evaluation = (await transaction.get(evaluationRefFor(ref, target.uid, 'evaluation'))).data();
        const safeFields = new Set(['strengths', 'coaching', 'next', 'outcome', 'followUp']);
        const note = formNotes(evaluationForm(session.mode, 'evaluation').filter(field => safeFields.has(field.id)), evaluation?.answers);
        if (!note.length) fail('failed-precondition', 'Save coaching or an outcome before sharing.');
        const review = db.collection('companyUserPerformanceReviews').doc(company.id).collection('companyUsers').doc(target.profileId)
          .collection('reviews').doc(`${session.id}_shared`);
        transaction.set(review, { title: 'Ride-Along Coaching', note: note.join('\n'), type: 'observation', date: session.finishedAt,
          companyId: company.id, companyUserId: target.profileId, technicianUserId: target.uid, technicianName: target.name,
          createdByUserId: actor.uid, createdByName: actor.name, visibleToTechnician: true, companyInternal: true,
          sourceType: 'rideAlong', rideAlongSessionId: session.id, createdAt: at, updatedAt: at, references: { serviceStops: [], customers: [], jobs: [] } });
        return { saved: true };
      }
      if (input.action === 'personalNotes') {
        if (!['trainee', 'technician'].includes(member(session, actor.uid)?.role)) fail('permission-denied', 'This page is for the evaluated technician.');
        const note = text(input.note);
        if (note.length > 8000) fail('invalid-argument', 'Personal notes must be under 8,000 characters.');
        transaction.set(ref.collection('personalNotes').doc(actor.uid), { note, updatedAt: now() });
        return { saved: true };
      }
      if (session.status !== 'active') fail('failed-precondition', 'This ride-along is closed.');
      if (input.action === 'settings' || input.action === 'removeTrainee') {
        assertOrganizer(session, actor);
        if (session.mode !== 'training') fail('failed-precondition', 'Sharing settings apply to training.');
        if (input.action === 'settings') transaction.update(ref, { sharing: cleanSharing(input.sharing), updatedAt: now() });
        else {
          const uid = documentId(input.traineeId, 'Trainee');
          if (member(session, uid)?.role !== 'trainee') fail('invalid-argument', 'Select a trainee on this ride-along.');
          transaction.update(ref, { participantIds: session.participantIds.filter(value => value !== uid),
            participants: session.participants.map(value => value.uid === uid ? { ...value, role: 'removed' } : value) });
        }
        return { saved: true };
      }
      if (input.action === 'evaluation') {
        const reflection = input.kind === 'reflection';
        if (!reflection) assertOrganizer(session, actor);
        const uid = reflection ? actor.uid : documentId(input.technicianId, 'Technician');
        if (!['trainee', 'technician'].includes(member(session, uid)?.role)) fail('permission-denied', 'This form is for an evaluated participant.');
        const kind = reflection ? 'reflection' : 'evaluation';
        const form = evaluationForm(session.mode, kind);
        const answers = validateAnswers(form, input.answers, fail);
        const at = now();
        transaction.set(evaluationRefFor(ref, uid, kind), { uid, kind, answers, authoredBy: actor.uid, authoredByName: actor.name,
          submittedAt: at, ...(answers.acknowledgment ? { acknowledgedAt: at } : {}) });
        return { saved: true };
      }
      return saveStop(transaction, company, actor, ref, session, input);
    });
  };
}

function reportPayload(session, evaluated, visits, audits, evaluations, corrections = []) {
  const relevant = visits.filter(visit => visit.uid === (session.mode === 'training' ? evaluated.uid : session.organizerUid));
  const visitedIds = new Set(relevant.filter(visit => visit.status === 'completed').map(visit => visit.stopId));
  const visited = session.stops.filter(stop => visitedIds.has(stop.id));
  const locations = new Set(visited.map(stop => stop.locationId || stop.id));
  const title = session.mode === 'training' ? 'New Technician Ride-Along' : 'Current Technician Ride-Along & Audit';
  const label = stop => stop.customer || `Stop ${stop.ordinal}`;
  const stopLines = session.stops.map(stop => {
    const record = relevant.find(visit => visit.stopId === stop.id);
    const activity = [record?.note, record?.assisted?.length ? `${record.assisted.length} service contributions` : ''].filter(Boolean).join(' · ');
    return `${stop.ordinal}. ${label(stop)}${stop.address ? ` (${stop.address})` : ''} · ${record?.status === 'completed' ? 'Visited' : record?.status === 'skipped' ? 'Skipped' : 'Unvisited'}${activity ? ` · ${activity}` : ''}`;
  });
  const evaluationLines = ['reflection', 'evaluation'].flatMap(kind => {
    const review = evaluations.find(value => value.kind === kind && value.uid === evaluated.uid);
    return [kind === 'reflection' ? 'Technician reflection' : 'Trainer or manager evaluation',
      ...(review ? [...formNotes(evaluationForm(session.mode, kind), review.answers),
        ...(review.acknowledgedAt ? [`Acknowledged by ${review.authoredByName} on ${dateISO(review.acknowledgedAt).slice(0, 10)}`] : [])] : ['Not submitted']), ''];
  });
  const auditLines = session.mode === 'audit' ? audits.flatMap(audit => {
    const stop = session.stops.find(value => value.id === audit.stopId);
    return [`Property audit · ${stop ? label(stop) : 'Service location'}`, ...formNotes(auditForm, audit.answers), ''];
  }) : [];
  const summary = [session.routeName, `Technician: ${evaluated.name}`, `Trainer or manager: ${session.organizerName}`,
    `Visited ${visited.length} of ${session.stops.length} stops across ${locations.size} properties`,
    ...(visited.some(stop => stop.poolCount > 0) ? [`Pools recorded on visited stops: ${visited.reduce((total, stop) => total + (stop.poolCount || 0), 0)}`] : []),
    ...(session.mode === 'training' ? [`Visible sections: ${session.sharing.view.join(', ') || 'None'}`, `Recording sections: ${session.sharing.record.join(', ') || 'None'}`] : []),
    '', ...evaluationLines, 'Stops', ...stopLines].join('\n');
  const correctionLines = corrections.filter(value => value.uid === evaluated.uid).map(value =>
    `${dateISO(value.at).slice(0, 10)} · ${value.authoredByName}: ${value.note}`);
  const revised = correctionLines.length ? [summary, '', 'Corrections', ...correctionLines].join('\n') : summary;
  const note = [revised, '', ...auditLines].join('\n');
  return { title, note, summary: revised, references: {
    serviceStops: visited.map(stop => ({ id: stop.id, label: label(stop), customerId: stop.customerId, serviceLocationId: stop.locationId })),
    customers: [...new Map(visited.filter(stop => stop.customerId).map(stop => [stop.customerId, { id: stop.customerId, label: label(stop) }])).values()],
    jobs: [],
  } };
}

async function writeRideAlongReport(db, companyId, sessionId) {
  const company = db.collection('companies').doc(companyId);
  const ref = company.collection('rideAlongSessions').doc(sessionId);
  return db.runTransaction(async transaction => {
    const session = (await transaction.get(ref)).data();
    if (!session || session.status !== 'finished' || session.reportStatus === 'ready') return;
    const [visits, audits, evaluations, corrections] = await Promise.all(['visits', 'audits', 'evaluations', 'corrections'].map(name => transaction.get(ref.collection(name)).then(rows)));
    for (const person of session.participants.filter(value => ['trainee', 'technician', 'removed'].includes(value.role) && value.profileId)) {
      if (person.role === 'removed' && !visits.some(visit => visit.uid === person.uid && visit.status === 'completed')) continue;
      const review = db.collection('companyUserPerformanceReviews').doc(companyId).collection('companyUsers').doc(person.profileId)
        .collection('reviews').doc(session.id);
      const { title, summary, note, references } = reportPayload(session, person, visits, audits, evaluations, corrections);
      const report = ref.collection('reports').doc(person.profileId);
      const blocks = note.match(/[\s\S]{1,45000}/gu) || [];
      transaction.set(report, { title, technicianName: person.name, technicianId: person.uid, note: blocks[0] || '', blockCount: blocks.length });
      for (let index = 1; index < blocks.length; index += 1) {
        transaction.set(report.collection('blocks').doc(String(index).padStart(4, '0')), { text: blocks[index] });
      }
      transaction.set(review, { title, note: blocks.length > 1 ? `${summary.slice(0, 41000)}\n\nFull property findings are available in the ride-along report.` : note,
        references, type: 'observation', date: session.finishedAt,
        companyId, companyUserId: person.profileId, technicianUserId: person.uid, technicianName: person.name,
        createdByUserId: session.organizerUid, createdByName: session.organizerName, visibleToTechnician: false, companyInternal: true,
        sourceType: 'rideAlong', rideAlongSessionId: session.id, rideAlongReportRevision: session.reportRevision || 0,
        createdAt: session.finishedAt, updatedAt: session.reportRevision ? new Date() : session.finishedAt, attachments: [], attachedReports: [] });
    }
    transaction.update(ref, { reportStatus: 'ready' });
  });
}

module.exports = { createRideAlongs, writeRideAlongReport, reportPayload, regionScope, eligibleToOperate, FLAG_ID };
