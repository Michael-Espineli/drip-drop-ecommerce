import { useCallback, useContext, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Context } from "../../../context/AuthContext";
import WorkspaceHeader from "../../../components/workspace/WorkspaceHeader";
import useCompanyPermissions from "../../../hooks/useCompanyPermissions";
import { userFacingErrorMessage } from "../../../utils/permissionErrors";
import { customAlphaCompanyId, emailReceiptButton, emailReceiptInput, emailReceiptPrimary, emailReceiptRequest, receiptReviewPath, sourceDate } from "./emailReceiptApi";

function TechnicianOptions({ users }) {
  return (
    <>
      <option value="">Select active technician</option>
      {users.map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}
    </>
  );
}

function AliasRow({ alias, users, onChange, busy, companyId }) {
  const [userId, setUserId] = useState(alias.userId);
  const [usage, setUsage] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { setUserId(alias.userId); }, [alias.userId]);

  async function loadUsage(next = "") {
    setLoading(true);
    setError("");
    try {
      const payload = await emailReceiptRequest(companyId, "aliasUsage", { spelling: alias.spelling, cursor: next });
      setUsage((previous) => ({
        receipts: next ? [...previous.receipts, ...payload.receipts] : payload.receipts,
        cursor: payload.cursor,
      }));
    } catch (problem) {
      setError(userFacingErrorMessage(problem, "Could not find receipts that used this alias."));
    } finally {
      setLoading(false);
    }
  }

  const inactive = !users.some((user) => user.id === alias.userId);

  return (
    <div className="space-y-2 rounded-md border border-slate-200 bg-white px-4 py-3">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-32 flex-1">
          <h2 className="font-semibold">{alias.spelling}</h2>
          {alias.active === false && <p className="text-xs font-semibold text-slate-600">Disabled</p>}
          <p className="text-xs text-slate-600">{alias.updatedBy}{sourceDate(alias.updatedAt) && " · " + sourceDate(alias.updatedAt)}</p>
        </div>
        <label className="space-y-1 text-sm font-medium">
          <span>Technician</span>
          <select className={emailReceiptInput} value={userId} disabled={busy} onChange={(event) => setUserId(event.target.value)}>
            {inactive && <option value={alias.userId}>Inactive technician</option>}
            <TechnicianOptions users={users} />
          </select>
        </label>
        <button type="button" className={emailReceiptButton} disabled={busy || !userId || (alias.active !== false && userId === alias.userId) || (inactive && userId === alias.userId)}
          onClick={() => onChange({ spelling: alias.spelling, userId })}>{alias.active === false ? "Enable alias" : "Save correction"}</button>
        {alias.active !== false && <button type="button" className={emailReceiptButton} disabled={busy}
          onClick={() => onChange({ spelling: alias.spelling, remove: true })}>Disable alias</button>}
        <button type="button" className={emailReceiptButton} disabled={loading}
          onClick={() => usage ? setUsage(null) : loadUsage()}>{usage ? "Hide receipts" : "View affected receipts"}</button>
      </div>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {usage && (
        <div className="space-y-2 rounded-md bg-slate-50 p-3 text-sm">
          {usage.receipts.length ? (
            <ul className="space-y-1">
              {usage.receipts.map((receipt) => <li key={receipt.id}>
                <Link to={"/company/receipts/detail/" + receipt.id} className="font-medium text-blue-800 underline">{receipt.number}</Link>
                {receipt.technician && " · " + receipt.technician}
              </li>)}
            </ul>
          ) : <p>No saved receipts used this alias.</p>}
          {usage.cursor && <button type="button" className={emailReceiptButton} disabled={loading} onClick={() => loadUsage(usage.cursor)}>More receipts</button>}
        </div>
      )}
    </div>
  );
}

function AliasSettings({ companyId, emailEnabled }) {
  const [records, setRecords] = useState([]);
  const [users, setUsers] = useState([]);
  const [cursor, setCursor] = useState("");
  const [spelling, setSpelling] = useState("");
  const [userId, setUserId] = useState("");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const get = useCallback(async (next = "") => {
    const result = await emailReceiptRequest(companyId, "aliases", { cursor: next });
    setRecords((previous) => next ? [...previous, ...result.aliases] : result.aliases);
    setUsers(result.users);
    setCursor(result.cursor);
  }, [companyId]);

  const load = useCallback(async (next = "") => {
    setBusy(true);
    setError("");
    try {
      await get(next);
    } catch (problem) {
      setError(userFacingErrorMessage(problem, "Could not load technician aliases."));
    } finally {
      setBusy(false);
    }
  }, [get]);

  useEffect(() => { load(); }, [load]);

  async function changeAlias(payload, clearFields = false) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await emailReceiptRequest(companyId, "setAlias", payload);
      if (clearFields) {
        setSpelling("");
        setUserId("");
      }
      await get();
      setNotice(payload.remove ? "Alias disabled. Open drafts will be checked again when reviewed." : "Alias saved.");
    } catch (problem) {
      setError(userFacingErrorMessage(problem, "Could not update this technician alias."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4 bg-slate-50 p-4 text-slate-900 sm:p-6">
      <WorkspaceHeader title="Technician Aliases" backLink={emailEnabled
        ? { to: receiptReviewPath, label: "Receipt Reconciliation" }
        : { to: "/company/receipts", label: "Receipts" }}
        description="Review the Alpha Water spellings that Drip Drop uses to match your technicians." />
      {notice && <p role="status" className="text-sm text-slate-700">{notice}</p>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <form className="flex flex-wrap items-end gap-3 rounded-md border border-slate-200 bg-white p-4"
        onSubmit={(event) => { event.preventDefault(); changeAlias({ spelling, userId, create: true }, true); }}>
        <label className="space-y-1 text-sm font-medium">
          <span>Spelling on receipt</span>
          <input className={emailReceiptInput} value={spelling} maxLength={100} required onChange={(event) => setSpelling(event.target.value)} />
        </label>
        <label className="space-y-1 text-sm font-medium">
          <span>Technician for new alias</span>
          <select className={emailReceiptInput} value={userId} required onChange={(event) => setUserId(event.target.value)}>
            <TechnicianOptions users={users} />
          </select>
        </label>
        <button type="submit" className={emailReceiptPrimary} disabled={busy}>Add alias</button>
      </form>
      {!busy && !error && !records.length && <p className="text-sm text-slate-600">No saved technician aliases.</p>}
      {records.map((alias) => <AliasRow key={alias.id} alias={alias} users={users} onChange={changeAlias} busy={busy} companyId={companyId} />)}
      {cursor && <button type="button" className={emailReceiptButton} disabled={busy} onClick={() => load(cursor)}>Load more aliases</button>}
    </div>
  );
}

export default function ReceiptTechnicianAliases() {
  const { recentlySelectedCompany, emailWorkflowFlags } = useContext(Context);
  const { can, permissionsReady } = useCompanyPermissions();
  if (!permissionsReady) return <p role="status" className="p-6">Loading receipt access…</p>;
  const emailEnabled = emailWorkflowFlags?.alphaReceipts === true;
  if ((!emailEnabled && recentlySelectedCompany !== customAlphaCompanyId) || !recentlySelectedCompany || !can("100") || !can("104")) {
    return <p className="p-6">Technician Aliases is unavailable. <Link className="underline" to="/company/receipts">Back to Receipts</Link></p>;
  }
  return <AliasSettings key={recentlySelectedCompany} companyId={recentlySelectedCompany} emailEnabled={emailEnabled} />;
}
