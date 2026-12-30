import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { getDocs } from 'firebase/firestore';
import { Context } from '../../../context/AuthContext';
import RouteDashboard from './RouteDashboard';

jest.mock('../../../context/AuthContext', () => ({ Context: require('react').createContext() }));
jest.mock('../../../utils/config', () => ({ db: {}, functions: {} }));
jest.mock('../../components/AddressAutocomplete', () => () => null);
jest.mock('../../../utils/vendors', () => ({ fetchCompanyVendors: async () => [] }));
jest.mock('firebase/functions', () => ({ httpsCallable: jest.fn() }));
jest.mock('firebase/firestore', () => ({
    collection: (_db, ...parts) => parts.join('/'),
    query: (path, ...constraints) => ({ path, constraints }),
    where: (field, operator, value) => ({ field, operator, value }),
    orderBy: jest.fn(),
    getDocs: jest.fn(),
    getDoc: jest.fn(),
    onSnapshot: () => () => {},
    doc: jest.fn(),
    updateDoc: jest.fn(),
    setDoc: jest.fn(),
    writeBatch: jest.fn(),
    Timestamp: { fromDate: (date) => date },
}));

const dateKey = (date) => [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');

const expectStopRangeLoaded = (start, end) => {
    expect(getDocs.mock.calls.some(([request]) => (
        request.path?.endsWith('/serviceStops')
        && request.constraints.some(({ field, operator, value }) => field === 'serviceDate' && operator === '>=' && dateKey(value) === start)
        && request.constraints.some(({ field, operator, value }) => field === 'serviceDate' && operator === '<=' && dateKey(value) === end)
    ))).toBe(true);
};

const openBoard = async () => {
    await act(async () => {
        render(
            <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
                <Context.Provider value={{ recentlySelectedCompany: 'company-1' }}>
                    <RouteDashboard />
                </Context.Provider>
            </MemoryRouter>
        );
    });
};

const click = async (element) => {
    await act(async () => { fireEvent.click(element); });
};

const mapPositions = [
    { lat: 33.79, lng: -118.21 },
    { lat: 33.80, lng: -118.19 },
    { lat: 33.81, lng: -118.18 },
];

const mockBoardMap = (computeRoutes) => {
    const stops = mapPositions.map(({ lat, lng }, index) => ({
        id: `stop-${index}`,
        data: () => ({
            address: { latitude: lat, longitude: lng },
            customerName: `Customer ${index + 1}`,
            serviceDate: new Date(2026, 10, 2, 12),
            techId: 'tech-1',
        }),
    }));
    const route = {
        id: 'route-1',
        data: () => ({ techId: 'tech-1', techName: 'Test Technician', serviceStopsIds: stops.map(stop => stop.id) }),
    };
    getDocs.mockImplementation(async ({ path }) => {
        if (path?.endsWith('/serviceStops')) return { docs: stops };
        if (path?.endsWith('/activeRoutes')) return { docs: [route] };
        return { docs: [] };
    });

    const map = { fitBounds: jest.fn(), setCenter: jest.fn() };
    const infoWindow = { setContent: jest.fn(), open: jest.fn(), close: jest.fn() };
    const markers = [];
    const AdvancedMarkerElement = jest.fn(options => {
        const marker = Object.assign(document.createElement('div'), options);
        markers.push(marker);
        return marker;
    });
    const Polyline = jest.fn(() => ({ setMap: jest.fn() }));
    window.google = {
        maps: {
            Map: jest.fn(() => map),
            LatLngBounds: jest.fn(() => ({ extend: jest.fn(), isEmpty: () => false })),
            InfoWindow: jest.fn(() => infoWindow),
            OverlayView: class {},
            Polyline,
            importLibrary: jest.fn(async library => library === 'marker' ? { AdvancedMarkerElement } : { Route: { computeRoutes } }),
        },
    };
    return { map, markers, infoWindow, Polyline };
};

beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(2026, 10, 2, 12));
    getDocs.mockReset().mockResolvedValue({ docs: [] });
});

afterEach(() => {
    delete window.google;
    jest.useRealTimers();
});

test('the daily summary precedes the route week and the service date sits between the week arrows', async () => {
    await openBoard();

    const week = screen.getByRole('region', { name: 'Route week' });
    expect(screen.getByText('Daily Route Pulse').compareDocumentPosition(week) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText('Follow-up Queue').compareDocumentPosition(week) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const navigation = within(week).getByRole('group', { name: 'Week navigation' });
    const date = within(navigation).getByRole('textbox', { name: 'Service date' });
    const previous = within(navigation).getByRole('button', { name: 'Previous week' });
    const next = within(navigation).getByRole('button', { name: 'Next week' });
    expect(previous.nextElementSibling).toContainElement(date);
    expect(next.previousElementSibling).toContainElement(date);
});

test('previous weeks retain the selected weekday and load historical daily and weekly stops', async () => {
    await openBoard();
    const previous = screen.getByRole('button', { name: 'Previous week' });
    expect(previous).toBeEnabled();

    await click(previous);
    expect(screen.getByDisplayValue('10/26/2026')).toBeInTheDocument();
    expectStopRangeLoaded('2026-10-26', '2026-10-26');
    expectStopRangeLoaded('2026-10-25', '2026-10-31');

    await click(screen.getByRole('button', { name: /Friday Oct 30/ }));
    expect(screen.getByDisplayValue('10/30/2026')).toBeInTheDocument();
    await click(previous);
    expect(screen.getByDisplayValue('10/23/2026')).toBeInTheDocument();
    expectStopRangeLoaded('2026-10-23', '2026-10-23');
    expectStopRangeLoaded('2026-10-18', '2026-10-24');

    await click(screen.getByRole('button', { name: 'Today', exact: true }));
    expect(screen.getByDisplayValue('11/02/2026')).toBeInTheDocument();
    expect(previous).toBeEnabled();
});

test('the calendar allows selecting a date in the previous week', async () => {
    await openBoard();
    await click(screen.getByDisplayValue('11/02/2026'));
    await click(screen.getByRole('button', { name: 'Previous Month' }));
    const historicalDay = screen.getByRole('option', { name: /Choose Friday, October 30th, 2026/ });
    expect(historicalDay).toHaveAttribute('aria-disabled', 'false');
    await click(historicalDay);

    expect(screen.getByDisplayValue('10/30/2026')).toBeInTheDocument();
    expectStopRangeLoaded('2026-10-30', '2026-10-30');
    expectStopRangeLoaded('2026-10-25', '2026-10-31');
});

test('future navigation still stops after three weeks and can return to earlier weeks', async () => {
    await openBoard();
    const next = screen.getByRole('button', { name: 'Next week' });
    for (let week = 0; week < 3; week += 1) await click(next);

    expect(screen.getByDisplayValue('11/23/2026')).toBeInTheDocument();
    expect(next).toBeDisabled();
    await click(screen.getByDisplayValue('11/23/2026'));
    expect(screen.getByRole('option', { name: /Choose Saturday, November 28th, 2026/ })).toHaveAttribute('aria-disabled', 'false');
    expect(screen.getByRole('option', { name: /Not available Sunday, November 29th, 2026/ })).toHaveAttribute('aria-disabled', 'true');
    await click(screen.getByRole('option', { name: /Choose Saturday, November 28th, 2026/ }));

    await click(screen.getByRole('button', { name: 'Previous week' }));
    expect(screen.getByDisplayValue('11/21/2026')).toBeInTheDocument();
    expect(next).toBeEnabled();
});

test('the map requests roads in stop order and opens details from advanced markers', async () => {
    const streetPolyline = { setMap: jest.fn() };
    const computeRoutes = jest.fn().mockResolvedValue({ routes: [{ createPolylines: () => [streetPolyline] }] });
    const { map, markers, infoWindow, Polyline } = mockBoardMap(computeRoutes);
    await openBoard();

    expect(computeRoutes).toHaveBeenCalledWith({
        origin: mapPositions[0],
        destination: mapPositions[2],
        intermediates: [{ location: mapPositions[1] }],
        travelMode: 'DRIVING',
        fields: ['path'],
    });
    expect(streetPolyline.setMap).toHaveBeenLastCalledWith(map);
    expect(Polyline).not.toHaveBeenCalled();
    expect(markers.map(marker => marker.textContent)).toEqual(['TT-1', 'TT-2', 'TT-3']);
    fireEvent(markers[0], new Event('gmp-click'));
    expect(infoWindow.setContent).toHaveBeenCalledWith(expect.stringContaining('Customer 1'));
    expect(infoWindow.open).toHaveBeenCalledWith({ map, anchor: markers[0] });

    await click(screen.getByRole('button', { name: 'Hide Map' }));
    expect(streetPolyline.setMap).toHaveBeenLastCalledWith(null);
    expect(markers.every(marker => marker.map === null)).toBe(true);
});

test('a denied Routes API request still shows the stop markers and a straight-line path', async () => {
    const computeRoutes = jest.fn().mockRejectedValue(new Error('REQUEST_DENIED'));
    const { map, markers, Polyline } = mockBoardMap(computeRoutes);
    await openBoard();

    expect(Polyline).toHaveBeenCalledWith(expect.objectContaining({ path: mapPositions, geodesic: true, map }));
    expect(markers).toHaveLength(3);
});

test('View Stops opens and focuses the route stop list directly below the map', async () => {
    mockBoardMap(jest.fn().mockResolvedValue({ routes: [] }));
    await openBoard();

    const workload = screen.getByRole('region', { name: 'Daily Routes & Technicians' });
    const activity = screen.getByRole('region', { name: 'Map & Activity' });
    expect(workload.nextElementSibling).toBe(activity);
    expect(within(activity).queryByRole('region', { name: 'Route Stops' })).not.toBeInTheDocument();

    await click(within(workload).getByRole('button', { name: 'View Stops' }));

    const stops = within(activity).getByRole('region', { name: 'Route Stops' });
    expect(stops.previousElementSibling).toHaveClass('daily-route-map');
    expect(within(stops).getByRole('heading', { name: 'Route Stops' })).toHaveFocus();
    expect(within(stops).getByRole('button', { name: /^Customer 1\b/ })).toBeInTheDocument();

    await click(within(activity).getByRole('button', { name: 'Hide Map' }));
    expect(stops).toBeInTheDocument();
    expect(within(activity).getByRole('button', { name: 'Show Map' })).toBeInTheDocument();
});
