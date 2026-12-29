import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { getDoc, getDocs, setDoc } from 'firebase/firestore';
import toast from 'react-hot-toast';
import { Context } from '../../../context/AuthContext';
import ReportsPage from './ReportsPage';
import CustomReports from './CustomReports';
import fixture from '../../../utils/reports/fixtures/modern-reports.json';
let mockPermissions;
let mockReady;
jest.mock('../../../context/AuthContext', () => ({ Context: require('react').createContext() }));
jest.mock('../../../utils/config', () => ({ db: {}, storage: {} }));
jest.mock('../../../hooks/useCompanyPermissions', () => () => ({ can: (id) => mockReady && mockPermissions.includes(id), permissionsReady: mockReady }));
jest.mock('react-hot-toast', () => ({ __esModule: true, default: { success: jest.fn(), error: jest.fn(), loading: jest.fn(() => 'toast'), dismiss: jest.fn() } }));
jest.mock('firebase/storage', () => ({ ref: jest.fn(), uploadBytes: jest.fn(), getDownloadURL: jest.fn() }));
jest.mock('firebase/firestore', () => {
  const reference = (first, ...parts) => [typeof first === 'string' ? first : '', ...parts].filter(Boolean).join('/');
  return { collection: reference, doc: reference, getDoc: jest.fn(), getDocs: jest.fn(), addDoc: jest.fn(), setDoc: jest.fn(), updateDoc: jest.fn(), deleteDoc: jest.fn(),
    query: (path, ...constraints) => ({ path, constraints }), where: (...values) => values, orderBy: (...values) => values,
    serverTimestamp: () => 'now', Timestamp: { fromDate: (date) => date },
  };
});
const snapshot = (records = []) => ({ docs: records.map((record) => ({ id: record.id, data: () => record })) });
const context = (company = 'company') => ({ recentlySelectedCompany: company, companyRole: { name: 'Manager' }, companyUserAccess: {},
  selectedCustomerRegionTag: '', user: { uid: 'manager' }, dataBaseUser: {}, featureFlagsLoaded: true, isFeatureEnabled: () => false });
const view = (value, Page = ReportsPage, path = '/company/reports') => <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><Context.Provider value={value}><Page /></Context.Provider></MemoryRouter>;
const select = async (label) => {
  fireEvent.click(await screen.findByRole('link', { name: label }));
  await screen.findByRole('heading', { name: label, level: 1 });
};
const selectFixtureDates = () => {
  fireEvent.change(screen.getByLabelText('Start Date'), { target: { value: fixture.options.dateRange.start } });
  fireEvent.change(screen.getByLabelText('End Date'), { target: { value: fixture.options.dateRange.end } });
};
beforeEach(() => {
  jest.clearAllMocks(); mockReady = true; mockPermissions = ['870', '420', '872', '874', '876'];
  getDoc.mockResolvedValue({ exists: () => false });
  getDocs.mockImplementation(async (source) => {
    const path = source.path || source;
    if (path.endsWith('/vehicals')) return snapshot([{ id: 'van', nickName: 'Van' }]);
    if (path.endsWith('/activeRoutes')) return snapshot([{ id: 'route', date: new Date(), vehicalId: 'van', distanceMiles: 25 }]);
    return snapshot();
  });
});
test('opens the report list first, searches by name, and returns from a selected report', async () => {
  render(view(context()));
  expect(screen.getByRole('link', { name: 'Vehicle' })).toHaveAttribute('href', '/company/reports?report=vehicle');
  expect(screen.queryByRole('heading', { name: 'Report Controls' })).not.toBeInTheDocument();
  await waitFor(() => expect(getDocs).toHaveBeenCalledTimes(1));
  expect(getDocs).toHaveBeenCalledWith('companies/company/customReports');

  fireEvent.change(screen.getByRole('searchbox', { name: 'Search reports' }), { target: { value: 'vehicle' } });
  expect(screen.queryByRole('link', { name: 'Purchases' })).not.toBeInTheDocument();
  await select('Vehicle');
  expect(screen.getByRole('button', { name: 'Generate' })).toBeEnabled();
  expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('link', { name: 'All Reports' }));
  expect(await screen.findByRole('heading', { name: 'Reports', level: 1 })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Purchases' })).toBeInTheDocument();
});

test('lists permitted saved reports and opens them with their saved controls', async () => {
  mockPermissions = ['870'];
  const saved = { id: 'previous month', title: 'Monthly Miles', controls: { reportType: 'vehicle', mode: 'detail' } };
  getDocs.mockResolvedValue(snapshot([saved, { id: 'payroll', title: 'Payroll Totals', reportType: 'payroll' }]));
  getDoc.mockResolvedValue({ exists: () => true, data: () => saved });

  render(view(context()));
  expect(await screen.findByRole('link', { name: saved.title })).toHaveAttribute('href', '/company/reports?customReportId=previous%20month');
  expect(screen.queryByRole('link', { name: 'Payroll Totals' })).not.toBeInTheDocument();
  await select(saved.title);
  expect(screen.getByDisplayValue('Detail')).toBeInTheDocument();
  expect(getDoc).toHaveBeenCalledWith('companies/company/customReports/previous month');
});

test('generates the manual department report with exportable coverage and no customer tag controls', async () => {
  render(view(context()));
  await select('Mergers & Acquisitions');
  fireEvent.click(screen.getByRole('button', { name: 'Generate', exact: true }));
  expect(await screen.findByRole('heading', { name: 'Data coverage' })).toBeInTheDocument();
  expect(screen.getByText(/No acquisition register links targets/)).toBeInTheDocument();
  expect(screen.queryByText('Customer Tags')).not.toBeInTheDocument();
  expect(screen.queryByText('No data found for this date range.')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'PDF', exact: true })).toBeEnabled();
});
test('generates fleet output without requiring stop readings and clears exports when dates change', async () => {
  render(view(context())); await select('Vehicle');
  fireEvent.click(screen.getByRole('button', { name: 'Generate', exact: true }));
  expect(await screen.findByRole('heading', { name: 'Vehicle Report' })).toBeInTheDocument();
  expect(screen.getByText('Van')).toBeInTheDocument(); expect(screen.getByRole('button', { name: 'CSV', exact: true })).toBeEnabled();
  fireEvent.change(screen.getByLabelText('Start Date'), { target: { value: '2025-01-01' } });
  expect(screen.queryByRole('heading', { name: 'Vehicle Report' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'CSV', exact: true })).toBeDisabled();
});
test('an old-company response cannot display or export after a company switch', async () => {
  let resolve;
  const deferred = new Promise((done) => { resolve = done; });
  const original = getDocs.getMockImplementation();
  getDocs.mockImplementation((source) => (source.path || source) === 'companies/company/activeRoutes' ? deferred : original(source));
  const { rerender } = render(view(context())); await select('Vehicle'); fireEvent.click(screen.getByRole('button', { name: 'Generate', exact: true }));
  await waitFor(() => expect(getDocs).toHaveBeenCalledWith(expect.objectContaining({ path: 'companies/company/activeRoutes' })));
  rerender(view(context('other')));
  await act(async () => { resolve(snapshot([{ id: 'old', date: new Date(), distanceMiles: 999 }])); });
  expect(screen.queryByRole('heading', { name: 'Vehicle Report' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'CSV', exact: true })).toBeDisabled();
});
test('failed reads show an error and permit retry', async () => {
  const original = getDocs.getMockImplementation(); let fail = true;
  getDocs.mockImplementation((source) => (source.path || source).endsWith('/activeRoutes') && fail ? Promise.reject(new Error('access unavailable')) : original(source));
  const error = jest.spyOn(console, 'error').mockImplementation(() => {});
  render(view(context())); await select('Vehicle'); fireEvent.click(screen.getByRole('button', { name: 'Generate', exact: true }));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('Could not read activeRoutes'), expect.anything()));
  fail = false; fireEvent.click(screen.getByRole('button', { name: 'Generate', exact: true }));
  expect(await screen.findByRole('heading', { name: 'Vehicle Report' })).toBeInTheDocument(); error.mockRestore();
});
test('loading and denied report access hide controls, and payroll choices stay hidden', async () => {
  mockReady = false; const { rerender } = render(view(context()));
  expect(screen.getByRole('status')).toHaveTextContent('Loading reports');
  expect(screen.queryByRole('link', { name: 'Payroll' })).not.toBeInTheDocument();
  mockReady = true; mockPermissions = ['870']; rerender(view(context()));
  expect(screen.getByRole('link', { name: 'Vehicle' })).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Payroll' })).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Future Payroll' })).not.toBeInTheDocument();
  mockPermissions = []; rerender(view(context()));
  expect(screen.getByRole('status')).toHaveTextContent('Your role does not have access to reports.');
  expect(screen.queryByRole('button', { name: 'Generate' })).not.toBeInTheDocument();
});
test('opening a restricted report directly does not load sources or show controls', () => {
  mockPermissions = ['870'];
  render(view(context(), ReportsPage, '/company/reports?report=payroll'));
  expect(screen.getByRole('status')).toHaveTextContent('Your role does not have access to this report.');
  expect(screen.getByRole('link', { name: 'All Reports' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Generate' })).not.toBeInTheDocument();
  expect(getDocs).not.toHaveBeenCalled();
});
test('invalid dates never trigger report source reads', async () => {
  render(view(context())); await select('Vehicle'); fireEvent.change(screen.getByLabelText('Start Date'), { target: { value: '2099-01-01' } });
  fireEvent.click(screen.getByRole('button', { name: 'Generate', exact: true }));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('Choose valid dates'), expect.anything()));
  expect(getDocs.mock.calls.some(([source]) => (source.path || source).endsWith('/activeRoutes'))).toBe(false);
});
test('generates a route report and opens the underlying visit from the detail row', async () => {
  mockPermissions.push('10', '240');
  getDocs.mockImplementation(async (source) => (source.path || source).endsWith('/serviceStops')
    ? snapshot([{ id: 'visit', internalId: 'VISIT-101', serviceDate: '2026-11-12', operationStatus: 'Finished' }])
    : snapshot());
  render(view(context()));
  expect(screen.queryByRole('link', { name: 'Cash Collected & Open Balances' })).not.toBeInTheDocument();
  await select('Route Completion & Coverage');
  selectFixtureDates();
  fireEvent.change(screen.getByDisplayValue('Summary'), { target: { value: 'detail' } });
  fireEvent.click(screen.getByRole('button', { name: 'Generate', exact: true }));
  expect(await screen.findByRole('link', { name: 'VISIT-101' })).toHaveAttribute('href', '/company/serviceStops/detail/visit');
  expect(screen.getByRole('button', { name: 'CSV', exact: true })).toBeEnabled();
});

test('runs a regional manager report for one tag and clears amounts when changing regions', async () => {
  mockPermissions.push('10', '20', '40', '50', '100', '240', '400');
  getDocs.mockImplementation(async (source) => {
    const path = source.path || source;
    if (path.endsWith('/customers')) return snapshot([
      { id: 'north', displayName: 'North account', tags: ['North'] }, { id: 'south', displayName: 'South account', tags: ['South'] },
    ]);
    if (path === 'salesInvoices') return snapshot([
      { id: 'north-bill', customerId: 'north', type: 'subscription', status: 'open', issuedAt: '2026-11-17', totalAmountCents: 18000 },
      { id: 'south-bill', customerId: 'south', type: 'subscription', status: 'open', issuedAt: '2026-11-17', totalAmountCents: 26000 },
    ]);
    return snapshot();
  });
  render(view(context()));
  await select('Regional Manager Report');
  selectFixtureDates();
  expect(await screen.findByRole('button', { name: 'North', exact: true })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'North', exact: true }));
  fireEvent.change(screen.getByLabelText('Allocated overhead (USD)'), { target: { value: '20' } });
  fireEvent.change(screen.getByLabelText('Tax reserve (USD)'), { target: { value: '5' } });
  fireEvent.change(screen.getByDisplayValue('Summary'), { target: { value: 'detail' } });
  fireEvent.click(screen.getByRole('button', { name: 'Generate', exact: true }));
  expect(await screen.findByRole('link', { name: 'North account' })).toHaveAttribute('href', '/company/customers/details/north');
  expect(screen.queryByRole('link', { name: 'South account' })).not.toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Financial Summary' })).toBeInTheDocument();
  expect(screen.getAllByText('$155.00').length).toBeGreaterThan(0);
  expect(screen.getByRole('button', { name: 'CSV', exact: true })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'South', exact: true }));
  expect(screen.getByRole('button', { name: 'North', exact: true })).toHaveAttribute('aria-pressed', 'false');
  expect(screen.getByLabelText('Allocated overhead (USD)')).toHaveValue(null);
  expect(screen.getByRole('button', { name: 'CSV', exact: true })).toBeDisabled();
});

test('loads a saved regional P&L and refreshes the statement when its tag selection changes', async () => {
  mockPermissions.push('10');
  getDoc.mockResolvedValue({
    exists: () => true,
    data: () => ({
      title: 'Regional comparison',
      controls: { reportType: 'pnl', groupBy: 'region', selectedCustomerTags: ['North', 'south'],
        quickDateRange: 'custom', dateRange: fixture.options.dateRange },
    }),
  });
  getDocs.mockImplementation(async (source) => {
    const path = source.path || source;
    if (path.endsWith('/customers')) return snapshot([
      { id: 'north', tags: ['North'] }, { id: 'south', tags: ['South'] },
    ]);
    if (path.endsWith('/workOrders')) return snapshot([
      { id: 'north-job', customerId: 'north', dateCreated: '2026-11-17', totalAmountCents: 40000 },
      { id: 'south-job', customerId: 'south', dateCreated: '2026-11-17', totalAmountCents: 25000 },
    ]);
    return snapshot();
  });
  render(view(context(), ReportsPage, '/company/reports?customReportId=pnl-regions'));
  expect(await screen.findByRole('option', { name: 'Region' })).toBeInTheDocument();
  expect(screen.getByLabelText('Group By')).toHaveValue('region');
  expect(await screen.findByRole('button', { name: 'South', exact: true })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(screen.getByRole('button', { name: 'Generate', exact: true }));
  const statement = await screen.findByRole('table', { name: 'Profit and Loss Statement' });
  expect(within(statement).getByRole('columnheader', { name: 'North' })).toBeInTheDocument();
  expect(within(statement).getByRole('columnheader', { name: 'South' })).toBeInTheDocument();
  const total = within(statement).getByRole('row', { name: /Estimated profit/ });
  expect(within(total).getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['$400.00', '$250.00', '$650.00']);
  expect(screen.getByRole('button', { name: 'Excel' })).toBeEnabled();

  fireEvent.click(screen.getByRole('button', { name: 'South', exact: true }));
  expect(screen.getByRole('button', { name: 'Excel' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Generate', exact: true }));
  const northStatement = await screen.findByRole('table', { name: 'Profit and Loss Statement' });
  expect(within(northStatement).queryByRole('columnheader', { name: 'South' })).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('link', { name: 'All Reports' }));
  await select('Purchases');
  expect(screen.getByLabelText('Group By')).toHaveValue('company');
  expect(screen.queryByRole('option', { name: 'Region' })).not.toBeInTheDocument();
});

test('custom reports include records without updatedAt and discard old-company loads', async () => {
  let resolve;
  getDocs.mockImplementation(async (source) => {
    const path = source.path || source;
    if (path === 'companies/company/customReports') return new Promise((done) => { resolve = done; });
    if (path === 'companies/other/customReports') return snapshot([{ id: 'new', title: 'Current company report', controls: { reportType: 'vehicle' } }]);
    return snapshot();
  });
  const { rerender } = render(view(context(), CustomReports));
  await waitFor(() => expect(resolve).toBeDefined()); rerender(view(context('other'), CustomReports));
  expect(await screen.findByText('Current company report')).toBeInTheDocument();
  await act(async () => resolve(snapshot([{ id: 'old', title: 'Old company report' }])));
  expect(screen.queryByText('Old company report')).not.toBeInTheDocument(); expect(screen.getByText('Current company report')).toBeInTheDocument();
});

const readingPerformanceSources = async (source) => {
  const key = (source.path || source).split('/').pop();
  const aliases = { readings: 'readingTemplates', companyUsers: 'users', recurringServiceStop: 'recurringServiceStops' };
  return snapshot(fixture.sources[aliases[key] || key] || []);
};
test('performance history attachments require both the feature and the write permission', async () => {
  getDocs.mockImplementation(readingPerformanceSources);
  render(view({ ...context(), isFeatureEnabled: () => true })); await select('Reading Performance');
  selectFixtureDates();
  await screen.findByDisplayValue('8'); fireEvent.click(screen.getByRole('button', { name: 'Generate', exact: true }));
  await screen.findByRole('heading', { name: /^Reading Performance by User Report/ });
  expect(screen.getByRole('button', { name: 'Note', exact: true })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Add All Reports to Technicians', exact: true })).toBeDisabled();
  expect(setDoc).not.toHaveBeenCalled();
});
test('repeated history attachment actions reuse one review identity for the generated report', async () => {
  mockPermissions.push('274'); getDocs.mockImplementation(readingPerformanceSources); setDoc.mockResolvedValue();
  render(view({ ...context(), isFeatureEnabled: () => true })); await select('Reading Performance');
  selectFixtureDates();
  await screen.findByDisplayValue('8'); fireEvent.click(screen.getByRole('button', { name: 'Generate', exact: true }));
  await screen.findByRole('heading', { name: /^Reading Performance by User Report/ });
  fireEvent.click(screen.getByRole('button', { name: 'Note', exact: true }));
  await waitFor(() => expect(setDoc).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Note', exact: true })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Note', exact: true }));
  await waitFor(() => expect(setDoc).toHaveBeenCalledTimes(2));
  expect(setDoc.mock.calls[0][0]).toEqual(setDoc.mock.calls[1][0]);
  expect(setDoc.mock.calls[0][1].companyUserId).toBe('company-worker');
});
