import { canRunReport, reportSourcePermissions } from './reportCatalog';
import { generateReport, loadReportSources, reportSourcePlan } from './reportRuntime';
import { printableReportHtml } from './reportExport';

const options = (reportType, overrides = {}) => ({
  reportType, companyId: 'report-company', companyName: 'Pool & Spa <Test>', preparedBy: 'A. Manager', mode: 'detail',
  asOf: '2026-12-10T12:00:00', dateRange: { start: '2026-11-01', end: '2026-11-30' },
  canViewPayrollInformation: true, reportPermissions: reportSourcePermissions, ...overrides,
});
const row = (report, metric) => report.summarySections.flatMap((entry) => entry.rows).find((entry) => entry.metric === metric);
const customer = { id: 'customer', active: true, tags: ['North'], firstName: 'First' };

test('HR loads only active workers’ checklists and distinguishes missing historical headcounts', async () => {
  const config = options('departmentHr');
  const users = [{ id: 'worker', status: 'Active' }, { id: 'left', status: 'Past' }, { id: 'pending', status: 'Pending' }];
  const steps = [{ id: 'intro', name: 'Introduction' }, { id: 'orientation', name: 'Field orientation' }];
  const read = jest.fn(async ({ key }) => ({ users, onboardingTemplate: steps,
    onboardingChecklists: [{ id: 'copied', templateItemId: 'intro', isComplete: true }] }[key]));
  const sources = await loadReportSources(config, read);
  expect(read.mock.calls.map(([source]) => source.path)).toEqual([
    'companies/report-company/companyUsers', 'companies/report-company/settings/onboardingChecklist/items',
    'companies/report-company/companyUsers/worker/onboardingChecklist',
  ]);
  const report = generateReport(config, sources);
  expect(row(report, 'Total workers')).toMatchObject({ opening: '—', closing: '—', change: '—', current: 1 });
  expect(row(report, 'Incomplete onboarding').current).toBe(1);
  expect(row(report, 'New hires (YTD)').current).toBe('—');
});

test('finance separates currencies, issued date cutoffs, invoice types and unavailable ledgers', async () => {
  const invoices = [
    { id: 'usd', customerId: customer.id, status: 'open', invoiceType: 'subscription', invoiceDate: '2026-11-30', totalAmountCents: 14000, taxAmountCents: 1000, amountDueCents: 5000 },
    { id: 'cad', customerId: customer.id, status: 'paid', invoiceType: 'oneTime', invoiceDate: '2026-11-15', currency: 'CAD', totalAmountCents: 30000, taxAmountCents: 0 },
    { id: 'earlier', customerId: customer.id, status: 'paid', invoiceType: 'subscription', invoiceDate: '2026-10-15', totalAmountCents: 15000, taxAmountCents: 1000 },
    { id: 'draft', customerId: customer.id, status: 'draft', invoiceDate: '2026-11-18', totalAmountCents: 99999 },
    { id: 'later', customerId: customer.id, status: 'paid', invoiceDate: '2026-12-01', totalAmountCents: 70000 },
  ];
  const config = options('departmentFinance');
  const sources = await loadReportSources(config, async ({ path }) => ({
    'companies/report-company/customers': [customer], salesInvoices: invoices,
  }[path] || []));
  const report = generateReport(config, sources);
  expect(row(report, 'Accounts receivable')).toMatchObject({ current: '$50.00', opening: '—' });
  expect(row(report, 'Issued revenue before tax')).toMatchObject({ month: 'CA$300.00 / $130.00', ytd: 'CA$300.00 / $270.00', budget: '—' });
  expect(row(report, 'Cash balance').current).toBe('—');
  const plan = reportSourcePlan(options('departmentFinance', { reportPermissions: ['10', '400'], canViewPayrollInformation: false }));
  expect(plan.map(({ key }) => key)).toEqual(['customers', 'salesInvoices']);
});

test('operations filters assignments and routes by customer region and reports missing metrics as unavailable', () => {
  const outside = { id: 'outside', tags: ['South'] };
  const report = generateReport(options('departmentOperations', {
    regionalAccessEnabled: true, userAccess: { regionalAccessMode: 'limited', customerRegionTags: ['North'] },
  }), {
    customers: [customer, outside],
    recurringServiceStops: [
      { id: 'visible', techId: 'tech', tech: 'Visible', customerId: customer.id, startDate: '2026-12-10T18:00:00' },
      { id: 'private', techId: 'not-in-region', customerId: outside.id, startDate: '2026-02-10' },
    ],
    plannedRoutes: [{ id: 'a', rssIds: ['visible'] }, { id: 'b', rssIds: ['private'] }],
    jobs: [
      { id: 'open', customerId: customer.id, operationStatus: 'Scheduled', billingStatus: 'Accepted' },
      { id: 'closed', customerId: customer.id, operationStatus: 'Finished', billingStatus: 'Accepted' },
    ],
  });
  expect(row(report, 'Active service routes').current).toBe(1);
  expect(row(report, 'Active technicians').current).toBe(1);
  expect(row(report, 'Open jobs, recurring customers').current).toBe(1);
  expect(row(report, 'Open repair requests').current).toBe('—');
  expect(row(report, 'Available route capacity (accounts)').current).toBe('—');
});

const serviceAgreement = (id, fields = {}) => ({
  id, customerId: customer.id, sourceType: 'recurringService', rateType: 'perMonth',
  billingFrequency: 'monthly', status: 'accepted', totalAmountCents: 10000, ...fields,
});

test('sales reports only current proposals and effective monthly rate movement', async () => {
  const agreements = [
    serviceAgreement('old', { startDate: '2026-01-02', activatedAt: '2026-01-02', status: 'superseded',
      endDate: '2026-11-01', supersededByAgreementId: 'renewed' }),
    serviceAgreement('renewed', { startDate: '2026-11-01', acceptedAt: '2026-10-30',
      previousAgreementId: 'old', totalAmountCents: 19000, acceptedSnapshot: { totalAmountCents: '13000' } }),
    serviceAgreement('lost', { startDate: '2025-03-01', acceptedAt: '2025-03-01', status: 'canceled',
      canceledAt: '2026-11-12', endDate: '2027-03-01', totalAmountCents: 18000 }),
    serviceAgreement('new', { startDate: '2026-11-30', billingFrequency: 'annually', totalAmountCents: 144000 }),
    serviceAgreement('future', { startDate: '2026-12-15' }),
    serviceAgreement('status-only', { status: 'canceled', updatedAt: '2026-11-01', startDate: '2026-11-01' }),
    serviceAgreement('unpriced', { startDate: '2026-11-01', totalAmountCents: 0 }),
    serviceAgreement('pending', { status: 'sent', agreementHistoryGroupId: 'quote',
      sentAt: '2026-11-01', totalAmountCents: 18000 }),
    serviceAgreement('latest-quote', { status: 'revised', agreementHistoryGroupId: 'quote',
      sentAt: '2026-11-01', lastEditedAt: '2026-11-18', billingFrequency: 'quarterly', totalAmountCents: 72000 }),
    serviceAgreement('expired', { status: 'sent', expiresAt: '2026-12-01' }),
    serviceAgreement('one-time', { status: 'sent', sourceType: 'oneOffJob' }),
    serviceAgreement('draft', { status: 'draft' }),
  ];
  const config = options('departmentSales');
  const read = jest.fn(async ({ key }) => ({ customers: [customer], serviceAgreements: agreements }[key]));
  const report = generateReport(config, await loadReportSources(config, read));
  expect(read.mock.calls.map(([source]) => source)).toEqual([
    { key: 'customers', path: 'companies/report-company/customers', kind: 'collection' },
    { key: 'serviceAgreements', path: 'salesAgreements', kind: 'collection', companyFilter: true },
  ]);
  expect(report.summarySections.flatMap((entry) => entry.rows.map(({ metric }) => metric))).toEqual([
    'Potential monthly revenue', 'Monthly rate gained', 'Monthly rate lost', 'Net monthly rate',
  ]);
  expect(row(report, 'Potential monthly revenue')).toMatchObject({ current: '$240.00' });
  expect(row(report, 'Monthly rate gained')).toMatchObject({ month: '$150.00', ytd: '$250.00' });
  expect(row(report, 'Monthly rate lost')).toMatchObject({ month: '$180.00', ytd: '$180.00' });
  expect(row(report, 'Net monthly rate')).toMatchObject({ month: '-$30.00', ytd: '$70.00' });
  expect(printableReportHtml(report)).toContain('Potential monthly revenue');
});

test('sales respects customer scope and avoids fabricating amounts for missing renewal history', () => {
  const agreements = [
    serviceAgreement('weekly', { status: 'sent', currency: 'CAD', billingFrequency: 'biweekly', totalAmountCents: 6000 }),
    serviceAgreement('north', { startDate: '2026-11-01', billingFrequency: 'quarterly', totalAmountCents: 18000 }),
    serviceAgreement('south', { customerId: 'south', status: 'sent', totalAmountCents: 90000 }),
    serviceAgreement('missing-predecessor', { previousAgreementId: 'missing', startDate: '2026-11-01' }),
    serviceAgreement('canceled-before-start', { status: 'canceled', acceptedAt: '2026-11-01',
      canceledAt: '2026-11-05', startDate: '2026-11-10' }),
  ];
  const config = options('departmentSales', {
    regionalAccessEnabled: true, userAccess: { regionalAccessMode: 'limited', customerRegionTags: ['North'] },
    reportPermissions: ['10', '628'],
  });
  const report = generateReport(config, { customers: [customer, { id: 'south', tags: ['South'] }], serviceAgreements: agreements });
  expect(row(report, 'Potential monthly revenue').current).toBe('CA$130.00');
  expect(row(report, 'Net monthly rate').month).toBe('$60.00');
  expect(row(generateReport(config, { customers: [customer] }), 'Net monthly rate').month).toBe('—');
  expect(canRunReport('departmentSales', (permission) => ['10', '610'].includes(permission))).toBe(false);
});

test('office uses active customers, current issued invoices, unique unpaid failures and non-comped unbilled jobs', () => {
  const report = generateReport(options('departmentOffice'), {
    customers: [customer, { id: 'inactive', active: false }, { id: 'prospect', lifecycleStatus: 'prospect' }],
    salesInvoices: [
      { id: 'open', customerId: customer.id, status: 'open', dueDate: '2026-12-01', amountDueCents: 43000 },
      { id: 'paid', customerId: customer.id, status: 'paid', dueDate: '2026-11-01', amountDueCents: 0 },
    ],
    payments: [
      { invoiceId: 'open', status: 'failed' }, { invoiceId: 'open', status: 'failed' }, { invoiceId: 'paid', status: 'failed' },
    ],
    jobs: [
      { id: 'waiting', customerId: customer.id, operationStatus: 'Finished', completedAt: '2026-12-06', rate: 7000 },
      { id: 'comped', customerId: customer.id, operationStatus: 'Finished', billingStatus: 'Comped', rate: 20000 },
    ],
  });
  expect(row(report, 'Overdue balances, all visible accounts').current).toBe('$430.00');
  expect(row(report, 'Open invoices with a failed payment').current).toBe(1);
  expect(row(report, 'Completed jobs ready to bill but unbilled').current).toBe('$70.00');
  expect(row(report, 'Total active customers').current).toBe(1);
  expect(row(report, 'Full customer audits completed').current).toBe('—');
});

test('management excludes personal and completed items and calls out missing history', () => {
  const report = generateReport(options('departmentManagement'), { actions: [
    { title: 'Private', scope: 'me', status: 'open', dueAt: '2026-11-10' },
    { title: 'Team', scope: 'team', status: 'open', dueAt: '2026-11-10' },
    { title: 'Done', scope: 'team', status: 'done', dueAt: '2026-11-10' },
    { title: 'Assigned', scope: 'specific', status: 'inProgress', dueAt: '2026-12-10' },
  ] });
  expect(row(report, 'Open management action items').current).toBe(2);
  expect(row(report, 'Overdue action items').current).toBe(1);
  expect(row(report, 'Outstanding departmental reports').closing).toBe('—');
  expect(JSON.stringify(report.summarySections)).not.toContain('Private');
});

test('manual acquisitions are explicit, preserve report permissions and print metadata safely', () => {
  expect(canRunReport('departmentAcquisitions', () => false)).toBe(false);
  expect(canRunReport('departmentHr', (permission) => permission === '870')).toBe(false);
  expect(reportSourcePlan(options('departmentAcquisitions'))).toEqual([]);
  const report = generateReport(options('departmentAcquisitions'), {});
  expect(row(report, 'Cost of acquisitions (YTD)').current).toBe('—');
  const html = printableReportHtml(report);
  expect(html).toContain('05  Mergers &amp; Acquisitions');
  expect(html).toContain('Pool &amp; Spa &lt;Test&gt;');
  expect(html).toContain('A. Manager');
  expect(html).toContain('12/10/2026');
  expect(html).toContain('background: #1e394e');
  expect(html).toContain('No acquisition register');
});
