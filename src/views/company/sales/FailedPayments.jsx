import React, { useContext, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { collection, doc, onSnapshot, query, where } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import toast from 'react-hot-toast';
import { Context } from '../../../context/AuthContext';
import useCompanyPermissions from '../../../hooks/useCompanyPermissions';
import { db, functions } from '../../../utils/config';
import { getCallableAuthPayload } from '../../../utils/callableAuth';
import { salesCollectionNames } from '../../../utils/models/Sales';
import { failedPayments, failedPaymentsPath, paymentFailureGuidance } from '../../../utils/sales/failedPayments';
import WorkspaceHeader from '../../../components/workspace/WorkspaceHeader';
import { workspaceButtonClass } from '../../../components/workspace/workspaceStyles';

const panel = 'rounded-lg border border-slate-200 bg-white p-5 shadow-sm';
const dateLabel = value => value ? new Date(value).toLocaleDateString() : 'Unknown';
const amountLabel = (cents, currency) => new Intl.NumberFormat('en-US', {
  style: 'currency', currency: /^[a-z]{3}$/i.test(currency || '') ? currency : 'USD',
}).format(cents / 100);
const invoicePath = id => `/company/sales/invoices/${encodeURIComponent(id)}`;

function usePaymentIssues(companyId, invoiceId) {
  const [snapshot, setSnapshot] = useState(null);
  const scope = `${companyId}/${invoiceId || ''}`;
  useEffect(() => {
    if (!companyId) return undefined;
    setSnapshot({ scope });
    const companyFilter = where('companyId', '==', companyId);
    const invoiceRef = invoiceId
      ? doc(db, salesCollectionNames.invoices, invoiceId)
      : query(collection(db, salesCollectionNames.invoices), companyFilter);
    const paymentFilters = invoiceId ? [companyFilter, where('invoiceId', '==', invoiceId)] : [companyFilter];
    const set = (key, value) => setSnapshot(current => current?.scope === scope ? { ...current, [key]: value } : current);
    const records = documents => documents.map(record => ({ ...record.data(), id: record.id }))
      .filter(record => record.companyId === companyId);
    const failed = () => set('error', 'Unable to load payment issues for this company.');
    const stopInvoices = onSnapshot(invoiceRef, result => {
      set('invoices', records(invoiceId ? (result.exists() ? [result] : []) : result.docs));
    }, failed);
    const stopPayments = onSnapshot(query(collection(db, salesCollectionNames.payments), ...paymentFilters), result => {
      set('payments', records(result.docs));
    }, failed);
    return () => { stopInvoices(); stopPayments(); };
  }, [companyId, invoiceId, scope]);
  return snapshot?.scope === scope ? snapshot : null;
}

function IssueDetail({ issue }) {
  const [sending, setSending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [confirmingReturn, setConfirmingReturn] = useState(false);
  const { invoice, balance, date, needsReview, code } = issue;
  const { label, instructions } = paymentFailureGuidance(issue);
  const chemicalReview = ['pendingReview', 'ready', 'notifying', 'scheduled', 'collecting', 'paymentUnknown'].includes(invoice.chemicalInvoiceReview?.status);
  const canSend = balance > 0 && !needsReview && !chemicalReview && !invoice.billingMutation && invoice.email &&
    ['open', 'overdue', 'partiallypaid'].includes(String(invoice.status || '').toLowerCase()) && invoice.lineItems?.length > 0;
  const retryAt = invoice.nextPaymentRetryAt?.toMillis?.() ?? (Date.parse(invoice.nextPaymentRetryAt) || 0);
  const retryScheduled = retryAt > Date.now();
  const canReopen = needsReview && invoice.paymentReviewReason === 'stripeReversal' &&
    !invoice.stripeInvoiceId && !invoice.stripeSubscriptionId && !chemicalReview;

  async function resend() {
    if (!canSend || sending) return;
    setSending(true);
    try {
      const { data } = await httpsCallable(functions, 'sendSalesInvoiceEmail')({
        ...await getCallableAuthPayload(), companyId: invoice.companyId, invoiceId: invoice.id,
        invoiceBaseUrl: window.location.origin, paymentRecovery: true,
      });
      setConfirming(false);
      toast.success(data.testMode ? `Test payment request sent to ${data.to}.` : 'Invoice payment link sent to the customer.');
    } catch (error) {
      toast.error(error.message || 'Unable to send the invoice payment link.');
    } finally {
      setSending(false);
    }
  }

  async function confirmReturn() {
    setSending(true);
    try {
      await httpsCallable(functions, 'confirmAchReturnForRecovery')({
        ...await getCallableAuthPayload(), companyId: invoice.companyId, invoiceId: invoice.id, expectedBalanceCents: balance,
      });
      setConfirmingReturn(false);
      toast.success('ACH return confirmed. The outstanding balance is open for payment.');
    } catch (error) {
      toast.error(error.message || 'Unable to confirm the ACH return.');
    } finally {
      setSending(false);
    }
  }

  return <section className={panel}>
    <h2 className="text-lg font-bold text-slate-950">{label}</h2>
    <dl className="mt-4 grid grid-cols-2 gap-4 text-sm sm:grid-cols-3">
      <div><dt className="text-slate-600">Customer</dt><dd className="font-semibold">{invoice.customerName || invoice.email || 'Customer'}</dd></div>
      <div><dt className="text-slate-600">Outstanding balance</dt><dd className="font-semibold">{amountLabel(balance, invoice.currency)}</dd></div>
      <div><dt className="text-slate-600">Payment issue reported</dt><dd className="font-semibold">{dateLabel(date)}</dd></div>
    </dl>
    <div className="mt-5 space-y-2 rounded-md bg-amber-50 p-4 text-sm text-amber-950">
      <h3 className="font-bold">How to resolve</h3>
      <p>{chemicalReview ? 'Open Chemical Billing to review the failed collection and choose the next payment step.' : instructions}</p>
      {retryScheduled && <p>Stripe has a retry scheduled for {dateLabel(retryAt)}. Check its status before arranging a separate payment attempt.</p>}
      {code === 'invoice_finalization_failed' && invoice.lastPaymentFailure && <p>{invoice.lastPaymentFailure}</p>}
      {!invoice.email && !needsReview && !chemicalReview && <p>Add the customer's billing email before sending a payment request.</p>}
    </div>
    <div className="mt-5 flex flex-wrap gap-2">
      <Link to={invoicePath(invoice.id)} className={workspaceButtonClass({ tone: 'slate' })}>Open invoice</Link>
      {chemicalReview && <Link to={`/company/sales/chemical-billing?invoice=${encodeURIComponent(invoice.id)}`} className={workspaceButtonClass()}>Review Chemical Billing</Link>}
      {canReopen && !confirmingReturn && <button type="button" className={workspaceButtonClass()} onClick={() => setConfirmingReturn(true)}>Confirm ACH return</button>}
      {canSend && !confirming && <button type="button" className={workspaceButtonClass()} onClick={() => setConfirming(true)}>{invoice.sentAt ? 'Resend invoice' : 'Request payment'}</button>}
    </div>
    {canReopen && confirmingReturn && <div className="mt-3 space-y-2 text-sm">
      <p>After reviewing the returned payment in the invoice history, reopen the outstanding balance of <strong>{amountLabel(balance, invoice.currency)}</strong> for the customer?</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={workspaceButtonClass()} disabled={sending} onClick={confirmReturn}>{sending ? 'Confirming…' : 'Reopen for customer payment'}</button>
        <button type="button" className={workspaceButtonClass({ tone: 'slate' })} disabled={sending} onClick={() => setConfirmingReturn(false)}>Cancel</button>
      </div>
    </div>}
    {canSend && confirming && <div className="mt-3 space-y-2 text-sm">
      <p>Send the secure invoice link to <strong>{invoice.email}</strong> for the outstanding balance of <strong>{amountLabel(balance, invoice.currency)}</strong>?</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={workspaceButtonClass()} disabled={sending} onClick={resend}>{sending ? 'Sending…' : 'Send payment link'}</button>
        <button type="button" className={workspaceButtonClass({ tone: 'slate' })} disabled={sending} onClick={() => setConfirming(false)}>Cancel</button>
      </div>
    </div>}
  </section>;
}

export default function FailedPayments() {
  const { recentlySelectedCompany } = useContext(Context);
  const { can } = useCompanyPermissions();
  const { invoiceId } = useParams();
  const permitted = can('404');
  const snapshot = usePaymentIssues(permitted ? recentlySelectedCompany : '', invoiceId);
  const issues = useMemo(() => failedPayments(snapshot?.invoices || [], snapshot?.payments || []), [snapshot]);
  const issue = issues[0];
  const invoice = snapshot?.invoices?.[0];

  return <main className="min-h-screen space-y-5 bg-slate-50 px-3 py-5 text-slate-900 sm:px-4 lg:px-5">
    <WorkspaceHeader title={invoiceId ? `Payment issue${invoice ? ` · ${invoice.invoiceNumber || 'Invoice'}` : ''}` : 'Failed Payments'}
      actions={<Link to={invoiceId ? failedPaymentsPath : '/company/sales'} className={workspaceButtonClass({ tone: 'slate' })}>{invoiceId ? 'All failed payments' : 'Finance Dashboard'}</Link>} />
    {!permitted ? <p className={panel}>Manage Customer Billing permission is required.</p>
      : !recentlySelectedCompany ? <p className={panel}>Select a company to review failed payments.</p>
      : snapshot?.error ? <p role="alert" className={panel}>{snapshot.error}</p>
      : !snapshot?.invoices || !snapshot?.payments ? <p role="status" className={panel}>Loading payment issues…</p>
      : invoiceId ? (issue ? <IssueDetail key={`${recentlySelectedCompany}/${invoiceId}`} issue={issue} /> : <div className={panel}>
        <p>{invoice ? 'This invoice has no failed payment that needs action.' : 'This invoice could not be found for the selected company.'}</p>
        {invoice && <Link className="mt-2 block font-semibold text-blue-700" to={invoicePath(invoiceId)}>Open invoice</Link>}
      </div>) : issues.length ? <div className={`${panel} overflow-x-auto`}>
        <table className="w-full min-w-[36rem] text-left text-sm">
          <thead><tr className="border-b border-slate-200 text-slate-600">
            <th scope="col" className="p-3">Invoice</th><th scope="col" className="p-3">Customer</th><th scope="col" className="p-3">Payment issue</th>
            <th scope="col" className="p-3">Balance</th><th scope="col" className="p-3">Reported</th>
          </tr></thead>
          <tbody>{issues.map(item => <tr key={item.invoice.id} className="border-b border-slate-100">
            <td className="p-3"><Link className="font-semibold text-blue-700 underline" to={`${failedPaymentsPath}/${encodeURIComponent(item.invoice.id)}`}>{item.invoice.invoiceNumber || 'View invoice issue'}</Link></td>
            <td className="p-3">{item.invoice.customerName || item.invoice.email || 'Customer'}</td>
            <td className="p-3">{paymentFailureGuidance(item).label}</td>
            <td className="p-3">{amountLabel(item.balance, item.invoice.currency)}</td>
            <td className="p-3">{dateLabel(item.date)}</td>
          </tr>)}</tbody>
        </table>
      </div> : <p className={panel}>No failed payments need action.</p>}
  </main>;
}
