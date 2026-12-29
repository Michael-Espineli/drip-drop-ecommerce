import { useContext, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import WorkspaceHeader from "../../../components/workspace/WorkspaceHeader";
import { Context } from "../../../context/AuthContext";
import useCompanyPermissions from "../../../hooks/useCompanyPermissions";
import { userFacingErrorMessage } from "../../../utils/permissionErrors";
import {
  emailReceiptButton, emailReceiptPrimary, emailReceiptRequest, receiptReviewPath, technicianAliasesPath,
} from "./emailReceiptApi";

const modes = [
  {
    value: "reviewAll",
    title: "Require verification for every invoice",
    description: "Every emailed Alpha Water invoice goes to Receipt Reconciliation for someone to review and save.",
  },
  {
    value: "autoSave",
    title: "Automatically save verified invoices",
    description: "Save and notify the company when the technician matches a full name or a saved alias, the vendor items and totals check out, and there are no returns.",
  },
];

function ReconciliationOptions({ companyId, mayManageAliases }) {
  const [savedMode, setSavedMode] = useState("");
  const [mode, setMode] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let current = true;
    async function load() {
      try {
        const settings = await emailReceiptRequest(companyId, "getReconciliationSettings");
        if (!current) return;
        setMode(settings.mode);
        setSavedMode(settings.mode);
      } catch (problem) {
        if (current) setError(userFacingErrorMessage(problem, "Could not load receipt reconciliation settings."));
      } finally {
        if (current) setLoading(false);
      }
    }
    load();
    return () => { current = false; };
  }, [companyId]);

  async function save(event) {
    event.preventDefault();
    setSaving(true);
    setNotice("");
    setError("");
    try {
      const settings = await emailReceiptRequest(companyId, "setReconciliationSettings", { mode });
      setMode(settings.mode);
      setSavedMode(settings.mode);
      setNotice("Receipt reconciliation settings saved.");
    } catch (problem) {
      setError(userFacingErrorMessage(problem, "Could not save receipt reconciliation settings."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4 bg-slate-50 p-4 text-slate-900 sm:p-6">
      <WorkspaceHeader title="Receipt Reconciliation Settings"
        backLink={{ to: "/company/settings", label: "Settings" }}
        actions={<>
          <Link className={emailReceiptButton} to={receiptReviewPath}>Receipt Reconciliation</Link>
          {mayManageAliases && <Link className={emailReceiptButton} to={technicianAliasesPath}>Manage Technician Aliases</Link>}
        </>} />
      {loading && <p role="status" className="text-sm text-slate-600">Loading receipt reconciliation settings…</p>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {notice && <p role="status" className="text-sm text-emerald-800">{notice}</p>}
      {savedMode && <form onSubmit={save} className="space-y-4 rounded-lg border border-slate-200 bg-white p-5">
        <fieldset disabled={saving} className="space-y-3">
          <legend className="mb-3 font-semibold">Emailed Alpha Water invoices</legend>
          {modes.map(({ value, title, description }) => (
            <label key={value} className="flex cursor-pointer items-start gap-3 rounded-md border border-slate-200 p-3">
              <input type="radio" name="reconciliation-mode" value={value} checked={mode === value}
                className="mt-1" onChange={() => { setMode(value); setNotice(""); }} />
              <span>
                <span className="block text-sm font-medium">{title}</span>
                <span className="block text-sm text-slate-600">{description}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <p className="text-sm text-slate-600">
          Returns, credits, and uncertain invoices always require verification. Changes apply to new emails.
        </p>
        <button type="submit" className={emailReceiptPrimary} disabled={saving || mode === savedMode}>
          {saving ? "Saving…" : "Save settings"}
        </button>
      </form>}
    </div>
  );
}

export default function ReceiptReconciliationSettings() {
  const { recentlySelectedCompany, emailWorkflowFlags } = useContext(Context);
  const { can, permissionsReady } = useCompanyPermissions();
  if (!permissionsReady) return <p role="status" className="p-6">Loading receipt access…</p>;
  if (!recentlySelectedCompany || emailWorkflowFlags?.alphaReceipts !== true || !can("100") || !can("900")) {
    return <p className="p-6">Receipt Reconciliation Settings are unavailable.{" "}
      <Link className="underline" to="/company/settings">Back to Settings</Link>
    </p>;
  }
  return <ReconciliationOptions key={recentlySelectedCompany} companyId={recentlySelectedCompany} mayManageAliases={can("104")} />;
}
