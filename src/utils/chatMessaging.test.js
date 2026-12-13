import { initializeApp } from 'firebase/app';
import { and, collection, getDocs, getFirestore, limit, or, orderBy, query, queryEqual, where } from 'firebase/firestore';
import { fetchConversationLinkPickerItems, findVisibleChatWithParticipant } from './chatMessaging';

jest.mock('firebase/firestore', () => ({
  ...jest.requireActual('firebase/firestore'),
  getDocs: jest.fn(),
}));

const db = getFirestore(initializeApp({ projectId: 'demo-chat' }, 'chat-tests'));
const chat = (id, data) => ({ id, data: () => data });

beforeEach(() => getDocs.mockReset());

test('starting a coworker conversation reuses only the exact pair in the selected company', async () => {
  getDocs.mockResolvedValue({ docs: [
    chat('wrong-recipient', { companyId: 'A', audience: 'internal', participantIds: ['me', 'other'] }),
    chat('wrong-company', { companyId: 'B', audience: 'internal', participantIds: ['me', 'target'] }),
    chat('wrong-audience', { companyId: 'A', audience: 'external', participantIds: ['me', 'target'] }),
    chat('correct', { companyId: 'A', audience: 'internal', participantIds: ['target', 'me'] }),
  ] });
  const result = await findVisibleChatWithParticipant({
    db, currentUserId: 'me', participantId: 'target', selectedCompanyId: 'A', participantType: 'companyUser',
  });
  expect(result.id).toBe('correct');
});

test('contacting a company excludes other companies with the same owner', async () => {
  getDocs.mockResolvedValue({ docs: [
    chat('wrong', { companyId: 'B', participantIds: ['me', 'owner'] }),
    chat('correct', { companyId: 'A', participantIds: ['me', 'owner'] }),
  ] });
  const result = await findVisibleChatWithParticipant({
    db, currentUserId: 'me', participantId: 'owner', participantCompanyId: 'A', participantType: 'company',
  });
  expect(result.id).toBe('correct');
});

test('the company link picker requests only the ten newest service stops in the customer scope', async () => {
  const docs = Array.from({ length: 10 }, (_, i) => chat(`stop-${i}`, {
    customerId: 'customer',
    serviceDate: new Date(2026, 10, 30 - i),
    updatedAt: new Date(2026, 11, 1 + i),
  }));
  getDocs.mockResolvedValue({ docs });

  const items = await fetchConversationLinkPickerItems({
    db, type: 'serviceStop', companyId: 'A', chat: { customerId: 'customer' },
  });

  expect(getDocs).toHaveBeenCalledTimes(1);
  const expected = query(collection(db, 'companies/A/serviceStops'),
    where('customerId', '==', 'customer'), orderBy('serviceDate', 'desc'), limit(10));
  expect(queryEqual(getDocs.mock.calls[0][0], expected)).toBe(true);
  expect(items.map(({ id }) => id)).toEqual(docs.map(({ id }) => id));
});

test('an external estimate lookup applies the customer and estimate scope before limiting results', async () => {
  getDocs.mockResolvedValue({ docs: [] });
  await fetchConversationLinkPickerItems({
    db, type: 'estimate', companyId: 'A', chat: { customerId: 'customer', customerUserId: 'homeowner' },
  });

  const expected = query(collection(db, 'salesAgreements'), and(
    where('companyId', '==', 'A'),
    or(where('customerId', '==', 'customer'), where('customerUserId', '==', 'homeowner')),
    where('sourceType', 'in', ['oneOffJob', 'lead']),
  ), orderBy('updatedAt', 'desc'), limit(10));
  expect(queryEqual(getDocs.mock.calls[0][0], expected)).toBe(true);
  expect(getDocs).toHaveBeenCalledTimes(2);
});

test('the shopping link picker merges its current and legacy sources and shows ten records total', async () => {
  getDocs.mockResolvedValueOnce({ docs: Array.from({ length: 10 }, (_, i) => (
    chat(`current-${i}`, { createdAt: new Date(2026, 11, 2 * i + 1) })
  )) }).mockResolvedValueOnce({ docs: Array.from({ length: 10 }, (_, i) => (
    chat(`legacy-${i}`, { createdAt: new Date(2026, 11, 2 * i + 2) })
  )) });

  const items = await fetchConversationLinkPickerItems({ db, type: 'shoppingListItem', companyId: 'A' });

  expect(getDocs).toHaveBeenCalledTimes(2);
  expect(items).toHaveLength(10);
  expect(items.slice(0, 3).map(({ id }) => id)).toEqual(['legacy-9', 'current-9', 'legacy-8']);
});

test('records without a date stay available through a bounded fallback', async () => {
  const dated = chat('dated', { createdAt: new Date(2026, 11, 1) });
  getDocs.mockResolvedValueOnce({ docs: [dated] })
    .mockResolvedValueOnce({ docs: [chat('undated', {}), dated] });

  const items = await fetchConversationLinkPickerItems({ db, type: 'todo', companyId: 'A' });

  expect(getDocs).toHaveBeenCalledTimes(2);
  const fallback = query(collection(db, 'companies/A/todoItems'), limit(10));
  expect(queryEqual(getDocs.mock.calls[1][0], fallback)).toBe(true);
  expect(items.map(({ id }) => id)).toEqual(['dated', 'undated']);
});

test('the shared record picker can still request the complete list outside of messaging', async () => {
  getDocs.mockResolvedValue({ docs: Array.from({ length: 12 }, (_, i) => chat(`customer-${i}`, {})) });

  const items = await fetchConversationLinkPickerItems({ db, type: 'customer', companyId: 'A', maxResults: null });

  expect(getDocs).toHaveBeenCalledTimes(1);
  expect(queryEqual(getDocs.mock.calls[0][0], query(collection(db, 'companies/A/customers')))).toBe(true);
  expect(items).toHaveLength(12);
});
