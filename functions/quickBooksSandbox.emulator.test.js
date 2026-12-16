const assert = require('node:assert/strict');
const { after, test } = require('node:test');
const admin = require('firebase-admin');
const { initializeApp, deleteApp } = require('firebase/app');
const { getFirestore, connectFirestoreEmulator, collection, doc, getDoc, getDocs, setDoc, terminate } = require('firebase/firestore');
const { createQuickBooksSandbox } = require('./quickBooksSandbox');
const { DEV_PROJECT } = require('./quickBooksSandboxClient');

if (!process.env.FIRESTORE_EMULATOR_HOST) throw Error('Local emulator required.');
const projectId = 'demo-quickbooks-sandbox';
const db = admin.initializeApp({ projectId }).firestore();
const clients = [];
function client(uid) {
  const app = initializeApp({ projectId, apiKey: 'local-test' }, uid);
  const firestore = getFirestore(app);
  const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
  connectFirestoreEmulator(firestore, host, Number(port), { mockUserToken: { sub: uid, user_id: uid } });
  clients.push({ app, firestore });
  return firestore;
}

after(async () => {
  await Promise.all(clients.map(async ({ app, firestore }) => { await terminate(firestore); await deleteApp(app); }));
  await db.terminate();
});

const request = data => ({ auth: { uid: 'owner' }, data: { companyId: 'company', ...data } });

test('transactions create a private connection and page a same-day backfill through real Firestore', async () => {
  const batch = db.batch();
  batch.set(db.doc('featureFlags/feature_flag_020'), { enabled: true });
  batch.set(db.doc('companies/company'), { ownerId: 'owner', billingTimeZone: 'America/Los_Angeles' });
  const invoice = { companyId: 'company', createdAt: new Date('2026-12-02T07:30:00Z'), totalAmountCents: 1000, amountPaidCents: 0, amountDueCents: 1000, taxAmountCents: 0, currency: 'usd', status: 'open' };
  for (let index = 0; index < 13; index += 1) {
    batch.set(db.doc(`salesInvoices/invoice-${String(index).padStart(2, '0')}`), { ...invoice, invoiceNumber: `INV-${index}` });
  }
  batch.set(db.doc('salesInvoices/other'), { ...invoice, companyId: 'foreign' });
  await batch.commit();

  const sandbox = createQuickBooksSandbox({ db, project: DEV_PROJECT, getConfig: () => ({ clientId: 'id', clientSecret: 'secret' }), provider: () => ({
    exchange: async () => ({ access: 'test-access', refresh: 'test-refresh', expiresIn: 3600 }),
    company: async () => ({ CompanyName: 'Test QuickBooks' }),
    preferences: async () => ({ CurrencyPrefs: { HomeCurrency: { value: 'USD' } } }),
    query: async () => [],
  }) });
  const { url } = await sandbox.start(request());
  const state = new URL(url).searchParams.get('state');
  const [stateDoc] = (await db.collection('quickBooksSandboxOAuthStates').get()).docs;
  const denied = action => assert.rejects(action, { code: 'permission-denied' });
  for (const store of [client('owner'), client('yRV5Ie18rrUSxT6UkWctPc99lMJ2')]) {
    await denied(() => getDoc(doc(store, stateDoc.ref.path)));
    await denied(() => getDoc(doc(store, 'quickBooksSandboxConnections/company')));
    await denied(() => getDocs(collection(store, 'quickBooksSandboxConnections')));
    await denied(() => setDoc(doc(store, 'quickBooksSandboxConnections/company'), { realm: '999' }));
  }
  assert.match(await sandbox.callback({ state, code: 'oauth-code', realmId: '123' }), /quickbooks=connected$/);
  const dates = { kind: 'backfill', from: '2026-12-01', through: '2026-12-01' };
  const first = await sandbox.preview(request(dates));
  assert.equal(first.rows.length, 10);
  assert.equal(first.rows[0].local.date, '2026-12-01');
  assert.ok(first.rows.every(row => row.status === 'missing'));
  const second = await sandbox.preview(request({ ...dates, afterInvoiceId: first.nextAfterInvoiceId }));
  assert.equal(second.rows.length, 3);
  assert.equal(second.nextAfterInvoiceId, null);
  assert.equal(new Set([...first.rows, ...second.rows].map(row => row.local.id)).size, 13);
  assert.equal((await db.collection('salesInvoices').get()).size, 14);
});

test('scheduled checks write estimate approval and its company alert together and keep the link private', async () => {
  const companyId = 'estimate-company';
  const jobId = 'test-job';
  const job = { billingStatus: 'Estimate', operationStatus: 'Estimate Pending' };
  const jobRef = db.doc(`companies/${companyId}/workOrders/${jobId}`);
  await db.doc('featureFlags/feature_flag_020').set({ enabled: true });
  await db.doc(`companies/${companyId}`).set({ ownerId: 'estimate-owner' });
  await jobRef.set(job);

  let status = 'Pending';
  const sandbox = createQuickBooksSandbox({ db, project: DEV_PROJECT, getConfig: () => ({ clientId: 'id', clientSecret: 'secret' }), provider: () => ({
    exchange: async () => ({ access: 'test-access', refresh: 'test-refresh', expiresIn: 3600 }),
    company: async () => ({ CompanyName: 'Test QuickBooks' }),
    preferences: async () => ({}),
    query: async () => [{ Id: '9', DocNumber: '900', TxnStatus: status, SyncToken: status === 'Accepted' ? '1' : '0' }],
  }) });
  const input = data => ({ auth: { uid: 'estimate-owner' }, data: { companyId, jobId, ...data } });
  const { url } = await sandbox.start(input());
  const state = new URL(url).searchParams.get('state');
  assert.match(await sandbox.callback({ state, code: 'oauth-code', realmId: '789' }), /quickbooks=connected$/);
  const linked = await sandbox.manageEstimate(input({ action: 'link', estimateId: '9' }));
  assert.equal(linked.estimate.status, 'Pending');
  assert.equal(linked.estimate.approvalAlertId, '');
  status = 'Accepted';
  assert.deepEqual(await Promise.all([sandbox.pollEstimates(), sandbox.pollEstimates()]), [{ failures: 0 }, { failures: 0 }]);
  const { estimate } = await sandbox.manageEstimate(input({ action: 'status' }));
  const alerts = await db.collection(`companies/${companyId}/alerts`).get();
  assert.equal(alerts.size, 1);
  assert.equal(estimate.status, 'Accepted');
  assert.equal(estimate.approvalAlertId, alerts.docs[0].id);
  assert.deepEqual((await jobRef.get()).data(), job);

  const owner = client('estimate-owner');
  const linkRef = doc(owner, `quickBooksSandboxConnections/${companyId}/jobEstimates/${jobId}`);
  await assert.rejects(() => getDoc(linkRef), { code: 'permission-denied' });
  await assert.rejects(() => setDoc(linkRef, { status: 'Accepted' }), { code: 'permission-denied' });
  const alertRef = doc(owner, alerts.docs[0].ref.path);
  assert.equal((await getDoc(alertRef)).data().route, `/company/jobs/detail/${jobId}/billing`);
});
