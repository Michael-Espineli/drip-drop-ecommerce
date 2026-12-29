import React, { useEffect, useRef, useState } from "react";
import { v4 as uuidv4 } from "uuid";
import { collection, documentId, onSnapshot, query, where } from "firebase/firestore";
import { technicianWorkflow } from "../../../utils/technicianWorkflow";
import { appConfirm } from "../../../utils/appDialog";
import { db } from "../../../utils/config";
import PayrollStopReviewDialog, { historicalStopPayReason } from "./PayrollStopReviewDialog";

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const buttonStyle = "rounded-md border border-amber-300 bg-white px-3 py-2 text-sm font-semibold text-slate-900 disabled:cursor-not-allowed disabled:opacity-50";
const statusLabel = {
  queued: "Queued",
  processing: "Processing",
  recorded: "Payroll recorded",
  needsReview: "Needs review",
  noPay: "No payable lines",
  noSeparatePay: "No separate pay",
  failed: "Payroll needs retry",
  superseded: "Completion replaced",
};

const call = (companyId, action, payload) => technicianWorkflow("managePayrollStopCompletion", { companyId, action, ...payload });
const readRunIds = key => {
  try {
    const value = sessionStorage.getItem(key);
    if (!value) return [];
    // Older sessions stored a single run ID directly.
    return value.startsWith("[") ? JSON.parse(value) : [value];
  } catch { return []; }
};
const storeRunIds = (key, runIds) => {
  try {
    if (runIds.length) sessionStorage.setItem(key, JSON.stringify(runIds));
    else sessionStorage.removeItem(key);
  } catch { /* Session storage may be unavailable. */ }
};

function finishBatches(stops, maxStops) {
  const batches = [];
  let batch = [];
  let writes = 0;
  for (const { stopId, version, selectedTaskIds } of stops) {
    // Each stop writes two documents. A task can also update its linked job task.
    const stopWrites = 2 + 2 * selectedTaskIds.length;
    if (batch.length >= maxStops || writes + stopWrites > 400) {
      batches.push(batch);
      batch = [];
      writes = 0;
    }
    batch.push({ stopId, version, taskIds: selectedTaskIds });
    writes += stopWrites;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

const totalPay = items => [...new Map(items.flatMap(item => item.pay?.lineItems || [])
  .filter(line => line.calculationStatus !== "needsReview")
  .map(line => [line.id, Number(line.totalAmountCents) || 0])).values()].reduce((sum, cents) => sum + cents, 0);

const reviewable = status => ["noPay", "needsReview", "failed"].includes(status);
const inReview = item => reviewable(item.status) && !(item.status === "noPay" && item.closedHistoryReviewCleared);

function useLiveStopPay(companyId, enabled, idsKey) {
  const [data, setData] = useState({ key: "", pay: {}, error: "" });
  const key = JSON.stringify([companyId, idsKey]);
  useEffect(() => {
    const ids = JSON.parse(idsKey);
    if (!enabled || !ids.length) return undefined;
    let cancelled = false;
    const subscriptions = [];
    setData({ key, pay: {}, error: "" });
    for (let offset = 0; offset < ids.length; offset += 30) {
      const batch = ids.slice(offset, offset + 30);
      let stops;
      let lines;
      const publish = () => {
        if (cancelled || !stops || !lines) return;
        const pay = Object.fromEntries(batch.map(stopId => [stopId, { stop: stops.get(stopId), lines: lines.get(stopId) || [] }]));
        setData(previous => ({ ...previous, pay: { ...previous.pay, ...pay } }));
      };
      const showError = () => {
        if (!cancelled) setData(previous => ({ ...previous, error: "Live payroll results could not be loaded. Reload the page to reconnect." }));
      };
      const options = { includeMetadataChanges: true };
      subscriptions.push(onSnapshot(query(collection(db, "companies", companyId, "serviceStops"), where(documentId(), "in", batch)), options, snapshot => {
        if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
        stops = new Map(snapshot.docs.map(doc => [doc.id, doc.data()]));
        publish();
      }, showError));
      subscriptions.push(onSnapshot(query(collection(db, "companies", companyId, "technicianPayLineItems"), where("serviceStopId", "in", batch)), options, snapshot => {
        if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
        lines = new Map();
        for (const doc of snapshot.docs) {
          const line = doc.data();
          if (line.calculationStatus === "voided" || line.voidedAt) continue;
          if (!lines.has(line.serviceStopId)) lines.set(line.serviceStopId, []);
          lines.get(line.serviceStopId).push({ ...line, id: doc.id, title: line.displayTitle || line.title || line.taskName || "Work pay",
            notes: line.calculationNotes || line.notes });
        }
        publish();
      }, showError));
    }
    return () => { cancelled = true; subscriptions.forEach(unsubscribe => unsubscribe()); };
  }, [companyId, enabled, idsKey, key]);
  return enabled && data.key === key ? data : { pay: {}, error: "" };
}

function updateResult(item, live) {
  if (!live || item.status === "failed") return item;
  const { stop, lines } = live;
  if (!stop || (stop.completionWorkRequestId && stop.completionWorkRequestId !== item.runId) ||
      !["finished", "completed", "complete", "done"].includes(String(stop.operationStatus || stop.status || "").toLowerCase())) {
    return { ...item, status: "superseded", pay: null };
  }
  const overrides = new Set(lines.filter(line => line.payrollStopReviewOverride && line.approvedAt).map(line => line.id));
  const conflictLineItemIds = (stop.payrollReconcileConflictIds ?? item.pay?.conflictLineItemIds ?? []).filter(id => !overrides.has(id));
  const pay = { ...item.pay, lineItems: lines, conflictLineItemIds, payrollDisabled: stop.payrollReconcileStatus === "disabled" };
  const noPayReason = !pay.skippedHistoricalWork && !pay.payrollDisabled && (stop.employeePayBasis === "hourly" ? "This employee is paid through tracked shift hours."
    : ({ unpaid: "This stop is marked as unpaid.", included: "This stop’s pay is included in another payment." })[stop.payrollMode]);
  const status = conflictLineItemIds.length || lines.some(line => line.calculationStatus === "needsReview") ? "needsReview"
    : lines.some(line => (Number(line.totalAmountCents) || 0) !== 0) ? "recorded" : noPayReason ? "noSeparatePay" : "noPay";
  return { ...item, status, pay, noPayReason, technicianId: stop.techId || stop.technicianId || "", technicianName: stop.tech || stop.technicianName || "" };
}

function StopPay({ pay, noPayReason }) {
  if (!pay) return null;
  if (pay.skippedHistoricalWork && !pay.lineItems.length) return <p className="text-sm font-medium text-amber-900">{historicalStopPayReason(pay.historyResetAtMillis)}</p>;
  if (pay.payrollDisabled) return <p className="text-sm text-slate-700">Payroll is disabled in company settings.</p>;
  return (
    <>
      {pay.lineItems.length === 0 ? <p className="text-sm text-slate-700">{noPayReason || "The current pay rules produced no payable lines for this stop."}</p> : (
        <ul className="mt-1 space-y-1 text-sm text-slate-800">
          {pay.lineItems.map(line => (
            <li key={line.id}>
              <span className="font-semibold">{money.format(line.totalAmountCents / 100)}</span>{" · "}
              {line.title}{line.technicianName && ` · ${line.technicianName}`}
              {line.calculationStatus === "needsReview" ? ` · Needs review. ${line.notes}` : ""}
            </li>
          ))}
        </ul>
      )}
      {pay.conflictLineItemIds.length > 0 && <p className="mt-1 text-sm text-amber-900">Existing locked pay requires an adjustment review.</p>}
    </>
  );
}

function StopLabel({ item }) {
  return (
    <span>
      <span className="font-semibold text-slate-950">{item.title}</span>
      <span className="block text-sm text-slate-700">
        {[item.serviceDate, item.customerName, item.technicianName || item.technicianId || "Unassigned technician"].filter(Boolean).join(" · ")}
      </span>
    </span>
  );
}

export default function PayrollStopCompletion({
  companyId, authorizedEmail, startDate, endDate, onStartDateChange, onEndDateChange, permissionsReady, canPreview, canFinish, canManagePay,
  otherAction, onPayrollProcessed,
}) {
  const [preview, setPreview] = useState(null);
  const [selectedStops, setSelectedStops] = useState(new Set());
  const [taskChoices, setTaskChoices] = useState({});
  const [busy, setBusy] = useState("");
  const [submittedCount, setSubmittedCount] = useState(null);
  const [error, setError] = useState("");
  const [statusError, setStatusError] = useState("");
  const storageKey = `payroll-stop-completion:${companyId}`;
  const [runIds, setRunIds] = useState(() => readRunIds(storageKey));
  const [runs, setRuns] = useState({});
  const [clearedHistoryIds, setClearedHistoryIds] = useState(() => new Set());
  const [reviewId, setReviewId] = useState("");
  const [pollVersion, setPollVersion] = useState(0);
  const lastCompleted = useRef(null);
  const scope = JSON.stringify([startDate, endDate]);
  const current = preview?.scope === scope ? preview : null;
  const currentChoices = current ? taskChoices : {};
  const taskSelection = Object.entries(currentChoices).filter(([, ids]) => ids.length)
    .map(([stopId, taskIds]) => ({ stopId, taskIds: [...taskIds].sort() })).sort((a, b) => a.stopId.localeCompare(b.stopId));
  const choicesKey = JSON.stringify(taskSelection);
  const needsUpdate = Boolean(current && current.choicesKey !== choicesKey);
  const selected = current?.items.filter(item => !item.blockedReason && selectedStops.has(item.stopId)) || [];
  const available = current?.items.filter(item => !item.blockedReason) || [];
  const validRange = Boolean(startDate && endDate && startDate <= endDate);
  const pending = runIds.some(id => runs[id]?.pending !== false);
  const processing = runIds.some(id => runs[id]?.pending === true);
  const receipts = runIds.flatMap(id => (runs[id]?.items || []).map(item => ({ ...item, runId: id, resultId: `${id}:${item.stopId}` })));
  const reviewIds = JSON.stringify([...new Set(receipts.filter(item => item.status === "noPay" || item.status === "needsReview").map(item => item.stopId))].sort());
  const live = useLiveStopPay(companyId, permissionsReady && canPreview, reviewIds);
  const results = receipts.map(item => updateResult({ ...item, closedHistoryReviewCleared: item.closedHistoryReviewCleared || clearedHistoryIds.has(item.resultId) }, live.pay[item.stopId]));
  const reviewItems = results.filter(inReview);
  const selectedReview = results.find(item => item.resultId === reviewId);
  const nextReview = (exclude = new Set()) => {
    const index = results.findIndex(item => item.resultId === reviewId);
    return [...results.slice(index + 1), ...results.slice(0, index)].find(item => inReview(item) && !exclude.has(item.resultId));
  };
  const advanceReview = () => setReviewId(nextReview()?.resultId || "");
  const blocked = busy || otherAction || !permissionsReady;
  const cannotFinish = !canFinish || blocked || pending || !validRange || needsUpdate || !selected.length;

  const clearClosedHistory = async entries => {
    const byRun = new Map();
    for (const { runId, stopId } of entries) {
      if (!byRun.has(runId)) byRun.set(runId, []);
      byRun.get(runId).push(stopId);
    }
    const responses = await Promise.allSettled([...byRun].map(async ([runId, stopIds]) => {
      const { clearedStopIds } = await call(companyId, "clearClosedHistory", { runId, stopIds });
      return clearedStopIds.map(stopId => `${runId}:${stopId}`);
    }));
    const cleared = new Set(responses.flatMap(response => response.status === "fulfilled" ? response.value : []));
    if (cleared.size) {
      setClearedHistoryIds(previous => new Set([...previous, ...cleared]));
      if (cleared.has(reviewId)) setReviewId(nextReview(cleared)?.resultId || "");
    }
    if (cleared.size !== entries.length) {
      const failure = responses.find(response => response.status === "rejected");
      throw new Error(failure?.reason?.message || "Some stops could not be cleared. Their completion or payroll history may have changed.");
    }
  };

  useEffect(() => {
    if (!runIds.length || !canPreview || !permissionsReady) return undefined;
    let cancelled = false;
    let timer;
    const remaining = new Set(runIds);
    const missing = new Set();
    const refresh = async () => {
      const ids = [...remaining];
      const responses = await Promise.allSettled(ids.map(runId => call(companyId, "status", { runId })));
      if (cancelled) return;
      const updates = {};
      let message = "";
      responses.forEach((response, index) => {
        const id = ids[index];
        if (response.status === "fulfilled") {
          updates[id] = response.value;
          if (!response.value.pending) remaining.delete(id);
        } else if (response.reason.code?.endsWith("/not-found")) {
          // A submitted request can fail before the server creates its run.
          updates[id] = { pending: false, items: [] };
          missing.add(id);
          remaining.delete(id);
        } else {
          message = response.reason.message || "Could not check payroll processing.";
        }
      });
      setStatusError(message);
      setRuns(previous => ({ ...previous, ...updates }));
      if (missing.size) storeRunIds(storageKey, readRunIds(storageKey).filter(id => !missing.has(id)));
      if (remaining.size) timer = setTimeout(refresh, message ? 4000 : 1800);
      else if (runIds.length > missing.size && (lastCompleted.current?.runIds !== runIds || lastCompleted.current.pollVersion !== pollVersion)) {
        lastCompleted.current = { runIds, pollVersion };
        onPayrollProcessed();
      }
    };
    refresh();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [companyId, runIds, canPreview, permissionsReady, pollVersion, storageKey, onPayrollProcessed]);

  const loadPreview = async () => {
    if (blocked || !validRange || !canPreview) return;
    setBusy("preview");
    setError("");
    try {
      const next = await call(companyId, "preview", { startDate, endDate, stops: taskSelection });
      setPreview({ ...next, scope, choicesKey });
      if (!current) {
        setTaskChoices({});
        setSelectedStops(new Set());
      }
    } catch (reason) {
      setError(reason.message || "Could not preview payroll.");
    } finally {
      setBusy("");
    }
  };

  const finish = async () => {
    if (cannotFinish) return;
    setBusy("finish");
    setError("");
    const submittedIds = [];
    const submittedRuns = {};
    let confirmedCount = 0;
    try {
      const count = selected.reduce((total, item) => total + item.selectedTaskIds.length, 0);
      const beforeReset = selected.filter(item => item.pay?.skippedHistoricalWork).length;
      const payrollNotice = beforeReset ? `Payroll will skip ${beforeReset} selected stop(s) because their completion dates fall within closed payroll history.` : "Payroll will be calculated.";
      const serviceNotice = selected.some(item => item.serviceSetupWarning) ? "Service setup warnings will be sent to the Notification Center." : "";
      const confirmed = await appConfirm({
        title: "Finish confirmed service stops?",
        message: [`Confirm that the work was performed on ${selected.length} selected stop(s) and ${count} selected task(s).`,
          payrollNotice, serviceNotice, "Customer emails are disabled for this run."].filter(Boolean).join(" "),
        confirmText: "Finish Confirmed Stops",
      });
      if (!confirmed) return;
      setSubmittedCount(0);
      for (const stops of finishBatches(selected, current.maxStops)) {
        const runId = uuidv4();
        submittedIds.push(runId);
        // Keep the ID if the connection drops after the server receives the batch.
        storeRunIds(storageKey, submittedIds);
        submittedRuns[runId] = await call(companyId, "finish", { runId, startDate, endDate, stops });
        confirmedCount += stops.length;
        setSubmittedCount(confirmedCount);
      }
    } catch (reason) {
      const message = reason.message || "Could not confirm these stops.";
      setError(submittedIds.length
        ? `The server confirmed ${confirmedCount} of ${selected.length} stops before submission stopped. Preview payroll again to see the remaining stops. ${message}`
        : message);
    } finally {
      if (submittedIds.length) {
        setRuns(submittedRuns);
        setRunIds(submittedIds);
        setPreview(null);
        setTaskChoices({});
        setSelectedStops(new Set());
      }
      setSubmittedCount(null);
      setBusy("");
    }
  };

  const retry = async (runId, stopId) => {
    if (blocked || !canFinish) return;
    setBusy(`retry-${stopId}`);
    setError("");
    try {
      const next = await call(companyId, "retry", { runId, stopId });
      setRuns(previous => ({ ...previous, [runId]: next }));
      setPollVersion(value => value + 1);
    } catch (reason) {
      setError(reason.message || "Could not retry payroll.");
    } finally {
      setBusy("");
    }
  };

  const toggleStop = stopId => {
    setSelectedStops(previous => {
      const next = new Set(previous);
      if (next.has(stopId)) next.delete(stopId);
      else next.add(stopId);
      return next;
    });
  };
  const toggleTask = (stopId, taskId) => {
    setTaskChoices(previous => {
      const ids = previous[stopId] || [];
      return { ...previous, [stopId]: ids.includes(taskId) ? ids.filter(id => id !== taskId) : [...ids, taskId] };
    });
  };

  return (
    <section className="space-y-4 rounded-lg border border-amber-200 bg-amber-50 p-4 shadow-sm" aria-labelledby="stop-payroll-heading">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="stop-payroll-heading" className="text-base font-bold text-slate-950">Finish Unfinished Stops and Generate Payroll</h2>
          <p className="mt-1 break-words text-sm font-semibold text-slate-800">Only the account {authorizedEmail} can see and use this tool.</p>
          <p className="mt-1 text-sm text-slate-700">Preview the pay for a service date range, then confirm the stops and tasks that were performed. Customer emails are disabled.</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="grid gap-1 text-xs font-semibold text-slate-800">
            Service start date
            <input type="date" value={startDate} onChange={event => onStartDateChange(event.target.value)} disabled={Boolean(busy)} className={buttonStyle} />
          </label>
          <label className="grid gap-1 text-xs font-semibold text-slate-800">
            Service end date
            <input type="date" value={endDate} onChange={event => onEndDateChange(event.target.value)} disabled={Boolean(busy)} className={buttonStyle} />
          </label>
          <button type="button" className={buttonStyle} onClick={loadPreview} disabled={Boolean(blocked || !canPreview || !validRange)}>
            {busy === "preview" ? "Calculating…" : current ? "Update Preview" : "Preview Payroll"}
          </button>
        </div>
      </div>
      {!permissionsReady && <p className="text-sm text-slate-700">Loading service stop permissions…</p>}
      {permissionsReady && !canPreview && <p className="text-sm text-slate-700">You need View Payroll and View Service Stops access to preview payroll.</p>}
      {permissionsReady && canPreview && !canFinish && <p className="text-sm text-slate-700">You need Edit Service Stops access to confirm stops or retry payroll.</p>}
      {error && <p className="rounded-md border border-red-200 bg-white p-2 text-sm text-red-800" role="alert">{error}</p>}
      {statusError && <p className="rounded-md border border-red-200 bg-white p-2 text-sm text-red-800" role="alert">{statusError}</p>}

      {current && (
        <div className="space-y-3">
          {current.items.length === 0 && <p className="text-sm text-slate-700">No eligible unfinished stops were found for these service dates.</p>}
          {current.items.length > 0 && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold text-slate-800">{selected.length} of {available.length} eligible stops selected</span>
                {selected.length > 0 && !needsUpdate && (
                  <span className="text-sm font-semibold text-slate-800">{money.format(totalPay(selected) / 100)} previewed for selection</span>
                )}
                {available.length > current.maxStops && (
                  <button type="button" className={buttonStyle} disabled={Boolean(blocked || !canFinish)} onClick={() => setSelectedStops(new Set(available.slice(0, current.maxStops).map(item => item.stopId)))}>
                    Select first {current.maxStops} stops
                  </button>
                )}
                <button type="button" className={buttonStyle} disabled={Boolean(blocked || !canFinish || !available.length)} onClick={() => setSelectedStops(new Set(available.map(item => item.stopId)))}>
                  Select all eligible stops
                </button>
                <button type="button" className={buttonStyle} onClick={finish} disabled={Boolean(cannotFinish)}>
                  {busy === "finish" ? "Confirming…" : "Finish Confirmed Stops"}
                </button>
                {submittedCount !== null && (
                  <span className="text-sm text-slate-700" role="status">{submittedCount} of {selected.length} stops submitted</span>
                )}
              </div>
              {needsUpdate && (
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-sm font-medium text-amber-900">Task selections changed. Update the preview before confirming.</p>
                  <button type="button" className={buttonStyle} disabled={Boolean(blocked || !canFinish)} onClick={() => setTaskChoices({})}>Clear task selections</button>
                </div>
              )}
              <ul className="max-h-[32rem] divide-y divide-amber-100 overflow-auto rounded-md border border-amber-200 bg-white">
                {current.items.map(item => (
                  <li key={item.stopId} className="space-y-2 p-3">
                    <label className="flex items-start gap-2">
                      <input type="checkbox" aria-label={`Confirm stop ${item.customerName || item.title}`} className="mt-1" checked={selectedStops.has(item.stopId) && !item.blockedReason}
                        onChange={() => toggleStop(item.stopId)} disabled={Boolean(blocked || !canFinish || item.blockedReason)} />
                      <StopLabel item={item} />
                    </label>
                    {item.blockedReason && <p className="text-sm text-amber-900">{item.blockedReason}</p>}
                    {item.serviceSetupWarning && <p className="text-sm text-amber-900">Service setup warning. {item.serviceSetupWarning} You can still confirm work that was performed.</p>}
                    <StopPay pay={item.pay} />
                    {item.offeredWork && <p className="text-sm text-slate-700">Accepted offer pay may depend on other work being finished.</p>}
                    {item.tasks.length > 0 && (
                      <details>
                        <summary className="cursor-pointer text-sm font-medium text-slate-700">Confirm tasks performed on this stop</summary>
                        {item.tasks.map(task => (
                          <label key={task.id} className="mt-2 flex items-start gap-2 text-sm text-slate-800">
                            <input type="checkbox" className="mt-1" checked={Boolean(currentChoices[item.stopId]?.includes(task.id))}
                              disabled={Boolean(blocked || !canFinish || task.reason || item.blockedReason)} onChange={() => toggleTask(item.stopId, task.id)} />
                            <span>{task.title}{task.technicianName && ` · ${task.technicianName}`}{task.reason && <span className="block text-amber-900">{task.reason}</span>}</span>
                          </label>
                        ))}
                      </details>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      {(pending || results.length > 0) && <div aria-label="Payroll Results" className="space-y-2">
        {live.error && <p role="alert" className="text-sm text-red-800">{live.error}</p>}
        {pending && (processing || !statusError) && <p className="text-sm text-slate-700" role="status">
          {processing ? "Payroll is processing confirmed stops. Results update automatically." : "Checking results for previously confirmed stops…"}
        </p>}
        {results.length > 0 && <div className="flex flex-wrap items-center gap-3">
          <p className="font-semibold text-slate-950" aria-live="polite">{reviewItems.length} {reviewItems.length === 1 ? "item needs" : "items need"} review</p>
          {reviewItems.length > 0 && <button type="button" className={buttonStyle} onClick={() => setReviewId(reviewItems[0].resultId)}>Review payroll issues</button>}
        </div>}
        {!pending && <details className="text-sm text-slate-700">
          <summary className="cursor-pointer">{money.format(totalPay(results) / 100)} recorded across {results.length} confirmed stop(s)</summary>
          <ul className="mt-2 divide-y divide-amber-100 rounded-md border border-amber-200 bg-white">
          {results.filter(item => !inReview(item)).map(item => (
            <li key={item.resultId} className="space-y-1 p-3">
              <StopLabel item={item} />
              <p className="text-sm font-semibold text-slate-800">{item.status === "noPay" && item.closedHistoryReviewCleared ? "Closed history review cleared" : statusLabel[item.status]} · {item.finishedTaskCount} confirmed task(s)</p>
              {item.serviceSetupWarning && <p className="text-sm text-amber-900">Service setup warning. {item.serviceSetupWarning}</p>}
              <StopPay pay={item.pay} noPayReason={item.noPayReason} />
            </li>
          ))}
          </ul>
        </details>}
      </div>}
      {selectedReview && canPreview && (
        <PayrollStopReviewDialog companyId={companyId} item={selectedReview} canEdit={Boolean(canFinish && canManagePay)}
          items={reviewItems} onSelect={setReviewId} onAdvance={advanceReview} onClose={() => setReviewId("")} onRecalculated={onPayrollProcessed}
          onClearHistory={permissionsReady && canManagePay && !otherAction ? clearClosedHistory : undefined}
          onRetry={canFinish && !otherAction ? () => retry(selectedReview.runId, selectedReview.stopId) : undefined}
          retrying={busy === `retry-${selectedReview.stopId}`} />
      )}
    </section>
  );
}
