import { act, fireEvent, render, screen } from '@testing-library/react';
import { addDoc, onSnapshot, runTransaction } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { Context } from '../../../context/AuthContext';
import LeadFollowUp from './LeadFollowUp';

jest.mock('../../../context/AuthContext', () => ({ Context: require('react').createContext({}) }));
jest.mock('../../../utils/config', () => ({ db: {}, functions: {} }));
jest.mock('firebase/firestore', () => ({
  collection: (_, ...path) => path.join('/'),
  doc: (ref, ...path) => path.length ? path.join('/') : { id: 'entry', path: `${ref}/entry` },
  query: ref => ref,
  orderBy: jest.fn(),
  limit: jest.fn(),
  onSnapshot: jest.fn(),
  runTransaction: jest.fn(),
  addDoc: jest.fn(async () => {}),
  serverTimestamp: () => 'server-time',
}));
jest.mock('firebase/functions', () => ({ httpsCallable: jest.fn() }));

const historyPath = 'companies/company/leadFollowUpHistory/lead/entries';
const notesPath = 'companies/company/leadPrivateNotes/lead';
const user = { uid: 'manager', displayName: 'Taylor Lane' };

function openFollowUp({ canEdit = true, current, entries = [], complete = jest.fn(async () => ({ data: { status: 'completed' } })) } = {}) {
  const listMembers = jest.fn(async () => ({ data: { members: [{ userId: 'rep-user', name: 'Jordan Flores' }] } }));
  httpsCallable.mockImplementation((_, name) => name === 'completeLeadFollowUp' ? complete : listMembers);
  onSnapshot.mockImplementation((ref, notify) => {
    notify(ref === historyPath ? { docs: entries } : { data: () => ({ salesFollowUp: current }) });
    return () => {};
  });
  render(
    <Context.Provider value={{ user }}>
      <LeadFollowUp companyId="company" leadId="lead" canEdit={canEdit} />
    </Context.Provider>
  );
  return listMembers;
}

function mockTransaction(current) {
  const set = jest.fn();
  runTransaction.mockImplementation(async (_, write) => write({ get: async () => ({ data: () => ({ salesFollowUp: current }) }), set }));
  return set;
}

beforeEach(() => jest.clearAllMocks());

test('atomically saves the plan and its history even when private notes change while editing', async () => {
  const current = { ownerName: 'Previous name', nextAction: 'Send quote' };
  const set = mockTransaction(current);
  const listMembers = openFollowUp({ current });
  await screen.findByRole('option', { name: 'Jordan Flores' });
  expect(listMembers).toHaveBeenCalledWith({ companyId: 'company' });
  expect(screen.getByRole('combobox', { name: 'Assigned salesperson' })).toHaveDisplayValue('Previous name');
  fireEvent.change(screen.getByRole('combobox', { name: 'Assigned salesperson' }), { target: { value: 'rep-user' } });
  fireEvent.change(screen.getByLabelText('Next sales action'), { target: { value: '  Call about service  ' } });
  fireEvent.change(screen.getByLabelText('Next contact date'), { target: { value: '2026-12-22' } });
  const [, notify] = onSnapshot.mock.calls.find(([ref]) => ref === notesPath);
  act(() => notify({ data: () => ({ notes: 'Updated notes', salesFollowUp: current }) }));
  expect(screen.getByRole('combobox', { name: 'Assigned salesperson' })).toHaveDisplayValue('Jordan Flores');
  fireEvent.click(screen.getByRole('button', { name: 'Save Follow-up' }));
  expect(await screen.findByText('Follow-up saved.')).toBeInTheDocument();
  const plan = { ownerUserId: 'rep-user', ownerName: 'Jordan Flores', nextAction: 'Call about service', nextContactAt: new Date(2026, 11, 22, 12) };
  expect(set).toHaveBeenCalledWith(notesPath, expect.objectContaining({
    salesFollowUp: expect.objectContaining({ ...plan, status: 'open', updatedAt: 'server-time', updatedByUserId: 'manager' }),
  }), { merge: true });
  expect(set).toHaveBeenCalledWith({ id: 'entry', path: `${historyPath}/entry` }, {
    type: 'plan', createdAt: 'server-time', authorUserId: user.uid, authorName: user.displayName, plan, previousAction: 'Send quote',
  });
});

test('marks the saved follow-up complete and starts a separate open plan after completion', async () => {
  const updatedAt = { valueOf: () => 'plan-revision' };
  const current = { followUpId: 'previous', ownerUserId: 'rep-user', ownerName: 'Jordan Flores', nextAction: 'Send quote', updatedAt };
  const complete = jest.fn(async () => ({ data: { status: 'completed' } }));
  openFollowUp({ current, complete });
  await screen.findByRole('option', { name: 'Jordan Flores' });
  expect(screen.getByText('Open')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Next sales action'), { target: { value: 'Editing a draft' } });
  expect(screen.getByRole('button', { name: 'Mark Completed' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Next sales action'), { target: { value: 'Send quote' } });
  fireEvent.click(screen.getByRole('button', { name: 'Mark Completed' }));
  expect(complete).toHaveBeenCalledWith({
    companyId: 'company', leadId: 'lead', expectedFollowUpId: 'previous', expectedUpdatedAt: 'plan-revision',
  });
  const finished = { ...current, status: 'completed' };
  const [, notify] = onSnapshot.mock.calls.find(([ref]) => ref === notesPath);
  const [, notifyHistory] = onSnapshot.mock.calls.find(([ref]) => ref === historyPath);
  await act(async () => {
    notify({ data: () => ({ salesFollowUp: finished }) });
    notifyHistory({ docs: [{ id: 'completed', data: () => ({ type: 'followUpCompleted', authorName: 'Taylor Lane', plan: current }) }] });
  });
  expect(screen.getByText('Completed')).toBeInTheDocument();
  expect(screen.getByText('Follow-up completed')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Mark Completed' })).not.toBeInTheDocument();
  const set = mockTransaction(finished);
  fireEvent.click(screen.getByRole('button', { name: 'Plan Next Follow-up' }));
  expect(screen.getByRole('combobox', { name: 'Assigned salesperson' })).toHaveValue('rep-user');
  expect(screen.getByLabelText('Next sales action')).toHaveValue('');
  expect(screen.getByRole('button', { name: 'Save Next Follow-up' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Next sales action'), { target: { value: 'Call about quote' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save Next Follow-up' }));
  expect(await screen.findByText('Follow-up saved.')).toBeInTheDocument();
  expect(set).toHaveBeenCalledWith(notesPath, expect.objectContaining({
    salesFollowUp: expect.objectContaining({
      status: 'open', followUpId: 'entry', ownerUserId: 'rep-user', nextAction: 'Call about quote', completedAt: null,
    }),
  }), { merge: true });
  expect(screen.getByText('Follow-up completed')).toBeInTheDocument();
});

test('keeps an unchanged save available for to-do sync without adding duplicate history', async () => {
  const current = { ownerUserId: 'rep-user', ownerName: 'Jordan Flores', nextAction: 'Send quote' };
  const set = mockTransaction(current);
  openFollowUp({ current });
  await screen.findByRole('option', { name: 'Jordan Flores' });
  fireEvent.click(screen.getByRole('button', { name: 'Save Follow-up' }));
  expect(await screen.findByText('Follow-up saved.')).toBeInTheDocument();
  expect(set).toHaveBeenCalledTimes(1);
  expect(set.mock.calls[0][0]).toBe(notesPath);
});

test('keeps an unassigned salesperson and saves the planner for the linked To Do item', async () => {
  const set = mockTransaction(undefined);
  openFollowUp();
  await screen.findByRole('option', { name: 'Jordan Flores' });
  fireEvent.change(screen.getByLabelText('Next sales action'), { target: { value: 'Confirm the visit' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save Follow-up' }));
  expect(await screen.findByText('Follow-up saved.')).toBeInTheDocument();
  expect(set).toHaveBeenCalledWith(notesPath, expect.objectContaining({
    salesFollowUp: expect.objectContaining({
      ownerUserId: '', plannedByUserId: user.uid, status: 'open', followUpId: 'entry',
    }),
  }), { merge: true });
});

test('does not overwrite a plan updated by a teammate before save', async () => {
  const set = mockTransaction({ nextAction: 'Send quote on Monday' });
  openFollowUp({ current: { nextAction: 'Send quote' } });
  await screen.findByRole('option', { name: 'Jordan Flores' });
  fireEvent.change(screen.getByLabelText('Next sales action'), { target: { value: 'Call later' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save Follow-up' }));
  expect(await screen.findByText(/The follow-up changed while you were editing/)).toBeInTheDocument();
  expect(set).not.toHaveBeenCalled();
});

test('logs an outcome with the activity type and signed-in author', async () => {
  openFollowUp();
  await screen.findByRole('option', { name: 'Jordan Flores' });
  fireEvent.change(screen.getByLabelText('Activity'), { target: { value: 'email' } });
  const note = screen.getByLabelText('Follow-up outcome');
  fireEvent.change(note, { target: { value: '  Sent the quote and timeline.  ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Log Follow-up' }));
  await screen.findByRole('button', { name: 'Log Follow-up' });
  expect(addDoc).toHaveBeenCalledWith(historyPath, {
    type: 'email', text: 'Sent the quote and timeline.', authorUserId: user.uid, authorName: user.displayName, createdAt: 'server-time',
  });
  expect(note).toHaveValue('');
});

test('shows dated activity and plan changes to a read-only lead viewer', () => {
  const createdAt = { toDate: () => new Date(2026, 11, 22, 12) };
  openFollowUp({ canEdit: false, entries: [
    { id: 'new', data: () => ({ type: 'plan', authorName: 'Taylor Lane', createdAt, previousAction: 'Send quote', plan: { nextAction: 'Follow up on quote', ownerName: 'Jordan Flores', nextContactAt: createdAt } }) },
    { id: 'old', data: () => ({ type: 'email', authorName: 'Jordan Flores', createdAt, text: 'Sent quote.' }) },
  ] });
  expect(screen.getByText('Follow-up plan updated')).toBeInTheDocument();
  expect(screen.getByText('Follow up on quote')).toBeInTheDocument();
  expect(screen.getByText('Sent quote.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Log Follow-up' })).not.toBeInTheDocument();
});

test('shows automated initial estimate scheduling and completion in history', () => {
  const scheduledAt = { toDate: () => new Date(2026, 11, 22, 12) };
  const completedAt = { toDate: () => new Date(2026, 11, 22, 13) };
  const estimate = { serviceStopId: 'estimate', technicianName: 'Jordan Flores', scheduledAt };
  openFollowUp({ canEdit: false, entries: [
    { id: 'finished', data: () => ({ type: 'estimateFinished', text: 'Initial estimate finished', createdAt: completedAt, estimate: { ...estimate, completedAt } }) },
    { id: 'scheduled', data: () => ({ type: 'estimateScheduled', text: 'Initial estimate scheduled', createdAt: scheduledAt, estimate }) },
  ] });
  expect(screen.getByText('Initial estimate scheduled')).toBeInTheDocument();
  expect(screen.getByText('Initial estimate finished')).toBeInTheDocument();
  expect(screen.getAllByText('Jordan Flores')).toHaveLength(2);
  expect(screen.getByText('Finished at')).toBeInTheDocument();
});
