const {test} = require('node:test');
const assert = require('node:assert/strict');
const {MemoryFirestore} = require('./testSupport/memoryFirestore');
const {createAchAuthorizations} = require('./achAuthorizations');

test('signed ACH evidence is immutable on retry and scoped to the authorized company customer', async () => {
  const db = new MemoryFirestore({
    'companies/company': {ownerId: 'owner'}, 'companies/company/customers/customer': {},
    'companies/company/customers/other': {}, 'users/reader/userAccess/company': {roleId: 'reader'},
    'companies/company/roles/reader': {permissionIdList: ['400']},
  });
  const objects = new Map();
  const bucket = {
    file: name => ({
      async save(bytes, options) {
        assert.equal(options.preconditionOpts.ifGenerationMatch, 0);
        assert.equal(options.metadata.metadata.firebaseStorageDownloadTokens, undefined);
        if (objects.has(name)) throw Object.assign(new Error('Exists'), {code: 412});
        objects.set(name, {bytes, metadata: {...options.metadata, timeCreated: '2026-12-02T12:00:00Z'}});
      },
      async getMetadata() {
        if (!objects.has(name)) throw Object.assign(new Error('Missing'), {code: 404});
        return [objects.get(name).metadata];
      },
      async download() { return [objects.get(name).bytes]; },
    }),
    async getFiles({prefix}) {
      return [[...objects].filter(([name]) => name.startsWith(prefix)).map(([name, {metadata}]) => ({name, metadata}))];
    },
  };
  const run = createAchAuthorizations(db, () => bucket, () => new Date('2026-12-02'));
  const upload = {
    companyId: 'company', customerId: 'customer', authorizationId: 'e17a50ec-bd2a-4fec-bc98-949bfe267bc4', action: 'upload',
    signedOn: '2026-12-01', last4: '4789', contentType: 'application/pdf', redactionConfirmed: true,
    bytes: Buffer.from('%PDF-test fixture').toString('base64'),
  };
  const call = (data, uid = 'owner') => run({auth: {uid}, data: {...upload, ...data}});
  await assert.rejects(call({redactionConfirmed: false}), {code: 'invalid-argument'});
  await assert.rejects(call({signedOn: '2026-11-31'}), {code: 'invalid-argument'});
  await assert.rejects(call({bytes: Buffer.from('<html>').toString('base64')}), {code: 'invalid-argument'});
  await assert.rejects(call({}, 'reader'), {code: 'permission-denied'});
  const saved = await call({});
  assert.deepEqual(await call({}), saved);
  assert.equal(objects.size, 1);
  await assert.rejects(call({last4: '9999'}), {code: 'already-exists'});
  assert.deepEqual((await call({action: 'list'})).documents, [saved.document]);
  assert.equal((await call({action: 'download'})).bytes, upload.bytes);
  await assert.rejects(call({action: 'download', customerId: 'other'}), {code: 'not-found'});
});
