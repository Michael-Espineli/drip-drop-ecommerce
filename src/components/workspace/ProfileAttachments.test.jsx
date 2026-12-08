import React, { act } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { deleteDoc, onSnapshot, setDoc, updateDoc } from 'firebase/firestore';
import { appConfirm } from '../../utils/appDialog';
import ProfileAttachments from './ProfileAttachments';

jest.mock('firebase/firestore', () => ({
    collection: (_, ...path) => path.join('/'),
    doc: (reference, id) => id ? `${reference}/${id}` : { id: 'new-link' },
    deleteDoc: jest.fn(),
    onSnapshot: jest.fn(),
    orderBy: jest.fn(),
    query: (reference) => reference,
    setDoc: jest.fn(),
    updateDoc: jest.fn(),
}));
jest.mock('../../utils/appDialog', () => ({ appConfirm: jest.fn() }));

const driveUrl = 'https://drive.google.com/file/d/example/view?usp=sharing';
const unsubscribe = jest.fn();
let receiveSnapshot;

beforeEach(() => {
    jest.clearAllMocks();
    onSnapshot.mockImplementation((_, receive) => {
        receiveSnapshot = (links) => receive({ docs: links.map(({ id, ...fields }) => ({ id, data: () => fields })) });
        return unsubscribe;
    });
    appConfirm.mockResolvedValue(true);
});

test.each(['customers', 'companyUsers'])('staff can add, open, edit, and remove links on %s profiles', async (profileCollection) => {
    const path = `companies/company/${profileCollection}/profile/attachments`;
    const { unmount } = render(<ProfileAttachments db={{}} companyId="company" profileCollection={profileCollection} profileId="profile" canEdit />);
    expect(onSnapshot).toHaveBeenCalledWith(path, expect.any(Function), expect.any(Function));
    act(() => receiveSnapshot([]));
    expect(screen.getByText('No attachment links yet.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Add link' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: ' Pool contract ' } });
    fireEvent.change(screen.getByLabelText('Link URL'), { target: { value: driveUrl } });
    fireEvent.change(screen.getByLabelText('Description (optional)'), { target: { value: ' Signed copy ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save link' }));

    const link = { name: 'Pool contract', url: driveUrl, description: 'Signed copy' };
    await waitFor(() => expect(setDoc).toHaveBeenCalledWith(`${path}/new-link`, link));
    await screen.findByRole('button', { name: 'Add link' });
    act(() => receiveSnapshot([{ id: 'new-link', ...link }]));
    expect(screen.getByRole('link', { name: link.name })).toHaveAttribute('href', driveUrl);
    expect(screen.getByText(link.description)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Edit Pool contract' }));
    fireEvent.change(screen.getByLabelText('Description (optional)'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save link' }));
    await waitFor(() => expect(updateDoc).toHaveBeenCalledWith(`${path}/new-link`, { ...link, description: '' }));

    fireEvent.click(await screen.findByRole('button', { name: 'Remove Pool contract' }));
    await waitFor(() => expect(deleteDoc).toHaveBeenCalledWith(`${path}/new-link`));
    unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
});

test('view-only staff can open valid links, and unsupported stored URLs are inert', () => {
    render(<ProfileAttachments db={{}} companyId="company" profileCollection="companyUsers" profileId="profile" canEdit={false} />);
    act(() => receiveSnapshot([
        { id: 'valid', name: 'Contract', url: driveUrl, description: '' },
        { id: 'invalid', name: 'Old link', url: 'file:///contract.pdf', description: '' },
    ]));

    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Contract' })).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByText('Old link (invalid link)')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
});
