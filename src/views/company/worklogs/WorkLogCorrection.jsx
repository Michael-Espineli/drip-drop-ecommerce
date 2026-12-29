import React, { useEffect, useRef, useState } from "react";
import { userFacingErrorMessage } from "../../../utils/permissionErrors";
import { technicianWorkflow } from "../../../utils/technicianWorkflow";

const types = ["Working", "On Break", "On Lunch"];
const field = "block w-full rounded border border-slate-300 bg-white px-2 py-1";
const button = "rounded border border-slate-300 px-3 py-1 font-medium disabled:opacity-50";
const localInput = date => new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
const format = millis => millis ? new Date(millis).toLocaleString() : "Open";

export default function WorkLogCorrection({ companyId, log, canReview }) {
  const startDate = log.startTime.toDate?.() || new Date(log.startTime);
  const endDate = log.endTime?.toDate?.() || (log.endTime ? new Date(log.endTime) : null);
  const [start, setStart] = useState(() => localInput(startDate));
  const [end, setEnd] = useState(() => endDate ? localInput(endDate) : "");
  const [type, setType] = useState(log.type);
  const [reason, setReason] = useState("");
  const [decisionReason, setDecisionReason] = useState("");
  const [correction, setCorrection] = useState(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const requestId = useRef(null);

  useEffect(() => {
    let mounted = true;
    technicianWorkflow("manageCompanyPayroll", { companyId, logId: log.id, action: "getTimeCorrection" })
      .then(result => { if (mounted) setCorrection(result.correction); })
      .catch(err => { if (mounted) setError(userFacingErrorMessage(err, "Could not load this time correction.")); });
    return () => { mounted = false; };
  }, [companyId, log.id, log.lastPayrollTimeCorrectionId, log.pendingPayrollTimeCorrectionId]);

  const act = async (action, payload) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await technicianWorkflow("manageCompanyPayroll", { companyId, logId: log.id, action, ...payload });
      if (result.checked) setNotice("Shift earnings rechecked. Refresh the payroll period to see the result.");
      else setCorrection(result.correction);
      requestId.current = null;
    } catch (err) {
      setError(userFacingErrorMessage(err, "Could not update this time correction."));
    } finally {
      setBusy(false);
    }
  };

  return <div className="space-y-2 rounded border border-slate-200 bg-slate-50 p-3 text-sm">
    {error && <p role="alert" className="text-red-700">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {correction === undefined && !error && <p role="status">Loading correction…</p>}
    {correction && <div className="space-y-1">
      <p className="font-semibold">{{ pending: "Awaiting payroll review", approved: "Approved", rejected: "Rejected" }[correction.status]}</p>
      <p>Original · {format(correction.original.startMillis)} to {format(correction.original.endMillis)} · {correction.original.type}</p>
      <p>Requested · {format(correction.proposed.startMillis)} to {format(correction.proposed.endMillis)} · {correction.proposed.type}</p>
      <p>{correction.reason}</p>
      {correction.decisionReason && <p>Review reason · {correction.decisionReason}</p>}
    </div>}
    {correction?.status === "pending" && canReview && <div className="space-y-2">
      <label>Review reason<input className={field} value={decisionReason} onChange={event => setDecisionReason(event.target.value)} maxLength={500} /></label>
      <div className="flex gap-2">{["approved", "rejected"].map(decision => <button key={decision} className={button} type="button"
        disabled={busy || !decisionReason.trim()} onClick={() => act("reviewTimeCorrection", { requestId: correction.id, decision, reason: decisionReason })}>
        {decision === "approved" ? "Approve correction" : "Reject correction"}
      </button>)}</div>
    </div>}
    {correction !== undefined && correction?.status !== "pending" && <form className="space-y-2" onSubmit={event => {
      event.preventDefault();
      requestId.current ??= crypto.randomUUID();
      act("requestTimeCorrection", {
        requestId: requestId.current, reason: reason.trim(), type,
        startMillis: start === localInput(startDate) ? startDate.getTime() : new Date(start).getTime(),
        endMillis: endDate && end === localInput(endDate) ? endDate.getTime() : new Date(end).getTime(),
      });
    }}>
      <p>Enter punches in your device time zone. Changing a shared punch also moves the adjacent entry’s boundary.</p>
      <div className="grid gap-2 sm:grid-cols-3">
        <label>Start<input className={field} type="datetime-local" step="1" value={start} onChange={event => setStart(event.target.value)} required /></label>
        <label>End<input className={field} type="datetime-local" step="1" value={end} onChange={event => setEnd(event.target.value)} required /></label>
        <label>Entry type<select className={field} value={type} onChange={event => setType(event.target.value)} disabled={log.current}>
          {types.map(value => <option key={value}>{value}</option>)}
        </select></label>
      </div>
      <label>Reason<input className={field} value={reason} onChange={event => setReason(event.target.value)} maxLength={500} required /></label>
      <button className={button} type="submit" disabled={busy || !reason.trim()}>Submit time correction</button>
    </form>}
    {canReview && !log.current && correction?.status !== "pending" && <button className={button} type="button"
      disabled={busy} onClick={() => act("recheckShiftEarnings", {})}>Recheck shift earnings</button>}
  </div>;
}
