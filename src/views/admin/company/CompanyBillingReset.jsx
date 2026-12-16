import React, { useRef, useState } from "react";
import { Dialog, DialogPanel, DialogTitle } from "@headlessui/react";
import { httpsCallable } from "firebase/functions";
import toast from "react-hot-toast";
import { functions } from "../../../utils/config";
import { userFacingErrorMessage } from "../../../utils/permissionErrors";

const options = {
  all: {
    label: "Reset all billing",
    description: "Combines labor history, customer billing, and payroll settings.",
  },
  laborHistory: {
    label: "Reset labor history",
    description: "Deletes payroll line items, pay statements, and saved payroll runs.",
  },
  customerBilling: {
    label: "Reset customer billing",
    description: "Deletes customer invoices, payments, recurring billing plans, and saved billing profiles in DripDrop. Turns off automatic billing.",
  },
  payrollSettings: {
    label: "Reset payroll settings",
    description: "Restores default payroll rules and pay types. Clears custom rates, pay types, and payroll schedules.",
  },
};

const newRequestId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
const disabledStyles = "disabled:cursor-not-allowed disabled:opacity-50";

export default function CompanyBillingReset({ companyId, companyName, onComplete }) {
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState("");
  const [period, setPeriod] = useState("all");
  const [throughDate, setThroughDate] = useState("");
  const [timeZone, setTimeZone] = useState("");
  const [today, setToday] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [pending, setPending] = useState(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const confirmationText = `RESET ${companyId}`;
  const selectedScope = pending?.scope || scope;
  const canChooseDate = selectedScope && selectedScope !== "payrollSettings";
  const isDated = canChooseDate && (pending ? Boolean(pending.throughDate) : period === "date");
  const selectedDate = pending ? pending.throughDate || "" : throughDate;
  const validDate = selectedDate && (!today || selectedDate <= today);
  const canConfirm = selectedScope && (!isDated || validDate) &&
    confirmation === confirmationText;

  async function openDialog() {
    if (inFlight.current) return;
    inFlight.current = true;
    setOpen(true);
    setScope("");
    setPeriod("all");
    setThroughDate("");
    setTimeZone("");
    setToday("");
    setConfirmation("");
    setProgress("Checking for an unfinished reset…");
    setError("");
    setBusy(true);
    try {
      const { data } = await httpsCallable(functions, "resetCompanyBilling")({ action: "status", companyId });
      setPending(data.active);
      setTimeZone(data.active?.timeZone || data.timeZone || "");
      setToday(data.today || "");
    } catch (requestError) {
      setError(userFacingErrorMessage(requestError, requestError.message));
    } finally {
      inFlight.current = false;
      setProgress("");
      setBusy(false);
    }
  }

  function closeDialog() {
    if (!inFlight.current) setOpen(false);
  }

  async function resetBilling(event) {
    event.preventDefault();
    if (inFlight.current || !canConfirm) return;
    const request = pending || { requestId: newRequestId(), scope: selectedScope, ...(isDated ? { throughDate: selectedDate } : {}) };
    const reset = httpsCallable(functions, "resetCompanyBilling");
    inFlight.current = true;
    setPending(request);
    setBusy(true);
    setProgress("Starting reset…");
    setError("");
    try {
      while (true) {
        const { data } = await reset({
          action: request.throughDate ? "resetThroughDate" : "reset", companyId,
          scope: request.scope, confirmation, requestId: request.requestId,
          ...(request.throughDate ? { throughDate: request.throughDate } : {}),
        });
        if (data.status === "complete") {
          toast.success("Billing reset complete.");
          setPending(null);
          setOpen(false);
          onComplete?.();
          break;
        }
        if (data.message) {
          if (data.status === "blocked") {
            setPending(null);
            setConfirmation("");
          }
          setError(data.message);
          break;
        }
        if (!["checking", "deleting"].includes(data.status)) throw new Error("The reset returned an unexpected status. Retry to check its progress.");
        setProgress(data.status === "checking" ? "Checking payment activity…" : `Reset in progress. ${data.deletedCount} records deleted.`);
      }
    } catch (requestError) {
      if (requestError.code === "functions/invalid-argument") {
        setPending(null);
        setConfirmation("");
      }
      setError(userFacingErrorMessage(requestError, requestError.message || "Reset interrupted. Retry to continue."));
    } finally {
      inFlight.current = false;
      setProgress("");
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className="w-full rounded-lg border border-red-400/35 bg-red-950/30 px-4 py-2 text-sm font-semibold text-red-200 hover:bg-red-950/60"
        onClick={openDialog}
      >
        Billing reset
      </button>
      <Dialog open={open} onClose={closeDialog} className="relative z-[70]">
        <div className="fixed inset-0 bg-slate-950/75" aria-hidden="true" />
        <div className="fixed inset-0 overflow-y-auto">
          <div className="flex min-h-full items-center justify-center p-4">
            <DialogPanel className="w-full max-w-lg rounded-xl border border-slate-700 bg-slate-950 p-5 text-slate-100 shadow-2xl sm:p-6">
              <DialogTitle className="text-xl font-bold">Reset billing for {companyName || companyId}</DialogTitle>
              <p className="mt-2 text-sm text-slate-300">Deletion is permanent. Review the scope before confirming.</p>
              <form className="mt-4 space-y-4" onSubmit={resetBilling}>
                <fieldset className="space-y-2" disabled={busy || Boolean(pending)}>
                  <legend className="sr-only">Choose what to reset</legend>
                  {Object.entries(options).map(([value, option]) => (
                    <label key={value} className="flex items-start gap-3 rounded-lg border border-slate-800 bg-slate-900/60 p-3">
                      <input
                        type="radio"
                        name="billing-reset-scope"
                        value={value}
                        checked={selectedScope === value}
                        onChange={() => { setScope(value); setConfirmation(""); setError(""); }}
                        className="mt-1 h-4 w-4 shrink-0 accent-red-400"
                      />
                      <span>
                        <span className="block text-sm font-semibold">{option.label}</span>
                        <span className="block text-sm text-slate-400">{option.description}</span>
                      </span>
                    </label>
                  ))}
                </fieldset>
                {canChooseDate && (
                  <fieldset className="space-y-2" disabled={busy || Boolean(pending)}>
                    <legend className="sr-only">Reset period</legend>
                    <label className="block text-sm text-slate-300">
                      Reset period
                      <select
                        value={isDated ? "date" : "all"}
                        onChange={event => { setPeriod(event.target.value); setConfirmation(""); setError(""); }}
                        className="mt-1 w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100"
                      >
                        <option value="all">All dates</option>
                        <option value="date">Through a date</option>
                      </select>
                    </label>
                    {isDated && (
                      <label className="block text-sm text-slate-300">
                        Through date
                        <input type="date" required value={selectedDate} max={today || undefined}
                          onChange={event => { setThroughDate(event.target.value); setConfirmation(""); setError(""); }}
                          className="mt-1 w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100 [color-scheme:dark]"
                        />
                      </label>
                    )}
                  </fieldset>
                )}
                {isDated && (
                  <div className="space-y-1 text-sm text-slate-300">
                    <p>Clears history up to and including the selected date in {timeZone || "the company's time zone"}.</p>
                    {["all", "customerBilling"].includes(selectedScope) && (
                      <p>The cutoff must keep invoices and their payments together. Billing plans and saved payment profiles stay in place.</p>
                    )}
                    {selectedScope === "all" && <p>Payroll settings return to defaults for the whole company.</p>}
                  </div>
                )}
                {["all", "customerBilling"].includes(selectedScope) && (
                  <p className="text-sm text-slate-300">Resolve open Stripe activity before resetting. Stripe transactions and your company’s DripDrop subscription are outside this reset.</p>
                )}
                {pending && !busy && <p className="text-sm text-slate-300">This request can be resumed.</p>}
                {selectedScope && (
                  <label className="block text-sm text-slate-300">
                    Type <strong className="break-all text-slate-100">{confirmationText}</strong> to confirm.
                    <input
                      type="text"
                      value={confirmation}
                      onChange={event => setConfirmation(event.target.value)}
                      autoComplete="off"
                      spellCheck={false}
                      disabled={busy}
                      className="mt-2 w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100"
                    />
                  </label>
                )}
                {progress && <p role="status" className="text-sm text-slate-300">{progress}</p>}
                {error && <p role="alert" className="break-words text-sm text-red-300">{error}</p>}
                <div className="flex flex-wrap justify-end gap-2">
                  <button type="button" onClick={closeDialog} disabled={busy}
                    className={`rounded-md border border-slate-700 px-4 py-2 text-sm font-semibold ${disabledStyles}`}>
                    {pending ? "Close" : "Cancel"}
                  </button>
                  <button type="submit" disabled={busy || !canConfirm}
                    className={`rounded-md bg-red-700 px-4 py-2 text-sm font-semibold text-white hover:bg-red-600 ${disabledStyles}`}>
                    {pending ? "Resume reset" : "Confirm reset"}
                  </button>
                </div>
              </form>
            </DialogPanel>
          </div>
        </div>
      </Dialog>
    </>
  );
}
