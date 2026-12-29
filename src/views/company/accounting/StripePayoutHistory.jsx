import { useEffect, useState } from 'react';
import { collection, limit, onSnapshot, orderBy, query } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import PayoutReconciliationDetails, { formatStripeAmount } from '../../../components/billing/PayoutReconciliationDetails';
import { db, functions } from '../../../utils/config';

const pageSize = 20;
const dateLabel = (value) => {
  const date = value?.toDate?.() || (value && new Date(value));
  return date && Number.isFinite(date.getTime()) ? date.toLocaleDateString(undefined, { timeZone: 'UTC' }) : 'Pending';
};
const reconciliationLabels = {
  reconciled: 'Transactions reconciled',
  reviewRequired: 'Needs reconciliation review',
  pending: 'Waiting for Stripe to allocate transactions',
  allocationUnavailable: 'Stripe does not provide individual transactions for this payout.',
};

function Payout({ payout, companyId }) {
  const manual = payout.automatic === false || payout.reconciliationStatus === 'manualPayoutReview';
  const awaitingAllocation = ['pending', 'allocationUnavailable'].includes(payout.reconciliationStatus);
  const amountsAvailable = !manual && !awaitingAllocation && Number.isSafeInteger(payout.netAmountCents);
  const money = (amount) => formatStripeAmount(amount, payout.currency);
  const verification = payout.bankDepositVerification;
  const confirmed = payout.status === 'paid' && verification?.status === 'confirmed' &&
    verification.amountCents === payout.amountCents && verification.currency?.toLowerCase() === payout.currency?.toLowerCase();

  return <article className="space-y-2 rounded-md border border-theme bg-surface p-4 text-sm text-theme">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h4 className="font-semibold">{payout.description || (manual ? 'Manual payout' : payout.automatic ? 'Automatic payout' : 'Stripe payout')}</h4>
        <p className="break-all text-xs text-theme-muted">{payout.stripePayoutId || payout.id}</p>
      </div>
      <p className="text-base font-bold">{money(payout.amountCents)}</p>
    </div>
    <p><span className="font-semibold capitalize">Stripe {payout.status || 'status unavailable'}</span> · Arrival {dateLabel(payout.arrivalDate)} · {confirmed ? 'Bank statement confirmed' : 'Bank statement unconfirmed'}</p>
    <p>{manual ? 'Stripe does not allocate individual payments to manual payouts.' : reconciliationLabels[payout.reconciliationStatus] || 'Waiting for transaction details'}</p>
    {payout.failureMessage && <p className="font-medium text-red-700">{payout.failureMessage}</p>}
    {amountsAvailable && <>
      <dl className="grid grid-cols-3 gap-2 rounded bg-surface-soft p-3">
        <div><dt>Gross</dt><dd className="font-semibold">{money(payout.grossAmountCents)}</dd></div>
        <div><dt>Fees</dt><dd className="font-semibold">{money(payout.feeAmountCents)}</dd></div>
        <div><dt>Net</dt><dd className="font-semibold">{money(payout.netAmountCents)}</dd></div>
      </dl>
      {Boolean(payout.reconciliationDifferenceCents) && <p>Difference from payout {money(payout.reconciliationDifferenceCents)}</p>}
      {payout.unmatchedTransactionCount > 0 && <p>{payout.unmatchedTransactionCount} transactions without a DripDrop match</p>}
      <PayoutReconciliationDetails key={payout.updatedAt?.toMillis?.() ?? payout.id} companyId={companyId} payout={payout} />
    </>}
  </article>;
}

export default function StripePayoutHistory({ companyId, canRefresh }) {
  const [visibleCount, setVisibleCount] = useState(pageSize);
  const [page, setPage] = useState(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [loadError, setLoadError] = useState('');
  const [refreshError, setRefreshError] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    const payouts = query(collection(db, 'companies', companyId, 'stripePayouts'),
      orderBy('stripeCreatedAt', 'desc'), limit(visibleCount + 1));
    return onSnapshot(payouts, snapshot => {
      setLoadError('');
      setPage({ rows: snapshot.docs.slice(0, visibleCount).map(doc => ({ ...doc.data(), id: doc.id })),
        hasOlder: snapshot.size > visibleCount, visibleCount });
    }, () => setLoadError('Could not load Stripe payouts.'));
  }, [companyId, visibleCount, loadAttempt]);

  function reloadPayouts() {
    setLoadError('');
    setLoadAttempt(attempt => attempt + 1);
  }

  async function refreshPayouts() {
    setRefreshing(true);
    setRefreshError('');
    try {
      await httpsCallable(functions, 'refreshCompanyPayoutReconciliation', { timeout: 125000 })({ companyId });
      if (loadError) reloadPayouts();
    } catch (problem) {
      setRefreshError(problem?.code === 'functions/failed-precondition' ? problem.message : 'Could not refresh Stripe payouts.');
    } finally {
      setRefreshing(false);
    }
  }

  const loading = !loadError && page?.visibleCount !== visibleCount;
  return <section aria-label="Stripe payouts" className="space-y-3 rounded-md border border-theme bg-surface p-5 text-theme xl:col-span-2">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-lg font-bold">Stripe payouts</h3>
      {canRefresh && <button type="button" disabled={refreshing || loading} onClick={refreshPayouts}
        className="rounded-md bg-emerald-700 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60">Refresh payouts</button>}
    </div>
    {(refreshing || loading) && <p role="status" className="text-sm">{refreshing ? 'Refreshing Stripe payouts…' : 'Loading payouts…'}</p>}
    {loadError && <div role="alert" className="text-sm"><p>{loadError}</p><button type="button" onClick={reloadPayouts} className="py-2 font-semibold underline">Reload saved payouts</button></div>}
    {refreshError && <p role="alert" className="text-sm">{refreshError}</p>}
    {page?.rows.length === 0 && <p className="text-sm text-theme-muted">No Stripe payouts have been recorded for this company yet.</p>}
    {page?.rows.map(payout => <Payout key={payout.id} payout={payout} companyId={companyId} />)}
    {page?.hasOlder && <button type="button" disabled={loading || Boolean(loadError)} onClick={() => setVisibleCount(count => count + pageSize)}
      className="px-1 py-2 text-sm font-semibold text-emerald-700 underline disabled:opacity-60">Load older payouts</button>}
  </section>;
}
