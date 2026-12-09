import React, { useContext, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { collection, onSnapshot, query, where } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import toast from "react-hot-toast";
import { Context } from "../../../context/AuthContext";
import { db, functions } from "../../../utils/config";
import useCompanyPermissions from "../../../hooks/useCompanyPermissions";
import { userFacingErrorMessage } from "../../../utils/permissionErrors";
import {
  CATALOG_READY_STATUS,
  DECLINED_STATUS,
  EQUIPMENT_MATCH_DECLINE_REASONS,
  RECONCILED_STATUS,
} from "../../../utils/universalEquipmentSuggestions";

const secondary = "rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50";
const primary = "rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50";
const reviewPath = "/company/equipment/universal-suggestions";
const statusLabels = {
  [CATALOG_READY_STATUS]: "Ready to review",
  [RECONCILED_STATUS]: "Linked",
  [DECLINED_STATUS]: "Kept custom",
  New: "Submitted",
  Reviewed: "Reviewed by Drip Drop",
  Dismissed: "Closed",
};

function offeredMatch(suggestion) {
  if (suggestion.catalogOffer && [CATALOG_READY_STATUS, DECLINED_STATUS, RECONCILED_STATUS].includes(suggestion.status)) {
    return suggestion.catalogOffer;
  }
  if (suggestion.status !== CATALOG_READY_STATUS || !suggestion.reconciledUniversalEquipmentId) return null;

  return {
    id: "legacy",
    original: suggestion,
    match: {
      type: suggestion.reconciledType || suggestion.type,
      make: suggestion.reconciledMake || suggestion.make,
      model: suggestion.reconciledModel || suggestion.model,
      manualPdfLink: suggestion.reconciledManualPdfLink,
    },
  };
}

function EquipmentSummary({ title, value, proposed = false }) {
  return (
    <div className={`rounded-xl border p-4 ${proposed ? "border-blue-200 bg-blue-50" : "border-slate-200 bg-slate-50"}`}>
      <h3 className="font-semibold text-slate-950">{title}</h3>
      {value.name && <p className="mt-1 break-words text-sm text-slate-700">{value.name}</p>}
      <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 break-words text-sm">
        <dt className="text-slate-600">Category</dt><dd className="text-slate-950">{value.type || "—"}</dd>
        <dt className="text-slate-600">Make</dt><dd className="text-slate-950">{value.make || "—"}</dd>
        <dt className="text-slate-600">Model</dt><dd className="text-slate-950">{value.model || "—"}</dd>
      </dl>
      {/^https?:\/\//i.test(value.manualPdfLink || "") && (
        <a className="mt-3 inline-block text-sm font-semibold text-blue-700 underline" href={value.manualPdfLink} target="_blank" rel="noreferrer">
          View manual
        </a>
      )}
    </div>
  );
}

function EquipmentMatchReview({ suggestion, offer, companyId, canRespond }) {
  const [showReasons, setShowReasons] = useState(false);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const pending = suggestion.status === CATALOG_READY_STATUS && Boolean(offer);

  const respond = async (decision) => {
    setSaving(true);
    setError("");
    try {
      await httpsCallable(functions, "respondToUniversalEquipmentMatch")({
        companyId,
        suggestionId: suggestion.id,
        offerId: offer.id,
        decision,
        ...(decision === "no" ? { reason } : {}),
      });
      toast.success(decision === "yes" ? "Equipment linked to the catalog." : "Response saved. Your equipment stays custom.");
    } catch (requestError) {
      setError(userFacingErrorMessage(requestError, requestError.code === "functions/failed-precondition"
        ? requestError.message : "Could not save your response. Try again."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <article className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="break-words text-lg font-bold text-slate-950">{suggestion.equipmentName || offer?.original.name || "Custom equipment"}</h2>
          {suggestion.customerName && <p className="text-sm text-slate-600">{suggestion.customerName}</p>}
        </div>
        <p className="rounded-full bg-slate-100 px-3 py-1 text-sm font-medium text-slate-700">{statusLabels[suggestion.status] || suggestion.status}</p>
      </header>

      <div className="grid gap-3 sm:grid-cols-2">
        <EquipmentSummary title="Your custom equipment" value={offer?.original || suggestion} />
        {offer && <EquipmentSummary title="Proposed catalog match" value={offer.match} proposed />}
      </div>

      {pending && canRespond && (
        <div className="space-y-3 border-t border-slate-200 pt-4">
          <p className="font-semibold text-slate-950">Link this equipment to the universal catalog?</p>
          {showReasons ? (
            <form onSubmit={event => { event.preventDefault(); if (reason && !saving) respond("no"); }}>
              <fieldset disabled={saving} className="space-y-2">
                <legend className="mb-2 text-sm font-semibold text-slate-800">Why are you keeping this equipment custom?</legend>
                {Object.entries(EQUIPMENT_MATCH_DECLINE_REASONS).map(([value, label]) => (
                  <label key={value} className="flex items-center gap-2 text-sm text-slate-700">
                    <input type="radio" name={`reason-${suggestion.id}`} value={value} checked={reason === value} onChange={() => setReason(value)} />
                    {label}
                  </label>
                ))}
              </fieldset>
              <div className="mt-4 flex flex-wrap gap-2">
                <button type="submit" disabled={!reason || saving} className={primary}>{saving ? "Saving…" : "Send response"}</button>
                <button type="button" disabled={saving} className={secondary} onClick={() => { setShowReasons(false); setReason(""); setError(""); }}>Back</button>
              </div>
            </form>
          ) : (
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={saving} className={primary} onClick={() => respond("yes")}>{saving ? "Saving…" : "Yes, link equipment"}</button>
              <button type="button" disabled={saving} className={secondary} onClick={() => { setShowReasons(true); setError(""); }}>No, keep custom</button>
            </div>
          )}
        </div>
      )}
      {pending && !canRespond && <p className="text-sm text-slate-600">A company team member with permission to edit equipment can respond.</p>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {suggestion.status === DECLINED_STATUS && suggestion.catalogResponse?.reason && (
        <p className="text-sm text-slate-700">Reason given: {EQUIPMENT_MATCH_DECLINE_REASONS[suggestion.catalogResponse.reason]}</p>
      )}
      {suggestion.equipmentId && (
        <Link to={`/company/equipment/detail/${suggestion.equipmentId}`} className="inline-block text-sm font-semibold text-blue-700 underline">
          View equipment record
        </Link>
      )}
    </article>
  );
}

const timestampMillis = value => value?.toMillis?.() || 0;

export default function UniversalEquipmentSuggestions() {
  const { recentlySelectedCompany: companyId } = useContext(Context);
  const { can, permissionsReady } = useCompanyPermissions();
  const [searchParams] = useSearchParams();
  const focusedSuggestion = searchParams.get("suggestion");
  const showAll = searchParams.get("view") === "all";
  const [result, setResult] = useState(null);

  useEffect(() => {
    if (!companyId) return undefined;
    return onSnapshot(query(
      collection(db, "universalEquipmentSuggestions"),
      where("companyId", "==", companyId)
    ), snapshot => {
      setResult({ companyId, suggestions: snapshot.docs.map(doc => ({ ...doc.data(), id: doc.id })) });
    }, error => {
      setResult({ companyId, error: userFacingErrorMessage(error, "Could not load equipment suggestions.") });
    });
  }, [companyId]);

  const companyResult = result?.companyId === companyId ? result : null;
  const suggestions = (companyResult?.suggestions || []).filter(suggestion => (
    focusedSuggestion ? suggestion.id === focusedSuggestion : showAll || (
      suggestion.status === CATALOG_READY_STATUS && offeredMatch(suggestion)
    )
  )).sort((a, b) => timestampMillis(b.catalogReadyAt || b.createdAt) - timestampMillis(a.catalogReadyAt || a.createdAt));

  return (
    <main className="min-h-screen bg-slate-50 px-4 py-6 md:px-8">
      <div className="mx-auto max-w-5xl space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">Equipment catalog matches</h1>
          <Link className={secondary} to="/company/equipment/all-equipment">Equipment list</Link>
        </div>

        {focusedSuggestion || showAll ? (
          <Link className="inline-block text-sm font-semibold text-blue-700 underline" to={reviewPath}>View matches awaiting review</Link>
        ) : (
          <Link className="inline-block text-sm font-semibold text-blue-700 underline" to={`${reviewPath}?view=all`}>View all submissions</Link>
        )}

        {!companyId && <p className="text-sm text-slate-600">Select a company to view equipment matches.</p>}
        {companyId && !companyResult && <p role="status" className="text-sm text-slate-600">Loading equipment matches…</p>}
        {companyResult?.error && <p role="alert" className="text-sm text-red-700">{companyResult.error}</p>}
        {companyResult?.suggestions && !suggestions.length && (
          <p className="rounded-xl border border-slate-200 bg-white p-5 text-sm text-slate-600">
            {focusedSuggestion ? "This equipment suggestion was not found for the selected company." : showAll ? "There are no equipment submissions." : "There are no catalog matches awaiting review."}
          </p>
        )}
        {suggestions.map(suggestion => {
          const offer = offeredMatch(suggestion);
          return (
            <EquipmentMatchReview
              key={`${companyId}:${suggestion.id}:${offer?.id || "submitted"}`}
              suggestion={suggestion}
              offer={offer}
              companyId={companyId}
              canRespond={permissionsReady && can("64")}
            />
          );
        })}
      </div>
    </main>
  );
}
