import { userFacingErrorMessage } from '../../../utils/permissionErrors';
import React, { useEffect, useId, useRef, useState } from "react";
import { Dialog, DialogPanel, DialogTitle } from "@headlessui/react";
import { collection, getDocs } from "firebase/firestore";
import { v4 as uuidv4 } from "uuid";
import { db } from "../../../utils/config";
import useCompanyPermissions from "../../../hooks/useCompanyPermissions";
import { technicianWorkflow } from "../../../utils/technicianWorkflow";
import {
  emptyWorkTypeForm,
  rateTypeOptions,
  resolveStopPayCategories,
  stackBehaviorOptions,
  workCategoryOptions,
} from "../../../utils/payroll/payTypeSetup";

const optionLabel = (value) => value.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/\b\w/g, (letter) => letter.toUpperCase());
const inputClassName = "mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900";

export default function CreatePayrollPayItemDialog({ companyId, initialName = "", selectOnCreate = false, onClose, onCreated }) {
  const { requirePermission } = useCompanyPermissions();
  const titleId = useId();
  const [form, setForm] = useState(() => ({ ...emptyWorkTypeForm(), name: initialName, amount: "" }));
  const [buckets, setBuckets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const mountedRef = useRef(false);
  const requestRef = useRef(null);

  useEffect(() => {
    let canceled = false;
    mountedRef.current = true;
    getDocs(collection(db, "companies", companyId, "companyStopPayBuckets")).then((snapshot) => {
      if (canceled) return;
      const options = resolveStopPayCategories(snapshot.docs.map((row) => ({ ...row.data(), id: row.id })));
      setBuckets(options);
      setForm((current) => {
        const bucket = options.find((option) => option.id === current.stopPayCategoryId) || options[0];
        return bucket ? { ...current, stopPayCategoryId: bucket.id, category: bucket.defaultWorkCategory, defaultRateType: bucket.defaultRateType } : current;
      });
    }).catch(() => {
      if (!canceled) setLoadError("Could not load payroll setup. Close this popup and try again.");
    }).finally(() => { if (!canceled) setLoading(false); });
    return () => { canceled = true; mountedRef.current = false; };
  }, [companyId]);

  const updateField = (field, value) => {
    setError("");
    setForm((current) => ({ ...current, [field]: value }));
  };

  const save = async (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (savingRef.current || loading || loadError || !companyId || !requirePermission("424", "create pay types and rates")) return;
    const name = form.name.trim();
    if (!name) return setError("Add a pay type name.");
    const bucket = buckets.find((option) => option.id === form.stopPayCategoryId);
    if (!bucket) return setError("Select a stop bucket.");
    const amountCents = Math.round(Number(form.amount) * 100);
    if (!form.amount.trim() || Number(form.amount) < 0 || !Number.isSafeInteger(amountCents)) {
      return setError("Enter a non-negative pay amount.");
    }
    const quickAdd = {
      name, bucketId: bucket.id, category: form.category, rateType: form.defaultRateType,
      stackBehavior: form.defaultStackBehavior, amountCents,
    };
    const signature = JSON.stringify(quickAdd);
    if (requestRef.current?.signature !== signature) requestRef.current = { signature, id: uuidv4() };

    savingRef.current = true;
    setSaving(true);
    setError("");
    try {
      const { payType } = await technicianWorkflow("manageTechnicianRates", {
        companyId, requestId: requestRef.current.id, quickAdd,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      if (!payType?.id) throw new Error("Could not confirm that the pay type was created. Try again.");
      if (mountedRef.current) onCreated(payType);
    } catch (err) {
      if (mountedRef.current) setError(userFacingErrorMessage(err, err.message || "Could not create the pay type and rates. Try again."));
    } finally {
      savingRef.current = false;
      if (mountedRef.current) setSaving(false);
    }
  };

  return (
    <Dialog open onClose={() => !saving && onClose()} className="relative z-[60]">
      <div className="fixed inset-0 bg-slate-950/50" aria-hidden="true" />
      <div className="fixed inset-0 flex items-center justify-center overflow-y-auto p-4">
        <DialogPanel className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-lg bg-white p-5 shadow-2xl">
          <form onSubmit={save} aria-labelledby={titleId}>
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4">
              <div>
                <DialogTitle id={titleId} className="text-lg font-bold text-slate-950">Quick Add Pay Type &amp; Rates</DialogTitle>
                <p className="mt-1 text-sm text-slate-500">Set the starting rate for all active company users and Base Technician Defaults, effective today.</p>
              </div>
              <button type="button" onClick={onClose} disabled={saving} className="rounded-md px-2 py-1 text-sm font-semibold text-slate-600 disabled:opacity-50">Close</button>
            </div>
            <fieldset disabled={loading || saving || Boolean(loadError)} className="mt-4 grid gap-4 sm:grid-cols-2">
              <label className="text-sm font-semibold text-slate-700 sm:col-span-2">
                Name
                <input value={form.name} onChange={(event) => updateField("name", event.target.value)} className={inputClassName} placeholder="Filter cleaning" maxLength={200} autoFocus required />
              </label>
              <label className="text-sm font-semibold text-slate-700">
                Stop bucket
                <select value={form.stopPayCategoryId} onChange={(event) => {
                  const bucket = buckets.find((option) => option.id === event.target.value);
                  setForm((current) => ({ ...current, stopPayCategoryId: bucket.id, category: bucket.defaultWorkCategory, defaultRateType: bucket.defaultRateType, iconName: "" }));
                  setError("");
                }} className={inputClassName}>
                  {buckets.map((bucket) => <option key={bucket.id} value={bucket.id}>{bucket.label}</option>)}
                </select>
              </label>
              <label className="text-sm font-semibold text-slate-700">
                Pay category
                <select value={form.category} onChange={(event) => updateField("category", event.target.value)} className={inputClassName}>
                  {workCategoryOptions.map((value) => <option key={value} value={value}>{optionLabel(value)}</option>)}
                </select>
              </label>
              <label className="text-sm font-semibold text-slate-700">
                Rate type
                <select value={form.defaultRateType} onChange={(event) => updateField("defaultRateType", event.target.value)} className={inputClassName}>
                  {rateTypeOptions.map((value) => <option key={value} value={value}>{optionLabel(value)}</option>)}
                </select>
              </label>
              <label className="text-sm font-semibold text-slate-700">
                Stack
                <select value={form.defaultStackBehavior} onChange={(event) => updateField("defaultStackBehavior", event.target.value)} className={inputClassName}>
                  {stackBehaviorOptions.map((value) => <option key={value} value={value}>{optionLabel(value)}</option>)}
                </select>
              </label>
              <label className="text-sm font-semibold text-slate-700 sm:col-span-2">
                {form.defaultRateType === "percentage" ? "Pay amount (%)" : "Pay amount ($)"}
                <input type="number" min="0" step="0.01" inputMode="decimal" value={form.amount} onChange={(event) => updateField("amount", event.target.value)} className={inputClassName} placeholder="0.00" required />
              </label>
            </fieldset>
            {loading && <p role="status" className="mt-3 text-sm text-slate-500">Loading payroll setup...</p>}
            {(loadError || error) && <p role="alert" className="mt-3 rounded-md bg-red-50 p-3 text-sm text-red-700">{loadError || error}</p>}
            <div className="mt-5 flex justify-end gap-2 border-t border-slate-200 pt-4">
              <button type="button" onClick={onClose} disabled={saving} className="rounded-md border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 disabled:opacity-50">Cancel</button>
              <button type="submit" disabled={loading || saving || Boolean(loadError) || !form.name.trim() || !form.amount.trim()} className="rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50">
                {saving ? "Creating..." : selectOnCreate ? "Create & select" : "Create pay type and rates"}
              </button>
            </div>
          </form>
        </DialogPanel>
      </div>
    </Dialog>
  );
}
