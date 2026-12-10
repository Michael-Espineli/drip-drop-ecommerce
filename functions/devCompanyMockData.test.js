const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MemoryFirestore } = require('./testSupport/memoryFirestore');
const { createDevCompanyMockData } = require('./devCompanyMockData');

const owner = 'owner';
const companyId = 'demo-company';
const today = new Date('2026-12-09T03:00:00Z');
const company = { ownerId: owner, name: 'Example Pools' };

function fixture() {
  const db = new MemoryFirestore({
    [`companies/${companyId}`]: company,
    [`companies/${companyId}/customers/real`]: { firstName: 'Existing', billingNotes: 'Keep this' },
  });
  const transact = db.runTransaction.bind(db);
  db.runTransaction = (callback) => transact(tx => callback({
    ...tx,
    getAll: (...refs) => Promise.all(refs.map(tx.get)),
    create: tx.set,
  }));
  return db;
}

const request = (days, uid = owner) => ({ auth: { uid }, data: { companyId, days } });
const generator = (db, now = today, projectId = 'the-pool-app-dev') => createDevCompanyMockData(db, { projectId, now: () => now });
const mockRows = (db, prefix) => [...db.records].filter(([path, record]) =>
  path.startsWith(prefix) && !path.slice(prefix.length).includes('/') && record.devMockData).map(([, record]) => record);

test('only the development project and the company owner can add mock data', async () => {
  const db = fixture();
  const initial = [...db.records];
  await assert.rejects(generator(db, today, 'the-pool-app-3e652')(request(30)), { code: 'failed-precondition' });
  await assert.rejects(generator(db)({ data: request(30).data }), { code: 'unauthenticated' });
  await assert.rejects(generator(db)(request(30, 'different-owner')), { code: 'permission-denied' });
  for (const invalid of [0, -1, 91, 1.5, '30']) await assert.rejects(generator(db)(request(invalid)), { code: 'invalid-argument' });
  assert.deepEqual([...db.records], initial);
});

test('the requested history uses linked, non-deliverable records and is safe to repeat or extend', async () => {
  const db = fixture();
  const [initial, concurrent] = await Promise.all([generator(db)(request(2)), generator(db)(request(2))]);
  assert.ok(initial.created + concurrent.created > 0);
  assert.equal(initial.created * concurrent.created, 0);
  const customers = mockRows(db, `companies/${companyId}/customers/`);
  assert.deepEqual(customers.map(row => row.lastName), ['Baggins', 'Gamgee', 'Organa', 'Skywalker', 'Parker', 'Khan']);
  assert.ok(customers.every(row => row.email.endsWith('.example.test')));
  const settings = mockRows(db, `companies/${companyId}/settings/emailConfiguration/customerConfiguration/`);
  assert.equal(settings.length, 6);
  assert.ok(settings.every(row => row.emailIsOn === false));
  const recurringStops = mockRows(db, `companies/${companyId}/recurringServiceStop/`);
  assert.equal(recurringStops.length, customers.length);
  for (const stop of recurringStops) {
    assert.equal(stop.frequency, 'Weekly');
    assert.ok(stop.day);
    assert.deepEqual(stop.daysOfWeek, [stop.day]);
  }
  assert.deepEqual(mockRows(db, 'homeownerServiceRequests/').map(row => row.homeownerName), ['Arwen Undómiel', 'Ahsoka Tano', 'Miles Morales']);
  const [job] = mockRows(db, `companies/${companyId}/workOrders/`);
  assert.equal(job.operationStatus, 'Unscheduled');
  assert.equal(job.billingStatus, 'Accepted');
  assert.equal(mockRows(db, `companies/${companyId}/todoItems/`)[0].status, 'open');
  const [repair] = mockRows(db, `companies/${companyId}/repairRequests/`);
  const [shopping] = mockRows(db, `companies/${companyId}/shoppingList/`);
  const [approval] = mockRows(db, 'customerPartApprovals/');
  assert.equal(repair.jobIds[0], shopping.jobId);
  assert.equal(approval.shoppingListItemId, shopping.id);
  const [receipt] = mockRows(db, `companies/${companyId}/receipts/`);
  assert.equal(db.records.get(`companies/${companyId}/purchasedItems/${receipt.purchasedItemIds[0]}`).receiptId, receipt.id);
  const [statement] = mockRows(db, `companies/${companyId}/technicianPayStatements/`);
  const [payLine] = mockRows(db, `companies/${companyId}/technicianPayLineItems/`);
  assert.equal(payLine.payStatementId, statement.id);
  assert.equal(payLine.totalAmountCents, statement.totalCents);
  db.set(`companies/${companyId}/customers/${customers[0].id}`, { billingNotes: 'Edited sample' }, { merge: true });
  const dosagePath = `companies/${companyId}/stopData/`;
  const stopPath = `companies/${companyId}/serviceStops/`;
  assert.equal(mockRows(db, dosagePath).length, 2);
  const result = await generator(db)(request(5));
  assert.ok(result.created > 0);
  assert.equal(mockRows(db, dosagePath).length, 5);
  assert.equal(mockRows(db, stopPath).filter(row => row.operationStatus === 'Finished').length, 5);
  assert.equal(mockRows(db, `companies/${companyId}/customers/`)[0].billingNotes, 'Edited sample');
  assert.equal(db.records.get(`companies/${companyId}/customers/real`).billingNotes, 'Keep this');
  const invoices = mockRows(db, 'salesInvoices/');
  for (const invoice of invoices) {
    assert.equal(invoice.amountPaidCents + invoice.amountDueCents + (invoice.refundCreditCents || 0), invoice.totalAmountCents);
    assert.equal(invoice.receiptsEnabled, false);
    assert.equal(invoice.sentAt, undefined);
    assert.ok(db.records.has(`salesAgreements/${invoice.agreementId}`));
  }
  for (const payment of mockRows(db, 'salesPayments/')) {
    assert.equal(payment.netAmountCents, db.records.get(`salesInvoices/${payment.invoiceId}`).amountPaidCents);
    assert.equal(payment.receiptsEnabled, false);
  }
  const nextDay = new Date('2026-12-10T03:00:00Z');
  await generator(db, nextDay)(request(5));
  assert.equal(mockRows(db, stopPath).filter(row => row.operationStatus === 'Finished').length, 6);
  assert.equal(mockRows(db, stopPath).filter(row => row.operationStatus !== 'Finished').length, 1);
  assert.ok(mockRows(db, dosagePath).every(row => db.records.get(stopPath + row.serviceStopId).operationStatus === 'Finished'));
});

test('ninety days of history fit in one transaction and do not reuse another company’s IDs', async () => {
  const db = fixture();
  const result = await generator(db)(request(90));
  assert.ok(result.created < 450);
  assert.equal(mockRows(db, `companies/${companyId}/stopData/`).length, 90);
  db.set('companies/second-company', company);
  await generator(db)({ ...request(90), data: { companyId: 'second-company', days: 90 } });
  assert.equal(mockRows(db, 'companies/second-company/stopData/').length, 90);
  const invoices = mockRows(db, 'salesInvoices/');
  assert.ok(invoices.some(row => row.companyId === companyId));
  assert.ok(invoices.some(row => row.companyId === 'second-company'));
});
