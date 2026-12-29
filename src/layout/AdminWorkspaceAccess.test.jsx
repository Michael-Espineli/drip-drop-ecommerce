import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { signOut } from 'firebase/auth';
import { onSnapshot } from 'firebase/firestore';
import AdminWorkspaceAccess from './AdminWorkspaceAccess';

jest.mock('../utils/config', () => ({ auth: { currentUser: { uid: 'signed-in-admin' } }, db: {} }));
jest.mock('firebase/auth', () => ({ signOut: jest.fn() }));
jest.mock('firebase/firestore', () => ({ doc: jest.fn(), onSnapshot: jest.fn() }));

test('an open workspace closes when the server records removal', () => {
  const unsubscribe = jest.fn();
  onSnapshot.mockReturnValue(unsubscribe);
  signOut.mockResolvedValue();
  render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Routes>
        <Route path="/" element={<AdminWorkspaceAccess uid="signed-in-admin">Admin workspace</AdminWorkspaceAccess>} />
        <Route path="/adminSignIn" element={<div>Admin sign in</div>} />
      </Routes>
    </MemoryRouter>,
  );
  const [, options, receive] = onSnapshot.mock.calls[0];
  expect(options.includeMetadataChanges).toBe(true);
  act(() => receive({ metadata: { fromCache: true }, data: () => undefined }));
  expect(screen.queryByText('Admin workspace')).toBeNull();
  act(() => receive({ metadata: { fromCache: false }, data: () => undefined }));
  expect(screen.getByText('Admin workspace')).toBeInTheDocument();
  act(() => receive({ metadata: { fromCache: false }, data: () => ({ revocation: {} }) }));
  expect(screen.getByText('Admin sign in')).toBeInTheDocument();
  expect(screen.queryByText('Admin workspace')).toBeNull();
  expect(signOut).toHaveBeenCalledTimes(1);
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});
