import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Context } from '../../../context/AuthContext';
import { listenVisibleChats } from '../../../utils/chatMessaging';
import Chat from './Chat';

jest.mock('../../../context/AuthContext', () => ({ Context: require('react').createContext() }));
jest.mock('../../../utils/config', () => ({ db: {} }));
jest.mock('../../../utils/timeFormatter', () => ({ timeSince: () => 'now' }));
jest.mock('./NewChat', () => () => null);
jest.mock('../../../utils/chatMessaging', () => ({
  ...jest.requireActual('../../../utils/chatMessaging'),
  listenVisibleChats: jest.fn(),
}));

function openInbox(granted, url = '/company/messages') {
  const thread = { companyId: 'A', participantIds: ['client', 'tech'], participants: [
    { userId: 'client', userName: 'Client' }, { userId: 'tech', companyId: 'A', userName: 'Assigned Tech' },
  ] };
  listenVisibleChats.mockImplementation(({ onChange }) => {
    onChange([
      { ...thread, id: '1', lastMessage: 'Need assistance', companyIdsWhoHaveNotRead: ['A'], readByUserIds: ['reviewer'] },
      { ...thread, id: '2', lastMessage: 'Already answered' },
      { ...thread, id: '3', lastMessage: 'Staff only', audience: 'internal' },
    ]);
    return () => {};
  });
  render(<MemoryRouter initialEntries={[url]}>
    <Context.Provider value={{ user: { uid: 'reviewer' }, recentlySelectedCompany: 'A',
      companyRoleLoaded: true, hasCompanyPermission: id => granted && id === '300' }}>
      <Chat />
    </Context.Provider>
  </MemoryRouter>);
}

test('reviewer opens the client queue and filters for unanswered threads', () => {
  openInbox(true);
  fireEvent.click(screen.getByRole('link', { name: /Company inbox/ }));
  expect(screen.queryByText('Staff only')).toBeNull();
  expect(screen.getByText('Already answered')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Unanswered (1)' }));
  expect(screen.queryByText('Already answered')).toBeNull();
  expect(screen.getByText('Need assistance')).toBeTruthy();
});

test('direct inbox URL cannot enable company access', () => {
  openInbox(false, '/company/messages?inbox=all');
  expect(screen.queryByText(/Company inbox/)).toBeNull();
  expect(screen.queryByText('Need assistance')).toBeNull();
  expect(listenVisibleChats).toHaveBeenCalledWith(expect.objectContaining({ includeCompanyWide: false }));
});
