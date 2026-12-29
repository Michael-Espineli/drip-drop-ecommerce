const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createAccountDeletionRequest } = require('./accountDeletion');

const request = { auth: { uid: 'test-user' }, data: { confirm: true } };

function fixture({ disabled = false } = {}) {
  const documents = new Map();
  let nextId = 0;
  const db = {
    collection: name => ({ doc: (id = `ticket-${++nextId}`) => ({ path: `${name}/${id}`, id }) }),
    runTransaction: callback => callback({
      get: ref => ({ data: () => documents.get(ref.path) }),
      create(ref, data) {
        assert.equal(documents.has(ref.path), false);
        documents.set(ref.path, data);
      },
    }),
  };
  const auth = { getUser: async uid => {
    assert.equal(uid, request.auth.uid);
    return { email: 'verified@example.test', emailVerified: true, disabled };
  } };
  const now = Date.UTC(2026, 11, 19);
  return { documents, submit: createAccountDeletionRequest(db, auth, () => now) };
}

test('requires sign-in, explicit confirmation, and an enabled account', async () => {
  const { submit, documents } = fixture({ disabled: true });
  await assert.rejects(submit({ data: request.data }), { code: 'unauthenticated' });
  await assert.rejects(submit({ ...request, data: {} }), { code: 'invalid-argument' });
  await assert.rejects(submit(request), { code: 'permission-denied' });
  assert.equal(documents.size, 0);
});

test('uses the authenticated identity and returns the same reference on retry', async () => {
  const { submit, documents } = fixture();
  const first = await submit({ ...request, data: { ...request.data, uid: 'other-user', email: 'different@example.test' } });
  assert.deepEqual(first, { requestId: 'ticket-1', reviewDays: 30, alreadyRequested: false });
  assert.deepEqual(await submit(request), { ...first, alreadyRequested: true });
  assert.equal(documents.size, 2);
  const ticket = documents.get(`productFeedback/${first.requestId}`);
  assert.equal(ticket.type, 'accountDeletion');
  assert.equal(ticket.userId, request.auth.uid);
  assert.equal(ticket.requesterEmail, 'verified@example.test');
  assert.equal(ticket.dueAt.toISOString(), '2027-01-18T00:00:00.000Z');
  assert.equal(documents.get('accountDeletionRequests/test-user').feedbackId, first.requestId);
});
