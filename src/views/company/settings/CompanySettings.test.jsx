import React from 'react';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Context } from '../../../context/AuthContext';
import CompanySettings from './CompanySettings';

jest.mock('../../../context/AuthContext', () => ({ Context: require('react').createContext() }));
jest.mock('../../../utils/config', () => ({ db: {} }));

const view = ({ flags = [], loaded = true, canAccessAccounting = true } = {}) => (
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Context.Provider value={{
            companyRoleLoaded: true,
            hasCompanyPermission: (permissionId) => permissionId !== '400' || canAccessAccounting,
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
    render(view());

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
        '/company/settings/customer-onboarding-pipeline',
    ]);
    expect(screen.getByRole('link', { name: /User Onboarding Checklist/ })).toHaveAttribute('href', '/company/settings/user-onboarding-checklist');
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
