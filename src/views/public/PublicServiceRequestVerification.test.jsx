import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { httpsCallable } from 'firebase/functions';
import { Context } from '../../context/AuthContext';
import { VERIFICATION_REDIRECT_DELAY } from '../../utils/verificationNavigation';
import PublicServiceRequestVerification from './PublicServiceRequestVerification';

jest.mock('../../context/AuthContext', () => ({ Context: require('react').createContext() }));
jest.mock('../../utils/config', () => ({ functions: {} }));
jest.mock('../../utils/callableAuth', () => ({ getCallableAuthPayload: async () => ({ idToken: 'test-token' }) }));
jest.mock('firebase/functions', () => ({ httpsCallable: jest.fn() }));

test('a connected request opens the portal automatically and links back to the request form', async () => {
  const preview = { status: 200, company: { id: 'pool-company', name: 'Pool Company' }, canClaim: true };
  const claim = jest.fn().mockResolvedValue({ data: { status: 200, clientWebPath: '/client/service-requests/request-one' } });
  httpsCallable.mockImplementation((_, name) => name === 'getPublicLeadVerificationPreview' ? async () => ({ data: preview }) : claim);

  jest.useFakeTimers();
  try {
    render(
      <Context.Provider value={{ user: { uid: 'homeowner' }, accountType: 'Client' }}>
        <MemoryRouter initialEntries={['/public-service-request/verify/verification-one']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <Routes>
            <Route path="/public-service-request/verify/:verificationId" element={<PublicServiceRequestVerification />} />
            <Route path="/client/service-requests/request-one" element={<h1>Request details</h1>} />
          </Routes>
        </MemoryRouter>
      </Context.Provider>
    );
    const connect = await screen.findByRole('button', { name: 'Connect this request' });
    fireEvent.click(connect);
    expect(await screen.findByRole('heading', { name: 'Service request connected' })).toBeInTheDocument();
    expect(claim).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('link', { name: 'Back to the request form' })).toHaveAttribute('href', '/request-service/pool-company');
    expect(screen.getByRole('link', { name: 'View your request' })).toHaveAttribute('href', '/client/service-requests/request-one');
    act(() => jest.advanceTimersByTime(VERIFICATION_REDIRECT_DELAY));
    expect(screen.getByRole('heading', { name: 'Request details' })).toBeInTheDocument();
  } finally {
    jest.useRealTimers();
  }
});
