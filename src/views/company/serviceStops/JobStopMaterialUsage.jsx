import React, { useState } from "react";
import { v4 as uuidv4 } from "uuid";

const PAGE_SIZE = 25;
const formQuantity = (value) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 && number <= 100000 && Math.round(number * 1e6) / 1e6 === number ? number : null;
};
const displayQuantity = (quantity, unit) =>
  `${Number(quantity).toLocaleString(undefined, { maximumFractionDigits: 6 })} ${unit || "each"}`;
const plannedUnitOf = (item) => item.usageUnit || item.quantityUnit || item.unitOfMeasure || item.UOM || item.uom;
const normalizeUnit = (unit) => {
  const value = String(unit || "").trim().toLowerCase();
  if (["ft", "foot", "feet", "linear feet", "linear foot"].includes(value)) return "ft";
  if (!value || ["each", "ea", "unit", "units", "count", "piece", "pieces"].includes(value)) return "each";
  return value;
};
const estimatedQuantity = (item) => item.actualUsagePlannedQuantity ?? item.quantity ?? item.quantityString;
const openLine = (item) => !item.materialUsageOnly && !item.installedAt && !["installed", "cancelled", "canceled", "deleted", "returned"].includes(String(item.status || "").toLowerCase());

const newDraft = (item) => ({ quantity: "", unit: normalizeUnit(item.actualUsageUnit || plannedUnitOf(item)), complete: true });

export default function JobStopMaterialUsage({ items, canRecord, saving, onSave }) {
  const [search, setSearch] = useState("");
  const [showCompleted, setShowCompleted] = useState(false);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [drafts, setDrafts] = useState({});
  const [requestId, setRequestId] = useState(() => uuidv4());
  const rows = items.filter((item) => (showCompleted || openLine(item)) &&
    [item.name, item.dbItemName, item.description].some((value) => String(value || "").toLowerCase().includes(search.trim().toLowerCase())));
  const entries = Object.entries(drafts).filter(([, edit]) => edit.quantity.trim() !== "");
  const canSave = entries.length > 0 && entries.length <= 100 && entries.every(([, edit]) => formQuantity(edit.quantity) != null);

  const update = (item, patch) => {
    setRequestId(uuidv4());
    setDrafts((current) => ({ ...current, [item.id]: { ...(current[item.id] || newDraft(item)), ...patch } }));
  };

  const save = async (event) => {
    event.preventDefault();
    if (!canSave || saving) return;
    const saved = await onSave({
      action: "recordUsage", requestId,
      entries: entries.map(([shoppingItemId, entry]) => ({
        shoppingItemId, quantity: formQuantity(entry.quantity), unit: entry.unit, complete: entry.complete,
      })),
    });
    if (saved) {
      setDrafts({});
      setRequestId(uuidv4());
    }
  };

  return (
    <form className="mb-4 rounded-lg border border-slate-200 bg-white p-3" onSubmit={save}>
      <div className="sticky top-[5.5rem] z-10 flex flex-wrap items-center gap-3 border-b border-slate-100 bg-white py-2">
        <input type="search" aria-label="Find job materials" placeholder="Find a part"
          className="min-w-36 flex-1 rounded-md border border-slate-300 px-3 py-2 text-sm"
          value={search} onChange={(event) => { setSearch(event.target.value); setLimit(PAGE_SIZE); }} />
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={showCompleted} onChange={(event) => { setShowCompleted(event.target.checked); setLimit(PAGE_SIZE); }} />
          Show completed
        </label>
        {canRecord && (
          <button type="submit" disabled={!canSave || saving} className="ml-auto rounded-md bg-blue-700 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">
            {saving ? "Saving usage…" : entries.length ? `Save ${entries.length} ${entries.length === 1 ? "part" : "parts"}` : "Save usage"}
          </button>
        )}
        {entries.length > 100 && <p className="w-full text-sm text-red-800">Save at most 100 part quantities at a time.</p>}
      </div>
      <div className="mt-2 divide-y divide-slate-100">
        {rows.slice(0, limit).map((item) => {
          const name = item.name || "Job material";
          const draft = drafts[item.id] || newDraft(item);
          const used = Number(item.installedQuantity || 0);
          const estimated = estimatedQuantity(item);
          const projectedUnit = normalizeUnit(item.actualUsagePlannedUnit || plannedUnitOf(item));
          const purchased = item.actualUsagePurchasedQuantity;
          const purchasedUnit = item.actualUsagePurchasedUnit || draft.unit;
          const variance = estimated == null || projectedUnit !== draft.unit ? null : Math.round((used - Number(estimated)) * 1e6) / 1e6;
          return (
            <div key={item.id} className="grid gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
              <div>
                <p className="font-semibold text-slate-900">{name}</p>
                <p className="text-sm text-slate-600">
                  {[
                    !item.materialUsageOnly && estimated != null ? `Estimated ${displayQuantity(estimated, projectedUnit)}` : "",
                    purchased != null ? `Purchased ${displayQuantity(purchased, purchasedUnit)}` : "",
                    `Used ${displayQuantity(used, item.actualUsageUnit || draft.unit)}`,
                    !item.materialUsageOnly && used > 0 && variance
                      ? `${displayQuantity(Math.abs(variance), projectedUnit)} ${variance > 0 ? "over" : "under"} estimate` : "",
                  ].filter(Boolean).join(" · ")}
                </p>
                {item.actualUsageReviewRequired && <p className="text-sm font-medium text-amber-800">Review the customer approval before closing this part.</p>}
              </div>
              {canRecord && openLine(item) && (
                <div className="flex flex-wrap items-center gap-2">
                  <input type="number" step="any" min="0.000001" max="100000" inputMode="decimal" placeholder="Used now"
                    aria-label={`Quantity used for ${name}`} className="w-24 rounded-md border border-slate-300 px-2 py-2 text-sm"
                    disabled={saving} value={draft.quantity} onChange={(event) => update(item, { quantity: event.target.value })} />
                  <select aria-label={`Unit for ${name}`} value={draft.unit} disabled={saving || used > 0}
                    onChange={(event) => update(item, { unit: event.target.value })} className="rounded-md border border-slate-300 px-2 py-2 text-sm">
                    <option value="each">Each</option><option value="ft">Feet</option>
                    {!["each", "ft"].includes(draft.unit) && <option value={draft.unit}>{draft.unit}</option>}
                  </select>
                  <label className="flex items-center gap-1 text-xs text-slate-700">
                    <input type="checkbox" disabled={saving} checked={!draft.complete}
                      onChange={(event) => update(item, { complete: !event.target.checked })} /> Keep open
                  </label>
                </div>
              )}
            </div>
          );
        })}
      </div>
      {rows.length === 0 && <p className="py-3 text-sm text-slate-600">No matching materials.</p>}
      {rows.length > limit && (
        <button type="button" className="mt-2 text-sm font-semibold text-blue-700" onClick={() => setLimit((count) => count + PAGE_SIZE)}>Show more parts</button>
      )}
    </form>
  );
}
