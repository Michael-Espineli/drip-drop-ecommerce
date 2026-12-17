import { useEffect, useState } from "react";
import { emailReceiptInput, emailReceiptRequest } from "./emailReceiptApi";
import { userFacingErrorMessage } from "../../../utils/permissionErrors";

export default function AlphaReturnPurchasePicker({ companyId, sourceId, vendorId, line, number, disabled, onChange }) {
  const [invoice, setInvoice] = useState("");
  const [candidates, setCandidates] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState(null);

  useEffect(() => {
    let current = true;
    setCandidates([]);
    setError("");
    const sku = line.sku.trim();
    const invoiceNumber = invoice.trim();
    if (!vendorId || (!sku && !invoiceNumber) || disabled) {
      setBusy(false);
      return undefined;
    }
    setBusy(true);
    const timer = setTimeout(async () => {
      try {
        const result = await emailReceiptRequest(companyId, "returnCandidates", { id: sourceId, vendorId, sku, invoice: invoiceNumber });
        if (current) setCandidates(result.candidates);
      } catch (problem) {
        if (current) setError(userFacingErrorMessage(problem, "Could not find original purchases."));
      } finally {
        if (current) setBusy(false);
      }
    }, 250);
    return () => { current = false; clearTimeout(timer); };
  }, [companyId, sourceId, vendorId, line.sku, invoice, disabled]);

  const choices = selected && line.returnPurchaseId === selected.id && !candidates.some(item => item.id === selected.id)
    ? [selected, ...candidates] : candidates;
  return <div className="space-y-1 text-xs">
    <label className="block">
      Original invoice
      <input className={emailReceiptInput} value={invoice} disabled={disabled}
        aria-label={`Search original invoice for line ${number}`} placeholder="Invoice number"
        onChange={event => setInvoice(event.target.value)} />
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
    {!error && !busy && !choices.length && !disabled && <p className="text-slate-600">
      {line.sku || invoice ? "No available purchases found. Check the SKU or original invoice number." : "Enter a SKU or original invoice number."}
    </p>}
  </div>;
}
