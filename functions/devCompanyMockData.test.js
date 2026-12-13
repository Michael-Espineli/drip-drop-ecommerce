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

const request = (days, uid = owner, action) => ({ auth: { uid }, data: { companyId, days, action } });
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
  db.set(`companies/${companyId}/roles/tech-role`, { id: 'tech-role', name: 'Tech' });
  const running = generator(db)(request(2, owner, 'setup'));
  await assert.rejects(generator(db)(request(2)), { code: 'aborted' });
  const initial = await running;
  assert.ok(initial.created > 0);
  assert.equal(mockRows(db, `companies/${companyId}/stopData/`).length, 0);
  assert.equal(mockRows(db, 'salesInvoices/').length, 0);
  const history = await generator(db)(request(2, owner, 'history'));
  assert.equal(history.historyWeekdays, 1);
  assert.equal((await generator(db)(request(2))).created, 0);
  const customers = mockRows(db, `companies/${companyId}/customers/`);
  assert.equal(customers.length, 75);
  assert.equal(new Set(customers.map(row => row.email)).size, 75);
  assert.deepEqual(customers.slice(0, 6).map(row => row.lastName), ['Baggins', 'Gamgee', 'Organa', 'Skywalker', 'Parker', 'Khan']);
  assert.ok(customers.every(row => row.email.endsWith('.example.test')));
  const settings = mockRows(db, `companies/${companyId}/settings/emailConfiguration/customerConfiguration/`);
  assert.equal(settings.length, 75);
  assert.ok(settings.every(row => row.emailIsOn === false));
  const recurringStops = mockRows(db, `companies/${companyId}/recurringServiceStop/`);
  assert.equal(recurringStops.length, customers.length);
  const routes = mockRows(db, `companies/${companyId}/recurringRoutes/`);
  const technicians = mockRows(db, `companies/${companyId}/companyUsers/`);
  assert.equal(technicians.length, 3);
  assert.ok(technicians.every(({ roleId, roleName }) => roleId === 'tech-role' && roleName === 'Tech'));
  assert.equal(routes.length, 15);
  assert.equal(new Set(routes.flatMap(route => route.rssIds)).size, 75);
  for (const day of ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']) {
    const daily = routes.filter(route => route.day === day);
    assert.equal(new Set(daily.map(route => route.techId)).size, 3);
    assert.equal(daily.reduce((count, route) => count + route.rssIds.length, 0), 15);
    assert.ok(new Set(daily.map(route => route.rssIds.length)).size > 1);
  }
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
  assert.equal(mockRows(db, dosagePath).length, 15);
  const result = await generator(db)(request(5));
  assert.ok(result.created > 0);
  assert.equal(mockRows(db, dosagePath).length, 45);
  assert.equal(mockRows(db, stopPath).filter(row => row.operationStatus === 'Finished').length, 45);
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
  assert.equal(mockRows(db, stopPath).filter(row => row.operationStatus === 'Finished').length, 60);
  assert.equal(mockRows(db, stopPath).filter(row => row.operationStatus !== 'Finished').length, 75);
  assert.ok(mockRows(db, dosagePath).every(row => db.records.get(stopPath + row.serviceStopId).operationStatus === 'Finished'));
});

test('reseeding repairs demo technicians and chemistry templates while preserving custom fields', async () => {
  const db = fixture();
  const companyPath = `companies/${companyId}/`;
  const roster = `${companyPath}companyUsers/`;
  const readings = `${companyPath}settings/readings/readings/`;
  const dosages = `${companyPath}settings/dosages/dosages/`;
  const generate = generator(db);
  await generate(request(2, owner, 'setup'));
  const [unassigned, { roleId: omittedRoleId, ...legacy }, configured] = mockRows(db, roster);
  const [{ linkedDosage, ...legacyReading }] = mockRows(db, readings);
  const [{ strength, ...legacyDosage }] = mockRows(db, dosages);
  assert.equal(unassigned.roleId, '');
  assert.equal(omittedRoleId, '');
  assert.equal(linkedDosage, '');
  assert.equal(strength, 0);

  db.set(roster + legacy.id, { ...legacy, userName: 'Edited demo name' });
  db.set(roster + configured.id, { roleId: 'custom-role', roleName: 'Pool Lead' }, { merge: true });
  db.set(`${companyPath}roles/technician-role`, { id: 'technician-role', name: 'Technician' });
  db.set(readings + legacyReading.id, { ...legacyReading, lowWarning: 7 });
  db.set(dosages + legacyDosage.id, { ...legacyDosage, priceCents: 725 });
  db.set(readings + 'real-template', { name: 'Existing reading' });

  const result = await generate(request(2, owner, 'setup'));
  assert.equal(result.created, 0);
  assert.equal(result.updated, 4);
  assert.equal(db.records.get(roster + unassigned.id).roleId, 'technician-role');
  assert.deepEqual(db.records.get(roster + legacy.id), {
    ...legacy, userName: 'Edited demo name', roleId: 'technician-role', roleName: 'Technician',
  });
  assert.equal(db.records.get(roster + configured.id).roleId, 'custom-role');
  assert.equal(db.records.get(roster + configured.id).roleName, 'Pool Lead');
  assert.deepEqual(db.records.get(readings + legacyReading.id), { ...legacyReading, lowWarning: 7, linkedDosage: '' });
  assert.deepEqual(db.records.get(dosages + legacyDosage.id), { ...legacyDosage, priceCents: 725, strength: 0 });
  assert.deepEqual(db.records.get(readings + 'real-template'), { name: 'Existing reading' });
  assert.equal((await generate(request(2, owner, 'setup'))).updated, 0);
});

test('ninety days of weekday history can span transactions and does not reuse another company’s IDs', async () => {
  const db = fixture();
  const result = await generator(db)(request(90));
  assert.ok(result.created > 2000);
  assert.equal(mockRows(db, `companies/${companyId}/stopData/`).length, result.historyWeekdays * 15);
  db.set('companies/second-company', company);
  await generator(db)({ ...request(90), data: { companyId: 'second-company', days: 90 } });
  assert.equal(mockRows(db, 'companies/second-company/stopData/').length, result.historyWeekdays * 15);
  const invoices = mockRows(db, 'salesInvoices/');
  assert.ok(invoices.some(row => row.companyId === companyId));
  assert.ok(invoices.some(row => row.companyId === 'second-company'));
});
