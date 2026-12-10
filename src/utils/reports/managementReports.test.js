import { generateReport, loadReportSources, reportSourcePlan } from './reportRuntime';
import { reportSourcePermissions } from './reportCatalog';
import { exportJSON, followUpSourcesJSON, generateJSON } from './nativeReportRuntime';

const options = (reportType, overrides = {}) => ({
  reportType, companyId: 'company', mode: 'detail', asOf: '2026-12-08T12:00:00',
  reportPermissions: reportSourcePermissions, dateRange: { start: '2026-11-01', end: '2026-11-30' },
  regionalAccessEnabled: true, selectedCustomerTags: ['North'], ...overrides,
});
const customers = [
  { id: 'north', firstName: 'North customer', tags: ['North'] },
  { id: 'south', firstName: 'South customer', tags: ['South'] },
];
const rowsOf = (report) => report.groups.flatMap((group) => group.rows);
const stat = (report, label) => report.stats.find((entry) => entry.label === label)?.value;
const north = (row) => ({ customerId: 'north', ...row });

test('route coverage deduplicates offers, keeps visit status and excludes work outside the selected area', () => {
  const sources = {
    customers, activeRoutes: [{ id: 'route', name: 'Daily', recurringRouteId: 'north-loop', serviceStopsIds: ['done', 'open', 'skip', 'out'] }],
    plannedRoutes: [{ id: 'north-loop', name: 'North Loop' }],
    serviceStops: [
      north({ id: 'done', serviceDate: '2026-11-12', operationStatus: 'Finished', tech: 'Alex' }),
      north({ id: 'open', serviceDate: '2026-11-12', tech: 'Alex' }),
      north({ id: 'skip', serviceDate: '2026-11-12', operationStatus: 'Skipped', endTime: '2026-11-12', tech: 'Alex' }),
      { id: 'out', customerId: 'south', serviceDate: '2026-11-12', tech: 'Alex' },
      north({ id: 'next', serviceDate: '2026-12-01' }),
    ],
    workOffers: [
      { id: 'offer', offerType: 'Internal Board', routeId: 'route', status: 'Posted', routeServiceStopIds: ['done', 'open', 'out'] },
      { id: 'draft', offerType: 'Internal Board', routeId: 'route', status: 'Draft', routeServiceStopIds: ['open'] },
      { id: 'claimed', offerType: 'Internal Board', routeId: 'route', status: 'Posted', routeServiceStopIds: ['open'], claims: [{ status: 'Accepted', stopIds: ['open'] }] },
    ],
  };
  const detail = generateReport(options('routeCompletion'), sources);
  expect(rowsOf(detail)).toEqual([
    expect.objectContaining({ id: 'done', status: 'Completed', openCoverage: 0 }),
    expect.objectContaining({ id: 'open', status: 'Overdue', openCoverage: 1, routeName: 'North Loop', href: '/company/serviceStops/detail/open' }),
    expect.objectContaining({ id: 'skip', status: 'Skipped', openCoverage: 0 }),
  ]);
  expect(stat(detail, 'Open coverage offers')).toBe('1');
  expect(rowsOf(generateReport(options('routeCompletion', { mode: 'summary' }), sources))).toEqual([
    expect.objectContaining({ scheduled: 3, completed: 1, skipped: 1, overdue: 1, openCoverage: 1 }),
  ]);
});

test('unbilled work recognizes issued coverage, canonical recurring charges and frozen approval prices', () => {
  const sources = {
    customers,
    jobs: [
      north({ id: 'open-job', operationStatus: 'Finished', completedAt: '2026-11-10', acceptedEstimateTotalCents: 18000, salesInvoiceId: 'draft' }),
      north({ id: 'sent-job', operationStatus: 'Finished', completedAt: '2026-11-10' }),
    ],
    salesInvoices: [
      north({ id: 'draft', jobId: 'open-job', status: 'draft', totalAmountCents: 18000 }),
      north({ id: 'sent', jobId: 'sent-job', status: 'sent', lineItems: [{ metadata: { shoppingListItemId: 'covered' } }] }),
    ],
    shoppingItems: [
      north({ id: 'covered', status: 'Installed', billable: true }),
      north({ id: 'waiting', status: 'Installed', installedAt: '2026-11-10', partApprovalId: 'queue-approval' }),
      north({ id: 'usage', status: 'Installed', materialUsageOnly: true, billable: true }),
      north({ id: 'cash', status: 'Installed', autoInvoiceOnInstall: true, offlineBillingStatus: 'cashRecorded' }),
    ],
    legacyShoppingItems: [north({ id: 'legacy', status: 'Installed', autoInvoiceOnInstall: true, unitPriceCents: 1900 })],
    partApprovals: [
      north({ id: 'queue-approval', status: 'approved', shoppingListItemId: 'waiting', fulfillmentStatus: 'installed' }),
      north({ id: 'standalone', status: 'approved', fulfillmentStatus: 'installed', installedAt: '2026-11-09',
        plannedTotalPriceCents: 900000, approvedPricingSnapshot: { quantity: 2, unitPriceCents: 4700 } }),
    ],
    recurringCharges: [north({ id: 'next-bill', shoppingListItemId: 'waiting', partApprovalRequestId: 'queue-approval',
      status: 'pending', readyAt: '2026-11-10', amountCents: 4800 })],
  };
  const rows = rowsOf(generateReport(options('unbilledWork'), sources));
  expect(rows.map(({ id, amountCents, status }) => [id, amountCents, status])).toEqual([
    ['Installed billable parts:standalone', 9400, 'Awaiting invoice'],
    ['Installed billable parts:legacy', 1900, 'Awaiting invoice'],
    ['Completed jobs:open-job', 18000, 'Draft invoice'],
    ['Recurring part charges:next-bill', 4800, 'Waiting for next bill'],
  ]);
});

test('job budgets load the accepted plan and include later ledger costs without counting voided pay or returns', async () => {
  const jobs = [
    north({ id: 'job', operationStatus: 'Finished', completedAt: '2026-11-10', acceptedPlanId: 'accepted', activePlanId: 'new' }),
    { id: 'private', customerId: 'south', operationStatus: 'Finished', completedAt: '2026-11-10', acceptedPlanId: 'hidden' },
  ];
  const plan = { subtotalAmountCents: 32000, costSummary: { plannedLaborCostCents: 6000, plannedMaterialCostCents: 4000 } };
  const collections = {
    customers, jobs, shoppingItems: [
      north({ id: 'reconciled', jobId: 'job', status: 'Installed' }),
      north({ id: 'unmatched', jobId: 'job', status: 'Installed', materialUsageOnly: true }),
    ],
    purchases: [
      { id: 'late', shoppingListItemId: 'reconciled', date: '2026-12-05', totalAfterTaxCents: 5000 },
      north({ id: 'returned', jobId: 'job', returned: true, totalAfterTaxCents: 2000 }),
    ],
    payrollLines: [
      north({ id: 'pay', jobId: 'job', completedDate: '2026-12-05', totalAmountCents: 9000 }),
      north({ id: 'voided', jobId: 'job', totalAmountCents: 3000, calculationStatus: 'voided' }),
    ],
    salesInvoices: [north({ id: 'invoice', jobId: 'job', status: 'paid', totalAmountCents: 35000, taxAmountCents: 3000 })],
  };
  const config = options('jobBudget');
  const read = jest.fn(async ({ key }) => key === 'jobPlans' ? plan : collections[key] || []);
  const sources = await loadReportSources(config, read);
  expect(read).toHaveBeenCalledWith(expect.objectContaining({ path: 'companies/company/workOrders/job/plans/accepted' }));
  expect(read.mock.calls.some(([source]) => source.path.includes('/private/'))).toBe(false);
  expect(rowsOf(generateReport(config, sources))).toEqual([
    expect.objectContaining({ budgetLabor: 6000, budgetMaterials: 4000, actualLabor: 9000, actualMaterials: 5000,
      budgetMargin: 22000, recordedMargin: 18000, marginVariance: -4000, review: '1 material line needs receipt matching' }),
  ]);
});

test('cash uses movement dates, deduplicates processor movements, and exports current aging with separate currencies', () => {
  const sources = {
    customers,
    salesInvoices: [
      north({ id: 'old-usd', invoiceNumber: 'INV-1', status: 'open', totalAmountCents: 12500, amountPaidCents: 2000, creditAmountCents: 500,
        dueDate: '2026-10-25' }),
      north({ id: 'new-eur', status: 'sent', currency: 'EUR', amountDueCents: 5700, dueDate: '2026-12-15' }),
      north({ id: 'draft', status: 'draft', amountDueCents: 200 }),
      { id: 'out', customerId: 'south', amountDueCents: 4400, status: 'sent' },
    ],
    payments: [
      north({ id: 'prior', invoiceId: 'old-usd', status: 'refunded', receivedAt: '2026-10-30', amountCents: 4000, refundedAmountCents: 1000 }),
      north({ id: 'cash', status: 'posted', receivedAt: '2026-11-30T23:59:59.999', amountCents: 6000 }),
      north({ id: 'pending', status: 'processing', receivedAt: '2026-11-20', amountCents: 9000 }),
      { id: 'private', invoiceId: 'out', status: 'posted', receivedAt: '2026-11-20', amountCents: 1200 },
    ],
    paymentAdjustments: ['refund', 'duplicate'].map((id) => ({
      id, paymentId: 'prior', kind: 'refund', createdAt: '2026-11-03',
      cashMovements: [{ id: 'processor', createdAtMillis: Date.parse('2026-11-03T12:00:00'), amountCents: -1000 }],
    })),
  };
  const report = generateReport(options('cashCollections'), sources);
  expect(rowsOf(report).map((row) => row.amountCents)).toEqual([6000, -1000]);
  expect(stat(report, 'Net cash USD')).toBe('$50.00');
  expect(report.summarySections[0].rows).toEqual([
    expect.objectContaining({ invoice: 'INV-1', age: '31–60 days', balanceCents: 10000, currency: 'USD' }),
    expect.objectContaining({ age: 'Current', balanceCents: 5700, currency: 'EUR' }),
  ]);
  const input = JSON.stringify({ options: options('cashCollections'), sources });
  expect(exportJSON(input, 'csv')).toContain('INV-1');
  expect(JSON.parse(generateJSON(input)).sections[0].title).toBe('Open balances');
});

test('equipment separates current maintenance from dated repeat repairs and scopes child reads', () => {
  const sources = {
    customers, equipment: [
      north({ id: 'due', model: 'Pump model', needsService: true, nextServiceDate: '2026-12-01', serviceLocationId: 'site' }),
      north({ id: 'booked', model: 'Pump model', needsService: true, nextServiceDate: '2026-12-01' }),
      { id: 'outside', customerId: 'south', needsService: true, nextServiceDate: '2026-12-01' },
    ],
    jobs: [north({ id: 'work', companyEquipmentId: 'booked', internalId: 'JOB-1', operationStatus: 'Scheduled' })],
    serviceLocations: [north({ id: 'site', name: 'Main pool' })],
    equipmentHistory: { due: [
      { type: 'Repair', date: '2026-11-01' }, { type: 'Repair', date: '2026-11-25' },
      { type: 'Maintenance', date: '2026-11-29' }, { type: 'Repair', date: '2026-12-01' },
    ] },
  };
  const config = options('equipmentMaintenance');
  const report = generateReport(config, sources);
  expect(stat(report, 'Equipment with repeat repairs')).toBe('1');
  expect(rowsOf(report)).toEqual([
    expect.objectContaining({ id: 'due', repairCount: 2, location: 'Main pool', needsJob: 1 }),
    expect.objectContaining({ id: 'booked', scheduledJob: 'JOB-1', needsJob: 0 }),
  ]);
  const paths = JSON.parse(followUpSourcesJSON(JSON.stringify({ options: config, sources }))).map((source) => source.path);
  expect(paths).toEqual(['companies/company/equipment/due/serviceHistory', 'companies/company/equipment/booked/serviceHistory']);
});

test('lead conversion uses a dated cohort, counts leads once and distinguishes missing milestones', () => {
  const sources = {
    customers,
    leads: [
      north({ id: 'first', firstName: 'North lead', createdAt: '2026-11-01', leadSource: 'Referral' }),
      north({ id: 'waiting', createdAt: '2026-11-06', leadSource: 'Web' }),
      north({ id: 'prior', createdAt: '2026-10-30', leadSource: 'Web' }),
      { id: 'outside', customerId: 'south', createdAt: '2026-11-10', leadSource: 'Referral' },
    ],
    agreements: [
      north({ id: 'first-agreement', leadId: 'first', acceptedAt: '2026-11-04', status: 'superseded' }),
      north({ id: 'follow-up', leadId: 'first', acceptedAt: '2026-11-08', status: 'accepted' }),
      north({ id: 'stuck', leadId: 'waiting', status: 'accepted', onboardingReadiness: { billingReady: false } }),
    ],
    serviceStops: [
      north({ id: 'survey', operationStatus: 'Finished', endTime: '2026-11-02' }),
      north({ id: 'routine', operationStatus: 'Finished', endTime: '2026-11-10', recurringServiceStopId: 'rss' }),
    ],
  };
  const report = generateReport(options('leadConversion'), sources);
  expect(rowsOf(report)[0]).toMatchObject({ id: 'first', daysToSign: 3, daysToFirstService: 9 });
  expect(rowsOf(report)[1]).toMatchObject({ id: 'waiting', status: 'Billing setup incomplete', firstService: null });
  expect(stat(report, 'Leads')).toBe('2');
  expect(stat(report, 'Signed agreements')).toBe('2');
  expect(report.warnings.join()).toContain('without a recorded signing date');
});

test('report source plans require source permissions and skip optional restricted reads', () => {
  expect(() => reportSourcePlan(options('jobBudget', { reportPermissions: ['10', '20', '100', '400'] }))).toThrow('required report data');
  expect(() => reportSourcePlan(options('cashCollections', { reportPermissions: ['10', '420'] }))).toThrow('required report data');
  expect(reportSourcePlan(options('routeCompletion', { reportPermissions: ['10', '240'] })).map((source) => source.key))
    .toEqual(['customers', 'serviceStops']);
  expect(reportSourcePlan(options('cashCollections', { reportPermissions: ['10', '404'] })).filter((source) => source.companyFilter))
    .toHaveLength(3);
});

test('regional manager reconciles issued billing, linked costs and operational records for one tag', async () => {
  const date = '2026-11-30T23:59:59.999';
  const config = options('regionalManager', { selectedCustomerTags: [' north '], regionalExpenses: { overhead: '12.50', taxReserve: '2.50' } });
  const collections = {
    customers,
    serviceLocations: [north({ id: 'site', address: { zipCode: '91941' } })],
    bodiesOfWater: [{ id: 'pool', serviceLocationId: 'site' }, { id: 'inactive', serviceLocationId: 'site', isActive: false }],
    equipment: [{ id: 'filter', serviceLocationId: 'site', type: 'Filter', nextServiceDate: date }],
    jobs: [{ id: 'job', serviceLocationId: 'site', type: 'Filter Cleaning', operationStatus: 'Finished', completedAt: date,
      salesInvoiceId: 'filter-bill', purchasedItemsIds: ['receipt'] }],
    serviceStops: [
      { id: 'visit', jobId: 'job', techId: 'worker', type: 'Filter Cleaning', serviceDate: '2026-11-29', endTime: date },
      { id: 'private-visit', customerId: 'south', operationStatus: 'Finished', serviceDate: date },
      north({ id: 'next-day', serviceDate: '2026-12-01', operationStatus: 'Finished' }),
    ],
    salesInvoices: [
      north({ id: 'monthly', type: 'subscription', status: 'open', issuedAt: date, totalAmountCents: 20900, taxAmountCents: 900 }),
      { id: 'filter-bill', status: 'paid', issuedAt: date, totalAmountCents: 6000 },
      north({ id: 'sale', status: 'paid', issuedAt: date, totalAmountCents: 4000 }),
      north({ id: 'draft', status: 'draft', issuedAt: date, totalAmountCents: 99000 }),
      north({ id: 'after', status: 'open', issuedAt: '2026-12-01', totalAmountCents: 61000 }),
      { id: 'private-bill', customerId: 'south', status: 'paid', issuedAt: date, totalAmountCents: 91000 },
    ],
    payrollLines: [
      { id: 'pay', serviceStopId: 'visit', technicianId: 'worker', completedDate: date, totalAmountCents: 7000 },
      { id: 'void', jobId: 'job', completedDate: date, calculationStatus: 'voided', totalAmountCents: 65000 },
    ],
    purchases: [{ id: 'receipt', date, totalAfterTaxCents: 2000 },
      north({ id: 'return', date, returned: 'true', totalAfterTaxCents: 3000 }), { id: 'unlinked', date, totalAfterTaxCents: 9000 }],
    regionalStopTasks: [{ id: 'stop-filter', jobTaskId: 'filter-task', type: 'Clean Filter', status: 'Finished' }],
    regionalJobTasks: [{ id: 'filter-task', type: 'Clean Filter', status: 'Finished' }],
  };
  const read = jest.fn(async ({ key }) => collections[key] || []);
  const sources = await loadReportSources(config, read);
  expect(read.mock.calls.filter(([source]) => source.parentId).map(([source]) => source.parentId)).toEqual(['visit', 'job']);
  const report = generateReport(config, sources);
  const rows = (title) => report.summarySections.find((section) => section.title === title).rows;
  expect(rowsOf(report)).toEqual([expect.objectContaining({ id: 'north', zip: '91941', revenue: 30000, labor: 7000, materials: 2000, income: 21000 })]);
  expect(rows('Regional Overview')).toContainEqual({ label: 'Active bodies of water', value: 1 });
  expect(rows('Operational Updates')).toEqual(expect.arrayContaining([
    { label: 'Completed visits', value: 1 }, { label: 'Filter cleanings recorded', value: 1 },
    { label: 'Filter cleanings due (current schedule)', value: 1 },
  ]));
  expect(rows('Financial Breakdown')).toEqual([
    { label: 'Recurring service', billing: 20000, labor: 0, materials: 0, operatingIncome: 20000 },
    { label: 'Filter cleaning', billing: 6000, labor: 7000, materials: 2000, operatingIncome: -3000 },
    { label: 'Other one-time work', billing: 4000, labor: 0, materials: 0, operatingIncome: 4000 },
  ]);
  expect(stat(report, 'Operating income')).toBe('$210.00');
  expect(stat(report, 'Regional profit')).toBe('$195.00');
  expect(generateReport({ ...config, mode: 'summary' }, sources).summarySections.map((section) => section.rows))
    .toEqual(report.summarySections.map((section) => section.rows));
});

test('regional manager enforces one visible tag and distinguishes unentered allocations from zero', () => {
  const config = options('regionalManager');
  const sources = { customers, salesInvoices: [north({ id: 'invoice', status: 'paid', issuedAt: '2026-11-11', totalAmountCents: 8000 })] };
  expect(() => reportSourcePlan({ ...config, selectedCustomerTags: [] })).toThrow('Select one customer tag');
  expect(() => reportSourcePlan({ ...config, selectedCustomerTags: ['North', 'South'] })).toThrow('Select one customer tag');
  expect(() => reportSourcePlan({ ...config, regionalExpenses: { overhead: '0.001' } })).toThrow('non-negative dollar amounts');
  expect(() => reportSourcePlan({ ...config, reportPermissions: config.reportPermissions.filter((id) => id !== '420') })).toThrow('required report data');
  expect(stat(generateReport(config, sources), 'Regional profit')).toBe('—');
  const withAmounts = { ...config, regionalExpenses: { overhead: '0', taxReserve: '0' } };
  expect(stat(generateReport(withAmounts, sources), 'Regional profit')).toBe('$80.00');
  expect(stat(generateReport(withAmounts, { ...sources, salesInvoices: [{ ...sources.salesInvoices[0], refundCreditCents: 1000 }] }), 'Regional profit')).toBe('—');
  const limited = generateReport({ ...withAmounts, userAccess: { regionalAccessMode: 'limited', customerRegionTags: ['South'] } }, sources);
  expect(rowsOf(limited)).toEqual([]);
  expect(stat(limited, 'Total billing')).toBe('$0.00');
  expect(limited.warnings).toContain('No permitted customers match this region tag.');
});

test('a regional grant with no allowed tags produces no customer rows or child reads', () => {
  const config = options('equipmentMaintenance', { selectedCustomerTags: [], userAccess: { regionalAccessMode: 'limited' } });
  const sources = { customers, equipment: [north({ id: 'due', needsService: true, nextServiceDate: '2026-11-01' })] };
  expect(rowsOf(generateReport(config, sources))).toEqual([]);
  expect(JSON.parse(followUpSourcesJSON(JSON.stringify({ options: config, sources })))).toEqual([]);
});
