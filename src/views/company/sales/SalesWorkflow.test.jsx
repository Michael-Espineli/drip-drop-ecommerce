import React, { Suspense } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Context } from '../../../context/AuthContext';
import Sidebar from '../../../layout/Sidebar';
import { sellerRoutes } from '../../../routes/routes/sellerRoutes';
import { SERVICE_AGREEMENTS_PERMISSION_ID } from '../../../utils/companyPermissions';
import { salesCollectionNames } from '../../../utils/models/Sales';

let mockSalesRecords = {};

jest.mock('../../../utils/config', () => ({ db: {}, functions: {} }));
jest.mock('firebase/auth', () => ({ ...jest.requireActual('firebase/auth'), getAuth: jest.fn() }));
jest.mock('firebase/firestore', () => ({
  collection: (_, ...parts) => parts.join('/'),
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

const workflowTitles = ['Estimates', 'Service Agreements', 'Billing Subscriptions', 'Invoices', 'Payment History'];
const workflowPaths = [
  '/company/estimates', '/company/sales/agreements', '/company/sales/subscriptions',
  '/company/sales/invoices', '/company/sales/payments',
];
const testRoutes = sellerRoutes.filter(({ path }) => workflowPaths.includes(path) || path === '/company/sales');

const renderWorkflow = ({ path, permissions = ['400', '430', '620', '622'], flags = ['feature_flag_004', 'feature_flag_007'] }) => render(
  <Context.Provider value={{
    role: 'Company',
    recentlySelectedCompany: 'company',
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
  expect(within(screen.getByRole('main')).queryByRole('navigation', { name: 'Sales workflow' })).not.toBeInTheDocument();
});

test.each([
  [['feature_flag_004'], ['400', '420'], false],
  [['feature_flag_004', 'feature_flag_016'], ['400'], false],
  [['feature_flag_004', 'feature_flag_016'], ['400', '420'], true],
])('Sales Dashboard shows the PNL Viewer link only when authorized (%j, %j)', async (flags, permissions, allowed) => {
  renderWorkflow({ path: '/company/sales', flags, permissions });
  await screen.findByRole('heading', { level: 1, name: 'Sales Dashboard' });
  const link = within(screen.getByRole('main')).queryByRole('link', { name: 'PNL Viewer' });
  expect(link?.getAttribute('href')).toBe(allowed ? '/company/sales/pnl-viewer' : undefined);
});
