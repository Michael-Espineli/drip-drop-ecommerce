const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MemoryFirestore } = require('./testSupport/memoryFirestore');
const { createDevCompanyMockData, mockCompanyKey } = require('./devCompanyMockData');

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
  const dailyTotals = [];
  for (const day of ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']) {
    const daily = routes.filter(route => route.day === day);
    assert.equal(new Set(daily.map(route => route.techId)).size, 3);
    dailyTotals.push(daily.reduce((count, route) => count + route.rssIds.length, 0));
    assert.ok(new Set(daily.map(route => route.rssIds.length)).size > 1);
  }
  assert.equal(new Set(dailyTotals).size, 5);
  assert.equal(dailyTotals.reduce((total, count) => total + count, 0) / 5, 15);
  const routeSizes = routes.map(route => route.rssIds.length);
  assert.equal(Math.min(...routeSizes), 2);
  assert.equal(Math.max(...routeSizes), 7);
  for (const technician of technicians) {
    const week = routes.filter(route => route.techId === technician.id);
    assert.equal(week.reduce((sum, route) => sum + route.rssIds.length, 0) / week.length, 5);
  }
  for (const stop of recurringStops) {
    assert.equal(stop.frequency, 'Weekly');
    assert.ok(stop.day);
    assert.deepEqual(stop.daysOfWeek, [stop.day]);
  }
  assert.deepEqual(mockRows(db, 'homeownerServiceRequests/').map(row => row.homeownerName), ['Arwen Undómiel', 'Ahsoka Tano', 'Miles Morales']);
  const job = mockRows(db, `companies/${companyId}/workOrders/`).find(row => row.internalId === 'DEMO-JOB-OPEN');
  assert.equal(job.operationStatus, 'Unscheduled');
  assert.equal(job.billingStatus, 'Accepted');
  assert.equal(mockRows(db, `companies/${companyId}/todoItems/`)[0].status, 'open');
  const [repair] = mockRows(db, `companies/${companyId}/repairRequests/`);
  const shopping = mockRows(db, `companies/${companyId}/shoppingList/`).find(row => row.partApprovalRequestId);
  const [approval] = mockRows(db, 'customerPartApprovals/');
  assert.equal(repair.jobIds[0], shopping.jobId);
  assert.equal(approval.shoppingListItemId, shopping.id);
  const receipt = mockRows(db, `companies/${companyId}/receipts/`).find(row => row.invoiceNum === 'DEMO-RECEIPT-1');
  assert.equal(db.records.get(`companies/${companyId}/purchasedItems/${receipt.purchasedItemIds[0]}`).receiptId, receipt.id);
  const [statement] = mockRows(db, `companies/${companyId}/technicianPayStatements/`);
  const [payLine] = mockRows(db, `companies/${companyId}/technicianPayLineItems/`);
  assert.equal(payLine.payStatementId, statement.id);
  assert.equal(payLine.totalAmountCents, statement.totalCents);
  db.set(`companies/${companyId}/customers/${customers[0].id}`, { billingNotes: 'Edited sample' }, { merge: true });
  const dosagePath = `companies/${companyId}/stopData/`;
  const stopPath = `companies/${companyId}/serviceStops/`;
  assert.equal(mockRows(db, dosagePath).length, 18);
  const result = await generator(db)(request(5));
  assert.ok(result.created > 0);
  assert.equal(mockRows(db, dosagePath).length, 47);
  const recurringVisits = () => mockRows(db, stopPath).filter(row => row.recurringServiceStopId);
  assert.equal(recurringVisits().filter(row => row.operationStatus === 'Finished').length, 47);
  assert.equal(mockRows(db, `companies/${companyId}/customers/`)[0].billingNotes, 'Edited sample');
  assert.equal(db.records.get(`companies/${companyId}/customers/real`).billingNotes, 'Keep this');
  const invoices = mockRows(db, 'salesInvoices/');
  for (const invoice of invoices) {
    assert.equal(invoice.amountPaidCents + invoice.amountDueCents + (invoice.refundCreditCents || 0), invoice.totalAmountCents);
    assert.equal(invoice.receiptsEnabled, false);
    assert.equal(invoice.sentAt, undefined);
    if (invoice.jobId) assert.equal(db.records.get(`companies/${companyId}/workOrders/${invoice.jobId}`).salesInvoiceId, invoice.id);
    else assert.ok(db.records.has(`salesAgreements/${invoice.agreementId}`));
  }
  for (const payment of mockRows(db, 'salesPayments/')) {
    assert.equal(payment.netAmountCents, db.records.get(`salesInvoices/${payment.invoiceId}`).amountPaidCents);
    assert.equal(payment.receiptsEnabled, false);
  }
  const nextDay = new Date('2026-12-10T03:00:00Z');
  await generator(db, nextDay)(request(5));
  assert.equal(recurringVisits().filter(row => row.operationStatus === 'Finished').length, 59);
  assert.equal(recurringVisits().filter(row => row.operationStatus !== 'Finished').length, 75);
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

test('setup seeds the catalogs and maintenance board, and 30 days of history covers all job and purchasing stages', async () => {
  const db = fixture();
  const companyPath = `companies/${companyId}/`;
  const generate = generator(db);
  await generate(request(30, owner, 'setup'));
  const products = mockRows(db, `${companyPath}settings/genericItems/genericItems/`);
  assert.ok(products.length >= 5 && products.every(product => product.active && product.defaultCostCents > 0));
  const services = mockRows(db, `${companyPath}salesCatalogItems/`);
  assert.deepEqual(new Set(services.map(item => item.billingBehavior)), new Set(['recurring', 'oneTime']));
  assert.ok(services.every(item => item.active && item.unitAmountCents > 0));
  const equipment = mockRows(db, `${companyPath}equipment/`);
  const filters = equipment.filter(row => row.type === 'Filter');
  const saltCells = equipment.filter(row => row.type === 'Salt Cell');
  assert.ok(saltCells.length && saltCells.every(row => row.needsService && row.nextServiceDate));
  assert.ok(equipment.some(row => row.status === 'Needs Repair'));
  assert.ok(equipment.some(row => row.status === 'Nonoperational'));
  assert.ok(equipment.some(row => !row.isActive && row.status === 'Replaced'));
  assert.ok(filters.some(row => row.isActive && row.status === 'Needs Maintenance'));
  assert.ok(filters.some(row => row.status === 'Operational' && row.needsService && row.nextServiceDate <= today));
  assert.ok(filters.some(row => row.status === 'Operational' && row.nextServiceDate > today && row.nextServiceDate - today <= 14 * 86400000));
  assert.ok(filters.some(row => row.nextServiceDate - today > 14 * 86400000));
  const customers = mockRows(db, `${companyPath}customers/`);
  const notes = customers.flatMap(customer => mockRows(db, `${companyPath}customers/${customer.id}/notes/`));
  assert.ok(notes.length >= 10 && notes.every(row => row.note && row.authorName));
  assert.deepEqual(new Set(notes.map(note => note.audience)), new Set(['office', 'field']));

  const { historyWeekdays } = await generate(request(30, owner, 'history'));
  const jobs = mockRows(db, `${companyPath}workOrders/`);
  assert.deepEqual(new Set(jobs.map(row => row.operationStatus)), new Set([
    'Draft', 'Estimate Pending', 'Unscheduled', 'Scheduled', 'In Progress', 'Waiting for Parts', 'Finished', 'Canceled',
  ]));
  assert.deepEqual(new Set(jobs.map(row => row.billingStatus)), new Set([
    'Draft', 'Estimate', 'Accepted', 'In Progress', 'Invoiced', 'Paid', 'Comped', 'Customer Resolved', 'Canceled', 'Expired', 'Rejected',
  ]));
  const historicalWindowStart = new Date('2026-11-08T08:00:00Z');
  assert.ok(jobs.every(row => row.dateCreated >= historicalWindowStart && row.dateCreated < today));
  for (const job of jobs) {
    for (const id of job.serviceStopIds) assert.equal(db.records.get(`${companyPath}serviceStops/${id}`).jobId, job.id);
  }
  const receipts = mockRows(db, `${companyPath}receipts/`);
  assert.equal(receipts.length, historyWeekdays + 1);
  for (const receipt of receipts) {
    let cost = 0;
    assert.equal(receipt.purchasedItemIds.length, receipt.numberOfItems);
    for (const id of receipt.purchasedItemIds) {
      const item = db.records.get(`${companyPath}purchasedItems/${id}`);
      assert.equal(item.receiptId, receipt.id);
      assert.ok(products.some(product => product.id === item.productId));
      cost += item.price * Number(item.quantityString);
    }
    assert.equal(receipt.cost, cost);
    assert.equal(receipt.costAfterTax, cost + receipt.tax);
  }
  const shopping = mockRows(db, `${companyPath}shoppingList/`);
  assert.deepEqual(new Set(shopping.map(item => item.status)), new Set(['Need to Purchase', 'Purchased', 'Installed']));
  for (const item of shopping.filter(item => item.purchasedItemId)) {
    const purchase = db.records.get(`${companyPath}purchasedItems/${item.purchasedItemId}`);
    assert.equal(purchase.shoppingListItemId, item.id);
    assert.equal(purchase.jobId, item.jobId);
  }
  assert.equal((await generate(request(30, owner, 'history'))).created, 0);
});

test('adding data to an older demo keeps routes intact and fills in untouched demo filter maintenance', async () => {
  const db = fixture();
  const prefix = `dev_mock_${mockCompanyKey(companyId)}`;
  const companyPath = `companies/${companyId}/`;
  const filterId = `${prefix}_filter_0`;
  const customizedId = `${prefix}_filter_1`;
  const existing = { id: filterId, devMockData: true, isActive: true, status: 'Active', type: 'Filter', currentPressure: 15 };
  db.set(`${companyPath}equipment/${filterId}`, existing);
  db.set(`${companyPath}equipment/${customizedId}`, { ...existing, id: customizedId, needsService: false });
  db.set(`${companyPath}recurringServiceStop/${prefix}_recurring_0`, {
    id: `${prefix}_recurring_0`, devMockData: true, recurringRouteId: `${prefix}_planned_0_0`, day: 'Monday',
  });
  const generate = generator(db);
  await generate(request(30, owner, 'history'));
  const routes = mockRows(db, `${companyPath}recurringRoutes/`);
  assert.equal(routes.find(route => route.id === `${prefix}_planned_0_0`).rssIds.length, 6);
  assert.equal(db.records.get(`${companyPath}equipment/${filterId}`).needsService, true);
  assert.equal(db.records.get(`${companyPath}equipment/${filterId}`).currentPressure, 15);
  assert.equal(db.records.get(`${companyPath}equipment/${customizedId}`).needsService, false);
  assert.equal((await generate(request(30, owner, 'history'))).updated, 0);
});

test('ninety days of weekday history can span transactions and does not reuse another company’s IDs', async () => {
  const db = fixture();
  const result = await generator(db)(request(90));
  assert.ok(result.created > 2000);
  const visitCount = mockRows(db, `companies/${companyId}/stopData/`).length;
  assert.ok(visitCount > result.historyWeekdays * 14 && visitCount < result.historyWeekdays * 16);
  db.set('companies/second-company', company);
  await generator(db)({ ...request(90), data: { companyId: 'second-company', days: 90 } });
  assert.equal(mockRows(db, 'companies/second-company/stopData/').length, visitCount);
  const invoices = mockRows(db, 'salesInvoices/');
  assert.ok(invoices.some(row => row.companyId === companyId));
  assert.ok(invoices.some(row => row.companyId === 'second-company'));
});
