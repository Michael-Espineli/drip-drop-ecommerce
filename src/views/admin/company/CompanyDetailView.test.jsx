import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { getDoc, getDocs } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import toast from 'react-hot-toast';
import { Context } from '../../../context/AuthContext';
import CompanyDetailView from './CompanyDetailView';

jest.mock('../../../context/AuthContext', () => ({ Context: require('react').createContext({}) }));
jest.mock('../../../utils/config', () => ({ db: {}, functions: {} }));
jest.mock('../../../utils/callableAuth', () => ({ getCallableAuthPayload: async () => ({ idToken: 'admin-token' }) }));
jest.mock('./CompanyBillingReset', () => () => null);
jest.mock('react-hot-toast', () => ({ success: jest.fn(), error: jest.fn() }));
jest.mock('date-fns/format', () => ({ format: jest.requireActual('date-fns').format }));
jest.mock('firebase/functions', () => ({ httpsCallable: jest.fn() }));
jest.mock('firebase/firestore', () => ({
    doc: (_, ...parts) => parts.join('/'),
    collection: (_, ...parts) => parts.join('/'),
    query: (path, ...constraints) => ({ path, constraints }),
    orderBy: (field, direction) => ({ orderBy: field, direction }),
    limit: count => ({ limit: count }),
    startAfter: record => ({ startAfter: record.id }),
    getDoc: jest.fn(),
    getDocs: jest.fn(),
}));

beforeEach(() => {
    getDocs.mockReset().mockResolvedValue({ docs: [] });
});

async function openProfile(firstNote = 'No admin notes yet.') {
    render(
        <MemoryRouter initialEntries={['/admin/company/detail/pool-co']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
            <Context.Provider value={{ user: { uid: 'admin' }, name: 'Admin User' }}>
                <Routes><Route path="/admin/company/detail/:companyId" element={<CompanyDetailView />} /></Routes>
            </Context.Provider>
        </MemoryRouter>,
    );
    await screen.findByText(firstNote);
}

test('company API access starts off and saves the selected value through Platform Admin', async () => {
    getDoc.mockResolvedValue({ id: 'pool-co', exists: () => true, data: () => ({ name: 'Pool Company' }) });
    const save = jest.fn(async ({ apiAccessEnabled }) => ({ data: { company: { apiAccessEnabled } } }));
    httpsCallable.mockImplementation((_, name) => name === 'setCompanyDeveloperApiAccess' ? save
        : async () => ({ data: { ready: true, connections: [] } }));
    await openProfile();

    const toggle = screen.getByRole('checkbox', { name: /API Access/ });
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle).toBeChecked());
    expect(save).toHaveBeenLastCalledWith({ companyId: 'pool-co', idToken: 'admin-token', apiAccessEnabled: true });
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle).not.toBeChecked());
    expect(save).toHaveBeenLastCalledWith({ companyId: 'pool-co', idToken: 'admin-token', apiAccessEnabled: false });
});

test('adds demo setup and history and confirms reset for the company on the admin page', async () => {
    getDoc.mockResolvedValue({ id: 'pool-co', exists: () => true, data: () => ({ name: 'Pool Company' }) });
    const manageDemo = jest.fn(async ({ action, days }) => ({ data: action === 'reset' ? { reset: true } : {
        customers: 75, technicians: 3, plannedRoutes: 15, days, historyWeekdays: 5,
    } }));
    httpsCallable.mockImplementation((_, name) => name === 'manageAdminCompanyDemoData' ? manageDemo
        : async () => ({ data: { ready: true, connections: [] } }));

    await openProfile();
    const demo = within(screen.getByRole('region', { name: 'Demo company data' }));
    fireEvent.click(demo.getByRole('button', { name: 'Add demo information' }));
    expect(await demo.findByText(/75 demo customers/)).toBeInTheDocument();
    expect(httpsCallable).toHaveBeenCalledWith(expect.anything(), 'manageAdminCompanyDemoData', { timeout: 540000 });
    expect(manageDemo).toHaveBeenLastCalledWith({ companyId: 'pool-co', action: 'setup' });
    expect(screen.getByRole('checkbox', { name: /Hide From Browse/ })).toBeChecked();

    fireEvent.change(demo.getByLabelText('Days of history to generate'), { target: { value: '91' } });
    fireEvent.click(demo.getByRole('button', { name: 'Add demo history' }));
    expect(demo.getByRole('alert')).toHaveTextContent('Choose a whole number of days from 1 to 90.');
    expect(manageDemo).toHaveBeenCalledTimes(1);
    fireEvent.change(demo.getByLabelText('Days of history to generate'), { target: { value: '7' } });
    fireEvent.click(demo.getByRole('button', { name: 'Add demo history' }));
    expect(await demo.findByText(/5 weekdays in the past 7 calendar days/)).toBeInTheDocument();
    expect(manageDemo).toHaveBeenLastCalledWith({ companyId: 'pool-co', action: 'history', days: 7 });

    fireEvent.click(demo.getByRole('button', { name: 'Reset demo company' }));
    expect(demo.getByText('Reset Pool Company to its starter settings?')).toBeInTheDocument();
    const confirmation = demo.getByLabelText('Type RESET pool-co to confirm');
    const reset = demo.getByRole('button', { name: 'Confirm company reset' });
    fireEvent.change(confirmation, { target: { value: 'RESET other-co' } });
    expect(reset).toBeDisabled();
    fireEvent.change(confirmation, { target: { value: 'RESET pool-co' } });
    expect(reset).toBeEnabled();
    fireEvent.click(reset);
    expect(await demo.findByText('Pool Company was reset to its starter settings.')).toBeInTheDocument();
    expect(manageDemo).toHaveBeenLastCalledWith({ companyId: 'pool-co', action: 'reset', confirmation: 'RESET pool-co' });
});

test('loads a saved company override and sends only the selected mode and required date', async () => {
    getDoc.mockResolvedValue({
        id: 'pool-co',
        exists: () => true,
        data: () => ({ name: 'Pool Company', customerLimitOverride: { mode: 'on' } }),
    });
    const save = jest.fn(async ({ customerLimitOverride }) => ({
        data: { company: { customerLimitOverride } },
    }));
    httpsCallable.mockReturnValue(save);

    await openProfile();

    const mode = await screen.findByLabelText('Customer Limit Override');
    const submit = screen.getByRole('button', { name: 'Save Customer Limit Override' });
    expect(mode).toHaveValue('on');
    expect(submit).toBeDisabled();

    fireEvent.change(mode, { target: { value: 'until' } });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Last day of override'), { target: { value: '2027-04-01' } });
    fireEvent.click(submit);
    await waitFor(() => expect(mode).toBeEnabled());
    expect(submit).toBeDisabled();
    expect(httpsCallable).toHaveBeenCalledWith(expect.anything(), 'updateCompanyAdminFlags');
    expect(save).toHaveBeenLastCalledWith({
        companyId: 'pool-co', idToken: 'admin-token', customerLimitOverride: { mode: 'until', throughDate: '2027-04-01' },
    });

    fireEvent.change(mode, { target: { value: 'off' } });
    expect(screen.queryByLabelText('Last day of override')).not.toBeInTheDocument();
    fireEvent.click(submit);
    await waitFor(() => expect(mode).toBeEnabled());
    expect(submit).toBeDisabled();
    expect(save).toHaveBeenLastCalledWith({ companyId: 'pool-co', idToken: 'admin-token', customerLimitOverride: { mode: 'off' } });
});

function makeActivity(label, day) {
    return { id: `${label}-${day}`, data: () => ({ description: `${label} ${day}`, date: new Date(2026, 9, day) }) };
}

test('groups the company controls and refreshes the five most recent admin notes after saving', async () => {
    getDoc.mockResolvedValue({
        id: 'pool-co',
        exists: () => true,
        data: () => ({ name: 'Pool Company', ownerName: 'Pool Owner', services: ['pool_cleaning'], needToVerify: true }),
    });
    const entries = Array.from({ length: 6 }, (_, index) => makeActivity('note', 6 - index));
    const noteQuery = {
        path: 'companies/pool-co/adminNotes',
        constraints: [{ orderBy: 'date', direction: 'desc' }, { limit: 5 }],
    };
    getDocs.mockImplementation(async ({ path, constraints }) => {
        if (!path.endsWith('adminNotes')) return { docs: [] };
        return { docs: constraints.some(constraint => constraint.startAfter) ? entries.slice(5) : entries.slice(0, 5) };
    });
    const update = jest.fn(async () => ({ data: { company: { hideFromBrowse: true } } }));
    const create = jest.fn(async () => {
        entries.unshift(makeActivity('note', 7));
        return { data: { status: 200 } };
    });
    const connections = jest.fn(async () => ({
        data: { ready: true, connections: [{ type: 'quickBooksEstimates', enabled: false }, { type: 'alphaReceipts', enabled: false }] },
    }));
    httpsCallable.mockImplementation((_, name) => ({
        manageCompanyEmailConnections: connections,
        updateCompanyAdminFlags: update,
        createCompanyAdminNotes: create,
    }[name]));

    await openProfile('note 6');
    expect(await screen.findByRole('heading', { name: 'Pool Company', level: 1 })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Companies' })).toHaveAttribute('href', '/admin/company');
    expect(within(screen.getByRole('region', { name: 'Company Overview' })).getByText('Pool Owner')).toBeInTheDocument();
    const settings = within(screen.getByRole('region', { name: 'Company Settings' }));
    fireEvent.click(settings.getByRole('checkbox', { name: /Hide From Browse/ }));
    await waitFor(() => expect(settings.getByRole('checkbox', { name: /Hide From Browse/ })).toBeChecked());
    expect(update).toHaveBeenCalledWith({ companyId: 'pool-co', hideFromBrowse: true, idToken: 'admin-token' });

    const external = within(screen.getByRole('region', { name: 'External Connections' }));
    fireEvent.click(settings.getByRole('link', { name: 'External Connections' }));
    expect(external.getByRole('heading', { name: 'External Connections' })).toHaveFocus();
    expect(await external.findByRole('checkbox', { name: 'Email QuickBooks Estimates' })).not.toBeChecked();
    expect(external.getByRole('checkbox', { name: 'Email Alpha Receipts' })).not.toBeChecked();
    expect(external.queryByRole('button', { name: /copy/i })).not.toBeInTheDocument();

    const notes = within(screen.getByRole('region', { name: 'Admin Notes' }));
    const activity = await notes.findByRole('list', { name: 'admin notes' });
    expect(getDocs).toHaveBeenCalledWith(noteQuery);
    expect(within(activity).getAllByRole('listitem')).toHaveLength(5);
    expect(within(activity).getAllByRole('listitem')[0]).toHaveTextContent('note 6');
    fireEvent.click(notes.getByRole('button', { name: 'Load older notes' }));
    expect(await within(activity).findByText('note 1')).toBeInTheDocument();
    fireEvent.change(notes.getByLabelText('Note'), { target: { value: 'Follow up with owner' } });
    fireEvent.change(notes.getByLabelText('Tag'), { target: { value: 'Follow-up' } });
    fireEvent.click(notes.getByRole('button', { name: 'Add Tag' }));
    fireEvent.click(notes.getByRole('checkbox', { name: 'Needs Resolution' }));
    fireEvent.click(notes.getByRole('button', { name: 'Submit Note' }));
    expect(await within(activity).findByText('note 7')).toBeInTheDocument();
    expect(notes.getByLabelText('Note')).toHaveValue('');
    expect(within(activity).getAllByRole('listitem')).toHaveLength(5);
    expect(getDocs).toHaveBeenLastCalledWith(noteQuery);
    expect(create).toHaveBeenCalledWith({ data: expect.objectContaining({
        companyId: 'pool-co', description: 'Follow up with owner', tags: ['Follow-up'], needsResolution: true, idToken: 'admin-token',
    }) });
});

test('preloads five history entries and opens a scrollable dialog with access to older entries', async () => {
    getDoc.mockResolvedValue({ id: 'pool-co', exists: () => true, data: () => ({ name: 'Pool Company' }) });
    httpsCallable.mockReturnValue(async () => ({ data: {} }));
    const firstPage = [6, 5, 4, 3, 2].map(day => makeActivity('history', day));
    const path = 'companies/pool-co/companyHistory';
    const initialQuery = { path, constraints: [{ orderBy: 'date', direction: 'desc' }, { limit: 5 }] };
    const olderQuery = { path, constraints: [{ orderBy: 'date', direction: 'desc' }, { startAfter: 'history-2' }, { limit: 5 }] };
    const fetchOlder = jest.fn()
        .mockRejectedValueOnce(new Error('Temporary error'))
        .mockResolvedValueOnce({ docs: [makeActivity('history', 1)] });
    getDocs.mockImplementation(async ({ path: queriedPath, constraints }) => {
        if (queriedPath !== path) return { docs: [] };
        return constraints.some(constraint => constraint.startAfter) ? fetchOlder() : { docs: firstPage };
    });

    await openProfile();
    const trigger = within(screen.getByRole('contentinfo')).getByRole('button', { name: 'Company History' });
    expect(getDocs).toHaveBeenCalledWith(initialQuery);
    expect(screen.queryByText('history 6')).not.toBeInTheDocument();
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = within(await screen.findByRole('dialog', { name: 'Company History' }));
    const scroller = dialog.getByRole('group', { name: 'History entries' });
    expect(scroller).toHaveClass('overflow-y-auto');
    const list = await within(scroller).findByRole('list', { name: 'company history' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(5);
    expect(within(list).getAllByRole('listitem')[0]).toHaveTextContent('history 6');
    fireEvent.click(dialog.getByRole('button', { name: 'Load older history' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('Could not load company history.');
    expect(within(list).getAllByRole('listitem')).toHaveLength(5);
    fireEvent.click(dialog.getByRole('button', { name: 'Try again' }));
    expect(await within(list).findByText('history 1')).toBeInTheDocument();
    expect(getDocs).toHaveBeenLastCalledWith(olderQuery);
    expect(dialog.queryByRole('button', { name: 'Load older history' })).not.toBeInTheDocument();

    fireEvent.click(dialog.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(trigger).toHaveFocus());
});

test('copies the complete forwarding address for each enabled email connection', async () => {
    const estimateAddress = 'estimates-test-address@example.test';
    const receiptAddress = 'receipts-test-address@example.test';
    getDoc.mockResolvedValue({ id: 'pool-co', exists: () => true, data: () => ({ name: 'Pool Company' }) });
    httpsCallable.mockImplementation((_, name) => name === 'manageCompanyEmailConnections'
        ? async () => ({
            data: { ready: true, connections: [
                { type: 'quickBooksEstimates', enabled: true, address: estimateAddress },
                { type: 'alphaReceipts', enabled: true, address: receiptAddress },
            ] },
        })
        : undefined);

    const writeText = jest.fn().mockResolvedValue(undefined);
    const previousClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    try {
        await openProfile();
        const copyEstimate = await screen.findByRole('button', { name: 'Copy Email QuickBooks Estimates forwarding address' });
        const copyReceipt = screen.getByRole('button', { name: 'Copy Email Alpha Receipts forwarding address' });
        fireEvent.click(copyEstimate);
        fireEvent.click(copyReceipt);
        expect(writeText.mock.calls).toEqual([[estimateAddress], [receiptAddress]]);
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Forwarding address copied.'));
    } finally {
        if (previousClipboard) Object.defineProperty(navigator, 'clipboard', previousClipboard);
        else delete navigator.clipboard;
    }
});

test('selects company delivery separately from each workflow and stages Gmail authorization', async () => {
    getDoc.mockResolvedValue({ id: 'pool-co', exists: () => true, data: () => ({ name: 'Pool Company' }) });
    const connections = jest.fn(async ({ method }) => ({
        data: {
            ready: true, gmailAvailable: true, deliveryMethod: method || 'off',
            connections: [
                { type: 'quickBooksEstimates', enabled: false },
                { type: 'alphaReceipts', enabled: false },
                { type: 'murdockHqLeads', enabled: false },
            ],
        },
    }));
    httpsCallable.mockImplementation((_, name) => name === 'manageCompanyEmailConnections' ? connections : undefined);

    await openProfile();
    const off = await screen.findByRole('radio', { name: 'Off' });
    const forwarding = screen.getByRole('radio', { name: 'Email forwarding' });
    const gmail = screen.getByRole('radio', { name: 'Connect Gmail' });
    const rows = within(screen.getByRole('list', { name: 'Email workflows' })).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    const estimate = within(rows[0]).getByRole('checkbox', { name: 'Email QuickBooks Estimates' });
    const receipts = within(rows[1]).getByRole('checkbox', { name: 'Email Alpha Receipts' });
    const hqLeads = within(rows[2]).getByRole('checkbox', { name: 'Murdock HQ Leads' });
    expect(off).toBeChecked();
    expect(estimate).toBeDisabled();
    expect(receipts).toBeDisabled();
    expect(hqLeads).toBeDisabled();

    fireEvent.click(forwarding);
    await waitFor(() => expect(forwarding).toBeChecked());
    expect(connections).toHaveBeenLastCalledWith({ companyId: 'pool-co', action: 'setDelivery', method: 'forwarding' });
    expect(estimate).toBeEnabled();
    expect(receipts).toBeEnabled();
    expect(hqLeads).toBeEnabled();
    expect(estimate).not.toBeChecked();
    expect(receipts).not.toBeChecked();
    expect(hqLeads).not.toBeChecked();

    fireEvent.click(gmail);
    expect(screen.getByRole('button', { name: 'Authorize Gmail' })).toBeInTheDocument();
    expect(connections).toHaveBeenCalledTimes(2);
});

test('a connected Gmail domain can open the account switcher', async () => {
    getDoc.mockResolvedValue({ id: 'pool-co', exists: () => true, data: () => ({ name: 'Pool Company' }) });
    httpsCallable.mockImplementation((_, name) => name === 'manageCompanyEmailConnections'
        ? async () => ({
            data: {
                deliveryMethod: 'gmail',
                gmailAvailable: true,
                gmailDomain: '@poolcompany.example',
                gmail: { email: 'service@poolcompany.example', status: 'connected' },
                connections: [],
            },
        })
        : undefined);

    openProfile();
    expect(await screen.findByRole('button', { name: 'Change Gmail account' })).toBeEnabled();
    expect(screen.getByText('service@poolcompany.example')).toBeInTheDocument();
});
