const assert = require('node:assert/strict');
const { after, test } = require('node:test');
const admin = require('firebase-admin');
const { initializeApp, deleteApp } = require('firebase/app');
const { getFirestore, connectFirestoreEmulator, collection, doc, getDoc, getDocs, setDoc, terminate } = require('firebase/firestore');
const { createQuickBooksSandbox } = require('./quickBooksSandbox');
const { DEV_PROJECT } = require('./quickBooksSandboxClient');
const { createAlertInbox } = require('./alertInbox');
const { runInvoiceExport } = require('./quickBooksSandboxInvoiceExport');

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
  const customerRef = db.doc('companies/company/customers/customer');
  const localCustomer = { name: 'Test Customer', email: 'local@example.test' };
  batch.set(customerRef, localCustomer);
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
    query: async (_token, _realm, entity) => entity === 'Customer' ? [{ Id: '8', DisplayName: 'Test Customer', PrimaryEmailAddr: { Address: 'sandbox@example.test' } }] : [],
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

  const customer = data => sandbox.reviewRecords(request({ kind: 'customers', side: 'dripDrop', id: customerRef.id, matchId: '8', ...data }));
  const comparison = await customer({ action: 'read' });
  const decision = { action: 'save', decision: 'fields', choices: { email: 'quickBooks' }, revision: '', fingerprint: comparison.fingerprint };
  const simultaneous = await Promise.allSettled([customer(decision), customer(decision)]);
  assert.deepEqual(simultaneous.map(result => result.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(simultaneous.find(result => result.status === 'rejected').reason.code, 'aborted');
  const decisions = db.collection('quickBooksSandboxConnections/company/recordReviews');
  const saved = await decisions.get();
  assert.equal(saved.size, 2);
  assert.deepEqual(saved.docs[0].data().choices, { email: 'quickBooks' });
  const owner = clients[0].firestore;
  await denied(() => getDocs(collection(owner, decisions.path)));
  await denied(() => getDoc(doc(owner, saved.docs[0].ref.path)));
  await denied(() => setDoc(doc(owner, saved.docs[0].ref.path), { decision: 'dripDrop' }));
  assert.deepEqual((await customerRef.get()).data(), localCustomer);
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
  await assert.rejects(() => getDoc(alertRef), { code: 'permission-denied' });
  const inbox = await createAlertInbox(db)(input());
  assert.deepEqual(inbox.alerts.map(alert => alert.route), [`/company/jobs/detail/${jobId}/billing`]);
});

test('payment queries are guarded in the Firestore approval transaction and the invoice and payment IDs are durable', async () => {
  const companyId = 'paid-demo';
  const invoiceId = 'test-paid';
  const receipt = db.doc('salesPayments/test-paid-check');
  await receipt.set({ invoiceId, companyId, amountCents: 5000 });
  const approvedRef = db.doc(`quickBooksSandboxConnections/${companyId}/invoiceExports/${invoiceId}`);
  let remoteInvoice;
  let remotePayment;
  const create = async (entity, payload) => {
    if (entity === 'Invoice') {
      assert.equal(remoteInvoice, undefined);
      remoteInvoice = { ...payload, Id: '147', TotalAmt: 140, Balance: 140 };
      return remoteInvoice;
    }
    assert.equal(remotePayment, undefined);
    remotePayment = { ...payload, Id: '148', UnappliedAmt: 0 };
    remoteInvoice.Balance -= payload.TotalAmt;
    remoteInvoice.LinkedTxn = [{ TxnType: 'Payment', TxnId: '148' }];
    return remotePayment;
  };
  const run = (action, input = {}) => runInvoiceExport({ action, input, db, create, approvedRef, now: Date.now, uid: 'owner',
    authorizeTransaction: tx => tx.get(db.doc('featureFlags/feature_flag_020')),
    query: async entity => [entity === 'Invoice' ? remoteInvoice : remotePayment].filter(Boolean),
    prepare: async (_get, getQuery) => {
      const receipts = await getQuery('one-check', db.collection('salesPayments').where('invoiceId', '==', invoiceId).where('companyId', '==', companyId).limit(2));
      assert.equal(receipts.size, 1);
      const { amountCents } = receipts.docs[0].data();
      return { status: 'eligible', number: 'TEST-PAID', issues: [],
        summary: { currency: 'USD', totalCents: 14000, payment: { amountCents } },
        payload: { DocNumber: 'TEST-PAID', CustomerRef: { value: '2' }, CurrencyRef: { value: 'USD' }, TxnDate: '2026-12-02', DueDate: '2026-12-02',
          Line: [{ DetailType: 'SalesItemLineDetail', Amount: 140, SalesItemLineDetail: { Qty: 1, ItemRef: { value: '3' } } }] },
        payment: { TotalAmt: amountCents / 100, TxnDate: '2026-12-02', PaymentRefNum: 'TEST-PAID', PaymentMethodRef: { value: '4' } } };
    } });
  const { export: preview } = await run('previewInvoiceExport');
  const approved = { approved: true, approval: preview.approval };
  await receipt.update({ note: 'Updated after approval' });
  await assert.rejects(run('exportInvoice', approved), { code: 'failed-precondition' });
  const { export: fresh } = await run('previewInvoiceExport');
  const approvedFresh = { ...approved, approval: fresh.approval };
  assert.equal((await run('exportInvoice', approvedFresh)).export.paymentId, '148');
  const { export: retried } = await run('exportInvoice', approvedFresh);
  assert.deepEqual([retried.confirmedCount, retried.confirmedPaymentCount], [1, 1]);
  assert.equal(retried.verifiedBalanceCents, 9000);
  const { state, quickBooksId, paymentId, verifiedBalanceCents } = (await approvedRef.get()).data();
  assert.deepEqual([state, quickBooksId, paymentId, verifiedBalanceCents], ['complete', '147', '148', 9000]);
});
