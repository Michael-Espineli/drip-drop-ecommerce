import React from 'react';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { getDoc } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { Context } from '../../../context/AuthContext';
import CompanySettings from './CompanySettings';

jest.mock('../../../context/AuthContext', () => ({ Context: require('react').createContext() }));
jest.mock('../../../utils/config', () => ({ db: {}, firebaseEnvironment: 'development' }));
jest.mock('firebase/firestore', () => ({
    doc: jest.fn(),
    getDoc: jest.fn(),
}));
jest.mock('firebase/functions', () => ({ httpsCallable: jest.fn() }));

beforeEach(() => {
    getDoc.mockResolvedValue({ exists: () => false });
    httpsCallable.mockReset().mockReturnValue(async () => ({ data: { isOwner: false, transfer: null } }));
});

const view = ({
    flags = [], loaded = true, canAccessAccounting = true, canConfigureCompany = true, canConfigureEmail = true,
    canManageJobTemplates = true, canUpload = true, canManageBilling = true, companyId, apiAccessEnabled, canManageApi = true,
    emailWorkflowFlags, canReadReceipts = true,
    user, companyOwnerId, ownershipTransferId,
} = {}) => (
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Context.Provider value={{
            companyRoleLoaded: true,
            recentlySelectedCompany: companyId,
            user,
            companyOwnerId,
            ownershipTransferId,
            apiAccessEnabled,
            emailWorkflowFlags,
            hasCompanyPermission: (permissionId) => ({
                '100': canReadReceipts, '400': canAccessAccounting, '404': canManageBilling, '830': canConfigureEmail, '900': canConfigureCompany, '910': canUpload, '920': canManageJobTemplates, '930': canManageApi,
            }[permissionId] ?? true),
            featureFlagsLoaded: loaded,
            isFeatureEnabled: (flagId) => flags.includes(flagId),
        }}>
            <CompanySettings />
        </Context.Provider>
    </MemoryRouter>
);

const linksInSection = (name) => within(screen.getByRole('region', { name }))
    .getAllByRole('link').map((link) => link.getAttribute('href'));

test('the current owner sees Company Ownership at the bottom of Settings', async () => {
    httpsCallable.mockReturnValue(async () => ({ data: { isOwner: true, transfer: null } }));
    render(view({ companyId: 'pool-company', companyOwnerId: 'owner', user: { uid: 'owner' } }));
    const transfer = await screen.findByRole('button', { name: 'Transfer Ownership' });
    const ownership = screen.getByRole('region', { name: 'Company Ownership' });
    expect(ownership).toContainElement(transfer);
    expect(ownership.parentElement.lastElementChild).toBe(ownership);
});

test('full Settings permissions do not show ownership controls to a company administrator', () => {
    render(view({ companyId: 'pool-company', companyOwnerId: 'owner', user: { uid: 'admin' } }));
    expect(screen.getByRole('heading', { name: 'Settings' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Company Ownership' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Transfer Ownership' })).not.toBeInTheDocument();
    expect(httpsCallable).not.toHaveBeenCalled();
});

test('shows receipt reconciliation settings only when the Alpha connection and settings access are available', () => {
    const enabled = { companyId: 'alpha-company', emailWorkflowFlags: { alphaReceipts: true } };
    const link = { name: /Receipt Reconciliation Settings/ };
    const { rerender } = render(view({ ...enabled, emailWorkflowFlags: { alphaReceipts: false } }));
    expect(screen.queryByRole('link', link)).not.toBeInTheDocument();
    rerender(view({ ...enabled, canConfigureCompany: false }));
    expect(screen.queryByRole('link', link)).not.toBeInTheDocument();
    rerender(view({ ...enabled, canReadReceipts: false }));
    expect(screen.queryByRole('link', link)).not.toBeInTheDocument();
    rerender(view(enabled));
    expect(screen.getByRole('link', link)).toHaveAttribute('href', '/company/settings/receipt-reconciliation');
});

test('Developer settings require flag 25, company opt-in, and the integration permission', () => {
    const enabled = { flags: ['feature_flag_025'], apiAccessEnabled: true };
    const { rerender } = render(view({ ...enabled, apiAccessEnabled: undefined }));
    expect(screen.queryByRole('region', { name: 'Developer' })).not.toBeInTheDocument();
    rerender(view({ ...enabled, flags: [] }));
    expect(screen.queryByRole('region', { name: 'Developer' })).not.toBeInTheDocument();
    rerender(view({ ...enabled, canManageApi: false }));
    expect(screen.queryByRole('region', { name: 'Developer' })).not.toBeInTheDocument();
    rerender(view(enabled));
    expect(linksInSection('Developer')).toEqual(['/company/developer']);
});

test('groups and orders the settings links under their new headers', () => {
    render(view({ flags: ['feature_flag_004', 'feature_flag_006'] }));

    expect(linksInSection('General')).toEqual([
        '/company/setup-guide',
        '/company/selector',
        '/company/settings/subscriptions',
        '/Company/CompanyInfo',
        '/company/settings/company-wide',
    ]);
    expect(linksInSection('Configuration')).toEqual([
        '/company/settings/job-templates',
        '/Company/EmailConfiguration',
        '/Company/TaskGroups',
        '/company/settings/text-templates',
        '/company/readingsAndDosages',
        '/Company/Roles',
        '/company/settings/user-onboarding-checklist',
        '/company/leads/settings',
        '/company/settings/customer-onboarding-pipeline',
    ]);
    expect(screen.getByRole('link', { name: /User Onboarding Checklist/ })).toHaveAttribute('href', '/company/settings/user-onboarding-checklist');
    expect(screen.getByRole('link', { name: /Lead Settings/ })).toHaveAttribute('href', '/company/leads/settings');
    expect(screen.getByRole('link', { name: /Customer Onboarding Pipeline/ })).toHaveAttribute('href', '/company/settings/customer-onboarding-pipeline');
    expect(linksInSection('Billing & Payroll')).toEqual([
        '/company/settings/payroll-setup',
        '/company/settings/product-catalog',
        '/company/settings/vendor-items',
        '/company/sales/catalog-items',
        '/company/settings/terms-templates',
    ]);
    expect(screen.queryByRole('heading', { name: 'Products & Services' })).not.toBeInTheDocument();
    expect(linksInSection('Data Exports')).toEqual(['/company/settings/stop-data']);
    expect(screen.queryByRole('link', { name: /^Reports\b/i })).not.toBeInTheDocument();
});

test('Job Templates and Task Groups use independent grants', () => {
    const { rerender } = render(view({ canManageJobTemplates: false }));
    expect(screen.getByRole('link', { name: /Task Groups/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Job Templates/ })).not.toBeInTheDocument();
    rerender(view());
    expect(screen.getByRole('link', { name: /Job Templates/ })).toBeInTheDocument();
});

test('shows Lead Settings only with General Company Configuration permission', () => {
    render(view({ canConfigureCompany: false }));
    expect(screen.queryByRole('link', { name: /Lead Settings/ })).not.toBeInTheDocument();
});

test('External Connections links to the inbound email settings for the selected company', async () => {
    const { rerender } = render(view({ companyId: 'pool-company' }));
    const connections = within(screen.getByRole('region', { name: 'External Connections' }));
    const link = await connections.findByRole('link', { name: /^Inbound Email Workflows/ });
    const destination = new URL(link.getAttribute('href'), 'https://example.test');
    expect(destination.pathname).toBe('/adminSignIn');
    expect(destination.searchParams.get('redirect')).toBe('/admin/company/detail/pool-company#company-email-connections');

    rerender(view({ companyId: 'pool-company', canConfigureEmail: false }));
    expect(screen.queryByRole('region', { name: 'External Connections' })).not.toBeInTheDocument();
});

test('the QuickBooks settings link requires flag 20 and Manage Customer Billing access', () => {
    const companyId = 'pool-company';
    const flags = ['feature_flag_020'];
    const link = () => screen.queryByRole('link', { name: /^QuickBooks Sandbox/ });
    const { rerender } = render(view({ companyId }));
    expect(link()).not.toBeInTheDocument();
    rerender(view({ companyId, flags, canManageBilling: false }));
    expect(link()).not.toBeInTheDocument();
    rerender(view({ companyId, flags }));
    expect(link()).toHaveAttribute('href', '/company/accounting/quickbooks');
    expect(within(screen.getByRole('region', { name: 'External Connections' })).getByRole('link', { name: /^QuickBooks Sandbox/ })).toBe(link());
});

test('the Accounting Mode switch follows both flags and the accounting permission', () => {
    const flags = ['feature_flag_004', 'feature_flag_019'];
    const { rerender } = render(view({ flags: ['feature_flag_004'] }));
    const switchLink = () => screen.queryByRole('link', { name: /Switch to Accounting Mode/ });

    expect(switchLink()).not.toBeInTheDocument();
    rerender(view({ flags, loaded: false }));
    expect(switchLink()).not.toBeInTheDocument();
    rerender(view({ flags, canAccessAccounting: false }));
    expect(switchLink()).not.toBeInTheDocument();
    rerender(view({ flags }));
    expect(switchLink()).toHaveAttribute('href', '/company/accounting');
    rerender(view({ flags: ['feature_flag_019'] }));
    expect(switchLink()).not.toBeInTheDocument();
});

test('flag 21 controls Performance History Upload independently of the migration flag', () => {
    const uploadLink = () => screen.queryByRole('link', { name: /Performance History Upload/ });
    const exportLink = () => screen.queryByRole('link', { name: /Performance History Export/ });
    const { rerender } = render(view({ flags: ['feature_flag_008'] }));
    expect(uploadLink()).not.toBeInTheDocument();
    expect(exportLink()).toBeInTheDocument();

    rerender(view({ flags: ['feature_flag_021'] }));
    expect(uploadLink()).toHaveAttribute('href', '/company/migration/performance-history-import');
    expect(exportLink()).not.toBeInTheDocument();
});

test('Murdock service history upload and export follow their own feature flags', async () => {
    const companyId = 'com_b0a2fcda-6eb8-4024-8703-23aa6c53f78e';
    const uploadLink = () => screen.queryByRole('link', { name: /^Service History Upload/ });
    const exportLink = () => screen.queryByRole('link', { name: /^Service History Export/ });
    const { rerender } = render(view({ companyId, flags: ['feature_flag_009'] }));

    expect(await screen.findByRole('link', { name: /^Service History Upload/ }))
        .toHaveAttribute('href', '/company/migration/skimmer-previous-dosages-upload');
    expect(exportLink()).not.toBeInTheDocument();

    rerender(view({ companyId, flags: ['feature_flag_008'] }));
    expect(uploadLink()).not.toBeInTheDocument();
    expect(exportLink()).toHaveAttribute('href', '/company/migration/service-history-export');

    rerender(view({ companyId, flags: ['feature_flag_008', 'feature_flag_009'], canUpload: false }));
    expect(uploadLink()).not.toBeInTheDocument();
    expect(exportLink()).not.toBeInTheDocument();
});
