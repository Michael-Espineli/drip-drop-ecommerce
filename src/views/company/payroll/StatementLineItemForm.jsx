import React, { useEffect, useId, useRef, useState } from "react";
import Select, { createFilter } from "react-select";
import { v4 as uuidv4 } from "uuid";
import { userFacingErrorMessage } from "../../../utils/permissionErrors";

const inputClassName = "mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900";
const customerFilter = createFilter({ stringify: ({ data }) => [data.name, data.company, data.city, data.id].filter(Boolean).join(" ") });

function StatementCustomerSelect({ value, onChange, loadCustomers, disabled }) {
  const id = useId();
  const [customers, setCustomers] = useState(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    loadCustomers().then(options => {
      if (active) setCustomers(options);
    }).catch(err => {
      if (active) setError(userFacingErrorMessage(err, "Could not load customers."));
    });
    return () => { active = false; };
  }, [loadCustomers, attempt]);

  return (
    <div className="min-w-0">
      <label htmlFor={id} className="block text-sm font-semibold text-slate-700">Customer</label>
      <Select inputId={id} instanceId={id} className="mt-1 text-sm text-slate-900"
        value={value} options={customers || []} onChange={onChange} filterOption={customerFilter}
        getOptionValue={option => option.id} getOptionLabel={option => option.name}
        formatOptionLabel={(option, { context }) => {
          const detail = [option.company !== option.name ? option.company : "", option.city].filter(Boolean).join(" · ");
          return <><span>{option.name}</span>{context === "menu" && detail && <span className="block text-xs text-slate-600">{detail}</span>}</>;
        }}
        placeholder="Search customers" noOptionsMessage={() => error ? "Customers unavailable" : "No matching customers"}
        isClearable isSearchable isLoading={!customers && !error} isDisabled={disabled}
        menuPlacement="auto" maxMenuHeight={240} />
      {error && <div className="mt-1 text-xs text-red-700">
        <span role="status">{error}</span>{" "}
        <button type="button" disabled={disabled} className="font-semibold underline" onClick={() => {
          setError("");
          setAttempt(value => value + 1);
        }}>Retry</button>
      </div>}
    </div>
  );
}

export default function StatementLineItemForm({ editor, saving, resetsApproval, defaultDate, loadCustomers, onSave, onCancel }) {
  const { action, item, title } = editor;
  const adding = action === "addLineItem";
  const [description, setDescription] = useState(title || "");
  const [amount, setAmount] = useState(item ? (Number(item.totalAmountCents) / 100).toFixed(2) : "");
  const [date, setDate] = useState(defaultDate);
  const [customer, setCustomer] = useState(undefined);
  const [error, setError] = useState("");
  const lastRequest = useRef(null);
  const existingCustomer = item?.statementLineCustomer === undefined
    ? (item?.customerId || item?.customerName ? { id: item.customerId || "", name: item.customerName || item.customerId } : null)
    : item.statementLineCustomer;

  const submit = async event => {
    event.preventDefault();
    if (saving) return;
    const enteredAmount = amount.trim();
    const match = enteredAmount.match(/^(-?)(\d*)(?:\.(\d{1,2}))?$/);
    const cents = match && (match[2] || match[3])
      ? (match[1] === "-" ? -1 : 1) * (Number(match[2]) * 100 + Number((match[3] || "").padEnd(2, "0"))) : NaN;
    if (!description.trim() || !Number.isSafeInteger(cents)) {
      setError("Enter a description and a dollar amount with up to two decimal places.");
      return;
    }
    const change = { action, ...(item ? { lineItemId: item.id } : {}), description: description.trim(), amountCents: cents,
      ...(date !== defaultDate ? { dateKey: date || null } : {}),
      ...(customer !== undefined ? { customerId: customer?.id ?? null } : {}) };
    const key = JSON.stringify(change);
    if (lastRequest.current?.key !== key) lastRequest.current = { key, id: uuidv4() };
    setError("");
    try {
      await onSave({ ...change, requestId: lastRequest.current.id });
    } catch (err) {
      setError(userFacingErrorMessage(err, err.message || "Could not save this payroll item."));
    }
  };

  const heading = adding ? "Add custom item" : "Edit line item";
  return (
    <form aria-label={heading} onSubmit={submit} className="mb-3 rounded-lg border border-slate-200 bg-slate-50 p-4">
      <h4 className="font-semibold text-slate-900">{heading}</h4>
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
        <div className="grid gap-3 sm:col-span-2 sm:grid-cols-[10rem_minmax(0,1fr)]">
          <label className="block text-sm font-semibold text-slate-700">
            Date
            <input type="date" value={date} onChange={event => setDate(event.target.value)} disabled={saving} className={inputClassName} />
          </label>
          <StatementCustomerSelect value={customer === undefined ? existingCustomer : customer}
            onChange={setCustomer} loadCustomers={loadCustomers} disabled={saving} />
        </div>
      </div>
      {resetsApproval && <p className="mt-3 text-xs text-slate-600">Saving this change returns the statement to Draft for review.</p>}
      {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <button type="button" onClick={onCancel} disabled={saving}
          className="rounded-md px-3 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-200 disabled:opacity-50">Cancel</button>
        <button type="submit" disabled={saving} className="rounded-md bg-blue-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50">
          {saving ? "Saving…" : adding ? "Add Item" : "Save Item"}
        </button>
      </div>
    </form>
  );
}
