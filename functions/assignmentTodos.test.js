const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Timestamp } = require('firebase-admin/firestore');
const { MemoryFirestore } = require('./testSupport/MemoryFirestore');
const { syncAssignmentTodo, createLeadReviewAssigneeList } = require('./assignmentTodos');

const company = 'companies/company';
const job = `${company}/workOrders/job`;
const notes = `${company}/leadPrivateNotes/lead`;
const followUp = (ownerUserId, fields = {}) => ({ salesFollowUp: { ownerUserId, ...fields } });

class TestFirestore extends MemoryFirestore {
  nextId = 0;

  collection(path) {
    const query = super.collection(path);
    return { ...query, doc: (name = `new-${this.nextId++}`) => query.doc(name) };
  }

  runTransaction(callback) {
    return super.runTransaction(tx => callback({
      ...tx,
      create: (ref, data) => tx.set(ref, data),
    }));
  }
}

function fixture(records = {}) {
  const db = new TestFirestore({
    [company]: { ownerId: 'admin' },
    [`${company}/companyUsers/rep-membership`]: { userId: 'rep', userName: 'Sales Rep' },
    [`${company}/companyUsers/former-rep`]: { userId: 'former', status: 'Inactive' },
    [`${company}/roles/sales`]: { name: 'Sales', permissionIdList: ['610', '614'] },
    'users/rep/userAccess/company': { roleId: 'sales' },
    'homeownerServiceRequests/lead': { companyId: 'company', homeownerName: 'Riley' },
    ...records,
  });
  let sequence = 0;
  function write(path, data) {
    const before = db.snapshot(path, db.records);
    if (data) db.set(path, data);
    else db.records.delete(path);
    const after = db.snapshot(path, db.records);
    const version = new Timestamp(++sequence, 0);
    if (after.exists) after.updateTime = version;
    return {
      params: { companyId: 'company', recordId: after.id },
      data: { before, after },
      time: version.toDate().toISOString(),
    };
  }
  const todos = () => [...db.records.entries()].filter(([path]) => path.includes('/todoItems/'));
  return { db, write, todos };
}

test('creates one private job review even when the same event runs concurrently', async () => {
  const { db, write, todos } = fixture();
  const event = write(job, { adminId: 'admin', internalId: 'JOB-42' });
  await Promise.all([syncAssignmentTodo(db, 'job', event), syncAssignmentTodo(db, 'job', event)]);
  assert.equal(todos().length, 1);
  const [path, todo] = todos()[0];
  assert.equal(todo.assignedToUserId, 'admin');
  assert.equal(todo.boardShared, false);
  assert.equal(todo.assignedByUserId, '');
  assert.equal(todo.title, 'Review job JOB-42');
  assert.deepEqual(todo.relatedEntity, { type: 'job', id: 'job', label: 'JOB-42' });

  db.set(path, { status: 'done' }, { merge: true });
  await syncAssignmentTodo(db, 'job', write(job, { adminId: 'admin', operationStatus: 'In Progress' }));
  await syncAssignmentTodo(db, 'job', event);
  assert.equal(todos().length, 1);
  assert.equal(todos()[0][1].status, 'done');
});

test('reassignment preserves completed history and archives only the superseded open review', async () => {
  const { db, write, todos } = fixture();
  const initial = write(job, { adminId: 'admin' });
  await syncAssignmentTodo(db, 'job', initial);
  db.set(todos()[0][0], { status: 'done' }, { merge: true });
  const reassigned = write(job, { adminId: 'rep-membership' });
  await syncAssignmentTodo(db, 'job', reassigned);
  const returned = write(job, { adminId: 'admin' });
  await syncAssignmentTodo(db, 'job', returned);
  await syncAssignmentTodo(db, 'job', reassigned);
  await syncAssignmentTodo(db, 'job', initial);
  assert.deepEqual(todos().map(([, todo]) => [todo.assignedToUserId, todo.status]), [
    ['admin', 'done'], ['', 'archived'], ['admin', 'open'],
  ]);

  await syncAssignmentTodo(db, 'job', write(job, null));
  assert.deepEqual(todos().map(([, todo]) => todo.status), ['done', 'archived', 'archived']);
});

test('a lead follow-up creates a private task for a valid same-company owner and is retired on removal', async () => {
  const { db, write, todos } = fixture({ 'homeownerServiceRequests/other': { companyId: 'outside' } });
  await syncAssignmentTodo(db, 'lead', write(notes, followUp('unknown-user')));
  await syncAssignmentTodo(db, 'lead', write(`${company}/leadPrivateNotes/other`, followUp('rep')));
  assert.equal(todos().length, 0);

  const nextContactAt = new Timestamp(1797940800, 0);
  const assigned = write(notes, followUp('rep', { nextAction: '  Call about service  ', nextContactAt }));
  await Promise.all([syncAssignmentTodo(db, 'lead', assigned), syncAssignmentTodo(db, 'lead', assigned)]);
  assert.equal(todos().length, 1);
  assert.equal(todos()[0][1].assignedToUserId, 'rep');
  assert.equal(todos()[0][1].boardShared, false);
  assert.deepEqual(todos()[0][1].relatedEntity, { type: 'lead', id: 'lead', label: 'Riley' });
  assert.equal(todos()[0][1].title, 'Sales follow-up for Riley');
  assert.equal(todos()[0][1].description, 'Call about service');
  assert.deepEqual(todos()[0][1].dueAt, nextContactAt);
  await syncAssignmentTodo(db, 'lead', write(notes, followUp('')));
  await syncAssignmentTodo(db, 'lead', assigned);
  assert.equal(todos()[0][1].status, 'archived');
});

test('saving a previously assigned follow-up creates its missing task and later saves update it in place', async () => {
  const existing = followUp('rep', { nextAction: 'Call', updatedAt: new Timestamp(0, 0) });
  const { db, write, todos } = fixture({ [notes]: existing });
  await syncAssignmentTodo(db, 'lead', write(notes, { ...existing, notes: 'Private notes' }));
  assert.equal(todos().length, 0);

  await syncAssignmentTodo(db, 'lead', write(notes, followUp('rep', { nextAction: 'Call', updatedAt: new Timestamp(2, 0) })));
  const [path] = todos()[0];
  db.set(path, { status: 'inProgress' }, { merge: true });
  const older = write(notes, followUp('rep', { nextAction: 'Email' }));
  const latest = write(notes, followUp('rep', { nextAction: 'Confirm agreement', nextContactAt: new Timestamp(1798027200, 0) }));
  await syncAssignmentTodo(db, 'lead', latest);
  await syncAssignmentTodo(db, 'lead', older);
  assert.equal(todos().length, 1);
  assert.equal(db.records.get(path).description, 'Confirm agreement');
  assert.equal(db.records.get(path).status, 'inProgress');
  assert.deepEqual(db.records.get(path).dueAt, latest.data.after.data().salesFollowUp.nextContactAt);

  await syncAssignmentTodo(db, 'lead', write(notes, followUp('rep', { nextAction: 'Confirm agreement' })));
  assert.equal(db.records.get(path).dueAt, null);
  db.set(path, { status: 'done' }, { merge: true });
  await syncAssignmentTodo(db, 'lead', write(notes, followUp('rep', { nextAction: 'Recorded outcome' })));
  assert.equal(todos().length, 1);
  assert.equal(db.records.get(path).description, 'Confirm agreement');
  assert.equal(db.records.get(path).status, 'done');
});

test('a lead to-do omits lead details when the assigned user lacks lead view access', async () => {
  const { db, write, todos } = fixture({
    [`${company}/roles/sales`]: { name: 'Staff', permissionIdList: ['312'] },
  });
  await syncAssignmentTodo(db, 'lead', write(notes, followUp('admin', { nextAction: 'Contact Riley' })));
  await syncAssignmentTodo(db, 'lead', write(notes, followUp('rep', { nextAction: 'Contact Riley' })));
  assert.deepEqual(todos().map(([, todo]) => todo.status), ['archived', 'open']);
  const [, task] = todos()[1];
  assert.equal(task.assignedToUserId, 'rep');
  assert.equal(task.title, 'Sales follow-up');
  assert.equal(task.description, '');
  assert.equal(task.relatedEntity.label, 'Lead');
});

test('the lead picker returns active team identities to lead editors only', async () => {
  const { db } = fixture();
  const list = createLeadReviewAssigneeList(db);
  const request = uid => ({ auth: { uid }, data: { companyId: 'company' } });
  assert.deepEqual((await list(request('admin'))).members.find(member => member.userId === 'rep'),
    { userId: 'rep', name: 'Sales Rep' });
  assert.equal((await list(request('rep'))).members.some(member => member.userId === 'former'), false);
  await assert.rejects(list(request('outside')), { code: 'permission-denied' });
  db.set(`${company}/roles/sales`, { permissionIdList: ['610'] });
  await assert.rejects(list(request('rep')), { code: 'permission-denied' });
});

test('a delayed deletion cannot recreate a removed review marker', async () => {
  const { db, write } = fixture({ [job]: { adminId: 'admin' } });
  await syncAssignmentTodo(db, 'job', write(job, null));
  assert.equal(db.records.has(`${company}/todoAssignmentReviews/job_job`), false);
});
