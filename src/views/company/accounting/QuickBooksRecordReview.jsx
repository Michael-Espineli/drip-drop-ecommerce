import { useEffect, useState } from 'react';
import { Dialog, DialogPanel, DialogTitle } from '@headlessui/react';
import { httpsCallable } from 'firebase/functions';
import { functions } from '../../../utils/config';
import { workspaceButtonClass } from '../../../components/workspace/workspaceStyles';

const button = workspaceButtonClass();
const primary = workspaceButtonClass({ active: true });
const sources = { dripDrop: 'DripDrop', quickBooks: 'QuickBooks' };
const savedDecisionLabels = { dripDrop: 'Keep DripDrop', quickBooks: 'Keep QuickBooks', defer: 'Review later', fields: 'Field choices saved' };
const invoiceMatchMessages = {
  missing: 'No QuickBooks invoice has this invoice number.',
  ambiguous: 'The invoice number did not identify a unique QuickBooks invoice. Confirm a match before saving.',
  numberUnavailable: 'The DripDrop invoice needs a valid invoice number for automatic matching.',
};
const errorText = (error, fallback) => error?.code === 'functions/internal' ? fallback : error?.message || fallback;
export const reviewQuickBooksRecords = async (data) => (await httpsCallable(functions, 'reviewQuickBooksSandboxRecords', { timeout: 125000 })(data)).data;

function valueLabel(value, currency, field) {
  if (value === null || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (field.endsWith('Cents') && Number.isSafeInteger(value)) {
    return `${(value / 100).toFixed(2)}${currency ? ` ${currency}` : ''}`;
  }
  if (Array.isArray(value)) return value.length ? <ul className="space-y-1">{value.map((line, index) => (
    <li key={index}>{line.label || 'Line item'} · {valueLabel(line.amountCents, currency, 'amountCents')}{line.quantity != null ? ` · Qty ${line.quantity}` : ''}
      {line.description && line.description !== line.label && <span className="block text-theme-muted">{line.description}</span>}</li>
  ))}</ul> : '—';
  return value;
}

function MatchPicker({ companyId, kind, side, dates, onChoose, onCancel }) {
  const [positions, setPositions] = useState([null]);
  const [result, setResult] = useState({});
  const [attempt, setAttempt] = useState(0);
  const [selected, setSelected] = useState('');
  const [draftDates, setDraftDates] = useState(dates);
  const [{ from, through }, setDates] = useState(dates);
  const position = positions.at(-1);
  const current = result.position === position ? result : {};

  useEffect(() => {
    let active = true;
    const request = side === 'dripDrop'
      ? reviewQuickBooksRecords({ companyId, kind, action: 'listLocal', from, through, cursor: position })
      : httpsCallable(functions, 'quickBooksSandboxPreview', { timeout: 125000 })({ companyId, kind, from, through, start: position || 1 })
        .then(({ data }) => ({ rows: data.rows, next: data.nextStart }));
    request.then(data => { if (active) setResult({ position, data }); })
      .catch(error => { if (active) setResult({ position, error: errorText(error, 'Could not load records.') }); });
    return () => { active = false; };
  }, [attempt, companyId, from, kind, position, side, through]);

  return <section className="space-y-3 rounded border border-theme p-3" aria-label={`${sources[side]} match`}>
    <h3 className="font-semibold">Choose a {sources[side]} match</h3>
    {kind === 'invoices' && <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
      event.preventDefault(); setSelected(''); setPositions([null]); setResult({}); setDates(draftDates); setAttempt(value => value + 1);
    }}>
      <label className="flex flex-col gap-1 text-sm">Match start date <input className="rounded border border-theme bg-surface p-2" required type="date" value={draftDates.from} max={draftDates.through || undefined} onChange={event => setDraftDates({ ...draftDates, from: event.target.value })} /></label>
      <label className="flex flex-col gap-1 text-sm">Match end date <input className="rounded border border-theme bg-surface p-2" required type="date" value={draftDates.through} min={draftDates.from || undefined} onChange={event => setDraftDates({ ...draftDates, through: event.target.value })} /></label>
      <button type="submit" className={button}>Apply match dates</button>
    </form>}
    {!current.data && !current.error && <p role="status">Loading records…</p>}
    {current.error && <div role="alert"><p>{current.error}</p><button type="button" className={button} onClick={() => { setResult({}); setAttempt(value => value + 1); }}>Retry</button></div>}
    {current.data && !current.data.rows.length && <p>No records on this page.</p>}
    {current.data?.rows && <div className="max-h-60 space-y-2 overflow-y-auto">
      {current.data.rows.map(row => <label key={row.id} className="flex items-start gap-2 rounded border border-theme p-2 text-sm">
        <input type="radio" className="mt-1" name="record-match" checked={row.id === selected} onChange={() => setSelected(row.id)} />
        <span>{row.name || row.number || row.id}{[row.customer, row.email || row.sku, row.date, row.unitPriceCents != null && valueLabel(row.unitPriceCents, row.currency, 'unitPriceCents')].filter(Boolean).map(detail => <span key={detail} className="block text-theme-muted">{detail}</span>)}</span>
      </label>)}
    </div>}
    <div className="flex flex-wrap gap-2">
      {positions.length > 1 && <button type="button" className={button} onClick={() => { setSelected(''); setPositions(positions.slice(0, -1)); }}>Previous page</button>}
      {current.data?.next && <button type="button" className={button} onClick={() => { setSelected(''); setPositions([...positions, current.data.next]); }}>Next page</button>}
      <button type="button" className={button} onClick={onCancel}>Cancel matching</button>
      <button type="button" className={primary} disabled={!selected} onClick={() => onChoose(selected)}>Compare records</button>
    </div>
  </section>;
}

export default function QuickBooksRecordReview({ companyId, kind, selection, dates, findInvoiceMatch = false, onClose, onNext, onSaved }) {
  const { side, id, suggestedMatchId, notes } = selection;
  const opposite = side === 'dripDrop' ? 'quickBooks' : 'dripDrop';
  const [matchId, setMatchId] = useState(undefined);
  const [result, setResult] = useState(null);
  const [picker, setPicker] = useState(false);
  const [decision, setDecision] = useState('');
  const [choices, setChoices] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let active = true;
    reviewQuickBooksRecords({ companyId, kind, side, id, action: 'read', ...(findInvoiceMatch ? { findInvoiceMatch } : {}),
      ...(suggestedMatchId ? { suggestedMatchId } : {}), ...(matchId !== undefined ? { matchId } : {}) }).then(data => {
      if (!active) return;
      setResult(data);
      const current = data.review?.fingerprint === data.fingerprint ? data.review : null;
      setDecision(current?.decision || '');
      setChoices(current?.choices || {});
    }).catch(problem => { if (active) setError(errorText(problem, 'Could not open the review.')); });
    return () => { active = false; };
  }, [attempt, companyId, findInvoiceMatch, id, kind, matchId, side, suggestedMatchId]);

  const review = result?.review;
  const hasPair = Boolean(result?.local && result?.quickBooks);
  const matched = side === 'dripDrop' ? result?.quickBooks : result?.local;
  const pairedReview = Boolean(review?.localId && review?.quickBooksId);
  const differences = result?.fields.filter(field => field.differs) || [];
  const canSave = result && !result.matchUnavailable && decision && (decision !== 'fields' || differences.every(field => choices[field.id]));

  function selectMatch(value) {
    setError('');
    setResult(null);
    setSaved(false);
    setPicker(false);
    if (value === matchId) setAttempt(attempt + 1);
    setMatchId(value);
  }

  async function save(action) {
    setBusy(true);
    setSaved(false);
    setError('');
    try {
      const pairId = side === 'dripDrop' ? result.quickBooks?.id : result.local?.id;
      const { review: updated } = await reviewQuickBooksRecords({ companyId, kind, id, side, action,
        matchId: pairId || '', decision, choices, revision: review?.revision || '', fingerprint: result.fingerprint });
      onSaved?.(updated);
      if (action === 'clear') {
        setResult(null);
        setMatchId(undefined);
        setAttempt(attempt + 1);
      } else {
        setResult({ ...result, review: updated });
        setSaved(true);
      }
    } catch (problem) {
      setError(errorText(problem, 'Could not save the review.'));
    } finally {
      setBusy(false);
    }
  }

  return <Dialog open onClose={() => { if (!busy) onClose(); }} className="relative z-50">
    <div className="fixed inset-0 bg-slate-950/50" aria-hidden="true" />
    <div className="fixed inset-0 flex items-center justify-center p-4">
      <DialogPanel className="flex max-h-[90dvh] w-full max-w-4xl flex-col rounded-lg border border-theme bg-surface text-theme shadow-xl">
        <header className="border-b border-theme p-4">
          <DialogTitle className="text-lg font-semibold">Review {kind === 'customers' ? 'customer' : kind.slice(0, -1)}</DialogTitle>
          <p className="text-sm text-theme-muted">Saved decisions record your preferred source for future sync. The original records stay in their respective systems.</p>
        </header>
        <div className="min-h-0 space-y-4 overflow-y-auto p-4">
          {!result && !error && <p role="status">Loading comparison…</p>}
          {error && <div role="alert"><p>{error}</p><button type="button" className={button} onClick={() => selectMatch(undefined)}>Reload review</button></div>}
          {result && <>
            {notes?.length > 0 && <ul className="list-disc pl-5 text-sm">{notes.map(note => <li key={note}>{note}</li>)}</ul>}
            <div className="flex flex-wrap items-center gap-2">
              {!hasPair && <p className="text-sm">{invoiceMatchMessages[result.invoiceMatch] || `No ${sources[opposite]} match selected.`}</p>}
              {!pairedReview && <button type="button" className={button} disabled={busy || picker} onClick={() => setPicker(true)}>{matched ? 'Choose a different match' : `Find a ${sources[opposite]} match`}</button>}
              {!pairedReview && (matched || result.matchUnavailable) && <button type="button" className={button} disabled={busy} onClick={() => selectMatch('')}>Compare without a match</button>}
              {review && <button type="button" className={button} disabled={busy} onClick={() => save('clear')}>Clear saved decision</button>}
            </div>
            {result.matchUnavailable && <p role="status" className="text-sm">The {pairedReview ? 'saved' : 'suggested'} match is unavailable.{pairedReview && ' Clear the saved decision to choose another match.'}</p>}
            {picker && <MatchPicker companyId={companyId} kind={kind} side={opposite} dates={dates} onChoose={selectMatch} onCancel={() => setPicker(false)} />}
            {review && <p className="text-sm">Saved decision <strong>{savedDecisionLabels[review.decision]}</strong></p>}
            {review && review.fingerprint !== result.fingerprint && <p role="status" className="text-sm">Values changed since the saved review. Compare them again before deciding.</p>}
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm" aria-label="Record comparison">
                <thead><tr className="border-b border-theme"><th scope="col" className="p-2">Field</th><th scope="col" className="p-2">DripDrop</th><th scope="col" className="p-2">QuickBooks</th>{decision === 'fields' && <th scope="col" className="p-2">Keep value from</th>}</tr></thead>
                <tbody>{result.fields.map(field => <tr className={`border-b border-theme align-top ${hasPair && field.differs ? 'bg-surface-soft' : ''}`} key={field.id}>
                  <th scope="row" className="p-2 font-medium">{field.label}</th>
                  <td className="max-w-xs break-words p-2">{valueLabel(field.local, result.local?.currency, field.id)}</td>
                  <td className="max-w-xs break-words p-2">{valueLabel(field.quickBooks, result.quickBooks?.currency, field.id)}</td>
                  {decision === 'fields' && <td className="p-2">{field.differs ? <select aria-label={`Source for ${field.label}`} className="rounded border border-theme bg-surface p-1" disabled={busy} value={choices[field.id] || ''} onChange={event => { setSaved(false); setChoices({ ...choices, [field.id]: event.target.value }); }}>
                    <option value="">Choose</option><option value="dripDrop">DripDrop</option><option value="quickBooks">QuickBooks</option>
                  </select> : 'Matches'}</td>}
                </tr>)}</tbody>
              </table>
            </div>
            {kind === 'invoices' && <div className="space-y-1 text-sm">
              {result.quickBooks?.id && <p>QuickBooks invoice ID <strong>{result.quickBooks.id}</strong></p>}
              <p>DripDrop recorded payments {valueLabel(result.local?.paidCents ?? null, result.local?.currency, 'paidCents')} · QuickBooks linked payments {result.quickBooks?.paymentIds?.length ?? '—'}. Invoice decisions apply to the full record.</p>
              {result.local?.adjustments?.length > 0 && <div><p className="font-medium">DripDrop invoice adjustments</p>{valueLabel(result.local.adjustments, result.local.currency, 'adjustments')}</div>}
              {(result.local?.lineCount > 20 || result.quickBooks?.lineCount > 20) && <p>Showing the first 20 line items per invoice.</p>}
            </div>}
            <label className="flex flex-wrap items-center gap-2 text-sm font-medium">Review decision
              <select className="rounded border border-theme bg-surface p-2" disabled={busy} value={decision} onChange={event => { setSaved(false); setDecision(event.target.value); }}>
                <option value="">Choose a decision</option>
                {result.local && <option value="dripDrop">Keep DripDrop record</option>}
                {result.quickBooks && <option value="quickBooks">Keep QuickBooks record</option>}
                {hasPair && kind !== 'invoices' && <option value="fields">Choose values field by field</option>}
                <option value="defer">Review later</option>
              </select>
            </label>
          </>}
        </div>
        <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-theme p-4">
          {saved && <p className="mr-auto text-sm" role="status">Decision saved.</p>}
          <button type="button" className={button} disabled={busy} onClick={onClose}>Close</button>
          {onNext && <button type="button" className={button} disabled={busy || !saved} onClick={onNext}>Review next record</button>}
          <button type="button" className={primary} disabled={busy || !canSave || picker} onClick={() => save('save')}>{busy ? 'Working…' : 'Save decision'}</button>
        </footer>
      </DialogPanel>
    </div>
  </Dialog>;
}
