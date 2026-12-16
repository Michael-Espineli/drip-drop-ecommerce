import { useCallback, useEffect, useId, useRef, useState } from "react";
import { httpsCallable } from "firebase/functions";
import { useLocation } from "react-router-dom";
import toast from "react-hot-toast";
import { functions } from "../../../utils/config";
import { userFacingErrorMessage } from "../../../utils/permissionErrors";

const labels = {
  quickBooksEstimates: "Email QuickBooks Estimates",
  alphaReceipts: "Email Alpha Receipts",
  murdockHqLeads: "Murdock HQ Leads",
};
const deliveryOptions = [
  { value: "off", label: "Off" },
  { value: "forwarding", label: "Email forwarding" },
  { value: "gmail", label: "Connect Gmail" },
];
const gmailCallbackMessages = {
  connected: "Gmail connected.",
  expired: "The Gmail connection request expired. Start again from this page.",
  cancelled: "Gmail authorization was cancelled.",
  permission: "Approve read-only Gmail access to connect this inbox.",
  mailbox: "Choose an approved Gmail account for this company.",
  failed: "Gmail could not connect. Try again.",
};

export default function CompanyEmailConnections({ companyId }) {
  const addressId = useId();
  const headingRef = useRef(null);
  const { hash } = useLocation();
  const [settings, setSettings] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [selectingGmail, setSelectingGmail] = useState(false);
  const load = useCallback(async (payload) => {
    setBusy(true);
    setError("");
    try {
      const { data } = await httpsCallable(functions, "manageCompanyEmailConnections")({ companyId, ...payload });
      if (Array.isArray(data?.connections)) setSettings(data);
    } catch (problem) {
      setError(userFacingErrorMessage(problem, "Could not load email connections."));
    } finally {
      setBusy(false);
    }
  }, [companyId]);

  useEffect(() => {
    setSelectingGmail(false);
    load({ action: "get" });
    const result = window.location.hash.match(/^#gmail=([a-z]+)$/)?.[1];
    if (result && Object.hasOwn(gmailCallbackMessages, result)) {
      window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
      if (result === "connected") toast.success(gmailCallbackMessages[result]);
      else toast.error(gmailCallbackMessages[result]);
    }
  }, [load]);

  useEffect(() => {
    if (hash !== "#company-email-connections") return;
    headingRef.current?.focus({ preventScroll: true });
    headingRef.current?.scrollIntoView?.({ block: "start" });
  }, [hash]);

  const method = settings?.deliveryMethod ?? (settings?.connections.some(connection => connection.enabled) ? "forwarding" : "off");
  const selectDelivery = (value) => {
    setSelectingGmail(value === "gmail");
    if (value !== "gmail" && value !== method) load({ action: "setDelivery", method: value });
  };

  const connectGmail = async () => {
    setBusy(true);
    setError("");
    try {
      const { data } = await httpsCallable(functions, "beginCompanyGmailConnection")({ companyId });
      window.location.assign(data.url);
    } catch (problem) {
      setError(userFacingErrorMessage(problem, "Could not start Gmail authorization."));
      setBusy(false);
    }
  };

  const copyAddress = async (address) => {
    try {
      await navigator.clipboard.writeText(address);
      toast.success("Forwarding address copied.");
    } catch {
      toast.error("Select the forwarding address and copy it manually.");
    }
  };

  return (
    <section aria-labelledby="company-email-connections" className="min-w-0 space-y-4 rounded-xl border border-slate-800/60 bg-slate-950 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="company-email-connections" ref={headingRef} tabIndex={-1} className="scroll-mt-24 text-lg font-bold text-[#efb12f]">External Connections</h2>
        <button type="button" onClick={() => load({ action: "get" })} disabled={busy}
          className="rounded-md border border-slate-700 px-3 py-2 text-xs font-semibold text-amber-300 hover:bg-slate-900 disabled:opacity-50">Refresh delivery status</button>
      </div>
      {!settings && busy && <p role="status" className="text-xs text-slate-300">Loading connections…</p>}
      {error && <p role="alert" className="text-xs text-red-300">{error}</p>}
      {settings && (
        <fieldset className="min-w-0">
          <legend className="mb-2 text-sm font-semibold text-slate-200">Email delivery</legend>
          <div className="grid gap-2 sm:grid-cols-3">
            {deliveryOptions.map(({ value, label }) => (
              <label key={value} className="flex items-center gap-2 rounded-md border border-slate-700 px-3 py-2 text-sm text-slate-200 has-[:disabled]:opacity-60">
                <input type="radio" name={`${addressId}-delivery`} checked={(selectingGmail ? "gmail" : method) === value}
                  disabled={busy || (value === "gmail" && !settings.gmailAvailable)}
                  onChange={() => selectDelivery(value)} className="h-4 w-4 shrink-0 accent-[#efb12f]" />
                {label}
              </label>
            ))}
          </div>
          {!settings.gmailAvailable && <p className="mt-2 text-xs text-slate-400">Connect Gmail is available to pilot companies.</p>}
        </fieldset>
      )}
      {(selectingGmail || method === "gmail") && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-slate-800 bg-slate-900/40 p-3 text-xs text-slate-300">
          {settings.gmail ? (
            <div className="min-w-0 space-y-1">
              <p className="break-all">Gmail account <strong>{settings.gmail.email}</strong></p>
              {settings.gmail.status === "reconnect" && <p className="text-amber-200">Reconnect Gmail to resume delivery.</p>}
              {settings.gmail.status === "retrying" && <p className="text-amber-200">Gmail sync failed. Drip Drop will retry.</p>}
              {settings.gmail.lastSync && <p>Last synced {new Date(settings.gmail.lastSync).toLocaleString()}</p>}
            </div>
          ) : <p>{settings.gmailDomain
            ? `Sign in to an inbox ending in ${settings.gmailDomain} and approve read-only access.`
            : "Sign in to the company inbox and approve read-only access to switch delivery to Gmail."}</p>}
          {(!settings.gmail || settings.gmail.status === "reconnect" || settings.gmailDomain) && (
            <button type="button" onClick={connectGmail} disabled={busy || !settings.gmailAvailable}
              className="rounded-md border border-slate-700 px-3 py-2 font-semibold text-amber-300 hover:bg-slate-900 disabled:opacity-50">
              {settings.gmail?.status === "reconnect" ? "Reconnect Gmail" : settings.gmail ? "Change Gmail account" : "Authorize Gmail"}
            </button>
          )}
        </div>
      )}
      {settings && method === "forwarding" && !settings.ready && <p className="text-xs text-amber-200">Inbound email setup is pending for this environment.</p>}
      {settings && method === "off" && <p className="text-xs text-slate-400">Choose a delivery method to enable a workflow.</p>}
      {settings?.connections.length > 0 && <ul aria-label="Email workflows" className="divide-y divide-slate-800 border-y border-slate-800">
        {settings.connections.map(({ type, enabled, address, verification, lastDelivery }) => (
          <li key={type} className="min-w-0 space-y-3 py-3">
            <label className="flex items-center justify-between gap-3 text-sm font-semibold text-slate-200">
              {labels[type]}
              <input type="checkbox" checked={enabled} disabled={busy || method === "off"}
                onChange={(event) => load({ action: "set", type, enabled: event.target.checked })}
                className="h-5 w-5 shrink-0 accent-[#efb12f]" />
            </label>
            {enabled && address && (
              <div className="text-xs text-slate-300">
                <label htmlFor={`${addressId}-${type}`}>Gmail forwarding address</label>
                <div className="mt-1 flex gap-2">
                  <input id={`${addressId}-${type}`} readOnly value={address} onFocus={(event) => event.target.select()}
                    className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-950 p-2 text-slate-100" />
                  <button type="button" onClick={() => copyAddress(address)}
                    aria-label={`Copy ${labels[type]} forwarding address`}
                    className="shrink-0 rounded-md border border-slate-700 px-3 py-2 font-semibold text-amber-300 hover:bg-slate-900">
                    Copy
                  </button>
                </div>
              </div>
            )}
            {enabled && verification && (
              <div className="space-y-1 text-xs text-slate-300">
                {verification.code && <p>Gmail verification code <strong>{verification.code}</strong></p>}
                {verification.link && <p><a href={verification.link} target="_blank" rel="noreferrer"
                  className="font-semibold text-amber-300 underline">Confirm forwarding in Gmail</a></p>}
              </div>
            )}
            {enabled && lastDelivery && <p className="break-words text-xs text-slate-300">
              {lastDelivery.status}{lastDelivery.subject && <> · {lastDelivery.subject}</>}
            </p>}
            {enabled && type === "quickBooksEstimates" && settings.unmatchedApprovals?.length > 0 && (
              <details className="text-xs text-slate-300">
                <summary className="cursor-pointer font-semibold">Approvals waiting for a matching job</summary>
                <ul className="mt-1 space-y-1">
                  {settings.unmatchedApprovals.map((approval) => (
                    <li key={JSON.stringify(approval)}>Estimate #{approval.number} · {approval.approvedOn}</li>
                  ))}
                </ul>
              </details>
            )}
          </li>
        ))}
      </ul>}
    </section>
  );
}
