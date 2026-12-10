const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createRepairRequestNotifications } = require('./repairRequestNotifications');
const { MemoryFirestore } = require('./testSupport/MemoryFirestore');

const requestPath = 'companies/company/repairRequests/repair';
const alertPrefix = 'users/tech/alerts/';
const original = { requesterId: 'tech', customerName: 'Example Customer', status: 'Unresolved', description: 'Check the pump' };

function fixture(request = original, extraRecords = {}) {
  const db = new MemoryFirestore({
    'companies/company': { ownerId: 'owner' },
    'companies/company/companyUsers/tech-record': { userId: 'tech', status: 'Active' },
    'companies/company/roles/tech': { name: 'Technician', permissionIdList: ['30'] },
    'users/tech/userAccess/company': { roleId: 'tech', roleName: 'Technician' },
    [requestPath]: request,
    ...extraRecords,
  });
  const { onRequestUpdated, onCommentCreated } = createRepairRequestNotifications(db);
  const snapshot = data => ({ data: () => data });
  const context = eventId => ({
    eventId,
    timestamp: '2026-12-09T19:00:00.000Z',
    params: { companyId: 'company', repairRequestId: 'repair' },
  });
  return {
    db,
    update: (before, after, eventId = 'updated-1') => onRequestUpdated(
      { before: snapshot(before), after: snapshot(after) }, context(eventId),
    ),
    comment: (data, eventId = 'comment-1') => onCommentCreated(snapshot(data), context(eventId)),
    alerts: () => [...db.records.entries()].filter(([path]) => path.includes('/alerts/')),
  };
}

test('ordinary updates and resolution create distinct alerts only for the original submitter', async () => {
  const f = fixture();
  const converted = { ...original, status: 'Converted To Job', jobIds: ['job'] };
  await f.update(original, converted);
  await f.update(converted, { ...converted, status: 'Resolved', requesterId: 'owner' }, 'updated-2');
  const [[updatePath, update], [resolvedPath, resolved]] = f.alerts();

  assert.ok(updatePath.startsWith(alertPrefix));
  assert.ok(resolvedPath.startsWith(alertPrefix));
  assert.equal(update.title, 'Repair request updated');
  assert.equal(update.message, 'Your repair request for Example Customer was marked Converted To Job.');
  assert.equal(resolved.title, 'Repair request resolved');
  assert.equal(resolved.status, 'unread');
  assert.equal(resolved.severity, 'success');
  assert.equal(resolved.route, '/company/repair-requests/detail/repair');
  assert.equal(resolved.relatedEntity.type, 'repairRequest');
  assert.equal(resolved.relatedEntity.id, 'repair');
  assert.equal(resolved.date.toISOString(), '2026-12-09T19:00:00.000Z');
  assert.notEqual(update.sourceId, resolved.sourceId);
});

test('description, priority, photo, and linked-record edits alert without copying request contents', async () => {
  const f = fixture();
  const changes = [
    { description: 'Private repair details' },
    { issuePriorityLevel: 1 },
    { photoUrls: [{ imageURL: 'https://example.com/photo' }] },
    { jobIds: ['job'] },
    { partApprovalIds: ['part-approval'] },
  ];
  for (const [index, change] of changes.entries()) {
    await f.update(original, { ...original, ...change }, `updated-${index}`);
  }
  assert.equal(f.alerts().length, changes.length);
  assert.ok(f.alerts().every(([, alert]) => alert.message === 'Your repair request for Example Customer was updated.'));
});

test('metadata writes and equivalent legacy status, priority, and photo values stay quiet', async () => {
  const f = fixture();
  const before = { ...original, status: 'pending', photoUrls: ['photo'], jobIds: ['a', 'b'] };
  await f.update(before, {
    ...before, status: 'Unresolved', issuePriorityLevel: 2, photoUrls: [{ imageURL: 'photo' }],
    jobIds: ['b', 'a'], updatedAtMillis: 1000,
  });
  await f.update({ ...original, status: 'in-progress' }, { ...original, status: 'Converted To Job' }, 'updated-2');
  assert.deepEqual(f.alerts(), []);
});

test('a failed delivery can retry and concurrent replays preserve an archived alert', async () => {
  const f = fixture();
  const resolved = { ...original, status: 'Resolved' };
  const run = () => f.update(original, resolved);
  f.db.commitError = new Error('temporary Firestore failure');
  await assert.rejects(run(), /temporary Firestore failure/);
  assert.deepEqual(f.alerts(), []);
  f.db.commitError = null;
  await Promise.all([run(), run()]);
  const [[path]] = f.alerts();
  f.db.set(path, { status: 'archived', read: true }, { merge: true });
  await run();
  assert.equal(f.alerts().length, 1);
  assert.equal(f.db.records.get(path).status, 'archived');
  await f.update(resolved, original, 'updated-2');
  await f.update(original, resolved, 'updated-3');
  assert.equal(f.alerts().filter(([, alert]) => alert.title === 'Repair request resolved').length, 2);
});

test('legacy submitter fields and the public form roster selection resolve to one account', async () => {
  const records = [
    { requesterId: '', createdByUserId: 'tech' },
    { requesterId: 'tech-record' },
    { source: 'publicTechnician', requesterCompanyUserId: 'tech-record', submittedByUserId: 'owner' },
  ];
  for (const fields of records) {
    const request = { ...original, ...fields };
    const f = fixture(request);
    await f.update(request, { ...request, status: 'Resolved' });
    assert.equal(f.alerts().length, 1);
    assert.ok(f.alerts()[0][0].startsWith(alertPrefix));
  }
});

test('missing attribution, revoked access, and a reassigned public form selection do not receive alerts', async () => {
  const missing = { ...original, requesterId: '', customerUserId: 'tech', assignedTechId: 'tech' };
  const publicRequest = { ...original, source: 'publicTechnician', requesterCompanyUserId: 'tech-record' };
  const cases = [
    [missing, {}],
    [original, { 'users/tech/userAccess/company': { status: 'revoked' } }],
    [publicRequest, { 'companies/company/companyUsers/tech-record': { userId: 'owner', status: 'Active' } }],
  ];
  for (const [request, records] of cases) {
    const f = fixture(request, records);
    await f.update(request, { ...request, status: 'Resolved' });
    assert.deepEqual(f.alerts(), []);
  }
});

test('comments alert the submitter without quoting the comment, skipping self-comments and orphaned comments', async () => {
  const f = fixture();
  await f.comment({ authorId: 'tech', comment: 'My own update' }, 'comment-self');
  await f.comment({ authorId: 'owner', comment: 'Discuss the repair with the office' });
  f.db.records.delete(requestPath);
  await f.comment({ authorId: 'owner', comment: 'Orphaned comment' }, 'comment-orphan');
  assert.equal(f.alerts().length, 1);
  const [[path, alert]] = f.alerts();
  assert.ok(path.startsWith(alertPrefix));
  assert.equal(alert.title, 'New repair request comment');
  assert.equal(alert.message, 'Your repair request for Example Customer has a new comment.');
});
