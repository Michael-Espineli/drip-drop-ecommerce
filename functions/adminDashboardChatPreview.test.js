const assert = require('node:assert/strict');
const test = require('node:test');
const { createAdminDashboardChatPreview } = require('./adminDashboardChatPreview');

const admin = { auth: { uid: 'admin-user', token: { admin: true } } };

test('returns only the three newest message previews, including multiple messages from a thread', async () => {
  const records = [
    { id: '1', data: { chatId: 'same-thread', senderName: 'Alice', message: 'See you there.' } },
    { id: '2', data: { chatId: 'same-thread', senderName: 'Bob', message: 'See you Friday.' } },
    { id: '3', data: { senderCompanyName: 'Pool Company', conversationLink: { title: 'Estimate #12', url: 'private' } } },
    { id: '4', data: { message: 'Old message' } },
  ];
  const db = {
    doc(path) {
      assert.equal(path, 'featureFlags/feature_flag_001');
      return { async get() { return { data: () => ({ enabled: true }) }; } };
    },
    collection(path) {
      if (path === 'platformAdminAccessChanges') {
        return { doc: () => ({ get: async () => ({ data: () => undefined }) }) };
      }
      assert.equal(path, 'messages');
      return {
        orderBy(field, direction) {
          assert.deepEqual([field, direction], ['dateSent', 'desc']);
          return {
            limit(size) {
              assert.equal(size, 3);
              return { select: () => ({ get: async () => ({
                docs: records.slice(0, size).map(({ id, data }) => ({ id, data: () => data })),
              }) }) };
            },
          };
        },
      };
    },
  };

  assert.deepEqual(await createAdminDashboardChatPreview(() => db)(admin), [
    { id: '1', title: 'Alice', body: 'See you there.', createdAt: null },
    { id: '2', title: 'Bob', body: 'See you Friday.', createdAt: null },
    { id: '3', title: 'Pool Company', body: 'Shared Estimate #12', createdAt: null },
  ]);
});

test('checks platform admin access before loading the flag and skips message reads when disabled', async () => {
  let requests = 0;
  let revocation;
  const read = createAdminDashboardChatPreview(() => ({
    collection: () => ({ doc: () => ({ get: async () => ({ data: () => ({ revocation }) }) }) }),
    doc: () => ({ get: async () => {
      requests += 1;
      return { data: () => ({ enabled: false }) };
    } }),
  }));
  await assert.rejects(read({}), { code: 'unauthenticated' });
  await assert.rejects(read({ auth: { uid: 'member', token: { accountType: 'Admin' } } }), { code: 'permission-denied' });
  assert.equal(requests, 0);
  assert.deepEqual(await read(admin), []);
  assert.equal(requests, 1);
  revocation = { requestedAt: new Date() };
  await assert.rejects(read(admin), { code: 'permission-denied' });
  assert.equal(requests, 1);
});
