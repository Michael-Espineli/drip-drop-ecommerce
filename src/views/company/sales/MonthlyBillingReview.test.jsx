import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { httpsCallable } from 'firebase/functions';
import { Context } from '../../../context/AuthContext';
import MonthlyBillingReview from './MonthlyBillingReview';
import { billingReviewPath, chemicalBillingPath, FinanceDashboardActions } from './components/BillingReviewLinks';

jest.mock('../../../utils/config', () => ({ functions: {} }));
jest.mock('../../../context/AuthContext', () => ({ Context: require('react').createContext() }));
jest.mock('firebase/functions', () => ({ httpsCallable: jest.fn() }));

const counts = { agreements: 2, subscriptions: 1, invoiceIssues: 1, customerPayment: 1, chemicalInvoices: 1 };
const sample = {
  month: '2026-12', currentMonth: '2026-12', timeZone: 'America/Los_Angeles', chemicalEnabled: true, chemicalAgreementCount: 1,
  items: [
    { id: 'chem', kind: 'agreement', title: 'Weekly chemical service', customerName: 'Chemical customer', chemical: true,
      agreementId: 'chem', pricingIssue: true, messages: ['Set a customer price for Liquid chlorine.'] },
    { id: 'other', kind: 'agreement', title: 'Standard service', customerName: 'Standard customer', chemical: false,
      agreementId: 'other', messages: ['Set up a billing subscription.'] },
    { id: 'sub', kind: 'subscription', title: 'Monthly service', customerName: 'Chemical customer', chemical: true,
      agreementId: 'chem', subscriptionId: 'sub', messages: ['Check the subscription’s payment status.'] },
  ],
  chemicalInvoices: [{ id: 'invoice', title: 'REC-1001', customerName: 'Chemical customer', agreementId: 'chem', subscriptionId: 'sub',
    chemicalAmountCents: 1500, amountDueCents: 14000, currency: 'usd', customerPaymentRequired: true, status: 'open', messages: ['Check dosage unit.'] }],
  counts,
};

beforeEach(() => {
  jest.clearAllMocks();
  httpsCallable.mockImplementation(() => async ({ month }) => ({ data: { ...sample, month: month || sample.month } }));
});

function open(path, canManage = true) {
  render(
    <Context.Provider value={{ recentlySelectedCompany: 'pools', companyRoleLoaded: true, hasCompanyPermission: id => canManage && id === '404' }}>
      <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Routes>
          <Route path="/company/sales" element={<FinanceDashboardActions />} />
          <Route path={billingReviewPath} element={<MonthlyBillingReview />} />
          <Route path={chemicalBillingPath} element={<MonthlyBillingReview chemicalOnly />} />
        </Routes>
      </MemoryRouter>
    </Context.Provider>,
  );
}

test('dashboard opens the monthly review and the chemical view shows the full invoice balance', async () => {
  open('/company/sales');
  await screen.findByText('2 agreements · 1 subscription · 1 chemical invoice');
  fireEvent.click(screen.getByRole('link', { name: 'Open monthly review' }));
  expect(await screen.findByText('Standard customer')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('link', { name: 'Chemical Billing' }));
  expect(await screen.findByText('Set a customer price for Liquid chlorine.')).toBeInTheDocument();
  expect(screen.queryByText('Standard customer')).not.toBeInTheDocument();
  expect(screen.getByText('$15.00')).toBeInTheDocument();
  expect(screen.getByText('$140.00')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'REC-1001' })).toHaveAttribute('href', '/company/sales/invoices/invoice');
  fireEvent.change(screen.getByLabelText('Billing month'), { target: { value: '2026-11' } });
  expect(await screen.findByText(/switch to the current month/i)).toBeInTheDocument();
});

test('dashboard readers without Manage Customer Billing do not query or see the review', () => {
  open('/company/sales', false);
  expect(screen.queryByRole('link', { name: 'Chemical Billing' })).not.toBeInTheDocument();
  expect(httpsCallable).not.toHaveBeenCalled();
});

test('the chemical queue shows the itemized bill and sends above-limit invoices for manual payment', async () => {
  const send = jest.fn(async () => ({ data: { status: 'ready' } }));
  httpsCallable.mockImplementation((_, name) => name === 'reviewChemicalInvoice' ? send : async () => ({ data: {
    ...sample,
    chemicalInvoices: [{ ...sample.chemicalInvoices[0], review: { status: 'pendingReview', collection: 'variable',
      limitCents: 13000, canApprove: false, canSendManual: true }, lines: [{ name: 'Chlorine', quantity: 2, amountCents: 1500 }] }],
  } }));
  open(`${chemicalBillingPath}?invoice=invoice`);
  expect(await screen.findByText(/needs office review/i)).toBeInTheDocument();
  expect(screen.getByText('Chlorine × 2')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /approve and send autopay notice/i })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Send for manual payment' }));
  expect(send).toHaveBeenCalledWith({ companyId: 'pools', invoiceId: 'invoice', action: 'sendManual' });
});
