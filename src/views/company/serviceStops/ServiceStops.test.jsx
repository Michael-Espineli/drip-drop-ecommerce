import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { getDocsFromServer } from 'firebase/firestore';
import { Context } from '../../../context/AuthContext';
import ServiceStops from './ServiceStops';

jest.mock('../../../context/AuthContext', () => ({ Context: require('react').createContext() }));
jest.mock('../../../utils/config', () => ({ db: {} }));
jest.mock('../../../hooks/useCompanyPermissions', () => () => ({ can: () => true }));
jest.mock('firebase/firestore', () => ({
    collection: (db, ...path) => path.join('/'),
    documentId: () => '__name__',
    getDocsFromServer: jest.fn(),
    limit: (size) => ['limit', size],
    orderBy: (field) => ['orderBy', field],
    query: (path, ...constraints) => ({ path, constraints }),
    startAfter: (doc) => ['startAfter', doc],
    where: (...args) => args,
}));

const stop = (id, fields) => ({ id, data: () => fields });
const visitDate = new Date(2026, 10, 1, 11, 30);
const DetailsDestination = () => {
    const { state } = useLocation();
    return <output>{JSON.stringify(state)}</output>;
};

function renderServiceStops(path = '/company/serviceStops?from=2026-10-31&to=2026-11-01') {
    return render(
        <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
            <Context.Provider value={{ recentlySelectedCompany: 'company' }}>
                <Routes>
                    <Route path="/company/serviceStops" element={<ServiceStops />} />
                    <Route path="/company/serviceStops/unfinished" element={<ServiceStops unfinishedOnly />} />
                    <Route path="/company/serviceStops/detail/:stopId" element={<DetailsDestination />} />
                </Routes>
            </Context.Provider>
        </MemoryRouter>
    );
}

beforeEach(() => getDocsFromServer.mockReset());

test('filters the correct operational status across both dates, and opens management with the list context', async () => {
    getDocsFromServer.mockResolvedValue({ docs: [
        stop('open', { customerName: 'Open Customer', operationStatus: 'Not Finished', serviceDate: new Date(2026, 9, 31) }),
        stop('started', { customerName: 'Started Customer', operationStatus: 'Scheduled', startTime: visitDate, serviceDate: visitDate }),
        stop('finished', { customerName: 'Finished Customer', operationStatus: 'Finished', serviceDate: visitDate }),
        stop('legacy-finished', { customerName: 'Legacy Completed', status: 'Completed', serviceDate: visitDate }),
        stop('end-time', { customerName: 'Ended Customer', operationStatus: 'Not Finished', endTime: visitDate, serviceDate: visitDate }),
        stop('skipped', { customerName: 'Skipped Customer', operationStatus: 'Skipped', endTime: visitDate, serviceDate: visitDate }),
        stop('canceled', { customerName: 'Canceled Customer', status: 'Cancelled', serviceDate: visitDate }),
    ] });
    renderServiceStops();

    await screen.findByText('Open Customer');
    expect(getDocsFromServer).toHaveBeenCalledWith({
        path: 'companies/company/serviceStops',
        constraints: [
            ['serviceDate', '>=', new Date(2026, 9, 31)],
            ['serviceDate', '<', new Date(2026, 10, 2)],
            ['orderBy', 'serviceDate'],
            ['limit', 500],
        ],
    });

    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'finished' } });
    expect(screen.getByText('Legacy Completed')).toBeInTheDocument();
    expect(screen.getByText('Ended Customer')).toBeInTheDocument();
    expect(screen.queryByText('Skipped Customer')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'unfinished' } });
    expect(screen.getByText('Started Customer')).toBeInTheDocument();
    expect(screen.getByText('In Progress')).toBeInTheDocument();
    for (const name of ['Finished Customer', 'Legacy Completed', 'Ended Customer', 'Skipped Customer', 'Canceled Customer']) {
        expect(screen.queryByText(name)).not.toBeInTheDocument();
    }
    expect(getDocsFromServer).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('link', { name: 'Manage Open Customer' }));
    expect(JSON.parse(screen.getByRole('status').textContent)).toEqual({
        serviceStopsReturn: {
            pathname: '/company/serviceStops',
            search: '?from=2026-10-31&to=2026-11-01&status=unfinished',
        },
        editServiceStop: true,
    });
});

test('validates and applies a new range without leaving the status filter behind', async () => {
    getDocsFromServer.mockResolvedValue({ docs: [] });
    renderServiceStops('/company/serviceStops?from=2026-10-31&to=2026-11-01&status=unfinished');
    await screen.findByText('No stops match these filters.');

    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-11-04' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply dates' }));
    expect(screen.getByRole('alert')).toHaveTextContent('The end date must be on or after the start date.');
    expect(getDocsFromServer).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByLabelText('End date'), { target: { value: '2026-11-04' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply dates' }));
    await screen.findByText('No stops match these filters.');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Status')).toHaveValue('unfinished');
    expect(getDocsFromServer.mock.calls[1][0].constraints.slice(0, 2)).toEqual([
        ['serviceDate', '>=', new Date(2026, 10, 4)],
        ['serviceDate', '<', new Date(2026, 10, 5)],
    ]);
});

test('loads all unfinished stops across Firestore batches and sorts legacy and current service stop types together', async () => {
    getDocsFromServer.mockResolvedValueOnce({ docs: [] });
    const closed = Array.from({ length: 499 }, (_, index) => stop(`closed-${index}`, { operationStatus: 'Finished' }));
    const zebra = stop('zebra', { customerName: 'Zebra Customer', type: 'Weekly Service', serviceDate: visitDate });
    getDocsFromServer.mockResolvedValueOnce({ docs: [...closed, zebra] });
    getDocsFromServer.mockResolvedValueOnce({ docs: [
        stop('alfa', { customerName: 'Alfa Customer', serviceStopTypeName: 'Inspection', status: 'Scheduled', serviceDate: new Date(2027, 0, 2) }),
        stop('undated', { customerName: 'Undated Customer', address: null }),
        stop('skipped', { customerName: 'Skipped Customer', skippedAt: visitDate }),
    ] });
    renderServiceStops();
    await screen.findByText('No stops match these filters.');
    fireEvent.click(screen.getByRole('link', { name: 'Unfinished Stops' }));
    expect(await screen.findByRole('heading', { name: 'Unfinished Stops' })).toBeInTheDocument();
    await screen.findByText('1–3 of 3 stops');
    expect(screen.queryByLabelText('Start date')).not.toBeInTheDocument();
    expect(getDocsFromServer.mock.calls[1][0].constraints).toEqual([['orderBy', '__name__'], ['limit', 500]]);
    expect(getDocsFromServer.mock.calls[2][0].constraints).toContainEqual(['startAfter', zebra]);
    expect(screen.queryByText('Skipped Customer')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'type' } });
    const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1);
    expect(rows.map((row) => within(row).getAllByRole('cell')[1].textContent)).toEqual([
        'Alfa Customer', 'Zebra Customer', 'Undated Customer',
    ]);
    expect(getDocsFromServer).toHaveBeenCalledTimes(3);
});

test('shows a failed query as an error and can retry the same list', async () => {
    getDocsFromServer.mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce({ docs: [] });
    renderServiceStops();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load service stops.');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('No stops match these filters.')).toBeInTheDocument();
});
