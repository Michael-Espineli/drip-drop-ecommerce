const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const admin = require('firebase-admin');
const { initializeApp, deleteApp } = require('firebase/app');
const { getFirestore, connectFirestoreEmulator, doc, getDoc, setDoc, updateDoc, deleteDoc, getDocs, collection, query, or, where, writeBatch, arrayUnion, arrayRemove, serverTimestamp, terminate } = require('firebase/firestore');
const { syncAssignmentTodo } = require('./assignmentTodos');
if (!process.env.FIRESTORE_EMULATOR_HOST) throw Error('Local emulator required.');
const projectId = 'demo-company-permissions';
admin.initializeApp({ projectId }); const db = admin.firestore(), clients = [];
function client(uid, token = {}) {
  const app = initializeApp({ projectId, apiKey: 'local-test' }, uid), store = getFirestore(app);
  const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
  connectFirestoreEmulator(store, host, Number(port), { mockUserToken: { sub: uid, user_id: uid, email: `${uid}@example.test`, email_verified: true, ...token } });
  clients.push({ app, store }); return store;
}
const empty = client('empty'), tech = client('tech'), crud = client('crud'), creator = client('creator'), editor = client('editor'), owner = client('owner'), platform = client('platform', { admin: true }), revoked = client('revoked'), outsider = client('outsider'), reader = client('reader'), author = client('author');
const stopEditor = client('stop-editor');
const superMaster = client('yRV5Ie18rrUSxT6UkWctPc99lMJ2');
const p = 'companies/company/';
const seeded = (async () => {
  const records = {
    'companies/company': { ownerId: 'owner' },
    'companies/foreign': { ownerId: 'foreign-owner' },
    'featureFlags/feature_flag_001': { enabled: false },
    'users/empty': { id: 'empty', accountType: 'Company' }, 'users/outsider': { id: 'outsider', accountType: 'Client' },
    [p + 'customers/customer']: { firstName: 'Private' },
    [p + 'serviceLocations/site']: { customerId: 'customer' },
    [p + 'serviceStops/own']: { techId: 'tech', operationStatus: 'Not Finished' },
    [p + 'serviceStops/other']: { techId: 'other', operationStatus: 'Not Finished' },
    [p + 'serviceStops/own/tasks/task']: { workerId: 'tech', status: 'Scheduled' },
    [p + 'recurringServiceStop/checklist']: { serviceLocationId: 'site' },
    [p + 'technicianRates/other']: { technicianId: 'other', amountCents: 1000 },
    [p + 'technicianPayLineItems/own']: { technicianId: 'tech', totalAmountCents: 5000 },
    [p + 'technicianPayLineItems/other']: { technicianId: 'other', totalAmountCents: 1000 },
    [p + 'companyUsers/empty']: { userId: 'empty', roleId: 'empty', roleName: 'Custom', status: 'Active' },
    [p + 'settings/emailConfiguration']: { emailIsOn: false },
    [p + 'roles/existing']: { name: 'Ordinary', permissionIdList: [] },
    [p + 'roles/1']: { name: 'Owner', permissionIdList: [] },
    [p + 'todoItems/own']: { assignedToUserId: 'tech', name: 'Own task' },
    [p + 'todoItems/other']: { assignedToUserId: 'other', name: 'Other task' },
    [p + 'todoBoards/dispatch']: { memberCompanyUserDocIds: ['tech-doc'], memberUserIds: ['owner', 'author'], name: 'Dispatch' },
    [p + 'todoBoards/private']: { memberUserIds: ['other'], name: 'Private board' },
    [p + 'todoItems/dispatch']: { boardId: 'dispatch', boardShared: true, scope: 'team', assignedToUserId: '', assignedByUserId: '', createdByUserId: 'owner' },
    [p + 'todoItems/private']: { boardId: 'private', boardMemberUserIds: ['tech'], assignedToUserId: 'other' },
    [p + 'todoItems/private-assigned']: { boardId: 'private', assignedToUserId: 'tech-doc', assignedByUserId: 'author', boardShared: false },
    [p + 'todoItems/private-on-dispatch']: { boardId: 'dispatch', assignedToUserId: 'other', assignedByUserId: 'author', boardShared: false },
    'chats/private': { companyId: 'company', senderCompanyId: 'company', receiverCompanyId: 'foreign', participantIds: ['author', 'tech'] },
    'messages/private': { chatId: 'private', senderId: 'author', senderCompanyId: 'company', receiverId: 'tech', text: 'Original' },
  };
  const roles = { empty: [], tech: require('./companyRoleSeeds').seedPermissions('Tech'), crud: ['10','12','14','16','40','44','260','264','830','834'], creator: ['860','862'], editor: ['860','864'], reader: ['300'], author: [], 'todo-manager': ['310'], 'stop-editor': ['240', '244'] };
  for (const [uid, ids] of Object.entries(roles)) {
    records[`users/${uid}/userAccess/company`] = { roleId: uid, roleName: 'Custom', status: 'Active' };
    records[p + 'roles/' + uid] = { name: 'Custom', permissionIdList: ids };
  }
  Object.assign(records['users/tech/userAccess/company'], { companyUserId: 'tech-company', companyUserDocId: 'tech-doc' });
  records['users/revoked/userAccess/company'] = { roleId: 'crud', roleName: 'Manager', active: false, status: 'Active', accessStatus: 'Revoked' };
  const batch = db.batch(); Object.entries(records).forEach(([key, value]) => batch.set(db.doc(key), value)); await batch.commit();
})();
const denied = fn => assert.rejects(fn, error => error.code === 'permission-denied');

test('company ownership and transfer records can only be changed by the server', async () => {
  await seeded;
  const transfer = `${p}ownershipTransfers/server-record`;
  await db.doc(transfer).set({ fromUserId: 'owner', toUserId: 'tech', status: 'pending' });
  await updateDoc(doc(owner, 'companies/company'), { name: 'Company' });
  for (const store of [owner, tech, superMaster]) {
    await denied(() => updateDoc(doc(store, 'companies/company'), { ownerId: 'tech' }));
    await denied(() => updateDoc(doc(store, 'companies/company'), { ownershipTransferId: 'server-record' }));
    await denied(() => getDoc(doc(store, transfer)));
    await denied(() => updateDoc(doc(store, transfer), { status: 'accepted' }));
  }
});

test('the ownership callable transfers both roles and owner privileges in Firestore', async () => {
  const companyId = 'ownership-transfer';
  const path = `companies/${companyId}`;
  const batch = db.batch();
  const records = {
    [path]: { ownerId: 'owner', name: 'Ownership Test' },
    [`${path}/roles/1`]: { name: 'Owner', permissionIdList: ['814'] },
    [`${path}/roles/office`]: { name: 'Office', permissionIdList: ['260'] },
    [`${path}/companyUsers/owner-record`]: { userId: 'owner', roleId: '1', status: 'Active' },
    [`${path}/companyUsers/tech-record`]: { userId: 'tech', roleId: 'office', status: 'Active' },
    [`users/owner/userAccess/${companyId}`]: { roleId: '1', roleName: 'Owner' },
    [`users/tech/userAccess/${companyId}`]: { roleId: 'office', roleName: 'Office' },
  };
  Object.entries(records).forEach(([key, value]) => batch.set(db.doc(key), value));
  await batch.commit();
  const { createCompanyOwnershipTransfer } = require('./companyOwnershipTransfer');
  const handler = createCompanyOwnershipTransfer(db, {
    getUser: async uid => ({ uid, email: `${uid}@example.test`, emailVerified: true }),
  });
  const { transfer } = await handler({ auth: { uid: 'owner' }, data: {
    companyId, action: 'request', recipientId: 'tech', formerOwnerRoleId: 'office',
  } });
  await handler({ auth: { uid: 'tech' }, data: { companyId, action: 'accept', transferId: transfer.id } });
  assert.equal((await db.doc(path).get()).data().ownerId, 'tech');
  assert.equal((await db.doc(`users/owner/userAccess/${companyId}`).get()).data().roleId, 'office');
  assert.equal((await db.doc(`users/tech/userAccess/${companyId}`).get()).data().roleId, '1');
  await denied(() => updateDoc(doc(owner, path), { name: 'Former owner change' }));
  await updateDoc(doc(tech, path), { name: 'New owner change' });
});

test('a stop editor can add a scoped task to an existing recurring checklist', async () => {
  await seeded;
  const task = { name: 'Skim', status: 'Not Finished', bodyOfWaterId: 'spa' };
  const path = p + 'recurringServiceStop/checklist/tasks/';
  await setDoc(doc(stopEditor, path + 'spa'), task);
  assert.equal((await getDoc(doc(stopEditor, path + 'spa'))).data().bodyOfWaterId, 'spa');
  await denied(setDoc(doc(tech, path + 'tech'), task));
  await denied(setDoc(doc(stopEditor, p + 'recurringServiceStop/missing/tasks/spa'), task));
  await denied(setDoc(doc(stopEditor, path + 'pay'), { ...task, contractedRate: 900 }));
  await setDoc(doc(tech, p + 'serviceStops/own/tasks/spa'), { ...task, workerId: '' });
  assert.equal((await getDoc(doc(tech, p + 'serviceStops/own/tasks/spa'))).data().bodyOfWaterId, 'spa');
  await denied(setDoc(doc(tech, p + 'serviceStops/other/tasks/spa'), task));
});

test('configured workspace grants revoke assigned Todos and separate approvals from billing', async () => {
  await seeded;
  const worker = client('workspace-worker');
  const rolePath = p + 'roles/workspace-test';
  const approvalPath = 'customerPartApprovals/workspace-test';
  const todoPath = p + 'todoItems/workspace-test';
  const batch = db.batch();
  for (const [path, data] of Object.entries({
    'users/workspace-worker/userAccess/company': { roleId: 'workspace-test', roleName: 'Workspace Test', status: 'Active' },
    [rolePath]: { name: 'Workspace Test', permissionIdList: ['400'] },
    [approvalPath]: { companyId: 'company', customerUserId: 'homeowner-workspace-test' },
    [todoPath]: { assignedToUserId: 'workspace-worker' },
  })) batch.set(db.doc(path), data);
  await batch.commit();

  assert.ok((await getDoc(doc(worker, todoPath))).exists());
  assert.ok((await getDoc(doc(worker, approvalPath))).exists());
  await updateDoc(doc(owner, rolePath), { permissionIdList: ['400'], workspacePermissionsConfigured: true });
  await denied(() => getDoc(doc(worker, todoPath)));
  await denied(() => getDocs(query(collection(worker, 'customerPartApprovals'), where('companyId', '==', 'company'))));
  const homeowner = client('homeowner-workspace-test');
  assert.ok((await getDoc(doc(homeowner, approvalPath))).exists());

  await updateDoc(doc(owner, rolePath), { permissionIdList: ['108', '312'] });
  assert.ok((await getDoc(doc(worker, todoPath))).exists());
  assert.equal((await getDocs(query(collection(worker, 'customerPartApprovals'), where('companyId', '==', 'company')))).size, 1);
  await denied(() => updateDoc(doc(worker, approvalPath), { status: 'approved' }));
});

test('finance grants take effect on the next read and keep finished jobs and estimates scoped', async () => {
  await seeded;
  const finance = client('finance-role-user');
  const role = db.doc(p + 'roles/finance-test');
  const records = {
    'users/finance-role-user/userAccess/company': { roleId: 'finance-test', roleName: 'Finance Test', status: 'Active' },
    [role.path]: { name: 'Finance Test', permissionIdList: ['410', '620'] },
    [p + 'workOrders/finance-finished']: { operationStatus: 'Finished' },
    [p + 'workOrders/finance-scheduled']: { operationStatus: 'Scheduled' },
    'salesAgreements/finance-estimate': { companyId: 'company', sourceType: 'oneOffJob' },
    'salesAgreements/finance-agreement': { companyId: 'company', sourceType: 'recurringService' },
    'salesInvoices/finance-test': { companyId: 'company' },
  };
  const batch = db.batch();
  Object.entries(records).forEach(([path, data]) => batch.set(db.doc(path), data));
  await batch.commit();

  const jobs = collection(finance, p + 'workOrders');
  const finishedJobs = query(jobs, where('operationStatus', '==', 'Finished'));
  const agreements = collection(finance, 'salesAgreements');
  const companyAgreements = query(agreements, where('companyId', '==', 'company'));
  const estimates = query(companyAgreements, or(
    where('sourceType', '==', 'oneOffJob'),
    where('rateType', '==', 'oneTime'),
    where('serviceCadence', '==', 'oneTime'),
  ));
  assert.ok((await getDocs(finishedJobs)).docs.some(snapshot => snapshot.id === 'finance-finished'));
  await denied(() => getDocs(jobs));
  await denied(() => getDoc(doc(jobs, 'finance-scheduled')));
  assert.deepEqual((await getDocs(estimates)).docs.map(snapshot => snapshot.id), ['finance-estimate']);
  await denied(() => getDocs(companyAgreements));
  await denied(() => getDoc(doc(finance, 'salesInvoices/finance-test')));

  await role.update({ permissionIdList: ['400'] });
  await denied(() => getDocs(finishedJobs));
  assert.ok((await getDoc(doc(finance, 'salesInvoices/finance-test'))).exists());

  await role.update({ permissionIdList: [] });
  await denied(() => getDocs(estimates));
  await denied(() => getDoc(doc(finance, 'salesInvoices/finance-test')));
});
test('only platform admins can read and save a valid dashboard cost estimate', async () => {
  const settingsPath = 'adminDashboardSettings/operatingCosts';
  const values = { otherCostsCents: 30000, updatedAt: serverTimestamp() };
  const estimate = doc(platform, settingsPath);
  await setDoc(estimate, values);
  assert.equal((await getDoc(estimate)).data().otherCostsCents, 30000);
  await denied(() => getDoc(doc(owner, settingsPath)));
  await denied(() => setDoc(doc(owner, settingsPath), values));
  await denied(() => updateDoc(estimate, { otherCostsCents: -1, updatedAt: serverTimestamp() }));
  await denied(() => updateDoc(estimate, { otherCostsCents: 2.5, updatedAt: serverTimestamp() }));
  await updateDoc(estimate, { otherCostsCents: 0, updatedAt: serverTimestamp() });
  assert.equal((await getDoc(estimate)).data().otherCostsCents, 0);
});
test('platform admins can list company history without company membership', async () => {
  await seeded;
  const history = p + 'companyHistory';
  const entry = { description: 'Billing reset completed.', date: new Date('2026-10-01') };
  await db.doc(history + '/billing-reset').set(entry);
  assert.equal((await getDocs(collection(platform, history))).size, 1);
  assert.equal((await getDocs(collection(owner, history))).size, 1);
  await denied(() => getDocs(collection(outsider, history)));
  await denied(() => setDoc(doc(platform, history + '/new-entry'), entry));
});
test('profile create/update cannot grant platform authority; trusted claims can administer flags', async () => {
  await seeded;
  await denied(() => updateDoc(doc(outsider, 'users/outsider'), { accountType: 'Admin' }));
  await denied(() => setDoc(doc(client('new-profile'), 'users/new-profile'), { id: 'new-profile', accountType: 'Admin' }));
  await updateDoc(doc(outsider, 'users/outsider'), { firstName: 'Updated' });
  await denied(() => updateDoc(doc(outsider, 'featureFlags/feature_flag_001'), { enabled: true }));
  await updateDoc(doc(platform, 'featureFlags/feature_flag_001'), { enabled: true });
});
test('customer CRUD requires its action grants and remains company scoped', async () => {
  await seeded;
  for (const store of [empty, revoked, outsider]) {
    await denied(() => getDoc(doc(store, p + 'customers/customer')));
    await denied(() => updateDoc(doc(store, p + 'customers/customer'), { firstName: 'Forbidden' }));
    await denied(() => setDoc(doc(store, p + 'customers/forged'), { firstName: 'Forbidden' }));
    await denied(() => deleteDoc(doc(store, p + 'customers/customer')));
  }
  await getDoc(doc(crud, p + 'customers/customer')); await setDoc(doc(crud, p + 'customers/created'), { firstName: 'Created' });
  await updateDoc(doc(crud, p + 'customers/created'), { firstName: 'Updated' }); await deleteDoc(doc(crud, p + 'customers/created'));
  await denied(() => setDoc(doc(crud, 'companies/foreign/customers/forged'), { firstName: 'Forbidden' }));
});
test('assigned technician completes own stop/task but not another stop, assignment or pay', async () => {
  await seeded; await updateDoc(doc(tech, p + 'serviceStops/own'), { operationStatus: 'Finished' });
  await updateDoc(doc(tech, p + 'serviceStops/own/tasks/task'), { status: 'Finished' });
  await denied(() => updateDoc(doc(tech, p + 'serviceStops/other'), { operationStatus: 'Finished' }));
});
test('assignment and payroll fields stay protected from ordinary workers', async () => {
  await seeded;
  await denied(() => updateDoc(doc(tech, p + 'serviceStops/own'), { techId: 'other' }));
  await denied(() => updateDoc(doc(tech, p + 'serviceStops/own'), { manualPayOverrideCents: 999999 }));
  await denied(() => updateDoc(doc(tech, p + 'technicianRates/other'), { amountCents: 999999 }));
});
test('direct invitation and membership privilege writes are server-only', async () => {
  await seeded;
  await denied(() => setDoc(doc(empty, 'invites/forged'), { companyId: 'company', roleId: '1', roleName: 'Manager' }));
  await denied(() => updateDoc(doc(empty, p + 'companyUsers/empty'), { roleName: 'Manager' }));
  await denied(() => updateDoc(doc(crud, p + 'companyUsers/empty'), { roleId: '1' }));
  await denied(() => updateDoc(doc(empty, 'users/empty/userAccess/company'), { roleName: 'Manager' }));
});
test('role creation, editing and deletion are distinct and cannot increase authority', async () => {
  await seeded;
  await setDoc(doc(creator, p + 'roles/new'), { name: 'Ordinary', permissionIdList: [] });
  await denied(() => updateDoc(doc(creator, p + 'roles/new'), { name: 'Changed' }));
  await denied(() => deleteDoc(doc(creator, p + 'roles/new')));
  await updateDoc(doc(editor, p + 'roles/existing'), { name: 'Changed' });
  await denied(() => setDoc(doc(editor, p + 'roles/by-editor'), { name: 'Ordinary', permissionIdList: [] }));
  await denied(() => updateDoc(doc(editor, p + 'roles/existing'), { permissionIdList: ['424'] }));
  await denied(() => updateDoc(doc(editor, p + 'roles/editor'), { permissionIdList: [] }));
  await denied(() => updateDoc(doc(editor, p + 'roles/1'), { name: 'Changed' }));
  await setDoc(doc(owner, p + 'roles/owner-created'), { name: 'Payroll', permissionIdList: ['420','424'] });
});
test('role alert preferences follow the existing role edit rules', async () => {
  await seeded;
  const role = p + 'roles/existing';
  const mute = { 'mutedAlertCategories.repairRequests': true };
  await denied(() => updateDoc(doc(tech, role), mute));
  await denied(() => updateDoc(doc(editor, p + 'roles/editor'), mute));
  await denied(() => updateDoc(doc(editor, p + 'roles/1'), mute));
  await denied(() => updateDoc(doc(owner, role), { mutedAlertCategories: ['repairRequests'] }));
  await denied(() => updateDoc(doc(owner, role), { mutedAlertCategories: { repairRequests: false } }));
  await denied(() => updateDoc(doc(owner, role), { mutedAlertCategories: { unknownCategory: true } }));
  await updateDoc(doc(editor, role), mute);
  assert.deepEqual((await getDoc(doc(editor, role))).data().mutedAlertCategories, { repairRequests: true });
});
test('seeded technician has no role administration, payroll management or invitation grants', async () => {
  await seeded; const ids = require('./companyRoleSeeds').seedPermissions('Tech');
  for (const id of ['262','264','266','862','864','866','420','424','890']) assert.ok(!ids.includes(id));
  await denied(() => updateDoc(doc(tech, p + 'roles/tech'), { permissionIdList: ['424'] }));
});
test('only the new Owner role has company inbox access by default', () => {
  const { seedPermissions } = require('./companyRoleSeeds');
  assert.equal(seedPermissions('Owner').includes('300'), true);
  for (const name of ['Tech', 'Office', 'Manager', 'Admin']) {
    assert.equal(seedPermissions(name).includes('300'), false);
  }
});

test('chat participants and 300 readers cannot alter other senders or rewrite chat identity', async () => {
  await seeded; await denied(() => getDoc(doc(empty, 'chats/private'))); await denied(() => getDoc(doc(empty, 'messages/private')));
  for (const store of [tech, reader]) {
    await getDoc(doc(store, 'chats/private')); await getDoc(doc(store, 'messages/private'));
    await denied(() => updateDoc(doc(store, 'messages/private'), { text: 'Forged' }));
    await denied(() => deleteDoc(doc(store, 'messages/private')));
    await denied(() => updateDoc(doc(store, 'chats/private'), { participantIds: ['empty'] }));
    await updateDoc(doc(store, 'chats/private'), {
      readByUserIds: arrayUnion(store === tech ? 'tech' : 'reader'),
      userWhoHaveNotRead: arrayRemove(store === tech ? 'tech' : 'reader'),
    });
  }
  await updateDoc(doc(author, 'messages/private'), { text: 'Author edit' });
});
test('messaging flag gates whole sends, and permission 300 supports authored company replies', async () => {
  await seeded;
  const flag = db.doc('featureFlags/feature_flag_001');
  const chatRef = doc(outsider, 'chats/customer-thread');
  const message = {
    chatId: 'customer-thread', senderId: 'outsider', message: 'Test appointment question',
  };
  const sendFirst = async () => {
    const batch = writeBatch(outsider);
    batch.set(chatRef, {
      participantIds: ['outsider', 'author'], participantCompanyIds: ['company'],
      companyId: 'company', receiverCompanyId: 'company', lastMessageId: 'first-customer-message',
      userWhoHaveNotRead: ['author'], readByUserIds: ['outsider'], companyIdsWhoHaveNotRead: ['company'],
    });
    batch.set(doc(outsider, 'messages/first-customer-message'), message);
    batch.set(doc(outsider, 'users/author/alerts/test-message'), {
      source: 'chat', sourceId: 'first-customer-message', recipientUserId: 'author', chatId: message.chatId,
    });
    batch.set(doc(outsider, 'companies/company/alerts/test-message'), {
      source: 'chat', sourceId: 'first-customer-message', recipientCompanyId: 'company', chatId: message.chatId,
      title: 'New company message', name: 'New company message',
      message: 'Open Messages to read this conversation.', description: 'Open Messages to read this conversation.',
    });
    await batch.commit();
  };
  await flag.update({ enabled: false });
  try {
    await denied(sendFirst);
    await denied(() => getDoc(doc(author, 'chats/private')));
    assert.equal((await db.doc('messages/first-customer-message').get()).exists, false);
    await flag.update({ enabled: true });
    await sendFirst();
    await denied(() => getDoc(doc(empty, 'chats/customer-thread')));
    await denied(() => updateDoc(doc(reader, 'chats/customer-thread'), { userWhoHaveNotRead: [] }));
    const companyInbox = await getDocs(query(collection(reader, 'chats'), where('receiverCompanyId', '==', 'company')));
    assert.ok(companyInbox.docs.some((record) => record.id === 'customer-thread'));

    await updateDoc(doc(reader, 'chats/customer-thread'), { readByUserIds: arrayUnion('reader') });
    assert.deepEqual((await getDoc(chatRef)).data().companyIdsWhoHaveNotRead, ['company']);
    await denied(() => updateDoc(doc(reader, 'chats/customer-thread'), { companyIdsWhoHaveNotRead: [] }));
    await denied(() => getDocs(query(collection(tech, 'chats'), where('companyId', '==', 'company'))));
    const batch = writeBatch(reader);
    batch.update(doc(reader, 'chats/customer-thread'), {
      lastMessage: 'Reply from staff', lastMessageId: 'staff-reply',
      userWhoHaveNotRead: ['outsider'], companyIdsWhoHaveNotRead: [], readByUserIds: ['reader'],
    });
    batch.set(doc(reader, 'messages/staff-reply'), {
      chatId: message.chatId, senderId: 'reader', senderCompanyId: 'company', message: 'Reply from staff',
    });
    await batch.commit();
    const answered = (await getDoc(chatRef)).data();
    assert.deepEqual(answered.participantIds, ['outsider', 'author']);
    assert.deepEqual(answered.companyIdsWhoHaveNotRead, []);
    assert.equal((await getDoc(doc(outsider, 'messages/staff-reply'))).data().senderId, 'reader');
  } finally {
    await flag.update({ enabled: true });
  }
});
test('todo and own-pay access do not grant company-wide data', async () => {
  await seeded; await getDoc(doc(tech, p + 'todoItems/own')); await denied(() => getDoc(doc(tech, p + 'todoItems/other')));
  await getDocs(query(collection(tech, p + 'technicianPayLineItems'), where('technicianId', '==', 'tech')));
  await denied(() => getDoc(doc(tech, p + 'technicianPayLineItems/other')));
});
test('todo access separates private assignments from shared board tasks', async () => {
  await seeded;
  const tasks = collection(tech, p + 'todoItems');
  const boards = collection(tech, p + 'todoBoards');
  const ids = ['tech', 'tech-company', 'tech-doc'];
  const resultIds = async source => (await getDocs(source)).docs.map(document => document.id).sort();
  const sharedTasks = query(tasks, where('boardId', '==', 'dispatch'), where('boardShared', '==', true));
  const byAuthor = query(collection(author, p + 'todoItems'), where('assignedByUserId', '==', 'author'));
  assert.deepEqual(await resultIds(query(tasks, where('assignedToUserId', 'in', ids))), ['own', 'private-assigned']);
  assert.deepEqual(await resultIds(byAuthor), ['private-assigned', 'private-on-dispatch']);
  assert.deepEqual(await resultIds(query(boards, where('memberCompanyUserDocIds', 'array-contains-any', ids))), ['dispatch']);
  assert.deepEqual(await resultIds(sharedTasks), ['dispatch']);
  await denied(() => getDocs(tasks));
  await denied(() => getDocs(query(tasks, where('boardId', '==', 'dispatch'))));
  await denied(() => getDocs(query(tasks, where('assignedByUserId', '==', 'author'))));
  await denied(() => getDoc(doc(tech, p + 'todoItems/private-on-dispatch')));
  await denied(() => getDoc(doc(tech, p + 'todoItems/private')));
  await denied(() => getDoc(doc(tech, p + 'todoBoards/private')));
  await denied(() => getDoc(doc(revoked, p + 'todoItems/dispatch')));
  await denied(() => getDoc(doc(owner, p + 'todoItems/private-on-dispatch')));
  const todoManager = client('todo-manager');
  await denied(() => getDocs(collection(todoManager, p + 'todoItems')));
  await denied(() => getDocs(collection(todoManager, p + 'todoBoards')));
  await denied(() => getDoc(doc(todoManager, p + 'todoItems/private-on-dispatch')));

  await updateDoc(doc(tech, p + 'todoItems/private-assigned'), { status: 'done' });
  await updateDoc(doc(tech, p + 'todoItems/dispatch'), { status: 'inProgress' });
  await denied(() => updateDoc(doc(tech, p + 'todoItems/private-assigned'), { assignedToUserId: 'other' }));
  await denied(() => updateDoc(doc(tech, p + 'todoItems/dispatch'), { assignedToUserId: 'other' }));
  await denied(() => updateDoc(doc(tech, p + 'todoItems/dispatch'), { boardId: 'private' }));
  await denied(() => setDoc(doc(tech, p + 'todoItems/forged-assigner'), {
    createdByUserId: 'tech', assignedByUserId: 'author', assignedToUserId: 'other', boardShared: false, scope: 'specific',
  }));
  const claimable = doc(tech, p + 'todoItems/claimable');
  await setDoc(claimable, { boardId: 'dispatch', boardShared: true, scope: 'team', createdByUserId: 'tech' });
  assert.ok((await getDoc(doc(owner, p + 'todoItems/claimable'))).exists());
  await updateDoc(claimable, { boardShared: false, scope: 'me', assignedToUserId: 'tech', assignedByUserId: 'tech' });
  await denied(() => getDoc(doc(owner, p + 'todoItems/claimable')));
  await deleteDoc(claimable);
  const created = doc(tech, p + 'todoItems/assigned-out');
  await setDoc(created, {
    createdByUserId: 'tech', assignedByUserId: 'tech', assignedToUserId: 'author', boardShared: false, scope: 'specific', boardId: 'dispatch',
  });
  await denied(() => setDoc(doc(tech, p + 'todoItems/forged-me'), {
    createdByUserId: 'tech', assignedByUserId: 'tech', assignedToUserId: 'author', boardShared: false, scope: 'me',
  }));
  assert.ok((await getDoc(doc(author, p + 'todoItems/assigned-out'))).exists());
  assert.deepEqual(await resultIds(query(tasks, where('assignedByUserId', '==', 'tech'))), ['assigned-out']);
  assert.deepEqual(await resultIds(sharedTasks), ['dispatch']);
  await updateDoc(created, { assignedToUserId: 'tech' });
  await denied(() => getDoc(doc(author, p + 'todoItems/assigned-out')));
  await denied(() => setDoc(doc(tech, p + 'alerts/public-todo'), {
    source: 'todoList', type: 'todo_reminder', title: 'Private todo title',
  }));

  const dispatch = doc(owner, p + 'todoBoards/dispatch');
  try {
    await updateDoc(dispatch, { memberCompanyUserDocIds: [] });
    await denied(() => getDocs(sharedTasks));
    await denied(() => getDoc(doc(tech, p + 'todoItems/dispatch')));
    assert.ok((await getDoc(doc(tech, p + 'todoItems/private-assigned'))).exists());
    assert.ok((await getDoc(created)).exists());
    await updateDoc(dispatch, { memberUserIds: ['owner', 'author', 'tech'] });
    assert.deepEqual(await resultIds(sharedTasks), ['dispatch']);
  } finally {
    await updateDoc(dispatch, { memberUserIds: ['owner', 'author'], memberCompanyUserDocIds: ['tech-doc'] });
  }
});

test('todo privacy migration keeps legacy assignments and redacts public reminder copies', async () => {
  const { migrateCompany } = require('../scripts/migrate-todo-privacy.cjs');
  const company = db.doc('companies/todo-privacy-migration');
  await company.set({ ownerId: 'owner' });
  const [shared, assigned, personal, alert] = ['todoItems/shared', 'todoItems/assigned', 'todoItems/personal', 'alerts/reminder'].map(path => db.doc(company.path + '/' + path));
  const setup = db.batch();
  setup.set(company.collection('todoBoards').doc('dispatch'), { memberUserIds: ['owner'] });
  setup.set(company.collection('companyUsers').doc('tech-doc'), { userId: 'tech' });
  setup.set(shared, { scope: 'team', boardId: 'dispatch' });
  setup.set(assigned, { scope: 'team', boardId: 'dispatch', assignedTechId: 'tech-doc', creatorId: 'author' });
  setup.set(personal, { scope: 'me', createdByUserId: 'owner' });
  setup.set(alert, { source: 'todoList', type: 'todo_reminder', title: 'Private task', description: 'Private notes' });
  await setup.commit();

  assert.deepEqual(await migrateCompany(company, { apply: false }), { private: 2, shared: 1, missingAssignee: 0, publicReminders: 1 });
  assert.equal((await assigned.get()).data().assignedToUserId, undefined);
  await migrateCompany(company, { apply: true });
  assert.equal((await shared.get()).data().boardShared, true);
  assert.equal((await personal.get()).data().assignedToUserId, 'owner');
  const task = (await assigned.get()).data();
  assert.equal(task.assignedToUserId, 'tech');
  assert.equal(task.assignedByUserId, 'author');
  assert.equal(task.boardShared, false);
  assert.equal((await alert.get()).data().description, undefined);
  const backupRoot = `todoPrivacyMigrationBackups/${company.id}`;
  const alertBackup = `${backupRoot}/alerts/${alert.id}`;
  assert.equal((await db.doc(`${backupRoot}/todoItems/${assigned.id}`).get()).data().original.assignedTechId, 'tech-doc');
  assert.equal((await db.doc(alertBackup).get()).data().original.description, 'Private notes');
  for (const user of [owner, tech, platform, superMaster]) {
    await denied(() => getDoc(doc(user, alertBackup)));
    await denied(() => deleteDoc(doc(user, alertBackup)));
  }
  assert.deepEqual(await migrateCompany(company, { apply: true }), { private: 0, shared: 0, missingAssignee: 0, publicReminders: 0 });
});
test('only a server-verified reply inbox lets an authorized editor turn on company email', async () => {
  await seeded;
  const settingsPath = p + 'settings/emailConfiguration';
  const inbox = 'office@example.test';
  await denied(() => updateDoc(doc(owner, settingsPath), { emailIsOn: true }));
  await denied(() => updateDoc(doc(crud, settingsPath), { verifiedReplyToEmail: inbox, replyToEmail: inbox, emailIsOn: true }));
  await denied(() => setDoc(doc(client('foreign-owner'), 'companies/foreign/settings/emailConfiguration'), { emailIsOn: true }));
  await denied(() => setDoc(doc(owner, 'companyEmailVerifications/company'), { codeHash: 'fake' }));
  await db.doc(settingsPath).update({ emailIsOn: true, replyToEmail: inbox });
  await denied(() => updateDoc(doc(crud, settingsPath), { emailBody: 'Locked until verified' }));
  await denied(() => setDoc(doc(owner, `${settingsPath}/customerConfiguration/customer`), { customerId: 'customer', emailIsOn: true }));
  await denied(() => updateDoc(doc(crud, settingsPath), { replyToEmail: 'other@example.test' }));

  let code;
  const verify = require('./companyEmailVerification').createCompanyEmailVerification({
    db, secret: 'emulator-test', verifySender: async () => true, resolveDelivery: email => ({ actualTo: email }),
    send: async message => { code = message.text.match(/\b\d{6}\b/)[0]; },
  });
  const request = data => ({ auth: { uid: 'crud' }, data: { companyId: 'company', ...data } });
  const { challengeId } = await verify(request({ action: 'request', email: inbox }));
  await denied(() => getDoc(doc(owner, 'companyEmailVerifications/company')));
  await denied(() => getDoc(doc(superMaster, 'companyEmailVerifications/company')));
  assert.deepEqual(await verify(request({ action: 'confirm', challengeId, code })), { verifiedReplyToEmail: inbox, emailIsOn: false });
  await denied(() => updateDoc(doc(empty, settingsPath), { emailIsOn: true }));
  await updateDoc(doc(crud, settingsPath), { emailIsOn: true });
  await denied(() => updateDoc(doc(owner, settingsPath), { replyToEmail: 'other@example.test' }));
  await denied(() => updateDoc(doc(owner, settingsPath), { replyToVerifiedAt: new Date() }));
  await setDoc(doc(owner, `${settingsPath}/customerConfiguration/customer`), { customerId: 'customer', emailIsOn: true });
  await updateDoc(doc(crud, settingsPath), { emailIsOn: false });
});
test('automatic job reviews appear to the current assignee and a superseded review cannot be reopened', async () => {
  await seeded;
  const job = db.doc(p + 'workOrders/assignment-review-test');
  const params = { companyId: 'company', recordId: job.id };
  const assign = async adminId => {
    const before = await job.get();
    await job.set({ adminId }, { merge: true });
    return { params, data: { before, after: await job.get() } };
  };
  const findReview = async () => {
    const marker = await db.doc(p + 'todoAssignmentReviews/job_assignment-review-test').get();
    return p + 'todoItems/' + marker.data().todoId;
  };

  const assigned = await assign('tech');
  await Promise.all([syncAssignmentTodo(db, 'job', assigned), syncAssignmentTodo(db, 'job', assigned)]);
  const first = await findReview();
  assert.equal((await getDoc(doc(tech, first))).data().status, 'open');
  await denied(() => getDoc(doc(owner, first)));

  await syncAssignmentTodo(db, 'job', await assign('owner'));
  const second = await findReview();
  assert.notEqual(first, second);
  await denied(() => updateDoc(doc(tech, first), { status: 'open' }));
  await updateDoc(doc(owner, second), { status: 'done' });
  assert.equal((await getDoc(doc(owner, second))).data().status, 'done');
});

after(async () => { for (const { app, store } of clients) { await terminate(store); await deleteApp(app); } await admin.app().delete(); });
