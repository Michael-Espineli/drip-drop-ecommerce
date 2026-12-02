import React, { Suspense } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { deleteDoc, getDocFromServer, getDocs, getDocsFromServer, runTransaction, setDoc, updateDoc } from 'firebase/firestore';
import { Context } from '../context/AuthContext';
import { Protected } from './Protected';
import { sellerRoutes } from './routes/sellerRoutes';

jest.mock('../context/AuthContext', () => ({ Context: require('react').createContext() }));
jest.mock('../utils/config', () => ({ db: {} }));
jest.mock('../utils/appDialog', () => ({ appConfirm: async () => true }));
jest.mock('firebase/auth', () => ({ getAuth: () => ({ currentUser: null }) }));
jest.mock('firebase/firestore', () => ({
    collection: (_, ...parts) => parts.at(-1) === 'items' && parts.at(-2) === 'onboardingChecklist'
        ? { path: parts.join('/'), parent: parts.slice(0, -1).join('/') }
        : parts.join('/'),
    doc: (parent, id = 'new-step') => ({ id, path: `${parent.path || parent}/${id}` }),
    deleteDoc: jest.fn(),
    getDocFromServer: jest.fn(),
    getDocs: jest.fn(),
    getDocsFromServer: jest.fn(),
    orderBy: jest.fn(),
    query: (ref) => ref,
    runTransaction: jest.fn(),
    serverTimestamp: () => 'server-time',
    setDoc: jest.fn(),
    updateDoc: jest.fn(),
}));

const oldPath = '/company/settings/onboarding-checklist';
const userPath = '/company/settings/user-onboarding-checklist';
const customerPath = '/company/settings/customer-onboarding-pipeline';
const matrixPath = '/company/companyUsers/onboarding-matrix';
const userItems = 'companies/company/settings/onboardingChecklist/items';
const userTemplate = { path: userItems, parent: 'companies/company/settings/onboardingChecklist' };
const pipelineItems = 'companies/company/settings/customerPipeline/items';
const leadSources = 'companies/company/settings/customerPipeline/leadSources';

const onboardingRoutes = sellerRoutes.filter(({ path }) => [oldPath, userPath, customerPath, matrixPath].includes(path));

function SignInDestination() {
    const { search } = useLocation();
    return <p>{new URLSearchParams(search).get('redirect')}</p>;
}

function renderRoute(path, permissions, signedIn = true) {
    return render(
        <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
            <Context.Provider value={{
                user: signedIn ? { uid: 'manager', emailVerified: true } : null,
                accountType: 'Company',
                recentlySelectedCompany: 'company',
                companyRoleLoaded: true,
                hasCompanyPermission: (permission) => permissions.includes(permission),
                featureFlagsLoaded: true,
                isFeatureEnabled: () => false,
            }}>
                <Suspense fallback={null}>
                    <Routes>
                        {onboardingRoutes.map((route) => (
                            <Route key={route.path} path={route.path} element={<Protected route={route}>{route.element}</Protected>} />
                        ))}
                        <Route path="/company/dashboard" element={<h1>Dashboard</h1>} />
                        <Route path="/signIn" element={<SignInDestination />} />
                    </Routes>
                </Suspense>
            </Context.Provider>
        </MemoryRouter>
    );
}

beforeEach(() => {
    getDocs.mockReset();
    getDocsFromServer.mockReset();
    setDoc.mockReset();
    updateDoc.mockReset();
    deleteDoc.mockReset();
    runTransaction.mockReset();
    getDocFromServer.mockResolvedValue({ data: () => ({ templateInitialized: true }) });
    const data = {
        [userItems]: { name: 'Confirm work email' },
        [pipelineItems]: { title: 'Review site access' },
        [leadSources]: { name: 'Local referral' },
    };
    getDocs.mockImplementation(async (ref) => ({
        docs: data[ref] ? [{ id: 'saved-item', data: () => data[ref] }] : [],
        empty: !data[ref],
    }));
    getDocsFromServer.mockImplementation(({ path }) => getDocs(path));
});

test.each([userPath, oldPath])('the user checklist at %s loads only user template items', async (path) => {
    renderRoute(path, ['900']);

    expect(await screen.findByRole('heading', { level: 1, name: 'User Onboarding Checklist' })).toBeInTheDocument();
    expect(await screen.findByText('Confirm work email')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to Settings' })).toHaveAttribute('href', '/company/settings');
    expect(screen.queryByRole('button', { name: 'New Pipeline Item' })).not.toBeInTheDocument();
    expect(getDocs.mock.calls).toEqual([[userItems]]);
});

test.each([
    [customerPath, '634'],
    [`${oldPath}#customer-pipeline`, '900'],
    [oldPath, '634'],
])('the customer pipeline at %s loads only customer settings for permission %s', async (path, permission) => {
    renderRoute(path, [permission]);

    expect(await screen.findByRole('heading', { level: 1, name: 'Customer Onboarding Pipeline' })).toBeInTheDocument();
    expect(await screen.findByText('Review site access')).toBeInTheDocument();
    expect(screen.getByText('Local referral')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to Settings' })).toHaveAttribute('href', '/company/settings');
    expect(screen.queryByRole('button', { name: 'Add User Defaults' })).not.toBeInTheDocument();
    expect(getDocs.mock.calls).toEqual([[pipelineItems], [leadSources]]);
});

test.each([[userPath, '634'], [customerPath, '800']])('the route %s is closed to permission %s', async (path, permission) => {
    renderRoute(path, [permission]);

    expect(await screen.findByRole('heading', { name: 'Dashboard' })).toBeInTheDocument();
    expect(getDocs).not.toHaveBeenCalled();
});

test('sign-in preserves old links to the customer pipeline', async () => {
    const path = `${oldPath}#customer-pipeline`;
    renderRoute(path, [], false);

    expect(await screen.findByText(path)).toBeInTheDocument();
});

test('the user onboarding settings page edits the standard company step and whether it copies', async () => {
    updateDoc.mockResolvedValue(undefined);
    renderRoute(userPath, ['900']);

    const edit = await screen.findByRole('button', { name: 'Edit Confirm work email' });
    expect(screen.queryByLabelText('Name')).not.toBeInTheDocument();
    fireEvent.click(edit);
    const dialog = within(screen.getByRole('dialog', { name: 'Edit Template Step' }));
    fireEvent.change(dialog.getByLabelText('Name'), { target: { value: 'Confirm company email' } });
    fireEvent.click(dialog.getByRole('checkbox', { name: 'Include when copying the template' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Save Template Step' }));

    await waitFor(() => expect(updateDoc).toHaveBeenCalledWith(
        { id: 'saved-item', path: `${userItems}/saved-item` },
        expect.objectContaining({ name: 'Confirm company email', active: false }),
    ));
    expect(await screen.findByRole('heading', { name: 'Confirm company email' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

test('starter steps are saved as editable items and deleting the last step stays empty after reopening settings', async () => {
    let metadata;
    const steps = new Map();
    const metadataSnapshot = () => ({ data: () => metadata });
    getDocFromServer.mockImplementation(async () => metadataSnapshot());
    getDocsFromServer.mockImplementation(async () => ({
        empty: steps.size === 0,
        docs: Array.from(steps, ([id, step]) => ({ id, data: () => step })),
    }));
    runTransaction.mockImplementation((_, work) => work({
        get: async () => metadataSnapshot(),
        set: (ref, value) => {
            if (ref === userTemplate.parent) metadata = value;
            else steps.set(ref.id, value);
        },
    }));
    deleteDoc.mockImplementation(async ({ id }) => { steps.delete(id); });
    const view = renderRoute(userPath, ['900']);
    const editDefault = await screen.findByRole('button', { name: 'Edit Complete profile' });
    expect(steps.size).toBe(5);
    expect(metadata.templateInitialized).toBe(true);
    fireEvent.click(editDefault);
    expect(within(screen.getByRole('dialog', { name: 'Edit Template Step' })).getByLabelText('Name')).toHaveValue('Complete profile');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    for (const step of [...steps.values()]) {
        const remove = screen.getByRole('button', { name: `Delete ${step.name}` });
        fireEvent.click(remove);
        await waitFor(() => expect(screen.queryByRole('button', { name: `Delete ${step.name}` })).not.toBeInTheDocument());
    }
    expect(await screen.findByText('Your company template is empty.')).toBeInTheDocument();

    view.unmount();
    renderRoute(userPath, ['900']);
    expect(await screen.findByText('Your company template is empty.')).toBeInTheDocument();
    expect(runTransaction).toHaveBeenCalledTimes(1);
    expect(steps.size).toBe(0);
});

test('adding a template step starts with an empty popup and cancel discards the draft', async () => {
    setDoc.mockResolvedValue(undefined);
    renderRoute(userPath, ['900', '260']);
    expect(await screen.findByRole('link', { name: 'Onboarding Matrix' })).toHaveAttribute('href', matrixPath);
    await screen.findByRole('heading', { name: 'Confirm work email' });
    const add = screen.getByRole('button', { name: 'Add Template Step' });
    fireEvent.click(add);
    const editor = within(screen.getByRole('dialog', { name: 'New Template Step' }));
    fireEvent.change(editor.getByLabelText('Name'), { target: { value: 'Discard this draft' } });
    fireEvent.click(editor.getByRole('button', { name: 'Cancel' }));
    expect(setDoc).not.toHaveBeenCalled();
    fireEvent.click(add);
    const freshEditor = within(screen.getByRole('dialog', { name: 'New Template Step' }));
    expect(freshEditor.getByLabelText('Name')).toHaveValue('');
    fireEvent.change(freshEditor.getByLabelText('Name'), { target: { value: 'Complete field training' } });
    fireEvent.click(freshEditor.getByRole('button', { name: 'Save Template Step' }));
    expect(await screen.findByRole('heading', { name: 'Complete field training' })).toBeInTheDocument();
    expect(setDoc).toHaveBeenCalledWith(
        { id: 'new-step', path: `${userItems}/new-step` },
        expect.objectContaining({ name: 'Complete field training', active: true }),
        { merge: true },
    );
});

test('the matrix shows completed, open, missing and previously assigned steps for the selected company', async () => {
    const rosterPath = 'companies/company/companyUsers';
    const fixtures = {
        [userItems]: { profile: { name: 'Current profile setup', sortOrder: 10 }, access: { name: 'Confirm access', sortOrder: 20 } },
        [rosterPath]: {
            amy: { userName: 'Amy Rivera' },
            lee: { userName: 'Lee Santos' },
            pat: { userName: 'Pat Ortiz' },
        },
        [`${rosterPath}/amy/onboardingChecklist`]: {
            'older-copy-id': { templateItemId: 'profile', name: 'Original profile setup', isComplete: true },
            access: { name: 'Confirm access', isComplete: false },
            equipment: { name: 'Equipment orientation', isComplete: true },
        },
        [`${rosterPath}/lee/onboardingChecklist`]: {},
    };
    getDocsFromServer.mockImplementation(async (ref) => {
        const path = ref.path || ref;
        if (!fixtures[path]) throw new Error('Unavailable');
        return { docs: Object.entries(fixtures[path]).map(([id, item]) => ({ id, data: () => item })) };
    });
    renderRoute(matrixPath, ['260']);
    const amy = within(await screen.findByRole('row', { name: /Amy Rivera/ }));
    expect(amy.getByRole('link', { name: 'Amy Rivera' })).toHaveAttribute('href', '/company/companyUsers/amy/onboarding');
    expect(amy.getByText('2 / 3')).toBeInTheDocument();
    expect(amy.getAllByText('Complete')).toHaveLength(2);
    expect(amy.getByText('Open')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /Equipment orientation/ })).toHaveTextContent('Previously assigned');
    expect(screen.queryByRole('columnheader', { name: 'Original profile setup' })).not.toBeInTheDocument();
    expect(within(screen.getByRole('row', { name: /Lee Santos/ })).getAllByText('Missing')).toHaveLength(2);
    expect(screen.getByText('Checklist unavailable')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Progress'), { target: { value: 'Not started' } });
    expect(screen.getByText('1 of 3 users')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Amy Rivera' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search users' }), { target: { value: 'Amy' } });
    expect(screen.getByText('No users match the filters.')).toBeInTheDocument();
});

test('matrix reads require the company user management permission', async () => {
    renderRoute(matrixPath, ['900']);
    expect(await screen.findByRole('heading', { name: 'Dashboard' })).toBeInTheDocument();
    expect(getDocsFromServer).not.toHaveBeenCalled();
});

test('the matrix shows no missing steps when the company template is empty', async () => {
    const rosterPath = 'companies/company/companyUsers';
    getDocsFromServer.mockImplementation(async (ref) => ({
        docs: ref === rosterPath ? [{ id: 'amy', data: () => ({ userName: 'Amy Rivera' }) }] : [],
    }));
    renderRoute(matrixPath, ['260']);

    const amy = within(await screen.findByRole('row', { name: /Amy Rivera/ }));
    expect(amy.getByText('0 / 0')).toBeInTheDocument();
    expect(amy.getByText('No steps')).toBeInTheDocument();
    expect(amy.queryByText('Missing')).not.toBeInTheDocument();
});
