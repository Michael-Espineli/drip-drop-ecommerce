import { act, fireEvent, render, screen } from '@testing-library/react';
import { onSnapshot, setDoc } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { Context } from '../../../context/AuthContext';
import LeadFollowUp from './LeadFollowUp';

jest.mock('../../../context/AuthContext', () => ({ Context: require('react').createContext({}) }));
jest.mock('../../../utils/config', () => ({ db: {}, functions: {} }));
jest.mock('firebase/firestore', () => ({
  doc: (_, ...path) => path.join('/'),
  onSnapshot: jest.fn(),
  setDoc: jest.fn(async () => {}),
  serverTimestamp: () => 'server-time',
}));
jest.mock('firebase/functions', () => ({ httpsCallable: jest.fn() }));

test('saves the selected team member and task details even when private notes change while editing', async () => {
  const listMembers = jest.fn(async () => ({ data: { members: [{ userId: 'rep-user', name: 'Jordan Flores' }] } }));
  httpsCallable.mockReturnValue(listMembers);
  onSnapshot.mockImplementation((_, notify) => {
    notify({ data: () => ({ salesFollowUp: { ownerName: 'Previous name' } }) });
    return () => {};
  });
  render(
    <Context.Provider value={{ user: { uid: 'manager' } }}>
      <LeadFollowUp companyId="company" leadId="lead" canEdit />
    </Context.Provider>
  );
  await screen.findByRole('option', { name: 'Jordan Flores' });
  expect(listMembers).toHaveBeenCalledWith({ companyId: 'company' });
  expect(screen.getByRole('combobox', { name: 'Assigned salesperson' })).toHaveDisplayValue('Previous name');
  fireEvent.change(screen.getByRole('combobox', { name: 'Assigned salesperson' }), { target: { value: 'rep-user' } });
  fireEvent.change(screen.getByLabelText('Next sales action'), { target: { value: '  Call about service  ' } });
  fireEvent.change(screen.getByLabelText('Next contact date'), { target: { value: '2026-12-22' } });
  const [, notify] = onSnapshot.mock.calls[0];
  act(() => notify({ data: () => ({ notes: 'Updated notes', salesFollowUp: { ownerName: 'Previous name' } }) }));
  expect(screen.getByRole('combobox', { name: 'Assigned salesperson' })).toHaveDisplayValue('Jordan Flores');
  fireEvent.click(screen.getByRole('button', { name: 'Save Follow-up' }));
  expect(await screen.findByText('Follow-up saved.')).toBeInTheDocument();
  expect(setDoc).toHaveBeenCalledWith('companies/company/leadPrivateNotes/lead', expect.objectContaining({
    salesFollowUp: {
      ownerUserId: 'rep-user',
      ownerName: 'Jordan Flores',
      nextAction: 'Call about service',
      nextContactAt: new Date(2026, 11, 22, 12),
      updatedAt: 'server-time',
      updatedByUserId: 'manager',
    },
  }), { merge: true });
});
