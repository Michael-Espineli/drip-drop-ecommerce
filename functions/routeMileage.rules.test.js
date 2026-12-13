const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const admin = require('firebase-admin');
const { createRouteMileage } = require('./routeMileage');
const { initializeApp, deleteApp } = require('firebase/app');
const { connectFirestoreEmulator, deleteField, doc, getFirestore, terminate, updateDoc } = require('firebase/firestore');

if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('This test requires the local Firestore emulator.');
const projectId = 'demo-dripdrop-workflow';
const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
const db = admin.initializeApp({ projectId }).firestore();
const clients = [];
const company = 'companies/mileage-test';
const settings = company + '/settings/companyWide';
const route = uid => company + '/activeRoutes/' + uid;

function client(uid) {
  const app = initializeApp({ projectId, apiKey: 'local-test' }, uid);
  const firestore = getFirestore(app);
  connectFirestoreEmulator(firestore, host, Number(port), { mockUserToken: { sub: uid, user_id: uid } });
  clients.push({ app, firestore });
  return firestore;
}

test('required employee mileage is enforced for direct native and manager closeouts', async () => {
  const employee = client('mileage-employee');
  const contractor = client('mileage-contractor');
  const owner = client('mileage-owner');
  const records = {
    [company]: { ownerId: 'mileage-owner' },
    [settings]: { requireEmployeeRouteMileage: true },
    'users/mileage-employee/userAccess/mileage-test': { roleId: 'tech', companyUserDocId: 'employee-record', workerType: 'Contractor' },
    'users/mileage-contractor/userAccess/mileage-test': { roleId: 'tech' },
    [company + '/companyUsers/employee-record']: { userId: 'mileage-employee', workerType: 'Employee' },
    [company + '/companyUsers/mileage-contractor']: { userId: 'mileage-contractor', workerType: 'Contractor' },
    [route('mileage-employee')]: { techId: 'mileage-employee', status: 'In Progress', startMileage: 100 },
    [route('mileage-contractor')]: { techId: 'mileage-contractor', status: 'In Progress' },
  };
  const batch = db.batch();
  Object.entries(records).forEach(([path, fields]) => batch.set(db.doc(path), fields));
  await batch.commit();
  const close = { status: 'Finished', endTime: new Date() };
  const denied = (action) => assert.rejects(action, (e) => e.code === 'permission-denied');
  await denied(() => updateDoc(doc(employee, settings), { requireEmployeeRouteMileage: false }));
  await denied(() => updateDoc(doc(employee, route('mileage-employee')), close));
  await denied(() => updateDoc(doc(owner, route('mileage-employee')), close));
  await updateDoc(doc(contractor, route('mileage-contractor')), close);
  await updateDoc(doc(employee, route('mileage-employee')), { ...close, endMilage: 150 });
  await denied(() => updateDoc(doc(employee, route('mileage-employee')), { endMilage: deleteField() }));
  await db.doc(route('mileage-employee')).update({ completedAt: new Date(), operationStatus: 'Finished', mileageStatus: 'Complete' });
  await updateDoc(doc(employee, route('mileage-employee')), {
    status: 'In Progress', endTime: deleteField(), endMilage: deleteField(),
    completedAt: deleteField(), operationStatus: deleteField(), mileageStatus: deleteField(),
  });
  await updateDoc(doc(owner, settings), { requireEmployeeRouteMileage: false });
  await updateDoc(doc(employee, route('mileage-employee')), close);
});

test('a route closeout saves the personal odometer in the member record and prefills the next route', async () => {
  const uid = 'local-personal-driver';
  const auth = { uid };
  const companyId = 'local-personal-mileage';
  const companyRef = db.collection('companies').doc(companyId);
  const memberRef = companyRef.collection('companyUsers').doc('membership');
  const routeRef = companyRef.collection('activeRoutes').doc('today');
  const nextRef = companyRef.collection('activeRoutes').doc('tomorrow');
  const serviceDate = new Date('2026-11-23T08:00:00Z');
  const nextDate = new Date('2026-11-24T08:00:00Z');
  const now = new Date('2026-11-23T19:00:00Z');
  const batch = db.batch();
  batch.set(companyRef, { ownerId: 'manager', timeZone: 'America/Los_Angeles' });
  batch.set(db.doc(`users/${uid}/userAccess/${companyId}`), { roleId: 'tech' });
  batch.set(memberRef, { userId: uid, status: 'Active', workerType: 'Employee', routeVehicleAccess: 'personal' });
  batch.set(routeRef, { techId: uid, date: serviceDate, status: 'Did Not Start' });
  batch.set(nextRef, { techId: uid, date: nextDate, status: 'Did Not Start' });
  await batch.commit();

  const command = createRouteMileage(db, () => now);
  const call = (action, values = {}, routeId = routeRef.id) => command({ auth, data: { action, companyId, routeId, ...values } });
  await call('savePersonalVehicle', { personalVehicle: { nickName: 'My Van', plate: 'ABC 123', miles: 45 } });
  await call('start', { vehicleSelection: 'personal', startMileage: 45 });
  await call('finish', { endMileage: 62 });
  const [member, savedRoute] = await Promise.all([memberRef.get(), routeRef.get()]);
  assert.equal(member.get('routeVehicleAccess'), 'personal');
  assert.equal(member.get('personalVehicle.miles'), 62);
  assert.equal(savedRoute.get('distanceMiles'), 17);
  assert.equal(savedRoute.get('personalVehicleOwnerId'), uid);
  const choices = await call('vehicles', {}, nextRef.id);
  assert.deepEqual(choices.options, [{ selection: 'personal', label: 'My Van (ABC 123)', previousMileage: 62 }]);
});

after(async () => {
  for (const { app, firestore } of clients) {
    await terminate(firestore);
    await deleteApp(app);
  }
  await admin.app().delete();
});
