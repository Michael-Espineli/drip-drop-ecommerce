import { useState } from 'react';
import { httpsCallable } from 'firebase/functions';
import toast from 'react-hot-toast';
import { functions } from '../../../../utils/config';
import { appConfirm } from '../../../../utils/appDialog';
import { getCallableAuthPayload } from '../../../../utils/callableAuth';

const actions = {
  pause: { label: 'Pause Service', description: 'Hold upcoming visits and recurring billing as of today.' },
  resume: { label: 'Resume Service', description: 'Restore future visits and resume billing from the next eligible billing period.' },
  end: { label: 'End Service', description: 'End future visits and recurring billing as of today. Issued invoices and completed visits stay in the agreement history.' },
};

export default function AgreementServiceControls({ agreement, canManage }) {
  const [busy, setBusy] = useState(false);
  const lifecycle = agreement.serviceLifecycle;
  const status = lifecycle?.status || 'active';
  const underway = ['pausing', 'resuming', 'ending'].includes(status);
  const choices = underway ? [lifecycle.action] : status === 'ended' ? [] : [status === 'paused' ? 'resume' : 'pause', 'end'];

  const manage = async action => {
    const { label, description } = actions[action];
    const confirmed = await appConfirm({ title: label, message: description, confirmLabel: label,
      cancelLabel: 'Keep Current Service', ...(action === 'end' ? { variant: 'danger' } : {}) });
    if (!confirmed) return;
    setBusy(true);
    try {
      const command = httpsCallable(functions, 'manageSalesAgreementService', { timeout: 125000 });
      const { data } = await command({ ...(await getCallableAuthPayload()), action, agreementId: agreement.id, companyId: agreement.companyId });
      const result = { pause: 'Service and billing paused', resume: 'Service and billing resumed', end: 'Service and billing ended' }[action];
      toast.success(data.visitsForReview ? `${result}. ${data.visitsForReview} assigned visits need office review.` : `${result}.`);
    } catch (error) {
      toast.error(error.message || 'The agreement could not be updated.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-2" aria-label="Service and billing lifecycle">
      {lifecycle && <p role="status" className="text-sm text-slate-700">
        {underway ? `${actions[lifecycle.action].label} is pending confirmation` : { active: 'Service resumed', paused: 'Service paused', ended: 'Service ended' }[status]}
        {lifecycle.effectiveDate ? ` · ${lifecycle.effectiveDate}` : ''}
      </p>}
      {canManage && choices.length > 0 && <div className="flex flex-wrap gap-2">
        {choices.map(action => <button key={action} type="button" disabled={busy} onClick={() => manage(action)}
          className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
          {underway ? `Retry ${actions[action].label}` : actions[action].label}
        </button>)}
      </div>}
    </section>
  );
}
