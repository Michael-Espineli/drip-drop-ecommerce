import { useEffect, useState } from 'react';
import { httpsCallable } from 'firebase/functions';
import WorkspaceSectionHeader from '../../../components/workspace/WorkspaceSectionHeader';
import { appConfirm } from '../../../utils/appDialog';
import { functions } from '../../../utils/config';
import { userFacingErrorMessage } from '../../../utils/permissionErrors';

const buttonClass = 'rounded-md bg-slate-900 px-3 py-2 text-sm font-medium text-white disabled:opacity-50';
const secondaryClass = 'rounded-md border border-slate-300 px-3 py-2 text-sm font-medium disabled:opacity-50';
const selectClass = 'mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm';

const transferStatus = {
    accepted: 'Ownership transferred.',
    cancelled: 'The ownership transfer was canceled.',
    declined: 'The ownership transfer was declined.',
    expired: 'The ownership transfer expired.',
};

async function ownershipCommand(companyId, action, fields = {}) {
    const command = httpsCallable(functions, 'manageCompanyOwnershipTransfer');
    return (await command({ companyId, action, ...fields })).data;
}

export default function CompanyOwnership({ companyId, owner, transferId }) {
    const [status, setStatus] = useState(null);
    const [options, setOptions] = useState(null);
    const [recipientId, setRecipientId] = useState('');
    const [formerOwnerRoleId, setFormerOwnerRoleId] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        let active = true;
        ownershipCommand(companyId, 'status').then(next => {
            if (active) setStatus(next);
        }).catch(reason => {
            if (active) setError(userFacingErrorMessage(reason, 'Could not load company ownership.'));
        });
        return () => { active = false; };
    }, [companyId, owner, transferId]);

    const transfer = status?.transfer;
    const pending = transfer?.status === 'pending';
    const isOwner = owner && (!status || status.isOwner === true);
    if (!isOwner && !transfer) return null;

    async function run(action, fields) {
        setBusy(true);
        setError('');
        try {
            const result = await ownershipCommand(companyId, action, fields);
            if (action === 'options') {
                setOptions(result);
                setRecipientId('');
                setFormerOwnerRoleId('');
            } else {
                setStatus(result);
                setOptions(null);
            }
        } catch (reason) {
            setError(userFacingErrorMessage(reason, 'Could not update the ownership transfer.'));
        } finally {
            setBusy(false);
        }
    }

    async function requestTransfer(event) {
        event.preventDefault();
        const recipient = options?.recipients.find(person => person.id === recipientId);
        const role = options?.roles.find(item => item.id === formerOwnerRoleId);
        if (busy || !recipient || !role) return;
        const confirmed = await appConfirm({
            title: `Request a transfer to ${recipient.name}?`,
            message: `You’ll keep ownership until ${recipient.email || recipient.name} accepts. After acceptance, your role will be ${role.name}.`,
            confirmLabel: 'Send Transfer Request',
        });
        if (confirmed) await run('request', { recipientId, formerOwnerRoleId });
    }

    async function acceptTransfer() {
        const confirmed = await appConfirm({
            title: 'Accept company ownership?',
            message: `You’ll become the company owner in Drip Drop. The outgoing owner will have the ${transfer.formerOwnerRoleName} role.`,
            confirmLabel: 'Accept Ownership',
            requireText: 'TRANSFER',
        });
        if (confirmed) await run('accept', { transferId: transfer.id });
    }

    return (
        <section id="company-ownership" aria-labelledby="company-ownership-title" className="mb-6 scroll-mt-24 rounded-lg border border-slate-200 bg-white">
            <WorkspaceSectionHeader title={isOwner ? "Company Ownership" : "Ownership Transfer"} headingId="company-ownership-title" />
            <div className="space-y-3 px-4 pb-4 text-sm text-slate-700 sm:px-5">
                {error && <p role="alert" className="text-red-700">{error}</p>}
                {!status && !error && <p role="status">Loading company ownership…</p>}
                {transfer && !pending && <p role="status">{transferStatus[transfer.status]}</p>}
                {pending && <>
                    {transfer.direction === 'incoming' ? (
                        <p>The current owner has asked you to take ownership of this company in Drip Drop.</p>
                    ) : (
                        <p>Waiting for <strong>{transfer.recipientName}</strong> ({transfer.recipientEmail}) to accept. Your role after acceptance will be <strong>{transfer.formerOwnerRoleName}</strong>.</p>
                    )}
                    <p>Expires {new Date(transfer.expiresAtMs).toLocaleDateString()}</p>
                    <div className="flex flex-wrap gap-2">
                        {transfer.direction === 'incoming' ? <>
                            <button type="button" className={buttonClass} disabled={busy} onClick={acceptTransfer}>Accept Ownership</button>
                            <button type="button" className={secondaryClass} disabled={busy} onClick={() => run('decline', { transferId: transfer.id })}>Decline</button>
                        </> : isOwner && (
                            <button type="button" className={secondaryClass} disabled={busy} onClick={() => run('cancel', { transferId: transfer.id })}>Cancel Transfer</button>
                        )}
                    </div>
                </>}
                {isOwner && status && !pending && (options ? (
                    <form onSubmit={requestTransfer} className="max-w-xl space-y-3">
                        {options.recipients.length ? (
                            <label className="block font-medium">New owner
                                <select value={recipientId} onChange={event => setRecipientId(event.target.value)} className={selectClass} required disabled={busy}>
                                    <option value="">Select an active member</option>
                                    {options.recipients.map(person => <option key={person.id} value={person.id}>
                                        {person.email && person.email !== person.name ? `${person.name} (${person.email})` : person.name}
                                    </option>)}
                                </select>
                            </label>
                        ) : <p>The new owner needs an active company membership and a verified email.</p>}
                        {options.roles.length ? (
                            <label className="block font-medium">Your role after transfer
                                <select value={formerOwnerRoleId} onChange={event => setFormerOwnerRoleId(event.target.value)} className={selectClass} required disabled={busy}>
                                    <option value="">Select a role</option>
                                    {options.roles.map(role => <option key={role.id} value={role.id}>{role.name}</option>)}
                                </select>
                            </label>
                        ) : <p>Create a non-owner role before transferring ownership.</p>}
                        <p>Stripe account ownership is managed separately.</p>
                        <div className="flex flex-wrap gap-2">
                            <button type="submit" className={buttonClass} disabled={busy || !recipientId || !formerOwnerRoleId}>Send Transfer Request</button>
                            <button type="button" className={secondaryClass} disabled={busy} onClick={() => setOptions(null)}>Cancel</button>
                        </div>
                    </form>
                ) : (
                    <button type="button" className={secondaryClass} disabled={busy} onClick={() => run('options')}>Transfer Ownership</button>
                ))}
            </div>
        </section>
    );
}
