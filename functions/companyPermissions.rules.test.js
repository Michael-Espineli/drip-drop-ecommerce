const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const admin = require('firebase-admin');
const { initializeApp, deleteApp } = require('firebase/app');
const { getFirestore, connectFirestoreEmulator, doc, getDoc, setDoc, updateDoc, deleteDoc, getDocs, collection, query, or, where, writeBatch, arrayUnion, arrayRemove, serverTimestamp, terminate } = require('firebase/firestore');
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
    [p + 'technicianRates/other']: { technicianId: 'other', amountCents: 1000 },
    [p + 'technicianPayLineItems/own']: { technicianId: 'tech', totalAmountCents: 5000 },
    [p + 'technicianPayLineItems/other']: { technicianId: 'other', totalAmountCents: 1000 },
    [p + 'companyUsers/empty']: { userId: 'empty', roleId: 'empty', roleName: 'Custom', status: 'Active' },
    [p + 'settings/emailConfiguration']: { emailIsOn: false },
    [p + 'roles/existing']: { name: 'Ordinary', permissionIdList: [] },
    [p + 'roles/1']: { name: 'Owner', permissionIdList: [] },
    [p + 'todoItems/own']: { assignedToUserId: 'tech', name: 'Own task' },
    [p + 'todoItems/other']: { assignedToUserId: 'other', name: 'Other task' },
    [p + 'todoBoards/dispatch']: { memberCompanyUserDocIds: ['tech-doc'], name: 'Dispatch' },
    [p + 'todoBoards/private']: { memberUserIds: ['other'], name: 'Private board' },
    [p + 'todoItems/dispatch']: { boardId: 'dispatch', assignedToUserId: 'other' },
    [p + 'todoItems/private']: { boardId: 'private', boardMemberUserIds: ['tech'], assignedToUserId: 'other' },
    [p + 'todoItems/private-assigned']: { boardId: 'private', assignedToCompanyUserDocId: 'tech-doc' },
    [p + 'todoItems/legacy-assigned']: { assignedTechId: 'tech-company', boardId: 'deleted-board' },
    [p + 'todoItems/legacy-personal']: { scope: 'me', createdByUserId: 'tech' },
    'chats/private': { companyId: 'company', senderCompanyId: 'company', receiverCompanyId: 'foreign', participantIds: ['author', 'tech'] },
    'messages/private': { chatId: 'private', senderId: 'author', senderCompanyId: 'company', receiverId: 'tech', text: 'Original' },
  };
  const roles = { empty: [], tech: require('./companyRoleSeeds').seedPermissions('Tech'), crud: ['10','12','14','16','40','44','260','264','830','834'], creator: ['860','862'], editor: ['860','864'], reader: ['300'], author: [], 'todo-manager': ['310'] };
  for (const [uid, ids] of Object.entries(roles)) {
    records[`users/${uid}/userAccess/company`] = { roleId: uid, roleName: 'Custom', status: 'Active' };
    records[p + 'roles/' + uid] = { name: 'Custom', permissionIdList: ids };
  }
  Object.assign(records['users/tech/userAccess/company'], { companyUserId: 'tech-company', companyUserDocId: 'tech-doc' });
  records['users/revoked/userAccess/company'] = { roleId: 'crud', roleName: 'Manager', active: false, status: 'Active', accessStatus: 'Revoked' };
  const batch = db.batch(); Object.entries(records).forEach(([key, value]) => batch.set(db.doc(key), value)); await batch.commit();
})();
const denied = fn => assert.rejects(fn, error => error.code === 'permission-denied');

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
test('seeded technician has no role administration, payroll management or invitation grants', async () => {
  await seeded; const ids = require('./companyRoleSeeds').seedPermissions('Tech');
  for (const id of ['262','264','266','862','864','866','420','424','890']) assert.ok(!ids.includes(id));
  await denied(() => updateDoc(doc(tech, p + 'roles/tech'), { permissionIdList: ['424'] }));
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

    const batch = writeBatch(reader);
    batch.update(doc(reader, 'chats/customer-thread'), {
      lastMessage: 'Reply from staff', lastMessageId: 'staff-reply',
      userWhoHaveNotRead: ['outsider'], companyIdsWhoHaveNotRead: [], readByUserIds: ['reader'],
    });
    batch.set(doc(reader, 'messages/staff-reply'), {
      chatId: message.chatId, senderId: 'reader', senderCompanyId: 'company', message: 'Reply from staff',
    });
    await batch.commit();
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
test('todo reads use direct assignment and current board membership', async () => {
  await seeded;
  const tasks = collection(tech, p + 'todoItems');
  const boards = collection(tech, p + 'todoBoards');
  const ids = ['tech', 'tech-company', 'tech-doc'];
  const resultIds = async source => (await getDocs(source)).docs.map(document => document.id).sort();
  assert.deepEqual(await resultIds(query(tasks, where('assignedToUserId', 'in', ids))), ['own']);
  assert.deepEqual(await resultIds(query(tasks, where('assignedToCompanyUserDocId', 'in', ids))), ['private-assigned']);
  assert.deepEqual(await resultIds(query(tasks, where('assignedTechId', 'in', ids))), ['legacy-assigned']);
  assert.deepEqual(await resultIds(query(tasks, where('scope', '==', 'me'), where('createdByUserId', '==', 'tech'))), ['legacy-personal']);
  assert.deepEqual(await resultIds(query(boards, where('memberCompanyUserDocIds', 'array-contains-any', ids))), ['dispatch']);
  assert.deepEqual(await resultIds(query(tasks, where('boardId', '==', 'dispatch'))), ['dispatch']);
  await denied(() => getDocs(tasks));
  await denied(() => getDocs(query(tasks, where('boardMemberUserIds', 'array-contains', 'tech'))));
  await denied(() => getDocs(query(tasks, where('boardId', '==', 'private'))));
  await denied(() => getDoc(doc(tech, p + 'todoItems/private')));
  await denied(() => getDoc(doc(tech, p + 'todoBoards/private')));
  await denied(() => getDoc(doc(revoked, p + 'todoItems/dispatch')));
  await updateDoc(doc(tech, p + 'todoItems/private-assigned'), { status: 'done' });
  await updateDoc(doc(tech, p + 'todoItems/dispatch'), { status: 'inProgress' });
  await updateDoc(doc(tech, p + 'todoItems/dispatch'), { assignedToUserId: 'another-member' });
  await denied(() => updateDoc(doc(tech, p + 'todoItems/dispatch'), { boardId: 'private' }));

  const dispatch = doc(owner, p + 'todoBoards/dispatch');
  const todoManager = client('todo-manager');
  try {
    await updateDoc(dispatch, { memberCompanyUserDocIds: [] });
    await denied(() => getDocs(query(tasks, where('boardId', '==', 'dispatch'))));
    await denied(() => getDoc(doc(tech, p + 'todoItems/dispatch')));
    assert.ok((await getDoc(doc(tech, p + 'todoItems/private-assigned'))).exists());
    assert.ok((await resultIds(collection(todoManager, p + 'todoItems'))).includes('private'));
    assert.ok((await resultIds(collection(todoManager, p + 'todoBoards'))).includes('private'));
    await updateDoc(dispatch, { memberUserIds: ['tech'] });
    assert.deepEqual(await resultIds(query(tasks, where('boardId', '==', 'dispatch'))), ['dispatch']);
  } finally {
    await updateDoc(dispatch, { memberUserIds: [], memberCompanyUserDocIds: ['tech-doc'] });
  }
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
  await denied(() => getDoc(doc(client('yRV5Ie18rrUSxT6UkWctPc99lMJ2'), 'companyEmailVerifications/company')));
  assert.deepEqual(await verify(request({ action: 'confirm', challengeId, code })), { verifiedReplyToEmail: inbox, emailIsOn: false });
  await denied(() => updateDoc(doc(empty, settingsPath), { emailIsOn: true }));
  await updateDoc(doc(crud, settingsPath), { emailIsOn: true });
  await denied(() => updateDoc(doc(owner, settingsPath), { replyToEmail: 'other@example.test' }));
  await denied(() => updateDoc(doc(owner, settingsPath), { replyToVerifiedAt: new Date() }));
  await setDoc(doc(owner, `${settingsPath}/customerConfiguration/customer`), { customerId: 'customer', emailIsOn: true });
  await updateDoc(doc(crud, settingsPath), { emailIsOn: false });
});
after(async () => { for (const { app, store } of clients) { await terminate(store); await deleteApp(app); } await admin.app().delete(); });
