const assert = require('node:assert/strict');
const { test } = require('node:test');
const { MemoryFirestore } = require('./testSupport/memoryFirestore');
const { createQuickBooksSandbox } = require('./quickBooksSandbox');
const { CALLBACK_URL, DEV_PROJECT, WEB_ORIGIN, createSandboxClient, hash, previewOrigin, QuickBooksResponseError } = require('./quickBooksSandboxClient');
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

test('record reviews save field choices for both IDs and reject stale or duplicate pairs', async () => {
  let quickBooksAvailable = true;
  const { worker, db } = fixture({ overrides: { query: async (_token, _realm, entity, statement) => {
    assert.equal(entity, 'Customer');
    const id = /Id = '(\d+)'/.exec(statement)[1];
    return quickBooksAvailable ? [{ Id: id, DisplayName: 'Pool Customer', PrimaryEmailAddr: { Address: 'quickbooks@example.test' } }] : [];
  } } });
  const path = 'companies/one/customers/local';
  const local = { name: 'Pool Customer', email: 'dripdrop@example.test' };
  db.set(path, local);
  db.set('companies/one/customers/another', local);
  const call = (action, data = {}, uid) => worker.reviewRecords(request({ kind: 'customers', side: 'dripDrop', id: 'local', action, ...data }, uid));
  await assert.rejects(call('listLocal', {}, 'reader'), { code: 'permission-denied' });
  await worker.callback(await authorize(worker));
  const before = await call('read', { suggestedMatchId: '9' });
  assert.equal(before.fields.find(field => field.id === 'email').differs, true);
  assert.equal(before.fields.find(field => field.id === 'name').differs, false);
  const save = { decision: 'fields', choices: { email: 'quickBooks' }, matchId: '9', revision: '', fingerprint: before.fingerprint };
  assert.deepEqual(before.fields.filter(field => field.differs).map(field => field.id), ['email']);
  await assert.rejects(call('save', { ...save, choices: {} }), { code: 'invalid-argument' });
  db.set(path, { ...local, email: 'new@example.test' });
  await assert.rejects(call('save', save), { code: 'aborted' });
  db.set(path, local);
  const { review } = await call('save', save);
  assert.deepEqual(review.choices, { email: 'quickBooks' });
  assert.deepEqual(db.records.get(path), local);
  const reverse = await call('read', { side: 'quickBooks', id: '9' });
  assert.equal(reverse.local.id, 'local');
  assert.equal(reverse.review.revision, review.revision);
  assert.deepEqual(await call('listDecisions', { ids: ['local', 'another'] }), { decisions: [{ id: 'local', decision: 'fields' }] });
  const another = await call('read', { id: 'another', matchId: '9' });
  await assert.rejects(call('save', { ...save, id: 'another', fingerprint: another.fingerprint }), { code: 'already-exists' });
  quickBooksAvailable = false;
  const missing = await call('read');
  assert.equal(missing.matchUnavailable, true);
  assert.equal(missing.review.revision, review.revision);
  await call('clear', { matchId: '', revision: review.revision });
  quickBooksAvailable = true;
  assert.equal((await call('read')).review, null);
  assert.equal((await call('read', { side: 'quickBooks', id: '9' })).review, null);
});

test('invoice reviews require a whole record and reject another company’s invoice', async () => {
  const { worker } = fixture();
  await worker.callback(await authorize(worker));
  const call = (action, data = {}) => worker.reviewRecords(request({ kind: 'invoices', side: 'dripDrop', id: 'invoice', action, ...data }));
  const page = await call('listLocal', dateRange);
  assert.deepEqual(page.rows.map(row => row.id), ['invoice']);
  await assert.rejects(call('read', { id: 'other' }), { code: 'not-found' });
  const before = await call('read', { matchId: '90' });
  const decision = { matchId: '90', revision: '', fingerprint: before.fingerprint };
  await assert.rejects(call('save', { ...decision, decision: 'fields' }), { code: 'invalid-argument' });
  assert.equal((await call('save', { ...decision, decision: 'quickBooks' })).review.quickBooksId, '90');
});

test('Accounting Mode compares a uniquely matched invoice by number and preserves existing approval fingerprints', async () => {
  const remote = { ...quickBooksInvoice, DueDate: '2026-12-11' };
  let matches = [remote];
  const { db, worker } = fixture({ overrides: { query: async () => matches } });
  db.set('salesInvoices/invoice', { ...localInvoice, dueDate: new Date('2026-12-10T07:00:00Z') });
  await worker.callback(await authorize(worker));
  const read = data => worker.reviewRecords(request({ kind: 'invoices', side: 'dripDrop', id: 'invoice', action: 'read', ...data }));
  const saved = await read();
  const { dueDate, ...priorProjection } = saved.local;
  assert.equal(dueDate, '2026-12-09');
  assert.equal(saved.fingerprint, hash(JSON.stringify([priorProjection, null])));
  const result = await read({ findInvoiceMatch: true });
  assert.equal(result.quickBooks.id, '90');
  assert.deepEqual(result.fields.find(field => field.id === 'dueDate'), {
    id: 'dueDate', label: 'Due date', local: '2026-12-09', quickBooks: '2026-12-11', differs: true,
  });
  assert.equal(result.fingerprint, (await read({ matchId: '90' })).fingerprint);
  assert.equal((await read({ findInvoiceMatch: true, matchId: '' })).quickBooks, null);
  matches = [remote, { ...remote, Id: '91' }];
  assert.equal((await read({ findInvoiceMatch: true })).invoiceMatch, 'ambiguous');
  await assert.rejects(read({ id: 'other', findInvoiceMatch: true }), { code: 'not-found' });
});

test('invoice export preflight requires current invoice and dependency reviews and catches existing invoices', async () => {
  let existing = [];
  const { worker, db } = fixture({ overrides: { query: async (_token, _realm, entity) => {
    if (entity === 'Invoice') return existing;
    if (entity === 'Customer') return [{ Id: '8', DisplayName: 'Customer', SyncToken: '1' }];
    return [{ Id: '9', Type: 'Service', Name: 'Pool cleaning', Taxable: false, SyncToken: '1' }];
  } } });
  const open = { ...localInvoice, invoiceNumber: 'INV-OPEN', status: 'open', customerId: 'customer', dueDate: firstDay,
    taxAmountCents: 0, amountPaidCents: 0, amountDueCents: 12000,
    lineItems: [{ catalogItemId: 'cleaning', type: 'service', name: 'Pool cleaning', quantity: 1, unitAmountCents: 12000, totalAmountCents: 12000 }] };
  db.set('salesInvoices/open', open);
  db.set('companies/one/customers/customer', { name: 'Customer' });
  db.set('companies/one/salesCatalogItems/cleaning', { name: 'Pool cleaning', type: 'service', taxable: false });
  await worker.callback(await authorize(worker));

  const preflight = ids => worker.reviewRecords(request({ action: 'preflightInvoices', kind: 'invoices', ids }));
  const save = async (kind, id, matchId = '') => {
    const anchor = { kind, id, side: 'dripDrop', matchId };
    const { fingerprint } = await worker.reviewRecords(request({ ...anchor, action: 'read' }));
    await worker.reviewRecords(request({ ...anchor, action: 'save', decision: 'dripDrop', revision: '', fingerprint }));
  };
  const initial = await preflight(['open', 'invoice', 'other']);
  assert.deepEqual(initial.rows.map(row => row.status), ['blocked', 'blocked', 'blocked']);
  assert.match(initial.rows[0].issues[0], /Keep DripDrop/);
  assert.ok(initial.rows[1].issues.some(issue => /tax/i.test(issue)));
  assert.equal(initial.rows[2].number, '');
  await save('invoices', 'open');
  assert.deepEqual((await preflight(['open'])).rows[0].issues.map(issue => issue.split(' ').slice(0, 3).join(' ')), ['Review and match', 'Match every line']);
  await save('customers', 'customer', '8');
  await save('services', 'cleaning', '9');
  const before = [...db.records];
  assert.deepEqual((await preflight(['open'])).rows[0], { id: 'open', number: 'INV-OPEN', status: 'eligible', issues: [] });
  assert.deepEqual([...db.records], before);

  db.set('companies/one/customers/customer', { name: 'Renamed customer' });
  assert.match((await preflight(['open'])).rows[0].issues[0], /match the customer/);
  db.set('salesInvoices/open', { ...open, customerName: 'Renamed customer' });
  assert.match((await preflight(['open'])).rows[0].issues[0], /changed since review/);
  existing = [{ Id: '90', DocNumber: 'INV-OPEN' }];
  assert.equal((await preflight(['open'])).rows[0].status, 'existing');
  existing.push({ Id: '91', DocNumber: 'INV-OPEN' });
  assert.match((await preflight(['open'])).rows[0].issues[0], /duplicate QuickBooks/);
});

test('a demo export matches both lines and recovers the same invoice after losing the create response', async () => {
  const records = { Invoice: [], Customer: [], Item: [] };
  const creates = [];
  const { worker, db } = fixture({ overrides: {
    query: async (_token, _realm, entity, statement) => {
      if (entity === 'Account') return [{ Id: '1', Name: 'Sales of Product Income', AccountSubType: 'SalesOfProductIncome' }];
      const id = /WHERE Id = '(\d+)'/.exec(statement)?.[1];
      const name = /WHERE (Name|DisplayName|DocNumber) = '([^']+)'/.exec(statement);
      return records[entity].filter(row => id ? row.Id === id : name && row[name[1]] === name[2]);
    },
    create: async (_token, _realm, entity, body, requestId) => {
      creates.push({ entity, body, requestId });
      const record = { ...body, Id: String(100 + creates.length), Active: true };
      if (entity === 'Invoice') Object.assign(record, { TotalAmt: 147, Balance: 147 });
      records[entity].push(record);
      if (entity === 'Invoice') throw new Error('Response lost after write');
      return record;
    },
  } });
  const source = { ...localInvoice, devMockData: true, invoiceNumber: 'DEMO-OPEN', status: 'open', customerId: 'demo', customerName: 'Demo Customer', dueDate: firstDay,
    amountPaidCents: 0, amountDueCents: 14700, totalAmountCents: 14700, taxAmountCents: 0, lineItems: [
      { type: 'service', name: 'Weekly pool care', quantity: 1, unitAmountCents: 13500, totalAmountCents: 13500, taxable: false },
      { type: 'chemical', name: 'Liquid chlorine', quantity: 2, unitAmountCents: 600, totalAmountCents: 1200, taxable: false },
    ] };
  db.set('salesInvoices/demo-open', source);
  db.set('companies/one/customers/demo', { devMockData: true, name: 'Demo Customer', email: 'customer@local.example.test' });
  await worker.callback(await authorize(worker));
  const call = (action, data = {}) => worker.reviewRecords(request({ kind: 'invoices', id: 'demo-open', side: 'dripDrop', action, ...data }));
  const { fingerprint } = await call('read');
  await call('save', { decision: 'dripDrop', revision: '', fingerprint });
  assert.equal((await call('previewInvoiceExport')).export.state, 'blocked');
  await assert.rejects(call('prepareDemoMatches'), { code: 'failed-precondition' });
  await call('prepareDemoMatches', { approved: true });
  await call('prepareDemoMatches', { approved: true });
  assert.deepEqual(creates.map(call => call.entity), ['Customer', 'Item', 'Item']);
  assert.deepEqual(records.Item.map(item => item.Type), ['Service', 'NonInventory']);
  const { export: plan } = await call('previewInvoiceExport');
  assert.equal(plan.state, 'eligible');
  await assert.rejects(call('exportInvoice', { approval: plan.approval }), { code: 'failed-precondition' });
  const approved = { approved: true, approval: plan.approval };
  await assert.rejects(call('exportInvoice', approved), { code: 'unavailable' });
  assert.equal((await call('previewInvoiceExport')).export.state, 'pending');
  const { export: recovered } = await call('exportInvoice', approved);
  assert.equal(recovered.result, 'recovered');
  const { export: retry } = await call('exportInvoice', approved);
  assert.equal(retry.confirmedCount, 1);
  assert.equal(retry.quickBooksId, recovered.quickBooksId);
  assert.equal(creates.filter(call => call.entity === 'Invoice').length, 1);
  assert.deepEqual(creates.at(-1).body.Line.map(line => line.Amount), [135, 12]);
  assert.deepEqual(db.records.get('salesInvoices/demo-open'), source);
});

const paidExportCases = [
  { status: 'paid', invoiceNumber: 'DEMO-PAID', totalCents: 13700, paymentCents: 13700 },
  { status: 'partiallyPaid', invoiceNumber: 'DEMO-PARTIALLYPAID', totalCents: 14000, paymentCents: 5000 },
];

for (const { status, invoiceNumber, totalCents, paymentCents } of paidExportCases) test(`${invoiceNumber} recovers its linked check after a lost response and verifies both records and balance on retry`, async () => {
  const records = { Invoice: [], Payment: [], Customer: [], Item: [] };
  const creates = [];
  const balanceCents = totalCents - paymentCents;
  const { worker, db } = fixture({ overrides: {
    query: async (_token, _realm, entity, statement) => {
      if (entity === 'Account') return [{ Id: '1', Name: 'Sales of Product Income', AccountSubType: 'SalesOfProductIncome' }];
      if (entity === 'PaymentMethod') return [{ Id: '5', Name: 'Check', Active: true, Type: 'NON_CREDIT_CARD' }];
      if (entity === 'Payment') return records.Payment.filter(row => statement.includes(`PaymentRefNum = '${row.PaymentRefNum}'`) && statement.includes(`CustomerRef = '${row.CustomerRef.value}'`));
      const id = /WHERE Id = '(\d+)'/.exec(statement)?.[1];
      const name = /WHERE (Name|DisplayName|DocNumber) = '([^']+)'/.exec(statement);
      return records[entity].filter(row => id ? row.Id === id : name && row[name[1]] === name[2]);
    },
    create: async (_token, _realm, entity, body, requestId) => {
      creates.push({ entity, body, requestId });
      const record = { ...body, Id: String(200 + creates.length), Active: true };
      if (entity === 'Invoice') Object.assign(record, { TotalAmt: totalCents / 100, Balance: totalCents / 100 });
      records[entity].push(record);
      if (entity === 'Payment') {
        const target = records.Invoice.find(invoice => invoice.Id === body.Line[0].LinkedTxn[0].TxnId);
        Object.assign(target, { Balance: target.TotalAmt - body.TotalAmt, LinkedTxn: [{ TxnType: 'Payment', TxnId: record.Id }] });
        record.UnappliedAmt = 0;
        throw new Error('Response lost after posting the linked check');
      }
      return record;
    },
  } });
  const source = { ...localInvoice, devMockData: true, invoiceNumber, status, customerId: 'demo', customerName: 'Demo Customer', dueDate: firstDay,
    amountPaidCents: paymentCents, amountDueCents: balanceCents, totalAmountCents: totalCents, taxAmountCents: 0, lineItems: [
      { type: 'service', name: 'Weekly pool care', quantity: 1, unitAmountCents: totalCents - 1200, totalAmountCents: totalCents - 1200, taxable: false },
      { type: 'chemical', name: 'Liquid chlorine', quantity: 2, unitAmountCents: 600, totalAmountCents: 1200, taxable: false },
    ] };
  const check = { companyId: 'one', invoiceId: 'demo-paid', customerId: 'demo', status: 'posted', source: 'manual',
    method: 'check', grossPosted: true, currency: 'usd', amountCents: paymentCents, netAmountCents: paymentCents, referenceNumber: invoiceNumber, receivedAt: firstDay };
  db.set('salesInvoices/demo-paid', source);
  db.set('salesPayments/demo-check', check);
  db.set('companies/one/customers/demo', { devMockData: true, name: 'Demo Customer', email: 'customer@local.example.test' });
  await worker.callback(await authorize(worker));
  const call = (action, data = {}) => worker.reviewRecords(request({ kind: 'invoices', id: 'demo-paid', side: 'dripDrop', action, ...data }));
  const { fingerprint } = await call('read');
  await call('save', { decision: 'dripDrop', revision: '', fingerprint });
  await call('prepareDemoMatches', { approved: true });
  const { export: plan } = await call('previewInvoiceExport');
  assert.equal(plan.state, 'eligible');
  assert.deepEqual(plan.summary.payment, { amountCents: paymentCents, date: '2026-12-01', reference: invoiceNumber, method: 'Check' });
  assert.equal(plan.summary.balanceCents, balanceCents);
  const approved = { approved: true, approval: plan.approval };
  db.set('salesPayments/demo-check', { ...check, amountCents: paymentCents - 100, netAmountCents: paymentCents - 100 });
  assert.match((await call('previewInvoiceExport')).export.issues[0], /matches the recorded payment amount/);
  db.set('salesPayments/demo-check', check);
  db.set('salesPayments/demo-check-copy', { ...check });
  assert.equal((await call('previewInvoiceExport')).export.state, 'blocked');
  await assert.rejects(call('exportInvoice', approved), { code: 'failed-precondition' });
  db.records.delete('salesPayments/demo-check-copy');
  await assert.rejects(call('exportInvoice', approved), { code: 'unavailable' });
  assert.equal((await call('previewInvoiceExport')).export.state, 'pending');
  const { export: recovered } = await call('exportInvoice', approved);
  const { export: retry } = await call('exportInvoice', approved);
  assert.equal(retry.verifiedBalanceCents, balanceCents);
  assert.equal(recovered.verifiedBalanceCents, balanceCents);
  assert.deepEqual([retry.confirmedCount, retry.confirmedPaymentCount], [1, 1]);
  assert.deepEqual([retry.quickBooksId, retry.paymentId], [recovered.quickBooksId, recovered.paymentId]);
  assert.deepEqual(records.Payment[0].Line[0].LinkedTxn, [{ TxnType: 'Invoice', TxnId: retry.quickBooksId }]);
  assert.equal(records.Payment[0].Line[0].Amount, paymentCents / 100);
  records.Invoice[0].Balance += 1;
  await assert.rejects(call('exportInvoice', approved), { code: 'failed-precondition' });
  assert.equal(creates.filter(transaction => transaction.entity === 'Invoice').length, 1);
  assert.equal(creates.filter(transaction => transaction.entity === 'Payment').length, 1);
  assert.notEqual(creates.at(-2).requestId, creates.at(-1).requestId);
  assert.deepEqual(db.records.get('salesInvoices/demo-paid'), source);
  assert.deepEqual(db.records.get('salesPayments/demo-check'), check);
});

test('DEMO-REFUND records the gross payment and offset separately, then recovers one refund receipt after losing its response', async () => {
  const records = { Invoice: [], Payment: [], RefundReceipt: [], Customer: [], Item: [] };
  const creates = [];
  const { worker, db } = fixture({ overrides: {
    query: async (_token, _realm, entity, statement) => {
      if (entity === 'Account') return statement.includes('Other Current Asset')
        ? [{ Id: '2', Name: 'Undeposited Funds', AccountSubType: 'UndepositedFunds' }]
        : [{ Id: '1', Name: 'Sales of Product Income', AccountSubType: 'SalesOfProductIncome' }];
      if (entity === 'Payment') return records.Payment.filter(row => statement.includes(`PaymentRefNum = '${row.PaymentRefNum}'`) && statement.includes(`CustomerRef = '${row.CustomerRef.value}'`));
      const id = /WHERE Id = '(\d+)'/.exec(statement)?.[1];
      const name = /WHERE (Name|DisplayName|DocNumber) = '([^']+)'/.exec(statement);
      return records[entity].filter(row => id ? row.Id === id : name && row[name[1]] === name[2]);
    },
    create: async (_token, _realm, entity, body, requestId) => {
      creates.push({ entity, body, requestId });
      const record = { ...body, Id: String(300 + creates.length), Active: true };
      records[entity].push(record);
      if (entity === 'Invoice') Object.assign(record, { TotalAmt: 45, Balance: 45 });
      if (entity === 'Payment') {
        const invoice = records.Invoice.find(row => row.Id === body.Line[0].LinkedTxn[0].TxnId);
        invoice.Balance -= body.TotalAmt;
        invoice.LinkedTxn = [{ TxnType: 'Payment', TxnId: record.Id }];
        record.UnappliedAmt = 0;
      }
      if (entity === 'RefundReceipt') {
        record.TotalAmt = body.Line[0].Amount;
        throw new Error('Response lost after creating the refund receipt');
      }
      return record;
    },
  } });
  const source = { ...localInvoice, devMockData: true, invoiceNumber: 'DEMO-REFUND', status: 'paid', customerId: 'demo', customerName: 'Demo Customer', dueDate: firstDay,
    amountPaidCents: 3500, amountRefundedCents: 1000, refundCreditCents: 1000, amountDueCents: 0, totalAmountCents: 4500, taxAmountCents: 0,
    lineItems: [{ type: 'service', name: 'Demo filter inspection', quantity: 1, unitAmountCents: 4500, totalAmountCents: 4500 }] };
  const payment = { companyId: 'one', invoiceId: 'demo-refund', customerId: 'demo', devMockData: true, status: 'partiallyRefunded', method: 'stripeCard',
    grossPosted: true, currency: 'usd', amountCents: 4500, netAmountCents: 3500, refundedAmountCents: 1000, referenceNumber: 'DEMO-REFUND', receivedAt: firstDay };
  const refund = { companyId: 'one', invoiceId: 'demo-refund', customerId: 'demo', devMockData: true, paymentId: 'demo-card', kind: 'refund', status: 'succeeded',
    currency: 'usd', amountCents: 1000, cashMovements: [{ amountCents: -1000, currency: 'usd', createdAtMillis: firstDay.getTime() + 3600000 }] };
  db.set('salesInvoices/demo-refund', source);
  db.set('salesPayments/demo-card', payment);
  db.set('salesPaymentAdjustments/demo-refund', refund);
  db.set('companies/one/customers/demo', { devMockData: true, name: 'Demo Customer', email: 'customer@local.example.test' });
  await worker.callback(await authorize(worker));
  const call = (action, data = {}) => worker.reviewRecords(request({ kind: 'invoices', id: 'demo-refund', side: 'dripDrop', action, ...data }));
  const { fingerprint } = await call('read');
  await call('save', { decision: 'dripDrop', revision: '', fingerprint });
  await call('prepareDemoMatches', { approved: true });
  const { export: plan } = await call('previewInvoiceExport');
  assert.equal(plan.state, 'eligible');
  assert.deepEqual([plan.summary.totalCents, plan.summary.payment.amountCents, plan.summary.refund.amountCents, plan.summary.balanceCents], [4500, 4500, 1000, 0]);
  const approved = { approved: true, approval: plan.approval };
  db.set('salesPaymentAdjustments/demo-refund', { ...refund, cashMovements: [{ ...refund.cashMovements[0], amountCents: -1200 }] });
  assert.match((await call('previewInvoiceExport')).export.issues[0], /outgoing cash movement/);
  await assert.rejects(call('exportInvoice', approved), { code: 'failed-precondition' });
  db.set('salesPaymentAdjustments/demo-refund', refund);
  await assert.rejects(call('exportInvoice', approved), { code: 'unavailable' });
  assert.equal((await call('previewInvoiceExport')).export.state, 'pending');
  const { export: recovered } = await call('exportInvoice', approved);
  const { export: retried } = await call('exportInvoice', approved);
  assert.deepEqual([retried.confirmedCount, retried.confirmedPaymentCount, retried.confirmedRefundCount, retried.verifiedBalanceCents], [1, 1, 1, 0]);
  assert.deepEqual([retried.quickBooksId, retried.paymentId, retried.refundId], [recovered.quickBooksId, recovered.paymentId, recovered.refundId]);
  const transactions = creates.filter(call => ['Invoice', 'Payment', 'RefundReceipt'].includes(call.entity));
  assert.deepEqual(transactions.map(call => call.entity), ['Invoice', 'Payment', 'RefundReceipt']);
  assert.equal(new Set(transactions.map(call => call.requestId)).size, 3);
  assert.equal(transactions[1].body.TotalAmt, 45);
  assert.equal(transactions[1].body.Line[0].LinkedTxn[0].TxnId, retried.quickBooksId);
  assert.equal(transactions[2].body.Line[0].Amount, 10);
  assert.equal(transactions[2].body.Line[0].SalesItemLineDetail.ItemRef.value, transactions[0].body.Line[0].SalesItemLineDetail.ItemRef.value);
  assert.equal(transactions[2].body.DepositToAccountRef.value, transactions[1].body.DepositToAccountRef.value);
  assert.deepEqual(db.records.get('salesInvoices/demo-refund'), source);
  assert.deepEqual(db.records.get('salesPayments/demo-card'), payment);
  assert.deepEqual(db.records.get('salesPaymentAdjustments/demo-refund'), refund);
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
