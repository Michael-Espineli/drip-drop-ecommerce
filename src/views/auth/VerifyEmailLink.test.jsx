import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { applyActionCode, checkActionCode, getAuth } from 'firebase/auth';
import { Context } from '../../context/AuthContext';
import { VERIFICATION_REDIRECT_DELAY } from '../../utils/verificationNavigation';
import VerifyEmailLink from './VerifyEmailLink';

jest.mock('../../context/AuthContext', () => ({ Context: require('react').createContext() }));
jest.mock('firebase/auth', () => ({
  ActionCodeOperation: { VERIFY_EMAIL: 'VERIFY_EMAIL' },
  applyActionCode: jest.fn(),
  checkActionCode: jest.fn(),
  getAuth: jest.fn(),
}));

const auth = {};
const refreshAccount = jest.fn();
const invitation = '/client/customer-account-invite/invite-one?source=email#connect';
const homeownerReturn = `/client/verify-email?redirect=${encodeURIComponent(invitation)}`;

function Destination() {
  const location = useLocation();
  return <h1>{location.pathname}{location.search}{location.hash}</h1>;
}

function mount(returnTo = homeownerReturn) {
  const params = new URLSearchParams({ code: 'verification-code', returnTo });
  render(
    <Context.Provider value={{ refreshAccount }}>
      <MemoryRouter initialEntries={[`/verify-email#${params}`]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Routes>
          <Route path="/verify-email" element={<VerifyEmailLink />} />
          <Route path="*" element={<Destination />} />
        </Routes>
      </MemoryRouter>
    </Context.Provider>
  );
}

beforeEach(() => {
  jest.resetAllMocks();
  getAuth.mockReturnValue(auth);
  checkActionCode.mockResolvedValue({ operation: 'VERIFY_EMAIL' });
  applyActionCode.mockResolvedValue();
  refreshAccount.mockResolvedValue(true);
});

test('confirmation applies the email code, refreshes the session, and returns to the original invitation', async () => {
  jest.useFakeTimers();
  try {
    mount();
    expect(checkActionCode).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Verify my email' }));
    expect(await screen.findByRole('heading', { name: 'Email verified' })).toBeInTheDocument();
    expect(checkActionCode).toHaveBeenCalledWith(auth, 'verification-code');
    expect(applyActionCode).toHaveBeenCalledWith(auth, 'verification-code');
    expect(refreshAccount).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('link', { name: 'Return to the original page' })).toHaveAttribute('href', invitation);
    act(() => jest.advanceTimersByTime(VERIFICATION_REDIRECT_DELAY));
    expect(screen.getByRole('heading', { name: invitation })).toBeInTheDocument();
  } finally {
    jest.useRealTimers();
  }
});

test('a signed-out user can verify and use the link to resume company setup immediately', async () => {
  refreshAccount.mockResolvedValue(false);
  mount('/company/create-new');
  fireEvent.click(screen.getByRole('button', { name: 'Verify my email' }));
  fireEvent.click(await screen.findByRole('link', { name: 'Return to the original page' }));
  expect(screen.getByRole('heading', { name: '/company/create-new' })).toBeInTheDocument();
});

test('expired codes preserve the verification recovery link', async () => {
  checkActionCode.mockRejectedValue({ code: 'auth/expired-action-code' });
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Verify my email' }));
  expect(await screen.findByRole('heading', { name: 'Verification link unavailable' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Back to verification' })).toHaveAttribute('href', homeownerReturn);
  expect(applyActionCode).not.toHaveBeenCalled();
});

test('a valid code for a different account action is not applied', async () => {
  checkActionCode.mockResolvedValue({ operation: 'PASSWORD_RESET' });
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Verify my email' }));
  await screen.findByRole('heading', { name: 'Verification link unavailable' });
  expect(applyActionCode).not.toHaveBeenCalled();
});

test.each(['https://outside.example.test', '/client/verify-email?redirect=%2Ffoo%2F..%2F%2Foutside.example.test'])(
  'uses the homeowner dashboard when the return URL is unsafe (%s)',
  async returnTo => {
    mount(returnTo);
    fireEvent.click(screen.getByRole('button', { name: 'Verify my email' }));
    expect(await screen.findByRole('link', { name: 'Return to the original page' })).toHaveAttribute('href', '/client/dashboard');
  }
);
