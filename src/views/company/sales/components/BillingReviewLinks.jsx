import React, { useContext, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { FaFlask } from 'react-icons/fa';
import { httpsCallable } from 'firebase/functions';
import { Context } from '../../../../context/AuthContext';
import { workspaceButtonClass } from '../../../../components/workspace/workspaceStyles';
import useCompanyPermissions from '../../../../hooks/useCompanyPermissions';
import { functions } from '../../../../utils/config';
import { userFacingErrorMessage } from '../../../../utils/permissionErrors';

export const billingReviewPath = '/company/sales/billing-review';
export const chemicalBillingPath = '/company/sales/chemical-billing';
const buttonClass = 'inline-flex min-h-10 items-center gap-2 rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50';
const recordCount = (count, label) => `${count} ${label}${count === 1 ? '' : 's'}`;

export function ChemicalBillingLink({ className = buttonClass }) {
  const { can } = useCompanyPermissions();
  if (!can('404')) return null;
  return <Link to={chemicalBillingPath} className={className}><FaFlask aria-hidden="true" /> Chemical Billing</Link>;
}

export function useMonthlyBillingReview({ month, summaryOnly = false, refresh = 0 } = {}) {
  const { recentlySelectedCompany: companyId } = useContext(Context);
  const { can } = useCompanyPermissions();
  const enabled = Boolean(companyId && can('404'));
  const requestKey = enabled ? JSON.stringify([companyId, month, summaryOnly, refresh]) : '';
  const [result, setResult] = useState({ key: '', data: null, error: '' });

  useEffect(() => {
    if (!requestKey) return undefined;
    let active = true;
    async function read() {
      try {
        const response = await httpsCallable(functions, 'getMonthlyBillingReview')({ companyId, ...(month ? { month } : {}), summaryOnly });
        if (active) setResult({ key: requestKey, data: response.data, error: '' });
      } catch (error) {
        if (active) setResult({ key: requestKey, data: null, error: userFacingErrorMessage(error, 'Unable to load the monthly billing review.') });
      }
    }
    read();
    return () => { active = false; };
  }, [companyId, month, requestKey, summaryOnly]);

  return {
    data: requestKey && result.key === requestKey ? result.data : null,
    error: requestKey && result.key === requestKey ? result.error : '',
    loading: Boolean(requestKey && result.key !== requestKey),
  };
}

export function formatReviewMonth(month) {
  return new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${month}-01T00:00:00Z`));
}

export function FinanceDashboardActions({ children }) {
  const { can } = useCompanyPermissions();
  const { data, error, loading } = useMonthlyBillingReview({ summaryOnly: true });
  const canManage = can('404');
  if (!canManage && !children) return null;
  const counts = data?.counts;
  const needsAttention = counts && (counts.agreements + counts.subscriptions + counts.chemicalInvoices > 0);

  return (
    <div className="flex w-full flex-wrap items-center justify-between gap-3">
      {canManage && (
        <div>
          {loading && <p role="status" className="text-sm text-slate-600">Checking monthly billing…</p>}
          {error && <p className="text-sm text-amber-800">{error}</p>}
          {counts && (
            <div className="space-y-1 text-sm text-slate-600">
              <p>{formatReviewMonth(data.month)} <span aria-hidden="true">·</span> {needsAttention ? 'Needs attention' : 'No items need review'}</p>
              {needsAttention && <p>{recordCount(counts.agreements, 'agreement')} · {recordCount(counts.subscriptions, 'subscription')} · {recordCount(counts.chemicalInvoices, 'chemical invoice')}</p>}
            </div>
          )}
        </div>
      )}
      <nav aria-label="Finance actions" className="ml-auto flex flex-wrap gap-2">
        {children}
        {canManage && <>
          <ChemicalBillingLink className={workspaceButtonClass({ tone: 'slate' })} />
          <Link to={billingReviewPath} className={workspaceButtonClass({ active: true })}>Open monthly review</Link>
        </>}
      </nav>
    </div>
  );
}
