import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { getDocs, onSnapshot, runTransaction, where } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { Context } from '../../../context/AuthContext';
import MyRoutePanel from './MyRoutePanel';

jest.mock('../../../context/AuthContext', () => ({ Context: require('react').createContext({}) }));
jest.mock('../../../utils/config', () => ({ db: {}, functions: {} }));
jest.mock('../../../utils/routeMileage', () => ({
    useRequireEmployeeRouteMileage: () => false,
    useRouteMileagePreference: () => ({}),
    routeMileageMode: () => null,
}));
jest.mock('firebase/functions', () => ({ httpsCallable: jest.fn() }));
jest.mock('firebase/firestore', () => ({
    collection: (_, ...parts) => parts.join('/'),
    doc: (_, ...parts) => parts.join('/'),
    getDocs: jest.fn(),
    limit: jest.fn(),
    onSnapshot: jest.fn(),
    query: (path) => path,
    runTransaction: jest.fn(),
    serverTimestamp: () => 'server timestamp',
    Timestamp: { now: () => 'completion time' },
    where: jest.fn(),
}));

const serviceDate = { isEqual: value => value === serviceDate };
const stop = { id: 'own-stop', customerName: 'Assigned customer', techId: 'tech', serviceDate, operationStatus: 'Not Finished' };
const otherStop = { ...stop, id: 'other-stop', customerName: 'Other customer', techId: 'other-tech' };
const update = jest.fn();
const set = jest.fn();

function mountRoute() {
    return render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Context.Provider value={{ recentlySelectedCompany: 'company', user: { uid: 'tech' }, hasCompanyPermission: () => false }}>
            <MyRoutePanel />
        </Context.Provider>
    </MemoryRouter>);
}

beforeEach(() => {
    jest.clearAllMocks();
    getDocs.mockResolvedValue({ docs: [] });
    onSnapshot.mockImplementation((_, next) => {
        next({ docs: [stop, otherStop].map(value => ({ id: value.id, data: () => value })) });
        return jest.fn();
    });
    httpsCallable.mockReturnValue(async () => ({ data: { requirePhoto: false, sendReport: true } }));
    runTransaction.mockImplementation(async (_, work) => work({ get: async () => ({ data: () => stop }), update, set }));
});

test('an assigned technician can see and complete their stop with no office or work-offer grants', async () => {
    mountRoute();
    const assigned = within(await screen.findByRole('list', { name: 'Assigned stops' }));
    expect(assigned.getByText('Assigned customer')).toBeInTheDocument();
    expect(assigned.queryByText('Other customer')).not.toBeInTheDocument();
    expect(where).toHaveBeenCalledWith('techId', '==', 'tech');
    fireEvent.click(assigned.getByRole('button', { name: 'Finish Stop' }));
    fireEvent.click(await assigned.findByRole('button', { name: 'Confirm Finish' }));
    await waitFor(() => expect(set).toHaveBeenCalled());
    const stopUpdate = update.mock.calls[0][1];
    expect(update).toHaveBeenCalledWith('companies/company/serviceStops/own-stop', expect.objectContaining({
        operationStatus: 'Finished', completionWorkQueuedByUserId: 'tech',
    }));
    expect(set).toHaveBeenCalledWith('companies/company/serviceStopCompletionWork/own-stop', expect.objectContaining({
        requestId: stopUpdate.completionWorkRequestId, techId: 'tech', sendServiceReport: true, serviceDate,
    }), { merge: true });
});

test('the completion transaction rejects a stop reassigned after it was displayed', async () => {
    runTransaction.mockImplementation(async (_, work) => work({ get: async () => ({ data: () => otherStop }), update, set }));
    mountRoute();
    fireEvent.click(await screen.findByRole('button', { name: 'Finish Stop' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm Finish' }));
    expect(await screen.findByText(/This stop changed/)).toBeInTheDocument();
    expect(update).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
});

test('a required photo keeps completion disabled until a file is selected', async () => {
    httpsCallable.mockReturnValue(async () => ({ data: { requirePhoto: true, sendReport: true } }));
    mountRoute();
    fireEvent.click(await screen.findByRole('button', { name: 'Finish Stop' }));
    expect(await screen.findByLabelText('Photo required to finish')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Confirm Finish' })).toBeDisabled();
    expect(runTransaction).not.toHaveBeenCalled();
});
