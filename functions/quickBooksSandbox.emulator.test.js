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
