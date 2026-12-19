import React, {useContext, useEffect, useState} from 'react';
import {doc, onSnapshot, serverTimestamp, setDoc} from 'firebase/firestore';
import {httpsCallable} from 'firebase/functions';
import {Context} from '../../../context/AuthContext';
import {db, functions} from '../../../utils/config';

const emptyFollowUp = () => ({ownerUserId: '', ownerName: '', nextAction: '', nextContactDate: ''});

const dateInput = value => {
  const date = value?.toDate?.() || (value ? new Date(value) : null);
  if (!date || Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};
export default function LeadFollowUp({leadId, companyId, canEdit}) {
  const {user, dataBaseUser} = useContext(Context);
  const [form, setForm] = useState(emptyFollowUp);
  const [loaded, setLoaded] = useState(false);
  const [members, setMembers] = useState([]);
  const [memberError, setMemberError] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [saved, setSaved] = useState(false);
  useEffect(() => {
    setForm(emptyFollowUp()); setLoaded(false); setError(''); setSaved(false);
    if (!companyId || !leadId) return undefined;
    let lastFollowUp;
    return onSnapshot(doc(db, 'companies', companyId, 'leadPrivateNotes', leadId), snapshot => {
      const value = snapshot.data()?.salesFollowUp || {};
      const next = {
        ownerUserId: value.ownerUserId || '',
        ownerName: value.ownerName || '',
        nextAction: value.nextAction || '',
        nextContactDate: dateInput(value.nextContactAt),
      };
      if (!lastFollowUp || Object.keys(next).some(field => next[field] !== lastFollowUp[field])) {
        lastFollowUp = next;
        setForm(next);
      }
      setLoaded(true);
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
  async function save() {
    if (!loaded || !canEdit || busy) return;
    setBusy(true); setError('');
    try {
      await setDoc(doc(db, 'companies', companyId, 'leadPrivateNotes', leadId), {id: leadId, companyId, leadId, visibility: 'companyOnly',
        salesFollowUp: {ownerUserId: form.ownerUserId || '', ownerName: form.ownerName.trim(), nextAction: form.nextAction.trim(),
          nextContactAt: form.nextContactDate ? new Date(`${form.nextContactDate}T12:00:00`) : null, updatedAt: serverTimestamp(), updatedByUserId: user?.uid || ''}}, {merge: true});
      setSaved(true);
    } catch (e) { setError(e.message || 'Could not save follow-up.'); }
    finally { setBusy(false); }
  }
  return <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm" aria-label="Sales follow-up">
    <h3 className="text-lg font-semibold text-slate-900">Sales Follow-up <span className="ml-2 text-xs font-normal text-slate-500">Company only</span></h3>
    {canEdit && <p className="mt-2 text-sm text-slate-600">Save with an assignee to add the follow-up to their My Todos.</p>}
    {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
    <fieldset disabled={!loaded || !canEdit || busy} className="mt-4 space-y-3">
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
      <button type="button" disabled={!user?.uid} onClick={() => assign(user.uid, dataBaseUser?.userName || user.displayName || user.email || '')} className="rounded-md border border-slate-300 px-3 py-2 text-sm font-semibold">Assign to Me</button>
      <label className="block text-sm font-semibold">Next action<input aria-label="Next sales action" value={form.nextAction} onChange={e => change('nextAction', e.target.value)} placeholder="Call customer, prepare agreement, collect billing…" className="mt-1 w-full rounded-md border border-slate-300 p-2" /></label>
      <label className="block text-sm font-semibold">Next contact date<input aria-label="Next contact date" type="date" value={form.nextContactDate} onChange={e => change('nextContactDate', e.target.value)} className="mt-1 w-full rounded-md border border-slate-300 p-2" /></label>
      <button type="button" onClick={save} className="min-h-[44px] rounded-md bg-blue-600 px-4 py-2 font-semibold text-white">{busy ? 'Saving…' : 'Save Follow-up'}</button>
    </fieldset>
    {saved && <p role="status" className="mt-2 text-sm text-emerald-700">Follow-up saved.</p>}
  </section>;
}
