import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { onSnapshot } from 'firebase/firestore';
import { Context } from '../../../context/AuthContext';
import RecurringServiceStopList from '../recurringServiceStops/RecurringServiceStopList';
import CustomerDetails from './CustomerDetails';

jest.mock('../../../context/AuthContext', () => ({ Context: require('react').createContext() }));
jest.mock('../../../utils/config', () => ({ db: {}, functions: {}, storage: {} }));
jest.mock('../../../hooks/useCompanyPermissions', () => () => ({ can: () => false }));
jest.mock('../jobs/CreateJobFlowLauncher', () => () => null);
jest.mock('../partApprovals/PartApprovalCreateModal', () => () => null);
jest.mock('./CustomerTimelineGraph', () => () => null);
jest.mock('firebase/functions', () => ({ getFunctions: () => ({}), httpsCallable: jest.fn() }));
jest.mock('firebase/firestore', () => {
    const db = {};
    const path = (_, ...segments) => segments.join('/');
    return {
        getFirestore: () => db,
        doc: path,
        collection: path,
        query: (reference) => reference,
        where: jest.fn(),
        orderBy: jest.fn(),
        getDocs: async () => ({ docs: [] }),
        onSnapshot: jest.fn(),
    };
});

const record = (id, data) => ({ id, exists: () => true, data: () => data });

beforeEach(() => {
    onSnapshot.mockImplementation((reference, listener) => {
        if (reference === 'companies/company/customers/customer') {
            listener(record('customer', { firstName: 'Taylor', lastName: 'Customer' }));
        } else if (reference === 'companies/company/recurringServiceStop') {
            listener({ docs: [
                record('demo', { internalId: 'RSS-1', frequency: { times: 1, type: 'Week' }, daysOfWeek: ['Monday'] }),
                record('regular', { internalId: 'RSS-2', frequency: 'Bi-Weekly', day: 'Tuesday' }),
                record('weekly', { internalId: 'RSS-3', frequency: 'Weekly', day: 'Thursday' }),
                record('unknown', { internalId: 'RSS-4', frequency: { times: 1, type: 'unknown' } }),
                record('missing', { internalId: 'RSS-5' }),
            ] });
        } else {
            listener({ docs: [] });
        }
        return () => {};
    });
});

test('Operations shows recurring stops with structured, text, and missing frequencies', async () => {
    render(
        <MemoryRouter initialEntries={['/company/customers/details/customer/operations']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
            <Context.Provider value={{ recentlySelectedCompany: 'company' }}>
                <Routes>
                    <Route path="/company/customers/details/:customerId/:tab" element={<CustomerDetails />} />
                </Routes>
            </Context.Provider>
        </MemoryRouter>
    );

    const demoStop = await screen.findByRole('link', { name: /RSS-1/ });
    expect(demoStop).toHaveAttribute('href', '/company/recurringServiceStop/details/demo?edit=1');
    expect(within(demoStop).getByText('Weekly')).toBeVisible();
    expect(within(demoStop).getByText('Monday')).toBeVisible();
    expect(within(screen.getByRole('link', { name: /RSS-2/ })).getByText('Bi-Weekly')).toBeVisible();
    expect(within(screen.getByRole('link', { name: /RSS-4/ })).getByText('—')).toBeVisible();
    expect(within(screen.getByRole('link', { name: /RSS-5/ })).getByText('—')).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Jobs' })).toBeVisible();
});

test('the recurring stop list groups structured and text frequencies under one Weekly filter', async () => {
    render(
        <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
            <Context.Provider value={{ recentlySelectedCompany: 'company' }}>
                <RecurringServiceStopList />
            </Context.Provider>
        </MemoryRouter>
    );

    const filter = await screen.findByDisplayValue('All frequencies');
    expect(within(filter).getAllByRole('option', { name: 'Weekly' })).toHaveLength(1);
    fireEvent.change(filter, { target: { value: 'Weekly' } });
    expect(screen.getByRole('row', { name: /RSS-1/ })).toBeVisible();
    expect(screen.getByRole('row', { name: /RSS-3/ })).toBeVisible();
    expect(screen.queryByRole('row', { name: /RSS-2/ })).not.toBeInTheDocument();
});
