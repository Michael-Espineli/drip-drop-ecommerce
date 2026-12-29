import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { sendPasswordResetEmail } from 'firebase/auth';
import { httpsCallable } from 'firebase/functions';
import PlatformAdminUsers from './PlatformAdminUsers';

jest.mock('../../../utils/config', () => ({ auth: {}, firebaseEnvironment: 'production', functions: {} }));
jest.mock('firebase/auth', () => ({ sendPasswordResetEmail: jest.fn() }));
jest.mock('firebase/functions', () => ({ httpsCallable: jest.fn() }));

const directory = { canInvite: true, admins: [], pendingInvites: [] };

beforeEach(() => sendPasswordResetEmail.mockReset().mockResolvedValue());

test('an owner can retry sending the setup email without repeating account creation', async () => {
  const email = 'jordan@dripdrop-poolapp.com';
  const manage = jest.fn(async ({ action }) => ({ data: action === 'list' ? directory : { email, uid: 'invited' } }));
  httpsCallable.mockReturnValue(manage);
  sendPasswordResetEmail.mockRejectedValueOnce(new Error('Test email delivery failure')).mockResolvedValueOnce();
  render(<PlatformAdminUsers />);
  fireEvent.change(await screen.findByLabelText('First name'), { target: { value: 'Jordan' } });
  fireEvent.change(screen.getByLabelText('Last name'), { target: { value: 'Tester' } });
  fireEvent.change(screen.getByLabelText('Work email'), { target: { value: email.toUpperCase() } });
  fireEvent.click(screen.getByRole('button', { name: 'Invite admin' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('The account is ready.');
  fireEvent.click(screen.getByRole('button', { name: 'Retry setup email' }));
  expect(await screen.findByText(`Password setup email sent to ${email}.`, { exact: false })).toBeInTheDocument();
  expect(manage.mock.calls.map(([request]) => request.action).filter(action => action !== 'list')).toEqual(['create', 'resend']);
  expect(sendPasswordResetEmail).toHaveBeenLastCalledWith(expect.anything(), email, {
    url: 'https://dripdrop-poolapp.com/adminSignIn', handleCodeInApp: false,
  });
});

test('other platform administrators see the owner restriction', async () => {
  httpsCallable.mockReturnValue(jest.fn(async () => ({ data: { ...directory, canInvite: false } })));
  render(<PlatformAdminUsers />);
  expect(await screen.findByText('The platform owner can invite additional administrators and remove admin access.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Invite admin' })).toBeNull();
});

test('an owner sees the directory, resends a pending invite, and confirms before removing access', async () => {
  const owner = { uid: 'owner', name: 'Platform Owner', email: 'owner@example.test', status: 'owner' };
  const admin = { uid: 'admin', name: 'Current Admin', email: 'current@example.test', status: 'active' };
  const pending = { uid: 'pending', name: 'Invited Admin', email: 'invited@dripdrop-poolapp.com', status: 'pending' };
  let removed = false;
  const manage = jest.fn(async ({ action }) => {
    if (action === 'list') return { data: { canInvite: true, admins: removed ? [owner] : [owner, admin], pendingInvites: [pending] } };
    if (action === 'resend') return { data: { email: pending.email } };
    removed = true;
    return { data: { removed: true } };
  });
  httpsCallable.mockReturnValue(manage);
  render(<PlatformAdminUsers />);

  const current = within(await screen.findByRole('region', { name: 'Current admins' }));
  const invites = within(screen.getByRole('region', { name: 'Pending invitations' }));
  expect(current.getByText(owner.name)).toBeInTheDocument();
  expect(current.queryByRole('button', { name: `Remove admin access for ${owner.email}` })).toBeNull();
  fireEvent.click(invites.getByRole('button', { name: `Resend invite to ${pending.email}` }));
  expect(await screen.findByText(`Password setup email resent to ${pending.email}.`)).toBeInTheDocument();
  expect(manage).toHaveBeenCalledWith({ action: 'resend', uid: pending.uid });
  expect(sendPasswordResetEmail).toHaveBeenCalledWith(expect.anything(), pending.email, expect.anything());

  fireEvent.click(current.getByRole('button', { name: `Remove admin access for ${admin.email}` }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Remove admin access?' }));
  expect(manage).not.toHaveBeenCalledWith({ action: 'remove', uid: admin.uid });
  fireEvent.click(dialog.getByRole('button', { name: 'Remove admin access' }));
  expect(await screen.findByText(`Admin access removed for ${admin.email}.`)).toBeInTheDocument();
  expect(manage).toHaveBeenCalledWith({ action: 'remove', uid: admin.uid });
  await waitFor(() => expect(current.queryByText(admin.name)).toBeNull());
});
