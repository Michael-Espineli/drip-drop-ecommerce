import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { getDocs } from 'firebase/firestore';
import { Context } from '../../../context/AuthContext';
import { moveRouteStops } from '../../../utils/routeMoves';
import RouteDashboard from './RouteDashboard';

jest.mock('../../../context/AuthContext', () => ({ Context: require('react').createContext() }));
jest.mock('../../../utils/config', () => ({ db: {}, functions: {} }));
jest.mock('../../components/AddressAutocomplete', () => () => null);
jest.mock('../../../utils/vendors', () => ({ fetchCompanyVendors: async () => [] }));
jest.mock('../../../utils/routeMoves', () => ({ moveRouteStops: jest.fn() }));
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

const mockBoardMap = (computeRoutes, { extraStops = [], technicians = [] } = {}) => {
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
    const otherStops = extraStops.map(({ id, ...details }) => ({
        id,
        data: () => ({ serviceDate: new Date(2026, 10, 2, 12), ...details }),
    }));
    getDocs.mockImplementation(async ({ path }) => {
        if (path?.endsWith('/serviceStops')) return { docs: [...stops, ...otherStops] };
        if (path?.endsWith('/activeRoutes')) return { docs: [route] };
        if (path?.endsWith('/companyUsers')) return { docs: technicians.map(tech => ({ id: tech.userId, data: () => tech })) };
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
    moveRouteStops.mockReset().mockResolvedValue(undefined);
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

test('View Stops opens one route stop list above the map and supports editing the route order there', async () => {
    mockBoardMap(jest.fn().mockResolvedValue({ routes: [] }));
    await openBoard();

    const workload = screen.getByRole('region', { name: 'Daily Routes & Technicians' });
    const activity = screen.getByRole('region', { name: 'Map & Activity' });
    expect(workload.nextElementSibling).toBe(activity);
    expect(within(activity).queryByRole('region', { name: 'Route Stops' })).not.toBeInTheDocument();

    await click(within(workload).getByRole('button', { name: 'View Stops' }));

    const stops = within(activity).getByRole('region', { name: 'Route Stops' });
    expect(stops.compareDocumentPosition(activity.querySelector('.daily-route-map')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(stops).getByRole('heading', { name: 'Route Stops' })).toHaveFocus();
    expect(screen.getAllByRole('button', { name: 'Select Customer 1 for move' })).toHaveLength(1);
    expect(screen.queryByText('Active Route Detail')).not.toBeInTheDocument();

    await click(within(stops).getByRole('button', { name: 'Edit Order' }));
    await click(within(stops).getByRole('button', { name: 'Move Customer 2 up' }));
    expect(within(stops).getAllByRole('listitem')[0]).toHaveTextContent('Customer 2');
    expect(within(stops).getByRole('button', { name: 'Save Today' })).toBeEnabled();
    await click(within(stops).getByRole('button', { name: 'Cancel Order Edit' }));
    expect(within(stops).getAllByRole('listitem')[0]).toHaveTextContent('Customer 1');

    await click(within(activity).getByRole('button', { name: 'Hide Map' }));
    expect(stops).toBeInTheDocument();
    expect(within(activity).getByRole('button', { name: 'Show Map' })).toBeInTheDocument();
});

test('day and route selections share one list and one move form above the map', async () => {
    mockBoardMap(jest.fn().mockResolvedValue({ routes: [] }), {
        extraStops: [
            { id: 'unassigned', customerName: 'Unassigned Customer' },
            { id: 'finished', customerName: 'Finished Customer', startTime: new Date(2026, 10, 2, 8), endTime: new Date(2026, 10, 2, 9) },
        ],
        technicians: [{ userId: 'destination', userName: 'Destination Technician' }],
    });
    await openBoard();

    const workload = screen.getByRole('region', { name: 'Daily Routes & Technicians' });
    const activity = screen.getByRole('region', { name: 'Map & Activity' });
    const dayStops = within(activity).getByRole('region', { name: 'Service Stops' });
    await click(within(dayStops).getByRole('button', { name: 'View All Stops' }));
    expect(within(dayStops).getByRole('button', { name: 'Select Finished Customer for move' })).toBeDisabled();
    await click(within(dayStops).getByRole('button', { name: 'Select Unassigned Customer for move' }));
    await click(within(workload).getByRole('button', { name: 'Select Open Stops' }));

    const routeStops = within(activity).getByRole('region', { name: 'Route Stops' });
    expect(within(routeStops).getByRole('heading', { name: 'Route Stops' })).toHaveFocus();
    expect(within(routeStops).getByRole('status')).toHaveTextContent('4 selected');
    await click(within(routeStops).getByRole('button', { name: 'Selected Only' }));
    const selected = within(routeStops).getByRole('list', { name: 'Selected stops' });
    expect(within(selected).getAllByRole('listitem')).toHaveLength(4);
    expect(within(selected).getByRole('button', { name: /^Unassigned Customer\b/ })).toBeInTheDocument();

    await click(screen.getByRole('button', { name: 'Move Stops' }));
    const form = screen.getByRole('group', { name: 'Move destination' });
    expect(routeStops).toContainElement(form);
    expect(form.compareDocumentPosition(activity.querySelector('.daily-route-map')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(form).getByRole('textbox', { name: 'Destination Date' })).toBeInTheDocument();
    await click(within(form).getByRole('button', { name: 'Permanent' }));
    expect(within(form).getByRole('combobox', { name: 'Recurring Day' })).toBeInTheDocument();
    await click(within(form).getByRole('button', { name: 'One Time' }));
    fireEvent.change(within(form).getByRole('combobox', { name: 'Technician' }), { target: { value: 'destination' } });
    await click(within(form).getByRole('button', { name: 'Move Selected Stops' }));

    expect(moveRouteStops).toHaveBeenCalledTimes(1);
    const [move] = moveRouteStops.mock.calls[0];
    expect(move.techId).toBe('destination');
    expect(move.stops.map(stop => stop.id).sort()).toEqual(['stop-0', 'stop-1', 'stop-2', 'unassigned']);
    expect(screen.queryByRole('group', { name: 'Move destination' })).not.toBeInTheDocument();
});
