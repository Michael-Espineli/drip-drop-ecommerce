import React from "react";
import WorkspaceHeader from "../../../components/workspace/WorkspaceHeader";
import { emailReceiptButton } from "./emailReceiptApi";

export const alphaReceiptPanel = "min-w-0 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5";
export const alphaReceiptColumns = "grid items-start gap-6 lg:grid-cols-[minmax(15rem,1fr)_minmax(0,3fr)] 2xl:grid-cols-[21rem_minmax(0,1fr)]";
export const alphaReceiptFields = "grid gap-3 md:grid-cols-2 xl:grid-cols-12";
export const alphaReceiptTable = "w-full table-fixed border-separate border-spacing-y-2";
export const alphaReceiptTableHeading = "text-left text-xs font-semibold uppercase tracking-wide text-slate-500";
export const alphaReceiptTableRow = "bg-slate-50 text-sm [&>td]:align-top [&>td]:px-1 [&>td]:py-2";
export const alphaReceiptLineInput = "w-full min-w-0 rounded-md border border-slate-300 bg-white px-2 py-1";
export const alphaReceiptReadOnlyInput = "w-full min-w-0 truncate rounded-md bg-transparent px-1 py-1 tabular-nums text-slate-700";
export const alphaReceiptSourceText = "w-full whitespace-pre-wrap break-words rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-xs leading-relaxed text-slate-700";

export default function AlphaReceiptWorkspace({ title, description, backLink, actions, children }) {
  return (
    <div className="w-full min-w-0 space-y-6 bg-slate-50 p-4 text-slate-900 sm:p-6">
      <WorkspaceHeader title={title} description={description} backLink={backLink} actions={actions} />
      {children}
    </div>
  );
}

export function AlphaReceiptLineItemsHeader({ count, subtotal, tax, total, onAdd, disabled }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 className="text-lg font-bold text-slate-900">Line Items</h2>
        <p className="mt-1 text-sm text-slate-500">{count} {count === 1 ? "item" : "items"}</p>
      </div>
      <div className="flex flex-wrap items-start gap-3">
        <dl className="grid grid-cols-3 gap-3 text-sm sm:text-right">
          {[["Subtotal", subtotal], ["Tax", tax], ["Total", total]].map(([label, amount]) => (
            <div key={label}>
              <dt className="font-semibold text-slate-500">{label}</dt>
              <dd className="font-bold tabular-nums text-slate-900">{amount}</dd>
            </div>
          ))}
        </dl>
        <button type="button" className={emailReceiptButton} disabled={disabled} onClick={onAdd}>Add Line Item</button>
      </div>
    </div>
  );
}
