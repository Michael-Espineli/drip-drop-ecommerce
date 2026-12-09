import React from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { getCountFromServer, onSnapshot } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { Context } from '../../context/AuthContext';
import AdminDashboard from './AdminDashboard';

jest.mock('../../context/AuthContext', () => ({ Context: require('react').createContext({}) }));
jest.mock('../../utils/config', () => ({ db: {}, functions: {}, firebaseEnvironment: 'production' }));
jest.mock('firebase/firestore', () => ({
  collection: (db, ...path) => ({ path: path.join('/') }),
  query: (ref, ...constraints) => ({ ...ref, constraints }),
  where: (...args) => args,
  orderBy: (...args) => args,
  limit: (count) => count,
  getCountFromServer: jest.fn(),
  onSnapshot: jest.fn(),
}));
jest.mock('firebase/functions', () => ({ httpsCallable: jest.fn() }));

const snapshot = (items) => ({
  metadata: { fromCache: false },
  docs: items.map(({ id, ...data }) => ({ id, data: () => data })),
});

test('launch and inbox use live data even when the platform chat count fails', async () => {
  const launchDate = new Date(Date.now() + 3 * 86_400_000);
  let updateFlags;
  const flags = [
    { id: 'feature_flag_000', enabled: false, releaseDate: { toDate: () => launchDate } },
    { id: 'feature_flag_001', enabled: true },
  ];
  onSnapshot.mockImplementation(({ path }, options, next) => {
    if (path === 'featureFlags') {
      updateFlags = next;
      next(snapshot(flags));
    } else if (path === 'companies') {
      next(snapshot([
        { id: 'paid', stripeStatus: 'active', verified: true },
        { id: 'trial', stripeStatus: 'trialing' },
        { id: 'free', status: 'Free', verified: false },
      ]));
    } else if (path === 'contactMessages') {
      next(snapshot([{ id: 'message', subject: 'A recent request' }]));
    }
    return jest.fn();
  });
  getCountFromServer.mockImplementation(async ({ path, constraints }) => {
    if (path === 'chats') throw new Error('permission-denied');
    if (path === 'productFeedback') return { data: () => ({ count: constraints ? 7 : 12 }) };
    return { data: () => ({ count: 4 }) };
  });
  httpsCallable.mockReturnValue(async () => ({ data: {
    currency: 'usd', days: 30, asOf: Date.now(), subscriptionCents: 10085, directSalesCents: 5200, processingFeeCents: 125,
    feePolicy: { achPercent: 0.19, cardMaxCents: 5, recurringCardPercent: 0 },
  } }));
  const errorLog = jest.spyOn(console, 'error').mockImplementation(() => {});

  try {
    render(
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Context.Provider value={{}}><AdminDashboard /></Context.Provider>
      </MemoryRouter>
    );

    const development = screen.getByRole('region', { name: 'Development Information' });
    expect(within(development).getByRole('heading', { name: 'App Launch' })).toBeInTheDocument();
    expect(within(development).getByRole('group', { name: 'Launch countdown' })).toBeInTheDocument();
    const launchDateText = launchDate.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
    expect(within(development).getByText(launchDateText, { exact: false })).toHaveAttribute('datetime', launchDate.toISOString());

    const communications = screen.getByRole('region', { name: 'Communications' });
    const feedback = within(communications).getByRole('link', { name: /production feedback/i });
    const chat = within(communications).getByRole('link', { name: /live chat/i });
    expect(feedback).toHaveAttribute('href', '/admin/product-feedback');
    expect(within(communications).getByRole('link', { name: /complaints/i })).toBeInTheDocument();
    expect(within(communications).getByText('A recent request')).toBeInTheDocument();
    expect(await within(feedback).findByText('7')).toBeInTheDocument();
    expect(await within(chat).findByText('Unavailable')).toBeInTheDocument();
    expect(await screen.findByText('$100.85')).toBeInTheDocument();
    expect(screen.getByText('0.19% ACH')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Refresh RSS Functions' })).not.toBeInTheDocument();
    expect(screen.queryByText('Active Customers', { exact: false })).not.toBeInTheDocument();

    act(() => updateFlags(snapshot([{ ...flags[0], enabled: true }, { ...flags[1], enabled: false }])));
    await waitFor(() => expect(within(development).queryByRole('group', { name: 'Launch countdown' })).not.toBeInTheDocument());
    expect(within(development).getByText('Live · Company creation is open')).toBeInTheDocument();
    expect(within(chat).getByText('Off')).toBeInTheDocument();
  } finally {
    errorLog.mockRestore();
  }
});
