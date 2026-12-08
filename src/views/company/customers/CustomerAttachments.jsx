import React, { useEffect, useId, useState } from 'react';
import { ArrowTopRightOnSquareIcon, PaperClipIcon, PlusIcon } from '@heroicons/react/24/outline';
import { collection, deleteDoc, doc, onSnapshot, orderBy, query, setDoc, updateDoc } from 'firebase/firestore';
import WorkspaceSectionHeader from '../../../components/workspace/WorkspaceSectionHeader';
import { workspaceButtonClass } from '../../../components/workspace/workspaceStyles';
import { appConfirm } from '../../../utils/appDialog';
import { userFacingErrorMessage } from '../../../utils/permissionErrors';

const emptyLink = { name: '', url: '', description: '' };
const fieldClass = 'mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900';

const attachmentUrl = (value) => {
    const input = value?.trim();
    if (!/^https?:\/\/[^/\s?#@\\]+(?:[/?#][^\s\\]*)?$/i.test(input || '')) return '';

    try {
        const url = new URL(input);
        return url.hostname && !url.username && !url.password && url.href.length <= 2048 ? url.href : '';
    } catch {
        return '';
    }
};

export default function CustomerAttachments({ db, companyId, customerId, canEdit }) {
    const headingId = useId();
    const [links, setLinks] = useState(null);
    const [loadError, setLoadError] = useState('');
    const [operationError, setOperationError] = useState('');
    const [draft, setDraft] = useState(null);
    const [busy, setBusy] = useState(false);

    useEffect(() => onSnapshot(
        query(collection(db, 'companies', companyId, 'customers', customerId, 'attachments'), orderBy('name')),
        (snapshot) => setLinks(snapshot.docs.map((item) => ({ ...item.data(), id: item.id }))),
        (error) => setLoadError(userFacingErrorMessage(error, 'Could not load attachments.')),
    ), [db, companyId, customerId]);

    const startDraft = (link = null) => {
        setOperationError('');
        setDraft(link ? { ...link, isNew: false } : {
            ...emptyLink,
            id: doc(collection(db, 'companies', companyId, 'customers', customerId, 'attachments')).id,
            isNew: true,
        });
    };

    const saveLink = async (event) => {
        event.preventDefault();
        if (!draft || busy || !canEdit) return;

        const name = draft.name.trim();
        const url = attachmentUrl(draft.url);
        if (!name || !url) {
            setOperationError(!name ? 'Enter a name for this link.' : 'Enter a valid link beginning with https:// or http://.');
            return;
        }

        setBusy(true);
        setOperationError('');
        try {
            const reference = doc(db, 'companies', companyId, 'customers', customerId, 'attachments', draft.id);
            const fields = { name, url, description: draft.description.trim() };
            await (draft.isNew ? setDoc(reference, fields) : updateDoc(reference, fields));
            setDraft(null);
        } catch (error) {
            setOperationError(userFacingErrorMessage(error, 'Could not save this link.'));
        } finally {
            setBusy(false);
        }
    };

    const removeLink = async (link) => {
        if (busy || !canEdit) return;
        setBusy(true);
        setOperationError('');
        try {
            if (await appConfirm(`Remove “${link.name}” from this customer profile?`)) {
                await deleteDoc(doc(db, 'companies', companyId, 'customers', customerId, 'attachments', link.id));
            }
        } catch (error) {
            setOperationError(userFacingErrorMessage(error, 'Could not remove this link.'));
        } finally {
            setBusy(false);
        }
    };

    return (
        <section aria-labelledby={headingId} className="min-w-0 rounded-lg border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
            <WorkspaceSectionHeader
                headingId={headingId}
                title="Attachments"
                icon={PaperClipIcon}
                actions={canEdit && !draft && !loadError && (
                    <button type="button" disabled={busy} onClick={() => startDraft()} className={workspaceButtonClass({ tone: 'blue' })}>
                        <PlusIcon className="h-4 w-4" aria-hidden="true" /> Add link
                    </button>
                )}
            />
            {loadError && <p role="alert" className="text-sm text-rose-700">{loadError}</p>}
            {operationError && <p role="alert" className="mb-3 text-sm text-rose-700">{operationError}</p>}
            {draft && canEdit && (
                <form onSubmit={saveLink} className="mb-4 space-y-3 rounded-md border border-slate-200 p-3">
                    <fieldset disabled={busy} className="min-w-0 space-y-3">
                        <legend className="text-sm font-semibold text-slate-900">{draft.isNew ? 'Add attachment link' : 'Edit attachment link'}</legend>
                        <label className="block text-sm font-medium text-slate-700">
                            Name
                            <input required maxLength={120} className={fieldClass} value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
                        </label>
                        <label className="block text-sm font-medium text-slate-700">
                            Link URL
                            <input required type="url" maxLength={2048} className={fieldClass} placeholder="https://drive.google.com/…" value={draft.url} onChange={(event) => setDraft({ ...draft, url: event.target.value })} />
                        </label>
                        <label className="block text-sm font-medium text-slate-700">
                            Description (optional)
                            <textarea rows={2} maxLength={1000} className={fieldClass} value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} />
                        </label>
                        <div className="flex flex-wrap justify-end gap-2">
                            <button type="button" className={workspaceButtonClass({ tone: 'slate' })} onClick={() => { setDraft(null); setOperationError(''); }}>Cancel</button>
                            <button type="submit" className={workspaceButtonClass({ tone: 'blue' })}>{busy ? 'Saving…' : 'Save link'}</button>
                        </div>
                    </fieldset>
                </form>
            )}
            {!loadError && links === null && <p role="status" className="text-sm text-slate-500">Loading attachments…</p>}
            {!loadError && links?.length === 0 && <p className="text-sm text-slate-500">No attachment links yet.</p>}
            {!loadError && links?.length > 0 && (
                <ul className="divide-y divide-slate-200">
                    {links.map((link) => {
                        const url = attachmentUrl(link.url);
                        return (
                            <li key={link.id} className="flex flex-wrap items-start justify-between gap-2 py-3 first:pt-0 last:pb-0">
                                <div className="min-w-0 flex-1 break-words">
                                    {url ? (
                                        <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex max-w-full items-center gap-1 text-sm font-semibold text-blue-700 hover:underline">
                                            <span className="min-w-0">{link.name}</span>
                                            <ArrowTopRightOnSquareIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
                                        </a>
                                    ) : <p className="text-sm font-semibold text-slate-900">{link.name} (invalid link)</p>}
                                    {link.description && <p className="mt-1 whitespace-pre-wrap text-sm text-slate-600">{link.description}</p>}
                                </div>
                                {canEdit && !draft && (
                                    <div className="flex gap-2">
                                        <button type="button" disabled={busy} aria-label={`Edit ${link.name}`} className={workspaceButtonClass({ tone: 'slate' })} onClick={() => startDraft(link)}>Edit</button>
                                        <button type="button" disabled={busy} aria-label={`Remove ${link.name}`} className={workspaceButtonClass({ tone: 'rose' })} onClick={() => removeLink(link)}>Remove</button>
                                    </div>
                                )}
                            </li>
                        );
                    })}
                </ul>
            )}
        </section>
    );
}
