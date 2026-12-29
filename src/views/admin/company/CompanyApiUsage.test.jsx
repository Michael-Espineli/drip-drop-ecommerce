import { fireEvent, render, screen, within } from '@testing-library/react';
import { httpsCallable } from 'firebase/functions';
import CompanyApiUsage from './CompanyApiUsage';

jest.mock('firebase/functions', () => ({ httpsCallable: jest.fn() }));
jest.mock('../../../utils/config', () => ({ functions: {} }));

test('shows current period counts and saves one company’s read limits', async () => {
  const usage = {
    day: { reads: 5, writes: 0, deletes: 0, readLimit: null },
    month: { reads: 52, writes: 0, deletes: 0, readLimit: 100 },
    year: { reads: 523, writes: 0, deletes: 0, readLimit: null },
  };
  const api = jest.fn(async ({ action, readLimits }) => ({ data: {
    usage: action === 'getUsage' ? usage : Object.fromEntries(
      Object.entries(usage).map(([period, stats]) => [period, { ...stats, readLimit: readLimits[period] }])
    ),
  } }));
  httpsCallable.mockReturnValue(api);
  render(<CompanyApiUsage companyId="company-a" />);
  expect(api).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('API Usage & Limits'));
  expect(await screen.findByRole('table')).toBeInTheDocument();
  expect(api).toHaveBeenCalledWith({ companyId: 'company-a', action: 'getUsage' });
  expect(within(screen.getByRole('row', { name: /This month/ })).getByText('52')).toBeInTheDocument();
  expect(within(screen.getByRole('row', { name: /Year to date/ })).getByText('523')).toBeInTheDocument();
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Daily read limit' }), { target: { value: '20' } });
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Monthly read limit' }), { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save read limits' }));
  expect(await screen.findByText('Read limits saved.')).toBeInTheDocument();
  expect(api).toHaveBeenLastCalledWith({
    companyId: 'company-a', action: 'setReadLimits', readLimits: { day: 20, month: null, year: null },
  });
});
