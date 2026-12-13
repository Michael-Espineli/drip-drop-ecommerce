import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { createUserWithEmailAndPassword, getAuth } from 'firebase/auth';
import { getDocs, runTransaction } from 'firebase/firestore';
import { Context } from '../../context/AuthContext';
import useFeatureFlagDocument from '../../hooks/useFeatureFlagDocument';
import { Protected } from '../../routes/Protected';
import { requestAccountEmail } from '../../utils/accountEmails';
import CompanySelection from '../company/companySelection/CompanySelection';
import SignUp from './SignUp';

jest.mock('../../context/AuthContext', () => ({ Context: require('react').createContext() }));
jest.mock('../../utils/config', () => ({ db: {} }));
jest.mock('../../utils/accountEmails', () => ({ requestAccountEmail: jest.fn() }));
jest.mock('../../hooks/useFeatureFlagDocument', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('firebase/auth', () => ({
    getAuth: jest.fn(),
    createUserWithEmailAndPassword: jest.fn(),
}));
jest.mock('firebase/firestore', () => ({
    doc: (_, ...parts) => parts.join('/'),
    collection: (_, ...parts) => parts.join('/'),
    query: (ref) => ref,
    getDocs: jest.fn(),
    runTransaction: jest.fn(),
}));

const companyRoute = { path: '/company/create-new', role: 'Company' };
const selectorRoute = { path: '/company/selector', role: 'Company' };
const dashboardRoute = { path: '/company/dashboard', role: 'Company' };

function TestApp({ user, accountType, recentlySelectedCompany = '', verifyEmail = false, path = '/signUp' }) {
    const context = {
        user,
        accountType,
        recentlySelectedCompany,
        companyRoleLoaded: true,
        hasCompanyPermission: id => id === '2',
        featureFlagsLoaded: true,
        isFeatureEnabled: (id) => verifyEmail && id === 'feature_flag_013',
    };
    return (
        <Context.Provider value={context}>
            <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
                <Routes>
                    <Route path="/signUp" element={<SignUp />} />
                    <Route path={companyRoute.path} element={<Protected route={companyRoute}><h1>Company details</h1></Protected>} />
                    <Route path={selectorRoute.path} element={<Protected route={selectorRoute}><CompanySelection /></Protected>} />
                    <Route path={dashboardRoute.path} element={<Protected route={dashboardRoute}><h1>{recentlySelectedCompany ? 'Company dashboard' : 'Tech Hub'}</h1></Protected>} />
                </Routes>
            </MemoryRouter>
        </Context.Provider>
    );
}

function change(label, value) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function fillSignup() {
    change('First name', ' Dana ');
    change('Last name', 'Rivera');
    change('Email address', 'dana@example.test');
    change(/^Password/, 'password123');
    change('Confirm password', 'password123');
}

let auth;
let newUser;
let saveProfile;

beforeEach(() => {
    jest.resetAllMocks();
    auth = { currentUser: null };
    newUser = { uid: 'new-owner', email: 'dana@example.test', emailVerified: false, reload: jest.fn() };
    saveProfile = jest.fn();
    getAuth.mockReturnValue(auth);
    getDocs.mockResolvedValue({ docs: [] });
    createUserWithEmailAndPassword.mockImplementation(async () => {
        auth.currentUser = newUser;
        return { user: newUser };
    });
    runTransaction.mockImplementation((_, callback) => callback({
        get: async () => ({ exists: () => false }),
        set: saveProfile,
    }));
    useFeatureFlagDocument.mockReturnValue({ loaded: true, enabled: true });
});

test('signup collects only login details and opens separate company setup after the profile loads', async () => {
    const { rerender } = render(<TestApp />);
    expect(screen.getByRole('heading', { name: 'Create your Drip Drop account' })).toBeInTheDocument();
    expect(screen.queryByLabelText(/phone|company name|address.*company/i)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Redeem an invite' })).toHaveAttribute('href', '/reedemInviteCode');
    fillSignup();
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));

    expect(await screen.findByRole('button', { name: 'Opening company setup…' })).toBeDisabled();
    expect(screen.queryByRole('heading', { name: 'Company details' })).not.toBeInTheDocument();
    expect(createUserWithEmailAndPassword).toHaveBeenCalledWith(auth, newUser.email, 'password123');
    expect(saveProfile).toHaveBeenCalledTimes(1);
    const [path, profile] = saveProfile.mock.calls[0];
    expect(path).toBe('users/new-owner');
    expect(profile).toMatchObject({
        id: 'new-owner', accountType: 'Company', firstName: 'Dana', lastName: 'Rivera', email: newUser.email,
        recentlySelectedCompany: '',
    });
    for (const key of ['phoneNumber', 'companyName', 'address', 'password']) {
        expect(profile).not.toHaveProperty(key);
    }

    rerender(<TestApp user={newUser} accountType="Company" />);
    expect(await screen.findByRole('heading', { name: 'Company details' })).toBeInTheDocument();
});

test('validates matching passwords before creating the login', () => {
    render(<TestApp />);
    fillSignup();
    change('Confirm password', 'different-password');
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Your passwords must match.');
    expect(createUserWithEmailAndPassword).not.toHaveBeenCalled();
});

test('account-only signup goes to the Tech Hub with no company selected even when workspace verification is on', async () => {
    const { rerender } = render(<TestApp verifyEmail />);
    fireEvent.click(screen.getByRole('radio', { name: /Create an account only/ }));
    fillSignup();
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));

    expect(await screen.findByRole('button', { name: 'Opening Tech Hub…' })).toBeDisabled();
    expect(saveProfile).toHaveBeenCalledTimes(1);
    expect(saveProfile).toHaveBeenCalledWith('users/new-owner', expect.objectContaining({ recentlySelectedCompany: '' }));
    rerender(<TestApp user={newUser} accountType="Company" verifyEmail />);
    expect(await screen.findByRole('heading', { name: 'Tech Hub' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Company details' })).not.toBeInTheDocument();
});

test('retries profile creation using the same login if the first save fails', async () => {
    runTransaction.mockRejectedValueOnce(new Error('Temporary Firestore error'));
    const { rerender } = render(<TestApp />);
    fillSignup();
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Try again to finish setting up your account.');
    expect(screen.getByLabelText('Email address')).toHaveValue(newUser.email);
    expect(screen.queryByLabelText('Confirm password')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Finish account setup' }));
    await waitFor(() => expect(saveProfile).toHaveBeenCalledTimes(1));
    expect(createUserWithEmailAndPassword).toHaveBeenCalledTimes(1);
    expect(runTransaction).toHaveBeenCalledTimes(2);
    rerender(<TestApp user={newUser} accountType="Company" />);
    expect(await screen.findByRole('heading', { name: 'Company details' })).toBeInTheDocument();
});

test('email verification resumes company setup with the existing verification controls', async () => {
    auth.currentUser = newUser;
    newUser.reload.mockImplementation(async () => { newUser.emailVerified = true; });
    render(<TestApp user={newUser} accountType="Company" verifyEmail path="/company/create-new" />);
    expect(await screen.findByRole('heading', { name: 'Continue company setup' })).toBeInTheDocument();
    expect(screen.getByText('Verify your email to continue')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Send Verification Email' }));
    await waitFor(() => expect(requestAccountEmail).toHaveBeenCalledWith(auth, { kind: 'verifyEmail', continuePath: '/company/create-new' }));
    const check = screen.getByRole('button', { name: 'I Verified, Check Again' });
    await waitFor(() => expect(check).toBeEnabled());
    fireEvent.click(check);
    expect(await screen.findByRole('heading', { name: 'Company details' })).toBeInTheDocument();
});

test('an existing company user opening signup lands on their dashboard', async () => {
    auth.currentUser = newUser;
    render(<TestApp user={newUser} accountType="Company" recentlySelectedCompany="existing" />);
    expect(await screen.findByRole('heading', { name: 'Company dashboard' })).toBeInTheDocument();
    expect(createUserWithEmailAndPassword).not.toHaveBeenCalled();
    expect(runTransaction).not.toHaveBeenCalled();
});

test('a selected company still requires email verification and keeps the original URL', async () => {
    auth.currentUser = newUser;
    render(<TestApp user={newUser} accountType="Company" recentlySelectedCompany="existing" verifyEmail path="/company/dashboard?tab=jobs#upcoming" />);
    expect(await screen.findByText('Verify your email to access a company')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Company dashboard' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Send Verification Email' }));
    await waitFor(() => expect(requestAccountEmail).toHaveBeenCalledWith(auth, { kind: 'verifyEmail', continuePath: '/company/dashboard?tab=jobs#upcoming' }));
});

test('keeps the launch gate and invite link', () => {
    useFeatureFlagDocument.mockReturnValue({ loaded: true, enabled: false });
    render(<TestApp />);
    expect(screen.getByText('Drip Drop signup opens soon')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create account' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Redeem an invite' })).toHaveAttribute('href', '/reedemInviteCode');
});
