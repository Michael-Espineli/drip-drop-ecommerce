import React, { useEffect, useState } from 'react';
import { collection, getDocs } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { db, functions } from '../../../../utils/config';
import { getCompanyUserDisplayName, isActiveCompanyUser, sortCompanyUsersByName } from '../../../../utils/companyUsers';
import { userFacingErrorMessage } from '../../../../utils/permissionErrors';

const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export default function PredictedRouteAssignment({ agreement, canManage }) {
  const { id, companyId, predictedRouteAssignment, routingSetupIssue } = agreement;
  const savedDay = predictedRouteAssignment?.day || '';
  const savedTechnician = predictedRouteAssignment?.technicianId || '';
  const [day, setDay] = useState(savedDay);
  const [technicianId, setTechnicianId] = useState(savedTechnician);
  const [technicians, setTechnicians] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    setDay(savedDay);
    setTechnicianId(savedTechnician);
  }, [id, savedDay, savedTechnician]);

  useEffect(() => {
    if (!canManage) return undefined;
    let current = true;
    setTechnicians(null);
    getDocs(collection(db, 'companies', companyId, 'companyUsers')).then(snapshot => {
      if (!current) return;
      const workers = sortCompanyUsersByName(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })).filter(isActiveCompanyUser))
        .map(worker => [worker.userId || worker.id, getCompanyUserDisplayName(worker, 'Technician')]);
      setTechnicians(new Map(workers));
    }).catch(error => {
      if (current) setError(userFacingErrorMessage(error, 'Could not load the technician list.'));
    });
    return () => { current = false; };
  }, [canManage, companyId]);

  async function save(assignment) {
    setSaving(true);
    setError('');
    setNotice('');
    try {
      await httpsCallable(functions, 'savePredictedRouteAssignment')({ agreementId: id, companyId, assignment });
      setNotice(assignment ? 'Predicted route saved.' : 'Predicted route cleared.');
    } catch (error) {
      setError(userFacingErrorMessage(error, 'Could not save the predicted route.'));
    } finally {
      setSaving(false);
    }
  }

  if (!canManage && !predictedRouteAssignment && !routingSetupIssue) return null;
  const inputClass = 'mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm';
  return (
    <div className="mt-4 space-y-3 border-t border-slate-200 pt-4">
      <h3 className="text-sm font-semibold text-slate-900">Predicted route assignment</h3>
      {routingSetupIssue && <p className="text-sm text-amber-800" role="status">{routingSetupIssue}</p>}
      {canManage ? (
        <>
          <p className="text-sm text-slate-600">Acceptance links an existing recurring stop for this property when one is available. Otherwise the saved day and technician are used to set up recurring service.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-sm font-medium text-slate-700">Predicted day
              <select className={inputClass} value={day} onChange={event => setDay(event.target.value)} disabled={saving}>
                <option value="">Select a day</option>
                {days.map(value => <option key={value}>{value}</option>)}
              </select>
            </label>
            <label className="text-sm font-medium text-slate-700">Predicted technician
              <select className={inputClass} value={technicianId} onChange={event => setTechnicianId(event.target.value)} disabled={saving || !technicians}>
                <option value="">Select a technician</option>
                {savedTechnician && !technicians?.has(savedTechnician) && <option value={savedTechnician}>{predictedRouteAssignment.technicianName}</option>}
                {[...(technicians || [])].map(([id, name]) => <option value={id} key={id}>{name}</option>)}
              </select>
            </label>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => save({ day, technicianId })} disabled={saving || !day || !technicians?.has(technicianId)}
              className="rounded-md bg-blue-700 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">Save predicted route</button>
            {savedDay && <button type="button" onClick={() => save(null)} disabled={saving}
              className="rounded-md border border-slate-300 px-3 py-2 text-sm font-semibold">Clear predicted route</button>}
          </div>
        </>
      ) : predictedRouteAssignment && (
        <p className="text-sm text-slate-700">{savedDay} · {predictedRouteAssignment.technicianName}</p>
      )}
      {notice && <p className="text-sm text-emerald-700" role="status">{notice}</p>}
      {error && <p className="text-sm text-red-700" role="alert">{error}</p>}
    </div>
  );
}
