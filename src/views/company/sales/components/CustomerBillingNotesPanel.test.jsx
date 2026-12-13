import React, { act } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { getDocs, setDoc, writeBatch } from 'firebase/firestore';
import { Context } from '../../../../context/AuthContext';
import CustomerBillingNotesPanel from './CustomerBillingNotesPanel';

jest.mock('../../../../context/AuthContext', () => ({ Context: require('react').createContext() }));
jest.mock('../../../../utils/config', () => ({ db: {} }));
jest.mock('react-hot-toast', () => ({ __esModule: true, default: { success: jest.fn(), error: jest.fn() } }));
jest.mock('firebase/firestore', () => ({
  collection: (_, ...parts) => parts.join('/'),
  doc: (root, ...parts) => [typeof root === 'string' && root, ...parts].filter(Boolean).join('/'),
  getCountFromServer: async () => ({ data: () => ({ count: 0 }) }),
  getDocs: jest.fn(),
  onSnapshot: (ref, callback) => {
    callback(ref.endsWith('/notes') ? { docs: [] } : { exists: () => false });
    return () => {};
  },
  query: (source) => source,
  where: jest.fn(),
  orderBy: jest.fn(),
  limit: jest.fn(),
  serverTimestamp: () => 'server timestamp',
  Timestamp: { fromDate: (date) => date },
  setDoc: jest.fn(),
  writeBatch: jest.fn(),
}));

const record = (id, data) => ({ id, data: () => data });
const buttonName = 'Add Office note and To do item';
const dialogName = 'Add Office Note and To-Do Item';
const renderPanel = (overrides = {}, allowNoteTodo = true) => render(
  <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <Context.Provider value={{
      recentlySelectedCompany: 'company',
      user: { uid: 'creator', displayName: 'Office User' },
      featureFlagsLoaded: true,
      isFeatureEnabled: () => true,
      hasCompanyPermission: () => true,
      ...overrides,
    }}>
      <CustomerBillingNotesPanel companyId="company" customerId="customer" customerName="Taylor Customer" allowNoteTodo={allowNoteTodo} />
    </Context.Provider>
  </MemoryRouter>
);

beforeEach(() => {
  jest.clearAllMocks();
  getDocs.mockImplementation(async (reference) => ({ docs: {
    'companies/company/todoBoards': [record('office', { name: 'Office', memberUserIds: ['creator', 'teammate'] })],
    'companies/company/companyUsers': [record('staff-member', { userId: 'teammate', userName: 'Jordan' })],
    'companies/company/bodiesOfWater': [record('pool', { name: 'Back Pool', serviceLocationId: 'home' })],
  }[reference] || [] }));
});

test('confirms the editable to-do details and commits the office note, task, and reminder together', async () => {
  const batch = { set: jest.fn(), commit: jest.fn().mockResolvedValue(undefined) };
  writeBatch.mockReturnValue(batch);
  renderPanel();
  const noteField = screen.getByPlaceholderText('Add a follow-up note...');
  const trigger = screen.getByRole('button', { name: buttonName });
  expect(trigger).toBeDisabled();
  await screen.findByRole('option', { name: 'Back Pool' });
  fireEvent.change(screen.getByRole('combobox', { name: 'Pool' }), { target: { value: 'pool' } });
  const audienceField = screen.getByRole('combobox', { name: 'Note audience' });
  fireEvent.change(audienceField, { target: { value: 'field' } });
  fireEvent.change(noteField, { target: { value: '  Call about the filter.  ' } });

  fireEvent.click(trigger);
  const dialog = within(await screen.findByRole('dialog', { name: dialogName }));
  await dialog.findByRole('option', { name: 'Office' });
  expect(dialog.getByLabelText('Notes')).toHaveValue('Call about the filter.');
  expect(dialog.getByText('Taylor Customer · Back Pool')).toBeInTheDocument();
  expect(writeBatch).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
  expect(noteField).toHaveValue('  Call about the filter.  ');
  expect(writeBatch).not.toHaveBeenCalled();

  fireEvent.click(trigger);
  const reopened = within(await screen.findByRole('dialog', { name: dialogName }));
  await reopened.findByRole('option', { name: 'Office' });
  fireEvent.change(reopened.getByLabelText('Title'), { target: { value: 'Filter follow-up' } });
  fireEvent.change(reopened.getByLabelText('Notes'), { target: { value: 'Ask about pump pressure too.' } });
  fireEvent.change(reopened.getByLabelText('Board'), { target: { value: 'office' } });
  fireEvent.click(reopened.getByRole('button', { name: 'Specific' }));
  fireEvent.change(reopened.getByLabelText('Assignee'), { target: { value: 'teammate' } });
  fireEvent.change(reopened.getByLabelText('Priority'), { target: { value: 'high' } });
  fireEvent.click(reopened.getByLabelText(/Create alert notification/));
  const save = reopened.getByRole('button', { name: 'Save Office Note and To-Do' });
  fireEvent.click(save);
  expect(reopened.getByRole('alert')).toHaveTextContent('Choose an alert time or due date');
  expect(writeBatch).not.toHaveBeenCalled();

  const dueAt = '2026-12-15T09:00';
  fireEvent.change(reopened.getByLabelText('Due date'), { target: { value: dueAt } });
  fireEvent.click(save);
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

  expect(noteField).toHaveValue('');
  expect(audienceField).toHaveValue('office');
  expect(setDoc).not.toHaveBeenCalled();
  expect(batch.commit).toHaveBeenCalledTimes(1);
  expect(batch.set).toHaveBeenCalledTimes(3);
  const [[notePath, note], [todoPath, todo], [alertPath, alert]] = batch.set.mock.calls;
  expect(notePath).toBe(`companies/company/customers/customer/notes/${note.id}`);
  expect(note).toMatchObject({ audience: 'office', visibility: 'office', note: 'Call about the filter.', bodyOfWaterId: 'pool', serviceLocationId: 'home' });
  expect(todoPath).toBe(`companies/company/todoItems/${todo.id}`);
  expect(todo).toMatchObject({
    title: 'Filter follow-up', description: 'Ask about pump pressure too.', status: 'open', boardId: 'office',
    boardMemberUserIds: ['creator', 'teammate'], assignedToUserId: 'teammate', assignedToCompanyUserDocId: 'staff-member',
    priority: 'high', dueAt: new Date(dueAt), relatedEntity: { type: 'customer', id: 'customer', label: 'Taylor Customer' },
  });
  expect(alertPath).toBe(`companies/company/alerts/${alert.id}`);
  expect(alert).toMatchObject({ todoId: todo.id, scheduledFor: new Date(dueAt), assignedToUserId: 'teammate' });
});

test('keeps a failed save open and reuses the document IDs on retry', async () => {
  let rejectSave;
  const commit = jest.fn()
    .mockImplementationOnce(() => new Promise((resolve, reject) => { rejectSave = reject; }))
    .mockResolvedValueOnce(undefined);
  const batch = { set: jest.fn(), commit };
  writeBatch.mockReturnValue(batch);
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    renderPanel({ hasCompanyPermission: (id) => id === '12' });
    const noteField = screen.getByPlaceholderText('Add a follow-up note...');
    fireEvent.change(noteField, { target: { value: 'Follow up' } });
    fireEvent.click(screen.getByRole('button', { name: buttonName }));
    const dialog = within(await screen.findByRole('dialog'));
    await waitFor(() => expect(dialog.queryByRole('status')).not.toBeInTheDocument());
    const save = dialog.getByRole('button', { name: 'Save Office Note and To-Do' });
    fireEvent.click(save);
    fireEvent.click(save);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(dialog.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    await act(async () => rejectSave(new Error('Offline')));
    expect(await dialog.findByRole('alert')).toHaveTextContent('Could not save');
    expect(noteField).toHaveValue('Follow up');
    expect(dialog.getByLabelText('Notes')).toHaveValue('Follow up');
    fireEvent.click(save);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(batch.set.mock.calls.slice(2).map(([path]) => path)).toEqual(batch.set.mock.calls.slice(0, 2).map(([path]) => path));
    expect(batch.set.mock.calls[1][1]).toMatchObject({ scope: 'me', assignedToUserId: 'creator', reminderEnabled: false });
  } finally {
    log.mockRestore();
  }
});

test('the original Add Note action saves the selected audience on its own', async () => {
  setDoc.mockResolvedValue(undefined);
  renderPanel({ isFeatureEnabled: () => false });
  await screen.findByRole('option', { name: 'Back Pool' });
  const noteField = screen.getByPlaceholderText('Add a follow-up note...');
  fireEvent.change(screen.getByRole('combobox', { name: 'Note audience' }), { target: { value: 'field' } });
  fireEvent.change(noteField, { target: { value: 'Update the gate code.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add Field Note' }));
  await waitFor(() => expect(noteField).toHaveValue(''));

  expect(screen.queryByRole('button', { name: buttonName })).not.toBeInTheDocument();
  expect(setDoc).toHaveBeenCalledTimes(1);
  expect(setDoc).toHaveBeenCalledWith(expect.stringMatching(/^companies\/company\/customers\/customer\/notes\//),
    expect.objectContaining({ audience: 'field', visibility: 'field', note: 'Update the gate code.' }));
  expect(writeBatch).not.toHaveBeenCalled();
});
