const { after, beforeEach, test } = require('node:test');
const assert = require('node:assert/strict');
const admin = require('firebase-admin');
const { MemoryFirestore } = require('./testSupport/memoryFirestore');

const app = admin.initializeApp({ projectId: 'demo-tester-strips' });
let db;
admin.firestore().collection = (path) => db.collection(path);
admin.auth().getUser = async (uid) => ({ customClaims: { admin: uid === 'admin' } });

const { analyzeTesterStripScan, seedAquaChekTesterStripProfile } = require('./testerStripProfiles');

const flagPath = 'featureFlags/feature_flag_018';
const profileId = 'aquachek_7_in_1';
const scanPath = 'companies/company/testerStripScans/scan';
const scanRequest = {
  auth: { uid: 'tech' },
  data: {
    companyId: 'company',
    profileId,
    scanId: 'scan',
    observedPads: [{ padId: 'total_hardness', hex: '#4B32A2' }],
  },
};

beforeEach(() => {
  db = new MemoryFirestore({ 'users/tech/userAccess/company': { status: 'active' } });
});

after(() => app.delete());

test('scan analysis requires flag 18, then preserves company access and persists valid scans', async () => {
  await assert.rejects(analyzeTesterStripScan.run(scanRequest), { code: 'failed-precondition' });
  db.set(flagPath, { enabled: false });
  await assert.rejects(analyzeTesterStripScan.run(scanRequest), { code: 'failed-precondition' });
  assert.equal(db.records.has(scanPath), false);

  db.set(flagPath, { enabled: true });
  await assert.rejects(analyzeTesterStripScan.run({ ...scanRequest, auth: { uid: 'outsider' } }), {
    code: 'permission-denied',
  });
  const result = await analyzeTesterStripScan.run(scanRequest);
  assert.equal(result.status, 200);
  assert.equal(result.padMatches.length, 1);
  assert.equal(db.records.get(scanPath).createdByUserId, 'tech');
});

test('platform profile seeding requires flag 18 and platform admin access', async () => {
  const request = { auth: { uid: 'admin' } };
  await assert.rejects(seedAquaChekTesterStripProfile.run(request), { code: 'failed-precondition' });

  db.set(flagPath, { enabled: true });
  await assert.rejects(seedAquaChekTesterStripProfile.run(scanRequest), { code: 'permission-denied' });
  const result = await seedAquaChekTesterStripProfile.run(request);
  assert.equal(result.profileId, profileId);
  assert.equal(db.records.get(`universal/settings/testerStripProfiles/${profileId}`).status, 'active');
});
