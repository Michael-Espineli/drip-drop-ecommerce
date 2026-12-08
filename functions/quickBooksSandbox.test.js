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
