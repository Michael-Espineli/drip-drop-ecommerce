import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { getDoc } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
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
    query: ref => ref,
    getDoc: jest.fn(),
    getDocs: async () => [],
}));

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

    render(
        <MemoryRouter initialEntries={['/admin/company/detail/pool-co']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
            <Context.Provider value={{ user: { uid: 'admin' } }}>
                <Routes><Route path="/admin/company/detail/:companyId" element={<CompanyDetailView />} /></Routes>
            </Context.Provider>
        </MemoryRouter>,
    );

    const mode = await screen.findByLabelText('Customer Limit Override');
    const submit = screen.getByRole('button', { name: 'Save Customer Limit Override' });
    expect(mode).toHaveValue('on');
    expect(submit).toBeDisabled();

    fireEvent.change(mode, { target: { value: 'until' } });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Last day of override'), { target: { value: '2027-04-01' } });
    fireEvent.click(submit);
    await waitFor(() => expect(submit).toBeDisabled());
    expect(httpsCallable).toHaveBeenCalledWith(expect.anything(), 'updateCompanyAdminFlags');
    expect(save).toHaveBeenLastCalledWith({
        companyId: 'pool-co', idToken: 'admin-token', customerLimitOverride: { mode: 'until', throughDate: '2027-04-01' },
    });

    fireEvent.change(mode, { target: { value: 'off' } });
    expect(screen.queryByLabelText('Last day of override')).not.toBeInTheDocument();
    fireEvent.click(submit);
    await waitFor(() => expect(submit).toBeDisabled());
    expect(save).toHaveBeenLastCalledWith({ companyId: 'pool-co', idToken: 'admin-token', customerLimitOverride: { mode: 'off' } });
});
