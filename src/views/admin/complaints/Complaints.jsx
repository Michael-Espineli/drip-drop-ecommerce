import React, { useState } from 'react';
import { addDoc, collection, orderBy, query, serverTimestamp } from 'firebase/firestore';
import toast from 'react-hot-toast';
import { COMPLAINTS_COLLECTION, UNRESOLVED_COMPLAINT_STATUSES, updateAdminInboxStatus } from '../../../utils/adminInbox';
import { db } from '../../../utils/config';
import { userFacingErrorMessage } from '../../../utils/permissionErrors';
import { useDashboardSnapshot } from '../useAdminDashboardData';
import AdminQueueTemplate from '../templates/AdminQueueTemplate';

const complaintsRef = collection(db, COMPLAINTS_COLLECTION);
const complaintsQuery = query(complaintsRef, orderBy('createdAt', 'desc'));
const statuses = [...UNRESOLVED_COMPLAINT_STATUSES, 'Resolved'];
const inputClass = 'mt-1 block w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100';

function Complaints() {
  const complaints = useDashboardSnapshot(complaintsQuery);
  const [showForm, setShowForm] = useState(false);
  const [creating, setCreating] = useState(false);
  const [updating, setUpdating] = useState(false);
  const rows = complaints.value || [];
  const countStatus = (status) => complaints.value ? rows.filter((row) => row.status === status).length : '—';

  async function createCase(event) {
    event.preventDefault();
    if (creating) return;

    const fields = new FormData(event.currentTarget);
    const complainant = fields.get('complainant').trim();
    const against = fields.get('against').trim();
    const summary = fields.get('summary').trim();
    if (!complainant || !against || !summary) {
      toast.error('Enter a complainant, who the case is against, and a summary.');
      return;
    }

    setCreating(true);
    try {
      await addDoc(complaintsRef, {
        complainant, against, summary, priority: fields.get('priority'), status: 'New',
        createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
      });
      setShowForm(false);
      toast.success('Complaint case created.');
    } catch (error) {
      toast.error(userFacingErrorMessage(error, 'Could not create the complaint case.'));
    } finally {
      setCreating(false);
    }
  }

  async function updateStatus(id, status) {
    setUpdating(true);
    try {
      await updateAdminInboxStatus(COMPLAINTS_COLLECTION, id, status);
    } catch (error) {
      toast.error(userFacingErrorMessage(error, 'Could not update the complaint status.'));
    } finally {
      setUpdating(false);
    }
  }

  return (
    <AdminQueueTemplate
      title="Complaints"
      subtitle="Review customer, company, and marketplace complaints."
      primaryActionLabel={showForm ? undefined : 'Create Case'}
      onPrimaryAction={() => setShowForm(true)}
      rows={rows}
      statCards={[
        { label: 'New Complaints', value: countStatus('New'), hint: 'Awaiting first review' },
        { label: 'Open Cases', value: countStatus('Open'), hint: 'Currently being worked' },
        { label: 'Escalated', value: countStatus('Escalated'), hint: 'Needs admin decision', accent: '#fed7aa' },
        { label: 'Resolved', value: countStatus('Resolved'), hint: 'Closed cases', accent: '#86efac' },
      ]}
      filters={[{ label: 'All', value: 'all' }, ...statuses.map((status) => ({ label: status, value: status }))]}
      columns={[
        { key: 'createdAt', label: 'Date', render: (row) => row.createdAt?.toDate().toLocaleDateString() || '—' },
        { key: 'complainant', label: 'Complainant' },
        { key: 'against', label: 'Against' },
        { key: 'summary', label: 'Summary' },
        { key: 'priority', label: 'Priority' },
        { key: 'status', label: 'Status', render: (row) => (
          <select
            aria-label={`Status for ${row.complainant}`}
            value={row.status}
            disabled={updating}
            className={inputClass}
            onChange={(event) => updateStatus(row.id, event.target.value)}
          >
            {statuses.map((status) => <option key={status}>{status}</option>)}
          </select>
        ) },
      ]}
      emptyTitle={complaints.unavailable ? 'Complaint cases are unavailable.' : complaints.value ? 'No complaints found.' : 'Loading complaint cases…'}
    >
      {showForm && (
        <form onSubmit={createCase} className="mt-6 rounded-xl border border-slate-800/60 bg-slate-950 p-4">
          <h2 className="text-lg font-bold text-[#efb12f]">Create Complaint Case</h2>
          <div className="mt-4 grid gap-4 sm:grid-cols-3">
            <label className="text-sm text-slate-300">Complainant<input className={inputClass} name="complainant" required maxLength={200} /></label>
            <label className="text-sm text-slate-300">Against<input className={inputClass} name="against" required maxLength={200} /></label>
            <label className="text-sm text-slate-300">Priority
              <select className={inputClass} name="priority" defaultValue="Medium">
                <option>Low</option><option>Medium</option><option>High</option>
              </select>
            </label>
            <label className="text-sm text-slate-300 sm:col-span-3">Summary
              <textarea className={inputClass} name="summary" rows={3} required maxLength={2000} />
            </label>
          </div>
          <div className="mt-4 flex gap-3">
            <button type="submit" disabled={creating} className="rounded-md bg-[#efb12f] px-4 py-2 font-semibold text-slate-950 disabled:opacity-50">
              {creating ? 'Saving…' : 'Save Case'}
            </button>
            <button type="button" disabled={creating} onClick={() => setShowForm(false)} className="rounded-md border border-slate-700 px-4 py-2 text-slate-300">Cancel</button>
          </div>
        </form>
      )}
    </AdminQueueTemplate>
  );
}

export default Complaints;
