import React, { useState } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { getDoc, getDocs, onSnapshot, where } from 'firebase/firestore';
import { Context } from '../../context/AuthContext';
import Dashboard from './Dashboard';

jest.mock('../../context/AuthContext', () => ({ Context: require('react').createContext({}) }));
jest.mock('../../utils/config', () => ({ db: {} }));
jest.mock('../../hooks/useCompanyRepairRequests', () => () => ({ requests: [] }));
jest.mock('../dashboard/components/RecentChatsWidget', () => () => <div>Personal conversations</div>);
jest.mock('react-apexcharts', () => () => <div aria-label="Financial chart" />);
jest.mock('firebase/firestore', () => ({
    collection: (_, ...parts) => parts.join('/'),
    doc: (_, ...parts) => parts.join('/'),
    query: (path) => path,
    where: jest.fn(),
    limit: jest.fn(),
    orderBy: jest.fn(),
    getDoc: jest.fn(),
    getDocs: jest.fn(),
    onSnapshot: jest.fn(),
}));

const fixtures = {
    customers: [
        { id: 'north', firstName: 'Nora', tags: ['North'], active: true },
        { id: 'south', firstName: 'Sam', tags: ['South'], active: true },
    ],
    workOrders: [
        { id: 'north-job', internalId: 'North pump', customerId: 'north', tags: ['South'], adminId: 'me', operationStatus: 'Unscheduled', billingStatus: 'Accepted' },
        { id: 'south-job', internalId: 'South filter', customerId: 'south', operationStatus: 'Scheduled' },
        { id: 'unlinked-job', internalId: 'Unlinked work', operationStatus: 'In Progress' },
    ],
    salesInvoices: [
        { id: 'north-invoice', customerId: 'north', status: 'open', totalAmountCents: 10000 },
        { id: 'south-invoice', customerId: 'south', status: 'open', totalAmountCents: 20000 },
        { id: 'unlinked-invoice', status: 'open', totalAmountCents: 5000 },
    ],
    salesAgreements: [
        { id: 'north-renewal', customerId: 'north', status: 'revised', serviceCadence: 'weekly' },
        { id: 'north-pool-opening', customerId: 'north', status: 'sent', serviceCadence: 'oneTime' },
        { id: 'north-job-estimate', customerId: 'north', status: 'draft', sourceType: 'oneOffJob' },
        { id: 'south-quote', customerId: 'south', status: 'draft', serviceCadence: 'weekly' },
        { id: 'south-agreement', customerId: 'south', status: 'accepted', serviceCadence: 'weekly' },
    ],
};
const currentUser = { uid: 'me' };
const databaseUser = { id: 'me' };

beforeEach(() => {
    jest.clearAllMocks();
    getDocs.mockImplementation(async (path) => ({
        docs: (fixtures[path.split('/').pop()] || []).map(({ id, ...data }) => ({ id, data: () => data })),
    }));
    getDoc.mockResolvedValue({ data: () => ({}) });
    onSnapshot.mockImplementation((_, next) => {
        next({ docs: [], data: () => ({}) });
        return jest.fn();
    });
});

function Harness({ role = {}, userAccess = {}, initialTag = '', featureFlagsLoaded = true, enabledFlags = [], canAccessFinance = false, canAccessManager = true, canReadOfficeRoutes = true, canViewMessages = true, canViewCompanyUsers = false, expensePermissions = [] }) {
    const [selectedTag, setSelectedTag] = useState(initialTag);
    return (
        <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
            <Context.Provider value={{
                recentlySelectedCompany: 'company',
                user: currentUser,
                dataBaseUser: databaseUser,
                companyRole: role,
                companyUserAccess: userAccess,
                selectedCustomerRegionTag: selectedTag,
                setSelectedCustomerRegionTag: setSelectedTag,
                featureFlagsLoaded,
                isFeatureEnabled: (flagId) => enabledFlags.includes(flagId),
                hasCompanyPermission: (permissionId) => expensePermissions.includes(permissionId) || ({ '210': canReadOfficeRoutes, '240': canReadOfficeRoutes, '260': canViewCompanyUsers, '302': canViewMessages, '400': canAccessFinance, '934': canAccessManager }[permissionId] ?? false),
            }}>
                <Dashboard />
            </Context.Provider>
        </MemoryRouter>
    );
}

const openJobsTile = () => screen.getByRole('link', { name: /Open Jobs/ });
const moneyMetric = () => screen.getByRole('group', { name: 'Business Done' });
const selectArea = (tag) => fireEvent.change(screen.getByRole('combobox', { name: 'Customer area' }), { target: { value: tag } });

test('Manager expenses reconcile payroll, purchases, returns, and dated plans within the selected area', async () => {
    const today = new Date();
    const date = (day, offset = 0) => new Date(today.getFullYear(), today.getMonth() + offset, day);
    const paidDate = date(1);
    const endOfMonth = date(0, 1);
    const expenseFixtures = {
        ...fixtures,
        technicianPayLineItems: [
            { id: 'visit-pay', serviceStopId: 'booked', completedDate: date(1), paidAt: paidDate, totalAmountCents: 5000 },
            { id: 'job-pay', jobId: 'north-job', completedDate: date(1), calculationStatus: 'approved', totalAmountCents: 6000 },
            { id: 'older-unpaid', jobId: 'north-job', completedDate: date(1, -8), calculationStatus: 'calculated', totalAmountCents: 3000 },
            { id: 'older-paid', jobId: 'north-job', completedDate: date(1, -1), paidAt: paidDate, totalAmountCents: 4500 },
            { id: 'voided', jobId: 'north-job', completedDate: date(1), calculationStatus: 'voided', totalAmountCents: 7500 },
            { id: 'outside-area', customerId: 'south', completedDate: date(1), totalAmountCents: 10000 },
        ],
        serviceStops: [
            { id: 'booked', customerId: 'north', serviceDate: date(1), estimatedPayCents: 5000 },
            { id: 'manual-visit', customerId: 'north', serviceDate: endOfMonth, techId: 'worker', manualPayOverrideCents: 7000 },
            { id: 'route-visit', customerId: 'north', jobId: 'north-job', serviceDate: endOfMonth, techId: 'worker', payTypeId: 'route-pay' },
            { id: 'needs-pay', customerId: 'north', serviceDate: endOfMonth, techId: 'worker' },
            { id: 'next-month', customerId: 'north', serviceDate: date(1, 1), techId: 'worker', payTypeId: 'route-pay' },
            { id: 'skipped-visit', customerId: 'north', serviceDate: endOfMonth, operationStatus: 'Skipped', estimatedPayCents: 9000 },
        ],
        companyPayTypes: [{ id: 'route-pay', defaultRateType: 'flatPerStop' }],
        technicianRates: [{ id: 'rate', technicianId: 'worker', payTypeId: 'route-pay', amountCents: 3500, payBasis: 'serviceStop', rateType: 'flatPerStop' }],
        purchasedItems: [
            { id: 'purchase', customerId: 'north', date: date(1), totalAfterTax: 2475, shoppingListItemId: 'already-bought' },
            { id: 'original', customerId: 'north', date: date(1, -1), totalAfterTax: 1000, returned: true, lastVendorReturnReceiptId: 'credit' },
            { id: 'credit-line', date: date(1), originalPurchaseId: 'original', lineAmountCents: -1000, returned: true },
            { id: 'personal', customerId: 'north', date: date(1), totalAfterTax: 5000, personalPurchase: true },
        ],
        shoppingList: [
            { id: 'dated-material', serviceStopId: 'route-visit', plannedUnitCostCents: 1800, quantity: '2', status: 'Need to Purchase' },
            { id: 'job-material', jobId: 'north-job', plannedTotalCostCents: 1250, status: 'Need to Purchase' },
            { id: 'already-bought', customerId: 'north', scheduledDate: endOfMonth, plannedTotalCostCents: 2000, status: 'Need to Purchase' },
            { id: 'undated', customerId: 'north', plannedTotalCostCents: 5000, status: 'Need to Purchase' },
            { id: 'draft-plan', customerId: 'north', scheduledDate: endOfMonth, plannedTotalCostCents: 5000, planWorkspaceOnly: true },
        ],
    };
    getDocs.mockImplementation(async (path) => ({
        docs: (expenseFixtures[path.split('/').pop()] || []).map(({ id, ...data }) => ({ id, data: () => data })),
    }));

    render(<Harness role={{ dashboardScopeAccess: ['company'] }} initialTag="North"
        enabledFlags={['feature_flag_006']} expensePermissions={['100', '240', '420']} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Manager' }));
    const panel = within(await screen.findByRole('region', { name: 'Expenses' }));
    const metric = (name) => within(panel.getByRole('group', { name }));
    expect(await metric('Projected Month-End Expenses').findByText('$278.25')).toBeInTheDocument();
    expect(metric('Recorded Expenses This Month').getByText('$124.75')).toBeInTheDocument();
    expect(metric('Outstanding Labor').getByText('$90.00')).toBeInTheDocument();
    expect(metric('Labor Earned This Month').getByText('$110.00')).toBeInTheDocument();
    expect(metric('Labor Paid This Month').getByText('$95.00')).toBeInTheDocument();
    expect(metric('Products Purchased This Month').getByText('$14.75')).toBeInTheDocument();
    expect(metric('Planned Labor This Month').getByText('$105.00')).toBeInTheDocument();
    expect(metric('Planned Material Purchases This Month').getByText('$48.50')).toBeInTheDocument();
    expect(panel.getByText(/Scheduled visits without a labor estimate \(1\).*Undated materials outside the projection \(1\)/)).toBeInTheDocument();
    expect(where).toHaveBeenCalledWith('calculationStatus', 'in', ['pending', 'calculated', 'needsReview', 'approved', 'adjusted']);

    selectArea('South');
    expect(metric('Outstanding Labor').getByText('$100.00')).toBeInTheDocument();
    expect(metric('Planned Material Purchases This Month').getByText('$0.00')).toBeInTheDocument();
});

test('Manager expenses only load payroll with permission and keep purchase totals if payroll cannot load', async () => {
    getDocs.mockImplementation(async (path) => {
        if (path.endsWith('/technicianPayLineItems') || path.endsWith('/workOrders')) {
            throw Object.assign(new Error('Access denied'), { code: 'permission-denied' });
        }
        const items = path.endsWith('/purchasedItems') ? [{ id: 'purchase', date: new Date(), totalAfterTax: 1234 }] : [];
        return { docs: items.map(({ id, ...data }) => ({ id, data: () => data })) };
    });
    const props = { role: { dashboardScopeAccess: ['company'] }, enabledFlags: ['feature_flag_006'] };
    const { rerender } = render(<Harness {...props} expensePermissions={['100']} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Manager' }));
    const panel = within(await screen.findByRole('region', { name: 'Expenses' }));
    expect(panel.getByText('$12.34')).toBeInTheDocument();
    expect(panel.queryByRole('group', { name: 'Outstanding Labor' })).not.toBeInTheDocument();
    expect(getDocs).not.toHaveBeenCalledWith('companies/company/technicianPayLineItems');

    rerender(<Harness {...props} expensePermissions={['100', '420']} />);
    expect(await panel.findByText('Some expense data is unavailable.')).toBeInTheDocument();
    expect(within(panel.getByRole('group', { name: 'Projected Month-End Expenses' })).getByText('—')).toBeInTheDocument();
    expect(panel.getByText('$12.34')).toBeInTheDocument();
});

test('Personal counts assigned operations jobs and opens Jobs scoped to me', async () => {
    const assigned = { operationStatus: 'Scheduled', billingStatus: 'Accepted', adminId: 'me' };
    const jobs = [
        { ...assigned, id: 'my-job', internalId: 'My pump repair' },
        { ...assigned, id: 'parts', internalId: 'My parts order', operationStatus: 'Waiting for Parts', adminId: 'company-member' },
        { ...assigned, id: 'other', internalId: 'Another admin job', adminId: 'other-user' },
        { ...assigned, id: 'unassigned', internalId: 'Unassigned job', adminId: '' },
        { ...assigned, id: 'closed', internalId: 'My closed job', operationStatus: 'Finished' },
        { ...assigned, id: 'rejected', internalId: 'My rejected job', billingStatus: 'Rejected' },
    ];
    getDocs.mockImplementation(async (path) => ({
        docs: (path.endsWith('/workOrders') ? jobs : []).map((data) => ({ id: data.id, data: () => data })),
    }));

    render(<Harness userAccess={{ companyUserDocId: 'company-member' }} />);
    const panel = await screen.findByRole('region', { name: 'Assigned Jobs' });
    expect(within(panel).getByText('2')).toBeInTheDocument();
    expect(within(panel).getByText('My pump repair')).toBeInTheDocument();
    expect(within(panel).getByText('My parts order')).toBeInTheDocument();
    expect(within(panel).queryByText('Another admin job')).not.toBeInTheDocument();
    expect(within(panel).getByRole('link', { name: 'View', exact: true })).toHaveAttribute('href', '/company/jobs/operations?assignedTo=me');
});

test('the Dashboard only links to Finance when the feature and permission are enabled', async () => {
    const enabledFlags = ['feature_flag_004'];
    const financeLink = () => screen.queryByRole('link', { name: 'Finance', exact: true });
    const { rerender } = render(<Harness enabledFlags={enabledFlags} />);
    await screen.findByRole('heading', { name: 'Dashboard' });
    expect(financeLink()).not.toBeInTheDocument();

    rerender(<Harness canAccessFinance />);
    expect(financeLink()).not.toBeInTheDocument();

    rerender(<Harness enabledFlags={enabledFlags} canAccessFinance />);
    expect(financeLink()).toHaveAttribute('href', '/company/sales');
    rerender(<Harness enabledFlags={enabledFlags} />);
    expect(financeLink()).not.toBeInTheDocument();
});

test('Manager and Office Operations stay hidden without their grants, including with saved manager scopes', async () => {
    const role = { dashboardScopeAccess: ['company'] };
    const { rerender } = render(<Harness role={role} canAccessManager={false} />);
    expect(await screen.findByRole('region', { name: 'My Route' })).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Dashboard view' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Operations' })).not.toBeInTheDocument();

    rerender(<Harness role={role} expensePermissions={['0']} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Manager' }));
    expect(screen.getByRole('link', { name: 'Operations' })).toBeInTheDocument();
    rerender(<Harness role={role} canAccessManager={false} />);
    expect(await screen.findByRole('region', { name: 'My Route' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Manager' })).not.toBeInTheDocument();
});

test('Manager Dashboard access without office route grants keeps the assigned route query', async () => {
    render(<Harness canReadOfficeRoutes={false} role={{ dashboardScopeAccess: ['company'] }} />);
    expect(await screen.findByRole('region', { name: 'My Route' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Manager' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Operations', exact: true })).not.toBeInTheDocument();
    expect(where.mock.calls.filter((args) => args[0] === 'techId' && args[2] === 'me')).toHaveLength(2);
});

test('the Manager Dashboard only links to Accounting when it is available', async () => {
    const enabledFlags = ['feature_flag_004', 'feature_flag_019'];
    const accountingLink = () => screen.queryByRole('link', { name: 'Accounting' });
    const { rerender } = render(<Harness enabledFlags={['feature_flag_004']} canAccessFinance />);
    fireEvent.click(await screen.findByRole('button', { name: 'Manager' }));
    expect(accountingLink()).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Money Overview' })).toBeInTheDocument();

    rerender(<Harness enabledFlags={enabledFlags} />);
    expect(accountingLink()).not.toBeInTheDocument();
    rerender(<Harness enabledFlags={enabledFlags} canAccessFinance />);
    expect(accountingLink()).toHaveAttribute('href', '/company/accounting');
});

test('Today’s Routes shows saved and roster technician names, and distinguishes missing names from missing assignments', async () => {
    const today = new Date();
    const routeFixtures = {
        companyUsers: [{ id: 'mina-member', userId: 'mina-account', firstName: 'Mina', lastName: 'Chen' }],
        activeRoutes: [{ id: 'daily-route', date: today, techId: 'mina-account', status: 'In Progress' }],
        serviceStops: [
            { id: 'finished', serviceDate: today, techId: 'mina-member', operationStatus: 'Finished' },
            { id: 'upcoming', serviceDate: today, techId: 'mina-account' },
            { id: 'legacy', serviceDate: today, tech: 'Drew Patel' },
            { id: 'missing-profile', serviceDate: today, techId: 'previous-worker', techName: 'Unassigned' },
            { id: 'unassigned', serviceDate: today, tech: ' Unassigned ' },
        ],
    };
    getDocs.mockImplementation(async (path) => ({
        docs: (routeFixtures[path.split('/').pop()] || []).map(({ id, ...data }) => ({ id, data: () => data })),
    }));

    render(<Harness role={{ dashboardScopeAccess: ['company'] }} canViewCompanyUsers />);
    fireEvent.click(await screen.findByRole('button', { name: 'Manager' }));
    const panel = within(await screen.findByRole('region', { name: "Today's Routes" }));

    expect(await panel.findByText('Mina Chen')).toBeInTheDocument();
    expect(panel.getByText('1/2')).toBeInTheDocument();
    expect(panel.getByText('Drew Patel')).toBeInTheDocument();
    expect(panel.getByText('Technician name unavailable')).toBeInTheDocument();
    expect(panel.getByText('Unassigned')).toBeInTheDocument();
});

test('Today’s Routes uses a matching stop’s technician name when company users cannot be read', async () => {
    const today = new Date();
    const routeFixtures = {
        activeRoutes: [{ id: 'daily-route', date: today, techId: 'mina-account' }],
        serviceStops: [
            { id: 'first-stop', serviceDate: today, techId: 'mina-account' },
            { id: 'named-stop', serviceDate: today, techId: 'mina-account', tech: 'Mina Chen' },
        ],
    };
    getDocs.mockImplementation(async (path) => {
        if (path.endsWith('/companyUsers')) throw Object.assign(new Error('Cannot read company users'), { code: 'permission-denied' });
        return { docs: (routeFixtures[path.split('/').pop()] || []).map(({ id, ...data }) => ({ id, data: () => data })) };
    });

    render(<Harness role={{ dashboardScopeAccess: ['company'] }} canViewCompanyUsers />);
    fireEvent.click(await screen.findByRole('button', { name: 'Manager' }));
    const panel = within(await screen.findByRole('region', { name: "Today's Routes" }));

    expect(panel.getByText('Mina Chen')).toBeInTheDocument();
    expect(panel.getByText('0/2')).toBeInTheDocument();
    expect(panel.queryByText('Unassigned')).not.toBeInTheDocument();
    expect(getDocs).toHaveBeenCalledWith('companies/company/companyUsers');
});

test('Pending Recurring Service Agreements counts and links to recurring agreements in the selected Manager area', async () => {
    render(<Harness enabledFlags={['feature_flag_007']} expensePermissions={['620']} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Manager' }));
    const tile = screen.getByRole('link', { name: /Pending Recurring Service Agreements/ });

    expect(screen.queryByRole('link', { name: /Pending Job Estimates/ })).not.toBeInTheDocument();
    expect(within(tile).getByText('2')).toBeInTheDocument();
    expect(tile).toHaveAttribute('href', '/company/sales/agreements?status=pending&type=recurring&scope=manager');

    selectArea('North');
    expect(within(tile).getByText('1')).toBeInTheDocument();
    expect(tile).toHaveAttribute('href', '/company/sales/agreements?status=pending&type=recurring&scope=manager&area=North');
});

test('Personal and Manager replace the three views, and the same Manager page filters all work and money', async () => {
    render(<Harness />);
    expect(await screen.findByRole('button', { name: 'Personal' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('Personal conversations')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Tag / Regional' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Whole Company' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Manager' }));
    expect(screen.getByRole('combobox', { name: 'Customer area' })).toHaveValue('');
    expect(screen.getByRole('option', { name: 'Everything' })).toBeInTheDocument();
    expect(within(openJobsTile()).getByText('3')).toBeInTheDocument();
    expect(moneyMetric()).toHaveTextContent('$350.00');

    selectArea('North');
    expect(within(openJobsTile()).getByText('1')).toBeInTheDocument();
    expect(moneyMetric()).toHaveTextContent('$100.00');
    expect(screen.getByText('Manager: North')).toBeInTheDocument();
    expect(screen.queryByText('South filter')).not.toBeInTheDocument();
    expect(screen.queryByText('Unlinked work')).not.toBeInTheDocument();

    selectArea('South');
    expect(moneyMetric()).toHaveTextContent('$200.00');
    expect(screen.queryByText('North pump')).not.toBeInTheDocument();
    selectArea('');
    expect(within(openJobsTile()).getByText('3')).toBeInTheDocument();
    expect(moneyMetric()).toHaveTextContent('$350.00');
    fireEvent.click(screen.getByRole('button', { name: 'Personal' }));
    expect(screen.queryByText('Personal conversations')).not.toBeInTheDocument();
    expect(screen.getByText('North pump')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Customer area' })).not.toBeInTheDocument();
});

test.each([
    { featureFlagsLoaded: false, enabledFlags: ['feature_flag_001'] },
    { featureFlagsLoaded: true, enabledFlags: [] },
    { featureFlagsLoaded: true, enabledFlags: ['feature_flag_002'] },
])('Recent Messages stays unmounted while messaging is unavailable (%j)', async (flags) => {
    render(<Harness {...flags} />);
    await screen.findByRole('button', { name: 'Personal' });
    expect(screen.queryByText('Recent Messages')).not.toBeInTheDocument();
    expect(screen.queryByText('Personal conversations')).not.toBeInTheDocument();
    expect(screen.queryAllByRole('link').some((link) => link.getAttribute('href') === '/company/messages')).toBe(false);
    expect(screen.getByText('Assigned Jobs')).toBeInTheDocument();
});

test('Recent Messages follows messaging flag changes and waits for loaded flags', async () => {
    const { rerender } = render(<Harness enabledFlags={['feature_flag_001']} />);
    expect(await screen.findByText('Recent Messages')).toBeInTheDocument();
    expect(screen.getByText('Personal conversations')).toBeInTheDocument();

    rerender(<Harness />);
    expect(screen.queryByText('Recent Messages')).not.toBeInTheDocument();
    expect(screen.queryByText('Personal conversations')).not.toBeInTheDocument();

    rerender(<Harness featureFlagsLoaded={false} enabledFlags={['feature_flag_001']} />);
    expect(screen.queryByText('Recent Messages')).not.toBeInTheDocument();

    rerender(<Harness enabledFlags={['feature_flag_001']} />);
    expect(screen.getByText('Recent Messages')).toBeInTheDocument();
    expect(screen.getByText('Personal conversations')).toBeInTheDocument();

    rerender(<Harness enabledFlags={['feature_flag_001']} canViewMessages={false} />);
    expect(screen.queryByText('Recent Messages')).not.toBeInTheDocument();
});

test('Manager retains its chosen tag when switching to Personal and back', async () => {
    render(<Harness />);
    fireEvent.click(await screen.findByRole('button', { name: 'Manager' }));
    selectArea('North');
    fireEvent.click(screen.getByRole('button', { name: 'Personal' }));
    fireEvent.click(screen.getByRole('button', { name: 'Manager' }));
    expect(screen.getByRole('combobox', { name: 'Customer area' })).toHaveValue('North');
    expect(moneyMetric()).toHaveTextContent('$100.00');
});

test('company-only access still supports Everything and individual tag filters', async () => {
    render(<Harness role={{ dashboardScopeAccess: ['company'] }} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Manager' }));
    const picker = await screen.findByRole('combobox', { name: 'Customer area' });
    expect(screen.getByRole('button', { name: 'Personal' })).toBeInTheDocument();
    expect(picker).toHaveValue('');
    selectArea('North');
    expect(moneyMetric()).toHaveTextContent('$100.00');
    selectArea('');
    expect(moneyMetric()).toHaveTextContent('$350.00');
});

test('regional-only access selects a permitted tag and never offers Everything', async () => {
    render(<Harness initialTag="South" role={{ dashboardScopeAccess: ['regional'], fullCustomerRegionAccess: false, customerRegionTags: ['North'] }} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Manager' }));
    expect(await screen.findByRole('combobox', { name: 'Customer area' })).toHaveValue('North');
    expect(screen.queryByRole('option', { name: 'Everything' })).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'South' })).not.toBeInTheDocument();
    expect(within(openJobsTile()).getByText('1')).toBeInTheDocument();
    expect(moneyMetric()).toHaveTextContent('$100.00');
});

test('limited Company access combines only granted tags and excludes unlinked records', async () => {
    render(<Harness role={{ dashboardScopeAccess: ['company'], fullCustomerRegionAccess: false, customerRegionTags: ['North', 'South'] }} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Manager' }));
    expect(await screen.findByRole('combobox', { name: 'Customer area' })).toHaveValue('');
    expect(screen.getByRole('option', { name: 'All permitted areas' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Everything' })).not.toBeInTheDocument();
    expect(within(openJobsTile()).getByText('2')).toBeInTheDocument();
    expect(moneyMetric()).toHaveTextContent('$300.00');
    expect(screen.queryByText('Unlinked work')).not.toBeInTheDocument();
});

test.each([
    { dashboardScopeAccess: ['regional'], fullCustomerRegionAccess: false, customerRegionTags: [] },
    { dashboardScopeAccess: ['company'], fullCustomerRegionAccess: false, customerRegionTags: [] },
])('empty limited tag grants cannot fall through to whole-company data (%j)', async (role) => {
    render(<Harness role={role} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Manager' }));
    expect(await screen.findByText(/No areas available\. Ask/)).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Customer area' })).toBeDisabled();
    expect(screen.queryByText('Business Done')).not.toBeInTheDocument();
    expect(screen.queryByText('North pump')).not.toBeInTheDocument();
});

test('user scope overrides and explicit empty grants preserve access boundaries', async () => {
    const { rerender } = render(<Harness role={{ dashboardScopeAccess: ['company'] }} userAccess={{ dashboardScopeAccess: ['personal'] }} />);
    expect(await screen.findByRole('region', { name: 'My Route' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Manager' })).not.toBeInTheDocument();
    rerender(<Harness role={{ dashboardScopeAccess: ['company'] }} userAccess={{ dashboardScopeAccess: [] }} />);
    expect(screen.getByRole('region', { name: 'My Route' })).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Dashboard view' })).not.toBeInTheDocument();
    expect(screen.queryByText('Business Done')).not.toBeInTheDocument();
});

test('access changes replace a stale regional selection and remove a revoked Manager view', async () => {
    const { rerender } = render(<Harness initialTag="North" role={{ dashboardScopeAccess: ['regional'], fullCustomerRegionAccess: false, customerRegionTags: ['North'] }} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Manager' }));
    expect(await screen.findByRole('combobox', { name: 'Customer area' })).toHaveValue('North');
    rerender(<Harness role={{ dashboardScopeAccess: ['regional'], fullCustomerRegionAccess: false, customerRegionTags: ['South'] }} />);
    expect(screen.getByRole('combobox', { name: 'Customer area' })).toHaveValue('South');
    expect(moneyMetric()).toHaveTextContent('$200.00');
    expect(screen.queryByText('North pump')).not.toBeInTheDocument();
    rerender(<Harness role={{ dashboardScopeAccess: ['personal'] }} />);
    expect(screen.getByRole('region', { name: 'My Route' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Manager' })).not.toBeInTheDocument();
    expect(screen.queryByText('Money Overview')).not.toBeInTheDocument();
});

test.each(['Deleted tag', ''])('an invalid or empty saved tag resolves to Everything for Company access (%s)', async (initialTag) => {
    render(<Harness role={{ dashboardScopeAccess: ['company'] }} initialTag={initialTag} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Manager' }));
    expect(await screen.findByRole('combobox', { name: 'Customer area' })).toHaveValue('');
    expect(moneyMetric()).toHaveTextContent('$350.00');
});
