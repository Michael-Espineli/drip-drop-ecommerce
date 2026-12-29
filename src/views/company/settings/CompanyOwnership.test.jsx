import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { httpsCallable } from 'firebase/functions';
import { appConfirm } from '../../../utils/appDialog';
import CompanyOwnership from './CompanyOwnership';

jest.mock('firebase/functions', () => ({ httpsCallable: jest.fn() }));
jest.mock('../../../utils/config', () => ({ functions: {} }));
jest.mock('../../../utils/appDialog', () => ({ appConfirm: jest.fn() }));

const command = jest.fn();
const pending = {
    id: 'transfer', expiresAtMs: Date.now() + 86400000,
    status: 'pending', recipientName: 'Jamie West', recipientEmail: 'jamie@example.test', formerOwnerRoleName: 'Office',
};

beforeEach(() => {
    jest.clearAllMocks();
    httpsCallable.mockReturnValue(command);
    appConfirm.mockResolvedValue(true);
});

test('the owner selects a successor and their future role before sending the request', async () => {
    command.mockResolvedValueOnce({ data: { isOwner: true, transfer: null } });
    command.mockResolvedValueOnce({ data: {
        recipients: [{ id: 'jamie', name: 'Jamie West' }], roles: [{ id: 'office', name: 'Office' }],
    } });
    command.mockResolvedValueOnce({ data: { isOwner: true, transfer: { ...pending, direction: 'outgoing' } } });
    render(<CompanyOwnership companyId="company" owner />);

    fireEvent.click(await screen.findByRole('button', { name: 'Transfer Ownership' }));
    fireEvent.change(await screen.findByLabelText('New owner'), { target: { value: 'jamie' } });
    const send = screen.getByRole('button', { name: 'Send Transfer Request' });
    expect(send).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Your role after transfer'), { target: { value: 'office' } });
    fireEvent.click(send);

    expect(await screen.findByText(/Waiting for/)).toHaveTextContent('Jamie West');
    expect(command).toHaveBeenLastCalledWith({ companyId: 'company', action: 'request', recipientId: 'jamie', formerOwnerRoleId: 'office' });
    expect(screen.getByRole('button', { name: 'Cancel Transfer' })).toBeEnabled();
});

test('the recipient can accept an invitation and gains ownership controls when the company confirms the new owner', async () => {
    const transfer = { ...pending, direction: 'incoming' };
    command.mockResolvedValueOnce({ data: { isOwner: false, transfer } });
    command.mockResolvedValueOnce({ data: { isOwner: true, transfer: { ...transfer, status: 'accepted' } } });
    const { rerender } = render(<CompanyOwnership companyId="company" owner={false} transferId="transfer" />);

    expect(await screen.findByRole('region', { name: 'Ownership Transfer' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Company Ownership' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Transfer Ownership' })).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Accept Ownership' }));

    expect(await screen.findByText('Ownership transferred.')).toBeInTheDocument();
    expect(appConfirm).toHaveBeenCalledWith(expect.objectContaining({ requireText: 'TRANSFER' }));
    expect(command).toHaveBeenLastCalledWith({ companyId: 'company', action: 'accept', transferId: 'transfer' });
    expect(screen.queryByRole('button', { name: 'Transfer Ownership' })).not.toBeInTheDocument();

    command.mockResolvedValueOnce({ data: { isOwner: true, transfer: { ...transfer, status: 'accepted' } } });
    rerender(<CompanyOwnership companyId="company" owner transferId="transfer" />);
    expect(await screen.findByRole('button', { name: 'Transfer Ownership' })).toBeEnabled();
});

test('a stale owner session cannot see the management panel after the server denies ownership', async () => {
    command.mockResolvedValueOnce({ data: { isOwner: false, transfer: null } });
    render(<CompanyOwnership companyId="company" owner />);
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Company Ownership' })).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Transfer Ownership' })).not.toBeInTheDocument();
});
