import React, { useEffect, useRef, useState } from "react";
import { Dialog, DialogPanel, DialogTitle } from "@headlessui/react";
import { doc, getDocFromServer, runTransaction } from "firebase/firestore";
import { Link } from "react-router-dom";
import useServicePayrollData from "../../../hooks/useServicePayrollData";
import { db } from "../../../utils/config";
import { normalizePaySources, selectPayRate } from "../../../utils/payroll/payCalculation";
import { formatPayRate } from "../../../utils/payroll/payEstimate";
import { technicianWorkflow } from "../../../utils/technicianWorkflow";
import JobPayrollFields from "../jobs/JobPayrollFields";

const control = "rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-900 disabled:opacity-50";
const payFields = ["payTypeId", "payTypeName", "payrollMode", "manualPayOverrideCents", "manualPayOverrideNotes", "duration"];
const revisionFields = [...payFields, "payWorkTypeId", "workTypeId", "typeId", "techId", "technicianId", "serviceDate",
  "completedAt", "operationStatus", "status", "completionWorkRequestId", "workOfferId", "workOfferClaimId", "employeePayBasis"];
const version = stop => JSON.stringify(revisionFields.map(field => stop[field] ?? null));
const isFinished = stop => ["finished", "completed", "complete", "done"].includes(String(stop?.operationStatus || stop?.status || "").toLowerCase());
const payMode = stop => stop.payrollMode || (stop.manualPayOverrideCents == null ? "automatic" : "custom");
const hasOffer = stop => Boolean(stop.workOfferId || stop.payrollAgreement);
const resetDate = new Intl.DateTimeFormat("en-US", { year: "numeric", month: "short", day: "numeric", hour: "numeric",
  minute: "2-digit", timeZoneName: "short", timeZone: "America/Los_Angeles" });
export const historicalStopPayReason = cutoffMillis => `Payroll skipped this stop because its completion date is on or before the company’s labor-history reset${cutoffMillis ? ` on ${resetDate.format(cutoffMillis)}` : ""}.`;
const recalculateStopPay = async (companyId, stopId) => technicianWorkflow("refreshServiceStopPayroll", { companyId, serviceStopId: stopId });
const draftFor = stop => ({
  payTypeId: stop.payTypeId || "", payTypeName: stop.payTypeName || "", payrollMode: payMode(stop),
  manualPayOverrideCents: stop.manualPayOverrideCents ?? null, manualPayOverrideNotes: stop.manualPayOverrideNotes || "",
  duration: stop.duration == null ? "" : String(stop.duration),
});

function describePay(companyId, stop, catalog, item) {
  const settings = normalizePaySources(catalog.settings);
  const inherited = stop.payWorkTypeId || stop.workTypeId || (catalog.payTypes.some(type => type.id === stop.typeId) ? stop.typeId : "") || stop.defaultWorkTypeIds?.[0];
  const payTypeId = stop.payTypeId || inherited;
  const payType = catalog.payTypes.find(type => type.id === payTypeId);
  const pieceRate = stop.employeePayBasis === "pieceRate";
  const stopSource = pieceRate ? "serviceStop" : settings.payMode === "hourlyOnly"
    ? settings.hourlyPaySource === "serviceStopDuration" ? "hourlyServiceStopDuration" : "none"
    : settings.routePaySource;
  const hourly = !pieceRate && (payType?.defaultRateType === "hourly" || stopSource === "hourlyServiceStopDuration");
  const technicianId = stop.techId || stop.technicianId;
  const assignedRate = technicianId && !hasOffer(stop) && payMode(stop) === "automatic" && stopSource !== "none" && selectPayRate({ companyId, technicianId,
    workTypeId: payTypeId, basis: hourly ? "technicianHourly" : "serviceStop", date: stop.serviceDate, hourlyFallback: hourly,
    rates: catalog.rates.filter(rate => rate.rateType !== "flatPerTask" && (!pieceRate || rate.rateType !== "hourly")) });
  let reason = item.noPayReason;
  if (item.pay?.payrollDisabled || settings.payrollEnabled === false || settings.companyPayrollEnabled === false || settings.payrollDisabled === true) reason = "Payroll is disabled in company settings.";
  else if (hasOffer(stop)) reason = stop.payrollAgreement?.paySource === "Unpaid" ? "The accepted work offer specifies unpaid work."
    : "An accepted work offer controls this stop’s automatic pay. The offer has produced no payable earnings for this stop.";
  else if (stop.employeePayBasis === "hourly") reason = "This employee is paid through tracked shift hours.";
  else if (payMode(stop) === "unpaid") reason = "This stop is marked as unpaid.";
  else if (payMode(stop) === "included") reason = "This stop’s pay is included in another payment.";
  else if (payMode(stop) === "custom" && stop.manualPayOverrideCents != null && Number(stop.manualPayOverrideCents) === 0) reason = "The fixed pay amount is $0.00.";
  else if (payMode(stop) === "automatic" && stopSource === "none") reason = "Company payroll is configured without automatic pay for service stops.";
  else if (assignedRate && [0, "0"].includes(assignedRate.amountCents)) reason = "The technician’s rate for this pay item is $0.00 on the service date.";
  else if (!technicianId) reason = "No technician is assigned to this stop. Assign one from the service stop before approving pay.";
  else if (!catalog.loading && !catalog.error && payMode(stop) === "automatic" && !hourly && !payType) reason = "This stop does not have a recognized payroll pay item. Choose a pay item or enter a stop-pay override.";
  else if (!catalog.loading && !catalog.error && payMode(stop) === "automatic" && !assignedRate) reason = "No active technician rate matches this stop’s pay item and pay basis on the service date.";
  else if (assignedRate?.rateType === "hourly" && !(Number(stop.duration) > 0)) reason = "This stop has no recorded work minutes for its hourly rate.";
  else if (assignedRate?.rateType === "percentage" && Number(stop.payrollBaseAmountCents) === 0) reason = "The percentage rate has a $0.00 payroll base on this stop.";
  return { reason, assignedRate, inherited, payItem: payType?.name || stop.payTypeName || (payTypeId ? "Unrecognized pay item" : "No pay item selected") };
}

function PayrollStopReviewForm({ companyId, item, canEdit, hasNext, locked, setBusy, knownClosed, markClosed, onRecalculated, onAdvance, onClearHistory, onRetry, retrying }) {
  const [stop, setStop] = useState(null);
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [amount, setAmount] = useState("");
  const [overrideReason, setOverrideReason] = useState("");
  const [resolved, setResolved] = useState(false);
  const advanceAfterSubmit = useRef(false);
  const catalog = useServicePayrollData(companyId);
  const { stopId, runId } = item;
  useEffect(() => {
    let cancelled = false;
    getDocFromServer(doc(db, "companies", companyId, "serviceStops", stopId)).then(snapshot => {
      if (cancelled) return;
      const next = snapshot.data();
      if (!next) throw new Error("This service stop is no longer available.");
      setStop(next);
      setDraft(draftFor(next));
    }).catch(reason => { if (!cancelled) setError(reason.message || "Could not open this service stop."); });
    return () => { cancelled = true; };
  }, [companyId, stopId]);

  const currentRun = stop && isFinished(stop) && (!stop.completionWorkRequestId || stop.completionWorkRequestId === runId) && item.status !== "superseded";
  const editable = Boolean(canEdit && currentRun && !hasOffer(stop) && stop.employeePayBasis !== "hourly" && !catalog.loading && !catalog.error);
  const info = stop ? describePay(companyId, stop, catalog, item) : null;
  const original = stop ? draftFor(stop) : null;
  const changed = original && draft && payFields.some(field => draft[field] !== original[field]);
  const issues = (item.pay?.lineItems || []).filter(line => line.calculationStatus === "needsReview" && line.notes);
  const complete = resolved || ["recorded", "noSeparatePay", "superseded"].includes(item.status);
  const closedHistory = item.pay?.skippedHistoricalWork || knownClosed;
  const canRecalculate = canEdit && currentRun && !complete && !closedHistory && item.status !== "failed";
  const overrideBlocked = !stop || !(stop.techId || stop.technicianId) ? "Assign a technician before approving an override."
    : stop.employeePayBasis === "hourly" ? "This employee is paid through tracked shift hours."
    : item.pay?.payrollDisabled ? "Enable payroll before approving an override."
    : item.pay?.conflictLineItemIds?.length || item.pay?.lineItems?.some(line => (Number(line.totalAmountCents) || 0) !== 0 || line.approvedAt)
      ? "This stop has existing payable or locked earnings. Review those lines before changing pay." : "";

  const updatePay = async event => {
    event.preventDefault();
    if (!canRecalculate || locked || (changed && !editable)) return;
    const advance = advanceAfterSubmit.current;
    advanceAfterSubmit.current = false;
    setBusy(true);
    setError("");
    setMessage("");
    let saved = false;
    try {
      if (changed) {
        const patch = Object.fromEntries(payFields.filter(field => draft[field] !== original[field]).map(field => [field, draft[field]]));
        if (draft.payrollMode === "custom" && (!Number.isSafeInteger(draft.manualPayOverrideCents) || draft.manualPayOverrideCents < 0)) {
          throw new Error("Enter a valid non-negative fixed pay amount.");
        }
        if (Object.hasOwn(patch, "duration")) {
          patch.duration = draft.duration === "" ? null : Number(draft.duration);
          if (patch.duration != null && (!Number.isFinite(patch.duration) || patch.duration < 0)) throw new Error("Enter valid non-negative work minutes.");
        }
        const stopRef = doc(db, "companies", companyId, "serviceStops", stopId);
        const next = await runTransaction(db, async transaction => {
          const current = (await transaction.get(stopRef)).data();
          if (!current || version(current) !== version(stop) || hasOffer(current)) {
            throw new Error("The stop changed while you were reviewing it. Close and reopen this review before saving.");
          }
          transaction.update(stopRef, { ...patch, updatedAt: new Date() });
          return { ...current, ...patch };
        });
        saved = true;
        setStop(next);
        setDraft(draftFor(next));
      }
      const result = await recalculateStopPay(companyId, stopId);
      onRecalculated();
      const savedMessage = saved ? "Changes saved. " : "";
      const fixed = result && !result.needsReviewCount && !result.conflictLineItemIds?.length &&
        (result.generatedLineItemCount > 0 || ["included", "unpaid"].includes(draft.payrollMode));
      if (result?.skippedHistoricalWork) markClosed(stopId);
      else if (result?.payrollDisabled) setMessage(`${savedMessage}Payroll is disabled in company settings.`);
      else if (fixed) {
        setResolved(true);
        if (advance) onAdvance();
        else setMessage(saved ? "Changes saved and payroll recalculated." : "Payroll recalculated. This item is resolved.");
      } else setMessage(`${savedMessage}Payroll recalculated. This item still needs review.`);
    } catch (reason) {
      setError(`${saved ? "Pay settings were saved. " : ""}${reason.message || "Could not update stop pay."}`);
    } finally {
      setBusy(false);
    }
  };

  const approveOverride = async event => {
    event.preventDefault();
    if (!canRecalculate || locked || overrideBlocked) return;
    const advance = advanceAfterSubmit.current;
    advanceAfterSubmit.current = false;
    const amountCents = /^\d+(?:\.\d{1,2})?$/.test(amount.trim()) ? Math.round(Number(amount) * 100) : 0;
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || !overrideReason.trim()) {
      setError("Enter a positive dollar amount and a reason for the override.");
      return;
    }
    setError("");
    setMessage("");
    setBusy(true);
    try {
      await technicianWorkflow("managePayrollStopCompletion", { companyId, action: "overridePay", runId, stopId, amountCents, reason: overrideReason.trim() });
      onRecalculated();
      setResolved(true);
      if (advance) onAdvance();
      else setMessage("Pay override approved.");
    } catch (reason) {
      setError(reason.message || "Could not approve the override.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <h3 className="font-bold text-slate-900">{[item.title, item.customerName, item.serviceDate].filter(Boolean).join(" · ")}</h3>
      <form onSubmit={updatePay} className="mt-4 space-y-4">
        {error && <p className="text-sm text-red-800" role="alert">{error}</p>}
        {message && <p className="text-sm text-slate-700" role="status">{message}</p>}
        {item.serviceSetupWarning && <p className="text-sm text-amber-900">Service setup warning. {item.serviceSetupWarning}</p>}
        {!stop && !error && <p className="text-sm text-slate-700">Loading service stop…</p>}
        {closedHistory && !complete && <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-slate-900">
          <p className="font-semibold">Closed payroll history</p>
          <p>{historicalStopPayReason(item.pay?.historyResetAtMillis)}</p>
          <p className="mt-1">Recalculating applies the same cutoff even when the stop has a technician, a pay item, and a configured rate.</p>
          {onClearHistory && <button type="button" className={`mt-3 ${control}`} disabled={locked} onClick={onClearHistory}>Clear from review</button>}
        </div>}
        {info && <div className="space-y-2 text-sm text-slate-700">
          {item.status === "recorded" ? <p className="font-semibold">Payroll recorded</p> : item.status === "superseded" ? <p>This completion was replaced or reopened.</p>
            : !closedHistory && item.status !== "failed" && <p className="font-semibold">{issues.length ? "Payroll needs review." : info.reason || "The current setup produced no payable amount. Review the stop’s pay inputs or enter an override."}</p>}
          {issues.map(line => <p key={line.id}>{line.notes}</p>)}
          {Boolean(item.pay?.conflictLineItemIds?.length) && <p>Existing locked pay requires an adjustment review.</p>}
          <dl className="grid gap-2 sm:grid-cols-2">
            <div><dt className="font-semibold">Technician</dt><dd>{stop.tech || stop.technicianName || item.technicianName || item.technicianId || "Unassigned"}</dd></div>
            <div><dt className="font-semibold">Current pay item</dt><dd>{info.payItem}</dd></div>
            <div><dt className="font-semibold">Recorded work minutes</dt><dd>{stop.duration ?? "Not recorded"}</dd></div>
            {info.assignedRate && <div><dt className="font-semibold">Configured rate on the service date</dt><dd>{formatPayRate({ ...info.assignedRate, rateAmountCents: info.assignedRate.amountCents })}</dd></div>}
          </dl>
        </div>}
        {item.errorMessages?.map(reason => <p key={reason} className="text-sm text-red-800">{reason}</p>)}
        <div className="flex flex-wrap gap-2">
          <Link to={`/company/serviceStops/detail/${encodeURIComponent(stopId)}`} target="_blank" rel="noreferrer" className={control}>Open service stop</Link>
          <Link to="/company/settings/payroll-setup?tab=rates" target="_blank" rel="noreferrer" className={control}>Open payroll rates</Link>
        </div>
        {canEdit && catalog.loading && <p className="text-sm text-slate-700">Loading payroll setup…</p>}
        {catalog.error && <p className="text-sm text-red-800">{catalog.error}</p>}
        {!canEdit && <p className="text-sm text-slate-700">Editing stop pay requires Manage Payroll and Edit Service Stops access.</p>}
        {editable && canRecalculate && (
          <fieldset disabled={locked} className="space-y-3">
            <JobPayrollFields value={draft} payTypes={catalog.payTypes} inheritedPayTypeId={info.inherited}
              onChange={(field, value) => setDraft(current => ({ ...current, [field]: value }))} />
            <label className="block text-sm font-semibold text-slate-700">
              Actual work minutes
              <input className={`ml-2 ${control}`} type="number" min="0" step="any" value={draft.duration}
                onChange={event => setDraft(current => ({ ...current, duration: event.target.value }))} />
            </label>
          </fieldset>
        )}
        {item.status === "failed" && onRetry && <button type="button" className={control} disabled={locked} onClick={onRetry}>{retrying ? "Retrying…" : "Retry Payroll"}</button>}
        {canRecalculate && <div className="flex flex-wrap gap-2">
          <button type="submit" className={control} disabled={locked} onClick={() => { advanceAfterSubmit.current = false; }}>{changed ? "Save and recalculate" : "Recalculate"}</button>
          {hasNext && <button type="submit" className={control} disabled={locked} onClick={() => { advanceAfterSubmit.current = true; }}>{changed ? "Save, recalculate & next" : "Recalculate & next"}</button>}
        </div>}
      </form>
      {canRecalculate && <form className="mt-4 space-y-3 border-t border-slate-200 pt-4" onSubmit={approveOverride}>
        <h4 className="font-bold text-slate-900">Override and approve stop pay</h4>
        {overrideBlocked ? <p className="text-sm text-slate-700">{overrideBlocked}</p> : (
          <fieldset disabled={locked} className="space-y-3">
            <label className="block text-sm font-semibold text-slate-700">Override amount ($)
              <input className={`ml-2 ${control}`} type="number" min="0.01" step="0.01" required value={amount} onChange={event => setAmount(event.target.value)} />
            </label>
            <label className="block text-sm font-semibold text-slate-700">Override reason
              <textarea className={`mt-1 w-full ${control}`} required maxLength={500} rows={2} value={overrideReason} onChange={event => setOverrideReason(event.target.value)} />
            </label>
            <div className="flex flex-wrap gap-2">
              <button type="submit" className={control} onClick={() => { advanceAfterSubmit.current = false; }}>Override & approve</button>
              {hasNext && <button type="submit" className={control} onClick={() => { advanceAfterSubmit.current = true; }}>Override, approve & next</button>}
            </div>
          </fieldset>
        )}
      </form>}
      {(complete || closedHistory) && hasNext && <button type="button" className={`mt-4 ${control}`} disabled={locked} onClick={onAdvance}>Next issue</button>}
    </>
  );
}

export default function PayrollStopReviewDialog({ companyId, item, items, canEdit, onClose, onRecalculated, onSelect, onAdvance, onClearHistory, onRetry, retrying }) {
  const [busy, setBusy] = useState(false);
  const [bulkProgress, setBulkProgress] = useState(null);
  const [recentlyClosed, setRecentlyClosed] = useState(() => new Set());
  const isClosed = entry => entry.pay?.skippedHistoricalWork || recentlyClosed.has(entry.stopId);
  const closedItems = items.filter(entry => entry.status === "noPay" && isClosed(entry));
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState("");
  const recalculableItems = items.filter(entry => ["noPay", "needsReview"].includes(entry.status) && !isClosed(entry));
  const hasNext = items.some(other => other.resultId !== item.resultId);
  const bulkRunning = Boolean(bulkProgress && bulkProgress.checked < bulkProgress.total);
  const locked = busy || bulkRunning || retrying || clearing;
  const markClosed = stopId => setRecentlyClosed(previous => new Set(previous).add(stopId));

  const clearHistory = async entries => {
    if (!onClearHistory || locked || !entries.length) return;
    setClearError("");
    setClearing(true);
    try {
      await onClearHistory(entries);
    } catch (error) {
      setClearError(error.message || "Could not clear closed-history stops from review.");
    } finally {
      setClearing(false);
    }
  };

  const recalculateAll = async () => {
    if (!canEdit || locked || !recalculableItems.length) return;
    const stopIds = [...new Set(recalculableItems.map(entry => entry.stopId))];
    let checked = 0;
    let recalculated = 0;
    let skipped = 0;
    let failed = 0;
    let failureMessage = "";
    setBulkProgress({ checked, total: stopIds.length });
    // Limit concurrent reconciliations because stops can share job and pay records.
    for (let index = 0; index < stopIds.length; index += 3) {
      const batch = stopIds.slice(index, index + 3);
      const results = await Promise.allSettled(batch.map(id => recalculateStopPay(companyId, id)));
      for (const [offset, result] of results.entries()) {
        if (result.status === "rejected") {
          failed += 1;
          failureMessage ||= result.reason?.message || "Could not recalculate stop pay.";
        } else if (result.value?.skippedHistoricalWork || result.value?.payrollDisabled) {
          skipped += 1;
          if (result.value.skippedHistoricalWork) markClosed(batch[offset]);
        } else {
          recalculated += 1;
        }
      }
      checked += batch.length;
      setBulkProgress({ checked, total: stopIds.length, recalculated, skipped, failed, failureMessage });
    }
    if (recalculated) onRecalculated();
  };

  return (
    <Dialog open onClose={locked ? () => {} : onClose} className="relative z-50">
      <div aria-hidden="true" className="fixed inset-0 bg-slate-950/60" />
      <div className="fixed inset-0 flex items-center justify-center p-4">
        <DialogPanel className="flex max-h-[90vh] w-full max-w-6xl flex-col overflow-hidden rounded-lg bg-white shadow-2xl">
          <header className="shrink-0 space-y-2 border-b border-slate-200 px-4 py-3 sm:px-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <DialogTitle className="text-xl font-bold text-slate-900">Payroll review</DialogTitle>
                <p className="mt-1 text-sm text-slate-700">{items.length} {items.length === 1 ? "item" : "items"} remaining</p>
              </div>
              <div className="flex flex-wrap gap-2">
                {canEdit && <button type="button" className={control} disabled={locked || !recalculableItems.length} onClick={recalculateAll}>Recalculate all</button>}
                {onClearHistory && closedItems.length > 1 && <button type="button" className={control} disabled={locked} onClick={() => clearHistory(closedItems)}>Clear all closed-history stops</button>}
                <button type="button" className={control} disabled={locked} onClick={onClose}>Close</button>
              </div>
            </div>
            {clearing && <p className="text-sm text-slate-700" role="status">Clearing closed-history stops…</p>}
            {clearError && <p className="text-sm text-red-800" role="alert">{clearError}</p>}
            {bulkProgress ? <p className="text-sm text-slate-700" role="status">
              {bulkRunning ? `Checking ${bulkProgress.checked} of ${bulkProgress.total} stops…` : [
                `Recalculated ${bulkProgress.recalculated} of ${bulkProgress.total} stops.`,
                bulkProgress.skipped > 0 && `${bulkProgress.skipped} skipped by payroll settings or closed history.`,
                bulkProgress.failed > 0 && `${bulkProgress.failed} failed. ${bulkProgress.failureMessage}`,
              ].filter(Boolean).join(" ")}
            </p> : canEdit && items.length > 0 && !recalculableItems.length && <p className="text-sm text-slate-700">{items.every(isClosed) ? "All stops in this queue are in closed payroll history." : "No stops in this queue are eligible for recalculation."}</p>}
          </header>
          <div className="grid min-h-0 overflow-y-auto md:grid-cols-[minmax(14rem,1fr)_minmax(0,2fr)] md:overflow-hidden">
            <aside className="min-h-0 min-w-0 border-b border-slate-200 bg-slate-50 p-3 md:overflow-y-auto md:border-b-0 md:border-r">
              {items.length > 0 && <ol aria-label="Payroll issues" className="max-h-40 space-y-2 overflow-y-auto md:max-h-none md:overflow-visible">
                {items.map(entry => (
                  <li key={entry.resultId}>
                    <button type="button" className={`${control} w-full text-left ${entry.resultId === item.resultId ? "border-blue-600" : ""}`}
                      aria-current={entry.resultId === item.resultId ? "true" : undefined} disabled={locked} onClick={() => onSelect(entry.resultId)}>
                      <span className="block break-words">{entry.customerName || entry.title}</span>
                      <span className="mt-1 block text-xs font-normal text-slate-600">{[entry.serviceDate, entry.technicianName, isClosed(entry) ? "Before payroll reset" : ""].filter(Boolean).join(" · ")}</span>
                    </button>
                  </li>
                ))}
              </ol>}
            </aside>
            <section key={item.resultId} aria-label="Selected payroll issue" className="min-h-0 min-w-0 px-4 py-4 md:overflow-y-auto sm:px-5">
              <PayrollStopReviewForm companyId={companyId} item={item} canEdit={canEdit} hasNext={hasNext}
                locked={locked} setBusy={setBusy} knownClosed={recentlyClosed.has(item.stopId)} markClosed={markClosed}
                onClearHistory={onClearHistory && closedItems.some(entry => entry.resultId === item.resultId) ? () => clearHistory([item]) : undefined}
                onRecalculated={onRecalculated} onAdvance={onAdvance} onRetry={onRetry} retrying={retrying} />
            </section>
          </div>
        </DialogPanel>
      </div>
    </Dialog>
  );
}
