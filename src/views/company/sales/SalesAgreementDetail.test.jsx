import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { onSnapshot } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { Context } from '../../../context/AuthContext';
import SalesAgreementDetail from './SalesAgreementDetail';

jest.mock('../../../context/AuthContext', () => ({ Context: require('react').createContext({}) }));
jest.mock('../../../utils/config', () => ({ db: {}, functions: {} }));
jest.mock('firebase/firestore', () => ({
  collection: (_, ...parts) => parts.join('/'),
  doc: (_, ...parts) => parts.join('/'),
  onSnapshot: jest.fn(),
  query: (ref) => ref,
  where: jest.fn(),
}));
jest.mock('firebase/functions', () => ({ httpsCallable: jest.fn() }));
jest.mock('../../../utils/terms/termsTemplateFirestore', () => ({ listenTermsTemplates: () => () => {} }));
jest.mock('./components/CustomerBillingNotesPanel', () => () => null);
jest.mock('../../components/share/ShareItemButton', () => () => null);

const agreement = {
  companyId: 'company',
  customerName: 'Pool Customer',
  title: 'Pool Care Agreement',
  status: 'draft',
  email: 'client@example.test',
  serviceLocationSnapshots: [{ id: 'location', address: '123 Pool Street' }],
  terms: 'Monthly pool service.',
  lineItems: [{ id: 'item', name: 'Pool care', quantity: 1, totalAmountCents: 10000 }],
};
const getEmailStatus = jest.fn();
const emailOffMessage = 'Email settings turned off.';
const recipientHeading = 'Verify Email Recipients';

function CurrentSearch() {
  const { search } = useLocation();
  return <output data-testid="search">{search}</output>;
}

function openAgreement({ search = '', manageEmail = true, detailMode = 'agreement' } = {}) {
  const permissions = [detailMode === 'estimate' ? '620' : '430', '438', ...(manageEmail ? ['830', '834'] : [])];
  render(
    <MemoryRouter initialEntries={[`/company/sales/agreements/agreement${search}`]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Context.Provider value={{
        recentlySelectedCompany: 'company',
        user: { uid: 'sender' },
        companyRoleLoaded: true,
        hasCompanyPermission: (id) => permissions.includes(id),
      }}>
        <Routes>
          <Route path="/company/sales/agreements/:agreementId" element={<SalesAgreementDetail detailMode={detailMode} />} />
        </Routes>
        <CurrentSearch />
      </Context.Provider>
    </MemoryRouter>
  );
}

beforeEach(() => {
  httpsCallable.mockReset();
  getEmailStatus.mockReset();
  httpsCallable.mockReturnValue(getEmailStatus);
  onSnapshot.mockImplementation((path, callback) => {
    callback(path === 'salesAgreements/agreement'
      ? { id: 'agreement', exists: () => true, data: () => agreement }
      : { docs: [] });
    return () => {};
  });
});

test('replaces send controls and blocks a direct email review when company emails are off', async () => {
  getEmailStatus.mockResolvedValue({ data: { enabled: false } });
  openAgreement({ search: '?send=1&filter=keep' });

  expect(await screen.findByText(emailOffMessage)).toBeVisible();
  expect(screen.getByRole('link', { name: 'Turn on company emails' })).toHaveAttribute('href', '/Company/EmailConfiguration');
  expect(screen.queryByRole('button', { name: 'Send Email' })).not.toBeInTheDocument();
  expect(screen.queryByRole('checkbox', { name: /Include inspection report/i })).not.toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: recipientHeading })).not.toBeInTheDocument();
  await waitFor(() => expect(screen.getByTestId('search')).toHaveTextContent('?filter=keep'));
});

test('points senders without settings access to an administrator', async () => {
  getEmailStatus.mockResolvedValue({ data: { enabled: false } });
  openAgreement({ manageEmail: false });

  expect(await screen.findByText('Ask a company admin to turn on emails.')).toBeVisible();
  expect(screen.queryByRole('link', { name: 'Turn on company emails' })).not.toBeInTheDocument();
});

test('rechecks the setting before opening recipient review', async () => {
  getEmailStatus.mockResolvedValue({ data: { enabled: true } });
  openAgreement();

  fireEvent.click(await screen.findByRole('button', { name: 'Send Email' }));
  expect(await screen.findByRole('heading', { name: recipientHeading })).toBeVisible();
  expect(getEmailStatus).toHaveBeenCalledTimes(2);
  expect(getEmailStatus).toHaveBeenLastCalledWith({ companyId: 'company' });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

  getEmailStatus.mockResolvedValue({ data: { enabled: false } });
  fireEvent.click(screen.getByRole('button', { name: 'Send Email' }));
  expect(await screen.findByText(emailOffMessage)).toBeVisible();
  expect(screen.queryByRole('heading', { name: recipientHeading })).not.toBeInTheDocument();
});

test('recovers from a failed status check without starting email review', async () => {
  getEmailStatus.mockRejectedValueOnce(new Error('Network unavailable'))
    .mockResolvedValue({ data: { enabled: true } });
  openAgreement({ search: '?send=1' });

  expect(await screen.findByText('Couldn’t check company email settings.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('button', { name: 'Send Email' })).toBeEnabled();
  expect(screen.queryByRole('heading', { name: recipientHeading })).not.toBeInTheDocument();
});

test('leaves estimates on their existing email review flow', async () => {
  onSnapshot.mockImplementation((path, callback) => {
    callback(path === 'salesAgreements/agreement'
      ? { id: 'agreement', exists: () => true, data: () => ({ ...agreement, sourceType: 'oneOffJob' }) }
      : { docs: [] });
    return () => {};
  });
  openAgreement({ detailMode: 'estimate', search: '?send=1' });

  expect(await screen.findByRole('heading', { name: recipientHeading })).toBeVisible();
  expect(httpsCallable).not.toHaveBeenCalled();
});
