const {test, after} = require('node:test');
const assert = require('node:assert/strict');
const admin = require('firebase-admin');
const {initializeApp, deleteApp} = require('firebase/app');
const {getFirestore, connectFirestoreEmulator, collection, deleteDoc, doc, getDoc, getDocs, orderBy, query, serverTimestamp, updateDoc, setDoc, terminate, writeBatch} = require('firebase/firestore');
if (!process.env.FIRESTORE_EMULATOR_HOST) throw Error('Local Firestore emulator required.');
const projectId = 'demo-new-pool-onboarding';
admin.initializeApp({projectId});
const db = admin.firestore(), clients = [];
function client(uid) {
  const app = initializeApp({projectId, apiKey: 'local-test'}, uid), store = getFirestore(app);
  const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
  connectFirestoreEmulator(store, host, Number(port), {mockUserToken: {sub: uid, user_id: uid}});
  clients.push({app, store}); return store;
}
const owner = client('owner'), tech = client('tech'), home = client('home');
const leadEditor = client('lead-editor'), leadReader = client('lead-reader'), outsideOwner = client('outside-owner');
const prefix = 'companies/company/';
const seeded = (async () => {
  const rows = {'companies/company': {ownerId: 'owner'}, 'users/tech/userAccess/company': {roleId: 'tech', status: 'Active'},
    [prefix + 'roles/tech']: {name: 'Technician', permissionIdList: []},
    [prefix + 'roles/salesEditor']: {name: 'Sales editor', permissionIdList: ['610', '614']},
    [prefix + 'roles/salesReader']: {name: 'Sales reader', permissionIdList: ['610']},
    'users/lead-editor/userAccess/company': {roleId: 'salesEditor', status: 'Active'},
    'users/lead-reader/userAccess/company': {roleId: 'salesReader', status: 'Active'},
    'companies/outside': {ownerId: 'outside-owner'},
    'homeownerServiceRequests/history-lead': {companyId: 'company', userId: 'home'},
    'homeownerServiceRequests/new-history-lead': {companyId: 'company'},
    [prefix + 'leadPrivateNotes/history-lead']: {companyId: 'company', notes: 'Retain the lead notes', salesFollowUp: {nextAction: 'Send quote'}},
    [prefix + 'customers/new']: {onboardingRequired: true}, [prefix + 'customers/existing']: {},
    [prefix + 'serviceLocations/pending']: {customerId: 'new', onboardingRoutingPaymentHolds: ['agreement'], serviceOnboarding: {required: true, status: 'pending', agreementId: 'agreement'}},
    [prefix + 'serviceLocations/ready']: {customerId: 'new', serviceOnboarding: {required: true, status: 'ready', agreementId: 'agreement'}},
    'salesAgreements/agreement': {companyId: 'company', customerId: 'new', onboardingWorkflowVersion: 1, status: 'accepted'},
    'salesBillingSubscriptions/sub': {companyId: 'company', customerId: 'new', onboardingWorkflowVersion: 1, agreementId: 'agreement'}};
  for (const [name, customerId, locationId, type] of [['pending', 'new', 'pending', 'Weekly Service'], ['ready', 'new', 'ready', 'Weekly Service'],
    ['estimate', 'new', 'pending', 'Initial Estimate'], ['existing', 'existing', '', 'Weekly Service']]) rows[prefix + 'serviceStops/' + name] = {
    companyId: 'company', customerId, serviceLocationId: locationId, type, techId: 'tech', operationStatus: 'Not Finished', startTime: null, endTime: null};
  const batch = db.batch(); for (const [path, data] of Object.entries(rows)) batch.set(db.doc(path), data); await batch.commit();
})();
const denied = promise => assert.rejects(promise, e => e.code === 'permission-denied');
test('assigned technicians and the office can record work while first-service setup is pending', async () => {
  await seeded;
  for (const client of [tech, owner]) await updateDoc(doc(client, prefix + 'serviceStops/pending'), {startTime: new Date()});
  await updateDoc(doc(owner, prefix + 'serviceStops/pending'), {operationStatus: 'Finished', endTime: new Date()});
  assert.equal((await getDoc(doc(tech, prefix + 'serviceStops/pending'))).data().operationStatus, 'Finished');
  assert.equal((await db.doc(prefix + 'customers/new').get()).data().onboardingRequired, true);
});
test('estimates, released service and existing customers retain normal execution access', async () => {
  await seeded;
  for (const id of ['estimate', 'ready', 'existing']) await updateDoc(doc(tech, prefix + 'serviceStops/' + id), {startTime: new Date()});
});
test('office clients cannot forge release, invoice approval, proration proof or payment readiness', async () => {
  await seeded;
  await denied(updateDoc(doc(owner, prefix + 'serviceLocations/pending'), {serviceOnboarding: {status: 'ready'}}));
  await denied(updateDoc(doc(owner, prefix + 'customers/new'), {onboardingRequired: false}));
  await denied(updateDoc(doc(owner, prefix + 'customers/new'), {firstServiceCompletedAt: new Date()}));
  await denied(updateDoc(doc(owner, prefix + 'customers/new'), {lifecycleStatus: 'active'}));
  for (const patch of [{onboardingReadiness: {billingReady: true}}, {onboardingBilling: {collectionMethod: 'invoice', approvedByUserId: 'owner'}}, {onboardingReleasedAt: new Date()}, {onboardingWorkflowVersion: 0}])
    await denied(updateDoc(doc(owner, 'salesAgreements/agreement'), patch));
  await denied(updateDoc(doc(owner, 'salesBillingSubscriptions/sub'), {onboardingPaymentMethodId: 'pm_forged', onboardingPaymentAuthorizedAt: new Date()}));
  await denied(updateDoc(doc(owner, 'salesBillingSubscriptions/sub'), {onboardingAuthorizationHash: 'forged'}));
  await denied(setDoc(doc(owner, 'salesBillingSubscriptions/forged'), {companyId: 'company', onboardingWorkflowVersion: 1, stripeSubscriptionId: ''}));
  await updateDoc(doc(owner, 'salesAgreements/agreement'), {description: 'Ordinary draft editing remains available'});
});
test('sales follow-up remains private to the company', async () => {
  await seeded;
  await setDoc(doc(owner, prefix + 'leadPrivateNotes/lead'), {companyId: 'company', salesFollowUp: {ownerName: 'Office', nextAction: 'Prepare proposal'}});
  await denied(getDoc(doc(home, prefix + 'leadPrivateNotes/lead')));
});
test('lead history is readable by lead viewers and appendable only by lead editors', async () => {
  await seeded;
  const history = prefix + 'leadFollowUpHistory/history-lead/entries';
  const activity = {type: 'call', text: 'Left a voicemail.', authorUserId: 'lead-editor', authorName: 'Sales rep', createdAt: serverTimestamp()};
  await setDoc(doc(leadEditor, history + '/call'), activity);

  const entries = await getDocs(query(collection(leadReader, history), orderBy('createdAt', 'desc')));
  assert.equal(entries.docs[0].data().text, activity.text);
  for (const outsider of [tech, home, outsideOwner]) await denied(getDoc(doc(outsider, history + '/call')));
  await denied(setDoc(doc(leadReader, history + '/reader'), {...activity, authorUserId: 'lead-reader'}));
  await denied(setDoc(doc(outsideOwner, 'companies/outside/leadFollowUpHistory/history-lead/entries/outside'), {...activity, authorUserId: 'outside-owner'}));
  await denied(setDoc(doc(leadEditor, history + '/forged'), {...activity, authorUserId: 'owner'}));
  await denied(updateDoc(doc(leadEditor, history + '/call'), {text: 'Replaced log'}));
  await denied(deleteDoc(doc(owner, history + '/call')));
});

test('a plan history entry must match the follow-up saved with it', async () => {
  await seeded;
  const notes = doc(leadEditor, prefix + 'leadPrivateNotes/history-lead');
  const history = prefix + 'leadFollowUpHistory/history-lead/entries';
  const plan = {ownerUserId: 'lead-editor', ownerName: 'Sales rep', nextAction: 'Discuss quote', nextContactAt: new Date('2026-12-22T12:00:00Z')};
  const entry = {type: 'plan', plan, previousAction: 'Send quote', authorUserId: 'lead-editor', authorName: 'Sales rep', createdAt: serverTimestamp()};
  await denied(setDoc(doc(leadEditor, history + '/standalone'), entry));

  const savePlan = writeBatch(leadEditor);
  savePlan.set(notes, {salesFollowUp: {...plan, updatedAt: serverTimestamp(), updatedByUserId: 'lead-editor'}}, {merge: true});
  savePlan.set(doc(leadEditor, history + '/new-plan'), entry);
  await savePlan.commit();
  const savedEntry = (await getDoc(doc(leadReader, history + '/new-plan'))).data();
  assert.equal(savedEntry.plan.nextAction, plan.nextAction);
  assert.equal(savedEntry.previousAction, 'Send quote');
  assert.equal((await getDoc(notes)).data().notes, 'Retain the lead notes');
});

test('the first plan can create private notes and a history entry together', async () => {
  await seeded;
  const plan = {ownerUserId: 'lead-editor', ownerName: 'Sales rep', nextAction: 'Call about service', nextContactAt: null};
  const notes = doc(leadEditor, prefix + 'leadPrivateNotes/new-history-lead');
  const history = doc(leadEditor, prefix + 'leadFollowUpHistory/new-history-lead/entries/first-plan');
  const firstSave = writeBatch(leadEditor);
  firstSave.set(notes, {companyId: 'company', salesFollowUp: {...plan, updatedAt: serverTimestamp(), updatedByUserId: 'lead-editor'}});
  firstSave.set(history, {type: 'plan', plan, previousAction: '', authorUserId: 'lead-editor', authorName: 'Sales rep', createdAt: serverTimestamp()});
  await firstSave.commit();
  assert.deepEqual((await getDoc(history)).data().plan, plan);
});
test('company clients cannot set or bypass a first-payment routing hold directly', async () => {
  await seeded;
  const assigned = {customerId: 'new', serviceLocationId: 'pending', techId: 'tech', day: 'Monday'};
  await denied(updateDoc(doc(owner, prefix + 'serviceLocations/pending'), {onboardingRoutingPaymentHolds: []}));
  await denied(updateDoc(doc(owner, 'salesAgreements/agreement'), {onboardingRequirePaymentBeforeRouting: true}));
  await denied(setDoc(doc(owner, prefix + 'recurringServiceStop/blocked'), assigned));
  await setDoc(doc(owner, prefix + 'recurringServiceStop/routable'), {...assigned, serviceLocationId: 'ready'});
  await denied(updateDoc(doc(owner, prefix + 'recurringServiceStop/routable'), {serviceLocationId: 'pending'}));
  await setDoc(doc(owner, prefix + 'recurringServiceStop/unassigned'), {customerId: 'new', serviceLocationId: 'pending'});
});
test('the predicted route and its processing status can only be written by the server', async () => {
  await seeded;
  const predictedRouteAssignment = { day: 'Monday', technicianId: 'tech' };
  await denied(updateDoc(doc(owner, 'salesAgreements/agreement'), { predictedRouteAssignment }));
  await denied(updateDoc(doc(owner, 'salesAgreements/agreement'), { routingSetupIssue: 'forged' }));
  await denied(setDoc(doc(owner, 'salesAgreements/forged-prediction'), { companyId: 'company', customerId: 'new', status: 'draft', predictedRouteAssignment }));
});
after(async () => {
  for (const {app, store} of clients) {await terminate(store); await deleteApp(app);}
  await admin.app().delete();
});
