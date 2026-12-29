import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { httpsCallable } from 'firebase/functions';
import AccountDeletionButton from './AccountDeletionButton';
import { appAlert, appConfirm } from '../utils/appDialog';

jest.mock('firebase/functions', () => ({ httpsCallable: jest.fn() }));
jest.mock('../utils/config', () => ({ functions: {} }));
jest.mock('../utils/appDialog', () => ({ appAlert: jest.fn(), appConfirm: jest.fn() }));

beforeEach(() => jest.clearAllMocks());

test('cancelling never submits a deletion request', async () => {
  appConfirm.mockResolvedValue(false);
  render(<AccountDeletionButton />);
  fireEvent.click(screen.getByRole('button', { name: 'Delete Account' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Delete Account' })).toBeEnabled());
  expect(httpsCallable).not.toHaveBeenCalled();
});

test('shows a receipt from the server and rejects a response without one', async () => {
  appConfirm.mockResolvedValue(true);
  const submit = jest.fn()
    .mockResolvedValueOnce({ data: { requestId: 'receipt-test', reviewDays: 30 } })
    .mockResolvedValueOnce({ data: null });
  httpsCallable.mockReturnValue(submit);
  render(<AccountDeletionButton />);

  fireEvent.click(screen.getByRole('button', { name: 'Delete Account' }));
  await waitFor(() => expect(appAlert).toHaveBeenLastCalledWith(expect.objectContaining({
    title: 'Deletion requested', message: expect.stringContaining('receipt-test'),
  })));
  expect(submit).toHaveBeenCalledWith({ confirm: true });

  fireEvent.click(await screen.findByRole('button', { name: 'Delete Account' }));
  await waitFor(() => expect(appAlert).toHaveBeenLastCalledWith(expect.objectContaining({
    title: 'Request could not be confirmed',
  })));
});
