import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { getDoc, getDocs, setDoc, writeBatch } from 'firebase/firestore';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import toast from 'react-hot-toast';
import { Context } from '../../../context/AuthContext';
import AddLead from './AddLead';
import LeadDetail from './LeadDetail';
import LeadSettings from './LeadSettings';

jest.mock('../../../context/AuthContext', () => ({ Context: require('react').createContext({}) }));
jest.mock('../../../utils/config', () => ({ db: {}, functions: {} }));
jest.mock('../../components/AddressAutocomplete', () => () => null);
jest.mock('./LeadFollowUp', () => () => null);
jest.mock('./LeadCustomerLink', () => () => null);
jest.mock('./LeadCancellationDialog', () => () => null);
jest.mock('../sales/components/ServiceAgreementSendDialog', () => () => null);
jest.mock('firebase/firestore', () => {
    const db = {};
    return {
        getFirestore: () => db,
        doc: (_, ...parts) => parts.join('/'),
        collection: (_, ...parts) => parts.join('/'),
        query: (path) => path,
        where: jest.fn(),
        getDocs: jest.fn(),
        getDoc: jest.fn(),
        writeBatch: jest.fn(),
        setDoc: jest.fn(),
        serverTimestamp: () => 'server-time',
    };
});
jest.mock('react-hot-toast', () => ({ error: jest.fn(), loading: jest.fn(), success: jest.fn() }));

const settingsPath = 'companies/company/settings/leadIntake';
const privatePath = 'companies/company/leadPrivateNotes/existing';
const requestPath = 'homeownerServiceRequests/existing';
const question = 'When would you like to start?';
const secondQuestion = 'What type of pool do you have?';
const lead = { companyId: 'company', homeownerName: 'Riley', serviceName: 'Pool service', serviceDescription: 'Shared summary', status: 'Pending' };
const batch = { set: jest.fn(), update: jest.fn(), commit: jest.fn() };
let documents;

const open = (path, permissions = ['610', '612', '614', '900']) => render(
    <Context.Provider value={{ recentlySelectedCompany: 'company', companyRoleLoaded: true, user: { uid: 'staff' }, hasCompanyPermission: (id) => permissions.includes(id) }}>
        <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
            <Routes>
                <Route path="/company/leads" element={<h1>Leads</h1>} />
                <Route path="/company/leads/settings" element={<LeadSettings />} />
                <Route path="/company/leads/new" element={<AddLead />} />
                <Route path="/company/leads/:leadId" element={<LeadDetail />} />
                <Route path="/company/leads/:leadId/edit" element={<AddLead />} />
            </Routes>
        </MemoryRouter>
    </Context.Provider>
);

const change = (field, value) => fireEvent.change(field, { target: { value } });

beforeEach(() => {
    jest.clearAllMocks();
    documents = { [settingsPath]: { questions: [question, secondQuestion] }, [requestPath]: lead };
    getDoc.mockImplementation(async (path) => ({ exists: () => Boolean(documents[path]), data: () => documents[path], id: path.split('/').pop() }));
    getDocs.mockResolvedValue({ empty: true, docs: [] });
    setDoc.mockResolvedValue(undefined);
    writeBatch.mockReturnValue(batch);
    batch.commit.mockResolvedValue(undefined);
});

test('saves an ordered company template and allows clearing it', async () => {
    open('/company/leads/settings');
    const field = await screen.findByLabelText('Questions');
    const save = screen.getByRole('button', { name: 'Save Lead Settings' });
    expect(field).toHaveValue(`${question}\n${secondQuestion}`);

    change(field, ` ${secondQuestion} \n\n ${question} `);
    fireEvent.click(save);
    await waitFor(() => expect(field).toBeEnabled());
    expect(setDoc).toHaveBeenLastCalledWith(settingsPath, { questions: [secondQuestion, question], updatedAt: 'server-time' }, { merge: true });
    expect(field).toHaveValue(`${secondQuestion}\n${question}`);

    change(field, '');
    fireEvent.click(save);
    await waitFor(() => expect(field).toBeEnabled());
    expect(setDoc).toHaveBeenLastCalledWith(settingsPath, { questions: [], updatedAt: 'server-time' }, { merge: true });
});

test('a new lead can be saved with a partial questionnaire and keeps answers private', async () => {
    open('/company/leads/new');
    const firstAnswer = await screen.findByLabelText(question);
    change(screen.getByLabelText('Name'), 'Riley');
    change(screen.getByLabelText('Service Name'), 'Pool service');
    change(screen.getByLabelText('Shared Description'), 'Shared summary');
    fireEvent.click(screen.getByRole('button', { name: 'Add Lead' }));
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('Answer an intake question'));
    expect(batch.commit).not.toHaveBeenCalled();

    change(firstAnswer, 'Next week');
    fireEvent.click(screen.getByRole('button', { name: 'Add Lead' }));
    await screen.findByRole('heading', { name: 'Leads' });

    const [request, privateNotes] = batch.set.mock.calls;
    expect(request[0]).toMatch(/^homeownerServiceRequests\/hosr_/);
    expect(request[1]).toHaveProperty('serviceDescription', 'Shared summary');
    expect(request[1]).not.toHaveProperty('intakeAnswers');
    expect(privateNotes[0]).toBe(`companies/company/leadPrivateNotes/${request[1].id}`);
    expect(privateNotes[1]).toMatchObject({ notes: '', visibility: 'companyOnly', intakeAnswers: [
        { question, answer: 'Next week' },
        { question: secondQuestion, answer: '' },
    ] });
    expect(batch.commit).toHaveBeenCalledTimes(1);
});

test('a company without a template can still create a lead with free-form notes', async () => {
    delete documents[settingsPath];
    open('/company/leads/new');
    const add = screen.getByRole('button', { name: 'Add Lead' });
    await waitFor(() => expect(add).toBeEnabled());
    expect(screen.queryByRole('group', { name: 'Intake Questions' })).not.toBeInTheDocument();
    change(screen.getByLabelText('Name'), 'Riley');
    change(screen.getByLabelText('Service Name'), 'Pool service');
    change(screen.getByLabelText('Company Private Notes'), 'Prefers afternoons');
    fireEvent.click(add);
    await screen.findByRole('heading', { name: 'Leads' });
    expect(batch.set.mock.calls[1][1]).toHaveProperty('notes', 'Prefers afternoons');
    expect(batch.set.mock.calls[1][1]).not.toHaveProperty('intakeAnswers');
});

test('adds the template to an existing lead without replacing legacy notes or sales follow-up', async () => {
    documents[privatePath] = { notes: 'Original notes', salesFollowUp: { nextAction: 'Call' } };
    open('/company/leads/existing');
    const add = await screen.findByRole('button', { name: 'Add Intake Questions' });
    expect(screen.getByLabelText('Company Private Notes')).toHaveValue('Original notes');
    fireEvent.click(add);
    expect(screen.getByLabelText(question)).toHaveFocus();
    expect(screen.getByLabelText('Additional Notes')).toHaveValue('Original notes');
    change(screen.getByLabelText(secondQuestion), 'Saltwater');
    fireEvent.click(screen.getByRole('button', { name: 'Save Notes' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Private notes saved.'));

    const [path, payload, options] = setDoc.mock.calls[0];
    expect(path).toBe(privatePath);
    expect(options).toEqual({ merge: true });
    expect(payload).toHaveProperty('intakeAnswers', [{ question, answer: '' }, { question: secondQuestion, answer: 'Saltwater' }]);
    expect(payload).not.toHaveProperty('notes');
    expect(payload).not.toHaveProperty('salesFollowUp');
});

test('saved questions survive template changes and are visible to read-only staff', async () => {
    documents[privatePath] = { notes: 'Original notes', intakeAnswers: [{ question: 'Previous wording?', answer: 'Already answered' }] };
    open('/company/leads/existing', ['610']);
    const answer = await screen.findByLabelText('Previous wording?');
    expect(answer).toHaveValue('Already answered');
    expect(answer).toHaveAttribute('readonly');
    expect(screen.queryByLabelText(question)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save Notes' })).not.toBeInTheDocument();
});

test('editing shared details leaves saved questions and notes untouched', async () => {
    documents[privatePath] = { notes: 'Original notes', intakeAnswers: [{ question: 'Previous wording?', answer: 'Already answered' }] };
    open('/company/leads/existing/edit');
    expect(await screen.findByLabelText('Previous wording?')).toHaveValue('Already answered');
    change(screen.getByLabelText('Shared Description'), 'New shared summary');
    fireEvent.click(screen.getByRole('button', { name: 'Save Lead' }));
    await waitFor(() => expect(batch.commit).toHaveBeenCalled());
    expect(batch.update).toHaveBeenCalledWith(requestPath, expect.objectContaining({ serviceDescription: 'New shared summary' }));
    expect(batch.set).not.toHaveBeenCalled();
    await screen.findByRole('button', { name: 'Save Notes' });
});
