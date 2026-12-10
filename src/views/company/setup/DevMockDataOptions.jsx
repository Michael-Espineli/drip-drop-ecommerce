import React, { useId, useState } from 'react';
import { httpsCallable } from 'firebase/functions';
import { functions } from '../../../utils/config';
import { userFacingErrorMessage } from '../../../utils/permissionErrors';

export const DEFAULT_MOCK_HISTORY_DAYS = '30';
export const MAX_MOCK_HISTORY_DAYS = 90;

export function DevMockDataOptions({ children, days, onDaysChange, showDays = true, disabled = false }) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="overflow-hidden rounded-lg border border-amber-300 bg-white">
      <div className="border-b border-amber-200 bg-amber-50 px-5 py-3">
        <p className="text-xs font-bold uppercase tracking-wide text-amber-900">Development only</p>
        <h2 id={titleId} className="mt-1 text-base font-semibold text-slate-950">Mock company data</h2>
      </div>
      <div className="space-y-3 p-5">
        <p className="text-sm text-slate-700">
          Add fictional customers from Lord of the Rings, Star Wars, and Marvel, plus leads, pools, equipment,
          routes, service visits, chemical logs, jobs, agreements, invoices, payments, and operations history.
        </p>
        {children}
        {showDays && (
          <label className="block text-sm font-medium text-slate-800">
            Days of history to generate
            <input
              type="number"
              min="1"
              max={MAX_MOCK_HISTORY_DAYS}
              step="1"
              value={days}
              onChange={(event) => onDaysChange(event.target.value)}
              disabled={disabled}
              required
              className="ml-3 w-24 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
            />
          </label>
        )}
      </div>
    </section>
  );
}

export function DevMockDataSettings({ companyId }) {
  const [days, setDays] = useState(DEFAULT_MOCK_HISTORY_DAYS);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState(null);

  const generate = async (event) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setStatus(null);
    try {
      const { data } = await httpsCallable(functions, 'generateDevCompanyMockData', { timeout: 120000 })({
        companyId, days: Number(days),
      });
      setStatus({ message: data.created
        ? `Added ${data.created} mock records. Existing records were kept.`
        : 'This history is already loaded.' });
    } catch (error) {
      setStatus({ error: true, message: userFacingErrorMessage(error, error.message || 'Could not generate mock data. Try again.') });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mb-6 space-y-5">
      <form onSubmit={generate} className="space-y-3">
        <DevMockDataOptions days={days} onDaysChange={setDays} disabled={busy} />
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" disabled={busy} className="rounded-md bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60">
            {busy ? 'Generating…' : 'Generate mock history'}
          </button>
          {status && <p role={status.error ? 'alert' : 'status'} className={status.error ? 'text-sm text-rose-800' : 'text-sm text-slate-700'}>{status.message}</p>}
        </div>
      </form>
      <DevHomeownerBilling key={companyId} companyId={companyId} />
    </div>
  );
}

function DevHomeownerBilling({ companyId }) {
  const titleId = useId();
  const [busy, setBusy] = useState(false);
  const [scenario, setScenario] = useState(null);
  const [error, setError] = useState('');

  const prepare = async (afterInvoiceId) => {
    setBusy(true);
    setError('');
    try {
      const { data } = await httpsCallable(functions, 'prepareDevHomeownerBilling', { timeout: 120000 })({
        companyId, ...(afterInvoiceId ? { afterInvoiceId } : {}),
      });
      setScenario(data);
    } catch (failure) {
      setError(userFacingErrorMessage(failure, failure.message || 'Could not prepare the test homeowner.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby={titleId} className="space-y-3 rounded-lg border border-amber-300 bg-amber-50 p-5">
      <p className="text-xs font-bold uppercase tracking-wide text-amber-900">Development only</p>
      <h2 id={titleId} className="text-base font-semibold text-slate-950">Homeowner billing test</h2>
      <p className="text-sm text-slate-700">
        Prepare Peter Parker’s test login and a $160 invoice. The visit logs 2.5 gallons of chlorine billed at $6 per
        gallon and a pH treatment included in the $145 service. This enables Stripe sandbox payments and automatic
        chemical billing for a mock company if needed.
      </p>
      <div className="flex flex-wrap gap-3">
        <button type="button" disabled={busy} onClick={() => prepare()} className="rounded-md bg-blue-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">
          {busy ? 'Preparing…' : scenario ? 'Generate a new password' : 'Prepare homeowner billing test'}
        </button>
        {scenario && (
          <button type="button" disabled={busy} onClick={() => prepare(scenario.invoiceId)} className="rounded-md border border-blue-700 px-4 py-2 text-sm font-semibold text-blue-800 disabled:opacity-60">
            Create another test invoice
          </button>
        )}
      </div>
      {error && <p role="alert" className="text-sm text-rose-800">{error}</p>}
      {scenario && (
        <div className="space-y-2 rounded-md border border-amber-200 bg-white p-4 text-sm text-slate-800">
          <dl className="grid gap-2">
            <div><dt className="font-semibold">Homeowner email</dt><dd className="break-all">{scenario.email}</dd></div>
            <div><dt className="font-semibold">Test password</dt><dd className="break-all font-mono">{scenario.password}</dd></div>
            <div><dt className="font-semibold">Invoice</dt><dd>{scenario.invoiceNumber} · {(scenario.amountCents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })} · {scenario.invoiceStatus}</dd></div>
          </dl>
          <p>Open the homeowner sign-in link in a private browser window to keep your company session open.</p>
          <a href="/homeownerSignIn?redirect=%2Fclient%2Ffinance" className="font-semibold text-blue-800 underline">Homeowner sign-in</a>
          <p>Pay with Stripe test Visa <span className="font-mono">4242 4242 4242 4242</span>, a future date, and any three-digit CVC.{scenario.achAvailable ? ' Test bank-account payments are also available.' : ''}</p>
        </div>
      )}
    </section>
  );
}
