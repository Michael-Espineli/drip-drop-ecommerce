import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { getDocs, getDocsFromServer, onSnapshot } from 'firebase/firestore';
import { getFilteredDocsCount, getServerCount, sumServerCounts, listenForForegroundRefresh } from '../utils/firestoreCounts';
import { signOut } from 'firebase/auth';
import { Context } from '../context/AuthContext';
import MainLayout from './MainLayout';
import Sidebar from './Sidebar';
import ReceiptListView from '../views/company/purchases/ReceiptListView';
import PurchaseListView from '../views/company/purchases/PurchaseListView';
import { emailReceiptRequest } from '../views/company/purchases/emailReceiptApi';

jest.mock('./Header', () => ({ showSidebar, setShowSidebar }) => (
  <button type="button" aria-expanded={showSidebar} onClick={() => setShowSidebar(!showSidebar)}>
    Open navigation
  </button>
));
jest.mock('../context/AuthContext', () => ({ Context: require('react').createContext() }));
jest.mock('../utils/config', () => ({ db: {} }));
jest.mock('firebase/auth', () => ({ getAuth: jest.fn(), signOut: jest.fn() }));
jest.mock('firebase/firestore', () => ({
  doc: (_, ...parts) => parts.join('/'),
  updateDoc: jest.fn(async () => {}),
  collection: (_, ...parts) => parts.join('/'),
  query: (path, ...filters) => ({ path, filters }),
  where: (field, operator, value) => ({ field, operator, value }),
  orderBy: (field, direction) => ({ field, direction }),
  documentId: () => '__name__',
  limit: (size) => ({ size }),
  startAfter: (cursor) => ({ cursor }),
  getDocs: jest.fn(async () => ({ docs: [] })),
  getDocsFromServer: jest.fn(),
  onSnapshot: jest.fn(),
}));
jest.mock('../utils/firestoreCounts', () => ({
  getServerCount: jest.fn(async () => 0),
  getFilteredDocsCount: jest.fn(async () => 0),
  sumServerCounts: jest.fn(async () => 0),
  listenForForegroundRefresh: jest.fn(() => () => {}),
}));
jest.mock('../utils/chatMessaging', () => ({ isChatUnreadFor: jest.fn(), listenVisibleChats: jest.fn() }));
jest.mock('../views/company/purchases/emailReceiptApi', () => ({
  ...jest.requireActual('../views/company/purchases/emailReceiptApi'),
  emailReceiptRequest: jest.fn(),
}));
var mockShowPurchasing;
jest.mock('../navigation/index', () => ({
  ...jest.requireActual('../navigation/index'),
  getNav: (role) => ({
    Operations: [
      { path: '/company/part-approvals', title: 'Part Approvals', role: 'Company' },
      { path: '/company/repair-requests', title: 'Repair Requests', role: 'Company' },
      ...(mockShowPurchasing ? [
        { path: '/company/receipts', title: 'Receipts', role: 'Company', permissionId: '100' },
        { path: '/company/purchased-items', title: 'Purchased Items', role: 'Company', permissionId: '100' },
      ] : []),
    ],
    Management: role === 'Company' ? jest.requireActual('../navigation/allNav').allNav.filter(
      (item) => item.path === '/company/serviceStops/unfinished'
    ) : [],
    Finance: role === 'Company' ? jest.requireActual('../navigation/allNav').companyBillingNav.filter(
      (item) => item.path === '/company/sales/agreements'
    ) : [],
  }),
}));

const context = {
  role: 'Company',
  recentlySelectedCompany: 'company-1',
  user: { uid: 'tech-1' },
  dataBaseUser: {},
  companyRoleLoaded: true,
  companyRoleLoading: false,
  featureFlagsLoaded: true,
  isFeatureEnabled: () => false,
  hasCompanyPermission: () => true,
};
let subscriptions;

beforeEach(() => {
  jest.clearAllMocks();
  mockShowPurchasing = false;
  getDocs.mockResolvedValue({ docs: [] });
  getDocsFromServer.mockReset().mockResolvedValue({ docs: [] });
  getServerCount.mockResolvedValue(0);
  getFilteredDocsCount.mockResolvedValue(0);
  sumServerCounts.mockResolvedValue(0);
  listenForForegroundRefresh.mockImplementation(() => () => {});
  subscriptions = [];
  onSnapshot.mockImplementation((query, onChange, onError) => {
    const unsubscribe = jest.fn();
    subscriptions.push({ query, onChange, onError, unsubscribe });
    return unsubscribe;
  });
});

const sidebar = (value = context, props = {}, initialEntries = ['/']) => (
  <MemoryRouter initialEntries={initialEntries}>
    <Context.Provider value={value}>
      <Sidebar showSidebar setShowSidebar={jest.fn()} isCollapsed={false} setIsCollapsed={jest.fn()} {...props} />
    </Context.Provider>
  </MemoryRouter>
);
const emit = (subscription, approvals) => act(() => subscription.onChange({
  docs: approvals.map((approval) => ({ data: () => approval })),
}));
const renderSidebar = async (value, props) => {
  const view = render(sidebar(value, props));
  await act(async () => { await Promise.resolve(); });
  return view;
};

test('the Service Agreements badge follows the company’s recurring drafts and hides at zero', async () => {
  await renderSidebar({
    ...context,
    isFeatureEnabled: (id) => id === 'feature_flag_004',
    hasCompanyPermission: (id) => id === '430',
  });
  const link = screen.getByRole('link', { name: 'Service Agreements' });
  expect(link).toHaveAttribute('href', '/company/sales/agreements');
  const agreements = subscriptions.find(({ query }) => query.path === 'salesAgreements');
  expect(agreements.query.filters).toEqual([{ field: 'companyId', operator: '==', value: 'company-1' }]);

  const recurringDraft = { status: 'Draft', sourceType: 'recurringService' };
  const draftWithCadence = { status: 'draft', serviceCadence: 'weekly' };
  const oneTimeDraft = { status: 'draft', sourceType: 'oneOffJob' };
  emit(agreements, [recurringDraft, draftWithCadence, oneTimeDraft, { ...draftWithCadence, status: 'sent' }]);
  expect(within(link).getByLabelText('2 draft service agreements')).toHaveTextContent('2');

  emit(agreements, [{ ...recurringDraft, status: 'sent' }, draftWithCadence, oneTimeDraft]);
  expect(within(link).getByLabelText('1 draft service agreement')).toHaveTextContent('1');
  emit(agreements, [oneTimeDraft]);
  expect(link).toHaveTextContent(/^Service Agreements$/);
});

test('draft agreement counts require access to Service Agreements and reset when companies change', async () => {
  const withSales = { ...context, isFeatureEnabled: (id) => id === 'feature_flag_004' };
  const view = await renderSidebar({ ...withSales, hasCompanyPermission: () => false });
  expect(subscriptions.some(({ query }) => query.path === 'salesAgreements')).toBe(false);

  const withBillingAccess = { ...context, hasCompanyPermission: (id) => id === '404' };
  view.rerender(sidebar(withBillingAccess));
  expect(subscriptions.some(({ query }) => query.path === 'salesAgreements')).toBe(false);

  const withAgreementAccess = { ...withBillingAccess, isFeatureEnabled: withSales.isFeatureEnabled };
  view.rerender(sidebar(withAgreementAccess));
  const firstCompany = subscriptions.find(({ query }) => query.path === 'salesAgreements');
  const draft = { status: 'draft', serviceCadence: 'weekly' };
  emit(firstCompany, [draft]);
  expect(screen.getByLabelText('1 draft service agreement')).toBeInTheDocument();

  view.rerender(sidebar({ ...withAgreementAccess, recentlySelectedCompany: 'company-2' }));
  expect(firstCompany.unsubscribe).toHaveBeenCalledTimes(1);
  emit(firstCompany, [draft]);
  expect(screen.queryByLabelText('1 draft service agreement')).not.toBeInTheDocument();
  const secondCompany = subscriptions.find(({ query }) => (
    query.path === 'salesAgreements' && query.filters[0].value === 'company-2'
  ));
  emit(secondCompany, [draft]);
  expect(screen.getByLabelText('1 draft service agreement')).toBeInTheDocument();
  view.unmount();
  expect(secondCompany.unsubscribe).toHaveBeenCalledTimes(1);
});

test('the Unfinished Stops badge uses the list’s status rules and refreshes on focus and navigation', async () => {
  const complete = new Date(2026, 11, 16);
  const openStops = [{}, { status: 'Scheduled', serviceDate: new Date(2027, 0, 1) }, { startTime: complete }];
  const closedStops = [
    { status: 'Completed' },
    { operationStatus: 'Not Finished', endTime: complete },
    { operationStatus: 'Skipped' },
    { cancelledAt: complete },
  ];
  const docs = (stops) => ({ docs: stops.map((stop, id) => ({ id: String(id), data: () => stop })) });
  getDocsFromServer.mockResolvedValueOnce(docs([...openStops, ...closedStops]));

  await renderSidebar({ ...context, hasCompanyPermission: (id) => id === '240' });
  const link = screen.getByRole('link', { name: /^Unfinished Stops/ });
  expect(link).toHaveAttribute('href', '/company/serviceStops/unfinished');
  expect(within(link).getByLabelText('3 unfinished stops')).toHaveTextContent('3');
  expect(getDocsFromServer).toHaveBeenCalledWith({
    path: 'companies/company-1/serviceStops',
    filters: [{ field: '__name__' }, { size: 500 }],
  });

  getDocsFromServer.mockResolvedValueOnce(docs(closedStops));
  await act(async () => { await listenForForegroundRefresh.mock.calls.at(-1)[0](); });
  expect(link).toHaveTextContent(/^Unfinished Stops$/);

  getDocsFromServer.mockResolvedValueOnce(docs([openStops[0], ...closedStops]));
  fireEvent.click(link);
  expect(await within(link).findByLabelText('1 unfinished stop')).toHaveTextContent('1');
});

test('the Unfinished Stops badge requires list permission and stops reading at 99+', async () => {
  const view = await renderSidebar({ ...context, hasCompanyPermission: () => false });
  expect(getDocsFromServer).not.toHaveBeenCalled();
  expect(screen.queryByRole('link', { name: 'Unfinished Stops' })).not.toBeInTheDocument();

  const open = { data: () => ({ operationStatus: 'Not Finished' }) };
  const closed = { data: () => ({ operationStatus: 'Finished' }) };
  const lastOnFirstPage = { ...open, id: 'stop-500' };
  getDocsFromServer
    .mockResolvedValueOnce({ docs: [...Array(499).fill(closed), lastOnFirstPage] })
    .mockResolvedValueOnce({ docs: Array(500).fill(open) });
  const access = { ...context, hasCompanyPermission: (id) => id === '240' };
  view.rerender(sidebar(access));

  expect(await screen.findByLabelText('99+ unfinished stops')).toHaveTextContent('99+');
  expect(getDocsFromServer).toHaveBeenCalledTimes(2);
  expect(getDocsFromServer.mock.calls[1][0].filters).toContainEqual({ cursor: lastOnFirstPage });

  view.rerender(sidebar({ ...access, recentlySelectedCompany: 'company-2' }));
  expect(screen.queryByLabelText('99+ unfinished stops')).not.toBeInTheDocument();
  await waitFor(() => expect(getDocsFromServer).toHaveBeenLastCalledWith(expect.objectContaining({
    path: 'companies/company-2/serviceStops',
  })));
});

test('receipt badges share one queue count and purchase badges exclude invoiced, returned and job-linked items', async () => {
  mockShowPurchasing = true;
  emailReceiptRequest.mockResolvedValue({ count: 37 });
  const purchases = [
    { id: 'seal', name: 'Billable seal', billable: true },
    { id: 'union', name: 'Billable union', billable: true, invoiced: false },
    { id: 'job', name: 'Assigned gasket', billable: true, assignedJobId: 'job-1' },
    { id: 'legacy', name: 'Visit filter', billable: true, workOrderId: 'job-2' },
    { id: 'invoiced', name: 'Invoiced fitting', billable: true, invoiced: true },
    { id: 'returned', name: 'Returned coupling', billable: true, returned: true },
    { id: 'non-billable', name: 'Shop supplies', billable: false },
  ];
  getDocs.mockImplementation(async (ref) => ({
    docs: ref.path === 'companies/company-1/purchasedItems'
      ? purchases.map((purchase) => ({ id: purchase.id, data: () => purchase }))
      : [],
  }));
  const layout = (enabled) => (
    <MemoryRouter initialEntries={['/company/receipts']}>
      <Context.Provider value={{ ...context, accountType: 'Company', emailWorkflowFlags: { alphaReceipts: enabled } }}>
        <Routes>
          <Route element={<MainLayout />}>
            <Route path="/company/receipts" element={<ReceiptListView />} />
            <Route path="/company/purchased-items" element={<PurchaseListView />} />
          </Route>
        </Routes>
      </Context.Provider>
    </MemoryRouter>
  );
  const view = render(layout(true));
  const review = await screen.findByRole('link', { name: /Review Emailed Receipts/ });
  expect(await within(review).findByText('37')).toBeInTheDocument();
  expect(within(screen.getByRole('link', { name: /^Receipts/ })).getByText('37')).toBeInTheDocument();
  expect(emailReceiptRequest).toHaveBeenCalledTimes(1);
  expect(emailReceiptRequest).toHaveBeenCalledWith('company-1', 'count');

  emailReceiptRequest.mockResolvedValue({ count: 0 });
  const refreshReceipts = listenForForegroundRefresh.mock.calls.at(-1)[0];
  act(() => refreshReceipts());
  await waitFor(() => expect(within(review).queryByText('37')).not.toBeInTheDocument());
  expect(within(screen.getByRole('link', { name: 'Receipts' })).queryByText('37')).not.toBeInTheDocument();
  view.rerender(layout(false));
  expect(screen.queryByRole('link', { name: /Review Emailed Receipts/ })).not.toBeInTheDocument();

  const subscription = subscriptions.find(({ query }) => query?.path === 'companies/company-1/purchasedItems');
  expect(subscription.query.filters).toEqual([{ field: 'billable', operator: '==', value: true }]);
  emit(subscription, purchases);
  const purchaseLink = screen.getByLabelText('2 awaiting invoice').closest('a');
  expect(within(purchaseLink).getByText('2')).toBeInTheDocument();
  fireEvent.click(purchaseLink);
  expect(await screen.findByText('2 awaiting invoice')).toBeInTheDocument();
  const seal = await screen.findByRole('row', { name: /Billable seal/ });
  expect(within(seal).getByText('Needs invoice')).toBeInTheDocument();
  expect(within(screen.getByRole('row', { name: /Assigned gasket/ })).getByText('Connected to Job')).toBeInTheDocument();
  expect(within(screen.getByRole('row', { name: /Invoiced fitting/ })).getByText('Invoiced')).toBeInTheDocument();
  emit(subscription, purchases.map((purchase) => purchase.id === 'seal' ? { ...purchase, invoiced: true } : purchase));
  expect(screen.getByText('1 awaiting invoice')).toBeInTheDocument();
});

test('choosing a mobile sidebar link closes the drawer, even on the current page', async () => {
  const value = {
    ...context,
    accountType: 'Company',
    dataBaseUser: { settings: { companyNavigationAllTheRest: ['/company/part-approvals'] } },
  };

  render(
    <MemoryRouter initialEntries={['/company/repair-requests']}>
      <Context.Provider value={value}>
        <Routes>
          <Route element={<MainLayout />}>
            <Route path="/company/repair-requests" element={<h1>Repair Requests page</h1>} />
            <Route path="/company/part-approvals" element={<h1>Part Approvals page</h1>} />
          </Route>
        </Routes>
      </Context.Provider>
    </MemoryRouter>
  );
  await act(async () => { await Promise.resolve(); });

  const openNavigation = screen.getByRole('button', { name: 'Open navigation' });
  fireEvent.click(openNavigation);
  fireEvent.click(screen.getByRole('button', { name: 'All the rest', expanded: false }));
  expect(openNavigation).toHaveAttribute('aria-expanded', 'true');

  fireEvent.click(screen.getByRole('link', { name: 'Part Approvals' }));
  expect(await screen.findByRole('heading', { name: 'Part Approvals page' })).toBeInTheDocument();
  expect(openNavigation).toHaveAttribute('aria-expanded', 'false');

  fireEvent.click(openNavigation);
  expect(openNavigation).toHaveAttribute('aria-expanded', 'true');
  fireEvent.click(screen.getByRole('link', { name: 'Part Approvals' }));
  expect(openNavigation).toHaveAttribute('aria-expanded', 'false');
});

test('the company-scoped badge counts pending approvals and updates as responses arrive', async () => {
  await renderSidebar();
  const link = await screen.findByRole('link', { name: 'Part Approvals' });
  expect(subscriptions[0].query).toEqual({
    path: 'customerPartApprovals',
    filters: [{ field: 'companyId', operator: '==', value: 'company-1' }],
  });
  emit(subscriptions[0], [
    { status: 'pending' },
    { status: 'Pending' },
    { approvalStatus: 'pending' },
    {},
    { status: 'approved', approvalStatus: 'pending' },
    { status: 'rejected' },
    { status: 'resolved' },
  ]);
  expect(within(link).getByText('4')).toBeInTheDocument();
  emit(subscriptions[0], [{ status: 'pending' }, { status: 'approved' }]);
  expect(within(link).getByText('1')).toBeInTheDocument();
  emit(subscriptions[0], [{ status: 'approved' }]);
  expect(link).toHaveTextContent(/^Part Approvals$/);
  await waitFor(() => expect(link).toHaveTextContent(/^Part Approvals$/));
});

test('collapsed and bookmarked part approval links use the same badge and existing 99+ cap', async () => {
  await renderSidebar({ ...context, dataBaseUser: { settings: { companyNavigationBookmarks: ['/company/part-approvals'] } } }, { isCollapsed: true });
  await screen.findAllByRole('link', { name: 'Part Approvals' });
  emit(subscriptions[0], Array.from({ length: 100 }, () => ({ status: 'pending' })));
  const links = screen.getAllByRole('link', { name: 'Part Approvals 99+' });
  expect(links).toHaveLength(2);
  links.forEach((link) => expect(within(link).getByText('99+')).toBeInTheDocument());
});

test('company changes clear the old badge, unsubscribe, and ignore old callbacks', async () => {
  const view = await renderSidebar();
  const link = await screen.findByRole('link', { name: 'Part Approvals' });
  const previous = subscriptions[0];
  emit(previous, [{ status: 'pending' }]);
  expect(within(link).getByText('1')).toBeInTheDocument();
  view.rerender(sidebar({ ...context, recentlySelectedCompany: 'company-2' }));
  await act(async () => { await Promise.resolve(); });
  expect(previous.unsubscribe).toHaveBeenCalledTimes(1);
  expect(link).toHaveTextContent(/^Part Approvals$/);
  emit(previous, [{ status: 'pending' }]);
  expect(link).toHaveTextContent(/^Part Approvals$/);
  expect(subscriptions.find((item) => item.query.path === 'customerPartApprovals' && item.query.filters[0].value === 'company-2').query.filters[0].value).toBe('company-2');
  const current = subscriptions.find((item) => item.query.path === 'customerPartApprovals' && item.query.filters[0].value === 'company-2');
  emit(current, [{ status: 'pending' }, { status: 'pending' }]);
  expect(within(link).getByText('2')).toBeInTheDocument();
  view.unmount();
  expect(current.unsubscribe).toHaveBeenCalledTimes(1);
});

test('repair badge matches the default list and reacts to changes from both sources', async () => {
  const requests = require('../utils/models/repairRequestQueueFixtures.json');
  await renderSidebar();
  const company = subscriptions.find((item) => item.query === 'companies/company-1/repairRequests');
  const homeowner = subscriptions.find((item) => item.query.path === 'homeownerRepairRequests');
  expect(homeowner.query.filters).toEqual([{ field: 'companyId', operator: '==', value: 'company-1' }]);
  const link = await screen.findByRole('link', { name: 'Repair Requests' });
  emit(company, requests.filter((request) => request.sourcePath === 'company'));
  emit(homeowner, requests.filter((request) => request.sourcePath === 'homeowner'));
  expect(within(link).getByText('12')).toBeInTheDocument();
  emit(homeowner, [{ status: 'Resolved' }]);
  expect(within(link).getByText('9')).toBeInTheDocument();
  emit(company, [{ status: 'Converted To Job' }]);
  expect(link).toHaveTextContent(/^Repair Requests$/);
});

test('waits for company permissions before starting badge requests', async () => {
  const view = await renderSidebar({ ...context, companyRoleLoaded: false, companyRoleLoading: true });
  expect(onSnapshot).not.toHaveBeenCalled();
  expect(getDocs).not.toHaveBeenCalled();
  expect(getServerCount).not.toHaveBeenCalled();
  view.rerender(sidebar(context));
  await act(async () => { await Promise.resolve(); });
  expect(onSnapshot).toHaveBeenCalled();
  expect(getDocs).toHaveBeenCalled();
});

test('live role updates hide bookmarked Part Approvals and the Settings footer', async () => {
  const value = {
    ...context,
    dataBaseUser: { settings: { companyNavigationBookmarks: ['/company/part-approvals'] } },
    hasCompanyPermission: id => ['108', '800'].includes(id),
  };
  const view = await renderSidebar(value);
  expect(screen.getAllByRole('link', { name: 'Part Approvals' }).length).toBeGreaterThan(0);
  expect(screen.getByRole('link', { name: 'Settings' })).toBeInTheDocument();
  view.rerender(sidebar({ ...value, hasCompanyPermission: id => id === '400' }));
  await waitFor(() => expect(screen.queryAllByRole('link', { name: 'Part Approvals' })).toHaveLength(0));
  expect(screen.queryByRole('link', { name: 'Settings' })).not.toBeInTheDocument();
  expect(subscriptions[0].unsubscribe).toHaveBeenCalled();
});

test('does not query shopping, jobs, equipment, or company-wide offers without their read permissions', async () => {
  await renderSidebar({ ...context, hasCompanyPermission: (id) => id === '320' });
  expect(getDocs).not.toHaveBeenCalled();
  expect(getServerCount).not.toHaveBeenCalled();
  expect(getFilteredDocsCount).not.toHaveBeenCalled();
  expect(onSnapshot).not.toHaveBeenCalled();
});

test('a denied legacy shopping count is not retried on every foreground event', async () => {
  const errorLog = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    getDocs.mockImplementation(async (ref) => {
      if (ref.path?.endsWith('/shoppingListItems')) {
        throw Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
      }
      return { docs: [] };
    });
    await renderSidebar();
    const refresh = listenForForegroundRefresh.mock.calls[0][0];
    await act(async () => { await refresh(); await refresh(); });
    expect(getDocs.mock.calls.filter(([ref]) => ref.path?.endsWith('/shoppingListItems'))).toHaveLength(1);
    expect(getDocs.mock.calls.filter(([ref]) => ref.path?.endsWith('/shoppingList'))).toHaveLength(3);
    expect(errorLog).toHaveBeenCalledTimes(1);
  } finally { errorLog.mockRestore(); }
});

test('does not overlap initial counts with foreground requests or restart reads after unmount', async () => {
  let finish;
  getServerCount.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const view = await renderSidebar();
  const refresh = listenForForegroundRefresh.mock.calls[0][0];
  const initialCalls = getDocs.mock.calls.length;
  await act(async () => { await refresh(); await refresh(); });
  expect(getDocs).toHaveBeenCalledTimes(initialCalls);
  await act(async () => { finish(0); });
  view.unmount();
  await refresh();
  expect(getDocs).toHaveBeenCalledTimes(initialCalls);
});

test('pauses count refreshes after a fatal browser-storage failure', async () => {
  const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    getDocs.mockRejectedValue(new Error('FIRESTORE (11.10.0) INTERNAL ASSERTION FAILED: Unexpected state (ID: b815) CONTEXT: {"hc":"The transaction was aborted, so the request cannot be fulfilled."}'));
    await renderSidebar();
    const initialCalls = getDocs.mock.calls.length;
    await act(async () => { await listenForForegroundRefresh.mock.calls[0][0](); });
    expect(getDocs).toHaveBeenCalledTimes(initialCalls);
    expect(warning.mock.calls.filter(([message]) => message.startsWith('Sidebar counts paused'))).toHaveLength(1);
  } finally { warning.mockRestore(); }
});

test('logout relies on the auth listener and succeeds without an extra context callback', async () => {
  const errorLog = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    signOut.mockResolvedValue(undefined);
    await renderSidebar();
    fireEvent.click(screen.getByRole('button', { name: /logout/i }));
    await act(async () => { await Promise.resolve(); });
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(errorLog).not.toHaveBeenCalled();
  } finally { errorLog.mockRestore(); }
});

test('the editor shortcut is the last control in scrolling navigation and opens the shared dialog', async () => {
  await renderSidebar();
  const navigation = screen.getByRole('navigation');
  const shortcut = within(navigation).getByRole('button', { name: 'Edit sidebar' });
  expect(navigation.lastElementChild.lastElementChild).toBe(shortcut);
  expect(screen.getByRole('button', { name: /logout/i }).closest('nav')).toBeNull();
  fireEvent.click(shortcut);
  expect(await screen.findByRole('dialog', { name: 'Edit Navigation Order' })).toBeInTheDocument();
});

test('moved bookmarked links appear once under the dropdown and keep their live badges', async () => {
  await renderSidebar({ ...context, dataBaseUser: { settings: {
    companyNavigationAllTheRest: ['/company/part-approvals'],
    companyNavigationBookmarks: ['/company/part-approvals'],
  } } });
  const dropdown = screen.getByRole('button', { name: 'All the rest', expanded: false });
  expect(screen.queryByRole('link', { name: 'Part Approvals' })).not.toBeInTheDocument();
  fireEvent.click(dropdown);
  const rest = screen.getByRole('list', { name: 'All the rest links' });
  expect(screen.getAllByRole('link', { name: 'Part Approvals' })).toHaveLength(1);
  emit(subscriptions[0], [{ status: 'pending' }, { status: 'pending' }]);
  expect(within(rest).getByRole('link', { name: 'Part Approvals 2' })).toBeInTheDocument();
  expect(screen.queryByText('Book Marks')).not.toBeInTheDocument();
  fireEvent.click(dropdown);
  expect(screen.queryByRole('link', { name: 'Part Approvals 2' })).not.toBeInTheDocument();
});

test('automatically expands All the rest when it contains the current page, including collapsed navigation', async () => {
  render(sidebar({ ...context, dataBaseUser: { settings: { companyNavigationAllTheRest: ['/company/part-approvals'] } } }, { isCollapsed: true }, ['/company/part-approvals']));
  await waitFor(() => expect(screen.getByRole('button', { name: 'All the rest' })).toHaveAttribute('aria-expanded', 'true'));
  expect(screen.getByRole('link', { name: 'Part Approvals' })).toHaveClass('app-sidebar-link-active');
});

test('empty categories disappear and restoring preferences puts links back in their category and bookmarks', async () => {
  const settings = { companyNavigationAllTheRest: ['/company/part-approvals', '/company/repair-requests'], companyNavigationBookmarks: ['/company/part-approvals'] };
  const view = await renderSidebar({ ...context, dataBaseUser: { settings } });
  expect(screen.queryByRole('heading', { name: 'Operations' })).not.toBeInTheDocument();
  view.rerender(sidebar({ ...context, dataBaseUser: { settings: { ...settings, companyNavigationAllTheRest: [] } } }));
  await waitFor(() => expect(screen.getAllByRole('link', { name: 'Part Approvals' })).toHaveLength(2));
  expect(screen.getByRole('heading', { name: 'Operations' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'All the rest' })).not.toBeInTheDocument();
});

test('unknown or inaccessible saved paths do not create links in All the rest', async () => {
  await renderSidebar({ ...context, dataBaseUser: { settings: { companyNavigationAllTheRest: ['/admin/users', '/company/customers', '/company/setup-guide', '/company/does-not-exist'] } } });
  expect(screen.queryByRole('button', { name: 'All the rest' })).not.toBeInTheDocument();
});

test('the new company editor and dropdown do not appear for admin accounts', async () => {
  await renderSidebar({ ...context, role: 'Admin', dataBaseUser: { settings: { companyNavigationAllTheRest: ['/company/part-approvals'] } } });
  expect(screen.queryByRole('button', { name: 'Edit sidebar' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'All the rest' })).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Part Approvals' })).toBeInTheDocument();
});
