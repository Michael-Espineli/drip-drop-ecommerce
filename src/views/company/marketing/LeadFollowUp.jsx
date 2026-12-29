import React, {useContext, useEffect, useMemo, useState} from 'react';
import {collection, doc, onSnapshot, runTransaction, serverTimestamp} from 'firebase/firestore';
import {httpsCallable} from 'firebase/functions';
import {Context} from '../../../context/AuthContext';
import {db, functions} from '../../../utils/config';
import LeadFollowUpHistory from './LeadFollowUpHistory';
import LeadFollowUpStatus, { getLeadFollowUpStatus } from './LeadFollowUpStatus';

const dateInput = value => {
  const date = value?.toDate?.() || (value ? new Date(value) : null);
  if (!date || Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};

const readPlan = value => ({
  ownerUserId: value?.ownerUserId || '',
  ownerName: value?.ownerName || '',
  nextAction: typeof value?.nextAction === 'string' ? value.nextAction : '',
  nextContactDate: dateInput(value?.nextContactAt),
});

const readFollowUp = value => ({
  plan: readPlan(value),
  status: getLeadFollowUpStatus(value),
  followUpId: value?.followUpId || '',
  plannedByUserId: value?.plannedByUserId || value?.updatedByUserId || '',
  updatedAt: value?.updatedAt?.valueOf() ?? null,
});
const samePlan = (previous, next) => Object.keys(next).every(field => previous?.[field] === next[field]);
const sameFollowUp = (previous, next) => previous?.status === next.status &&
  previous.followUpId === next.followUpId && samePlan(previous.plan, next.plan);

export default function LeadFollowUp({leadId, companyId, canEdit}) {
  const {user, dataBaseUser} = useContext(Context);
  const [form, setForm] = useState(() => readPlan());
  const [savedFollowUp, setSavedFollowUp] = useState(null);
  const [planningNext, setPlanningNext] = useState(false);
  const [members, setMembers] = useState([]);
  const [memberError, setMemberError] = useState('');
  const [busy, setBusy] = useState(''), [error, setError] = useState(''), [saved, setSaved] = useState(false);
  const historyRef = useMemo(() => collection(db, 'companies', companyId, 'leadFollowUpHistory', leadId, 'entries'), [companyId, leadId]);
  const author = {
    authorUserId: user?.uid || '',
    authorName: (dataBaseUser?.userName || user?.displayName || user?.email || 'Team member').slice(0, 200),
  };

  useEffect(() => {
    setForm(readPlan()); setSavedFollowUp(null); setPlanningNext(false); setError(''); setSaved(false);
    if (!companyId || !leadId) return undefined;
    let lastFollowUp;
    return onSnapshot(doc(db, 'companies', companyId, 'leadPrivateNotes', leadId), snapshot => {
      const next = readFollowUp(snapshot.data()?.salesFollowUp);
      if (!sameFollowUp(lastFollowUp, next)) {
        setForm(next.plan);
        setPlanningNext(false);
      }
      lastFollowUp = next;
      setSavedFollowUp(next);
    }, e => setError(e.message || 'Could not load follow-up.'));
  }, [companyId, leadId]);
  useEffect(() => {
    setMembers([]);
    setMemberError('');
    if (!companyId || !canEdit) return undefined;
    let active = true;
    httpsCallable(functions, 'listLeadReviewAssignees')({companyId}).then(({data}) => {
      if (active) setMembers(data.members);
    }).catch(() => {
      if (active) setMemberError('Could not load the team list.');
    });
    return () => { active = false; };
  }, [companyId, canEdit]);

  const change = (field, value) => { setSaved(false); setForm(current => ({...current, [field]: value})); };
  const assign = (ownerUserId, ownerName) => {
    setSaved(false);
    setForm(current => ({...current, ownerUserId, ownerName}));
  };
  const legacyNameOnly = !form.ownerUserId && form.ownerName;
  const selectedOwner = form.ownerUserId || (legacyNameOnly ? 'legacy-name' : '');
  const status = savedFollowUp?.status;
  const completed = status === 'completed';
  const todoAssigneeId = savedFollowUp?.plan.ownerUserId || savedFollowUp?.plannedByUserId;
  const canComplete = canEdit || todoAssigneeId === author.authorUserId;
  const draftChanged = !samePlan(savedFollowUp?.plan, form);
  const hasNewAction = Boolean(form.nextAction.trim() || form.nextContactDate);
  function planNext() {
    setSaved(false);
    setError('');
    setForm({ ...savedFollowUp.plan, nextAction: '', nextContactDate: '' });
    setPlanningNext(true);
  }

  async function save() {
    if (!savedFollowUp || !canEdit || !author.authorUserId || busy ||
      (completed && (!planningNext || !hasNewAction))) return;
    setBusy('saving'); setError(''); setSaved(false);
    try {
      const notesRef = doc(db, 'companies', companyId, 'leadPrivateNotes', leadId);
      const entryRef = doc(historyRef);
      const plan = {
        ownerUserId: form.ownerUserId,
        ownerName: form.ownerName.trim(),
        nextAction: form.nextAction.trim(),
        nextContactAt: form.nextContactDate ? new Date(`${form.nextContactDate}T12:00:00`) : null,
      };
      const next = readFollowUp(plan);
      await runTransaction(db, async transaction => {
        const snapshot = await transaction.get(notesRef);
        const previous = readFollowUp(snapshot.data()?.salesFollowUp);
        if (!sameFollowUp(previous, savedFollowUp)) {
          throw new Error('The follow-up changed while you were editing. Review the latest plan and try again.');
        }
        const starting = previous.status !== 'open' && next.status === 'open';
        transaction.set(notesRef, {
          id: leadId, companyId, leadId, visibility: 'companyOnly',
          salesFollowUp: {
            ...plan, status: next.status, followUpId: starting ? entryRef.id : next.status ? previous.followUpId : '',
            plannedByUserId: next.status ? (starting ? author.authorUserId : previous.plannedByUserId || author.authorUserId) : '',
            completedAt: null, completedByUserId: '', completedByName: '',
            updatedAt: serverTimestamp(), updatedByUserId: author.authorUserId,
          },
        }, { merge: true });
        if (starting || !samePlan(previous.plan, next.plan)) {
          transaction.set(entryRef, {
            ...author, type: 'plan', createdAt: serverTimestamp(), plan,
            previousAction: previous.plan.nextAction !== plan.nextAction ? previous.plan.nextAction : '',
          });
        }
      });
      setSaved(true);
    } catch (e) { setError(e.message || 'Could not save follow-up.'); }
    finally { setBusy(''); }
  }
  async function complete() {
    if (!canComplete || !author.authorUserId || status !== 'open' || draftChanged || busy) return;
    setBusy('completing'); setError(''); setSaved(false);
    try {
      await httpsCallable(functions, 'completeLeadFollowUp')({
        companyId, leadId, expectedFollowUpId: savedFollowUp.followUpId, expectedUpdatedAt: savedFollowUp.updatedAt,
      });
    } catch (e) { setError(e.message || 'Could not complete follow-up.'); }
    finally { setBusy(''); }
  }
  return <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm" aria-label="Sales follow-up">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-lg font-semibold text-slate-900">Sales Follow-up <span className="ml-2 text-xs font-normal text-slate-500">Company only</span></h3>
      <LeadFollowUpStatus status={status} />
    </div>
    {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
    {completed && !planningNext ? (
      <div className="mt-3 space-y-3">
        {savedFollowUp.plan.nextAction && <p className="break-words text-sm text-slate-700">{savedFollowUp.plan.nextAction}</p>}
        {canEdit && <button type="button" onClick={planNext} disabled={Boolean(busy)} className="min-h-10 rounded-md border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 disabled:opacity-50">Plan Next Follow-up</button>}
      </div>
    ) : (
      <>
        {canEdit && <p className="mt-2 text-sm text-slate-600">The linked To Do item goes to the salesperson or, if unassigned, the person who planned the follow-up.</p>}
        <fieldset disabled={!savedFollowUp || !canEdit || Boolean(busy)} className="mt-4 space-y-3">
          <label className="block text-sm font-semibold">Assigned salesperson
            <select value={selectedOwner} onChange={e => {
              const member = members.find(option => option.userId === e.target.value);
              assign(member?.userId || '', member?.name || '');
            }} className="mt-1 w-full rounded-md border border-slate-300 p-2">
              <option value="">Unassigned</option>
              {selectedOwner && !members.some(member => member.userId === selectedOwner) && (
                <option value={selectedOwner} disabled>{form.ownerName || 'Current assignee'}</option>
              )}
              {members.map(member => <option key={member.userId} value={member.userId}>{member.name}</option>)}
            </select>
          </label>
          {memberError && <p role="status" className="text-sm text-slate-600">{memberError}</p>}
          <button type="button" disabled={!author.authorUserId} onClick={() => assign(author.authorUserId, author.authorName)} className="rounded-md border border-slate-300 px-3 py-2 text-sm font-semibold">Assign to Me</button>
          <label className="block text-sm font-semibold">Next action<input aria-label="Next sales action" value={form.nextAction} onChange={e => change('nextAction', e.target.value)} placeholder="Call customer, prepare agreement, collect billing…" className="mt-1 w-full rounded-md border border-slate-300 p-2" /></label>
          <label className="block text-sm font-semibold">Next contact date<input aria-label="Next contact date" type="date" value={form.nextContactDate} onChange={e => change('nextContactDate', e.target.value)} className="mt-1 w-full rounded-md border border-slate-300 p-2" /></label>
          {canEdit && <div className="flex flex-wrap gap-2">
            <button type="button" onClick={save} disabled={!author.authorUserId || (planningNext && !hasNewAction)} className="min-h-[44px] rounded-md bg-blue-600 px-4 py-2 font-semibold text-white disabled:opacity-50">
              {busy === 'saving' ? 'Saving…' : planningNext ? 'Save Next Follow-up' : 'Save Follow-up'}
            </button>
            {planningNext && <button type="button" onClick={() => { setPlanningNext(false); setError(''); }} className="rounded-md border border-slate-300 px-3 py-2 text-sm font-semibold">Cancel</button>}
          </div>}
        </fieldset>
        {status === 'open' && canComplete && !!author.authorUserId && (
          <button type="button" onClick={complete} disabled={Boolean(busy) || draftChanged} title={draftChanged ? 'Save your follow-up changes first' : undefined} className="mt-3 min-h-10 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-800 disabled:opacity-50">
            {busy === 'completing' ? 'Completing…' : 'Mark Completed'}
          </button>
        )}
      </>
    )}
    {saved && <p role="status" className="mt-2 text-sm text-emerald-700">Follow-up saved.</p>}
    <LeadFollowUpHistory historyRef={historyRef} author={author} canEdit={canEdit} />
  </section>;
}
