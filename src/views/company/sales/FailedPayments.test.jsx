import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { httpsCallable } from 'firebase/functions';
import { Context } from '../../../context/AuthContext';
import FailedPayments from './FailedPayments';

const mockInvoice = {
  companyId: 'pool-co', customerName: 'Client Name', email: 'client@example.test', invoiceNumber: 'INV-12',
  amountDueCents: 12000, status: 'open', paymentFailureCode: 'authentication_required',
  sentAt: new Date(), lineItems: [{ id: 'service' }],
};

jest.mock('../../../utils/config', () => ({ db: {}, functions: {} }));
jest.mock('../../../utils/callableAuth', () => ({ getCallableAuthPayload: async () => ({}) }));
jest.mock('../../../hooks/useCompanyPermissions', () => () => ({ can: permission => permission === '404' }));
jest.mock('firebase/functions', () => ({ httpsCallable: jest.fn() }));
jest.mock('firebase/firestore', () => ({
  collection: (_, path) => path,
  doc: (_, path, id) => `${path}/${id}`,
  where: jest.fn(),
  query: path => path,
  onSnapshot: (path, callback) => {
    const record = { id: 'invoice', data: () => mockInvoice, exists: () => true };
    if (path === 'salesInvoices/invoice') callback(record);
    else callback({ docs: path === 'salesInvoices' ? [record] : [] });
    return () => {};
  },
}));

test('the queue links to reason-specific guidance and requests payment through the existing invoice', async () => {
  const send = jest.fn().mockResolvedValue({ data: { testMode: false } });
  httpsCallable.mockReturnValue(send);
  render(<Context.Provider value={{ recentlySelectedCompany: 'pool-co' }}>
    <MemoryRouter initialEntries={['/company/sales/failed-payments']}>
      <Routes>
        <Route path="/company/sales/failed-payments" element={<FailedPayments />} />
        <Route path="/company/sales/failed-payments/:invoiceId" element={<FailedPayments />} />
      </Routes>
    </MemoryRouter>
  </Context.Provider>);
  fireEvent.click(await screen.findByRole('link', { name: 'INV-12' }));
  expect(await screen.findByRole('heading', { name: 'Customer authentication required' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Resend invoice' }));
  expect(screen.getByText('client@example.test')).toBeInTheDocument();
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Send payment link' }));
  await waitFor(() => expect(send).toHaveBeenCalledWith(expect.objectContaining({
    companyId: 'pool-co', invoiceId: 'invoice', paymentRecovery: true,
  })));
  expect(httpsCallable).toHaveBeenCalledWith({}, 'sendSalesInvoiceEmail');
});
