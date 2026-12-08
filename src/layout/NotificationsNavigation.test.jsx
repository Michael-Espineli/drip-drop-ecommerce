import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { getDocs, onSnapshot } from 'firebase/firestore';
import { Context } from '../context/AuthContext';
import { ThemeProvider } from '../context/ThemeContext';
import { getFilteredDocsCount, getServerCount, listenForForegroundRefresh } from '../utils/firestoreCounts';
import MainLayout from './MainLayout';

jest.mock('../context/AuthContext', () => ({ Context: require('react').createContext() }));
jest.mock('../utils/config', () => ({ db: {} }));
jest.mock('firebase/auth', () => ({ getAuth: jest.fn(), signOut: jest.fn() }));
jest.mock('firebase/firestore', () => ({
  collection: (_, ...parts) => parts.join('/'),
  getDocs: jest.fn(),
  onSnapshot: jest.fn(),
  query: (path) => path,
  where: jest.fn(),
}));
jest.mock('../utils/firestoreCounts', () => ({
  getFilteredDocsCount: jest.fn(),
  getServerCount: jest.fn(),
  listenForForegroundRefresh: jest.fn(),
}));
jest.mock('./CompanyCommandSearch', () => () => null);
jest.mock('../views/components/chat/StartChatModal', () => () => null);

beforeEach(() => {
  jest.clearAllMocks();
  getDocs.mockResolvedValue({ docs: [] });
  onSnapshot.mockImplementation(() => () => {});
  getFilteredDocsCount.mockResolvedValue(0);
  getServerCount.mockResolvedValue(0);
  listenForForegroundRefresh.mockImplementation(() => () => {});
});

test.each([
  ['Company', '/company/dashboard', '/company/alerts', ['companies/company-1/alerts', 'users/user-1/alerts']],
  ['Client', '/client/dashboard', '/client/notifications', []],
])('%s notifications open from the header without a duplicate sidebar link', async (accountType, start, destination, alertsPaths) => {
  const context = {
    accountType,
    role: accountType,
    recentlySelectedCompany: accountType === 'Company' ? 'company-1' : null,
    user: { uid: 'user-1' },
    companyRoleLoaded: true,
    hasCompanyPermission: () => false,
    featureFlagsLoaded: true,
    isFeatureEnabled: (id) => id === 'feature_flag_011',
  };

  render(
    <MemoryRouter initialEntries={[start]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <ThemeProvider>
        <Context.Provider value={context}>
          <Routes>
            <Route element={<MainLayout />}>
              <Route path={start} element={<h1>Dashboard page</h1>} />
              <Route path={destination} element={<h1>Notifications page</h1>} />
            </Route>
          </Routes>
        </Context.Provider>
      </ThemeProvider>
    </MemoryRouter>
  );
  await act(async () => { await Promise.resolve(); });

  const link = screen.getByRole('link', { name: 'Notifications' });
  expect(link).toHaveAttribute('href', destination);
  expect(onSnapshot.mock.calls.map(([path]) => path).filter((path) => path.endsWith('/alerts'))).toEqual(alertsPaths);
  fireEvent.click(link);
  expect(await screen.findByRole('heading', { name: 'Notifications page' })).toBeInTheDocument();
});
