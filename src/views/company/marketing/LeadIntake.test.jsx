import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
jest.mock('./LeadFollowUp', () => () => <h3>Sales Follow-up</h3>);
jest.mock('./LeadCustomerLink', () => () => <button type="button">Link Existing Customer</button>);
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
        deleteField: () => 'delete-field',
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
    expect(screen.getByRole('link', { name: /Back to Leads/ })).toHaveAttribute('href', '/company/leads');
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

test('links back to company settings when opened from Configuration', async () => {
    open({ pathname: '/company/leads/settings', state: { fromCompanySettings: true } });
    await screen.findByLabelText('Questions');
    expect(screen.getByRole('link', { name: /Back to Settings/ })).toHaveAttribute('href', '/company/settings');
});

test('a new lead starts with all prompts in one editable private notes field', async () => {
    const prompts = ['Name:', 'Phone Number:', 'Email:', 'Address:', 'What kind of service do they want?'];
    documents[settingsPath] = { questions: prompts };
    open('/company/leads/new');
    const notes = screen.getByRole('textbox', { name: 'Company Private Notes' });
    await waitFor(() => expect(notes).toHaveValue(prompts.join('\n')));
    expect(within(screen.getByRole('region', { name: 'Company Private Notes' })).getAllByRole('textbox')).toHaveLength(1);
    change(screen.getByLabelText('Name'), 'Riley');
    change(screen.getByLabelText('Service Name'), 'Pool service');
    change(screen.getByLabelText('Shared Description'), 'Shared summary');
    fireEvent.click(screen.getByRole('button', { name: 'Add Lead' }));
    expect(toast.error).toHaveBeenCalledWith('Add company private notes before creating the lead.');
    expect(batch.commit).not.toHaveBeenCalled();

    const answeredNotes = `Name: Riley\n${prompts.slice(1).join('\n')} Weekly maintenance\n\nCall after 3.`;
    change(notes, answeredNotes);
    fireEvent.click(screen.getByRole('button', { name: 'Add Lead' }));
    await screen.findByRole('heading', { name: 'Leads' });

    const [request, privateNotes] = batch.set.mock.calls;
    expect(request[0]).toMatch(/^homeownerServiceRequests\/hosr_/);
    expect(request[1]).toHaveProperty('serviceDescription', 'Shared summary');
    expect(request[1]).not.toHaveProperty('notes');
    expect(request[1]).not.toHaveProperty('intakeAnswers');
    expect(privateNotes[0]).toBe(`companies/company/leadPrivateNotes/${request[1].id}`);
    expect(privateNotes[1]).toMatchObject({ notes: answeredNotes, visibility: 'companyOnly' });
    expect(privateNotes[1]).not.toHaveProperty('intakeAnswers');
    expect(batch.commit).toHaveBeenCalledTimes(1);
});

test('a company without a template can still create a lead with free-form notes', async () => {
    delete documents[settingsPath];
    open('/company/leads/new');
    const add = screen.getByRole('button', { name: 'Add Lead' });
    await waitFor(() => expect(add).toBeEnabled());
    const notes = screen.getByRole('textbox', { name: 'Company Private Notes' });
    expect(notes).toHaveValue('');
    change(screen.getByLabelText('Name'), 'Riley');
    change(screen.getByLabelText('Service Name'), 'Pool service');
    change(notes, 'Prefers afternoons');
    fireEvent.click(add);
    await screen.findByRole('heading', { name: 'Leads' });
    expect(batch.set.mock.calls[1][1]).toHaveProperty('notes', 'Prefers afternoons');
    expect(batch.set.mock.calls[1][1]).not.toHaveProperty('intakeAnswers');
});

test('adds the template to an existing lead without replacing legacy notes or sales follow-up', async () => {
    documents[privatePath] = { notes: 'Original notes', salesFollowUp: { nextAction: 'Call' } };
    open('/company/leads/existing');
    const add = await screen.findByRole('button', { name: 'Add Intake Questions' });
    const notes = screen.getByRole('textbox', { name: 'Company Private Notes' });
    expect(notes).toHaveValue('Original notes');
    fireEvent.click(add);
    expect(notes).toHaveFocus();
    expect(notes).toHaveValue(`${question}\n${secondQuestion}\n\nOriginal notes`);
    expect(screen.queryByRole('button', { name: 'Add Intake Questions' })).not.toBeInTheDocument();
    const answeredNotes = `${question}\n${secondQuestion} Saltwater\n\nOriginal notes`;
    change(notes, answeredNotes);
    fireEvent.click(screen.getByRole('button', { name: 'Save Notes' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Private notes saved.'));

    const [path, payload, options] = setDoc.mock.calls[0];
    expect(path).toBe(privatePath);
    expect(options).toEqual({ merge: true });
    expect(payload).toHaveProperty('notes', answeredNotes);
    expect(payload).not.toHaveProperty('intakeAnswers');
    expect(payload).not.toHaveProperty('salesFollowUp');
});

test('lead detail uses the record header and groups the homeowner and site in the left column', async () => {
    documents[requestPath] = {
        ...lead, publicLeadIntake: { serviceType: 'Pool cleaning' },
        homeownerEmail: 'riley@example.test', serviceLocationAddress: { streetAddress: '12 Sample Lane' },
    };
    open('/company/leads/existing', ['610', '612', '614', '10']);
    const notes = await screen.findByRole('region', { name: 'Company Private Notes' });
    const stageControls = screen.getByRole('group', { name: 'Lead Stage' });
    const leftColumn = screen.getByRole('region', { name: 'Lead and customer details' });
    const recordHeader = screen.getByRole('banner');
    expect(within(recordHeader).getByRole('heading', { name: 'Riley' })).toBeInTheDocument();
    expect(within(recordHeader).getByRole('link', { name: 'Back to Leads' })).toHaveAttribute('href', '/company/leads');
    expect(within(stageControls).getAllByRole('button').map(button => button.textContent)).toEqual([
        'Pending', 'In Progress', 'Completed', 'Cancelled',
    ]);
    expect(within(stageControls).getByRole('button', { name: 'Pending', pressed: true })).toBeInTheDocument();
    const customer = within(leftColumn).getByRole('region', { name: 'Customer & Service Location' });
    expect(within(customer).getByText('Riley')).toBeInTheDocument();
    expect(within(customer).getByText('riley@example.test')).toBeInTheDocument();
    expect(within(customer).getByText('12 Sample Lane')).toBeInTheDocument();
    expect(within(customer).getByRole('button', { name: 'Link Existing Customer' })).toBeInTheDocument();
    expect(leftColumn).toContainElement(screen.getByLabelText('Shared Description'));
    expect(leftColumn).toContainElement(screen.getByRole('heading', { name: 'Lead Info' }));
    expect(leftColumn).not.toContainElement(screen.getByRole('heading', { name: 'Sales Follow-up' }));
    const sections = [
        ...['Lead Stage', 'Customer & Service Location', 'Linked Work'].map(name =>
            screen.getByRole('heading', { name })
        ),
        screen.getByLabelText('Shared Description'),
        screen.getByRole('heading', { name: 'Lead Info' }),
        screen.getByRole('heading', { name: 'Sales Follow-up' }),
        screen.getByRole('heading', { name: 'Public Intake Details' }),
        notes,
    ];
    sections.slice(1).forEach((section, index) => {
        expect(sections[index].compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });
});

test('legacy answers and notes appear in the same box for read-only staff', async () => {
    documents[privatePath] = { notes: 'Original notes', intakeAnswers: [{ question: 'Previous wording?', answer: 'Already answered' }] };
    open('/company/leads/existing', ['610']);
    const notes = await screen.findByRole('textbox', { name: 'Company Private Notes' });
    expect(notes).toHaveValue('Previous wording? Already answered\n\nOriginal notes');
    expect(notes).toHaveAttribute('readonly');
    expect(within(screen.getByRole('region', { name: 'Company Private Notes' })).getAllByRole('textbox')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Save Notes' })).not.toBeInTheDocument();
});

test('saving changes to legacy notes stores one text value and removes the old answer array', async () => {
    documents[privatePath] = { notes: 'Original notes', intakeAnswers: [{ question: 'Previous wording?', answer: 'Already answered' }] };
    open('/company/leads/existing');
    const notes = await screen.findByRole('textbox', { name: 'Company Private Notes' });
    const editedNotes = `${notes.value}\nCall Friday`;
    change(notes, editedNotes);
    fireEvent.click(screen.getByRole('button', { name: 'Save Notes' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Private notes saved.'));
    expect(setDoc).toHaveBeenCalledWith(privatePath, expect.objectContaining({ notes: editedNotes, intakeAnswers: 'delete-field' }), { merge: true });
    expect(notes).toHaveValue('Previous wording? Already answered\n\nOriginal notes\nCall Friday');
});

test('editing shared details leaves saved questions and notes untouched', async () => {
    documents[privatePath] = { notes: 'Original notes', intakeAnswers: [{ question: 'Previous wording?', answer: 'Already answered' }] };
    open('/company/leads/existing/edit');
    expect(await screen.findByRole('textbox', { name: 'Company Private Notes' })).toHaveValue('Previous wording? Already answered\n\nOriginal notes');
    change(screen.getByLabelText('Shared Description'), 'New shared summary');
    fireEvent.click(screen.getByRole('button', { name: 'Save Lead' }));
    await waitFor(() => expect(batch.commit).toHaveBeenCalled());
    expect(batch.update).toHaveBeenCalledWith(requestPath, expect.objectContaining({ serviceDescription: 'New shared summary' }));
    expect(batch.set).not.toHaveBeenCalled();
    await screen.findByRole('button', { name: 'Save Notes' });
});
