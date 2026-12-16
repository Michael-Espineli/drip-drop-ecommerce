import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { getDoc, getDocs, runTransaction } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { Context } from '../../../context/AuthContext';
import { saveWithCurrentWeekReview } from '../../../components/CurrentWeekRouteReview';
import RouteBuilder from './RouteBuilder';

jest.mock('../../../context/AuthContext', () => ({
  Context: jest.requireActual('react').createContext({}),
}));
jest.mock('../../../utils/config', () => ({ db: {} }));
jest.mock('../../../components/CurrentWeekRouteReview', () => ({
  saveWithCurrentWeekReview: jest.fn(),
}));
jest.mock('../../components/MultiLocationMap', () => ({ MultiLocationMap: () => null }));
jest.mock('firebase/functions', () => ({ getFunctions: () => ({}), httpsCallable: jest.fn() }));
jest.mock('firebase/firestore', () => ({
  collection: (_, ...parts) => parts,
  doc: (_, ...parts) => parts,
  query: (reference) => reference,
  where: jest.fn(),
  getDocs: jest.fn(),
  getDoc: jest.fn(),
  runTransaction: jest.fn(),
  serverTimestamp: () => 'timestamp',
}));

const companyId = 'company';
const techId = 'tech';
const day = 'Monday';
const location = { id: 'pool', customerId: 'customer', customerName: 'Pool Customer', address: {} };
const recurring = {
  id: 'existing-stop', customerId: location.customerId, customerName: location.customerName,
  serviceLocationId: location.id, day, techId, type: 'Weekly Route', typeId: 'weekly',
};
const orderItem = { id: 'existing-order-item', recurringServiceStopId: recurring.id, order: 1 };
const destination = { id: 'destination', techId: 'tech-member', day, order: [], rssIds: [] };
const snapshot = record => ({
  id: record?.id, data: () => record, exists: () => Boolean(record),
});

let savedRoute;
let actions;
beforeEach(() => {
  jest.clearAllMocks();
  savedRoute = { ...destination };
  actions = [];
  const fixtures = {
    serviceLocations: [location],
    recurringServiceStop: [recurring],
    companyUsers: [{ id: 'tech-member', userId: techId, userName: 'Technician' }],
    companyPayTypes: [{ id: 'weekly', name: 'Weekly Route', category: 'Route' }],
  };
  getDocs.mockImplementation(async (path) => {
    const collection = path.at(-1);
    return { docs: (fixtures[collection] || []).map(record => collection === 'recurringServiceStop'
      ? { ...snapshot(record), data: () => ({ ...record, id: 'legacy-data-id' }) }
      : snapshot(record)) };
  });
  getDoc.mockImplementation(async (path) => snapshot(path.at(-1) === recurring.id ? recurring : undefined));
  runTransaction.mockImplementation(async (_, commit) => commit({
    get: async () => snapshot(savedRoute),
    set: (_, patch) => { savedRoute = { ...savedRoute, ...patch }; },
  }));
  httpsCallable.mockImplementation((_, name) => async (payload) => {
    actions.push([name, payload]);
    if (name === 'updateRecurringServiceStopsRouteAssignment') {
      savedRoute = { ...savedRoute, order: [orderItem], rssIds: [recurring.id] };
      return { data: { success: true, destinationRouteId: destination.id } };
    }
    if (name === 'createFirstRecurringServiceStop2') {
      const id = payload.recurringServiceStop.id;
      savedRoute = { ...savedRoute, order: [{ recurringServiceStopId: id, order: 1 }], rssIds: [id] };
      return { data: { status: 200, rssId: id, destinationRouteId: destination.id } };
    }
    throw new Error(`Unexpected callable ${name}`);
  });
  saveWithCurrentWeekReview.mockImplementation(async (call, payload) => (await call(payload)).data);
});

function openBuilder() {
  render(
    <Context.Provider value={{ recentlySelectedCompany: companyId }}>
      <MemoryRouter initialEntries={[{ pathname: '/company/route-builder', state: { templateToEdit: destination } }]}>
        <Routes>
          <Route path="/company/route-builder" element={<RouteBuilder />} />
          <Route path="/company/route-management" element={<h1>Planned Routes</h1>} />
        </Routes>
      </MemoryRouter>
    </Context.Provider>,
  );
}

test('Move saves the existing recurring ID into the exact open route even if its day and technician already match', async () => {
  openBuilder();
  fireEvent.click(await screen.findByRole('button', { name: 'Move' }));
  expect(within(screen.getByRole('region', { name: 'Route Stops' })).getByText(location.customerName)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Update Route' }));
  await screen.findByRole('heading', { name: 'Planned Routes' });
  expect(actions).toEqual([['updateRecurringServiceStopsRouteAssignment', {
    companyId, recurringServiceStopIds: [recurring.id], targetDay: day,
    targetTech: { userId: techId, userName: 'Technician' },
    destinationRouteId: destination.id,
  }]]);
  expect(savedRoute.order).toEqual([orderItem]);
  expect(savedRoute.recurringRouteOrder).toEqual(savedRoute.order);
  expect(savedRoute.rssIds).toEqual([recurring.id]);
});

test('Add New RSS creates a separate recurring ID for a location that already has scheduled service', async () => {
  openBuilder();
  fireEvent.click(await screen.findByRole('button', { name: 'Add New RSS' }));
  fireEvent.click(screen.getByRole('button', { name: 'Update Route' }));
  await screen.findByRole('heading', { name: 'Planned Routes' });
  expect(actions).toHaveLength(1);
  const [[operation, payload]] = actions;
  expect(operation).toBe('createFirstRecurringServiceStop2');
  expect(payload.destinationRouteId).toBe(destination.id);
  expect(payload.recurringServiceStop.serviceLocationId).toBe(location.id);
  expect(payload.recurringServiceStop.id).not.toBe(recurring.id);
  expect(savedRoute.rssIds).toEqual([payload.recurringServiceStop.id]);
});
