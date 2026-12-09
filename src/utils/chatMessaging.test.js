import { getDocs } from 'firebase/firestore';
import { findVisibleChatWithParticipant } from './chatMessaging';

jest.mock('firebase/firestore', () => ({
  ...jest.requireActual('firebase/firestore'),
  collection: jest.fn(), query: jest.fn(), where: jest.fn(), getDocs: jest.fn(),
}));

const chat = (id, data) => ({ id, data: () => data });

test('starting a coworker conversation reuses only the exact pair in the selected company', async () => {
  getDocs.mockResolvedValue({ docs: [
    chat('wrong-recipient', { companyId: 'A', audience: 'internal', participantIds: ['me', 'other'] }),
    chat('wrong-company', { companyId: 'B', audience: 'internal', participantIds: ['me', 'target'] }),
    chat('wrong-audience', { companyId: 'A', audience: 'external', participantIds: ['me', 'target'] }),
    chat('correct', { companyId: 'A', audience: 'internal', participantIds: ['target', 'me'] }),
  ] });
  const result = await findVisibleChatWithParticipant({
    db: {}, currentUserId: 'me', participantId: 'target', selectedCompanyId: 'A', participantType: 'companyUser',
  });
  expect(result.id).toBe('correct');
});

test('contacting a company excludes other companies with the same owner', async () => {
  getDocs.mockResolvedValue({ docs: [
    chat('wrong', { companyId: 'B', participantIds: ['me', 'owner'] }),
    chat('correct', { companyId: 'A', participantIds: ['me', 'owner'] }),
  ] });
  const result = await findVisibleChatWithParticipant({
    db: {}, currentUserId: 'me', participantId: 'owner', participantCompanyId: 'A', participantType: 'company',
  });
  expect(result.id).toBe('correct');
});
