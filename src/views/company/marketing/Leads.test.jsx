import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { subDays } from 'date-fns';
import { Timestamp } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { Context } from '../../../context/AuthContext';
import Leads from './Leads';

let mockLeads;
let mockFollowUps;

jest.mock('../../../context/AuthContext', () => ({ Context: require('react').createContext({}) }));
jest.mock('../../../utils/config', () => ({ db: {}, functions: {} }));
jest.mock('firebase/functions', () => ({ httpsCallable: jest.fn() }));
jest.mock('../../../utils/leads/leadCancellation', () => ({
    previewLeadCancellationTargets: jest.fn(async () => ({ serviceStop: null, customer: null, agreement: null })),
}));
jest.mock('firebase/firestore', () => {
    const db = {};
    return {
        Timestamp: jest.requireActual('firebase/firestore').Timestamp,
        getFirestore: () => db,
        collection: (_, ...parts) => parts.join('/'),
        query: (path) => path,
        where: jest.fn(),
        onSnapshot: (path, callback) => {
            callback({ docs: path === 'homeownerServiceRequests' ? mockLeads : mockFollowUps });
            return () => {};
        },
    };
});

const now = new Date(2026, 10, 17, 12);
const cutoff = subDays(now, 30);
const lead = (homeownerName, status, dateCompleted, fields = {}) => ({
    id: homeownerName,
    data: () => ({ homeownerName, status, dateCompleted, createdAt: subDays(now, 90), ...fields }),
});

const EstimateScheduler = () => {
    const params = new URLSearchParams(useLocation().search);
    return <h1>Schedule estimate for {params.get('leadId')} at {params.get('serviceLocationId')}</h1>;
};

const openLeads = (permissions = []) => render(
    <MemoryRouter initialEntries={['/company/leads']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Context.Provider value={{ recentlySelectedCompany: 'company', companyRoleLoaded: true, hasCompanyPermission: (id) => permissions.includes(id) }}>
            <Routes>
                <Route path="/company/leads" element={<Leads />} />
                <Route path="/company/leads/:leadId" element={<h1>Lead Detail</h1>} />
                <Route path="/company/serviceStops/createNew" element={<EstimateScheduler />} />
            </Routes>
        </Context.Provider>
    </MemoryRouter>
);

const originalResizeObserver = global.ResizeObserver;
beforeAll(() => { global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }; });
afterAll(() => { global.ResizeObserver = originalResizeObserver; });

beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(now);
    httpsCallable.mockReset();
    mockFollowUps = [];
    mockLeads = [
        lead('Recently completed', 'Completed', Timestamp.fromDate(subDays(now, 2))),
        lead('At the cutoff', 'Completed', cutoff),
        lead('Past the cutoff', 'Completed', new Date(cutoff.getTime() - 1)),
        lead('Undated completion', 'Completed', null),
        lead('Long-pending lead', 'Pending'),
        lead('Long-cancelled lead', 'Cancelled', subDays(now, 90)),
    ];
});

test('filters open and completed sales follow-ups and excludes completed work from overdue', () => {
    mockLeads = [lead('Ready to call', 'Pending'), lead('Quote sent', 'In Progress'), lead('No plan', 'Pending')];
    mockFollowUps = [
        { id: 'Ready to call', data: () => ({ salesFollowUp: { nextAction: 'Call', nextContactAt: subDays(now, 1) } }) },
        { id: 'Quote sent', data: () => ({ salesFollowUp: { status: 'completed', nextAction: 'Send quote', nextContactAt: subDays(now, 1) } }) },
    ];
    openLeads();
    const filter = screen.getByRole('combobox', { name: 'Sales follow-up filter' });
    fireEvent.change(filter, { target: { value: 'open' } });
    expect(screen.getByText('Ready to call')).toBeInTheDocument();
    expect(screen.getByText('Open')).toBeInTheDocument();
    expect(screen.queryByText('No plan')).not.toBeInTheDocument();
    fireEvent.change(filter, { target: { value: 'completed' } });
    expect(within(screen.getByText('Quote sent').closest('tr')).getByText('Completed')).toBeInTheDocument();
    expect(screen.queryByText('Ready to call')).not.toBeInTheDocument();
    fireEvent.change(filter, { target: { value: 'overdue' } });
    expect(screen.getByText('Ready to call')).toBeInTheDocument();
    expect(screen.queryByText('Quote sent')).not.toBeInTheDocument();
});

afterEach(() => jest.useRealTimers());

test('links company configuration users to Lead Settings', () => {
    openLeads(['900']);
    expect(screen.getByRole('link', { name: 'Lead Settings' })).toHaveAttribute('href', '/company/leads/settings');
    expect(screen.queryByRole('button', { name: /^Actions for/ })).not.toBeInTheDocument();
});

test('counts and lists current completions by completion date, including under All statuses', () => {
    openLeads();
    expect(screen.queryByRole('link', { name: 'Lead Settings' })).not.toBeInTheDocument();
    const completedCard = screen.getByRole('button', { name: 'Show Completed (last 30 days) leads' });
    expect(within(completedCard).getByText('2')).toBeInTheDocument();

    fireEvent.click(completedCard);
    expect(screen.getByText('Recently completed')).toBeInTheDocument();
    expect(screen.getByText('At the cutoff')).toBeInTheDocument();
    expect(screen.queryByText('Past the cutoff')).not.toBeInTheDocument();
    expect(screen.queryByText('Undated completion')).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole('combobox', { name: 'Lead status' }), { target: { value: 'All' } });
    expect(screen.getByText('Long-pending lead')).toBeInTheDocument();
    expect(screen.getByText('Long-cancelled lead')).toBeInTheDocument();
    expect(screen.queryByText('Past the cutoff')).not.toBeInTheDocument();
});

test('expires a completion while the page is open', () => {
    openLeads();
    const completedCard = screen.getByRole('button', { name: 'Show Completed (last 30 days) leads' });
    fireEvent.click(completedCard);
    act(() => { jest.advanceTimersByTime(60_000); });
    expect(within(completedCard).getByText('1')).toBeInTheDocument();
    expect(screen.queryByText('At the cutoff')).not.toBeInTheDocument();
});

test('groups the four actions for an unlinked lead and opens cancellation without opening the row', async () => {
    mockLeads = [lead('Unlinked lead', 'Pending', undefined, { id: 'unlinked' })];
    openLeads(['612', '614', '242']);
    const actions = screen.getByRole('button', { name: 'Actions for Unlinked lead' });
    expect(screen.queryByRole('button', { name: 'Mark Cancelled' })).not.toBeInTheDocument();
    fireEvent.click(actions);
    const menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem')).toHaveLength(4);
    expect(within(menu).getByRole('menuitem', { name: 'Convert' })).toHaveAttribute('href', '/company/customers/create-from-lead/unlinked');
    expect(within(menu).getByRole('menuitem', { name: 'Schedule Estimate' })).toBeDisabled();
    expect(within(menu).getByRole('menuitem', { name: 'Send Service Agreement' })).toBeDisabled();

    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Mark Cancelled' }));
    expect(await screen.findByText('No linked service stop was found for this lead.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Cancel Lead' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Lead Detail' })).not.toBeInTheDocument();
});

test('takes a linked lead to estimate scheduling with its customer and location', async () => {
    mockLeads = [lead('Linked lead', 'Pending', undefined, { id: 'linked', companyCustomerId: 'customer', companyServiceLocationId: 'pool', serviceAgreementId: 'agreement' })];
    openLeads(['612', '242']);
    const actions = screen.getByRole('button', { name: 'Actions for Linked lead' });
    fireEvent.keyDown(actions, { key: 'ArrowDown' });
    const menu = await screen.findByRole('menu');
    expect(within(menu).queryByRole('menuitem', { name: 'Convert' })).not.toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: 'Mark Cancelled' })).not.toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: 'Send Service Agreement' })).toHaveAttribute('href', '/company/sales/agreements/agreement');
    const estimate = within(menu).getByRole('menuitem', { name: 'Schedule Estimate' });
    expect(estimate).toHaveAttribute('href', '/company/serviceStops/createNew?leadId=linked&category=serviceAgreementEstimate&customerId=customer&serviceLocationId=pool');
    fireEvent.click(estimate);
    expect(await screen.findByRole('heading', { name: 'Schedule estimate for linked at pool' })).toBeInTheDocument();
});

test('shows the scheduled day and technician or the unscheduled state for lead viewers', async () => {
    const scheduledAt = new Date(2026, 10, 19, 12).getTime();
    mockLeads = [lead('Booked lead', 'Pending', undefined, { id: 'booked' }), lead('Unbooked lead', 'Pending', undefined, { id: 'unbooked' })];
    const listAppointments = jest.fn(async () => ({ data: { appointments: [
        { leadId: 'booked', estimate: { scheduledAt, technicianName: 'Taylor', finished: true } },
        { leadId: 'unbooked', estimate: null },
    ] } }));
    httpsCallable.mockReturnValue(listAppointments);
    openLeads(['610']);

    expect(screen.getByRole('columnheader', { name: 'Initial Estimate' })).toBeInTheDocument();
    const booked = screen.getByRole('row', { name: /^Booked lead/ });
    expect(await within(booked).findByText('Taylor')).toBeInTheDocument();
    expect(within(booked).getByText(new Date(scheduledAt).toLocaleDateString())).toBeInTheDocument();
    expect(within(booked).getByText('Finished')).toBeInTheDocument();
    expect(within(screen.getByRole('row', { name: /^Unbooked lead/ })).getByText('Not scheduled')).toBeInTheDocument();
    expect(httpsCallable).toHaveBeenCalledWith(expect.anything(), 'listLeadInitialEstimates');
    expect(listAppointments).toHaveBeenCalledWith({ companyId: 'company', leadIds: ['booked', 'unbooked'] });
});
