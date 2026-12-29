import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { onSnapshot } from 'firebase/firestore';
import toast from "react-hot-toast";
import { httpsCallable } from 'firebase/functions';
import { Context } from '../../context/AuthContext';
import Alerts from './Alerts';

jest.mock('../../context/AuthContext', () => ({ Context: require('react').createContext() }));
jest.mock('../../utils/config', () => ({ db: {}, functions: {} }));
jest.mock('../../components/NamedRecordPicker', () => () => null);
jest.mock('firebase/firestore', () => ({
  collection: (_, ...parts) => parts.join('/'),
  doc: (_, ...parts) => parts.join('/'),
  onSnapshot: jest.fn(),
}));
jest.mock('firebase/functions', () => ({ httpsCallable: jest.fn() }));
jest.mock('react-hot-toast', () => ({ error: jest.fn(), success: jest.fn() }));

test('a company administrator sends a role alert and can review recipients in Sent', async () => {
  const notice = { id: 'notice', title: 'Dispatch notice', source: 'alerts', targetScope: 'role', notificationScope: 'company' };
  let sent = [];
  onSnapshot.mockImplementation((source, next) => {
    if (source.endsWith('/roles')) next({ docs: [{
      id: 'dispatch', data: () => ({ name: 'Dispatch', permissionIdList: ['30'] }),
    }] });
    return () => {};
  });
  const inbox = jest.fn(async ({ action }) => ({ data: action === 'reviewAudience'
    ? { recipients: [{ uid: 'north', name: 'Jordan Rivera', role: 'Dispatch' }] }
    : { alerts: [], sent, canManage: true } }));
  const send = jest.fn(async () => {
    sent = [notice];
    return { data: { recipientCount: 1 } };
  });
  httpsCallable.mockImplementation((_, name) => name === 'createCompanyAlertNotification' ? send : inbox);

  render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Context.Provider value={{ user: { uid: 'owner' }, recentlySelectedCompany: 'pool', hasCompanyPermission: id => id === '860' }}>
        <Alerts />
      </Context.Provider>
    </MemoryRouter>,
  );

  expect(await screen.findByRole('link', { name: 'Alert settings by role' })).toHaveAttribute('href', '/company/roles');
  fireEvent.change(await screen.findByRole('combobox', { name: 'Audience' }), { target: { value: 'role' } });
  expect(await screen.findByRole('option', { name: 'Dispatch' })).toBeInTheDocument();
  const role = screen.getByRole('combobox', { name: 'Company role' });
  fireEvent.change(role, { target: { value: 'dispatch' } });
  expect(role).toHaveValue('dispatch');
  const title = screen.getByRole('textbox', { name: 'Title' });
  fireEvent.change(title, { target: { value: notice.title } });
  expect(title).toHaveValue(notice.title);
  fireEvent.click(screen.getByRole('button', { name: 'Create Alert' }));
  expect(toast.error).not.toHaveBeenCalled();
  await waitFor(() => expect(send).toHaveBeenCalledWith(expect.objectContaining({ companyId: 'pool', targetScope: 'role', recipientRoleId: 'dispatch' })));
  expect(await screen.findByRole('heading', { name: notice.title })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Review recipients' }));
  expect(await screen.findByText('Jordan Rivera (Dispatch)')).toBeInTheDocument();
});
