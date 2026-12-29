import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { getDocs, onSnapshot, updateDoc } from 'firebase/firestore';
import AppDialogProvider from '../../../components/AppDialogProvider';
import { FeatureFlag, MAX_FEATURE_FLAG_INDEX } from '../../../utils/models/FeatureFlag';
import FeatureFlags from './FeatureFlags';

jest.mock('../../../utils/config', () => ({ db: {}, firebaseEnvironment: 'production' }));
jest.mock('firebase/firestore', () => ({
  collection: (_, name) => name,
  doc: (collection, id) => `${collection}/${id}`,
  getDocs: jest.fn(),
  onSnapshot: jest.fn(),
  orderBy: jest.fn(),
  query: (ref) => ref,
  serverTimestamp: () => 'server-timestamp',
  updateDoc: jest.fn(),
}));

const seededFlags = Array.from({ length: MAX_FEATURE_FLAG_INDEX + 1 }, (_, index) => {
  const data = FeatureFlag.seedPayload(index, null, index === 12);
  return { id: data.id, data: () => data };
});

beforeEach(() => {
  jest.clearAllMocks();
  getDocs.mockResolvedValue({ docs: seededFlags });
  onSnapshot.mockImplementation((_, onNext) => {
    onNext({ docs: [seededFlags[0], seededFlags[12]] });
    return jest.fn();
  });
  updateDoc.mockResolvedValue(undefined);
});

function renderPage() {
  render(<AppDialogProvider><FeatureFlags /></AppDialogProvider>);
}

test.each([
  ['Enable', 'ENABLE', 'feature_flag_000', 'App Launch', true],
  ['Disable', 'DISABLE', 'feature_flag_012', 'Send real customer emails', false],
])('%s requires typed confirmation before saving the selected flag', async (action, keyword, flagId, flagName, enabled) => {
  renderPage();
  fireEvent.click(screen.getByRole('button', { name: `${action} ${flagId}` }));

  const confirm = await screen.findByRole('button', { name: `${action} flag` });
  const input = screen.getByRole('textbox', { name: `Type ${keyword} to confirm` });
  expect(screen.getByText(`${action} ${flagName} (${flagId}) for this environment?`)).toBeInTheDocument();
  expect(confirm).toBeDisabled();
  fireEvent.change(input, { target: { value: keyword.toLowerCase() } });
  expect(confirm).toBeDisabled();
  expect(updateDoc).not.toHaveBeenCalled();

  fireEvent.change(input, { target: { value: keyword } });
  fireEvent.click(confirm);

  await waitFor(() => expect(updateDoc).toHaveBeenCalledTimes(1));
  expect(updateDoc).toHaveBeenCalledWith(`featureFlags/${flagId}`, { enabled, updatedAt: 'server-timestamp' });
});

test('canceling discards the typed confirmation without saving', async () => {
  renderPage();
  const toggle = screen.getByRole('button', { name: 'Enable feature_flag_000' });
  fireEvent.click(toggle);
  fireEvent.change(await screen.findByLabelText('Type ENABLE to confirm'), { target: { value: 'ENABLE' } });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

  await waitFor(() => expect(toggle).toBeEnabled());
  expect(updateDoc).not.toHaveBeenCalled();
  fireEvent.click(toggle);
  expect(await screen.findByLabelText('Type ENABLE to confirm')).toHaveValue('');
  expect(screen.getByRole('button', { name: 'Enable flag' })).toBeDisabled();
});
