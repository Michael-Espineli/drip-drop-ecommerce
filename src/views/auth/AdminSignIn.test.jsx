import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { signInWithEmailAndPassword } from 'firebase/auth';
import { Context } from '../../context/AuthContext';
import AdminSignIn from './AdminSignIn';

jest.mock('../../context/AuthContext', () => ({ Context: require('react').createContext() }));
jest.mock('firebase/auth', () => ({ getAuth: jest.fn(), signInWithEmailAndPassword: jest.fn() }));
jest.mock('react-hot-toast', () => ({ success: jest.fn(), error: jest.fn() }));

function Destination() {
    const { pathname, hash } = useLocation();
    return <p>{pathname + hash}</p>;
}

function openSignIn(redirect, accountType) {
    return (
        <Context.Provider value={{ accountType }}>
            <MemoryRouter initialEntries={[`/adminSignIn?redirect=${encodeURIComponent(redirect)}`]}
                future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
                <Routes>
                    <Route path="/adminSignIn" element={<AdminSignIn />} />
                    <Route path="/admin/company/detail/:companyId" element={<Destination />} />
                    <Route path="/admin/dashboard" element={<Destination />} />
                </Routes>
            </MemoryRouter>
        </Context.Provider>
    );
}

test('the Settings shortcut waits for an admin session and opens the company connection section', async () => {
    const target = '/admin/company/detail/pool-company#company-email-connections';
    const { rerender } = render(openSignIn(target, 'Company'));
    expect(screen.getByRole('heading', { name: 'Administrator Access' })).toBeInTheDocument();
    rerender(openSignIn(target, 'Admin'));
    expect(await screen.findByText(target)).toBeInTheDocument();
});

test('an external return address falls back to the admin dashboard', async () => {
    signInWithEmailAndPassword.mockResolvedValue({});
    render(openSignIn('//example.test/admin/company/detail/pool-company#company-email-connections'));
    fireEvent.change(screen.getByPlaceholderText('Email address'), { target: { value: 'admin@dripdrop-poolapp.com' } });
    fireEvent.change(screen.getByPlaceholderText('Password'), { target: { value: 'fake-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
    expect(await screen.findByText('/admin/dashboard')).toBeInTheDocument();
});
