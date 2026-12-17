import { useEffect, useState } from "react";
import { httpsCallable } from "firebase/functions";
import { functions } from "../../../utils/config";
import { userFacingErrorMessage } from "../../../utils/permissionErrors";

export default function EmailQuickBooksEstimate({ companyId, jobId, planId, label, number = "", approval, canApplyApproval }) {
  const [value, setValue] = useState(number);
  const [saved, setSaved] = useState({ number, approval });
  const [source, setSource] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    setValue(number);
  }, [number]);
  useEffect(() => { setSource(null); }, [number, approval?.sourceId]);
  useEffect(() => {
    setSaved({ number, approval });
  }, [number, approval]);

  async function submit(action) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const { data } = await httpsCallable(functions, "manageEmailQuickBooksEstimate")({
        companyId, jobId, ...(planId && { planId }), action, number: value,
      });
      if (action === "source") setSource(data);
      else if (action === "applyApproval") setNotice(data.updated ? "Approval applied to the job." : "The job already reflects this approval or has moved to a later status.");
      else {
        setSaved(data);
        setValue(data.number);
        setSource(null);
        setNotice(data.number ? "Email estimate number saved." : "Email estimate number cleared.");
      }
    } catch (problem) {
      setError(userFacingErrorMessage(problem, "Could not update the email estimate."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label={label} className="rounded-lg border border-slate-200 bg-white p-4">
      <form onSubmit={(event) => { event.preventDefault(); submit("saveNumber"); }} className="flex flex-wrap items-end gap-3">
        <label className="flex w-full max-w-sm flex-col gap-1 text-sm font-semibold text-slate-800">
          {label}
          <input value={value} maxLength={61} onChange={(event) => setValue(event.target.value)}
            className="rounded-md border border-slate-300 px-3 py-2 font-normal"
            placeholder="Enter estimate number" />
        </label>
        <button type="submit" disabled={busy || value.trim() === saved.number}
          className="rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
          Save number
        </button>
      </form>
      {saved.number && (
        <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
          {saved.approval ? (
            <>
              <p className="font-semibold text-emerald-800">Accepted via QuickBooks email · {saved.approval.approvedOn}</p>
              <button type="button" disabled={busy} className="font-semibold text-blue-700 underline"
                onClick={() => source ? setSource(null) : submit("source")}>
                {source ? "Hide source email" : "View source email"}
              </button>
              {canApplyApproval && <button type="button" disabled={busy} className="font-semibold text-blue-700 underline"
                onClick={() => submit("applyApproval")}>
                Apply approval to job
              </button>}
            </>
          ) : <p className="text-slate-600">Waiting for the QuickBooks approval email.</p>}
        </div>
      )}
      {source && (
        <div className="mt-3 rounded-md border border-slate-200 bg-slate-50 p-3">
          <p className="text-sm font-semibold">{source.subject}</p>
          <p className="text-xs text-slate-600">{source.from}</p>
          <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words text-xs">{source.body}</pre>
        </div>
      )}
      {notice && <p role="status" className="mt-2 text-sm text-slate-600">{notice}</p>}
      {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
    </section>
  );
}
