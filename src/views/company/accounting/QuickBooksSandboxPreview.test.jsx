import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { httpsCallable } from 'firebase/functions';
import { Context } from '../../../context/AuthContext';
import { FeatureFlag } from '../../../utils/models/FeatureFlag';
import QuickBooksSandboxPreview from './QuickBooksSandboxPreview';

jest.mock('../../../utils/config', () => ({ functions: {}, firebaseEnvironment: 'development' }));
jest.mock('firebase/functions', () => ({ httpsCallable: jest.fn() }));
jest.mock('../../../context/ThemeContext', () => ({ useTheme: () => ({ isDarkMode: false, toggleTheme: jest.fn() }) }));

beforeEach(() => localStorage.clear());

function mount(status, getPreview, getReview = async () => ({ decisions: [] }), path = '/company/accounting/quickbooks', flags = []) {
  httpsCallable.mockImplementation((_, name) => async request => ({
    data: name === 'quickBooksSandboxStatus' ? status : await (name === 'reviewQuickBooksSandboxRecords' ? getReview(request) : getPreview(request)),
  }));
  return render(<MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><Context.Provider value={{
    recentlySelectedCompany: 'company', isFeatureEnabled: id => flags.includes(id), hasCompanyPermission: id => id === '400',
  }}>
    <QuickBooksSandboxPreview />
  </Context.Provider></MemoryRouter>);
}

test('shows the sandbox connection action before making any preview calls', async () => {
  const preview = jest.fn();
  mount({ connected: false }, preview);
  expect(await screen.findByRole('button', { name: 'Connect sandbox' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Customers' })).toBeNull();
  expect(preview).not.toHaveBeenCalled();
});

test('opens the Accounting Mode invoice link in the shared sidebar and compares the matched invoice', async () => {
  const getReview = jest.fn(async () => ({
    local: { number: 'DEMO-OVERDUE', currency: 'USD' }, quickBooks: { id: '155', currency: 'USD' },
    fields: [{ id: 'dueDate', label: 'Due date', local: '2026-12-09', quickBooks: '2026-12-10', differs: true },
      { id: 'balanceCents', label: 'Open balance', local: 13000, quickBooks: 13000, differs: false }],
    fingerprint: 'current', review: { decision: 'dripDrop', fingerprint: 'current' },
  }));
  mount({ connected: true }, jest.fn(), getReview, '/company/accounting/quickbooks?invoice=dev-invoice', ['feature_flag_004', 'feature_flag_019']);
  const nav = within(screen.getByRole('navigation', { name: 'Accounting sidebar' }));
  expect(nav.getByRole('link', { name: 'QuickBooks' })).toHaveAttribute('aria-current', 'page');
  expect(nav.getByRole('link', { name: 'Stripe' })).toHaveAttribute('href', '/company/accounting#payouts');
  expect(screen.getByRole('link', { name: 'External Connections' })).toHaveAttribute('href', '/company/settings#external-connections');
  const dialog = await screen.findByRole('dialog', { name: 'Review invoice' });
  expect(await within(dialog).findByText('2026-12-09')).toBeInTheDocument();
  expect(within(dialog).getByText('2026-12-10')).toBeInTheDocument();
  expect(within(dialog).getByText('155')).toBeInTheDocument();
  expect(within(dialog).getByText('Keep DripDrop')).toBeInTheDocument();
  expect(getReview).toHaveBeenCalledWith({ action: 'read', kind: 'invoices', side: 'dripDrop', companyId: 'company', id: 'dev-invoice', findInvoiceMatch: true });
});

test('matches a QuickBooks customer, chooses a field source, and advances after saving', async () => {
  const data = { local: { id: 'local', name: 'Pool Customer' }, quickBooks: { id: '1', name: 'Pool Customer' },
    fields: [{ id: 'email', label: 'Email', local: 'local@example.test', quickBooks: 'quickbooks@example.test', differs: true }], fingerprint: 'current' };
  const review = jest.fn(async request => {
    if (request.action === 'listDecisions') return { decisions: [{ id: '1', decision: 'defer' }] };
    if (request.action === 'listLocal') return { rows: [{ id: 'local', name: 'Pool Customer' }] };
    if (request.action === 'save') return { review: { revision: 'saved', localId: 'local', quickBooksId: '1', decision: 'fields' } };
    if (request.matchId) return data;
    return { ...data, local: null };
  });
  mount({ connected: true, companyName: 'Pool Sandbox' }, async () => ({ rows: [
    { id: '1', name: 'Pool Customer' }, { id: '2', name: 'Next Customer' },
  ] }), review);
  await screen.findByText('Review later');
  fireEvent.click(screen.getByRole('button', { name: 'View decision for Pool Customer' }));
  const dialog = await screen.findByRole('dialog', { name: 'Review customer' });
  fireEvent.click(await within(dialog).findByRole('button', { name: 'Find a DripDrop match' }));
  fireEvent.click(await within(dialog).findByRole('radio', { name: 'Pool Customer' }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Compare records' }));
  expect(await within(dialog).findByText('local@example.test')).toBeInTheDocument();
  fireEvent.change(within(dialog).getByLabelText('Review decision'), { target: { value: 'fields' } });
  expect(within(dialog).getByRole('button', { name: 'Save decision' })).toBeDisabled();
  fireEvent.change(within(dialog).getByLabelText('Source for Email'), { target: { value: 'quickBooks' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save decision' }));
  expect(await within(dialog).findByText('Decision saved.')).toBeInTheDocument();
  expect(review).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'save', id: '1', matchId: 'local', decision: 'fields', choices: { email: 'quickBooks' }, fingerprint: 'current' }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Review next record' }));
  await screen.findByRole('button', { name: 'Find a DripDrop match' });
  expect(review).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'read', id: '2' }));
});

test('previews all four record types and pages the date-filtered reconciliation results', async () => {
  const preview = jest.fn(async request => {
    if (request.kind === 'customers') return { rows: [{ id: '1', name: 'Alex Pool', email: 'owner@example.com', active: true }] };
    if (request.kind === 'products' || request.kind === 'services') return { currency: 'USD', rows: [{ id: '2', name: request.kind === 'products' ? 'Pool filter' : 'Filter cleaning', type: 'Service', unitPriceCents: 1200, active: true }] };
    if (request.kind === 'invoices') return { rows: [{ id: '4', number: 'INV-4', currency: 'USD', totalCents: 1200, paymentIds: [], lines: [] }] };
    return request.afterInvoiceId ? { rows: [] } : {
      rows: [{ local: { id: '5', number: 'INV-5' }, quickBooks: null, status: 'missing', notes: ['Verify customer, items, and payments before posting.'] }],
      nextAfterInvoiceId: '5', timeZone: 'America/Los_Angeles',
    };
  });
  mount({ connected: true, companyName: 'Pool Sandbox' }, preview);
  expect(await screen.findByText('Alex Pool')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Products' }));
  expect(await screen.findByText('Pool filter')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Services' }));
  expect(await screen.findByText('Filter cleaning')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Invoice history' }));
  expect(await screen.findByText('INV-4')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Backfill review' }));
  expect(await screen.findByText('No invoice with this number')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
  expect(await screen.findByText('No records found for this preview.')).toBeInTheDocument();
  expect(preview).toHaveBeenLastCalledWith(expect.objectContaining({ companyId: 'company', kind: 'backfill', from: expect.any(String), through: expect.any(String), afterInvoiceId: '5' }));
  fireEvent.click(screen.getByRole('button', { name: 'Previous page' }));
  expect(await screen.findByText('INV-5')).toBeInTheDocument();
});

test('feature flag seed payloads support development on and preserve the default off', () => {
  expect(FeatureFlag.seedPayload(20, null, true)).toMatchObject({ id: 'feature_flag_020', enabled: true, name: 'QuickBooks Sandbox Preview' });
  expect(FeatureFlag.seedPayload(20, null).enabled).toBe(false);
});

test('restores the backfill range and runs an invoice preflight for only that visible batch', async () => {
  const connected = { connected: true, companyName: 'Pool Sandbox' };
  const preview = jest.fn(async request => ({ rows: request.kind === 'backfill' ? [{ local: { id: 'dd-1', number: 'INV-1' }, quickBooks: null,
    status: 'missing', notes: ['Verify customer, items, and payments before posting.'] }] : [] }));
  const review = jest.fn(async request => request.action === 'preflightInvoices'
    ? { rows: [{ id: 'dd-1', number: 'INV-1', status: 'blocked', issues: ['Match every service line.'] }] }
    : { decisions: [{ id: 'dd-1', decision: 'dripDrop' }] });
  const first = mount(connected, preview, review);
  fireEvent.click(await screen.findByRole('button', { name: 'Backfill review' }));
  fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-10-01' } });
  fireEvent.change(screen.getByLabelText('End date'), { target: { value: '2026-12-20' } });
  fireEvent.click(screen.getByRole('button', { name: 'Apply dates' }));
  await screen.findByRole('button', { name: 'View decision for INV-1' });
  first.unmount();

  mount(connected, preview, review);
  expect(await screen.findByRole('button', { name: 'View decision for INV-1' })).toBeInTheDocument();
  expect(screen.getByLabelText('Start date')).toHaveValue('2026-10-01');
  expect(screen.getByLabelText('End date')).toHaveValue('2026-12-20');
  fireEvent.click(screen.getByRole('button', { name: 'Check export readiness' }));
  expect(await screen.findByText('Match every service line.')).toBeInTheDocument();
  expect(review).toHaveBeenLastCalledWith({ action: 'preflightInvoices', companyId: 'company', kind: 'invoices', ids: ['dd-1'] });
});

test('requires explicit sandbox approval before export and offers a verification retry on the same invoice', async () => {
  const plan = { state: 'eligible', invoiceNumber: 'DEMO-OPEN', approval: 'server-plan', issues: [],
    summary: { customer: 'Demo Customer', lines: ['Weekly pool care', 'Chlorine'], totalCents: 14700, currency: 'USD' } };
  let sent = false;
  const review = jest.fn(async ({ action }) => {
    if (action === 'previewInvoiceExport') return { export: plan };
    if (action === 'exportInvoice') {
      const exportResult = { ...plan, state: 'complete', quickBooksId: '101', ...(sent ? { confirmedCount: 1 } : {}) };
      sent = true;
      return { export: exportResult };
    }
    return { decisions: [] };
  });
  mount({ connected: true }, async request => ({ rows: request.kind === 'backfill' ? [{ local: { id: 'demo', number: 'DEMO-OPEN' },
    quickBooks: null, status: 'missing', notes: [] }] : [] }), review);
  fireEvent.click(await screen.findByRole('button', { name: 'Backfill review' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Review sandbox export for DEMO-OPEN' }));
  const modal = await screen.findByRole('dialog', { name: 'Sandbox export DEMO-OPEN' });
  const approve = await within(modal).findByRole('button', { name: 'Approve and export' });
  expect(approve).toBeDisabled();
  fireEvent.click(within(modal).getByRole('checkbox', { name: /I approve creating this invoice/ }));
  fireEvent.click(approve);
  expect(await within(modal).findByText(/Exported invoice.*101/)).toBeInTheDocument();
  fireEvent.click(within(modal).getByRole('button', { name: 'Retry and verify' }));
  expect(await within(modal).findByText(/Verified exactly one invoice.*101/)).toBeInTheDocument();
  const writes = review.mock.calls.filter(([input]) => input.action === 'exportInvoice');
  expect(writes).toEqual(Array(2).fill([{ action: 'exportInvoice', approved: true, approval: 'server-plan', companyId: 'company', kind: 'invoices', id: 'demo' }]));
});
