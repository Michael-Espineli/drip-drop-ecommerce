import { useEffect, useState } from 'react';
import { Dialog, DialogPanel, DialogTitle } from '@headlessui/react';
import { workspaceButtonClass } from '../../../components/workspace/workspaceStyles';
import { reviewQuickBooksRecords } from './QuickBooksRecordReview';

const primary = workspaceButtonClass({ active: true });
const button = workspaceButtonClass();
const errorText = error => error?.code === 'functions/internal' ? 'The sandbox export could not be checked. Reload the export.' : error?.message || 'The sandbox export could not be checked.';

export default function QuickBooksInvoiceExport({ companyId, invoice, onClose, onExport }) {
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [approved, setApproved] = useState(false);
  const [revision, setRevision] = useState(0);
  const invoiceId = invoice.id;

  useEffect(() => {
    let active = true;
    reviewQuickBooksRecords({ companyId, kind: 'invoices', id: invoiceId, action: 'previewInvoiceExport' })
      .then(data => { if (active) setResult(data.export); })
      .catch(error => { if (active) setError(errorText(error)); });
    return () => { active = false; };
  }, [companyId, invoiceId, revision]);

  async function act(action) {
    setBusy(true);
    setError('');
    try {
      const data = await reviewQuickBooksRecords({ companyId, kind: 'invoices', id: invoiceId, action, approved: true, approval: result.approval || '' });
      if (action === 'prepareDemoMatches') {
        setResult(null);
        setRevision(value => value + 1);
      } else {
        setResult(data.export);
        if (data.export.state === 'complete') onExport?.();
      }
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
      setApproved(false);
    }
  }

  const state = result?.state;
  const summary = result?.summary;
  const payment = summary?.payment;
  const refund = summary?.refund;
  const number = result?.invoiceNumber || invoice.number;
  const currencyFormatter = summary && new Intl.NumberFormat(undefined, { style: 'currency', currency: summary.currency, currencyDisplay: 'code' });
  const expectedBalance = payment && (summary.balanceCents ?? summary.totalCents - payment.amountCents);
  const verifiedBalance = result?.verifiedBalanceCents;
  const paymentLabel = refund ? 'Recorded card payment' : 'Recorded check';
  const approvalText = refund ? 'I approve recording this invoice, payment, and refund in the QuickBooks sandbox'
    : `I approve creating this invoice${payment ? ' and recording its check' : ''} in the QuickBooks sandbox`;
  return <Dialog open onClose={() => { if (!busy) onClose(); }} className="relative z-50">
    <div className="fixed inset-0 bg-slate-950/50" aria-hidden="true" />
    <div className="fixed inset-0 flex items-center justify-center p-4">
      <DialogPanel className="max-h-[90dvh] w-full max-w-xl space-y-4 overflow-y-auto rounded-lg border border-theme bg-surface p-5 text-theme shadow-xl">
        <DialogTitle className="text-lg font-semibold">Sandbox export {number}</DialogTitle>
        {!result && !error && <p role="status">Checking the invoice…</p>}
        {busy && <p role="status">Checking QuickBooks Sandbox…</p>}
        {error && <div role="alert" className="space-y-2">
          <p>{error}</p>
          <button type="button" className={button} onClick={() => { setError(''); setResult(null); setRevision(value => value + 1); }}>Reload export</button>
        </div>}
        {summary && <dl className="space-y-1 text-sm">
          <div><dt className="inline font-semibold">Customer </dt><dd className="inline">{summary.customer}</dd></div>
          <div><dt className="inline font-semibold">Items </dt><dd className="inline">{summary.lines.join(', ')}</dd></div>
          <div><dt className="inline font-semibold">Invoice total </dt><dd className="inline">{currencyFormatter.format(summary.totalCents / 100)}</dd></div>
          {payment && <div><dt className="inline font-semibold">{paymentLabel} </dt><dd className="inline">{currencyFormatter.format(payment.amountCents / 100)} · {payment.date} · Ref {payment.reference}</dd></div>}
          {refund && <div><dt className="inline font-semibold">Recorded refund </dt><dd className="inline">{currencyFormatter.format(refund.amountCents / 100)} · {refund.date}</dd></div>}
          {payment && <div><dt className="inline font-semibold">{Number.isSafeInteger(verifiedBalance) ? 'QuickBooks open balance' : 'Expected open balance'} </dt>
            <dd className="inline">{currencyFormatter.format((verifiedBalance ?? expectedBalance) / 100)}</dd></div>}
        </dl>}
        {result?.issues?.length > 0 && <ul className="list-disc space-y-1 pl-5 text-sm">{result.issues.map(issue => <li key={issue}>{issue}</li>)}</ul>}
        {state === 'blocked' && result.canPrepareDemo && <div className="space-y-2">
          <p className="text-sm">Prepare matching customer and item records for this demo invoice in the QuickBooks sandbox.</p>
          <button type="button" className={button} disabled={busy} onClick={() => act('prepareDemoMatches')}>Prepare demo matches</button>
        </div>}
        {state === 'eligible' && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={approved} disabled={busy || Boolean(error)} onChange={event => setApproved(event.target.checked)} />{approvalText}</label>}
        {state === 'pending' && <p>DripDrop saved the approval. Retry to recover or confirm {refund ? 'the invoice, linked payment, and refund' : payment ? 'the invoice and its linked payment' : 'the invoice'}.</p>}
        {state === 'complete' && <p role="status">{result.confirmedCount === 1 ? 'Verified exactly one invoice' : 'Exported invoice'} in the QuickBooks sandbox. QuickBooks ID {result.quickBooksId}.
          {result.paymentId && (result.confirmedPaymentCount === 1 ? ' Verified exactly one linked payment.' : ' Recorded and linked the payment.')} {result.paymentId && `Payment ID ${result.paymentId}.`}
          {result.refundId && (result.confirmedRefundCount === 1 ? ' Verified exactly one refund receipt.' : ' Recorded the refund receipt.')} {result.refundId && `Refund receipt ID ${result.refundId}.`}</p>}
        {state === 'needsReview' && <p role="alert">Review QuickBooks invoice {result.quickBooksId} and its export records. The response differed from the approved export.</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={button} disabled={busy} onClick={onClose}>Close</button>
          {state === 'eligible' && <button type="button" className={primary} disabled={busy || !approved || Boolean(error)} onClick={() => act('exportInvoice')}>Approve and export</button>}
          {(state === 'pending' || state === 'complete') && <button type="button" className={primary} disabled={busy} onClick={() => act('exportInvoice')}>Retry and verify</button>}
        </div>
      </DialogPanel>
    </div>
  </Dialog>;
}
