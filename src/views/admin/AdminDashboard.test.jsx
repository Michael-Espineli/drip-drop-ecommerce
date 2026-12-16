import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { getCountFromServer, onSnapshot, setDoc } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { Context } from '../../context/AuthContext';
import AdminDashboard from './AdminDashboard';

jest.mock('../../context/AuthContext', () => ({ Context: require('react').createContext({}) }));
jest.mock('../../utils/config', () => ({ db: {}, functions: {}, firebaseEnvironment: 'production' }));
jest.mock('firebase/firestore', () => ({
  collection: (db, ...path) => ({ path: path.join('/') }),
  doc: (db, ...path) => ({ path: path.join('/'), type: 'document' }),
  query: (ref, ...constraints) => ({ ...ref, constraints }),
  where: (...args) => args,
  orderBy: (...args) => args,
  limit: (count) => count,
  getCountFromServer: jest.fn(),
  onSnapshot: jest.fn(),
  serverTimestamp: () => 'server-timestamp',
  setDoc: jest.fn(),
}));
jest.mock('firebase/functions', () => ({ httpsCallable: jest.fn() }));

const snapshot = (items) => ({
  metadata: { fromCache: false },
  docs: items.map(({ id, ...data }) => ({ id, data: () => data })),
});

test('launch and inbox use live data even when the platform chat count fails', async () => {
  const launchDate = new Date(Date.now() + 3 * 86_400_000);
  let updateFlags;
  let updateCosts;
  let updateContacts;
  let updateFeedback;
  const contact = { id: 'message', subject: 'A recent request', message: 'I have a question about plans.' };
  const closedContact = { id: 'closed', subject: 'A resolved request', message: 'Thanks for the help.', status: 'Closed' };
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
      updateContacts = (items) => next(snapshot(items));
      updateContacts([closedContact, contact]);
    } else if (path === 'adminComplaints') {
      next(snapshot([{ id: 'case', complainant: 'Customer A', against: 'Company B', summary: 'Missed appointment' }]));
    } else if (path === 'productFeedback') {
      updateFeedback = next;
      next(snapshot([{ id: 'feedback', title: 'Faster route loading', description: 'Open the assigned route sooner.' }]));
    } else if (path === 'adminDashboardSettings/operatingCosts') {
      updateCosts = (data) => next({ metadata: { fromCache: false }, data: () => data });
      updateCosts(undefined);
    }
    return jest.fn();
  });
  getCountFromServer.mockImplementation(async ({ path, constraints }) => {
    if (path === 'chats') throw new Error('permission-denied');
    if (path === 'productFeedback') return { data: () => ({ count: constraints ? 7 : 12 }) };
    return { data: () => ({ count: 4 }) };
  });
  httpsCallable.mockImplementation((functions, name) => async () => ({
    data: name === 'getAdminDashboardChatPreview'
      ? [{ id: 'chat', title: 'Service discussion', body: 'See you Friday.' }]
      : {
        currency: 'usd', days: 30, asOf: Date.now(), subscriptionCents: 10085, directSalesCents: 5200, processingFeeCents: 125, stripeCostCents: 210,
        feePolicy: { achPercent: 0.19, cardMaxCents: 5, recurringCardPercent: 0 },
      },
  }));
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
    const reachOut = within(communications).getByRole('link', { name: /reach out messages/i });
    expect(onSnapshot.mock.calls.filter(([target]) => target.constraints).map(([target]) => target)).toEqual([
      { path: 'contactMessages', constraints: [['createdAt', 'desc'], 3] },
      { path: 'adminComplaints', constraints: [['createdAt', 'desc'], 3] },
      { path: 'productFeedback', constraints: [['createdAt', 'desc'], 3] },
    ]);
    expect(feedback).toHaveAttribute('href', '/admin/product-feedback');
    expect(within(communications).getByRole('link', { name: /complaints/i })).toBeInTheDocument();
    expect(reachOut).toHaveAttribute('href', '/admin/reach-out-messages');
    expect(within(reachOut).getByText(contact.subject)).toBeInTheDocument();
    expect(within(reachOut).getByText(contact.message)).toBeInTheDocument();
    expect(within(reachOut).queryByText(closedContact.subject)).not.toBeInTheDocument();
    expect(within(reachOut).queryByText(closedContact.message)).not.toBeInTheDocument();
    expect(within(communications).getByText('Missed appointment')).toBeInTheDocument();
    expect(within(feedback).getByText('Open the assigned route sooner.')).toBeInTheDocument();
    expect(await within(chat).findByText('See you Friday.')).toBeInTheDocument();
    expect(await within(feedback).findByText('7')).toBeInTheDocument();
    expect(await within(chat).findByText('Unavailable')).toBeInTheDocument();
    expect(within(reachOut).getByText('4 total contact messages')).toBeInTheDocument();
    act(() => updateContacts([closedContact, { ...contact, status: 'Closed' }]));
    expect(within(reachOut).queryByText(contact.message)).not.toBeInTheDocument();
    expect(within(reachOut).getByText('No recent messages to preview.')).toBeInTheDocument();
    expect(await screen.findByText('$100.85')).toBeInTheDocument();
    const revenue = screen.getByRole('region', { name: 'DRIP DROP Revenue' });
    expect(within(revenue).getByText(/Payment processing rates · 0.19% ACH/)).toBeInTheDocument();
    expect(within(revenue).queryByRole('heading', { name: 'Direct Sales' })).not.toBeInTheDocument();
    expect(within(revenue).getAllByText('Estimate needed')).toHaveLength(2);

    setDoc.mockImplementation(async (ref, { otherCostsCents }) => updateCosts({ otherCostsCents }));
    fireEvent.click(within(revenue).getByRole('button', { name: 'Set operating cost estimate' }));
    fireEvent.change(within(revenue).getByRole('textbox', { name: /Estimated other costs/ }), { target: { value: '200.34' } });
    fireEvent.click(within(revenue).getByRole('button', { name: 'Save estimate' }));
    expect(await within(revenue).findByText('-$48.34')).toBeInTheDocument();
    expect(within(revenue).getByText('$202.44')).toBeInTheDocument();
    expect(setDoc).toHaveBeenCalledWith(expect.objectContaining({ path: 'adminDashboardSettings/operatingCosts' }), {
      otherCostsCents: 20034, updatedAt: 'server-timestamp',
    });

    act(() => updateFeedback(snapshot([{ id: 'new', title: 'Newest feedback' }])));
    expect(within(feedback).getByText('Newest feedback')).toBeInTheDocument();
    expect(within(feedback).queryByText('Faster route loading')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Refresh RSS Functions' })).not.toBeInTheDocument();
    expect(screen.queryByText('Active Customers', { exact: false })).not.toBeInTheDocument();

    act(() => updateFlags(snapshot([{ ...flags[0], enabled: true }, { ...flags[1], enabled: false }])));
    await waitFor(() => expect(within(development).queryByRole('group', { name: 'Launch countdown' })).not.toBeInTheDocument());
    expect(within(development).getByText('Live · Company creation is open')).toBeInTheDocument();
    expect(within(chat).getByText('Off')).toBeInTheDocument();
    expect(within(chat).queryByText('See you Friday.')).not.toBeInTheDocument();
  } finally {
    errorLog.mockRestore();
  }
});
