import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { httpsCallable } from 'firebase/functions';
import { Context } from '../../../context/AuthContext';
import { FeatureFlag } from '../../../utils/models/FeatureFlag';
import QuickBooksSandboxPreview from './QuickBooksSandboxPreview';

jest.mock('../../../utils/config', () => ({ functions: {}, firebaseEnvironment: 'development' }));
jest.mock('firebase/functions', () => ({ httpsCallable: jest.fn() }));

function mount(status, getPreview) {
  httpsCallable.mockImplementation((_, name) => async request => ({
    data: name === 'quickBooksSandboxStatus' ? status : await getPreview(request),
  }));
  return render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><Context.Provider value={{ recentlySelectedCompany: 'company' }}>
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
