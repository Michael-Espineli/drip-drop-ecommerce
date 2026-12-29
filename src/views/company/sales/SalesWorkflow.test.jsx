import React, { Suspense } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { httpsCallable } from 'firebase/functions';
import { Context } from '../../../context/AuthContext';
import Sidebar from '../../../layout/Sidebar';
import { sellerRoutes } from '../../../routes/routes/sellerRoutes';
import { SERVICE_AGREEMENTS_PERMISSION_ID } from '../../../utils/companyPermissions';
import { salesCollectionNames } from '../../../utils/models/Sales';

let mockSalesRecords = {};

jest.mock('../../../utils/config', () => ({ db: {}, functions: {} }));
jest.mock('firebase/auth', () => ({ ...jest.requireActual('firebase/auth'), getAuth: jest.fn() }));
jest.mock('firebase/functions', () => ({ httpsCallable: jest.fn() }));
jest.mock('firebase/firestore', () => ({
  collection: (_, ...parts) => parts.join('/'),
  doc: (_, ...parts) => parts.join('/'),
  getDoc: async () => ({ data: () => ({}) }),
  getDocs: async (path) => ({ docs: (mockSalesRecords[path] || []).map((record) => ({ id: record.id, data: () => record })) }),
  query: (path) => path,
  where: jest.fn(),
  onSnapshot: (path, onChange) => {
    const docs = (mockSalesRecords[path] || []).map((record) => ({ id: record.id, data: () => record }));
    onChange({ docs });
    return () => {};
  },
}));

afterEach(() => {
  mockSalesRecords = {};
});

beforeEach(() => {
  httpsCallable.mockReturnValue(async () => ({ data: { billingProfileCount: 0, savedMethodCustomerCount: 0 } }));
});

const workflowTitles = ['Estimates', 'Service Agreements', 'Billing Subscriptions', 'Invoices', 'Payment History'];
const workflowPaths = [
  '/company/estimates', '/company/sales/agreements', '/company/sales/subscriptions',
  '/company/sales/invoices', '/company/sales/payments',
];
const testRoutes = sellerRoutes.filter(({ path }) => workflowPaths.includes(path) || path === '/company/sales');

const renderWorkflow = ({ path, permissions = ['400', '430', '620', '622'], flags = ['feature_flag_004', 'feature_flag_007'], companyRole }) => render(
  <Context.Provider value={{
    role: 'Company',
    user: { uid: 'finance-user' },
    recentlySelectedCompany: 'company',
    companyRole,
    companyRoleLoaded: true,
    featureFlagsLoaded: true,
    hasCompanyPermission: (id) => permissions.includes(id),
    isFeatureEnabled: (id) => flags.includes(id),
  }}>
    <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Sidebar showSidebar setShowSidebar={jest.fn()} isCollapsed={false} />
      <main>
        <Suspense fallback={null}>
          <Routes>
            {testRoutes.map(({ path: routePath, element }) => <Route key={routePath} path={routePath} element={element} />)}
          </Routes>
        </Suspense>
      </main>
    </MemoryRouter>
  </Context.Provider>
);

const sidebar = () => within(screen.getByRole('navigation', { name: '' }));

test('the subscriptions list distinguishes scheduled invoice delivery from autopay', async () => {
  mockSalesRecords[salesCollectionNames.billingSubscriptions] = [
    {
      id: 'invoice', customerName: 'Invoice Customer', status: 'active',
      billingCollectionMethod: 'manualInvoices', manualBillingEnabled: true, manualBillingAutoSendEnabled: true,
      manualBillingNextInvoiceAt: new Date('2026-12-01T17:00:00Z'), amountCents: 10000,
    },
    {
      id: 'stripe', customerName: 'Autopay Customer', status: 'active',
      billingCollectionMethod: 'automaticStripe', stripeSubscriptionId: 'sub_stripe', stripeStatus: 'active',
      amountCents: 10000,
    },
  ];
  renderWorkflow({
    path: '/company/sales/subscriptions',
    permissions: ['400', '404'],
    companyRole: { permissionIdList: ['400', '404'] },
  });

  const invoiceRow = within(await screen.findByRole('row', { name: /Invoice Customer/ }));
  expect(invoiceRow.getByText('Active · Sending invoices')).toBeInTheDocument();
  expect(invoiceRow.getByRole('button', { name: 'Create Invoice' })).toBeEnabled();
  const autopayRow = within(screen.getByRole('row', { name: /Autopay Customer/ }));
  expect(autopayRow.getByText('Active · Autopay')).toBeInTheDocument();
  expect(autopayRow.getByRole('button', { name: 'Create Invoice' })).toBeDisabled();
});

test('the five sales pages are reachable from the sidebar without duplicating its links', async () => {
  renderWorkflow({ path: '/company/estimates?status=draft' });
  const page = within(screen.getByRole('main'));
  await page.findByRole('heading', { level: 1, name: 'Estimates' });
  expect(screen.getByRole('combobox', { name: 'Estimate status' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'New Job Estimate' })).toHaveAttribute('href', '/company/jobs/createNew');

  for (const title of workflowTitles) {
    fireEvent.click(sidebar().getByRole('link', { name: title }));
    await page.findByRole('heading', { level: 1, name: title });
    expect(page.queryByRole('navigation', { name: 'Sales workflow' })).not.toBeInTheDocument();
    if (title === 'Invoices') {
      fireEvent.change(screen.getByPlaceholderText('Search customer or source'), { target: { value: 'Example customer' } });
      fireEvent.change(screen.getByRole('combobox'), { target: { value: 'overdue' } });
    }
  }

  expect(screen.getByPlaceholderText('Search customer or source')).toHaveValue('');
  expect(screen.getByRole('combobox')).toHaveValue('all');
});

test('pending service agreements include both billing types and the customer-action card excludes drafts', async () => {
  mockSalesRecords[salesCollectionNames.agreements] = [
    { id: 'draft', title: 'Draft recurring', status: 'draft', serviceCadence: 'weekly' },
    { id: 'legacy', title: 'Older draft', serviceCadence: 'oneTime' },
    { id: 'sent', title: 'Sent one-time', status: 'sent', serviceCadence: 'oneTime' },
    { id: 'revised', title: 'Revised recurring', status: 'revised', serviceCadence: 'weekly' },
    { id: 'accepted', title: 'Accepted recurring', status: 'accepted', serviceCadence: 'weekly' },
    { id: 'canceled', title: 'Canceled one-time', status: 'canceled', serviceCadence: 'oneTime' },
  ];
  renderWorkflow({ path: '/company/sales/agreements?status=pending&type=all&scope=manager' });
  const page = within(screen.getByRole('main'));
  const card = await page.findByRole('button', { name: /^Pending \d+ Waiting on customer action$/ });

  expect(page.getByRole('combobox', { name: 'Agreement status' })).toHaveValue('pending');
  expect(page.getByRole('combobox', { name: 'Agreement billing type' })).toHaveValue('all');
  expect(page.getByText(/4 pending agreements/)).toBeInTheDocument();
  expect(within(page.getByRole('row', { name: /Older draft/ })).getByText('Draft')).toBeInTheDocument();
  expect(page.getByRole('row', { name: /Sent one-time/ })).toBeInTheDocument();
  expect(page.getByRole('row', { name: /Revised recurring/ })).toBeInTheDocument();
  expect(page.queryByRole('row', { name: /Accepted recurring|Canceled one-time/ })).not.toBeInTheDocument();
  expect(within(card).getByText('2')).toBeInTheDocument();

  fireEvent.click(card);
  expect(card).toHaveAttribute('aria-pressed', 'true');
  expect(page.getByRole('combobox', { name: 'Agreement status' })).toHaveValue('waitingOnCustomer');
  expect(page.getByRole('row', { name: /Sent one-time/ })).toBeInTheDocument();
  expect(page.getByRole('row', { name: /Revised recurring/ })).toBeInTheDocument();
  expect(page.queryByRole('row', { name: /Draft recurring|Older draft/ })).not.toBeInTheDocument();

  fireEvent.change(page.getByRole('combobox', { name: 'Agreement billing type' }), { target: { value: 'oneTime' } });
  expect(within(card).getByText('1')).toBeInTheDocument();
  expect(page.getByRole('row', { name: /Sent one-time/ })).toBeInTheDocument();
  expect(page.queryByRole('row', { name: /Revised recurring/ })).not.toBeInTheDocument();
});

test('the Pending drill-down shows recurring agreements in the Manager dashboard customer area', async () => {
  mockSalesRecords['companies/company/customers'] = [
    { id: 'north', firstName: 'North', tags: ['North'], active: true },
    { id: 'south', firstName: 'South', tags: ['South'], active: true },
  ];
  mockSalesRecords[salesCollectionNames.agreements] = [
    { id: 'north-work', title: 'North maintenance', customerId: 'north', status: 'sent', serviceCadence: 'weekly' },
    { id: 'north-job', title: 'North repair estimate', customerId: 'north', status: 'sent', sourceType: 'oneOffJob' },
    { id: 'south-work', title: 'South maintenance', customerId: 'south', status: 'revised', serviceCadence: 'weekly' },
    { id: 'unlinked', title: 'Unlinked agreement', status: 'draft', serviceCadence: 'weekly' },
  ];
  renderWorkflow({
    path: '/company/sales/agreements?status=pending&type=recurring&scope=manager&area=North',
    companyRole: { dashboardScopeAccess: ['regional'], fullCustomerRegionAccess: false, customerRegionTags: ['North'] },
  });
  const page = within(screen.getByRole('main'));
  await page.findByRole('row', { name: /North maintenance/ });
  expect(page.getByText(/1 pending agreement · North/)).toBeInTheDocument();
  expect(page.queryByRole('row', { name: /North repair estimate|South maintenance|Unlinked agreement/ })).not.toBeInTheDocument();
});

test('Pending Job Estimates opens the selected Manager area and preserves it when the status changes', async () => {
  mockSalesRecords['companies/company/customers'] = [
    { id: 'north', firstName: 'North', tags: ['North'], active: true },
    { id: 'south', firstName: 'South', tags: ['South'], active: true },
  ];
  mockSalesRecords[salesCollectionNames.agreements] = [
    { id: 'draft', title: 'North draft repair', customerId: 'north', status: 'draft', sourceType: 'oneOffJob' },
    { id: 'sent', title: 'North sent repair', customerId: 'north', status: 'sent', rateType: 'oneTime' },
    { id: 'accepted', title: 'North accepted repair', customerId: 'north', status: 'accepted', sourceType: 'oneOffJob' },
    { id: 'recurring', title: 'North recurring service', customerId: 'north', status: 'draft', serviceCadence: 'weekly' },
    { id: 'outside', title: 'South estimate', customerId: 'south', status: 'draft', sourceType: 'oneOffJob' },
  ];
  mockSalesRecords.contracts = [
    { id: 'legacy', title: 'North revised legacy estimate', receiverId: 'north', status: 'Revised' },
    { id: 'linked', title: 'North linked copy', customerId: 'north', salesAgreementId: 'draft', status: 'Draft' },
    { id: 'old-pending', title: 'North legacy pending status', receiverId: 'north', status: 'Pending' },
  ];
  renderWorkflow({
    path: '/company/estimates?status=pendingestimates&scope=manager&area=North',
    companyRole: { dashboardScopeAccess: ['company'] },
  });
  const page = within(screen.getByRole('main'));
  await page.findByRole('row', { name: /North draft repair/ });
  expect(page.getByText('Manager: North')).toBeInTheDocument();
  expect(page.getByRole('combobox', { name: 'Estimate status' })).toHaveValue('pendingestimates');
  expect(page.getByRole('row', { name: /North sent repair/ })).toBeInTheDocument();
  expect(page.getByRole('row', { name: /North revised legacy estimate/ })).toBeInTheDocument();
  expect(page.queryByRole('row', { name: /North accepted repair|North recurring service|South estimate|North linked copy|North legacy pending status/ })).not.toBeInTheDocument();

  fireEvent.click(page.getByRole('link', { name: /^Accepted / }));
  expect(page.getByRole('combobox', { name: 'Estimate status' })).toHaveValue('accepted');
  expect(page.getByRole('row', { name: /North accepted repair/ })).toBeInTheDocument();
  expect(page.getByText('Manager: North')).toBeInTheDocument();
  expect(page.queryByRole('row', { name: /North draft repair/ })).not.toBeInTheDocument();
});

test('invoice summary cards filter to the invoices included in their totals', async () => {
  mockSalesRecords[salesCollectionNames.invoices] = [
    { id: 'current', customerName: 'Current customer', status: 'open', totalAmountCents: 12000, dueDate: new Date(2099, 0, 1) },
    { id: 'late', customerName: 'Late customer', status: 'partiallyPaid', totalAmountCents: 20000, amountDueCents: 8500, dueDate: new Date(2000, 0, 1) },
    { id: 'past-due', customerName: 'Past due customer', status: 'past_due', totalAmountCents: 4000 },
    { id: 'paid', customerName: 'Paid customer', status: 'paid', totalAmountCents: 6000, amountDueCents: 0 },
    { id: 'draft', customerName: 'Draft customer', status: 'draft', totalAmountCents: 7000, dueDate: new Date(2000, 0, 1) },
    { id: 'void', customerName: 'Void customer', status: 'void', totalAmountCents: 8000 },
    { id: 'written-off', customerName: 'Written-off customer', status: 'uncollectible', totalAmountCents: 5000 },
  ];
  renderWorkflow({ path: '/company/sales/invoices' });
  const page = within(screen.getByRole('main'));
  const openAr = await page.findByRole('button', { name: /Open AR/ });
  const overdue = page.getByRole('button', { name: /^Overdue/ });
  const invoiced = page.getByRole('button', { name: /Invoiced/ });

  expect(openAr).toHaveTextContent('$245.00');
  expect(overdue).toHaveTextContent('$125.00');
  expect(invoiced).toHaveTextContent('$470.00');

  fireEvent.click(openAr);
  expect(openAr).toHaveAttribute('aria-pressed', 'true');
  expect(page.getByRole('combobox')).toHaveValue('openAr');
  expect(page.getAllByRole('row')).toHaveLength(4);
  expect(page.getByRole('row', { name: /Current customer/ })).toBeInTheDocument();
  expect(page.getByRole('row', { name: /Late customer/ })).toBeInTheDocument();
  expect(page.getByRole('row', { name: /Past due customer/ })).toBeInTheDocument();

  fireEvent.click(overdue);
  expect(overdue).toHaveAttribute('aria-pressed', 'true');
  expect(page.getByRole('combobox')).toHaveValue('overdue');
  expect(page.getAllByRole('row')).toHaveLength(3);
  expect(page.getByRole('row', { name: /Late customer/ })).toBeInTheDocument();
  expect(page.getByRole('row', { name: /Past due customer/ })).toBeInTheDocument();

  fireEvent.click(invoiced);
  expect(invoiced).toHaveAttribute('aria-pressed', 'true');
  expect(page.getByRole('combobox')).toHaveValue('invoiced');
  expect(page.getAllByRole('row')).toHaveLength(6);
  expect(page.queryByRole('row', { name: /Draft customer|Void customer/ })).not.toBeInTheDocument();

  fireEvent.click(invoiced);
  expect(page.getByRole('combobox')).toHaveValue('all');
  expect(page.getAllByRole('row')).toHaveLength(8);
});

test('the Received card opens Payment History with the payments included in its total', async () => {
  mockSalesRecords[salesCollectionNames.payments] = [
    { id: 'posted', customerName: 'Posted customer', status: 'posted', amountCents: 4500 },
    { id: 'partial-refund', customerName: 'Refund customer', status: 'partiallyRefunded', amountCents: 10000, refundedAmountCents: 2500 },
    { id: 'pending', customerName: 'Pending customer', status: 'pending', amountCents: 1000 },
    { id: 'failed', customerName: 'Failed customer', status: 'failed', amountCents: 2000 },
  ];
  renderWorkflow({ path: '/company/sales/invoices' });
  const page = within(screen.getByRole('main'));
  const received = await page.findByRole('button', { name: /Received/ });
  expect(received).toHaveTextContent('$120.00');
  fireEvent.click(received);

  await page.findByRole('heading', { level: 1, name: 'Payment History' });
  expect(page.getByRole('button', { name: /Received/ })).toHaveAttribute('aria-pressed', 'true');
  expect(page.getByRole('combobox')).toHaveValue('received');
  expect(page.getAllByRole('row')).toHaveLength(3);
  expect(page.getByRole('row', { name: /Posted customer.*\$45\.00/ })).toBeInTheDocument();
  expect(page.getByRole('row', { name: /Refund customer.*\$75\.00/ })).toBeInTheDocument();

  fireEvent.change(page.getByRole('combobox'), { target: { value: 'all' } });
  expect(page.getAllByRole('row')).toHaveLength(5);
});

test('an agreement-only role can still reach Service Agreements from the sidebar', async () => {
  renderWorkflow({ path: '/company/sales/agreements', permissions: [SERVICE_AGREEMENTS_PERMISSION_ID, '620'], flags: ['feature_flag_004'] });
  await screen.findByRole('heading', { level: 1, name: 'Service Agreements' });
  expect(sidebar().getByRole('link', { name: 'Service Agreements' })).toHaveAttribute('href', '/company/sales/agreements');
  expect(screen.getByRole('combobox', { name: 'Agreement status' })).toHaveValue('draft');
  expect(screen.getByRole('combobox', { name: 'Agreement billing type' })).toHaveValue('recurring');
  expect(within(screen.getByRole('main')).queryByRole('navigation', { name: 'Sales workflow' })).not.toBeInTheDocument();
});

test.each([
  [['feature_flag_004'], ['400', '420'], false],
  [['feature_flag_004', 'feature_flag_016'], ['400'], false],
  [['feature_flag_004', 'feature_flag_016'], ['400', '420'], true],
])('Finance Dashboard shows the PNL Viewer link only when authorized (%j, %j)', async (flags, permissions, allowed) => {
  renderWorkflow({ path: '/company/sales', flags, permissions });
  await screen.findByRole('heading', { level: 1, name: 'Finance Dashboard' });
  const link = within(screen.getByRole('main')).queryByRole('link', { name: 'PNL Viewer' });
  expect(link?.getAttribute('href')).toBe(allowed ? '/company/sales/pnl-viewer' : undefined);
});

test('Finance includes monthly income in Revenue and collections and puts projections inside actual expense cards', async () => {
  const now = new Date();
  const date = new Date(now.getFullYear(), now.getMonth(), 1);
  const prior = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  mockSalesRecords[salesCollectionNames.invoices] = [
    { id: 'issued', status: 'open', invoiceDate: date, totalAmountCents: 18000 },
    { id: 'draft', status: 'draft', invoiceDate: date, totalAmountCents: 9000 },
  ];
  mockSalesRecords[salesCollectionNames.payments] = [
    { id: 'paid', status: 'posted', receivedAt: date, amountCents: 15000 },
    { id: 'prior', status: 'partiallyRefunded', receivedAt: prior, amountCents: 10000, refundedAmountCents: 2500 },
  ];
  mockSalesRecords.salesPaymentAdjustments = [{ id: 'refund', paymentId: 'prior', kind: 'refund', status: 'succeeded', createdAt: date, amountCents: 2500 }];
  mockSalesRecords['companies/company/purchasedItems'] = [{ id: 'purchase', date, receiptId: 'receipt', lineAmountCents: 4000 }];
  mockSalesRecords['companies/company/receipts'] = [{ id: 'receipt', date, cost: 4000, tax: 600, costAfterTax: 4600 }];
  mockSalesRecords['companies/company/technicianPayLineItems'] = [{ id: 'unpaid', completedDate: date, totalAmountCents: 7200, calculationStatus: 'approved' }];
  mockSalesRecords['companies/company/serviceStops'] = [{ id: 'scheduled', serviceDate: date, payrollMode: 'custom', manualPayOverrideCents: 3500 }];
  mockSalesRecords['companies/company/shoppingList'] = [{ id: 'material', status: 'Need to Purchase', scheduledDate: date, plannedTotalCostCents: 2000 }];
  const check = jest.fn().mockResolvedValue({ data: { billingProfileCount: 1, savedMethodCustomerCount: 1 } });
  httpsCallable.mockReturnValue(check);
  renderWorkflow({ path: '/company/sales', permissions: ['400', '420', '240', '100'], flags: ['feature_flag_004', 'feature_flag_006'] });

  const page = within(screen.getByRole('main'));
  await page.findByRole('heading', { name: 'Finance Dashboard' });
  const revenue = within(page.getByRole('region', { name: 'Revenue and collections' }));
  expect(await within(revenue.getByRole('group', { name: 'Net Cash Received This Month' })).findByText('$125.00')).toBeInTheDocument();
  expect(within(revenue.getByRole('group', { name: 'Invoiced This Month' })).getByText('$180.00')).toBeInTheDocument();
  expect(page.queryByRole('heading', { name: 'Income' })).not.toBeInTheDocument();
  expect(revenue.queryByRole('link', { name: /^Received / })).not.toBeInTheDocument();

  const expenses = within(page.getByRole('region', { name: 'Expenses' }));
  const metric = (name) => within(expenses.getByRole('group', { name }));
  expect(await metric('Recorded Expenses This Month').findByText('$118.00')).toBeInTheDocument();
  expect(metric('Recorded Expenses This Month').getByText('Projected month-end expenses')).toBeInTheDocument();
  expect(await metric('Recorded Expenses This Month').findByText('$173.00')).toBeInTheDocument();
  expect(metric('Outstanding Labor').getByText('$72.00')).toBeInTheDocument();
  expect(metric('Labor Earned This Month').getByText('Planned labor this month')).toBeInTheDocument();
  expect(metric('Labor Earned This Month').getByText('$35.00')).toBeInTheDocument();
  expect(metric('Products Purchased This Month').getByText('Planned materials this month')).toBeInTheDocument();
  expect(metric('Products Purchased This Month').getByText('$46.00')).toBeInTheDocument();
  expect(metric('Products Purchased This Month').getByText('$20.00')).toBeInTheDocument();
  expect(expenses.getAllByRole('group')).toHaveLength(5);
  expect(await page.findByText('1 customer with a billing profile.')).toBeInTheDocument();
  expect(page.getByText('1 with a verified saved payment method.')).toBeInTheDocument();
  expect(httpsCallable).toHaveBeenCalledWith(expect.anything(), 'getCustomerBillingReadiness');
  expect(check).toHaveBeenCalledWith({ companyId: 'company' });
  expect(sidebar().getByRole('link', { name: 'Finance Dashboard' })).toHaveAttribute('href', '/company/sales');
});

test('Finance groups billing actions in its header and previews five records with original invoice totals', async () => {
  const dates = Array.from({ length: 7 }, (_, index) => new Date(2026, 11, index + 1));
  const rows = (prefix) => dates.map((date, index) => ({
    id: `${prefix}-${index + 1}`, customerName: `${prefix} customer ${index + 1}`, createdAt: date, updatedAt: date,
  }));
  mockSalesRecords[salesCollectionNames.billingSubscriptions] = rows('Subscription').map((row) => ({ ...row, status: 'active', amountCents: 10000 }));
  mockSalesRecords[salesCollectionNames.invoices] = rows('Invoice').map((row, index) => ({
    ...row, status: index === 6 ? 'paid' : 'partiallyPaid', amountDueCents: index === 6 ? 0 : 3800,
    ...(index === 5 ? { totalCents: 14550 } : { totalAmountCents: 15975 }),
  }));
  mockSalesRecords[salesCollectionNames.payments] = rows('Payment').map((row, index) => ({
    ...row, status: index === 6 ? 'pending' : 'posted', receivedAt: row.createdAt, amountCents: 8000,
    updatedAt: index === 0 ? new Date(2026, 11, 12) : row.updatedAt,
  }));
  httpsCallable.mockImplementation((_, name) => async () => ({ data: name === 'getMonthlyBillingReview'
    ? { month: '2026-12', counts: { agreements: 0, subscriptions: 0, chemicalInvoices: 0 } }
    : { billingProfileCount: 0, savedMethodCustomerCount: 0 } }));

  renderWorkflow({ path: '/company/sales', permissions: ['400', '404'] });
  const page = within(screen.getByRole('main'));
  await page.findByRole('heading', { name: 'Finance Dashboard' });
  const actions = page.getByRole('navigation', { name: 'Finance actions' });
  expect(within(actions).getByRole('link', { name: 'Invoice' })).toHaveAttribute('href', '/company/sales/invoices/new');
  expect(within(actions).getByRole('link', { name: 'Agreement' })).toHaveAttribute('href', '/company/sales/agreements/new');
  expect(within(actions).getByRole('link', { name: 'Chemical Billing' })).toHaveAttribute('href', '/company/sales/chemical-billing');
  expect(within(actions).getByRole('link', { name: 'Open monthly review' })).toHaveAttribute('href', '/company/sales/billing-review');
  expect(await page.findByText(/No items need review/)).toBeInTheDocument();
  expect(page.queryByRole('heading', { name: 'Monthly billing review' })).not.toBeInTheDocument();

  const subscriptions = within(screen.getByRole('region', { name: 'Billing Subscriptions' }));
  const invoices = within(screen.getByRole('region', { name: 'Invoices' }));
  const payments = within(screen.getByRole('region', { name: 'Recently Paid' }));
  expect(subscriptions.getAllByRole('link', { name: /Subscription customer/ })).toHaveLength(5);
  expect(subscriptions.queryByText('Subscription customer 2')).not.toBeInTheDocument();
  expect(invoices.getAllByRole('link', { name: /Invoice customer/ })).toHaveLength(5);
  expect(invoices.getByRole('link', { name: /Invoice customer 7/ })).toHaveTextContent('$159.75');
  expect(invoices.getByRole('link', { name: /Invoice customer 6/ })).toHaveTextContent('$145.50');
  expect(invoices.queryByText('$38.00')).not.toBeInTheDocument();
  expect(payments.getAllByText(/Payment customer/)).toHaveLength(5);
  expect(payments.queryByText('Payment customer 7')).not.toBeInTheDocument();
  expect(payments.queryByText('Payment customer 1')).not.toBeInTheDocument();
});
