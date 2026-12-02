const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const admin = require('firebase-admin');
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

after(async () => {
  for (const { app, firestore } of clients) {
    await terminate(firestore);
    await deleteApp(app);
  }
  await admin.app().delete();
});
