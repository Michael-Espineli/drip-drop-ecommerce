const assert = require('node:assert/strict');
const { test } = require('node:test');
const { MemoryFirestore } = require('./testSupport/memoryFirestore');
const { createQuickBooksSandbox } = require('./quickBooksSandbox');
const { CALLBACK_URL, DEV_PROJECT, WEB_ORIGIN, createSandboxClient, previewOrigin, QuickBooksResponseError } = require('./quickBooksSandboxClient');
const { compareOne } = require('./quickBooksSandboxPreview');

const config = { clientId: 'test-id', clientSecret: 'test-secret' };
const firstDay = new Date('2026-12-01T20:00:00Z');
const localInvoice = { companyId: 'one', invoiceNumber: 'INV-10', customerName: 'Customer', status: 'partiallyPaid', createdAt: firstDay, totalAmountCents: 12000, taxAmountCents: 2000, amountPaidCents: 10000, amountDueCents: 2000, currency: 'usd' };
const quickBooksInvoice = { Id: '90', DocNumber: 'INV-10', TxnDate: '2026-12-01', TotalAmt: 120, Balance: 20, TxnTaxDetail: { TotalTax: 20 }, LinkedTxn: [{ TxnType: 'Payment', TxnId: '50' }] };
const dateRange = { from: '2026-12-01', through: '2026-12-07' };
const request = (data = {}, uid = 'owner') => ({ auth: { uid }, data: { companyId: 'one', ...data } });

function fixture({ project = DEV_PROJECT, overrides = {} } = {}) {
  const db = new MemoryFirestore({
    'featureFlags/feature_flag_020': { enabled: true },
    'companies/one': { ownerId: 'owner', billingTimeZone: 'America/Los_Angeles' },
    'companies/two': { ownerId: 'other' },
    'companies/one/roles/reader': { permissionIdList: ['400'] },
    'users/reader/userAccess/one': { roleId: 'reader' },
    'salesInvoices/invoice': localInvoice,
    'salesInvoices/other': { ...localInvoice, companyId: 'two' },
  });
  const runTransaction = db.runTransaction.bind(db);
  db.runTransaction = callback => runTransaction(tx => callback({
    ...tx, create: tx.set, update: (ref, data) => tx.set(ref, data, { merge: true }),
  }));
  const providerCalls = [];
  let now = firstDay.getTime();
  const worker = createQuickBooksSandbox({ db, project, getConfig: () => config, now: () => now, provider: () => ({
    exchange: async code => { providerCalls.push(['exchange', code]); return { access: 'original access', refresh: 'original refresh', expiresIn: 3600 }; },
    company: async () => ({ CompanyName: 'Sandbox Company' }),
    preferences: async () => ({ CurrencyPrefs: { HomeCurrency: { value: 'USD' } } }),
    refresh: async token => { providerCalls.push(['refresh', token]); return { access: 'rotated access', refresh: 'rotated refresh', expiresIn: 3600 }; },
    query: async (token, realm, entity, query) => { providerCalls.push(['query', token, realm, entity, query]); return entity === 'Invoice' ? [quickBooksInvoice] : []; },
    ...overrides,
  }) });
  return { db, worker, providerCalls, advance: ms => { now += ms; } };
}

async function authorize(worker) {
  const { url } = await worker.start(request({ origin: 'https://untrusted.example/' }));
  const authorization = new URL(url);
  assert.equal(authorization.searchParams.get('redirect_uri'), CALLBACK_URL);
  assert.equal(authorization.searchParams.get('scope'), 'com.intuit.quickbooks.accounting');
  return { state: authorization.searchParams.get('state'), realmId: '1234', code: 'code' };
}

test('rejects production, disabled flags, other companies, and finance readers before any provider call', async () => {
  const prod = fixture({ project: 'the-pool-app-3e652' });
  await assert.rejects(prod.worker.start(request()), { code: 'failed-precondition' });
  const dev = fixture();
  await assert.rejects(dev.worker.status(request({ companyId: 'two' })), { code: 'permission-denied' });
  await assert.rejects(dev.worker.status(request({}, 'reader')), { code: 'permission-denied' });
  dev.db.set('featureFlags/feature_flag_020', { enabled: false });
  await assert.rejects(dev.worker.preview(request({ kind: 'customers' })), { code: 'permission-denied' });
  assert.deepEqual(dev.providerCalls, []);
});

test('consumes OAuth state once, uses a fixed safe return path, and keeps credentials out of status and Firestore plaintext', async () => {
  const { worker, db, providerCalls } = fixture();
  const params = await authorize(worker);
  const connected = await worker.callback(params);
  assert.match(connected, /^https:\/\/the-pool-app-dev\.web\.app\/company\/accounting\/quickbooks\?quickbooks=connected$/);
  assert.match(await worker.callback(params), /quickbooks=failed$/);
  const newParams = await authorize(worker);
  assert.match(await worker.callback({ ...newParams, realmId: '999' }), /quickbooks=different-company$/);
  assert.deepEqual(providerCalls, [['exchange', 'code']]);
  assert.deepEqual(await worker.status(request()), { connected: true, reconnectRequired: false, companyName: 'Sandbox Company' });
  const row = db.records.get('quickBooksSandboxConnections/one');
  assert.equal(row.realm, '1234');
  assert.ok(row.credentials);
  assert.doesNotMatch(JSON.stringify(row), /original access|original refresh/);
});

test('expired and superseded OAuth state cannot connect', async () => {
  const { worker, providerCalls, advance } = fixture();
  const first = await authorize(worker);
  const second = await authorize(worker);
  assert.match(await worker.callback(first), /quickbooks=failed$/);
  advance(600001);
  assert.match(await worker.callback(second), /quickbooks=failed$/);
  assert.deepEqual(providerCalls, []);
});

test('returns to the configured development Hosting preview only', () => {
  const configured = 'https://the-pool-app-dev--quickbooks-sandbox-abc.web.app';
  assert.equal(previewOrigin(configured, configured), configured);
  assert.equal(previewOrigin('https://the-pool-app-dev--untrusted.web.app', configured), WEB_ORIGIN);
  assert.equal(previewOrigin(configured), WEB_ORIGIN);
  assert.equal(previewOrigin('https://example.test', 'https://example.test'), WEB_ORIGIN);
});

test('refreshes once, saves the rotating credential, and reads a company-scoped backfill without writing invoices', async () => {
  const { worker, db, providerCalls, advance } = fixture();
  await worker.callback(await authorize(worker));
  const before = [...db.records].filter(([key]) => key.startsWith('salesInvoices/'));
  advance(3600000);
  const result = await worker.preview(request({ kind: 'backfill', ...dateRange }));
  await worker.preview(request({ kind: 'services' }));
  assert.deepEqual(providerCalls.map(call => call[0]), ['exchange', 'refresh', 'query', 'query']);
  assert.deepEqual(providerCalls.at(-1).slice(0, 4), ['query', 'rotated access', '1234', 'Item']);
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].status, 'amountsMatch');
  assert.match(result.rows[0].notes[0], /Confirm the customer/);
  assert.deepEqual([...db.records].filter(([key]) => key.startsWith('salesInvoices/')), before);
  await assert.rejects(worker.preview(request({ kind: 'backfill', ...dateRange, afterInvoiceId: 'other' })), { code: 'invalid-argument' });
});

test('invalid refresh requires reconnect and does not return sandbox data', async () => {
  const { worker, advance } = fixture({ overrides: { refresh: async () => { throw new QuickBooksResponseError(400, true); } } });
  await worker.callback(await authorize(worker));
  advance(3600000);
  await assert.rejects(worker.preview(request({ kind: 'products' })), { code: 'failed-precondition' });
  assert.equal((await worker.status(request())).reconnectRequired, true);
});

test('a linked job records QuickBooks acceptance and creates one dashboard alert across concurrent refreshes', async () => {
  let estimate = { Id: '91', DocNumber: 'EST-91', TxnStatus: 'Pending', SyncToken: '0' };
  const { worker, db } = fixture({ overrides: { query: async (_token, realm, entity, statement) => {
    assert.equal(realm, '1234');
    assert.equal(entity, 'Estimate');
    assert.equal(statement, "SELECT * FROM Estimate WHERE Id = '91' MAXRESULTS 1");
    return [estimate];
  } } });
  const jobPath = 'companies/one/workOrders/job';
  const job = { billingStatus: 'Estimate', operationStatus: 'Estimate Pending' };
  db.set(jobPath, job);
  const call = (action, input) => worker.manageEstimate(request({ jobId: 'job', action, ...input }));
  await worker.callback(await authorize(worker));
  assert.deepEqual(await call('status'), { estimate: null });
  assert.equal((await call('link', { estimateId: '91' })).estimate.status, 'Pending');
  assert.equal((await db.collection('companies/one/alerts').get()).size, 0);

  estimate = { ...estimate, TxnStatus: 'Accepted', SyncToken: '1', AcceptedDate: '2026-12-03' };
  const results = await Promise.all([call('refresh'), call('refresh')]);
  assert.ok(results.every(({ estimate }) => estimate.status === 'Accepted' && estimate.acceptedDate === '2026-12-03'));
  const [alert] = (await db.collection('companies/one/alerts').get()).docs;
  assert.ok(results.every(({ estimate }) => estimate.approvalAlertId === alert.id));
  assert.equal(alert.data().route, '/company/jobs/detail/job/billing');
  assert.deepEqual(alert.data().deliveryTargets, ['web']);
  db.set(alert.ref.path, { read: true, status: 'read' }, { merge: true });

  estimate = { ...estimate, TxnStatus: 'Pending', SyncToken: '0' };
  assert.equal((await call('refresh')).estimate.status, 'Accepted');
  await call('unlink', { estimateId: '91' });
  estimate = { ...estimate, TxnStatus: 'Accepted', SyncToken: '1' };
  await call('link', { estimateId: '91' });
  const alerts = await db.collection('companies/one/alerts').get();
  assert.equal(alerts.size, 1);
  assert.equal(alerts.docs[0].data().read, true);
  assert.deepEqual(db.records.get(jobPath), job);
});

test('scheduled sandbox checks update existing links and create one alert even when runs overlap', async () => {
  let estimate = { Id: '91', DocNumber: 'EST-91', TxnStatus: 'Pending', SyncToken: '0' };
  const statements = [];
  const { worker, db, advance } = fixture({ overrides: { query: async (_token, realm, entity, statement) => {
    assert.equal(realm, '1234');
    assert.equal(entity, 'Estimate');
    statements.push(statement);
    return [estimate];
  } } });
  const job = { billingStatus: 'Draft', operationStatus: 'Estimate Pending' };
  const jobPath = 'companies/one/workOrders/job';
  const status = () => worker.manageEstimate(request({ jobId: 'job', action: 'status' }));
  db.set(jobPath, job);
  await worker.callback(await authorize(worker));
  await worker.manageEstimate(request({ jobId: 'job', action: 'link', estimateId: '91' }));
  assert.equal((await status()).estimate.status, 'Pending');
  await worker.pollEstimates();
  assert.equal((await db.collection('companies/one/alerts').get()).size, 0);

  estimate = { ...estimate, TxnStatus: 'Accepted', SyncToken: '1' };
  db.set('featureFlags/feature_flag_020', { enabled: false });
  const count = statements.length;
  await worker.pollEstimates();
  const prod = fixture({ project: 'the-pool-app-3e652' });
  assert.deepEqual(await prod.worker.pollEstimates(), { failures: 0 });
  assert.equal(prod.db.readLog.length, 0);
  assert.equal(statements.length, count);
  db.set('featureFlags/feature_flag_020', { enabled: true });
  advance(60000);
  assert.deepEqual(await Promise.all([worker.pollEstimates(), worker.pollEstimates()]), [{ failures: 0 }, { failures: 0 }]);
  const accepted = (await status()).estimate;
  assert.equal(accepted.status, 'Accepted');
  const [alert] = (await db.collection('companies/one/alerts').get()).docs;
  assert.equal(accepted.approvalAlertId, alert.id);
  db.set(alert.ref.path, { status: 'read', read: true }, { merge: true });
  advance(60000);
  await worker.pollEstimates();
  assert.deepEqual((await status()).estimate, accepted);
  const alerts = await db.collection('companies/one/alerts').get();
  assert.equal(alerts.size, 1);
  assert.equal(alerts.docs[0].data().read, true);
  assert.deepEqual(db.records.get(jobPath), job);
  assert.ok(statements.slice(1).every(statement => statement === "SELECT * FROM Estimate WHERE Id IN ('91') MAXRESULTS 1"));
});

test('the linked-job check requires dev, flag 20, billing and job access, and a valid sandbox estimate', async () => {
  const prod = fixture({ project: 'the-pool-app-3e652' });
  const input = { action: 'link', jobId: 'job', estimateId: '91' };
  await assert.rejects(prod.worker.manageEstimate(request(input)), { code: 'failed-precondition' });
  const { worker, db, providerCalls } = fixture();
  db.set('companies/two/workOrders/job', { billingStatus: 'Draft' });
  db.set('companies/one/roles/billing', { permissionIdList: ['404'] });
  db.set('users/billing/userAccess/one', { roleId: 'billing' });
  await assert.rejects(worker.manageEstimate(request(input, 'billing')), { code: 'permission-denied' });
  await assert.rejects(worker.manageEstimate(request(input)), { code: 'not-found' });
  db.set('companies/one/workOrders/job', { billingStatus: 'Draft' });
  db.set('featureFlags/feature_flag_020', { enabled: false });
  await assert.rejects(worker.manageEstimate(request(input)), { code: 'permission-denied' });
  db.set('featureFlags/feature_flag_020', { enabled: true });
  await assert.rejects(worker.manageEstimate(request({ ...input, estimateId: "91' OR '1'='1" })), { code: 'invalid-argument' });
  assert.deepEqual(providerCalls, []);
  await worker.callback(await authorize(worker));
  await assert.rejects(worker.manageEstimate(request(input)), { code: 'not-found' });
  assert.equal((await db.collection('quickBooksSandboxConnections/one/jobEstimates').get()).size, 0);
});

test('the estimate picker lists and searches the connected sandbox without linking or writing records', async () => {
  const calls = [];
  const sample = { Id: '91', DocNumber: "EST'91", TxnStatus: 'Pending', TxnDate: '2026-12-01', CustomerRef: { name: 'Example customer', value: '5' }, TotalAmt: 123.45, PrivateNote: 'private' };
  const { worker, db } = fixture({ overrides: { query: async (_token, realm, entity, statement) => {
    calls.push({ realm, entity, statement });
    return calls.length === 1 ? Array.from({ length: 16 }, (_, index) => ({ ...sample, Id: String(91 + index) })) : [sample];
  } } });
  db.set('companies/one/workOrders/job', { billingStatus: 'Draft' });
  const list = (input, uid) => worker.manageEstimate(request({ action: 'list', jobId: 'job', ...input }, uid));
  await worker.callback(await authorize(worker));
  const before = [...db.records];
  await assert.rejects(list({}, 'reader'), { code: 'permission-denied' });
  await assert.rejects(list({ start: '1' }), { code: 'invalid-argument' });
  await assert.rejects(list({ number: 'unsafe\\' }), { code: 'invalid-argument' });
  assert.deepEqual(calls, []);

  const page = await list();
  assert.equal(page.estimates.length, 15);
  assert.equal(page.nextStart, 16);
  assert.deepEqual(page.estimates[0], {
    estimateId: '91', number: "EST'91", status: 'Pending', date: '2026-12-01', customer: 'Example customer', currency: 'USD', totalCents: 12345,
  });
  assert.equal((await list({ start: page.nextStart })).nextStart, null);
  const search = await list({ number: " EST'91 " });
  assert.deepEqual(search.estimates, [page.estimates[0]]);
  assert.deepEqual(calls.map(call => call.statement), [
    'SELECT * FROM Estimate ORDERBY TxnDate DESC STARTPOSITION 1 MAXRESULTS 16',
    'SELECT * FROM Estimate ORDERBY TxnDate DESC STARTPOSITION 16 MAXRESULTS 16',
    "SELECT * FROM Estimate WHERE DocNumber = 'EST\\'91' ORDERBY TxnDate DESC STARTPOSITION 1 MAXRESULTS 16",
  ]);
  assert.ok(calls.every(call => call.realm === '1234' && call.entity === 'Estimate'));
  assert.deepEqual([...db.records], before);
});

test('estimate filters use the date range upstream and page through status and price matches', async () => {
  const rows = Array.from({ length: 66 }, (_, index) => ({ Id: String(index + 1), TxnStatus: 'Pending', TotalAmt: 150 }));
  rows.slice(0, 45).forEach(estimate => { estimate.TxnStatus = 'Closed'; });
  rows[45].CurrencyRef = { value: 'CAD' };
  rows[46].TotalAmt = 99.99;
  rows[47].TotalAmt = 250.01;
  rows[48].TotalAmt = 100;
  rows[49].TotalAmt = 250;
  delete rows[50].TotalAmt;
  const positions = [];
  const { worker, db } = fixture({ overrides: { query: async (_token, _realm, _entity, statement) => {
    const match = /WHERE DocNumber = 'TEST' AND TxnDate >= '2026-11-25' AND TxnDate <= '2026-12-01' ORDERBY TxnDate DESC STARTPOSITION (\d+) MAXRESULTS 50$/.exec(statement);
    assert.ok(match, statement);
    const start = Number(match[1]);
    positions.push(start);
    return rows.slice(start - 1, start + 49);
  } } });
  db.set('companies/one/workOrders/job', {});
  await worker.callback(await authorize(worker));
  const filters = { status: 'Pending', from: '2026-11-25', through: '2026-12-01', minTotalCents: 10000, maxTotalCents: 25000 };
  const list = input => worker.manageEstimate(request({ action: 'list', jobId: 'job', number: 'TEST', filters, ...input }));
  await assert.rejects(list({ filters: { ...filters, maxTotalCents: 0 } }), { code: 'invalid-argument' });
  await assert.rejects(list({ filters: { ...filters, from: '2026-02-30' } }), { code: 'invalid-argument' });
  const first = await list({});
  assert.equal(first.priceCurrency, 'USD');
  assert.equal(first.estimates.length, 15);
  assert.deepEqual(first.estimates.slice(0, 2).map(row => row.totalCents), [10000, 25000]);
  assert.equal(first.estimates[2].estimateId, '52');
  assert.equal(first.nextStart, 65);
  const second = await list({ start: first.nextStart });
  assert.deepEqual(second.estimates.map(row => row.estimateId), ['65', '66']);
  assert.equal(second.nextStart, null);
  assert.deepEqual(positions, [1, 51, 65]);
});

test('concurrent previews do not reuse a rotating refresh token', async () => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const { worker, advance } = fixture({ overrides: { refresh: async () => {
    entered.resolve();
    await release.promise;
    return { access: 'rotated', refresh: 'latest', expiresIn: 3600 };
  } } });
  await worker.callback(await authorize(worker));
  advance(3600000);
  const first = worker.preview(request({ kind: 'products' }));
  await entered.promise;
  await assert.rejects(worker.preview(request({ kind: 'products' })), { code: 'aborted' });
  release.resolve();
  assert.deepEqual((await first).rows, []);
});

test('backfill flags missing numbers, duplicates, balance errors, and payments without visible links', async () => {
  const snapshot = { id: 'local', data: () => localInvoice };
  const compare = rows => compareOne(async () => rows, snapshot, 'UTC', 'USD');
  assert.equal((await compare([])).status, 'missing');
  assert.equal((await compare([quickBooksInvoice, quickBooksInvoice])).status, 'review');
  const mismatch = await compare([{ ...quickBooksInvoice, Balance: 30, LinkedTxn: [] }]);
  assert.equal(mismatch.status, 'review');
  assert.ok(mismatch.notes.some(note => note.includes('Open balance')));
  assert.ok(mismatch.notes.some(note => note.includes('linked QuickBooks payment')));
});

test('provider only sends OAuth requests to Intuit and accounting reads to the sandbox, and rejects malformed query responses', async () => {
  const calls = [];
  const client = createSandboxClient(config, async (url, options) => {
    calls.push([String(url), options.method]);
    return new Response(JSON.stringify(options.method === 'POST'
      ? { access_token: 'access', refresh_token: 'refresh', expires_in: 3600 }
      : { QueryResponse: null }));
  });
  await client.exchange('sample-code');
  await assert.rejects(client.query('access', '123', 'Invoice', 'SELECT * FROM Invoice'), { code: 'unavailable' });
  assert.equal(new URL(calls[0][0]).hostname, 'oauth.platform.intuit.com');
  assert.equal(new URL(calls[1][0]).hostname, 'sandbox-quickbooks.api.intuit.com');
  assert.equal(calls[1][1], 'GET');
  await assert.rejects(client.query('access', '../production', 'Invoice', 'SELECT * FROM Invoice'), { code: 'failed-precondition' });
  assert.equal(calls.length, 2);
});
