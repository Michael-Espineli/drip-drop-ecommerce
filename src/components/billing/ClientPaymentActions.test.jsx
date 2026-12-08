import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { httpsCallable } from 'firebase/functions';
import { ClientInvoicePayment } from './ClientPaymentActions';

jest.mock('../../utils/config', () => ({ functions: {} }));
jest.mock('../../utils/callableAuth', () => ({ getCallableAuthPayload: async () => ({ idToken: 'test' }) }));
jest.mock('firebase/functions', () => ({ httpsCallable: jest.fn() }));

const invoice = { id: 'invoice', companyId: 'company', currency: 'usd', status: 'open' };
const user = { uid: 'home' };
const cardOnly = { data: { cardAvailable: true, achAvailable: false } };

test('the customer can choose ACH for one invoice without seeing company processing fees', async () => {
  const command = jest.fn()
    .mockResolvedValueOnce({ data: { cardAvailable: true, achAvailable: true } })
    .mockResolvedValueOnce({ data: { status: 'processing' } });
  httpsCallable.mockReturnValue(command);
  render(<ClientInvoicePayment invoice={invoice} balanceCents={10000} user={user} />);
  fireEvent.click(await screen.findByRole('button', { name: /Bank account/ }));
  expect(screen.queryByText('Drip Drop fee estimate')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Pay $100.00' }));
  expect(await screen.findByRole('button', { name: 'Payment processing' })).toBeDisabled();
  expect(command).toHaveBeenLastCalledWith(expect.objectContaining({ invoiceId: 'invoice', paymentMethodType: 'ach' }));
  expect(screen.getByText(/does not authorize recurring charges/)).toBeInTheDocument();
});

test('a public invoice offers card only when its connected account cannot accept ACH', async () => {
  const command = jest.fn().mockResolvedValueOnce(cardOnly).mockResolvedValueOnce({ data: { status: 'processing' } });
  httpsCallable.mockReturnValue(command);
  render(<ClientInvoicePayment invoice={invoice} balanceCents={28800} accessToken="email-token" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Pay $288.00' }));
  expect(screen.queryByRole('button', { name: /Bank account/ })).not.toBeInTheDocument();
  expect(await screen.findByRole('button', { name: 'Payment processing' })).toBeDisabled();
  expect(command).toHaveBeenNthCalledWith(1, { invoiceId: 'invoice', accessToken: 'email-token', availabilityOnly: true });
  expect(command).toHaveBeenLastCalledWith(expect.objectContaining({ paymentMethodType: 'card', accessToken: 'email-token' }));
});

test('an internal Checkout failure shows a useful error and permits retry', async () => {
  const command = jest.fn().mockResolvedValueOnce(cardOnly)
    .mockRejectedValueOnce({ code: 'functions/internal', message: 'INTERNAL' })
    .mockResolvedValueOnce({ data: { status: 'processing' } });
  httpsCallable.mockReturnValue(command);
  render(<ClientInvoicePayment invoice={invoice} balanceCents={28800} user={user} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Pay $288.00' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Payment could not be opened. Please try again.');
  expect(screen.getByRole('button', { name: 'Pay $288.00' })).not.toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Pay $288.00' }));
  expect(await screen.findByRole('button', { name: 'Payment processing' })).toBeDisabled();
  expect(command).toHaveBeenCalledTimes(3);
});

test('an incomplete Checkout response does not lock the invoice as processing', async () => {
  httpsCallable.mockReturnValue(jest.fn().mockResolvedValueOnce(cardOnly).mockResolvedValueOnce({ data: {} }));
  render(<ClientInvoicePayment invoice={invoice} balanceCents={28800} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Pay $288.00' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Payment could not be opened.');
  expect(screen.getByRole('button', { name: 'Pay $288.00' })).not.toBeDisabled();
});
