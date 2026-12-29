import React, { act } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { getDoc, getDocs } from 'firebase/firestore';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { Context } from '../../../context/AuthContext';
import LeadDetail from './LeadDetail';

jest.mock('../../../context/AuthContext', () => ({ Context: require('react').createContext({}) }));
jest.mock('../../../utils/config', () => ({ db: {}, functions: {} }));
jest.mock('./LeadFollowUp', () => () => null);
jest.mock('firebase/firestore', () => {
    const db = {};
    const path = (_, ...parts) => parts.join('/');
    return {
        getFirestore: () => db,
        doc: path,
        collection: path,
        getDoc: jest.fn(),
        getDocs: jest.fn(),
        query: collectionPath => collectionPath,
        where: jest.fn(),
    };
});

const originalResizeObserver = global.ResizeObserver;
beforeAll(() => {
    global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
});
afterAll(() => { global.ResizeObserver = originalResizeObserver; });

const ScheduledEstimate = () => {
    const { search, state } = useLocation();
    return <p>Schedule estimate for {state.leadContext.id} at {new URLSearchParams(search).get('serviceLocationId')}</p>;
};

const NewAgreement = () => {
    const { search } = useLocation();
    const params = new URLSearchParams(search);
    return <p>Create agreement for {params.get('leadId')} for {params.get('customerId')} at {params.get('serviceLocationId')}</p>;
};

const NewJob = () => {
    const { state } = useLocation();
    return <p>Create job for {state.leadContext.id} for {state.leadContext.customerId} at {state.leadContext.serviceLocationId}</p>;
};

const openLead = (permissions, lead = {}, agreement, relatedDocs = {}) => {
    const docs = {
        'homeownerServiceRequests/lead': { companyId: 'company', status: 'Pending', ...lead },
        'salesAgreements/agreement': agreement,
        ...relatedDocs,
    };
    getDoc.mockImplementation(async path => ({
        id: path.split('/').pop(),
        exists: () => Boolean(docs[path]),
        data: () => docs[path],
    }));
    return render(
        <MemoryRouter initialEntries={['/company/leads/lead']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
            <Context.Provider value={{ recentlySelectedCompany: 'company', companyRoleLoaded: true, hasCompanyPermission: id => permissions.includes(id) }}>
                <Routes>
                    <Route path="/company/leads/:leadId" element={<LeadDetail />} />
                    <Route path="/company/serviceStops/createNew" element={<ScheduledEstimate />} />
                    <Route path="/company/sales/agreements/new" element={<NewAgreement />} />
                    <Route path="/company/jobs/createNew/:customerId/:locationId" element={<NewJob />} />
                </Routes>
            </Context.Provider>
        </MemoryRouter>
    );
};

beforeEach(() => {
    getDocs.mockImplementation(async () => ({ docs: [], empty: true }));
});

test('opens cancellation when a lead has no linked service stop, customer, or agreement', async () => {
    openLead(['614', '246', '14', '400']);
    const stages = await screen.findByRole('group', { name: 'Lead Stage' });
    fireEvent.click(within(stages).getByRole('button', { name: 'Cancelled' }));

    expect(await screen.findByText('No linked service stop was found for this lead.')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Delete corresponding service stop/ })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: /Make linked customer inactive/ })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: /Reject linked service agreement/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel Lead' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Keep Lead' }));
    expect(screen.queryByRole('heading', { name: 'Cancel Lead' })).not.toBeInTheDocument();
    expect(within(stages).getByRole('button', { name: 'Pending', pressed: true })).toBeInTheDocument();
});

test('opens lead actions from the keyboard and carries the lead into estimate scheduling', async () => {
    openLead(['614', '22', '242', '432'], { companyCustomerId: 'customer', companyServiceLocationId: 'pool' });
    const trigger = await screen.findByRole('button', { name: 'Actions' });
    expect(within(screen.getByRole('region', { name: 'Linked Work' })).getByRole('button', { name: 'Schedule Estimate' })).toBeEnabled();

    act(() => trigger.focus());
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: 'Edit Lead' })).toHaveAttribute('href', '/company/leads/lead/edit');
    expect(within(menu).getByRole('menuitem', { name: 'Create Job' })).toBeEnabled();
    expect(within(menu).getByRole('menuitem', { name: 'Create Service Agreement' })).toBeEnabled();

    fireEvent.keyDown(menu, { key: 'Escape' });
    await waitFor(() => expect(menu).not.toBeInTheDocument());
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Schedule Estimate' }));
    expect(await screen.findByText('Schedule estimate for lead at pool')).toBeInTheDocument();
});

test('only offers conversion for an unlinked lead when the user has permission', async () => {
    const { unmount } = openLead([]);
    await screen.findByRole('heading', { name: 'Lead Detail' });
    expect(screen.queryByRole('button', { name: 'Actions' })).not.toBeInTheDocument();
    unmount();

    openLead(['612', '22', '242']);
    const linkedWork = await screen.findByRole('region', { name: 'Linked Work' });
    expect(within(linkedWork).getByRole('link', { name: 'Convert Lead to Customer' })).toHaveAttribute('href', '/company/customers/create-from-lead/lead');
    expect(within(linkedWork).queryByRole('button', { name: 'Schedule Estimate' })).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Actions' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem')).toHaveLength(1);
    expect(within(menu).getByRole('menuitem', { name: 'Convert Lead to Customer' })).toHaveAttribute('href', '/company/customers/create-from-lead/lead');
});

const leadWithAgreement = { companyCustomerId: 'customer', serviceAgreementId: 'agreement' };
const draftAgreement = { companyId: 'company', status: 'draft', title: 'Weekly service', terms: 'Service terms', lineItems: [{}] };

test.each([
    ['Schedule Estimate', 'Schedule estimate for lead at pool'],
    ['Create Service Agreement', 'Create agreement for lead for customer at pool'],
    ['Create Job', 'Create job for lead for customer at pool'],
])('takes the %s button in Linked Work to the prefilled creation flow', async (label, destination) => {
    openLead(['20', '22', '240', '242', '430', '432'], { companyCustomerId: 'customer', companyServiceLocationId: 'pool' });
    const linkedWork = within(await screen.findByRole('region', { name: 'Linked Work' }));
    expect(linkedWork.getAllByRole('heading', { level: 4 }).map(heading => heading.textContent))
        .toEqual(['Estimate', 'Service Agreement', 'Job']);
    fireEvent.click(linkedWork.getByRole('button', { name: label }));
    expect(await screen.findByText(destination)).toBeInTheDocument();
});

test('links straight to the estimate, visit, agreement and all linked jobs from the panel', async () => {
    openLead(['20', '240', '430'], {
        ...leadWithAgreement,
        estimateId: 'estimate',
        initialEstimateServiceStopId: 'visit',
        jobIds: ['job-first', 'job-second'],
    }, draftAgreement, {
        'contracts/estimate': { status: 'Pending' },
        'companies/company/serviceStops/visit': { type: 'Initial Estimate', tech: 'Technician' },
        'companies/company/workOrders/job-first': { internalId: 'J-101', createdAt: new Date(2026, 11, 20) },
        'companies/company/workOrders/job-second': { internalId: 'J-100', createdAt: new Date(2026, 11, 19) },
    });
    const linkedWork = within(await screen.findByRole('region', { name: 'Linked Work' }));
    expect(linkedWork.getAllByRole('heading', { level: 4 }).map(heading => heading.textContent))
        .toEqual(['Estimate', 'Service Agreement', 'Job']);
    expect(linkedWork.getByRole('link', { name: 'View Estimate' })).toHaveAttribute('href', '/company/contract/detail/estimate');
    expect(linkedWork.getByRole('link', { name: 'View Estimate Visit' })).toHaveAttribute('href', '/company/serviceStops/detail/visit');
    expect(linkedWork.getByRole('link', { name: 'View Agreement' })).toHaveAttribute('href', '/company/sales/agreements/agreement');
    expect(linkedWork.getByRole('link', { name: 'View Job' })).toHaveAttribute('href', '/company/jobs/detail/job-first');
    expect(linkedWork.getByRole('link', { name: 'View J-100' })).toHaveAttribute('href', '/company/jobs/detail/job-second');
});

test('offers scheduling when a routine stop is the only visit linked to the lead', async () => {
    getDocs.mockImplementation(async path => path === 'companies/company/serviceStops'
        ? { docs: [{ id: 'routine', data: () => ({ type: 'Weekly service' }) }], empty: false }
        : { docs: [], empty: true });
    openLead(['240', '242'], { companyCustomerId: 'customer' });
    const linkedWork = within(await screen.findByRole('region', { name: 'Linked Work' }));
    expect(linkedWork.getByRole('button', { name: 'Schedule Estimate' })).toBeEnabled();
    expect(linkedWork.queryByRole('link', { name: 'View Estimate Visit' })).not.toBeInTheDocument();
});

test('opens recipient verification when sending an agreement from the menu', async () => {
    openLead(['400'], leadWithAgreement, draftAgreement);
    fireEvent.click(await screen.findByRole('button', { name: 'Actions' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Send Agreement' }));
    expect(await screen.findByRole('heading', { name: 'Verify Email Recipients' })).toBeInTheDocument();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
});

test('offers the agreement link without write actions to a read-only user', async () => {
    openLead(['430'], leadWithAgreement, draftAgreement);
    fireEvent.click(await screen.findByRole('button', { name: 'Actions' }));
    expect(await screen.findByRole('menuitem', { name: 'View Agreement' })).toHaveAttribute('href', '/company/sales/agreements/agreement');
    expect(screen.queryByRole('menuitem', { name: 'Send Agreement' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Mark Accepted' })).not.toBeInTheDocument();
});
