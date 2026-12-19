import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { getDocs, onSnapshot, setDoc, updateDoc } from 'firebase/firestore';
import { Context } from '../../../../context/AuthContext';
import ReadingsAndDosages from './ReadingsAndDosages';

jest.mock('../../../../utils/config', () => ({ db: {} }));
jest.mock('../../../../context/AuthContext', () => ({ Context: require('react').createContext({}) }));
jest.mock('react-hot-toast', () => ({ toast: { loading: jest.fn(), success: jest.fn(), error: jest.fn() } }));
jest.mock('firebase/firestore', () => ({
    collection: (_, ...path) => path.join('/'),
    doc: (_, ...path) => path.join('/'),
    query: (ref) => ref,
    orderBy: jest.fn(),
    onSnapshot: jest.fn(),
    getDocs: jest.fn(),
    setDoc: jest.fn(),
    updateDoc: jest.fn(),
}));

const settingsPath = '/company/readingsAndDosages';
const dosageList = `${settingsPath}?tab=Dosages`;
const dosageDetail = `${dosageList}&template=chlorine`;
const record = (id, fields) => ({ id, data: () => fields });

beforeEach(() => {
    jest.clearAllMocks();
    const templates = {
        'companies/company/settings/readings/readings': [record('ph', { name: 'pH' })],
        'companies/company/settings/dosages/dosages': [record('chlorine', {
            name: 'Chlorine',
            cost: '4.50',
            linkedItemId: 'liquid-chlorine',
        })],
    };
    onSnapshot.mockImplementation((path, onNext) => {
        onNext({ docs: templates[path] || [] });
        return jest.fn();
    });
    getDocs.mockResolvedValue({ docs: [
        record('liquid-chlorine', { name: 'Liquid Chlorine', category: 'Chemicals', size: '5 gal', rate: 3000 }),
        record('second-chlorine', { name: 'Second Chlorine', category: 'Chemicals', size: '2 gal', rate: 2000 }),
    ] });
});

const renderSettings = (path = settingsPath) => render(
    <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Context.Provider value={{ recentlySelectedCompany: 'company' }}>
            <Routes>
                <Route path={settingsPath} element={<ReadingsAndDosages />} />
                <Route path="/company/settings" element={<h1>Settings</h1>} />
            </Routes>
        </Context.Provider>
    </MemoryRouter>
);

test('the dosage deep link uses workspace navigation and cancelling an edit returns to details', async () => {
    renderSettings(dosageDetail);

    expect(await screen.findByRole('heading', { level: 1, name: 'Chlorine' })).toHaveClass('workspace-header-title');
    expect(screen.getByRole('link', { name: 'Back to Dosages' })).toHaveAttribute('href', dosageList);
    expect(screen.queryByText('Suggested Cost')).not.toBeInTheDocument();
    expect(screen.getByText('$4.50')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Edit Chlorine' })).toHaveClass('workspace-header-title');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Draft Chlorine' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.getByRole('heading', { level: 1, name: 'Chlorine' })).toBeInTheDocument();
    expect(setDoc).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('link', { name: 'Back to Dosages' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Readings & Dosages' })).toHaveClass('workspace-header-title');
    expect(screen.getByRole('button', { name: 'Dosages' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('link', { name: 'Back to Settings' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
});

test('editing from the dosage list loads linked costs and updates the suggestion as links change', async () => {
    renderSettings(dosageList);
    expect(getDocs).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));

    const cost = screen.getByLabelText('Cost');
    expect(cost).toHaveValue('4.50');
    await waitFor(() => expect(cost).toHaveAccessibleDescription(/Suggested Cost \$6\.00/));

    fireEvent.click(screen.getByRole('button', { name: 'Add Linked Database Product' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Second Chlorine/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));

    expect(cost).toHaveAccessibleDescription(/Suggested Cost \$8\.00.*range \$6\.00 – \$10\.00/);
    expect(cost).toHaveValue('4.50');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Open Chlorine detail' })).toHaveTextContent('1 linked');
    expect(setDoc).not.toHaveBeenCalled();
    expect(updateDoc).not.toHaveBeenCalled();
});

test('saving the dosage form writes the entered cost and product links', async () => {
    renderSettings(dosageList);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add Linked Database Product' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: /Second Chlorine/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    fireEvent.change(screen.getByLabelText('Cost'), { target: { value: '7.25' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Template' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'Chlorine' })).toBeInTheDocument();
    expect(setDoc).toHaveBeenCalledWith('companies/company/settings/dosages/dosages/chlorine', expect.objectContaining({
        cost: '7.25',
        costCents: 725,
        linkedItemIds: ['liquid-chlorine', 'second-chlorine'],
    }), { merge: true });
});

test('reading forms use Cancel and the universal picker returns to the active list', () => {
    renderSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Edit pH' })).toBeInTheDocument();
    expect(screen.queryByText('Suggested Cost')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    fireEvent.click(screen.getByRole('button', { name: 'Add From Universal' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Add Reading From Universal' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Create Custom' }));
    expect(screen.getByRole('heading', { level: 1, name: 'New Reading' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Add Reading From Universal' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: 'Back to Readings' }));
    expect(screen.getByRole('button', { name: 'Open pH detail' })).toBeInTheDocument();
});
