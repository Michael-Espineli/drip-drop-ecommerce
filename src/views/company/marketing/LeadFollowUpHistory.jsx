import React, { useEffect, useState } from 'react';
import { addDoc, limit, onSnapshot, orderBy, query, serverTimestamp } from 'firebase/firestore';
import { userFacingErrorMessage } from '../../../utils/permissionErrors';

const activityLabels = {
    call: 'Call',
    email: 'Email',
    text: 'Text',
    meeting: 'Meeting',
    note: 'Note',
};
const pageSize = 20;
const maxNoteLength = 4000;
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const contactDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

function FollowUpHistoryEntry({ entry }) {
    const { plan, previousAction, estimate } = entry;
    const createdAt = entry.createdAt?.toDate();
    const completed = entry.type === 'followUpCompleted';
    const authorName = completed && !entry.authorUserId && entry.authorName === 'My Todos'
        ? 'To Do List'
        : entry.authorName;
    return (
        <li className="rounded-md border border-slate-200 bg-slate-50 p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <p className="text-sm font-semibold text-slate-900">
                    {completed ? 'Follow-up completed' : plan ? 'Follow-up plan updated' : activityLabels[entry.type] || entry.text}
                </p>
                {createdAt && (
                    <time dateTime={createdAt.toISOString()} className="text-xs text-slate-500">
                        {dateTime.format(createdAt)}
                    </time>
                )}
            </div>
            {authorName && <p className="mt-0.5 break-words text-xs text-slate-600">{authorName}</p>}
            {plan && (
                <dl className="mt-2 space-y-1 break-words text-sm text-slate-700">
                    {previousAction && <div><dt className="inline font-semibold">Previous action</dt> <dd className="inline">{previousAction}</dd></div>}
                    <div><dt className="inline font-semibold">{completed ? 'Completed action' : 'Next action'}</dt> <dd className="inline">{plan.nextAction || 'None'}</dd></div>
                    <div><dt className="inline font-semibold">Assigned to</dt> <dd className="inline">{plan.ownerName || (plan.ownerUserId ? 'Team member' : 'Unassigned')}</dd></div>
                    <div><dt className="inline font-semibold">Next contact</dt> <dd className="inline">{plan.nextContactAt ? contactDate.format(plan.nextContactAt.toDate()) : 'No date'}</dd></div>
                </dl>
            )}
            {estimate && (
                <dl className="mt-2 space-y-1 break-words text-sm text-slate-700">
                    {estimate.scheduledAt && <div><dt className="inline font-semibold">Scheduled for</dt> <dd className="inline">{contactDate.format(estimate.scheduledAt.toDate())}</dd></div>}
                    <div><dt className="inline font-semibold">Technician</dt> <dd className="inline">{estimate.technicianName || 'Unassigned'}</dd></div>
                    {entry.type === 'estimateFinished' && estimate.completedAt && (
                        <div><dt className="inline font-semibold">Finished at</dt> <dd className="inline">{dateTime.format(estimate.completedAt.toDate())}</dd></div>
                    )}
                </dl>
            )}
            {!estimate && entry.text && <p className="mt-2 whitespace-pre-wrap break-words text-sm text-slate-700">{entry.text}</p>}
        </li>
    );
}

export default function LeadFollowUpHistory({ historyRef, author, canEdit }) {
    const [entries, setEntries] = useState(null);
    const [visibleCount, setVisibleCount] = useState(pageSize);
    const [loadError, setLoadError] = useState('');
    const [type, setType] = useState('call');
    const [note, setNote] = useState('');
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState('');

    useEffect(() => {
        setLoadError('');
        return onSnapshot(query(historyRef, orderBy('createdAt', 'desc'), limit(visibleCount + 1)), snapshot => {
            setEntries(snapshot.docs.map(entry => ({ id: entry.id, ...entry.data({ serverTimestamps: 'estimate' }) })));
        }, error => {
            setEntries(null);
            setLoadError(userFacingErrorMessage(error, 'Could not load follow-up history.'));
        });
    }, [historyRef, visibleCount]);

    async function logActivity(event) {
        event.preventDefault();
        const text = note.trim();
        if (!canEdit || !author.authorUserId || !text || saving) return;
        setSaving(true);
        setSaveError('');
        try {
            await addDoc(historyRef, { ...author, type, text, createdAt: serverTimestamp() });
            setNote('');
        } catch (error) {
            setSaveError(userFacingErrorMessage(error, 'Could not log the follow-up.'));
        } finally {
            setSaving(false);
        }
    }

    return (
        <section className="mt-5 border-t border-slate-200 pt-4" aria-labelledby="lead-follow-up-history">
            <h3 id="lead-follow-up-history" className="text-base font-bold text-slate-900">Follow-up History</h3>
            {canEdit && (
                <form onSubmit={logActivity} className="mt-3">
                    <fieldset disabled={saving} className="space-y-2">
                        <label className="block text-sm font-semibold">
                            Activity
                            <select value={type} onChange={event => setType(event.target.value)} className="mt-1 w-full rounded-md border border-slate-300 p-2 text-sm font-normal">
                                {Object.entries(activityLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                            </select>
                        </label>
                        <label className="block text-sm font-semibold">
                            Follow-up outcome
                            <textarea value={note} onChange={event => setNote(event.target.value)} rows={3} maxLength={maxNoteLength} placeholder="What happened?" className="mt-1 w-full rounded-md border border-slate-300 p-2 text-sm font-normal" />
                        </label>
                        <button type="submit" disabled={!author.authorUserId || !note.trim()} className="min-h-10 rounded-md bg-blue-600 px-3 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50">
                            {saving ? 'Logging…' : 'Log Follow-up'}
                        </button>
                    </fieldset>
                    {saveError && <p role="alert" className="mt-2 text-sm text-red-700">{saveError}</p>}
                </form>
            )}
            {loadError && <p role="alert" className="mt-3 text-sm text-red-700">{loadError}</p>}
            {!loadError && !entries && <p role="status" className="mt-3 text-sm text-slate-500">Loading follow-up history…</p>}
            {entries?.length === 0 && <p className="mt-3 rounded-md border border-dashed border-slate-200 p-3 text-sm text-slate-500">No follow-ups have been logged yet.</p>}
            {!!entries?.length && (
                <ol className="mt-3 max-h-96 space-y-2 overflow-y-auto pr-1">
                    {entries.slice(0, visibleCount).map(entry => <FollowUpHistoryEntry key={entry.id} entry={entry} />)}
                </ol>
            )}
            {entries?.length > visibleCount && (
                <button type="button" onClick={() => setVisibleCount(count => count + pageSize)} className="mt-3 text-sm font-semibold text-blue-700 hover:underline">
                    Show older activity
                </button>
            )}
        </section>
    );
}
