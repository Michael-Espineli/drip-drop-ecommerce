import React from 'react';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { getDoc } from 'firebase/firestore';
import { Context } from '../../../context/AuthContext';
import CompanySettings from './CompanySettings';

jest.mock('../../../context/AuthContext', () => ({ Context: require('react').createContext() }));
jest.mock('../../../utils/config', () => ({ db: {} }));
jest.mock('firebase/firestore', () => ({
    doc: jest.fn(),
    getDoc: jest.fn(),
}));

beforeEach(() => {
    getDoc.mockResolvedValue({ exists: () => false });
});

const view = ({
    flags = [], loaded = true, canAccessAccounting = true, canConfigureCompany = true, canConfigureEmail = true,
    canManageJobTemplates = true, canUpload = true, companyId,
} = {}) => (
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Context.Provider value={{
            companyRoleLoaded: true,
            recentlySelectedCompany: companyId,
            hasCompanyPermission: (permissionId) => ({
                '400': canAccessAccounting, '830': canConfigureEmail, '900': canConfigureCompany, '910': canUpload, '920': canManageJobTemplates,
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

test('External Connections opens admin sign-in for the selected company from Configuration', async () => {
    const { rerender } = render(view({ companyId: 'pool-company' }));
    const configuration = within(screen.getByRole('region', { name: 'Configuration' }));
    const link = await configuration.findByRole('link', { name: /^External Connections/ });
    const destination = new URL(link.getAttribute('href'), 'https://example.test');
    expect(destination.pathname).toBe('/adminSignIn');
    expect(destination.searchParams.get('redirect')).toBe('/admin/company/detail/pool-company#company-email-connections');

    rerender(view({ companyId: 'pool-company', canConfigureEmail: false }));
    expect(configuration.queryByRole('link', { name: /^External Connections/ })).not.toBeInTheDocument();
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
