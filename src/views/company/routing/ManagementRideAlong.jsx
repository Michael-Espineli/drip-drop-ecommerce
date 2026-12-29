import React, { useCallback, useEffect, useRef, useState } from 'react';
import { httpsCallable } from 'firebase/functions';
import { functions } from '../../../utils/config';
import { workspaceButtonClass } from '../../../components/workspace/workspaceStyles';
import { userFacingErrorMessage } from '../../../utils/permissionErrors';

const inputStyle = 'rounded-md border border-theme bg-surface px-3 py-2 text-sm text-theme';
const sharingFields = { customer: 'Customer name', address: 'Address and directions', access: 'Access instructions and gate codes',
    tasks: 'Tasks', readings: 'Water readings', dosages: 'Dosages', photos: 'Photos', equipment: 'Equipment',
    instructions: 'Service instructions', notes: 'Notes' };
const recordable = new Set(['tasks', 'readings', 'dosages', 'photos', 'notes']);
const defaults = { view: ['customer', 'address', 'instructions', 'tasks'], record: ['tasks'] };
const stopName = stop => stop.customer || `Stop ${stop.ordinal}`;
const toggle = (values, id) => values.includes(id) ? values.filter(value => value !== id) : [...values, id];

function Button({ children, muted, ...attributes }) {
    return <button type="button" className={workspaceButtonClass({ tone: muted ? 'slate' : 'blue' })} {...attributes}>{children}</button>;
}

function SharingFields({ value, onChange }) {
    return <fieldset className="space-y-2 rounded-md border border-theme p-3">
        <legend className="px-1 font-semibold">What trainees can see</legend>
        {Object.entries(sharingFields).map(([id, label]) => <div key={id} className="flex flex-wrap gap-x-4 text-sm">
            <label><input type="checkbox" checked={value.view.includes(id)} onChange={() => onChange({ ...value, view: toggle(value.view, id) })} /> {label}</label>
            {value.view.includes(id) && recordable.has(id) && <label className="text-theme-muted"><input type="checkbox" checked={value.record.includes(id)}
                onChange={() => onChange({ ...value, record: toggle(value.record, id) })} /> Allow recording</label>}
        </div>)}
    </fieldset>;
}

async function jpegFile(file) {
    const bitmap = await createImageBitmap(file);
    try {
        const ratio = Math.min(1, 1200 / Math.max(bitmap.width, bitmap.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
        canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
        canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/jpeg', 0.63).split(',')[1];
    } finally { bitmap.close(); }
}

function PrivatePhoto({ id, readPhoto }) {
    const [source, setSource] = useState('');
    const [error, setError] = useState(false);
    return source ? <img src={source} alt="Ride-along evidence" className="max-h-48 rounded-md" /> :
        <Button muted onClick={() => readPhoto(id).then(result => setSource(`data:image/jpeg;base64,${result.jpeg}`)).catch(() => setError(true))}>
            {error ? 'Retry photo' : 'View photo'}
        </Button>;
}

function RideAlongForm({ fields, initial, onSave, onPhoto, readPhoto, busy }) {
    const [answers, setAnswers] = useState(initial || {});
    const [error, setError] = useState('');
    const set = (key, value) => setAnswers(current => ({ ...current, [key]: value }));
    return <div className="space-y-3">
        {fields.map(field => <div key={field.id} className="grid gap-1 text-sm">
            <label htmlFor={`ride-field-${field.id}`} className="font-medium">{field.label}</label>
            {field.options ? <select id={`ride-field-${field.id}`} className={inputStyle} value={answers[field.id] || ''} onChange={e => set(field.id, e.target.value)}>
                <option value="">Not entered</option>{field.options.map(option => <option key={option}>{option}</option>)}
            </select> : field.type === 'photo' ? <div className="space-y-1">
                {answers[field.id] && <PrivatePhoto id={answers[field.id]} readPhoto={readPhoto} />}
                <input id={`ride-field-${field.id}`} type="file" accept="image/*" disabled={busy} onChange={e => {
                    const file = e.target.files[0];
                    if (file) onPhoto(file).then(result => set(field.id, result.id)).catch(failure => setError(userFacingErrorMessage(failure)));
                }} />
            </div> : field.type === 'check' ? <input id={`ride-field-${field.id}`} type="checkbox" className="justify-self-start"
                checked={answers[field.id] === 'Yes'} onChange={e => set(field.id, e.target.checked ? 'Yes' : '')} /> : field.type === 'notes' ?
                <textarea id={`ride-field-${field.id}`} className={inputStyle} maxLength={1600} value={answers[field.id] || ''} onChange={e => set(field.id, e.target.value)} /> :
                <input id={`ride-field-${field.id}`} className={inputStyle} type={field.type === 'date' ? 'date' : 'text'} value={answers[field.id] || ''}
                    onChange={e => set(field.id, e.target.value)} />}
        </div>)}
        {error && <p className="text-sm text-rose-600" role="alert">{error}</p>}
        <Button disabled={busy} onClick={() => onSave(answers)}>Save</Button>
    </div>;
}

function RideAlongStop({ session, stop, uid, call, goBack }) {
    const [detail, setDetail] = useState(null);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [entries, setEntries] = useState({});
    const [note, setNote] = useState('');
    const auditing = session.organizer && session.mode === 'audit';
    const trainer = session.organizer && session.mode === 'training';
    const [tab, setTab] = useState(auditing ? 'Audit' : trainer ? 'Review' : 'Service');
    const [selectedEntries, setSelectedEntries] = useState({});
    const [confirmFinish, setConfirmFinish] = useState(false);
    const withStop = useCallback((action, fields = {}) => call(action, { sessionId: session.id, stopId: stop.id, ...fields }), [call, session.id, stop.id]);
    const refresh = useCallback(async (keepDraft = false) => {
        const result = await withStop('stop');
        setDetail(result);
        if (!keepDraft) {
            const mine = result.visits.find(visit => visit.uid === uid);
            setEntries(auditing ? {} : Object.fromEntries((mine?.drafts || []).map(entry => [entry.id, entry.value])));
            setNote(mine?.note || '');
        }
    }, [auditing, uid, withStop]);
    useEffect(() => { refresh().catch(failure => setError(userFacingErrorMessage(failure))); }, [refresh]);
    const mine = detail?.visits.find(visit => visit.uid === uid);
    const completed = mine?.status === 'completed';
    const active = session.status === 'active';
    const edit = section => active && detail.recordsAllowed.includes(section) && !trainer && (auditing ? detail.status !== 'finished' : !completed);
    const values = () => Object.fromEntries(Object.entries(entries).filter(([, value]) => value !== ''));
    const run = async (action, fields = {}, before) => {
        if (busy) return;
        setError(''); setBusy(true);
        try { if (before) await before(); await withStop(action, fields); await refresh(); }
        catch (failure) { setError(userFacingErrorMessage(failure)); }
        finally { setBusy(false); }
    };
    const upload = async (file, purpose) => {
        setBusy(true);
        try { const result = await withStop('uploadPhoto', { purpose, jpeg: await jpegFile(file) }); await refresh(true); return result; }
        finally { setBusy(false); }
    };
    const readPhoto = id => withStop('readPhoto', { photoId: id });
    return <div className="space-y-3">
        <Button muted onClick={goBack}>Back to Stops</Button>
        {error && <p role="alert" className="text-sm text-rose-600">{error}</p>}
        {!detail ? (!error && <p role="status">Loading stop…</p>) : <>
            <div><h3 className="font-semibold">{stopName(stop)}</h3>{detail.address && <p>{detail.address}</p>}
                <p className="text-sm text-theme-muted">Service {detail.status}{!trainer && ` · Ride-along ${mine?.status || 'upcoming'}`}</p></div>
            {(auditing || trainer) && <div className="flex gap-2">{(auditing ? ['Audit', 'Service'] : ['Review', 'Service']).map(section =>
                <Button key={section} muted={section !== tab} aria-pressed={section === tab} onClick={() => setTab(section)}>{section}</Button>)}</div>}
            {tab === 'Audit' && <>
                <RideAlongForm fields={detail.auditForm} initial={detail.audit} busy={busy} onPhoto={file => upload(file, 'audit')} readPhoto={readPhoto}
                    onSave={answers => run('saveAudit', { answers, revision: detail.auditRevision })} />
                <label className="grid gap-1 text-sm">Stop-level observation<textarea className={inputStyle} value={note} onChange={e => setNote(e.target.value)} /></label>
                <Button disabled={busy || !note.trim()} onClick={() => run('assist', { entries: {}, note })}>Save Observation</Button>
            </>}
            {tab === 'Review' && (!detail.visits.length ? <p>No trainee submissions.</p> : detail.visits.map(visit => <fieldset key={visit.uid} className="space-y-2 rounded-md border border-theme p-3">
                <legend className="px-1 font-semibold">{visit.author}</legend>
                {visit.drafts.map(draft => {
                    const field = detail.entries.find(entry => entry.id === draft.id);
                    return field && <label key={draft.id} className="block text-sm"><input type="checkbox" disabled={visit.applied.includes(draft.id) || visit.status !== 'completed' || draft.base !== field.current}
                        checked={visit.applied.includes(draft.id) || !!selectedEntries[visit.uid]?.includes(draft.id)}
                        onChange={() => setSelectedEntries(current => ({ ...current, [visit.uid]: toggle(current[visit.uid] || [], draft.id) }))} />
                        {' '}{field.label} · Trainee {draft.value} · Live {field.current || 'empty'}{draft.base !== field.current && ' · Live entry changed'}</label>;
                })}
                {visit.photos.map(photo => <div key={photo.id} className="flex items-center gap-2"><label><input type="checkbox" disabled={visit.applied.includes(photo.id) || visit.status !== 'completed'}
                    checked={visit.applied.includes(photo.id) || !!selectedEntries[visit.uid]?.includes(photo.id)} onChange={() => setSelectedEntries(current => ({ ...current, [visit.uid]: toggle(current[visit.uid] || [], photo.id) }))} /> Apply photo</label>
                    <PrivatePhoto id={photo.id} readPhoto={readPhoto} /></div>)}
                <Button disabled={busy || detail.status === 'finished' || !selectedEntries[visit.uid]?.length}
                    onClick={() => run('apply', { traineeId: visit.uid, revision: visit.revision, entryIds: selectedEntries[visit.uid] })}>Apply to Live Stop</Button>
            </fieldset>))}
            {tab === 'Service' && <>
                {[detail.instructions, detail.access, ...detail.equipment].filter(Boolean).map((line, i) => <p key={i} className="text-sm">{line}</p>)}
                {detail.entries.map(entry => <label key={entry.id} className="grid gap-1 text-sm">{entry.label}{entry.current ? ` · ${entry.current}` : ''}
                    {edit(entry.section) && (entry.section === 'tasks' ? <input type="checkbox" aria-label={`Finish ${entry.label}`} className="justify-self-start"
                        disabled={entry.current === 'Finished'} checked={entries[entry.id] === 'Finished'} onChange={e => setEntries(current => ({ ...current, [entry.id]: e.target.checked ? 'Finished' : '' }))} /> :
                        <input className={inputStyle} inputMode={entry.section === 'notes' ? 'text' : 'decimal'} value={entries[entry.id] || ''}
                            onChange={e => setEntries(current => ({ ...current, [entry.id]: e.target.value }))} />)}
                </label>)}
                {detail.photos?.map(photo => <img src={photo.url} key={photo.id} alt={photo.label} className="max-h-48 rounded-md" />)}
                {mine?.photos.map(photo => <PrivatePhoto key={photo.id} id={photo.id} readPhoto={readPhoto} />)}
                {edit('photos') && <label className="grid gap-1 text-sm">Add photo<input type="file" accept="image/*" disabled={busy} onChange={e => {
                    const file = e.target.files[0];
                    if (file) upload(file, 'work').catch(failure => setError(userFacingErrorMessage(failure)));
                }} /></label>}
                {!trainer && active && Object.keys(values()).length > 0 && <Button disabled={busy}
                    onClick={() => run(auditing ? 'assist' : 'draft', { entries: values(), revision: mine?.revision || 0 })}>{auditing ? 'Save Service Contributions' : 'Save Training Entries'}</Button>}
            </>}
            {active && !trainer && <div className="flex flex-wrap gap-2">
                {!completed && (mine?.status === 'started' ? <Button disabled={busy} onClick={() => run('finish', {}, !auditing && Object.keys(values()).length ?
                    () => withStop('draft', { entries: values(), revision: mine?.revision || 0 }) : undefined)}>{auditing ? 'Complete Manager Visit' : 'Finish Training Stop'}</Button> :
                    <Button disabled={busy} onClick={() => run('start')}>{auditing ? 'Start Manager Visit' : 'Start Training Stop'}</Button>)}
                {!completed && mine?.status !== 'skipped' && <Button muted disabled={busy} onClick={() => run('skip')}>Skip Stop</Button>}
                {auditing && detail.status !== 'finished' && <Button muted disabled={busy} onClick={() => {
                    if (confirmFinish) run('finishLive'); else setConfirmFinish(true);
                }}>{confirmFinish ? 'Confirm Finish on Behalf of Technician' : 'Finish Live Service Stop…'}</Button>}
            </div>}
        </>}
    </div>;
}

function RideAlongSession({ initial, uid, call, onBack }) {
    const [session, setSession] = useState(initial);
    const [stop, setStop] = useState(null);
    const [currentForm, setCurrentForm] = useState(null);
    const [reports, setReports] = useState([]);
    const [sharing, setSharing] = useState(initial.sharing);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [confirmFinish, setConfirmFinish] = useState(false);
    const [shareTarget, setShareTarget] = useState(null);
    const [correction, setCorrection] = useState(null);
    const refresh = useCallback(async () => {
        const result = await call('detail', { sessionId: initial.id });
        setSession(result); setSharing(result.sharing);
    }, [call, initial.id]);
    useEffect(() => { refresh().catch(failure => setError(userFacingErrorMessage(failure))); }, [refresh]);
    useEffect(() => {
        if (session.reportStatus !== 'queued') return undefined;
        const timer = window.setInterval(() => refresh().catch(() => {}), 2000);
        return () => window.clearInterval(timer);
    }, [refresh, session.reportStatus]);
    const run = async (action, fields = {}) => {
        setBusy(true); setError('');
        try {
            const result = await call(action, { sessionId: initial.id, ...fields });
            if (action === 'reports') setReports(result.reports);
            else {
                setCurrentForm(null);
                if (action === 'correctReport') { setCorrection(null); setReports([]); }
                await refresh();
            }
        } catch (failure) { setError(userFacingErrorMessage(failure)); }
        finally { setBusy(false); }
    };
    if (stop) return <RideAlongStop key={stop.id} session={session} stop={stop} uid={uid} call={call}
        goBack={() => { setStop(null); refresh().catch(failure => setError(userFacingErrorMessage(failure))); }} />;
    const open = session.status === 'active';
    return <div className="space-y-3">
        <Button muted onClick={onBack}>Back to Ride-Alongs</Button>
        {error && <p role="alert" className="text-sm text-rose-600">{error}</p>}
        <h3 className="font-semibold">{session.routeName}</h3>
        {session.rateCents != null && <p className="text-sm">Your rate per stop {(session.rateCents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })}</p>}
        {(session.stops || []).map(item => <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-theme p-3">
            <div><p>{stopName(item)}</p><p className="text-sm text-theme-muted">{item.status}{item.address ? ` · ${item.address}` : ''}</p></div>
            <Button muted disabled={!open || !item.available} onClick={() => setStop(item)}>Open Stop</Button>
        </div>)}
        {open && session.forms && (session.organizer ? (session.participants || []).filter(person => ['trainee', 'technician'].includes(person.role)).map(person =>
            <Button muted key={person.uid} onClick={() => setCurrentForm({ uid: person.uid, kind: 'evaluation' })}>Evaluate {person.name}</Button>) :
            <Button muted onClick={() => setCurrentForm({ uid, kind: 'reflection' })}>Technician Reflection</Button>)}
        {!session.organizer && <Button muted onClick={() => setCurrentForm({ uid, kind: 'private' })}>Private Technician Notes</Button>}
        {currentForm?.kind === 'private' && <RideAlongForm key="private" fields={[{ id: 'note', label: 'For your own reference', type: 'notes' }]}
            busy={busy} initial={{ note: session.personalNotes }} onSave={answers => run('personalNotes', { note: answers.note || '' })} />}
        {currentForm && currentForm.kind !== 'private' && <RideAlongForm key={`${currentForm.uid}:${currentForm.kind}`} fields={session.forms[currentForm.kind]} busy={busy}
            initial={session.evaluations?.find(item => item.uid === currentForm.uid && item.kind === currentForm.kind)?.answers}
            onSave={answers => run('evaluation', { kind: currentForm.kind, technicianId: currentForm.uid, answers })} />}
        {open && session.organizer && session.mode === 'training' && <>
            <SharingFields value={sharing} onChange={setSharing} />
            <div className="flex flex-wrap gap-2">
                <Button muted disabled={busy} onClick={() => run('settings', { sharing })}>Save Sharing Settings</Button>
                {(session.participants || []).filter(person => person.role === 'trainee').map(person =>
                    <Button muted disabled={busy} key={person.uid} onClick={() => run('removeTrainee', { traineeId: person.uid })}>Remove {person.name}</Button>)}
            </div>
        </>}
        {session.organizer && (open ? <Button disabled={busy} onClick={() => confirmFinish ? run('finalize') : setConfirmFinish(true)}>
            {confirmFinish ? 'Confirm Finish and Generate Performance Notes' : 'Finish Ride-Along'}</Button> : session.reportStatus === 'ready' ?
            <Button muted disabled={busy} onClick={() => run('reports')}>View Performance Notes</Button> : <p role="status">Generating performance notes…</p>)}
        {reports.map(report => <div key={report.id} className="rounded-md border border-theme p-3">
            <h4 className="font-semibold">{report.technicianName} · {report.title}</h4><p className="whitespace-pre-wrap text-sm">{report.note}</p>
            <div className="mt-3 flex flex-wrap gap-2">
                <Button muted disabled={busy} onClick={() => {
                    if (shareTarget === report.id) { setShareTarget(null); run('shareReport', { technicianId: report.technicianId }); }
                    else setShareTarget(report.id);
                }}>{shareTarget === report.id ? `Confirm Share with ${report.technicianName}` : 'Share Coaching…'}</Button>
                <Button muted disabled={busy} onClick={() => setCorrection({ id: report.id, note: '', requestId: crypto.randomUUID() })}>Add Correction…</Button>
            </div>
            {correction?.id === report.id && <div className="mt-2 grid gap-2">
                <label className="grid gap-1">Correction<textarea className={inputStyle} maxLength={1600} value={correction.note}
                    onChange={e => setCorrection(current => ({ ...current, note: e.target.value }))} /></label>
                <Button disabled={busy || !correction.note.trim()} onClick={() => run('correctReport', { technicianId: report.technicianId,
                    note: correction.note, requestId: correction.requestId })}>Save Correction</Button>
            </div>}
        </div>)}
    </div>;
}

export default function ManagementRideAlong({ companyId, uid, routeId, mode, onClose }) {
    const dialog = useRef(null);
    const requestId = useRef(crypto.randomUUID());
    const [preview, setPreview] = useState(null);
    const [sessions, setSessions] = useState([]);
    const [selected, setSelected] = useState(null);
    const [stops, setStops] = useState([]);
    const [trainees, setTrainees] = useState([]);
    const [sharing, setSharing] = useState(defaults);
    const [settings, setSettings] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const call = useCallback(async (action, fields = {}) => (await httpsCallable(functions, 'manageRideAlong')({ companyId, action, ...fields })).data, [companyId]);
    useEffect(() => {
        const element = dialog.current;
        element.showModal?.();
        return () => element.close?.();
    }, []);
    useEffect(() => {
        let current = true;
        setBusy(true);
        call(mode ? 'preview' : 'list', mode ? { routeId, mode } : {}).then(result => {
            if (!current) return;
            if (mode) setPreview(result);
            setSessions(result.sessions || []);
        }).catch(failure => { if (current) setError(userFacingErrorMessage(failure)); }).finally(() => { if (current) setBusy(false); });
        return () => { current = false; };
    }, [call, mode, routeId]);
    const create = async () => {
        setBusy(true); setError('');
        try {
            const result = await call('create', { routeId, mode, stopIds: stops, traineeIds: trainees, sharing, requestId: requestId.current });
            requestId.current = crypto.randomUUID();
            setSessions(current => [result, ...current.filter(session => session.id !== result.id)]);
            setSelected(result); setSettings(false);
        } catch (failure) { setError(userFacingErrorMessage(failure)); }
        finally { setBusy(false); }
    };
    return <dialog ref={dialog} aria-labelledby="management-ride-title" onCancel={event => { event.preventDefault(); onClose(); }}
        className="max-h-[90vh] w-[min(94vw,44rem)] rounded-lg border border-theme bg-surface p-0 text-theme shadow-xl backdrop:bg-black/50">
        <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-theme bg-surface px-4 py-3">
            <h2 id="management-ride-title" className="text-lg font-semibold">{mode === 'training' ? 'Train on My Route' : mode === 'audit' ? 'Ride Along & Audit' : 'Ride-Alongs'}</h2>
            <Button muted onClick={onClose}>Close</Button>
        </div>
        <div className="space-y-3 p-4">
            {error && <p role="alert" className="text-sm text-rose-600">{error}</p>}
            {selected ? <RideAlongSession initial={selected} uid={uid} call={call} onBack={() => setSelected(null)} /> : <>
                {sessions.map(session => <div key={session.id} className="flex items-center justify-between gap-2 rounded-md border border-theme p-3">
                    <div><p className="font-semibold">{session.routeName}</p><p className="text-sm text-theme-muted">{session.mode === 'training' ? 'Training' : 'Audit'} · {session.status}</p></div>
                    <Button muted onClick={() => setSelected(session)}>Open</Button>
                </div>)}
                {preview ? settings ? <>
                    {mode === 'training' && <><fieldset className="grid gap-2 rounded-md border border-theme p-3"><legend className="px-1 font-semibold">Trainees</legend>
                        {preview.candidates.map(person => <label key={person.uid}><input type="checkbox" checked={trainees.includes(person.uid)}
                            onChange={() => setTrainees(current => toggle(current, person.uid))} /> {person.name}</label>)}
                    </fieldset><SharingFields value={sharing} onChange={setSharing} /></>}
                    <p className="text-sm text-theme-muted">{stops.length} stops selected</p>
                    <div className="flex flex-wrap gap-2"><Button muted onClick={() => setSettings(false)}>Change Stops</Button>
                        <Button disabled={busy || (mode === 'training' && !trainees.length)} onClick={create}>Start Ride-Along</Button></div>
                </> : <fieldset className="grid gap-2 rounded-md border border-theme p-3">
                    <legend className="px-1 font-semibold">{preview.routeName}</legend>
                    <div><Button muted disabled={!preview.stops.length} onClick={() => setStops(stops.length === preview.stops.length ? [] : preview.stops.map(item => item.id))}>
                        {stops.length === preview.stops.length && stops.length > 0 ? 'Clear Selection' : 'Select All Stops'}</Button></div>
                    {preview.stops.map(item => <label key={item.id}><input type="checkbox" checked={stops.includes(item.id)} onChange={() => setStops(current => toggle(current, item.id))} /> {stopName(item)}{item.address ? ` · ${item.address}` : ''}</label>)}
                    {!preview.stops.length && <p>No upcoming or in-progress stops.</p>}
                    <div><Button disabled={!stops.length} onClick={() => setSettings(true)}>Continue</Button></div>
                </fieldset> : !sessions.length && !error && <p role="status">{busy ? 'Loading ride-alongs…' : 'No ride-alongs.'}</p>}
            </>}
        </div>
    </dialog>;
}
