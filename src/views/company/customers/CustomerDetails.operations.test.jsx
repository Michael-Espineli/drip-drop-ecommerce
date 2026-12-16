import React, { act } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { getDocs, getDocsFromServer, onSnapshot, updateDoc, writeBatch } from 'firebase/firestore';
import Chart from 'react-apexcharts';
import { Context } from '../../../context/AuthContext';
import RecurringServiceStopList from '../recurringServiceStops/RecurringServiceStopList';
import CustomerDetails from './CustomerDetails';

jest.mock('../../../context/AuthContext', () => ({ Context: require('react').createContext() }));
jest.mock('../../../utils/config', () => ({ db: {}, functions: {}, storage: {} }));
let mockPermissions;
jest.mock('../../../hooks/useCompanyPermissions', () => () => ({
    can: (id) => mockPermissions.includes(id), requirePermission: (id) => mockPermissions.includes(id),
}));
jest.mock('../jobs/CreateJobFlowLauncher', () => () => null);
jest.mock('../partApprovals/PartApprovalCreateModal', () => () => null);
jest.mock('react-apexcharts', () => ({ __esModule: true, default: jest.fn(() => null) }));
jest.mock('firebase/functions', () => ({ getFunctions: () => ({}), httpsCallable: jest.fn() }));
jest.mock('firebase/firestore', () => {
    const db = {};
    const path = (_, ...segments) => segments.join('/');
    return {
        getFirestore: () => db,
        doc: path,
        collection: path,
        query: (reference, ...filters) => {
            if (/\/todo(Items|Boards)$/.test(reference)) return { reference, filters };
            const location = filters.find(filter => filter?.field === 'serviceLocationId')?.value;
            const body = filters.find(filter => filter?.field === 'bodyOfWaterId')?.value;
            if (body) return `${reference}?body=${body}`;
            return location ? `${reference}?location=${location}` : reference;
        },
        where: (field, operator, value) => ({ field, operator, value }),
        orderBy: jest.fn(),
        limit: jest.fn(),
        getDocs: jest.fn(),
        getDocsFromServer: jest.fn(),
        onSnapshot: jest.fn(),
        updateDoc: jest.fn(),
        serverTimestamp: () => 'server timestamp',
        writeBatch: jest.fn(),
    };
});

const record = (id, data) => ({ id, exists: () => true, data: () => data });

beforeEach(() => {
    mockPermissions = [];
    getDocs.mockReset().mockResolvedValue({ docs: [] });
    getDocsFromServer.mockReset().mockResolvedValue({ docs: [] });
    updateDoc.mockReset().mockResolvedValue(undefined);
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

const renderCustomerHistory = () => render(
    <MemoryRouter initialEntries={['/company/customers/details/customer/history']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Context.Provider value={{
            recentlySelectedCompany: 'company',
            user: { uid: 'worker' },
            companyUserAccess: { companyUserDocId: 'worker-doc' },
            featureFlagsLoaded: true,
            isFeatureEnabled: (id) => id === 'feature_flag_010',
        }}>
            <Routes>
                <Route path="/company/customers/details/:customerId/:tab" element={<CustomerDetails />} />
            </Routes>
        </Context.Provider>
    </MemoryRouter>
);

test('customer history shows accessible follow-ups linked to the current customer', async () => {
    mockPermissions = ['312'];
    const today = new Date();
    const customerLink = { type: 'customer', id: 'customer' };
    const scopedDocs = {
        'companies/company/todoBoards/memberCompanyUserDocIds': [record('dispatch', {})],
        'companies/company/todoItems/assignedToUserId': [
            record('office', { title: 'Office follow-up', status: 'done', createdAt: today, relatedEntity: customerLink }),
            record('unrelated', { title: 'Unrelated task', createdAt: today, relatedEntity: { type: 'customer', id: 'another-customer' } }),
            record('different-type', { title: 'Equipment task', createdAt: today, relatedEntity: { type: 'equipment', id: 'customer' } }),
        ],
        'companies/company/todoItems/boardId': [record('legacy', { title: 'Mobile follow-up', dateCreated: today, linkedCustomerId: 'customer' })],
    };
    getDocsFromServer.mockImplementation(async ({ reference, filters }) => ({ docs: scopedDocs[`${reference}/${filters[0].field}`] || [] }));

    renderCustomerHistory();

    const officeFollowUp = await screen.findByText('Office follow-up');
    expect(within(officeFollowUp.closest('li')).getByText('Finished Follow-Up')).toBeInTheDocument();
    expect(screen.getByText('Mobile follow-up')).toBeInTheDocument();
    expect(screen.queryByText('Unrelated task')).not.toBeInTheDocument();
    expect(screen.queryByText('Equipment task')).not.toBeInTheDocument();
    expect(getDocsFromServer).toHaveBeenCalledWith({ reference: 'companies/company/todoItems', filters: [
        { field: 'assignedToUserId', operator: 'in', value: ['worker', 'worker-doc'] },
    ] });
    expect(getDocsFromServer).toHaveBeenCalledWith({ reference: 'companies/company/todoItems', filters: [
        { field: 'boardId', operator: '==', value: 'dispatch' },
        { field: 'boardShared', operator: '==', value: true },
    ] });
    expect(getDocs).not.toHaveBeenCalledWith('companies/company/toDos');
});

test('customer history skips follow-up queries without To-Do List permission', async () => {
    renderCustomerHistory();

    expect(await screen.findByText(/no service, job, note/i)).toBeInTheDocument();
    expect(getDocsFromServer).not.toHaveBeenCalled();
    expect(getDocs).not.toHaveBeenCalledWith('companies/company/toDos');
});

test('customer history keeps readings and dosages for each body of water separate in charts and events', async () => {
    Chart.mockClear();
    const date = new Date();
    const reading = { templateId: 'ph', name: 'pH' };
    const dosage = { templateId: 'chlorine', name: 'Chlorine', UOM: 'oz' };
    const docs = {
        'companies/company/bodiesOfWater': [
            record('pool-a', { name: 'Pool' }),
            record('pool-b', { name: 'Pool' }),
            record('spa', { type: 'Spa' }),
        ],
        'companies/company/stopData': [
            record('mixed-stop-data', {
                date,
                bodyOfWaterId: 'pool-a',
                readings: [
                    { ...reading, amount: '7.2' },
                    { ...reading, amount: '7.6', bodyOfWaterId: 'pool-b' },
                    { ...reading, amount: '7.8', bodyOfWaterId: 'spa' },
                ],
                dosages: [
                    { ...dosage, amount: '2' },
                    { ...dosage, amount: '3', bodyOfWaterId: 'pool-b' },
                    { ...dosage, amount: '5', bodyOfWaterId: 'spa' },
                ],
            }),
            record('unassigned-stop-data', { date, dosages: [{ ...dosage, amount: '1' }] }),
        ],
    };
    getDocs.mockImplementation(async (reference) => ({ docs: docs[reference] || [] }));

    renderCustomerHistory();

    const scope = await screen.findByLabelText('History Scope');
    expect(screen.getByText('Pool (1) • 1 reading • 1 dosage')).toBeInTheDocument();
    expect(screen.getByText('Pool (2) • 1 reading • 1 dosage')).toBeInTheDocument();
    expect(screen.getByText('Spa • 1 reading • 1 dosage')).toBeInTheDocument();
    expect(screen.getByText(/Body of water not recorded • 0 readings/)).toBeInTheDocument();

    const chartProps = (id) => Chart.mock.calls
        .map(([props]) => props)
        .filter(({ options }) => options.chart.id === id)
        .at(-1);
    const chartValues = (id) => Object.fromEntries(chartProps(id).series
        .map(({ name, data }) => [name, data.map(({ y }) => y)]));
    expect(chartValues('customer-reading-trends')).toEqual({
        'Pool (1) · pH': [7.2], 'Pool (2) · pH': [7.6], 'Spa · pH': [7.8],
    });
    expect(chartValues('customer-dosage-activity')).toEqual({
        'Pool (1) · Chlorine (oz)': [2], 'Pool (2) · Chlorine (oz)': [3], 'Spa · Chlorine (oz)': [5],
        'Body of water not recorded · Chlorine (oz)': [1],
    });
    const { legend, tooltip } = chartProps('customer-reading-trends').options;
    expect(legend.formatter('Spa & Pool <East>')).toBe('Spa &amp; Pool &lt;East&gt;');
    expect(tooltip.y.title.formatter('Spa & Pool <East>')).toBe('Spa &amp; Pool &lt;East&gt;: ');

    fireEvent.change(scope, { target: { value: 'spa' } });
    expect(chartValues('customer-reading-trends')).toEqual({ 'Spa · pH': [7.8] });
    expect(chartValues('customer-dosage-activity')).toEqual({ 'Spa · Chlorine (oz)': [5] });

    fireEvent.click(screen.getByRole('button', { name: 'List' }));
    const rows = within(screen.getByRole('table')).getAllByRole('row');
    expect(rows).toHaveLength(2);
    expect(rows[1]).toHaveTextContent('Spa');
    expect(rows[1]).toHaveTextContent('pH: 7.8');
    expect(rows[1]).toHaveTextContent('Chlorine: 5 oz');
});

test('the customer page disables equipment linked only through a pool when the other choices are cleared', async () => {
    mockPermissions = ['14', '34', '44', '54', '64', '244', '404', '634'];
    const location = { ...record('home', { customerId: 'customer', active: true }), ref: { path: 'locations/home' } };
    const pool = { ...record('pool', { active: true }), ref: { path: 'bodiesOfWater/pool' } };
    const pump = { ...record('pump', { active: true }), ref: { path: 'equipment/pump' } };
    getDocs.mockImplementation(async reference => ({ docs: ({
        'companies/company/serviceLocations': [location],
        'companies/company/bodiesOfWater?location=home': [pool],
        'companies/company/equipment?body=pool': [pump],
    })[reference] || [] }));
    const batch = { update: jest.fn(), commit: jest.fn().mockResolvedValue(undefined) };
    writeBatch.mockReturnValue(batch);

    render(
        <MemoryRouter initialEntries={['/company/customers/details/customer/profile']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
            <Context.Provider value={{ recentlySelectedCompany: 'company', user: { uid: 'owner' } }}>
                <Routes>
                    <Route path="/company/customers/details/:customerId/:tab" element={<CustomerDetails />} />
                </Routes>
            </Context.Provider>
        </MemoryRouter>
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Make Inactive' }));
    const dialog = within(await screen.findByRole('dialog'));
    const equipment = dialog.getByRole('checkbox', { name: /disable equipment/i });
    dialog.getAllByRole('checkbox').filter(box => box !== equipment).forEach(box => fireEvent.click(box));
    expect(updateDoc).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole('button', { name: 'Make Inactive' }));

    await screen.findByRole('button', { name: 'Make Active' });
    expect(batch.update.mock.calls).toEqual([[pump.ref, { active: false, isActive: false }]]);
    expect(updateDoc.mock.calls).toEqual([['companies/company/customers/customer', { active: false, isActive: false }]]);
});

test('the customer detail note composer creates an Office note and linked to-do after confirmation', async () => {
    const batch = { set: jest.fn(), commit: jest.fn().mockResolvedValue(undefined) };
    writeBatch.mockReturnValue(batch);
    render(
        <MemoryRouter initialEntries={['/company/customers/details/customer/operations']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
            <Context.Provider value={{
                recentlySelectedCompany: 'company',
                user: { uid: 'creator', displayName: 'Office User' },
                featureFlagsLoaded: true,
                isFeatureEnabled: (id) => id === 'feature_flag_010',
                hasCompanyPermission: (id) => ['12', '310'].includes(id),
            }}>
                <Routes>
                    <Route path="/company/customers/details/:customerId/:tab" element={<CustomerDetails />} />
                </Routes>
            </Context.Provider>
        </MemoryRouter>
    );

    const noteField = await screen.findByPlaceholderText('Write a customer or pool note...');
    const addNoteAndTodo = screen.getByRole('button', { name: 'Add Office note and To do item' });
    fireEvent.change(noteField, { target: { value: 'Ask when the gate repair will be finished.' } });
    fireEvent.click(addNoteAndTodo);
    const dialog = within(await screen.findByRole('dialog', { name: 'Add Office Note and To-Do Item' }));
    await waitFor(() => expect(dialog.queryByRole('status')).not.toBeInTheDocument());
    expect(dialog.getByLabelText('Title')).toHaveValue('Follow up with Taylor Customer');
    expect(batch.commit).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole('button', { name: 'Save Office Note and To-Do' }));
    await waitFor(() => expect(noteField).toHaveValue(''));

    expect(batch.commit).toHaveBeenCalledTimes(1);
    const [[notePath, note], [todoPath, todo]] = batch.set.mock.calls;
    expect(notePath).toBe(`companies/company/customers/customer/notes/${note.id}`);
    expect(note).toMatchObject({ audience: 'office', note: 'Ask when the gate repair will be finished.' });
    expect(todoPath).toBe(`companies/company/todoItems/${todo.id}`);
    expect(todo).toMatchObject({ description: note.note, relatedEntity: { type: 'customer', id: 'customer', label: 'Taylor Customer' } });
});

test('the customer locations show saved surveys, live property changes, and readings scoped to the selected property', async () => {
    mockPermissions = ['240'];
    const locationRecords = [
        record('home', { nickName: 'Main Residence', customerId: 'customer', mainContact: { name: 'Site Contact' } }),
        record('guest', { nickName: 'Guest House', customerId: 'customer' }),
    ];
    const january = new Date('2025-01-05T12:00:00Z');
    const february = new Date('2025-02-05T12:00:00Z');
    const snapshot = (docs) => ({ docs });
    const recent = record('survey-new', {
        customerId: 'customer', internalId: 'SUR-2', type: 'Service Agreement Estimate', serviceDate: february,
        recommendedServiceAgreementPriceCents: 15000, recommendedServiceAgreementRateType: 'perMonth',
        photoUrls: [{ imageURL: 'https://example.invalid/visit.jpg', description: 'Visit overview' }],
        fieldSurvey: {
            routeStop: 'Route 12', photoChecklist: { 'Equipment Pad': 'Taken' }, photoNotes: 'Pad photographed',
            waters: { pool: { name: 'Survey Pool', sampleAt: february, readings: { freeChlorine: { reading: '0' }, pH: { reading: '7.5' } }, condition: '4 – Good' } },
            equipment: { pump: { name: 'Survey Pump', make: 'Pentair', audit: { condition: '3 – Fair' } } },
            findings: [{ id: 'repair', title: 'Check pool light', priority: 'Recommended', details: 'Inspect the light seal' }],
            followUp: { owner: 'Office Team', customerConversation: 'Follow up next week' },
        },
    });
    const older = record('survey-old', {
        customerId: 'customer', internalId: 'SUR-1', type: 'Startup', serviceDate: january,
        fieldSurvey: { routeStop: 'First Route' },
    });
    const records = {
        'serviceLocations': locationRecords,
        'serviceStops?location=home': [older, recent, record('regular', { customerId: 'customer', type: 'Route', serviceDate: february })],
        'serviceStops?location=guest': [record('wrong', { customerId: 'another-customer', fieldSurvey: { routeStop: 'Wrong customer' } })],
        'bodiesOfWater?location=home': [record('pool', { name: 'Main Pool', serviceLocationId: 'home', gallons: '12000', length: '34', fieldSurveyProfile: { kind: 'Pool' } })],
    };
    const listeners = new Map();
    const original = onSnapshot.getMockImplementation();
    onSnapshot.mockImplementation((reference, listener) => {
        const key = reference.split('/').at(-1);
        if (reference.includes('/customers/') || !reference.startsWith('companies/company/')) return original(reference, listener);
        listeners.set(key, listener);
        listener(snapshot(records[key] || []));
        return () => listeners.delete(key);
    });
    render(
        <MemoryRouter initialEntries={['/company/customers/details/customer/locations']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
            <Context.Provider value={{ recentlySelectedCompany: 'company' }}>
                <Routes>
                    <Route path="/company/customers/details/:customerId/:tab" element={<CustomerDetails />} />
                </Routes>
            </Context.Provider>
        </MemoryRouter>
    );

    expect(await screen.findByRole('link', { name: 'Open Survey Stop' })).toHaveAttribute('href', '/company/serviceStops/detail/survey-new');
    fireEvent.click(screen.getByText('Survey Details'));
    expect(screen.getByText('Route 12')).toBeInTheDocument();
    expect(screen.getByText('Free Chlorine (ppm)')).toBeInTheDocument();
    expect(screen.getByText('7.5')).toBeInTheDocument();
    expect(screen.getByText('Sample Date and Time')).toBeInTheDocument();
    expect(screen.getByText('Check pool light')).toBeInTheDocument();
    expect(screen.getByText('Survey Pump')).toBeInTheDocument();
    expect(screen.getByText('Follow up next week')).toBeInTheDocument();
    expect(screen.getByText('$150.00')).toBeInTheDocument();
    expect(screen.getByAltText('Visit overview')).toBeInTheDocument();
    expect(screen.getByText('34 ft')).toBeInTheDocument();
    expect(screen.getByText('Site Contact')).toBeInTheDocument();

    await act(async () => listeners.get('bodiesOfWater?location=home')(snapshot([
        record('pool', { name: 'Main Pool', serviceLocationId: 'home', length: '36' }),
    ])));
    expect(screen.getByText('36 ft')).toBeInTheDocument();
    await act(async () => listeners.get('serviceStops?location=home')(snapshot([
        older, record('survey-new', { ...recent.data(), fieldSurvey: { ...recent.data().fieldSurvey, photoNotes: 'Added another photo' } }),
    ])));
    expect(screen.getByText('Added another photo')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Survey Visit'), { target: { value: 'survey-old' } });
    await waitFor(() => expect(screen.getByRole('link', { name: 'Open Survey Stop' })).toHaveAttribute('href', '/company/serviceStops/detail/survey-old'));
    expect(screen.getByText('First Route')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Guest House/ }));
    expect(await screen.findByText('No initial survey for this location yet.')).toBeInTheDocument();
    expect(screen.queryByText('First Route')).not.toBeInTheDocument();
    expect(screen.queryByText('Wrong customer')).not.toBeInTheDocument();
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
