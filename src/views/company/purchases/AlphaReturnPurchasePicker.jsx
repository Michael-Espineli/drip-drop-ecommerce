import { useEffect, useState } from "react";
import AsyncSelect from "react-select/async";
import { emailReceiptInput, emailReceiptRequest } from "./emailReceiptApi";
import { userFacingErrorMessage } from "../../../utils/permissionErrors";
import { workspaceSelectStyles } from "../../../components/workspace/workspaceStyles";

const invoiceSelectStyles = workspaceSelectStyles({
  menuPortal: base => ({ ...base, zIndex: 60 }),
  singleValue: base => ({ ...base, whiteSpace: "normal", overflowWrap: "anywhere" }),
});

function invoiceOptions(candidates) {
  const options = new Map();
  for (const { invoice, date, technician } of candidates) {
    if (!invoice || options.has(invoice)) continue;
    options.set(invoice, { value: invoice, label: [invoice, date, technician].filter(Boolean).join(" · ") });
  }
  return [...options.values()];
}

export default function AlphaReturnPurchasePicker({ companyId, sourceId, vendorId, line, number, disabled, onChange }) {
  const [invoiceOption, setInvoiceOption] = useState(null);
  const invoice = invoiceOption?.value || "";
  const [candidates, setCandidates] = useState([]);
  const [suggestedInvoices, setSuggestedInvoices] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [invoiceError, setInvoiceError] = useState("");
  const [selected, setSelected] = useState(null);

  useEffect(() => {
    let current = true;
    setCandidates([]);
    setError("");
    const sku = line.sku.trim();
    if (!vendorId || (!sku && !invoice) || disabled) {
      setBusy(false);
      return undefined;
    }
    setBusy(true);
    const timer = setTimeout(async () => {
      try {
        const result = await emailReceiptRequest(companyId, "returnCandidates", { id: sourceId, vendorId, sku, invoice });
        if (current) {
          setCandidates(result.candidates);
          if (!invoice) setSuggestedInvoices(invoiceOptions(result.candidates));
        }
      } catch (problem) {
        if (current) setError(userFacingErrorMessage(problem, "Could not find original purchases."));
      } finally {
        if (current) setBusy(false);
      }
    }, 250);
    return () => { current = false; clearTimeout(timer); };
  }, [companyId, sourceId, vendorId, line.sku, invoice, disabled]);

  async function findInvoices(text) {
    setInvoiceError("");
    const prefix = text.trim();
    if (prefix.length < 2) return suggestedInvoices.filter(option => option.value.toLowerCase().includes(prefix.toLowerCase()));
    try {
      const result = await emailReceiptRequest(companyId, "returnCandidates", {
        id: sourceId, vendorId, sku: line.sku, invoicePrefix: prefix,
      });
      return invoiceOptions(result.candidates);
    } catch (problem) {
      setInvoiceError(userFacingErrorMessage(problem, "Could not find original invoices. Try searching again."));
      return [];
    }
  }

  const matchingPurchases = candidates.filter(item => !invoice || item.invoice === invoice);
  const choices = selected && line.returnPurchaseId === selected.id && !matchingPurchases.some(item => item.id === selected.id)
    ? [selected, ...matchingPurchases] : matchingPurchases;
  return <div className="space-y-1 text-xs">
    <label className="block">
      Original invoice
      <AsyncSelect key={line.sku} aria-label={`Original invoice for line ${number}`}
        value={invoiceOption}
        defaultOptions={suggestedInvoices} loadOptions={findInvoices} isDisabled={disabled || !vendorId} isClearable
        styles={invoiceSelectStyles} menuPortalTarget={typeof document === "undefined" ? undefined : document.body} menuPosition="fixed"
        placeholder="Select or search invoices" noOptionsMessage={({ inputValue }) =>
          inputValue.trim().length >= 2 ? "No matching invoices" : "Type an invoice number to search"
        }
        onChange={option => {
          setInvoiceOption(option);
          setSelected(null);
          onChange({ returnPurchaseId: "" });
        }} />
    </label>
    <label className="block">
      Original purchased item
      <select className={emailReceiptInput} value={line.returnPurchaseId} disabled={disabled}
        aria-label={`Original purchase for line ${number}`} onChange={event => {
          const item = choices.find(candidate => candidate.id === event.target.value);
          setSelected(item || null);
          onChange({ returnPurchaseId: item?.id || "" });
        }}>
        <option value="">{busy ? "Finding purchases…" : "Select original purchase"}</option>
        {choices.map(item => <option key={item.id} value={item.id}>
          {[item.invoice, item.name, item.date, item.technician, `${item.quantity} available`].filter(Boolean).join(" · ")}
        </option>)}
      </select>
    </label>
    {selected && line.returnPurchaseId === selected.id && <p>
      {selected.quantity} available{selected.committed ? " · Existing job and invoice quantities are preserved." : ""}
    </p>}
    {error && <p role="alert" className="text-red-700">{error}</p>}
    {invoiceError && <p role="alert" className="text-red-700">{invoiceError}</p>}
    {!error && !busy && !choices.length && !disabled && <p className="text-slate-600">
      {line.sku || invoice ? "No available purchases found. Check the SKU or select another invoice." : "Enter a SKU or choose an original invoice."}
    </p>}
  </div>;
}
