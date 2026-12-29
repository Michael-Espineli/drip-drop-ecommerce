import { useContext, useEffect, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { httpsCallable } from 'firebase/functions';
import { Context } from '../../../context/AuthContext';
import { firebaseEnvironment, functions } from '../../../utils/config';
import { workspaceButtonClass } from '../../../components/workspace/workspaceStyles';
import WorkspaceSectionHeader from '../../../components/workspace/WorkspaceSectionHeader';
import QuickBooksRecordReview, { reviewQuickBooksRecords } from './QuickBooksRecordReview';
import QuickBooksInvoiceExport from './QuickBooksInvoiceExport';
import AccountingLayout, { quickBooksPath } from './AccountingLayout';

const tabs = [
  ['customers', 'Customers'], ['products', 'Products'], ['services', 'Services'],
  ['invoices', 'Invoice history'], ['backfill', 'Backfill review'],
];
const outcomes = {
  failed: 'QuickBooks authorization could not be completed. Try connecting again.',
  canceled: 'QuickBooks authorization was canceled.',
  'different-company': 'Reconnect the same QuickBooks sandbox company for this DripDrop company.',
  'sandbox-required': 'Select an Intuit QuickBooks Online sandbox company and try again.',
};
const reviewLabels = { review: 'Needs review', missing: 'No invoice with this number', amountsMatch: 'Amounts and date match' };
const decisionLabels = { dripDrop: 'Keep DripDrop', quickBooks: 'Keep QuickBooks', fields: 'Choices saved', defer: 'Review later' };
const preflightLabels = { eligible: 'Passes preflight', existing: 'Already in QuickBooks', blocked: 'Needs attention' };
const primaryButton = workspaceButtonClass({ active: true });
const button = workspaceButtonClass();
const inputClass = 'rounded border border-theme bg-surface px-3 py-2 text-theme';
const cellClass = 'align-top px-3 py-2';

const call = async (name, data) => (await httpsCallable(functions, name, { timeout: 125000 })(data)).data;
const errorMessage = (error, fallback) => error?.code === 'functions/internal' ? fallback : error?.message || fallback;

function localDay(date) {
  const parts = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')];
  return parts.join('-');
}

function defaultDates() {
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  return { from: localDay(monthStart), through: localDay(now) };
}

function backfillKey(companyId) {
  return `quickbooks-backfill:${companyId}`;
}

function lastBackfillDates(companyId) {
  try {
    const dates = JSON.parse(localStorage.getItem(backfillKey(companyId)));
    if (!dates || !/^\d{4}-\d{2}-\d{2}$/.test(dates.from) || !/^\d{4}-\d{2}-\d{2}$/.test(dates.through)) return null;
    const days = (Date.parse(dates.through) - Date.parse(dates.from)) / 86400000;
    return days >= 0 && days < 93 ? dates : null;
  } catch {
    return null;
  }
}

function money(cents, currency) {
  if (!Number.isSafeInteger(cents)) return '—';
  if (!currency) return `${(cents / 100).toFixed(2)} (currency unavailable)`;
  return new Intl.NumberFormat(undefined, { style: 'currency', currency, currencyDisplay: 'code' }).format(cents / 100);
}

function InvoiceDetails({ invoice }) {
  return (
    <details className="mt-1 min-w-[10rem]">
      <summary className="cursor-pointer">Invoice details</summary>
      <dl className="mt-2">
        <dt className="font-medium">Linked payments</dt>
        <dd>{invoice.paymentIds.join(', ') || 'None shown'}</dd>
      </dl>
      <ul className="mt-2 space-y-2">
        {invoice.lines.map((line, index) => (
          <li key={index}>
            <p className="font-medium">{line.label || 'Invoice line'} · {money(line.amountCents, invoice.currency)}</p>
            {line.quantity != null && <p>Quantity {line.quantity}</p>}
            {line.description && line.description !== line.label && <p>{line.description}</p>}
          </li>
        ))}
      </ul>
      {invoice.lineCount > invoice.lines.length && <p>Showing {invoice.lines.length} of {invoice.lineCount} lines.</p>}
    </details>
  );
}

function InvoiceSummary({ invoice, local = false }) {
  if (!invoice) return '—';
  return <>
    <p className="font-medium">{invoice.number || 'No invoice number'}</p>
    <p>{invoice.customer || 'No customer name'}</p>
    <p>{invoice.date || 'Date unavailable'}{local && invoice.status ? ` · ${invoice.status}` : ''}</p>
    <p>Total {money(invoice.totalCents, invoice.currency)}</p>
    <p>Tax {money(invoice.taxCents, invoice.currency)}</p>
    <p>Open balance {money(invoice.balanceCents, invoice.currency)}</p>
    {local ? <p>Recorded paid {money(invoice.paidCents, invoice.currency)}</p> : <InvoiceDetails invoice={invoice} />}
  </>;
}

function previewColumns(kind, currency, side) {
  switch (kind) {
    case 'customers': return [
      ['Customer', row => <><p className="font-medium">{row.name}</p>{row.company !== row.name && <p>{row.company}</p>}{row.parent && <p>Parent {row.parent}</p>}</>],
      ['Email', row => row.email], ['Phone', row => row.phone], ['Billing address', row => row.address],
      ['Status', row => row.active ? 'Active' : 'Inactive'],
    ];
    case 'products':
    case 'services': return [
      ['Item', row => <><p className="font-medium">{row.name}</p><p>{row.description}</p></>],
      ['Type', row => row.type === 'NonInventory' ? 'Non-inventory' : row.type], ['SKU', row => row.sku],
      ['Unit price', row => money(row.unitPriceCents, row.currency || currency)], ['Taxable', row => row.taxable == null ? '—' : row.taxable ? 'Yes' : 'No'],
      ['Status', row => row.active ? 'Active' : 'Inactive'],
    ];
    case 'invoices': return [
      ['Invoice', row => <><p className="font-medium">{row.number || (side === 'dripDrop' ? 'No invoice number' : `QuickBooks #${row.id}`)}</p><p>{row.customer}</p>{side !== 'dripDrop' && <InvoiceDetails invoice={row} />}</>],
      ['Invoice date', row => row.date], ['Due date', row => row.dueDate],
      ['Total', row => money(row.totalCents, row.currency)], ['Tax', row => money(row.taxCents, row.currency)],
      ['Open balance', row => money(row.balanceCents, row.currency)],
    ];
    default: return [
      ['DripDrop invoice', row => <InvoiceSummary invoice={row.local} local />],
      ['QuickBooks invoice', row => <InvoiceSummary invoice={row.quickBooks} />],
      ['Review', row => <><p className="font-semibold">{reviewLabels[row.status]}</p><ul className="mt-1 list-disc pl-4">{row.notes.map(note => <li key={note}>{note}</li>)}</ul></>],
    ];
  }
}

function PreviewTable({ kind, data, side, onReview, onExportReview, saved }) {
  if (!data.rows.length) return <p role="status">No records found for this preview.</p>;
  const columns = previewColumns(kind, data.currency, side);
  return (
    <div className="overflow-x-auto rounded border border-theme">
      <table className="min-w-full bg-surface text-left text-sm" aria-label={`${tabs.find(([id]) => id === kind)[1]} preview`}>
        <thead className="border-b border-theme bg-surface-soft">
          <tr>{columns.map(([label]) => <th key={label} scope="col" className={cellClass}>{label}</th>)}{onReview && <th scope="col" className={cellClass}>Verify record</th>}</tr>
        </thead>
        <tbody>
          {data.rows.map((row, index) => {
            const decision = saved(row);
            const name = row.name || row.number || row.local?.number || 'record';
            return <tr className="border-b border-theme last:border-b-0" key={row.id || row.local.id}>
              {columns.map(([label, render]) => <td key={label} className={cellClass}>{render(row) || '—'}</td>)}
              {onReview && <td className={cellClass}>
                <button type="button" className={button} aria-label={decision ? `View decision for ${name}` : `Verify ${name}`} onClick={() => onReview(index)}>{decision ? 'View decision' : 'Verify record'}</button>
                {decision && <p className="mt-1 text-xs text-theme-muted">{decisionLabels[decision]}</p>}
                {onExportReview && <button type="button" className={`${button} mt-2`} aria-label={`Review sandbox export for ${name}`} onClick={() => onExportReview(row.local)}>Review sandbox export</button>}
              </td>}
            </tr>;
          })}
        </tbody>
      </table>
    </div>
  );
}

function InvoicePreflight({ result, onRun }) {
  const rows = result.rows;
  const counts = rows && Object.keys(preflightLabels).map(status => `${rows.filter(row => row.status === status).length} ${preflightLabels[status].toLowerCase()}`);
  return <section aria-label="Invoice export preflight" className="space-y-3 rounded border border-theme bg-surface p-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h3 className="font-semibold">Invoice export preflight</h3>
        <p className="text-sm text-theme-muted">Check saved decisions, duplicate invoices, and customer and service matches for this batch.</p>
      </div>
      <button type="button" className={button} disabled={result.loading} onClick={onRun}>{result.loading ? 'Checking…' : 'Check export readiness'}</button>
    </div>
    {result.error && <p role="alert" className="text-sm">{result.error}</p>}
    {rows && <>
      <p role="status" className="text-sm font-medium">{counts.join(' · ')}</p>
      <ul className="divide-y divide-theme text-sm">{rows.map(row => <li key={row.id} className="py-2">
        <p className="font-medium">{row.number || 'Invoice'} · {preflightLabels[row.status]}</p>
        {row.issues.length > 0 && <ul className="list-disc pl-5 text-theme-muted">{row.issues.map(issue => <li key={issue}>{issue}</li>)}</ul>}
      </li>)}</ul>
    </>}
  </section>;
}

function RecordsPreview({ companyId, mock }) {
  const [request, setRequest] = useState(() => {
    const saved = !mock && lastBackfillDates(companyId);
    return saved ? { kind: 'backfill', side: 'dripDrop', ...saved } : { kind: 'customers', start: 1, side: 'quickBooks' };
  });
  const [dates, setDates] = useState(() => request.from ? { from: request.from, through: request.through } : defaultDates());
  const [page, setPage] = useState({});
  const [previous, setPrevious] = useState([]);
  const [reviewIndex, setReviewIndex] = useState(null);
  const [exportInvoice, setExportInvoice] = useState(null);
  const [saved, setSaved] = useState({});
  const [preflight, setPreflight] = useState({});
  const { kind } = request;
  const dateFiltered = kind === 'invoices' || kind === 'backfill';
  const current = page.request === request ? page : {};
  const loading = !current.data && !current.error;

  useEffect(() => {
    let active = true;
    const pending = request.side === 'dripDrop' && request.kind !== 'backfill'
      ? reviewQuickBooksRecords({ companyId, action: 'listLocal', ...request })
      : call(mock ? 'getDevMockAccountingPreview' : 'quickBooksSandboxPreview', { companyId, ...request });
    pending.then(async data => {
      if (!active) return;
      setPage({ request, data });
      if (mock || !data.rows.length) return;
      try {
        const { decisions } = await reviewQuickBooksRecords({ companyId, action: 'listDecisions',
          kind: request.kind === 'backfill' ? 'invoices' : request.kind, side: request.side, ids: data.rows.map(row => row.id || row.local.id) });
        if (active) setPage({ request, data, decisions: new Map(decisions.map(({ id, decision }) => [id, decision])) });
      } catch {
        // The records can still be opened if the saved decisions could not be listed.
      }
    }).catch(error => {
      if (active) setPage({ request, error: errorMessage(error, 'Could not load the QuickBooks preview.') });
    });
    return () => { active = false; };
  }, [companyId, mock, request]);

  function firstPage(nextKind, side = nextKind === 'backfill' ? 'dripDrop' : 'quickBooks') {
    if (!mock) {
      try {
        if (nextKind === 'backfill') localStorage.setItem(backfillKey(companyId), JSON.stringify(dates));
        else localStorage.removeItem(backfillKey(companyId));
      } catch {
        // Browsing still works when local storage is unavailable.
      }
    }
    setPrevious([]);
    setReviewIndex(null);
    setRequest({ kind: nextKind, start: 1, side, ...dates });
  }

  const nextPage = current.data?.next ? { cursor: current.data.next } : current.data?.nextStart ? { start: current.data.nextStart } : current.data?.nextAfterInvoiceId ? { afterInvoiceId: current.data.nextAfterInvoiceId } : null;
  const currentRow = reviewIndex === null ? null : current.data?.rows?.[reviewIndex];
  const rowKey = row => `${kind}/${request.side}/${row.id || row.local.id}`;
  const savedDecision = row => Object.hasOwn(saved, rowKey(row)) ? saved[rowKey(row)] : current.decisions?.get(row.id || row.local.id);

  function loadNextPage(reviewAfterLoad = false) {
    setReviewIndex(reviewAfterLoad ? 0 : null);
    setPrevious([...previous, request]);
    setRequest({ ...request, ...nextPage });
  }

  function advanceReview() {
    if (reviewIndex + 1 < current.data.rows.length) setReviewIndex(reviewIndex + 1);
    else loadNextPage(true);
  }

  async function runPreflight() {
    setPreflight({ request, loading: true });
    try {
      const { rows } = await reviewQuickBooksRecords({ companyId, kind: 'invoices', action: 'preflightInvoices', ids: current.data.rows.map(row => row.local.id) });
      setPreflight(latest => latest.request === request ? { request, rows } : latest);
    } catch (error) {
      setPreflight(latest => latest.request === request ? { request, error: errorMessage(error, 'Could not check export readiness.') } : latest);
    }
  }

  return (
    <div className="space-y-4">
      <nav aria-label="QuickBooks preview sections" className="flex flex-wrap gap-2">
        {tabs.map(([id, label]) => <button type="button" key={id} className={kind === id ? primaryButton : button} aria-pressed={kind === id} onClick={() => firstPage(id)}>{label}</button>)}
      </nav>
      {!mock && kind !== 'backfill' && <div role="group" aria-label="Review starting records" className="flex flex-wrap gap-2">
        <button type="button" aria-pressed={request.side === 'quickBooks'} className={request.side === 'quickBooks' ? primaryButton : button} onClick={() => firstPage(kind, 'quickBooks')}>QuickBooks records</button>
        <button type="button" aria-pressed={request.side === 'dripDrop'} className={request.side === 'dripDrop' ? primaryButton : button} onClick={() => firstPage(kind, 'dripDrop')}>DripDrop records</button>
      </div>}
      {dateFiltered && (
        <form className="space-y-2" onSubmit={event => { event.preventDefault(); firstPage(kind, request.side); }}>
          <p className="text-sm text-theme-muted">{kind === 'backfill' ? 'Select DripDrop creation dates. Each batch compares up to 10 Sales invoices by invoice number.' : request.side === 'dripDrop' ? 'Select DripDrop invoice creation dates.' : 'Select QuickBooks invoice dates.'} Date ranges can cover up to 93 days.</p>
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1 text-sm">Start date <input required type="date" className={inputClass} value={dates.from} max={dates.through || undefined} onChange={event => setDates({ ...dates, from: event.target.value })} /></label>
            <label className="flex flex-col gap-1 text-sm">End date <input required type="date" className={inputClass} value={dates.through} min={dates.from || undefined} onChange={event => setDates({ ...dates, through: event.target.value })} /></label>
            <button type="submit" className={button}>Apply dates</button>
          </div>
          <p className="text-xs text-theme-muted">Preview range {request.from} through {request.through}{current.data?.timeZone ? ` (${current.data.timeZone})` : ''}</p>
        </form>
      )}
      {loading && <p role="status">Loading {tabs.find(([id]) => id === kind)[1].toLowerCase()}…</p>}
      {current.error && <div role="alert"><p>{current.error}</p><button type="button" className={button} onClick={() => setRequest({ ...request })}>Retry</button></div>}
      {!mock && kind === 'backfill' && current.data?.rows.length > 0 && <InvoicePreflight onRun={runPreflight} result={preflight.request === request ? preflight : {}} />}
      {current.data && <PreviewTable kind={kind} data={current.data} side={request.side} onReview={mock ? null : setReviewIndex}
        onExportReview={!mock && kind === 'backfill' ? setExportInvoice : null} saved={savedDecision} />}
      {exportInvoice && <QuickBooksInvoiceExport key={exportInvoice.id} companyId={companyId} invoice={exportInvoice}
        onClose={() => setExportInvoice(null)} onExport={() => { setPreflight({}); setRequest({ ...request }); }} />}
      {currentRow && <QuickBooksRecordReview key={rowKey(currentRow)} companyId={companyId} kind={kind === 'backfill' ? 'invoices' : kind}
        dates={request.from ? { from: request.from, through: request.through } : dates}
        selection={{ side: request.side, id: currentRow.id || currentRow.local.id, suggestedMatchId: currentRow.quickBooks?.id, notes: currentRow.notes }}
        onSaved={review => {
          setSaved(currentSaved => ({ ...currentSaved, [rowKey(currentRow)]: review?.decision ?? null }));
          setPreflight({});
        }}
        onClose={() => setReviewIndex(null)} onNext={reviewIndex + 1 < current.data.rows.length || nextPage ? advanceReview : undefined} />}
      {(previous.length > 0 || nextPage) && (
        <div className="flex gap-2">
          <button type="button" className={button} disabled={loading || !previous.length} onClick={() => {
            setReviewIndex(null);
            setRequest(previous.at(-1));
            setPrevious(previous.slice(0, -1));
          }}>Previous page</button>
          <button type="button" className={button} disabled={loading || !nextPage} onClick={() => loadNextPage()}>Next page</button>
        </div>
      )}
    </div>
  );
}

function AccountingInvoiceReview({ companyId, invoiceId }) {
  const [dialog, setDialog] = useState('compare');
  return <section aria-label="Invoice review" className="space-y-3 rounded border border-theme bg-surface p-4">
    <h2 className="text-lg font-semibold">Invoice review</h2>
    <div className="flex flex-wrap gap-2">
      <button type="button" className={primaryButton} onClick={() => setDialog('compare')}>Compare invoice</button>
      <button type="button" className={button} onClick={() => setDialog('export')}>Review sandbox export</button>
      <Link className={button} to={`/company/sales/invoices/${encodeURIComponent(invoiceId)}`}>DripDrop invoice</Link>
      <Link className={button} to={quickBooksPath}>Browse QuickBooks</Link>
    </div>
    {dialog === 'compare' && <QuickBooksRecordReview companyId={companyId} kind="invoices" findInvoiceMatch
      selection={{ id: invoiceId, side: 'dripDrop' }} dates={defaultDates()} onClose={() => setDialog(null)} />}
    {dialog === 'export' && <QuickBooksInvoiceExport companyId={companyId} invoice={{ id: invoiceId }}
      onClose={() => setDialog(null)} />}
  </section>;
}

function SandboxWorkspace({ companyId }) {
  const [mock, setMock] = useState(false);
  const [connection, setConnection] = useState(null);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [connecting, setConnecting] = useState(false);
  const [params] = useSearchParams();
  const outcome = params.get('quickbooks');
  const invoiceId = params.get('invoice');

  useEffect(() => {
    let active = true;
    call('quickBooksSandboxStatus', { companyId }).then(result => {
      if (active) setConnection(result);
    }).catch(problem => {
      if (active) setError(errorMessage(problem, 'Could not check the QuickBooks sandbox connection.'));
    });
    return () => { active = false; };
  }, [companyId, refresh]);

  async function connect() {
    setConnecting(true);
    setError('');
    try {
      const { url } = await call('startQuickBooksSandboxConnection', { companyId, origin: window.location.origin });
      window.location.assign(url);
    } catch (problem) {
      setError(errorMessage(problem, 'Could not start the QuickBooks connection.'));
      setConnecting(false);
    }
  }

  const connected = connection?.connected && !connection.reconnectRequired;
  return <>
    <section aria-label="Sandbox connection" className="space-y-3 rounded border border-theme bg-surface p-4">
      {Object.hasOwn(outcomes, outcome) && <p role="alert">{outcomes[outcome]}</p>}
      {error && <p role="alert">{error}</p>}
      {!connection && !error && <p role="status">Checking the sandbox connection…</p>}
      {!connection && error && <button type="button" className={button} onClick={() => { setError(''); setRefresh(refresh + 1); }}>Retry</button>}
      {connection && <div className="flex flex-wrap items-center justify-between gap-3">
        <p>{connected ? `Connected to ${connection.companyName}` : connection.reconnectRequired ? 'Authorization expired. Reconnect your QuickBooks sandbox company.' : 'Connect a QuickBooks Online sandbox company to preview its records.'}</p>
        <button type="button" disabled={connecting} className={connected ? button : primaryButton} onClick={connect}>
          {connecting ? 'Opening Intuit…' : connection.connected ? 'Reconnect sandbox' : 'Connect sandbox'}
        </button>
      </div>}
    </section>
    {!invoiceId && <section aria-label="Development sample data" className="space-y-2 rounded border border-amber-300 bg-surface p-4">
      <p className="text-sm">Development only · Preview the mock history from Company Settings without an Intuit connection.</p>
      <button type="button" className={button} onClick={() => setMock(value => !value)}>{mock ? 'Close mock preview' : 'Preview mock accounting'}</button>
    </section>}
    {invoiceId ? connected && <AccountingInvoiceReview key={invoiceId} companyId={companyId} invoiceId={invoiceId} />
      : (connected || mock) && <RecordsPreview key={String(mock)} companyId={companyId} mock={mock} />}
  </>;
}

export default function QuickBooksSandboxPreview() {
  const { recentlySelectedCompany } = useContext(Context);
  if (firebaseEnvironment !== 'development') return <Navigate to="/company/settings" replace />;
  return (
    <AccountingLayout quickBooks>
      <main className="mx-auto max-w-screen-xl space-y-5 p-4 text-theme sm:p-6">
        <WorkspaceSectionHeader title="QuickBooks Sandbox" subtitle="Compare customers, catalog items, and invoices before syncing" actions={<Link className={button} to="/company/settings#external-connections">External Connections</Link>} />
        {recentlySelectedCompany ? <SandboxWorkspace key={recentlySelectedCompany} companyId={recentlySelectedCompany} /> : <Link to="/company/selector" className={primaryButton}>Select a company</Link>}
      </main>
    </AccountingLayout>
  );
}
