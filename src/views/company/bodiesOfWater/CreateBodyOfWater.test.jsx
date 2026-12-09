import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { getDoc, runTransaction } from 'firebase/firestore';
import toast from 'react-hot-toast';
import { Context } from '../../../context/AuthContext';
import CreateBodyOfWater from './CreateBodyOfWater';

jest.mock('../../../context/AuthContext', () => ({ Context: require('react').createContext({}) }));
jest.mock('../../../utils/config', () => ({ db: {} }));
jest.mock('../../../utils/universalEquipmentSuggestions', () => ({ queueUniversalEquipmentSuggestion: jest.fn() }));
jest.mock('../../components/equipment/EquipmentCatalogPicker', () => () => null);
jest.mock('react-hot-toast', () => ({ loading: jest.fn(), success: jest.fn(), error: jest.fn() }));
jest.mock('firebase/firestore', () => ({
    doc: (_, ...parts) => parts.join('/'),
    getDoc: jest.fn(),
    runTransaction: jest.fn(),
    arrayUnion: (...ids) => ids,
}));

const locationPath = 'companies/company/serviceLocations/site';
const location = { customerId: 'customer', nickName: 'Backyard' };
const snapshot = (id, data) => ({ id, exists: () => Boolean(data), data: () => data });
let transaction;

beforeEach(() => {
    jest.clearAllMocks();
    getDoc.mockImplementation(async (path) => path === locationPath
        ? snapshot('site', location)
        : snapshot('customer', { firstName: 'Taylor' }));
    transaction = {
        get: jest.fn().mockResolvedValue(snapshot('site', location)),
        set: jest.fn(),
        update: jest.fn(),
    };
    runTransaction.mockImplementation((db, callback) => callback(transaction));
});

async function open(permissions = ['52', '62']) {
    const context = {
        recentlySelectedCompany: 'company',
        companyRoleLoaded: true,
        hasCompanyPermission: (id) => permissions.includes(id),
    };
    render(
        <Context.Provider value={context}>
            <MemoryRouter initialEntries={['/company/bodiesOfWater/createNew/customer/site']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
                <Routes>
                    <Route path="/company/bodiesOfWater/createNew/:customerId/:serviceLocationId" element={<CreateBodyOfWater />} />
                    <Route path="/company/bodiesOfWater/detail/:bodyOfWaterId" element={<h1>Saved body of water</h1>} />
                </Routes>
            </MemoryRouter>
        </Context.Provider>
    );
    const submit = screen.getByRole('button', { name: 'Create Body of Water' });
    await waitFor(() => expect(submit).toBeEnabled());
    return submit;
}

test('turning off default equipment removes the required filter fields and saves to the chosen location', async () => {
    const submit = await open();
    expect(screen.getByLabelText('Last Service Date')).toBeRequired();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Add default equipment' }));
    expect(screen.queryByLabelText('Last Service Date')).not.toBeInTheDocument();
    fireEvent.click(submit);

    expect(await screen.findByRole('heading', { name: 'Saved body of water' })).toBeInTheDocument();
    expect(transaction.set).toHaveBeenCalledTimes(1);
    const [path, body] = transaction.set.mock.calls[0];
    expect(path).toBe(`companies/company/bodiesOfWater/${body.id}`);
    expect(body).toMatchObject({ name: 'Main', customerId: 'customer', serviceLocationId: 'site' });
    expect(transaction.update).toHaveBeenCalledWith(locationPath, { bodiesOfWaterId: [body.id] });
});

test('a body-of-water creator can save without equipment access and preserves a legacy location link', async () => {
    transaction.get.mockResolvedValue(snapshot('site', { ...location, bodiesOfWaterId: 'older-pool' }));
    const submit = await open(['52']);
    expect(screen.queryByRole('checkbox', { name: 'Add default equipment' })).not.toBeInTheDocument();
    fireEvent.click(submit);

    expect(await screen.findByRole('heading', { name: 'Saved body of water' })).toBeInTheDocument();
    expect(transaction.set).toHaveBeenCalledTimes(1);
    expect(transaction.update).toHaveBeenCalledWith(locationPath, {
        bodiesOfWaterId: ['older-pool', transaction.set.mock.calls[0][1].id],
    });
});

test('requested equipment is saved in the same transaction as the body and the location link', async () => {
    const submit = await open();
    fireEvent.change(screen.getByLabelText('Last Service Date'), { target: { value: '2026-12-01' } });
    fireEvent.click(submit);

    expect(await screen.findByRole('heading', { name: 'Saved body of water' })).toBeInTheDocument();
    expect(runTransaction).toHaveBeenCalledTimes(1);
    const [body, pump, filter] = transaction.set.mock.calls.map(([, data]) => data);
    expect(pump).toMatchObject({ bodyOfWaterId: body.id, type: 'Pump' });
    expect(filter).toMatchObject({ bodyOfWaterId: body.id, type: 'Filter', serviceFrequency: 6 });
});

test('a location reassigned after opening the form cannot receive a body for the previous customer', async () => {
    transaction.get.mockResolvedValue(snapshot('site', { customerId: 'different-customer' }));
    const submit = await open(['52']);
    fireEvent.click(submit);

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(
        'This service location is no longer available for this customer.', expect.any(Object),
    ));
    expect(transaction.set).not.toHaveBeenCalled();
    expect(transaction.update).not.toHaveBeenCalled();
    expect(submit).toBeEnabled();
});
