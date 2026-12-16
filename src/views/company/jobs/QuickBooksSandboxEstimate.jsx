import { useEffect, useId, useState } from 'react';
import { Dialog, DialogPanel, DialogTitle } from '@headlessui/react';
import { FunnelIcon } from '@heroicons/react/24/outline';
import { httpsCallable } from 'firebase/functions';
import { functions } from '../../../utils/config';
import { workspaceButtonClass } from '../../../components/workspace/workspaceStyles';

const button = workspaceButtonClass();
const primary = workspaceButtonClass({ active: true });
const statusRefreshMs = 15000;
const inputClass = 'min-w-0 rounded-md border border-theme bg-surface px-3 py-2';
const defaultFilters = { status: 'Pending', days: '7', minimum: '', maximum: '' };
const statusLabels = { Pending: 'Open (Pending)', Accepted: 'Accepted', Closed: 'Closed', Rejected: 'Rejected', Converted: 'Converted', '': 'All statuses' };
const dateLabels = { 7: 'Last 7 days', 30: 'Last 30 days', 90: 'Last 90 days', '': 'Any date' };
const checkEstimate = (companyId, jobId, action, options) => httpsCallable(functions, 'manageQuickBooksSandboxEstimate', { timeout: 125000 })({
  companyId, jobId, action, ...options,
});

function message(problem) {
  return problem?.code === 'functions/internal' ? 'Could not check the QuickBooks estimate.' : problem?.message || 'Could not check the QuickBooks estimate.';
}

function estimateTotal({ totalCents, currency }) {
  if (!Number.isSafeInteger(totalCents) || !currency) return '';
  return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(totalCents / 100);
}

function requestFilters({ status, days, minimum, maximum }) {
  const filters = { status };
  if (days) {
    const today = new Date();
    const day = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
    filters.from = new Date(day - (Number(days) - 1) * 86400000).toISOString().slice(0, 10);
    filters.through = new Date(day).toISOString().slice(0, 10);
  }
  if (minimum !== '') filters.minTotalCents = Math.round(Number(minimum) * 100);
  if (maximum !== '') filters.maxTotalCents = Math.round(Number(maximum) * 100);
  return filters;
}

function EstimateFilters({ id, filters, currency, onApply }) {
  const [draft, setDraft] = useState(filters);
  const [error, setError] = useState('');
  const update = event => {
    setDraft({ ...draft, [event.target.name]: event.target.value });
    setError('');
  };

  function apply(event) {
    event.preventDefault();
    if (draft.minimum && draft.maximum && Number(draft.minimum) > Number(draft.maximum)) {
      setError('Minimum price must be equal to or less than maximum price.');
      return;
    }
    onApply(draft);
  }

  return (
    <form id={id} onSubmit={apply} className="space-y-3 rounded-md border border-theme bg-surface-soft p-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm font-medium">Estimate status
          <select name="status" className={inputClass} value={draft.status} onChange={update}>
            {Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">Estimate date
          <select name="days" className={inputClass} value={draft.days} onChange={update}>
            {Object.entries(dateLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">Minimum price {currency && `(${currency})`}
          <input name="minimum" className={inputClass} type="number" min="0" max="99999999999.99" step="0.01" placeholder="No minimum" value={draft.minimum} onChange={update} />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">Maximum price {currency && `(${currency})`}
          <input name="maximum" className={inputClass} type="number" min="0" max="99999999999.99" step="0.01" placeholder="No maximum" value={draft.maximum} onChange={update} />
        </label>
      </div>
      {currency && <p className="text-xs text-theme-muted">Price limits apply to estimates in {currency}.</p>}
      {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={button} onClick={() => { setDraft(defaultFilters); setError(''); }}>Reset defaults</button>
        <button type="submit" className={primary}>Apply filters</button>
      </div>
    </form>
  );
}

function EstimatePicker({ companyId, jobId, onClose, onLink }) {
  const [number, setNumber] = useState('');
  const [filters, setFilters] = useState(defaultFilters);
  const [showFilters, setShowFilters] = useState(false);
  const filterFormId = useId();
  const [request, setRequest] = useState(() => ({ start: 1, number: '', filters: requestFilters(defaultFilters) }));
  const [page, setPage] = useState({});
  const [previous, setPrevious] = useState([]);
  const [selected, setSelected] = useState('');
  const [saving, setSaving] = useState(false);
  const [linkError, setLinkError] = useState('');
  const { data, error } = page.request === request ? page : {};
  const loading = !data && !error;

  useEffect(() => {
    let active = true;
    checkEstimate(companyId, jobId, 'list', request).then(({ data }) => {
      if (active) setPage({ request, data });
    }).catch(problem => {
      if (active) setPage({ request, error: message(problem) });
    });
    return () => { active = false; };
  }, [companyId, jobId, request]);

  function changePage(start, searchNumber = request.number, nextFilters = request.filters) {
    setSelected('');
    setLinkError('');
    setRequest({ start, number: searchNumber, filters: nextFilters });
  }

  function applyFilters(next) {
    setFilters(next);
    setShowFilters(false);
    setPrevious([]);
    changePage(1, number.trim(), requestFilters(next));
  }

  async function linkEstimate() {
    if (saving || loading || !data?.estimates.some(row => row.estimateId === selected)) return;
    setSaving(true);
    setLinkError('');
    try {
      const { data } = await checkEstimate(companyId, jobId, 'link', { estimateId: selected });
      onLink(data.estimate);
    } catch (problem) {
      setLinkError(message(problem));
      setSaving(false);
    }
  }

  return (
    <Dialog open onClose={() => { if (!saving) onClose(); }} className="relative z-50">
      <div className="fixed inset-0 bg-slate-950/50" aria-hidden="true" />
      <div className="fixed inset-0 flex items-center justify-center p-4">
        <DialogPanel className="flex max-h-[90dvh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-theme bg-surface text-theme shadow-xl">
          <div className="space-y-3 border-b border-theme p-4 sm:p-5">
            <div className="flex items-start justify-between gap-3">
              <DialogTitle className="text-lg font-semibold">Connect to QuickBooks Estimate</DialogTitle>
              <button type="button" className={button} disabled={saving} aria-expanded={showFilters} aria-controls={showFilters ? filterFormId : undefined} onClick={() => setShowFilters(value => !value)}>
                <FunnelIcon className="h-4 w-4" aria-hidden="true" /> Filters
              </button>
            </div>
            <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
              event.preventDefault();
              setPrevious([]);
              changePage(1, number.trim());
            }}>
              <label className="flex min-w-40 flex-1 flex-col gap-1 text-sm font-medium">
                QuickBooks estimate number
                <input data-autofocus type="search" value={number} maxLength={21} disabled={saving} onChange={event => setNumber(event.target.value)} className={inputClass} />
              </label>
              <button type="submit" disabled={saving} className={button}>Search</button>
              {request.number && <button type="button" disabled={saving} className={button} onClick={() => {
                setNumber('');
                setPrevious([]);
                changePage(1, '');
              }}>Clear search</button>}
            </form>
            <p className="text-xs text-theme-muted">{statusLabels[filters.status]} · {dateLabels[filters.days]} · {[
              filters.minimum && `Min ${estimateTotal({ totalCents: request.filters.minTotalCents, currency: page.data?.priceCurrency }) || filters.minimum}`,
              filters.maximum && `Max ${estimateTotal({ totalCents: request.filters.maxTotalCents, currency: page.data?.priceCurrency }) || filters.maximum}`,
            ].filter(Boolean).join(' · ') || 'Any price'}</p>
          </div>
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4 sm:p-5">
            {showFilters && <EstimateFilters id={filterFormId} filters={filters} currency={page.data?.priceCurrency} onApply={applyFilters} />}
            {loading && <p role="status" className="text-sm">Loading QuickBooks estimates…</p>}
            {error && <div role="alert" className="space-y-2 text-sm"><p>{error}</p><button type="button" className={button} onClick={() => changePage(request.start)}>Retry</button></div>}
            {data?.estimates.length === 0 && <p role="status" className="text-sm">{data.nextStart ? 'No matching estimates on this page. Select More estimates to keep looking.' : 'No matching estimates. Use Filters to widen your search.'}</p>}
            {data?.estimates.length > 0 && <fieldset className="space-y-2" disabled={saving}>
              <legend className="mb-2 text-sm font-medium">{request.number ? 'Matching estimates' : 'Recent sandbox estimates'}</legend>
              {data.estimates.map(row => (
                <label key={row.estimateId} className={`flex cursor-pointer items-start gap-3 rounded-md border px-3 py-2 ${selected === row.estimateId ? 'border-blue-500 bg-surface-soft' : 'border-theme'}`}>
                  <input type="radio" name="quickbooks-estimate" className="mt-1" checked={selected === row.estimateId} onChange={() => { setSelected(row.estimateId); setLinkError(''); }} />
                  <span className="min-w-0 flex-1 break-words text-sm">
                    <span className="block font-semibold">Estimate {row.number || `#${row.estimateId}`}</span>
                    <span className="block text-theme-muted">{[row.customer || 'Customer unavailable', row.date, row.status, estimateTotal(row)].filter(Boolean).join(' · ')}</span>
                  </span>
                </label>
              ))}
            </fieldset>}
            {(previous.length > 0 || data?.nextStart) && <div className="flex flex-wrap gap-2">
              <button type="button" className={button} disabled={saving || loading || !previous.length} onClick={() => {
                changePage(previous.at(-1));
                setPrevious(previous.slice(0, -1));
              }}>Previous estimates</button>
              <button type="button" className={button} disabled={saving || !data?.nextStart} onClick={() => {
                setPrevious([...previous, request.start]);
                changePage(data.nextStart);
              }}>More estimates</button>
            </div>}
          </div>
          <div className="space-y-2 border-t border-theme p-4 sm:p-5">
            {linkError && <p role="alert" className="text-sm text-rose-700">{linkError}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" disabled={saving} className={button} onClick={onClose}>Cancel</button>
              <button type="button" disabled={!selected || saving || loading || showFilters} className={primary} onClick={linkEstimate}>{saving ? 'Linking…' : 'Link estimate'}</button>
            </div>
          </div>
        </DialogPanel>
      </div>
    </Dialog>
  );
}

export default function QuickBooksSandboxEstimate({ companyId, jobId }) {
  const [estimate, setEstimate] = useState(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [busy, setBusy] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const linked = Boolean(estimate);

  useEffect(() => {
    let active = true;
    checkEstimate(companyId, jobId, 'status').then(({ data }) => {
      if (active) {
        setEstimate(data.estimate);
        setLoaded(true);
      }
    }).catch(problem => {
      if (active) setError(message(problem));
    }).finally(() => {
      if (active) setBusy(false);
    });
    return () => { active = false; };
  }, [companyId, jobId]);

  useEffect(() => {
    if (!linked || busy) return undefined;
    let active = true;
    let refreshing = false;
    async function refreshDisplayedStatus() {
      if (!active || document.hidden || refreshing) return;
      refreshing = true;
      try {
        const { data } = await checkEstimate(companyId, jobId, 'status');
        if (active) setEstimate(current => data.estimate && current?.estimateId === data.estimate.estimateId &&
          current.checkedAt > data.estimate.checkedAt ? current : data.estimate);
      } catch {
        // Keep the last confirmed status visible during transient read failures.
      } finally {
        refreshing = false;
      }
    }
    const timer = window.setInterval(refreshDisplayedStatus, statusRefreshMs);
    document.addEventListener('visibilitychange', refreshDisplayedStatus);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshDisplayedStatus);
    };
  }, [companyId, jobId, linked, busy]);

  async function run(action, id) {
    setBusy(true);
    setError('');
    try {
      const { data } = await checkEstimate(companyId, jobId, action, id ? { estimateId: id } : undefined);
      setEstimate(data.estimate);
      setLoaded(true);
    } catch (problem) {
      setError(message(problem));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="QuickBooks sandbox estimate" className="space-y-2 text-theme">
      {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
      {busy && <p role="status" className="text-sm">Checking QuickBooks estimate link…</p>}
      {!loaded && !busy && <button type="button" className={button} onClick={() => run('status')}>Retry</button>}
      {loaded && (estimate ? <>
        <p role="status" className="text-sm font-medium">QuickBooks estimate {estimate.number || estimate.estimateId} · {estimate.status}{estimate.status === 'Accepted' && estimate.acceptedDate ? ` · ${estimate.acceptedDate}` : ''}</p>
        <p className="text-sm text-theme-muted">Approval status updates automatically.</p>
        {estimate.approvalAlertId && <p className="text-sm text-theme-muted">Acceptance alert recorded in Company Alerts.</p>}
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy} className={primary} onClick={() => run('refresh')}>Check approval status</button>
          <button type="button" disabled={busy} className={button} onClick={() => run('unlink', estimate.estimateId)}>Unlink</button>
        </div>
      </> : <button type="button" className={primary} aria-haspopup="dialog" onClick={() => setPickerOpen(true)}>Connect to QuickBooks Estimate</button>)}
      {pickerOpen && <EstimatePicker companyId={companyId} jobId={jobId} onClose={() => setPickerOpen(false)} onLink={linked => {
        setEstimate(linked);
        setPickerOpen(false);
      }} />}
    </section>
  );
}
