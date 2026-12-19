import React, { useState } from "react";
import { doc, updateDoc } from "firebase/firestore";
import { Link } from "react-router-dom";
import { db } from "../../../utils/config";

const buttonClass = "rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-semibold disabled:opacity-50";
const linkClass = "text-sm font-semibold text-blue-700 underline";

export function quickBooksEstimateUrl(value) {
    const input = typeof value === "string" ? value.trim() : "";
    if (!input || input.length > 2048) return "";
    try {
        const url = new URL(input);
        if (url.protocol !== "https:" || url.username || url.password || url.port) return "";
        const allowedHosts = ["qbo.intuit.com", "quickbooks.intuit.com", "connect.intuit.com"];
        return allowedHosts.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`)) ? url.href : "";
    } catch {
        return "";
    }
}

export default function JobQuickBooksEstimateLink({ companyId, jobId, value, canEdit, externalBilling, onSaved }) {
    const [draft, setDraft] = useState(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    const savedUrl = quickBooksEstimateUrl(value);

    const save = async (event) => {
        event.preventDefault();
        if (!canEdit || saving) return;
        const url = quickBooksEstimateUrl(draft);
        if (draft.trim() && !url) {
            setError("Copy the full HTTPS estimate link from QuickBooks and paste it here.");
            return;
        }
        setSaving(true);
        setError("");
        try {
            await updateDoc(doc(db, "companies", companyId, "workOrders", jobId), { quickBooksEstimateUrl: url });
            onSaved(url);
            setDraft(null);
        } catch (failure) {
            setError(failure?.code === "permission-denied" ? "Ask a company administrator to check your permission to edit jobs."
                : "The QuickBooks link couldn’t be saved. Check your connection and try again.");
        } finally {
            setSaving(false);
        }
    };

    return (
        <section id="quickbooks-estimate-link" aria-labelledby="quickbooks-estimate-link-title"
            className="grid gap-3 rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 id="quickbooks-estimate-link-title" className="text-lg font-bold text-slate-900">QuickBooks estimate link</h3>
                {savedUrl && <a href={savedUrl} target="_blank" rel="noreferrer" className={linkClass}>Open in QuickBooks</a>}
            </div>
            {externalBilling && <p className="text-sm text-slate-700">Send estimates and invoice customers in QuickBooks for this job.</p>}
            {!savedUrl && <p className="text-sm text-slate-600">No QuickBooks estimate link is saved for this job.</p>}
            {canEdit && (draft == null ? (
                <button type="button" className={`${buttonClass} justify-self-start`} onClick={() => setDraft(savedUrl)}>
                    {savedUrl ? "Edit QuickBooks link" : "Add QuickBooks link"}
                </button>
            ) : (
                <form onSubmit={save} className="grid gap-2">
                    <label className="grid gap-1 text-sm font-medium">QuickBooks estimate URL
                        <input type="text" inputMode="url" value={draft} maxLength={2048} disabled={saving}
                            className="rounded-md border border-slate-300 px-3 py-2"
                            onChange={(event) => { setDraft(event.target.value); setError(""); }} />
                    </label>
                    {savedUrl && <p className="text-sm text-slate-600">Clear the URL and save to remove the link.</p>}
                    {error && <p role="alert" className="text-sm text-red-700">{error}{error.startsWith("Ask") && (
                        <> <Link to="/company/companyUsers" className={linkClass}>Open Company Users</Link></>
                    )}</p>}
                    <div className="flex flex-wrap gap-2">
                        <button type="submit" className={buttonClass} disabled={saving}>Save QuickBooks link</button>
                        <button type="button" className={buttonClass} disabled={saving} onClick={() => { setDraft(null); setError(""); }}>Cancel</button>
                    </div>
                </form>
            ))}
        </section>
    );
}
