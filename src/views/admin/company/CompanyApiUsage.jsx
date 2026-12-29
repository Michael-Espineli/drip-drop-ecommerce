import { useEffect, useState } from 'react';
import { httpsCallable } from 'firebase/functions';
import { functions } from '../../../utils/config';
import { userFacingErrorMessage } from '../../../utils/permissionErrors';

const periods = [
  { id: 'day', label: 'Today', limitLabel: 'Daily read limit' },
  { id: 'month', label: 'This month', limitLabel: 'Monthly read limit' },
  { id: 'year', label: 'Year to date', limitLabel: 'Year-to-date read limit' },
];
const formatCount = new Intl.NumberFormat();
const toDraft = usage => Object.fromEntries(periods.map(({ id }) => [id, String(usage[id].readLimit ?? '')]));
const button = 'rounded-md border border-[#efb12f]/30 px-3 py-2 text-sm font-semibold text-[#efb12f] hover:bg-[#efb12f]/10 disabled:opacity-50';

function UsageForm({ companyId }) {
  const [usage, setUsage] = useState(null);
  const [draft, setDraft] = useState({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState('');
  const [saved, setSaved] = useState(false);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let current = true;
    httpsCallable(functions, 'setCompanyDeveloperApiAccess')({ companyId, action: 'getUsage' })
      .then(({ data }) => {
        if (!current) return;
        setDraft(toDraft(data.usage));
        setUsage(data.usage);
      })
      .catch(error => {
        if (current) setFailure(userFacingErrorMessage(error, 'Could not load company API usage.'));
      })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [companyId, refresh]);

  const dirty = usage && periods.some(({ id }) => draft[id] !== String(usage[id].readLimit ?? ''));
  const readLimits = Object.fromEntries(periods.map(({ id }) => [id, draft[id] === '' ? null : Number(draft[id])]));
  const valid = Object.values(readLimits).every(limit => limit === null || (Number.isSafeInteger(limit) && limit >= 0));

  async function saveLimits(event) {
    event.preventDefault();
    if (!dirty || !valid || saving || loading) return;
    setSaving(true);
    setFailure('');
    setSaved(false);
    try {
      const { data } = await httpsCallable(functions, 'setCompanyDeveloperApiAccess')({ companyId, action: 'setReadLimits', readLimits });
      setDraft(toDraft(data.usage));
      setUsage(data.usage);
      setSaved(true);
    } catch (error) {
      setFailure(userFacingErrorMessage(error, 'Could not save the company read limits.'));
    } finally {
      setSaving(false);
    }
  }

  function refreshCounts() {
    setFailure('');
    setSaved(false);
    setLoading(true);
    setRefresh(value => value + 1);
  }

  return (
    <form onSubmit={saveLimits} className="mt-3 space-y-3 text-sm text-slate-200">
      <p className="text-slate-400">Each admitted GET request counts as one read across all company keys. Periods use UTC. Leave a limit blank for unlimited reads, or enter 0 to block reads.</p>
      {loading && <p role="status">Loading API usage…</p>}
      {failure && <p role="alert" className="text-red-300">{failure}</p>}
      {usage && (
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead className="border-b border-slate-700 text-slate-400">
              <tr>
                {['Period', 'Reads', 'Writes', 'Deletes', 'Read limit'].map(label => <th key={label} scope="col" className="px-2 py-2 first:pl-0">{label}</th>)}
              </tr>
            </thead>
            <tbody>
              {periods.map(({ id, label, limitLabel }) => (
                <tr key={id} className="border-b border-slate-800">
                  <th scope="row" className="whitespace-nowrap py-2 font-medium">{label}</th>
                  {['reads', 'writes', 'deletes'].map(metric => (
                    <td key={metric} className="px-2 py-2 tabular-nums">{formatCount.format(usage[id][metric])}</td>
                  ))}
                  <td className="px-2 py-2">
                    <input type="number" aria-label={limitLabel} min={0} max={Number.MAX_SAFE_INTEGER} step={1}
                      placeholder="Unlimited" disabled={loading || saving} value={draft[id]}
                      onChange={event => {
                        setDraft(previous => ({ ...previous, [id]: event.target.value }));
                        setSaved(false);
                      }}
                      className="w-32 rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-slate-100" />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {usage && <button type="submit" className={button} disabled={loading || saving || !dirty || !valid}>
          {saving ? 'Saving…' : 'Save read limits'}
        </button>}
        <button type="button" className={button} onClick={refreshCounts} disabled={loading || saving || Boolean(dirty)}>Refresh counts</button>
        {saved && <span role="status">Read limits saved.</span>}
      </div>
    </form>
  );
}

export default function CompanyApiUsage({ companyId }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="rounded-lg border border-slate-800/60 bg-slate-900/40 p-3"
      onToggle={event => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer text-sm font-semibold text-slate-200">API Usage & Limits</summary>
      {open && <UsageForm companyId={companyId} />}
    </details>
  );
}
