import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { updateDoc } from 'firebase/firestore';
import { Context } from '../../context/AuthContext';
import useCompanyProfile from '../../hooks/useCompanyProfile';
import PublicPage from './PublicPage';

jest.mock('../../context/AuthContext', () => ({ Context: require('react').createContext() }));
jest.mock('../../hooks/useCompanyProfile');
jest.mock('../../utils/config', () => ({ db: {} }));
jest.mock('../components/MultiLocationMap', () => ({ MultiLocationMap: () => null }));
jest.mock('firebase/firestore', () => ({
    doc: (_db, ...path) => path.join('/'),
    serverTimestamp: () => 'timestamp',
    updateDoc: jest.fn().mockResolvedValue(undefined),
}));

test('public page editor displays readable services and accepts a new multiword service', async () => {
    useCompanyProfile.mockReturnValue({
        company: { id: 'pool-care', name: 'Pool Care', services: ['pool_cleaning'] },
    });
    render(
        <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
            <Context.Provider value={{
                recentlySelectedCompany: 'pool-care',
                companyRoleLoaded: true,
                hasCompanyPermission: id => id === '640' || id === '814',
            }}>
                <PublicPage />
            </Context.Provider>
        </MemoryRouter>
    );

    const services = screen.getByRole('textbox', { name: 'Services' });
    const save = screen.getByRole('button', { name: 'Save changes' });
    expect(services).toHaveValue('Pool Cleaning');

    fireEvent.change(screen.getByRole('textbox', { name: 'Bio' }), { target: { value: 'Local pool care.' } });
    fireEvent.click(save);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled());
    expect(updateDoc.mock.calls[0][1]).not.toHaveProperty('services');

    fireEvent.change(services, { target: { value: 'Pool Cleaning, ' } });
    expect(services).toHaveValue('Pool Cleaning, ');
    fireEvent.change(services, { target: { value: 'Pool Cleaning, Spa pH check' } });
    fireEvent.click(save);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled());
    expect(updateDoc).toHaveBeenLastCalledWith('companies/pool-care', expect.objectContaining({
        services: ['pool_cleaning', 'Spa pH check'],
    }));
});

test('the Public Page view grant does not enable saving company information', () => {
    useCompanyProfile.mockReturnValue({ company: { id: 'pool-care', name: 'Pool Care' } });
    render(
        <MemoryRouter>
            <Context.Provider value={{
                recentlySelectedCompany: 'pool-care',
                companyRoleLoaded: true,
                hasCompanyPermission: id => id === '640',
            }}>
                <PublicPage />
            </Context.Provider>
        </MemoryRouter>
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'Bio' }), { target: { value: 'New bio' } });
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
});
