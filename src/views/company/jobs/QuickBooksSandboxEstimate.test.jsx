import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { httpsCallable } from 'firebase/functions';
import QuickBooksSandboxEstimate from './QuickBooksSandboxEstimate';

jest.mock('firebase/functions', () => ({ httpsCallable: jest.fn() }));
jest.mock('../../../utils/config', () => ({ functions: {} }));

test('the open job displays scheduled approval through a read-only status check', async () => {
  jest.useFakeTimers();
  try {
    const pending = { estimateId: '91', number: 'EST-91', status: 'Pending', checkedAt: 1 };
    const accepted = { ...pending, status: 'Accepted', approvalAlertId: 'alert-91', checkedAt: 2 };
    const call = jest.fn()
      .mockResolvedValueOnce({ data: { estimate: pending } })
      .mockResolvedValueOnce({ data: { estimate: accepted } });
    httpsCallable.mockReturnValue(call);
    render(<QuickBooksSandboxEstimate companyId="llc" jobId="job" />);
    expect(await screen.findByText('QuickBooks estimate EST-91 · Pending')).toBeInTheDocument();
    await act(async () => { jest.advanceTimersByTime(15000); });
    expect(screen.getByText('QuickBooks estimate EST-91 · Accepted')).toBeInTheDocument();
    expect(screen.getByText('Acceptance alert recorded in Company Alerts.')).toBeInTheDocument();
    expect(call.mock.calls.map(([request]) => request.action)).toEqual(['status', 'status']);
  } finally {
    jest.useRealTimers();
  }
});

test('links a sandbox estimate and displays the refreshed approval on the job', async () => {
  const pending = { estimateId: '91', number: 'EST-91', status: 'Pending', customer: 'Sample customer', date: '2026-12-01', totalCents: 12300, currency: 'USD' };
  const call = jest.fn()
    .mockResolvedValueOnce({ data: { estimate: null } })
    .mockResolvedValueOnce({ data: { estimates: [pending], nextStart: null } })
    .mockResolvedValueOnce({ data: { estimate: pending } })
    .mockResolvedValueOnce({ data: { estimate: { ...pending, status: 'Accepted', acceptedDate: '2026-12-03', approvalAlertId: 'alert-91' } } });
  httpsCallable.mockReturnValue(call);
  render(<QuickBooksSandboxEstimate companyId="llc" jobId="job" />);

  fireEvent.click(await screen.findByRole('button', { name: 'Connect to QuickBooks Estimate' }));
  const dialog = screen.getByRole('dialog', { name: 'Connect to QuickBooks Estimate' });
  const option = await within(dialog).findByRole('radio', { name: /EST-91.*Sample customer.*Pending.*123\.00/ });
  const link = within(dialog).getByRole('button', { name: 'Link estimate' });
  expect(link).toBeDisabled();
  fireEvent.click(option);
  fireEvent.click(link);
  expect(await screen.findByText('QuickBooks estimate EST-91 · Pending')).toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Check approval status' }));
  expect(await screen.findByText('QuickBooks estimate EST-91 · Accepted · 2026-12-03')).toBeInTheDocument();
  expect(screen.getByText(/Acceptance alert recorded/)).toBeInTheDocument();
  expect(httpsCallable).toHaveBeenCalledWith(expect.anything(), 'manageQuickBooksSandboxEstimate', { timeout: 125000 });
  expect(call.mock.calls.map(([input]) => input)).toEqual([
    { companyId: 'llc', jobId: 'job', action: 'status' },
    { companyId: 'llc', jobId: 'job', action: 'list', start: 1, number: '', filters: { status: 'Pending', from: expect.any(String), through: expect.any(String) } },
    { companyId: 'llc', jobId: 'job', action: 'link', estimateId: '91' },
    { companyId: 'llc', jobId: 'job', action: 'refresh' },
  ]);
});

test('paginates and searches by estimate number without linking on selection or search', async () => {
  const first = { estimateId: '91', number: 'EST-91', status: 'Pending' };
  const second = { ...first, estimateId: '92', number: 'EST-92' };
  const call = jest.fn().mockImplementation(({ action, start, number }) => Promise.resolve({ data: action === 'status'
    ? { estimate: null }
    : { estimates: number || start === 16 ? [second] : [first], nextStart: number || start === 16 ? null : 16 } }));
  httpsCallable.mockReturnValue(call);
  render(<QuickBooksSandboxEstimate companyId="llc" jobId="job" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Connect to QuickBooks Estimate' }));
  fireEvent.click(await screen.findByRole('radio', { name: /EST-91/ }));
  fireEvent.click(screen.getByRole('button', { name: 'More estimates' }));
  expect(await screen.findByRole('radio', { name: /EST-92/ })).not.toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Previous estimates' }));
  expect(await screen.findByRole('radio', { name: /EST-91/ })).not.toBeChecked();
  fireEvent.change(screen.getByRole('searchbox', { name: 'QuickBooks estimate number' }), { target: { value: 'EST-92' } });
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  expect(await screen.findByRole('radio', { name: /EST-92/ })).not.toBeChecked();
  expect(call).toHaveBeenLastCalledWith({ companyId: 'llc', jobId: 'job', action: 'list', start: 1, number: 'EST-92', filters: call.mock.calls[1][0].filters });
  expect(call.mock.calls.every(([input]) => input.action !== 'link')).toBe(true);
});

test('defaults to open estimates in seven calendar days and applies price and date filters together', async () => {
  const call = jest.fn().mockImplementation(({ action }) => Promise.resolve({ data: action === 'status'
    ? { estimate: null }
    : { estimates: [], nextStart: null, priceCurrency: 'USD' } }));
  httpsCallable.mockReturnValue(call);
  render(<QuickBooksSandboxEstimate companyId="llc" jobId="job" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Connect to QuickBooks Estimate' }));
  expect(await screen.findByText(/No matching estimates/)).toBeInTheDocument();
  expect(screen.getByText('Open (Pending) · Last 7 days · Any price')).toBeInTheDocument();
  const { filters } = call.mock.calls[1][0];
  expect(Object.keys(filters).sort()).toEqual(['from', 'status', 'through']);
  expect(Date.parse(filters.through) - Date.parse(filters.from)).toBe(6 * 86400000);

  const toggle = screen.getByRole('button', { name: 'Filters' });
  fireEvent.click(toggle);
  const status = screen.getByRole('combobox', { name: 'Estimate status' });
  const date = screen.getByRole('combobox', { name: 'Estimate date' });
  const minimum = screen.getByRole('spinbutton', { name: 'Minimum price (USD)' });
  const maximum = screen.getByRole('spinbutton', { name: 'Maximum price (USD)' });
  expect(status).toHaveValue('Pending');
  expect(date).toHaveValue('7');
  expect(minimum).toHaveValue(null);
  expect(maximum).toHaveValue(null);
  fireEvent.change(status, { target: { value: '' } });
  fireEvent.change(date, { target: { value: '' } });
  fireEvent.change(minimum, { target: { value: '100.25' } });
  fireEvent.change(maximum, { target: { value: '50' } });
  fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }));
  expect(screen.getByRole('alert')).toHaveTextContent('Minimum price must be equal to or less than maximum price.');
  expect(call).toHaveBeenCalledTimes(2);
  fireEvent.change(maximum, { target: { value: '250' } });
  fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }));
  await screen.findByText(/No matching estimates/);
  expect(call).toHaveBeenLastCalledWith({ companyId: 'llc', jobId: 'job', action: 'list', start: 1, number: '', filters: { status: '', minTotalCents: 10025, maxTotalCents: 25000 } });
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
});
