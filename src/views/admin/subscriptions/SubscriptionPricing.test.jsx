import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { getDoc, getDocs, updateDoc } from 'firebase/firestore';
import toast from 'react-hot-toast';
import SubscriptionDetailView from './SubscriptionDetailView';
import SubscriptionList from './SubscriptionList';

jest.mock('../../../utils/config', () => ({ db: {} }));
jest.mock('../../../utils/features', () => ({ availableFeatures: [] }));
jest.mock('firebase/firestore', () => ({
  collection: (db, collectionName) => collectionName,
  doc: (db, ...path) => path.join('/'),
  getDoc: jest.fn(),
  getDocs: jest.fn(),
  serverTimestamp: () => 'server-timestamp',
  updateDoc: jest.fn(),
}));
jest.mock('react-hot-toast', () => Object.assign(jest.fn(), {
  error: jest.fn(),
  loading: jest.fn(),
  success: jest.fn(),
}));

const listPath = '/admin/subscriptions';
const detailPath = `${listPath}/detail/paid`;

function renderSubscriptions(path = listPath) {
  render(
    <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Routes>
        <Route path={listPath} element={<SubscriptionList />} />
        <Route path={`${listPath}/detail/:subscriptionId`} element={<SubscriptionDetailView />} />
      </Routes>
    </MemoryRouter>,
  );
}

function planSnapshot(id, data) {
  return { id, data: () => data, exists: () => true };
}

beforeEach(() => {
  jest.clearAllMocks();
  getDoc.mockResolvedValue(planSnapshot('paid', {
    name: 'Business', price: 4995, active: true,
  }));
});

test('list and detail use the catalog price, with legacy rate and cost fallbacks', async () => {
  getDocs.mockResolvedValue({ docs: [
    planSnapshot('paid', { name: 'Business', price: 4995 }),
    planSnapshot('free', { name: 'Free', price: 0, rate: 1995 }),
    planSnapshot('legacy-rate', { name: 'Legacy Rate', price: '', rate: '1995' }),
    planSnapshot('legacy-cost', { name: 'Legacy Cost', cost: 120000 }),
    planSnapshot('missing', { name: 'Missing Price' }),
  ] });

  renderSubscriptions();

  const businessRow = within(await screen.findByRole('row', { name: /Business/ }));
  expect(businessRow.getByRole('cell', { name: '$49.95' })).toBeInTheDocument();
  expect(screen.getByRole('row', { name: /Free \$0\.00/ })).toBeInTheDocument();
  expect(screen.getByRole('row', { name: /Legacy Rate \$19\.95/ })).toBeInTheDocument();
  expect(screen.getByRole('row', { name: /Legacy Cost \$1,200\.00/ })).toBeInTheDocument();
  expect(screen.getByRole('row', { name: /Missing Price Not set/ })).toBeInTheDocument();

  fireEvent.click(businessRow.getByRole('link', { name: 'Detail' }));
  expect(await screen.findByText('$49.95')).toBeInTheDocument();
  expect(getDoc).toHaveBeenCalledWith('subscriptions/paid');
});

test('changing the price in dollars sends integer cents and reloads the formatted price', async () => {
  updateDoc.mockImplementation(async (path, changes) => {
    getDoc.mockResolvedValue(planSnapshot('paid', { name: 'Business', ...changes, lastUpdated: null }));
  });
  renderSubscriptions(detailPath);

  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  const priceField = screen.getByRole('spinbutton', { name: 'Price (USD)' });
  expect(priceField).toHaveValue(49.95);
  fireEvent.change(priceField, { target: { value: '19.99' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

  expect(await screen.findByText('$19.99')).toBeInTheDocument();
  expect(updateDoc).toHaveBeenCalledWith('subscriptions/paid', expect.objectContaining({ price: 1999 }));
});

test('an invalid dollar amount is rejected and cancelling restores the stored price', async () => {
  renderSubscriptions(detailPath);

  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Price (USD)' }), { target: { value: '19.999' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

  expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('up to two decimal places'));
  expect(updateDoc).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.getByText('$49.95')).toBeInTheDocument();
});
