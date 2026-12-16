import React from "react";

const fieldClass = "mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900";

export default function JobTemplateDiscountFields({ draft, onChange, subtotalCents }) {
  const isPercentage = draft.type === "percentage";

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="text-sm font-semibold text-slate-700">
        Discount type
        <select className={fieldClass} value={draft.type} onChange={(event) => onChange({ type: event.target.value, value: "" })}>
          <option value="">No discount</option>
          <option value="percentage">Percentage</option>
          <option value="amount">Fixed amount</option>
        </select>
      </label>
      {draft.type && (
        <label className="text-sm font-semibold text-slate-700">
          {isPercentage ? "Discount percentage" : "Discount amount ($)"}
          <input className={fieldClass} type="number" required min="0.01" step="0.01"
            max={isPercentage ? 100 : subtotalCents / 100} value={draft.value}
            onChange={(event) => onChange({ ...draft, value: event.target.value })} />
        </label>
      )}
    </div>
  );
}
