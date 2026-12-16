import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { getDoc, getDocs, onSnapshot, updateDoc, writeBatch } from 'firebase/firestore';
import { Context } from '../../../context/AuthContext';
import RepairRequestDetailView from './RepairRequestDetailView';
import CompanyPartApprovals from '../partApprovals/PartApprovals';
import { appAlert } from '../../../utils/appDialog';

let mockCanUpdate = true;

jest.mock('../../../context/AuthContext', () => ({ Context: require('react').createContext() }));
jest.mock('../../../utils/config', () => ({ db: {}, storage: {} }));
jest.mock('../../../utils/customerNotes', () => ({ createCustomerNote: jest.fn() }));
jest.mock('../../../utils/appDialog', () => ({ appAlert: jest.fn(), appConfirm: jest.fn() }));
jest.mock('../../../hooks/useCompanyPermissions', () => () => ({ can: () => mockCanUpdate, requirePermission: () => mockCanUpdate }));
jest.mock('../../components/share/ShareItemButton', () => () => null);
jest.mock('../jobs/CreateJobFlowLauncher', () => ({ buttonLabel, contextState, disabled }) => <button disabled={disabled} data-priority={contextState.repairRequest.issuePriorityLevel}>{buttonLabel}</button>);
jest.mock('react-hot-toast', () => ({ success: jest.fn(), error: jest.fn() }));
jest.mock('firebase/firestore', () => ({
  collection: (_, ...parts) => parts.join('/'),
  doc: (_, ...parts) => parts.join('/'),
  query: (ref) => ref,
  where: jest.fn(),
  orderBy: jest.fn(),
  getDoc: jest.fn(),
  getDocs: jest.fn(),
  onSnapshot: jest.fn(),
  updateDoc: jest.fn(),
  serverTimestamp: () => 'server-time',
  arrayUnion: (...ids) => ({ arrayUnion: ids }),
  writeBatch: jest.fn(),
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockCanUpdate = true;
  updateDoc.mockResolvedValue(undefined);
  getDoc.mockResolvedValue({
    id: 'request-1',
    exists: () => true,
    data: () => ({ id: 'request-1', status: 'Unresolved', customerId: 'customer-1', description: 'Leaking pump' }),
  });
  getDocs.mockResolvedValue({ docs: [] });
  onSnapshot.mockImplementation((_, onChange) => { onChange({ docs: [] }); return () => {}; });
});

test('approval creation defaults to Product and closes the visible request after saving', async () => {
  const batch = { set: jest.fn(), update: jest.fn(), commit: jest.fn().mockResolvedValue(undefined) };
  writeBatch.mockReturnValue(batch);
  await act(async () => { render(
    <MemoryRouter initialEntries={['/requests/request-1']}>
      <Context.Provider value={{ recentlySelectedCompany: 'company-1', user: { uid: 'tech-1' } }}>
        <Routes><Route path="/requests/:repairRequestId" element={<RepairRequestDetailView />} /></Routes>
      </Context.Provider>
    </MemoryRouter>
  ); });
  const info = (await screen.findByRole('heading', { name: 'Information' })).parentElement;
  const status = within(info).getByRole('combobox', { name: 'Status' });
  expect(status).toHaveValue('Unresolved');
  expect(screen.queryByRole('link', { name: 'View Part Approval' })).not.toBeInTheDocument();
  const createPartApproval = screen.getByRole('button', { name: 'Create Part Approval' });
  await act(async () => { fireEvent.click(createPartApproval); });
  const itemType = screen.getByLabelText('Item Type');
  expect(itemType).toHaveDisplayValue('Product');
  expect(screen.getByText('Select a Product')).toBeInTheDocument();
  fireEvent.change(itemType, { target: { value: 'manual' } });
  expect(screen.getByPlaceholderText('Explain why the part is needed')).toHaveValue('Leaking pump');
  fireEvent.change(screen.getByPlaceholderText('Part name'), { target: { value: 'Pump seal' } });
  fireEvent.change(screen.getByPlaceholderText('Customer price'), { target: { value: '25' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create Customer Approval', exact: true }));
  await waitFor(() => expect(status).toHaveValue('Resolved'));
  expect(screen.queryByText('No connected part approvals.')).not.toBeInTheDocument();
  const connectedApprovals = screen.getByRole('heading', { name: 'Connected Part Approvals' }).parentElement;
  const { id } = batch.set.mock.calls[0][1];
  const approvalPath = `/company/part-approvals?approvalId=${id}`;
  expect(within(connectedApprovals).getByRole('link')).toHaveAttribute('href', approvalPath);
  expect(screen.getByRole('link', { name: 'View Part Approval' })).toHaveAttribute('href', approvalPath);
  expect(updateDoc).not.toHaveBeenCalled();

  const comments = screen.getByRole('heading', { name: 'Comments' });
  const actions = screen.getByRole('button', { name: 'Create Job from Request' });
  const details = screen.getByRole('heading', { name: 'Request Details' }).parentElement.parentElement;
  expect(info.nextElementSibling).toBe(details);
  expect(info.closest('aside')).toBeNull();
  expect(comments.closest('aside')).not.toBeNull();
  expect(actions.closest('aside')).toBe(comments.closest('aside'));
  expect(actions.compareDocumentPosition(comments) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test('the repair request shortcut opens the latest linked approval details', async () => {
  getDoc.mockResolvedValueOnce({
    id: 'request-1',
    exists: () => true,
    data: () => ({ status: 'Resolved', partApprovalIds: ['approval-old', 'approval+latest'], lastPartApprovalId: 'approval+latest' }),
  });
  onSnapshot.mockImplementation((ref, onChange) => {
    onChange({ docs: ref === 'customerPartApprovals' ? [
      { id: 'approval-old', data: () => ({ itemName: 'Filter gasket', status: 'pending' }) },
      { id: 'approval+latest', data: () => ({ itemName: 'Pump seal', status: 'approved' }) },
    ] : [] });
    return () => {};
  });

  render(
    <MemoryRouter initialEntries={['/requests/request-1']}>
      <Context.Provider value={{ recentlySelectedCompany: 'company-1', user: { uid: 'tech-1' } }}>
        <Routes>
          <Route path="/requests/:repairRequestId" element={<RepairRequestDetailView />} />
          <Route path="/company/part-approvals" element={<CompanyPartApprovals />} />
        </Routes>
      </Context.Provider>
    </MemoryRouter>
  );

  const shortcut = await screen.findByRole('link', { name: 'View Latest Part Approval' });
  expect(shortcut).toHaveAttribute('href', '/company/part-approvals?approvalId=approval%2Blatest');
  const connectedApprovals = screen.getByRole('heading', { name: 'Connected Part Approvals' }).parentElement;
  expect(within(connectedApprovals).getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
    '/company/part-approvals?approvalId=approval-old',
    '/company/part-approvals?approvalId=approval%2Blatest',
  ]);
  fireEvent.click(shortcut);
  expect(await screen.findByRole('heading', { name: 'Pump seal' })).toBeInTheDocument();
});

const openRequest = async (sourcePath = 'company') => {
  await act(async () => { render(
    <MemoryRouter initialEntries={[{ pathname: '/requests/request-1', state: { sourcePath } }]}>
      <Context.Provider value={{ recentlySelectedCompany: 'company-1', user: { uid: 'tech-1' } }}>
        <Routes><Route path="/requests/:repairRequestId" element={<RepairRequestDetailView />} /></Routes>
      </Context.Provider>
    </MemoryRouter>
  ); });
  return screen.findByRole('combobox', { name: 'Priority', exact: true });
};

test.each(['company', 'homeowner'])('priority edits persist on the %s source and feed job creation', async (sourcePath) => {
  const priority = await openRequest(sourcePath);
  expect(priority).toHaveValue('2');
  let resolve;
  updateDoc.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
  fireEvent.change(priority, { target: { value: '1' } });
  expect(priority).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Create Job from Request' })).toBeDisabled();
  await act(async () => resolve());
  expect(updateDoc).toHaveBeenCalledWith(sourcePath === 'homeowner' ? 'homeownerRepairRequests/request-1' : 'companies/company-1/repairRequests/request-1', {
    issuePriorityLevel: 1, issuePriorityLabel: 'Critical', priorityLevel: 1, priorityLabel: 'Critical',
  });
  expect(priority).toHaveValue('1');
  expect(screen.getByRole('button', { name: 'Create Job from Request' })).toHaveAttribute('data-priority', '1');
});

test('a failed priority edit keeps the saved priority for job creation', async () => {
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  const priority = await openRequest();
  updateDoc.mockRejectedValueOnce(new Error('offline'));
  fireEvent.change(priority, { target: { value: '4' } });
  await waitFor(() => expect(appAlert).toHaveBeenCalledWith('Failed to update repair request priority.'));
  expect(priority).toHaveValue('2');
  expect(screen.getByRole('button', { name: 'Create Job from Request' })).toHaveAttribute('data-priority', '2');
  log.mockRestore();
});

test('priority editing respects update permission', async () => {
  mockCanUpdate = false;
  expect(await openRequest()).toBeDisabled();
  expect(updateDoc).not.toHaveBeenCalled();
});

test('a source-aware link from iOS opens the homeowner record even when a company record shares its ID', async () => {
  await act(async () => { render(
    <MemoryRouter initialEntries={['/requests/request-1?sourcePath=homeowner']}>
      <Context.Provider value={{ recentlySelectedCompany: 'company-1', user: { uid: 'tech-1' } }}>
        <Routes><Route path="/requests/:repairRequestId" element={<RepairRequestDetailView />} /></Routes>
      </Context.Provider>
    </MemoryRouter>
  ); });
  expect(await screen.findByRole('combobox', { name: 'Priority', exact: true })).toHaveValue('2');
  expect(getDoc).toHaveBeenNthCalledWith(1, 'homeownerRepairRequests/request-1');
});
