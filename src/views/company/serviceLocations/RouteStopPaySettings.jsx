import React, { useEffect, useId, useState } from "react";
import { technicianWorkflow } from "../../../utils/technicianWorkflow";
import { userFacingErrorMessage } from "../../../utils/permissionErrors";

const options = { normal: "Use normal pay", fixed: "Fixed pay", minimum: "Minimum pay", extra: "Extra per stop" };
const instructions = {
  fixed: "Pay this amount for each qualifying stop.",
  minimum: "Pay the higher of this amount and the technician’s normal stop pay.",
  extra: "Add this amount to normal stop pay as a separate statement line.",
};
const control = "mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-normal text-slate-900 disabled:bg-slate-50";
const editableDraft = (rule, date) => ({ mode: rule?.mode || "normal", effectiveDate: date,
  amount: rule?.amountCents ? (rule.amountCents / 100).toFixed(2) : "", reason: rule?.reason || "" });
const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const ruleLabel = rule => rule && rule.mode !== "normal" ? `${options[rule.mode]} · ${money.format(rule.amountCents / 100)}` : options.normal;

export default function RouteStopPaySettings({ companyId, locationId }) {
  const titleId = useId();
  const [configuration, setConfiguration] = useState(null);
  const [draft, setDraft] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    technicianWorkflow("manageRouteStopPay", { action: "get", companyId, locationId }).then(result => {
      if (!active) return;
      setConfiguration(result);
      setDraft(editableDraft(result.current, result.today));
    }).catch(err => {
      if (active) setError(userFacingErrorMessage(err, err.message || "Could not load route stop pay."));
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [companyId, locationId, attempt]);

  const setField = (field, value) => {
    setDraft(previous => ({ ...previous, [field]: value }));
    setNotice("");
  };

  const save = async event => {
    event.preventDefault();
    if (saving || !configuration?.canEdit) return;
    const amount = draft.amount.trim();
    const validAmount = /^\d+(?:\.\d{1,2})?$/.test(amount);
    const amountCents = draft.mode === "normal" ? 0 : Math.round(Number(amount) * 100);
    setNotice("");
    if (draft.mode !== "normal" && (!validAmount || !Number.isSafeInteger(amountCents) || amountCents <= 0)) {
      setError("Enter a positive amount with up to two decimal places.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const result = await technicianWorkflow("manageRouteStopPay", { action: "save", companyId, locationId,
        mode: draft.mode, amountCents, effectiveDate: draft.effectiveDate, reason: draft.reason, expectedRevision: configuration.revision });
      setConfiguration(result);
      setNotice("Route stop pay saved.");
    } catch (err) {
      setError(userFacingErrorMessage(err, err.message || "Could not save route stop pay."));
    } finally {
      setSaving(false);
    }
  };

  return <section aria-labelledby={titleId} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
    <h3 id={titleId} className="font-bold text-slate-900">Route Stop Pay</h3>
    <p className="mt-1 text-sm text-slate-600">Technician pay for normal route visits at this location.</p>
    {loading && <p role="status" className="mt-2 text-sm text-slate-600">Loading route stop pay…</p>}
    {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
    {notice && <p role="status" className="mt-2 text-sm text-emerald-800">{notice}</p>}
    {error && <button type="button" disabled={loading || saving} onClick={() => setAttempt(value => value + 1)}
      className="mt-2 text-sm font-semibold text-blue-700 underline">Reload setting</button>}
    {configuration && !loading && <>
      <p className="mt-3 text-sm text-slate-700">Current setting <strong className="ml-1">{ruleLabel(configuration.current)}</strong></p>
      {configuration.current?.reason && <p className="mt-1 text-sm text-slate-600">{configuration.current.reason}</p>}
      {configuration.scheduled.length > 0 && <ul aria-label="Scheduled changes" className="mt-2 space-y-1 text-sm text-slate-700">
        {configuration.scheduled.map(rule => <li key={rule.effectiveDate} className="flex flex-wrap items-center justify-between gap-2">
          <span>{rule.effectiveDate} · {ruleLabel(rule)}</span>
          {configuration.canEdit && <button type="button" disabled={saving} className="font-semibold text-blue-700 underline"
            onClick={() => { setDraft(editableDraft(rule, rule.effectiveDate)); setNotice(""); setError(""); }}>Edit {rule.effectiveDate}</button>}
        </li>)}
      </ul>}
      {configuration.canEdit && draft && <form aria-label="Route stop pay settings" onSubmit={save} className="mt-3 space-y-3 border-t border-slate-200 pt-3">
        <fieldset disabled={saving} className="grid gap-3 sm:grid-cols-2">
          <label className="text-sm font-semibold text-slate-700">
            Pay option
            <select value={draft.mode} className={control} onChange={event => setField("mode", event.target.value)}>
              {Object.entries(options).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="text-sm font-semibold text-slate-700">
            Effective date
            <input type="date" value={draft.effectiveDate} min={configuration.today} required className={control}
              onChange={event => setField("effectiveDate", event.target.value)} />
          </label>
          {draft.mode !== "normal" && <>
            <label className="text-sm font-semibold text-slate-700">
              Amount per stop (USD)
              <input inputMode="decimal" value={draft.amount} required className={control} onChange={event => setField("amount", event.target.value)} />
            </label>
            <label className="text-sm font-semibold text-slate-700">
              Statement reason (optional)
              <input value={draft.reason} maxLength={160} placeholder="Heavy cleanup" className={control} onChange={event => setField("reason", event.target.value)} />
            </label>
            <p className="text-xs text-slate-600 sm:col-span-2">{instructions[draft.mode]}</p>
          </>}
        </fieldset>
        <button type="submit" disabled={saving} className="rounded-md bg-blue-700 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50">
          {saving ? "Saving…" : "Save Route Stop Pay"}
        </button>
      </form>}
    </>}
  </section>;
}
