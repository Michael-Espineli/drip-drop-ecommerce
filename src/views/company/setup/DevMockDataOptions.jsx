import React, { useId, useState } from 'react';
import { httpsCallable } from 'firebase/functions';
import { functions } from '../../../utils/config';
import { userFacingErrorMessage } from '../../../utils/permissionErrors';

export const DEFAULT_MOCK_HISTORY_DAYS = '30';
export const MAX_MOCK_HISTORY_DAYS = 90;

export function DevMockDataOptions({ children, days, onDaysChange, showDays = true, disabled = false, adminDemo = false }) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className={`overflow-hidden rounded-lg ${adminDemo ? 'bg-slate-900/40 ring-1 ring-slate-800/60' : 'border border-amber-300 bg-white'}`}>
      <div className={`border-b px-5 py-3 ${adminDemo ? 'border-slate-800/60' : 'border-amber-200 bg-amber-50'}`}>
        {!adminDemo && <p className="text-xs font-bold uppercase tracking-wide text-amber-900">Development only</p>}
        <h2 id={titleId} className={adminDemo ? 'text-lg font-bold text-[#efb12f]' : 'mt-1 text-base font-semibold text-slate-950'}>
          {adminDemo ? 'Demo company data' : 'Mock company data'}
        </h2>
      </div>
      <div className={`space-y-3 p-5 text-sm ${adminDemo ? 'text-slate-200' : 'text-slate-700'}`}>
        <p>
          Set up 75 fictional customers and three technicians. New demos average 15 weekday visits, with two to seven visits per technician route.
        </p>
        {showDays && (
          <label className="block font-medium">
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
              className={`ml-3 w-24 rounded-md border px-3 py-2 text-sm ${adminDemo ? 'border-slate-700 bg-slate-900' : 'border-slate-300 bg-white'}`}
            />
          </label>
        )}
        {children}
      </div>
    </section>
  );
}

export function DevMockDataSettings({ companyId }) {
  return <CompanyDemoDataSettings companyId={companyId} />;
}

export function CompanyDemoDataSettings({ companyId, adminDemo = false, companyName, onDemoChange }) {
  const confirmationInputId = useId();
  const [days, setDays] = useState(DEFAULT_MOCK_HISTORY_DAYS);
  const [busy, setBusy] = useState('');
  const [status, setStatus] = useState(null);
  const [confirmingReset, setConfirmingReset] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const [resetVersion, setResetVersion] = useState(0);
  const primaryClass = 'rounded-md bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60';
  const warningClass = `rounded-md border border-rose-700 px-4 py-2 text-sm font-semibold disabled:opacity-60 ${adminDemo ? 'text-rose-200' : 'text-rose-800'}`;
  const resetConfirmation = adminDemo ? `RESET ${companyId}` : 'RESET';
  const canReset = !busy && confirmation === resetConfirmation;

  const generate = async (action) => {
    if (busy) return;
    const count = Number(days);
    if (action === 'history' && (!Number.isInteger(count) || count < 1 || count > MAX_MOCK_HISTORY_DAYS)) {
      setStatus({ error: true, message: `Choose a whole number of days from 1 to ${MAX_MOCK_HISTORY_DAYS}.` });
      return;
    }
    setBusy(action);
    setStatus(null);
    try {
      const callable = adminDemo ? 'manageAdminCompanyDemoData' : 'generateDevCompanyMockData';
      const { data } = await httpsCallable(functions, callable, { timeout: 540000 })({
        companyId, action, ...(action === 'history' ? { days: count } : {}),
      });
      if (adminDemo) onDemoChange?.();
      if (action === 'setup') {
        setStatus({ message: `Ready to use. ${data.customers} ${adminDemo ? 'demo' : 'mock'} customers, ${data.technicians} technicians, and ${data.plannedRoutes} planned routes.` });
      } else {
        setStatus({ message: data.historyWeekdays
          ? `History is ready for ${data.historyWeekdays} weekdays in the past ${data.days} calendar days.`
          : 'The selected date range has no weekdays. Choose more days to generate completed visits.' });
      }
    } catch (error) {
      setStatus({ error: true, message: userFacingErrorMessage(error, error.message || 'Could not generate mock data. Try again.') });
    } finally {
      setBusy('');
    }
  };

  const reset = async (event) => {
    event.preventDefault();
    if (!canReset) return;
    setBusy('reset');
    setStatus(null);
    try {
      const callable = adminDemo ? 'manageAdminCompanyDemoData' : 'resetDevCompanyData';
      await httpsCallable(functions, callable, { timeout: 540000 })({
        companyId, confirmation, ...(adminDemo ? { action: 'reset' } : {}),
      });
      if (adminDemo) onDemoChange?.();
      setConfirmingReset(false);
      setConfirmation('');
      setResetVersion(version => version + 1);
      setStatus({ message: adminDemo ? `${companyName} was reset to its starter settings.`
        : 'The company was reset. You can load new mock setup data whenever you’re ready.' });
    } catch (error) {
      setStatus({ error: true, message: userFacingErrorMessage(error, error.message || 'Could not finish the reset. Try again.') });
    } finally {
      setBusy('');
    }
  };

  return (
    <div className={adminDemo ? undefined : 'mb-6 space-y-5'}>
      <DevMockDataOptions days={days} onDaysChange={setDays} disabled={Boolean(busy)} adminDemo={adminDemo}>
        {adminDemo && <p>Start with a new, unused company. Adding demo data hides the company from Browse.</p>}
        <div className="flex flex-wrap items-start gap-3">
          <button type="button" disabled={Boolean(busy) || confirmingReset} onClick={() => generate('setup')} className={primaryClass}>
            {busy === 'setup' ? 'Adding setup data…' : adminDemo ? 'Add demo information' : 'Add mock setup data'}
          </button>
          <button type="button" disabled={Boolean(busy) || confirmingReset} onClick={() => generate('history')} className={primaryClass}>
            {busy === 'history' ? 'Generating history…' : adminDemo ? 'Add demo history' : 'Generate mock history'}
          </button>
          <button type="button" disabled={Boolean(busy) || confirmingReset} onClick={() => setConfirmingReset(true)} className={warningClass}>
            {adminDemo ? 'Reset demo company' : 'Reset dev company'}
          </button>
        </div>
        <p>Setup adds the product and service catalogs, customer notes, and equipment with maintenance due dates. History adds completed weekday visits, jobs, receipts, purchases, and shopping list activity. It also loads setup data if needed.</p>
        {confirmingReset && (
          <form onSubmit={reset} className={`space-y-3 rounded-md border p-4 ${adminDemo ? 'border-rose-800 bg-rose-950/40 text-rose-100' : 'border-rose-300 bg-rose-50 text-rose-950'}`}>
            <p className="text-sm font-semibold">Reset {adminDemo ? companyName : 'this development company'} to its starter settings?</p>
            <p>
              This clears company records, uploads, and staff access, including data entered manually.{' '}
              {adminDemo ? 'The company profile, owner login, and admin notes are kept.' : 'Your owner login, company profile, and Stripe sandbox connection are kept.'}
            </p>
            <label htmlFor={confirmationInputId} className="block break-all font-medium">Type {resetConfirmation} to confirm</label>
            <input id={confirmationInputId} autoFocus value={confirmation} onChange={event => setConfirmation(event.target.value)}
              disabled={Boolean(busy)} className={`w-full rounded-md border px-3 py-2 text-sm ${adminDemo ? 'border-rose-800 bg-slate-900' : 'border-rose-300'}`} />
            <div className="flex flex-wrap gap-3">
              <button type="submit" disabled={!canReset} className={warningClass}>
                {busy === 'reset' ? 'Resetting company…' : 'Confirm company reset'}
              </button>
              <button type="button" disabled={Boolean(busy)} onClick={() => { setConfirmingReset(false); setConfirmation(''); }}
                className="rounded-md border border-slate-300 px-4 py-2 text-sm font-semibold">Cancel</button>
            </div>
          </form>
        )}
        {status && <p role={status.error ? 'alert' : 'status'} className={status.error ? (adminDemo ? 'text-rose-200' : 'text-rose-800') : undefined}>{status.message}</p>}
      </DevMockDataOptions>
      {!adminDemo && <DevHomeownerBilling key={`${companyId}-${resetVersion}`} companyId={companyId} disabled={Boolean(busy) || confirmingReset} />}
    </div>
  );
}

function DevHomeownerBilling({ companyId, disabled }) {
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
        <button type="button" disabled={busy || disabled} onClick={() => prepare()} className="rounded-md bg-blue-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">
          {busy ? 'Preparing…' : scenario ? 'Generate a new password' : 'Prepare homeowner billing test'}
        </button>
        {scenario && (
          <button type="button" disabled={busy || disabled} onClick={() => prepare(scenario.invoiceId)} className="rounded-md border border-blue-700 px-4 py-2 text-sm font-semibold text-blue-800 disabled:opacity-60">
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
