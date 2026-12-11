import React, { useRef, useState } from "react";
import { v4 as uuidv4 } from "uuid";
import { userFacingErrorMessage } from "../../../utils/permissionErrors";

const inputClassName = "mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900";

export default function StatementLineItemForm({ editor, saving, resetsApproval, onSave, onCancel }) {
  const { action, item, title } = editor;
  const removing = action === "removeLineItem";
  const adding = action === "addLineItem";
  const [description, setDescription] = useState(title || "");
  const [amount, setAmount] = useState(item ? (Number(item.totalAmountCents) / 100).toFixed(2) : "");
  const [error, setError] = useState("");
  const lastRequest = useRef(null);

  const submit = async event => {
    event.preventDefault();
    if (saving) return;
    const enteredAmount = amount.trim();
    const match = enteredAmount.match(/^(-?)(\d*)(?:\.(\d{1,2}))?$/);
    const cents = match && (match[2] || match[3])
      ? (match[1] === "-" ? -1 : 1) * (Number(match[2]) * 100 + Number((match[3] || "").padEnd(2, "0"))) : NaN;
    if (!removing && (!description.trim() || !Number.isSafeInteger(cents))) {
      setError("Enter a description and a dollar amount with up to two decimal places.");
      return;
    }
    const change = { action, ...(item ? { lineItemId: item.id } : {}),
      ...(removing ? {} : { description: description.trim(), amountCents: cents }) };
    const key = JSON.stringify(change);
    if (lastRequest.current?.key !== key) lastRequest.current = { key, id: uuidv4() };
    setError("");
    try {
      await onSave({ ...change, requestId: lastRequest.current.id });
    } catch (err) {
      setError(userFacingErrorMessage(err, err.message || "Could not save this payroll item."));
    }
  };

  const heading = removing ? "Remove line item" : adding ? "Add custom item" : "Edit line item";
  return (
    <form aria-label={heading} onSubmit={submit} className="mb-3 rounded-lg border border-slate-200 bg-slate-50 p-4">
      <h4 className="font-semibold text-slate-900">{heading}</h4>
      {removing ? (
        <p className="mt-2 text-sm text-slate-700">
          Remove <strong>{title}</strong> from this statement? {item.payrollSource === "statementCustom"
            ? "The custom item will be voided." : "The item will return to the payroll line items list."}
        </p>
      ) : (
        <div className="mt-3 grid gap-3 sm:grid-cols-[minmax(0,1fr)_10rem]">
          <label className="block text-sm font-semibold text-slate-700">
            Description
            <input autoFocus value={description} onChange={event => setDescription(event.target.value)}
              required maxLength={160} disabled={saving} className={inputClassName} />
          </label>
          <label className="block text-sm font-semibold text-slate-700">
            Amount (USD)
            <input value={amount} onChange={event => setAmount(event.target.value)} required disabled={saving}
              aria-describedby="statement-line-amount-hint" className={inputClassName} />
          </label>
          <p id="statement-line-amount-hint" className="text-xs text-slate-600 sm:col-span-2">Use a negative amount for a deduction.</p>
        </div>
      )}
      {resetsApproval && <p className="mt-3 text-xs text-slate-600">Saving this change returns the statement to Draft for review.</p>}
      {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <button type="button" onClick={onCancel} disabled={saving}
          className="rounded-md px-3 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-200 disabled:opacity-50">Cancel</button>
        <button type="submit" disabled={saving} className={`rounded-md px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50 ${removing ? "bg-red-700 hover:bg-red-800" : "bg-blue-700 hover:bg-blue-800"}`}>
          {saving ? "Saving…" : removing ? "Remove Item" : adding ? "Add Item" : "Save Item"}
        </button>
      </div>
    </form>
  );
}
