import React, { useContext, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { httpsCallable } from 'firebase/functions';
import { Context } from '../../../context/AuthContext';
import { functions } from '../../../utils/config';
import { userFacingErrorMessage } from '../../../utils/permissionErrors';
import WorkspaceHeader from '../../../components/workspace/WorkspaceHeader';
import { billingReviewPath, chemicalBillingPath, formatReviewMonth, useMonthlyBillingReview } from './components/BillingReviewLinks';

const buttonClass = 'inline-flex min-h-10 items-center rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50';
const textLink = 'font-semibold text-blue-700 underline-offset-2 hover:underline';
const salePath = '/company/sales';
const settingsPath = '/company/settings/company-wide';
const dosagesPath = '/company/readingsAndDosages?tab=Dosages';

function money(cents, currency) {
  const code = /^[a-z]{3}$/i.test(currency) ? currency : 'USD';
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: code }).format(cents / 100);
}

function reviewLink(path, month) {
  return month ? `${path}?month=${encodeURIComponent(month)}` : path;
}

function RelatedRecords({ row }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
      {row.agreementId && <Link className={textLink} to={`${salePath}/agreements/${encodeURIComponent(row.agreementId)}`}>Service agreement</Link>}
      {row.subscriptionId && <Link className={textLink} to={`${salePath}/subscriptions/${encodeURIComponent(row.subscriptionId)}`}>Billing subscription</Link>}
      {row.pricingIssue && <Link className={textLink} to={dosagesPath}>Dosage prices</Link>}
    </div>
  );
}

function SetupReview({ title, rows, empty }) {
  return (
    <section className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
      <h2 className="px-5 py-4 text-lg font-bold text-slate-950">{title}</h2>
      {rows.length ? (
        <ul className="divide-y divide-slate-200 border-t border-slate-200">
          {rows.map(row => (
            <li key={row.id} className="grid gap-3 px-5 py-4 md:grid-cols-[minmax(10rem,1fr)_2fr]">
              <div className="min-w-0 break-words">
                <p className="font-semibold text-slate-950">{row.customerName || row.title}</p>
                {row.customerName && <p className="mt-1 text-sm text-slate-600">{row.title}</p>}
              </div>
              <div className="min-w-0 space-y-2 break-words">
                <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">
                  {row.messages.map(message => <li key={message}>{message}</li>)}
                </ul>
                <RelatedRecords row={row} />
              </div>
            </li>
          ))}
        </ul>
      ) : <p className="border-t border-slate-200 px-5 py-4 text-sm text-slate-600">{empty}</p>}
    </section>
  );
}

const workflowLabels = {
  pendingReview: 'Needs office review', ready: 'Queued to send', notifying: 'Sending invoice', scheduled: 'Autopay scheduled',
  collecting: 'Automatic payment in progress', submitted: 'Payment submitted', sent: 'Sent for customer payment',
  paid: 'Automatic payment complete', closed: 'Invoice closed', paymentUnknown: 'Payment confirmation needs review',
};

function ChemicalInvoices({ invoices, timeZone, focusInvoice, refresh }) {
  const { recentlySelectedCompany: companyId } = useContext(Context);
  const [working, setWorking] = useState('');
  const [error, setError] = useState('');
  const date = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone });
  async function reviewBill(invoiceId, action) {
    setWorking(invoiceId); setError('');
    try {
      await httpsCallable(functions, 'reviewChemicalInvoice')({ companyId, invoiceId, action });
      refresh();
    } catch (err) { setError(userFacingErrorMessage(err, 'Could not update the chemical invoice.')); }
    finally { setWorking(''); }
  }
  return (
    <section className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
      <h2 className="px-5 py-4 text-lg font-bold text-slate-950">Chemical invoices</h2>
      {error && <p role="alert" className="px-5 pb-3 text-sm text-rose-800">{error}</p>}
      {focusInvoice && !invoices.some(invoice => invoice.id === focusInvoice) && <p className="px-5 pb-3 text-sm">
        <Link className={textLink} to={`${salePath}/invoices/${encodeURIComponent(focusInvoice)}`}>Open the invoice from the alert</Link>
      </p>}
      {invoices.length ? (
        <ul className="divide-y divide-slate-200 border-t border-slate-200">
          {invoices.map(invoice => (
            <li key={invoice.id} className={`grid gap-3 px-5 py-4 lg:grid-cols-[minmax(10rem,1fr)_minmax(13rem,1fr)_2fr] ${focusInvoice === invoice.id ? 'bg-blue-50' : ''}`}>
              <div className="min-w-0 break-words">
                <Link className={textLink} to={`${salePath}/invoices/${encodeURIComponent(invoice.id)}`}>{invoice.title}</Link>
                <p className="mt-1 text-sm text-slate-600">{[invoice.customerName, invoice.createdAt && date.format(invoice.createdAt)].filter(Boolean).join(' · ')}</p>
                {invoice.status && <p className="mt-1 text-xs font-semibold capitalize text-slate-600">{invoice.status.replace(/([a-z])([A-Z])/g, '$1 $2')}</p>}
              </div>
              <dl className="space-y-1 text-sm text-slate-700">
                <div className="flex gap-2"><dt>Chemical charges</dt><dd className="font-semibold tabular-nums">{money(invoice.chemicalAmountCents, invoice.currency)}</dd></div>
                <div className="flex gap-2"><dt>Full invoice balance</dt><dd className="font-semibold tabular-nums">{money(invoice.amountDueCents, invoice.currency)}</dd></div>
                {invoice.dueAt && invoice.amountDueCents > 0 && <div className="flex gap-2"><dt>Due</dt><dd>{date.format(invoice.dueAt)}</dd></div>}
                {invoice.review?.limitCents != null && <div className="flex gap-2"><dt>Customer limit</dt><dd>{money(invoice.review.limitCents, invoice.currency)}</dd></div>}
                {invoice.review?.chargeAt && <div className="flex gap-2"><dt>Automatic charge</dt><dd>{date.format(invoice.review.chargeAt)}</dd></div>}
              </dl>
              <div className="min-w-0 space-y-2 break-words text-sm text-slate-700">
                {invoice.customerPaymentRequired && (
                  <p className="font-semibold text-amber-800">{invoice.status === 'draft' ? 'Draft · Send for customer payment' : 'Customer payment needed for the full balance'}</p>
                )}
                {invoice.paymentChangedForChemicals && <p>Chemical usage set this bill to customer payment.</p>}
                {invoice.review && <p className="font-semibold text-slate-900">{workflowLabels[invoice.review.status]} · {invoice.review.collection === 'variable' ? 'Variable autopay' : 'Customer payment'}</p>}
                {invoice.review?.alerts?.length > 0 && <p className="text-amber-800">Chemical charges exceed the company alert threshold.</p>}
                {invoice.messages.length > 0 && <ul className="list-disc space-y-1 pl-5">{invoice.messages.map(message => <li key={message}>{message}</li>)}</ul>}
                <RelatedRecords row={invoice} />
                {invoice.review && <details className="rounded-md border border-slate-200 px-3 py-2">
                  <summary className="cursor-pointer font-semibold text-slate-800">Itemized bill</summary>
                  <ul className="mt-2 divide-y divide-slate-100">
                    {invoice.lines.map((line, index) => <li key={`${line.name}-${index}`} className="flex justify-between gap-3 py-1.5">
                      <span>{line.name} × {line.quantity}</span><span className="shrink-0 tabular-nums">{money(line.amountCents, invoice.currency)}</span>
                    </li>)}
                  </ul>
                </details>}
                {invoice.review && (invoice.review.canApprove || invoice.review.canSendManual) && <div className="flex flex-wrap gap-2">
                  {invoice.review.canApprove && <button type="button" disabled={Boolean(working)} className={buttonClass} onClick={() => reviewBill(invoice.id, 'approve')}>
                    {working === invoice.id ? 'Saving…' : invoice.review.collection === 'variable' ? 'Approve and send autopay notice' : 'Approve and send invoice'}
                  </button>}
                  {invoice.review.canSendManual && (!invoice.review.canApprove || invoice.review.collection === 'variable') && <button type="button" disabled={Boolean(working)} className={buttonClass} onClick={() => reviewBill(invoice.id, 'sendManual')}>
                    Send for manual payment
                  </button>}
                </div>}
              </div>
            </li>
          ))}
        </ul>
      ) : <p className="border-t border-slate-200 px-5 py-4 text-sm text-slate-600">No chemical invoices recorded for this month.</p>}
    </section>
  );
}

export default function MonthlyBillingReview({ chemicalOnly = false }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [refresh, setRefresh] = useState(0);
  const requestedMonth = searchParams.get('month') || '';
  const { data, loading, error } = useMonthlyBillingReview({ month: requestedMonth, refresh });
  const month = data?.month || requestedMonth;
  const showLive = data && data.month === data.currentMonth;
  const rows = (data?.items || []).filter(row => !chemicalOnly || row.chemical);
  const selectMonth = value => setSearchParams(value ? { month: value } : {});

  return (
    <div className="min-h-screen bg-slate-50 px-3 py-5 text-slate-900 sm:px-4 lg:px-5">
      <div className="mx-auto w-full max-w-7xl space-y-5">
        <WorkspaceHeader
          title={chemicalOnly ? 'Chemical Billing' : 'Monthly Billing Review'}
          eyebrow="Company finance"
          description={chemicalOnly
            ? 'Review chemical pricing, recurring invoice warnings, and bills that need customer payment.'
            : 'Review recurring service agreements, billing subscriptions, and chemical invoice follow-up.'}
          backLink={{ to: salePath, label: 'Back to Sales Dashboard' }}
          actions={<Link className={buttonClass} to={reviewLink(chemicalOnly ? billingReviewPath : chemicalBillingPath, month)}>
            {chemicalOnly ? 'Monthly Billing Review' : 'Chemical Billing'}
          </Link>}
        />

        <div className="flex flex-wrap items-end gap-3 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <label className="flex flex-col gap-1 text-sm font-semibold text-slate-700">
            Billing month
            <input type="month" value={month} max={data?.currentMonth} onChange={event => selectMonth(event.target.value)}
              className="min-h-10 rounded-md border border-slate-300 bg-white px-3 py-2" />
          </label>
          {requestedMonth && <button type="button" className={buttonClass} onClick={() => selectMonth('')}>Current month</button>}
          <button type="button" className={buttonClass} disabled={loading} onClick={() => setRefresh(count => count + 1)}>Refresh</button>
          {data && <p className="self-center text-sm text-slate-600">{formatReviewMonth(data.month)} · {data.timeZone}</p>}
        </div>

        {loading && <p role="status" className="px-1 text-sm text-slate-600">Loading billing review…</p>}
        {error && <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">{error}</p>}

        {data && (
          <>
            {chemicalOnly && (
              <section className="space-y-2 rounded-lg border border-slate-200 bg-white p-5 text-sm text-slate-700 shadow-sm">
                <h2 className="text-base font-bold text-slate-950">Recurring chemical billing {data.chemicalEnabled ? 'enabled' : 'disabled'}</h2>
                {showLive && <p>{data.chemicalAgreementCount} accepted recurring {data.chemicalAgreementCount === 1 ? 'agreement bills' : 'agreements bill'} chemicals separately.</p>}
                <p>Review both customer-paid chemical bills and variable-autopay bills here. Automatic payment requires an advance notice and a total within the customer’s limit.</p>
                <div className="flex flex-wrap gap-x-5 gap-y-2">
                  <Link to={settingsPath} className={textLink}>Company billing settings</Link>
                  <Link to={dosagesPath} className={textLink}>Dosage prices</Link>
                </div>
              </section>
            )}

            {showLive ? (
              <>
                <SetupReview title="Service agreements to review" rows={rows.filter(row => row.kind === 'agreement')} empty="No service agreements need review." />
                <SetupReview title="Billing subscriptions to review" rows={rows.filter(row => row.kind === 'subscription')} empty="No billing subscriptions need review." />
              </>
            ) : <p className="px-1 text-sm text-slate-600">Switch to the current month for agreement and subscription setup review.</p>}

            {chemicalOnly ? <ChemicalInvoices invoices={data.chemicalInvoices} timeZone={data.timeZone}
              focusInvoice={searchParams.get('invoice')} refresh={() => setRefresh(count => count + 1)} /> : (
              <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
                <div>
                  <h2 className="font-bold text-slate-950">Chemical invoices</h2>
                  <p className="mt-1 text-sm text-slate-600">{data.counts.invoiceIssues} with billing warnings · {data.counts.customerPayment} awaiting customer payment</p>
                </div>
                <Link className={buttonClass} to={reviewLink(chemicalBillingPath, month)}>Review chemical invoices</Link>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
