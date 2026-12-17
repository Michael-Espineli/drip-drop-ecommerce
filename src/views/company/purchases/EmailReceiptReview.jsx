import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import toast from "react-hot-toast";
import { v4 as uuidv4 } from "uuid";
import { Context } from "../../../context/AuthContext";
import { usePurchaseActionCounts } from "../../../context/PurchaseActionCounts";
import WorkspaceHeader from "../../../components/workspace/WorkspaceHeader";
import useCompanyPermissions from "../../../hooks/useCompanyPermissions";
import { userFacingErrorMessage } from "../../../utils/permissionErrors";
import EmailReceiptLineItems, { lineItemTotals, receiptLineAmount } from "./EmailReceiptLineItems";
import AlphaReceiptWorkspace, {
  alphaReceiptColumns, alphaReceiptFields, alphaReceiptPanel, alphaReceiptSourceText,
} from "./AlphaReceiptWorkspace";
import {
  emailReceiptButton, emailReceiptInput, emailReceiptPrimary, emailReceiptRequest, receiptReviewPath,
  hasAlphaCreditAmounts, hasAlphaReturnLine, ignoredReceiptReviewPath, negativeAlphaAmount, sourceDate, sourceTime, technicianAliasesPath,
} from "./emailReceiptApi";

const blankLine = { vendorItemId: "", returnPurchaseId: "", sku: "", name: "", description: "", quantity: "1", uom: "", price: "", amount: "", lotSerial: "", taxable: false };
const positive = value => String(value ?? "").trim().replace(/^\((.*)\)$/, "$1").replace(/^[−-]/, "");
const negative = value => positive(value) ? "-" + positive(value) : "";
const editableLine = (line = {}, creditDocument = false) => {
  const isReturn = creditDocument || hasAlphaReturnLine(line);
  return {
    ...blankLine, ...line, isReturn, description: line.description ?? line.name ?? "",
    ...(isReturn && { quantity: negative(line.quantity ?? "1"), price: positive(line.price), amount: negative(line.amount) }),
    invoicePrice: line.price ?? "", invoiceLotSerial: line.lotSerial ?? "", clientId: uuidv4(),
  };
};

function ReviewQueue({ companyId, canUpdateReceipts, ignored }) {
  const { refreshReceiptReviewCount } = usePurchaseActionCounts();
  const [drafts, setDrafts] = useState([]);
  const [cursor, setCursor] = useState("");
  const [busy, setBusy] = useState(true);
  const [pendingId, setPendingId] = useState("");
  const [error, setError] = useState("");
  const load = useCallback(async (next = "") => {
    setBusy(true);
    setError("");
    try {
      const data = await emailReceiptRequest(companyId, "list", { cursor: next, ...(ignored ? { ignored: true } : {}) });
      setDrafts((previous) => next ? [...previous, ...data.drafts] : data.drafts);
      setCursor(data.cursor);
    } catch (problem) {
      setError(userFacingErrorMessage(problem, "Could not load emailed receipts."));
    } finally {
      setBusy(false);
    }
  }, [companyId, ignored]);

  useEffect(() => { load(); }, [load]);

  async function changeQueue(id) {
    setPendingId(id);
    setError("");
    try {
      await emailReceiptRequest(companyId, ignored ? "restore" : "ignore", { id });
      setDrafts(previous => previous.filter(draft => draft.id !== id));
      refreshReceiptReviewCount();
      toast.success(ignored ? "Receipt restored to reconciliation." : "Receipt moved to Ignored Receipts.");
    } catch (problem) {
      setError(userFacingErrorMessage(problem, ignored ? "Could not restore the emailed receipt." : "Could not ignore the emailed receipt."));
    } finally {
      setPendingId("");
    }
  }

  return (
    <>
      <WorkspaceHeader title={ignored ? "Ignored Receipts" : "Receipt Reconciliation"}
        backLink={ignored ? { to: receiptReviewPath, label: "Receipt Reconciliation" } : { to: "/company/receipts", label: "Receipts" }}
        actions={<>
          {!ignored && <Link className={emailReceiptButton} to={ignoredReceiptReviewPath}>Ignored Receipts</Link>}
          {!ignored && canUpdateReceipts && <Link className={emailReceiptButton} to={technicianAliasesPath}>Manage Technician Aliases</Link>}
          <button type="button" className={emailReceiptButton} onClick={() => { load(); refreshReceiptReviewCount(); }} disabled={busy || Boolean(pendingId)}>Refresh</button>
        </>} />
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {busy && <p role="status" className="text-sm text-slate-600">Loading receipts…</p>}
      {!busy && drafts.length === 0 && <p className="rounded-lg border border-slate-200 bg-white p-5 text-slate-600">
        {ignored ? "No ignored receipts." : "No emailed receipts to review."}
      </p>}
      {drafts.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-700">
              <tr>{["Invoice", "Technician", "Total", ignored ? "Ignored on" : "Status"].map((label) => <th key={label} scope="col" className="px-4 py-3">{label}</th>)}
                {canUpdateReceipts && <th scope="col" className="sr-only">Actions</th>}
              </tr>
            </thead>
            <tbody>
              {[...drafts].sort((first, second) => sourceTime(ignored ? second.ignoredAt : second.receivedAt)
                - sourceTime(ignored ? first.ignoredAt : first.receivedAt)).map((draft) => (
                <tr key={draft.id} className="border-b border-slate-100 last:border-0">
                  <td className="px-4 py-3">
                    <Link className="font-semibold text-blue-800 underline" to={receiptReviewPath + "/" + draft.id}>
                      {draft.number || draft.subject || "Emailed receipt"}
                    </Link>
                    {draft.date && <p className="text-xs text-slate-600">{draft.date}</p>}
                  </td>
                  <td className="px-4 py-3">{draft.technician || draft.poValue || "—"}</td>
                  <td className="px-4 py-3">{draft.total ? "$" + draft.total : "—"}</td>
                  <td className="min-w-56 px-4 py-3">
                    {ignored ? sourceDate(draft.ignoredAt) || "—" : draft.reasons.length ? (
                      <>
                        <p className="font-semibold text-amber-800">Needs Review</p>
                        <p className="text-xs text-slate-600">{draft.reasons.join(" · ")}</p>
                      </>
                    ) : <p className="font-semibold text-emerald-800">Ready to Save</p>}
                  </td>
                  {canUpdateReceipts && <td className="px-4 py-3 text-right">
                    <button type="button" className={emailReceiptButton} disabled={busy || Boolean(pendingId)}
                      aria-label={`${ignored ? "Restore" : "Ignore"} receipt ${draft.number || draft.subject || ""}`.trim()}
                      onClick={() => changeQueue(draft.id)}>
                      {pendingId === draft.id ? "Updating…" : ignored ? "Restore to Review" : "Ignore"}
                    </button>
                  </td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {cursor && <button type="button" className={emailReceiptButton} onClick={() => load(cursor)} disabled={busy || Boolean(pendingId)}>Load more</button>}
    </>
  );
}

function SourceEmail({ data, attachments, requestAttachment, applyPdf, attachmentBusy }) {
  return (
    <section className={`${alphaReceiptPanel} space-y-3`} aria-labelledby="email-receipt-source-heading">
      <h2 id="email-receipt-source-heading" className="text-lg font-bold text-slate-900">Source email</h2>
      <p className="break-words text-sm font-medium">{data.subject}</p>
      <p className="break-words text-xs text-slate-600">{[data.from, sourceDate(data.receivedAt)].filter(Boolean).join(" · ")}</p>
      {data.body && <pre className={`${alphaReceiptSourceText} max-h-[35rem] overflow-auto`}>{data.body}</pre>}
      {data.attachments.map((name, index) => (
        <div key={index} className="space-y-1 rounded-md border border-slate-200 p-3">
          <p className="break-words text-sm font-semibold">{name}</p>
          <div className="flex flex-wrap gap-2">
            {attachments[index] ? (
              <a href={attachments[index].url} className={emailReceiptButton} target="_blank" rel="noreferrer">Open PDF</a>
            ) : (
              <button type="button" className={emailReceiptButton} disabled={attachmentBusy}
                onClick={() => requestAttachment(index)}>Load PDF</button>
            )}
            {!data.receiptId && data.maySave && <button type="button" className={emailReceiptButton} disabled={attachmentBusy}
              onClick={() => applyPdf(index)}>Read PDF into draft</button>}
          </div>
        </div>
      ))}
    </section>
  );
}

function ReceiptDraft({ companyId, id }) {
  const { refreshReceiptReviewCount } = usePurchaseActionCounts();
  const [data, setData] = useState(null);
  const [draft, setDraft] = useState(null);
  const [vendorId, setVendorId] = useState("");
  const [techId, setTechId] = useState("");
  const [remember, setRemember] = useState(false);
  const [noTechnician, setNoTechnician] = useState(false);
  const [attachments, setAttachments] = useState({});
  const [attachmentBusy, setAttachmentBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [moving, setMoving] = useState(false);
  const [catalogBusy, setCatalogBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const attachmentUrls = useRef([]);
  const mounted = useRef(false);
  const navigate = useNavigate();

  useEffect(() => {
    mounted.current = true;
    const urls = attachmentUrls.current;
    emailReceiptRequest(companyId, "detail", { id }).then((result) => {
      if (!mounted.current) return;
      setData(result);
      const creditTotal = value => result.creditDocument ? negative(value) : value;
      setDraft({
        number: result.number, date: result.date, subtotal: creditTotal(result.subtotal), tax: creditTotal(result.tax), total: creditTotal(result.total),
        lines: result.lines.map(line => editableLine(line, result.creditDocument)), notes: result.poValue ? "Alpha Water PO # " + result.poValue : "", confirmTotals: false,
        creditDocument: result.creditDocument === true,
      });
      setVendorId(result.vendorId);
      setTechId(result.technician.id);
    }).catch((problem) => {
      if (mounted.current) setError(userFacingErrorMessage(problem, "Could not open the emailed receipt."));
    });
    return () => {
      mounted.current = false;
      urls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [companyId, id]);

  function field(name, value) {
    setDraft((previous) => ({ ...previous, ...(["subtotal", "tax", "total"].includes(name) ? { confirmTotals: false } : {}), [name]: value }));
  }
  function setLine(clientId, updates) {
    setDraft((previous) => ({
      ...previous, confirmTotals: false,
      lines: previous.lines.map(line => {
        if (line.clientId !== clientId) return line;
        const updated = { ...line, ...updates };
        if (updates.sku !== undefined && updates.sku !== line.sku) updated.returnPurchaseId = "";
        if (updates.quantity !== undefined && negativeAlphaAmount(updates.quantity)) updated.isReturn = true;
        if (updated.isReturn !== line.isReturn) {
          updated.returnPurchaseId = "";
          updated.vendorItemId = "";
          updated.quantity = updated.isReturn ? negative(updated.quantity) : positive(updated.quantity);
        }
        if (updated.isReturn && updates.quantity !== undefined) updated.quantity = negative(updated.quantity);
        if (updates.amount === undefined && (updates.quantity !== undefined || updates.price !== undefined || updates.isReturn !== undefined)) {
          updated.amount = receiptLineAmount(updated.quantity, updated.price);
        }
        return updated;
      }),
    }));
  }

  function useLineTotals() {
    const totals = lineItemTotals(draft.lines, draft.tax);
    if (!totals) {
      setNotice("Enter a valid amount on each line and a tax amount before recalculating totals.");
      return;
    }
    setDraft(previous => ({ ...previous, ...totals, confirmTotals: false }));
    setNotice("");
  }

  async function fetchAttachment(index) {
    if (attachments[index]) return attachments[index];
    const result = await emailReceiptRequest(companyId, "attachment", { id, index });
    const bytes = Uint8Array.from(atob(result.base64), (value) => value.charCodeAt(0));
    const file = new Blob([bytes], { type: "application/pdf" });
    const url = URL.createObjectURL(file);
    if (mounted.current) {
      attachmentUrls.current.push(url);
      setAttachments((previous) => ({ ...previous, [index]: { file, url } }));
    } else URL.revokeObjectURL(url);
    return { file, url };
  }

  async function loadAttachment(index, populate) {
    setError("");
    setNotice("");
    setAttachmentBusy(true);
    try {
      const { file } = await fetchAttachment(index);
      if (!populate) return;
      const { parseAlphaWaterInvoiceText, extractTextFromPdfFile } = await import("./AlphaWaterReceiptImport");
      const text = await extractTextFromPdfFile(file);
      const parsed = parseAlphaWaterInvoiceText(text);
      if (!parsed.lines.length && !parsed.creditDocument) throw new Error("No line items could be read from this PDF. Enter the invoice fields shown in the attachment.");
      setDraft((previous) => {
        const creditDocument = previous.creditDocument || parsed.creditDocument === true;
        const totalField = (parsedAmount, original) => parsedAmount ? (creditDocument ? negative(parsedAmount) : parsedAmount) : original;
        return {
          ...previous, creditDocument,
          number: parsed.invoiceNum || previous.number,
          date: /\bDate\s*:\s*\d/i.test(text) ? parsed.invoiceDate.toISOString().slice(0, 10) : previous.date,
          subtotal: totalField(parsed.subtotal, previous.subtotal),
          tax: totalField(parsed.tax, previous.tax),
          total: totalField(parsed.total, previous.total),
          confirmTotals: false,
          lines: parsed.lines.map(line => editableLine({
            sku: line.sku, name: line.name || line.description || line.sku, description: line.description, quantity: String(line.quantity),
            uom: line.uom, lotSerial: line.lotSerial, price: String(line.unitPrice ?? ""), amount: String(line.amount ?? ""),
            taxable: line.taxable,
          }, creditDocument)),
        };
      });
      if (parsed.parsedTechnicianName && !data.poValue) setNotice("The PDF lists " + parsed.parsedTechnicianName + " in the PO field. Select the technician below.");
    } catch (problem) {
      setError(userFacingErrorMessage(problem, "Could not read the receipt attachment."));
    } finally {
      setAttachmentBusy(false);
    }
  }

  async function save(event) {
    event.preventDefault();
    if (saving || moving || attachmentBusy || catalogBusy || !data.maySave || missingReturn || (creditReview && !data.mayReturn)) return;
    setSaving(true);
    setError("");
    try {
      const result = await emailReceiptRequest(companyId, "save", {
        id, draft: { ...draft, lines: draft.lines.map(({ clientId, invoicePrice, invoiceLotSerial, ...line }) => line) },
        vendorId, techId, remember, confirmNoTechnician: noTechnician,
      });
      refreshReceiptReviewCount();
      toast.success(result.duplicate ? "This document already has a saved receipt." : creditReview ? "Receipt and returns saved." : "Receipt saved.");
      navigate(receiptReviewPath, { replace: true });
    } catch (problem) {
      setError(userFacingErrorMessage(problem, "Could not save the emailed receipt."));
    } finally {
      setSaving(false);
    }
  }

  const ignored = data?.status === "ignored";
  async function changeQueue() {
    setMoving(true);
    setError("");
    try {
      await emailReceiptRequest(companyId, ignored ? "restore" : "ignore", { id });
      refreshReceiptReviewCount();
      toast.success(ignored ? "Receipt restored to reconciliation." : "Receipt moved to Ignored Receipts.");
      navigate(ignored ? ignoredReceiptReviewPath : receiptReviewPath, { replace: true });
    } catch (problem) {
      setError(userFacingErrorMessage(problem, ignored ? "Could not restore the emailed receipt." : "Could not ignore the emailed receipt."));
      setMoving(false);
    }
  }

  const creditReview = draft && (data.creditReview || hasAlphaCreditAmounts(draft, draft.lines));
  const missingReturn = draft && (draft.lines.some(line => hasAlphaReturnLine(line) && !line.returnPurchaseId)
    || (creditReview && !draft.lines.some(line => line.returnPurchaseId)));
  const readOnly = saving || moving || catalogBusy || !data?.maySave;
  const sourceEmail = data && (
    <SourceEmail data={data} attachments={attachments} attachmentBusy={attachmentBusy || catalogBusy || saving || moving}
      requestAttachment={(index) => loadAttachment(index, false)} applyPdf={(index) => loadAttachment(index, true)} />
  );

  return (
    <AlphaReceiptWorkspace title={data?.number ? `${ignored ? "Ignored" : "Review"} ${data.number}` : "Review emailed receipt"}
      backLink={ignored ? { to: ignoredReceiptReviewPath, label: "Ignored Receipts" } : { to: receiptReviewPath, label: "Receipt Reconciliation" }}
      actions={data?.mayIgnore && <button type="button" className={emailReceiptButton}
        disabled={moving || saving || catalogBusy || attachmentBusy} onClick={changeQueue}>
        {moving ? "Updating…" : ignored ? "Restore to Review" : "Ignore Receipt"}
      </button>}>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {notice && <p role="status" className="text-sm text-slate-700">{notice}</p>}
      {!data && !error && <p role="status" className="text-sm text-slate-600">Opening receipt…</p>}
      {data?.receiptId && (
        <div className={alphaReceiptColumns}>
          {sourceEmail}
          <section className={alphaReceiptPanel}>
            <Link className={emailReceiptButton} to={"/company/receipts/detail/" + data.receiptId}>Open saved receipt</Link>
          </section>
        </div>
      )}
      {ignored && <div className={alphaReceiptColumns}>
        {sourceEmail}
        <section className={alphaReceiptPanel}>
          <h2 className="text-lg font-bold text-slate-900">Ignored Receipt</h2>
          <p className="mt-2 text-sm text-slate-600">{[data.date, data.total && "$" + data.total].filter(Boolean).join(" · ")}</p>
        </section>
      </div>}
      {data && draft && !data.receiptId && !ignored && (
        <>
          {creditReview && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
              <h2 className="font-semibold">{draft.creditDocument ? "Credit Memo" : "Returns on this invoice"}</h2>
              <p>{data.mayReturn ? "Match each return line to the original purchased item. Enter the quantity credited by Alpha Water."
                : "A user with purchase update permission can match and save the returns."}</p>
            </div>
          )}
          {data.reasons.length > 0 && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
              <h2 className="font-semibold">Needs Review</h2>
              <ul className="mt-1 list-disc pl-5">{data.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
            </div>
          )}
          <form onSubmit={save} className="min-w-0 space-y-6">
            <fieldset disabled={readOnly} className={alphaReceiptPanel} aria-labelledby="email-receipt-fields-heading">
              <h2 id="email-receipt-fields-heading" className="text-lg font-bold text-slate-900">Receipt Fields</h2>
              <div className={`mt-4 ${alphaReceiptFields}`}>
                {[
                  ["number", draft.creditDocument ? "Credit memo number" : "Invoice number", "text"], ["date", draft.creditDocument ? "Credit memo date" : "Invoice date", "date"],
                ].map(([name, label, type]) => (
                  <label className="space-y-1 text-sm font-semibold xl:col-span-2" key={name}>
                    <span>{label}</span>
                    <input className={emailReceiptInput} type={type} value={draft[name]} required
                      onChange={(event) => field(name, event.target.value)} />
                  </label>
                ))}
                <label className="space-y-1 text-sm font-semibold xl:col-span-4">
                  <span>Vendor</span>
                  <select className={emailReceiptInput} value={vendorId} required onChange={(event) => {
                    setVendorId(event.target.value);
                    setDraft(previous => ({ ...previous, lines: previous.lines.map(line => ({ ...line, vendorItemId: "", returnPurchaseId: "" })) }));
                  }}>
                    <option value="">Select vendor</option>
                    {data.vendors.map((vendor) => <option key={vendor.id} value={vendor.id}>{vendor.name}</option>)}
                  </select>
                </label>
                <div className="space-y-2 xl:col-span-4">
                  <label className="block space-y-1 text-sm font-semibold">
                    <span>Technician</span>
                    <select className={emailReceiptInput} value={techId} onChange={(event) => { setTechId(event.target.value); setRemember(false); setNoTechnician(false); }}>
                      <option value="">Select technician</option>
                      {data.users.map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}
                    </select>
                  </label>
                  {data.poValue && <p className="text-sm text-slate-700">Alpha Water PO # <strong>{data.poValue}</strong>{data.technician.reason && " · " + data.technician.reason}</p>}
                  {data.technician.suggestions.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span>Suggested technicians</span>
                      {data.technician.suggestions.map((person) => (
                        <button key={person.id} type="button" className={emailReceiptButton}
                          onClick={() => { setTechId(person.id); setRemember(false); setNoTechnician(false); }}>{person.name}</button>
                      ))}
                    </div>
                  )}
                  {data.poValue && techId && data.mayManageAliases && <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)} />
                    Remember this spelling for future Alpha receipts
                  </label>}
                  {data.poValue && !techId && <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={noTechnician} onChange={(event) => setNoTechnician(event.target.checked)} />
                    Save without assigning a technician
                  </label>}
                </div>
                <label className="block space-y-1 text-sm font-semibold md:col-span-2 xl:col-span-6">
                  <span>Notes</span>
                  <textarea rows={2} className={emailReceiptInput} value={draft.notes} onChange={(event) => field("notes", event.target.value)} />
                </label>
                {[["subtotal", "Subtotal"], ["tax", "Tax"], ["total", "Total"]].map(([name, label]) => (
                  <label className="space-y-1 text-sm font-semibold xl:col-span-2" key={name}>
                    <span>{label}</span>
                    <input className={emailReceiptInput} inputMode="decimal" value={draft[name]} required
                      onChange={(event) => field(name, event.target.value)} />
                  </label>
                ))}
              </div>
            </fieldset>

            <div className={alphaReceiptColumns}>
              {sourceEmail}
              <fieldset disabled={readOnly} className={alphaReceiptPanel}>
                <EmailReceiptLineItems companyId={companyId} sourceId={id} vendor={data.vendors.find(vendor => vendor.id === vendorId)}
                  lines={draft.lines} totals={draft} disabled={readOnly || attachmentBusy} creditDocument={draft.creditDocument} mayReturn={data.mayReturn}
                  onChange={setLine} onBusyChange={setCatalogBusy}
                  onAdd={() => setDraft(previous => ({ ...previous, confirmTotals: false, lines: [...previous.lines, editableLine({}, previous.creditDocument)] }))}
                  onRemove={clientId => setDraft(previous => ({
                    ...previous, confirmTotals: false, lines: previous.lines.filter(line => line.clientId !== clientId),
                  }))} />
                <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-slate-200 pt-4">
                  <button type="button" className={emailReceiptButton} onClick={useLineTotals}>Recalculate totals from lines</button>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={draft.confirmTotals} onChange={(event) => field("confirmTotals", event.target.checked)} />
                    I verified any differences in the invoice totals
                  </label>
                  {missingReturn && <p className="text-sm text-amber-900">Match each return to its original purchase before saving.</p>}
                  <button className={`sm:ml-auto ${emailReceiptPrimary}`} disabled={attachmentBusy || catalogBusy || missingReturn || (creditReview && !data.mayReturn)}
                    type="submit">{saving ? "Saving…" : draft.creditDocument ? "Save Credit Memo" : "Save Receipt"}</button>
                </div>
              </fieldset>
            </div>
          </form>
        </>
      )}
    </AlphaReceiptWorkspace>
  );
}

export default function EmailReceiptReview({ ignored = false }) {
  const { recentlySelectedCompany, emailWorkflowFlags } = useContext(Context);
  const { can, permissionsReady } = useCompanyPermissions();
  const { draftId } = useParams();
  if (!permissionsReady) return <p role="status" className="p-6">Loading receipt access…</p>;
  if (!recentlySelectedCompany || emailWorkflowFlags?.alphaReceipts !== true || !can("100")) {
    return <p className="p-6">Email Alpha Receipts is unavailable. <Link className="underline" to="/company/receipts">Back to Receipts</Link></p>;
  }
  if (draftId) return <ReceiptDraft key={recentlySelectedCompany + "/" + draftId} companyId={recentlySelectedCompany} id={draftId} />;
  return (
    <div className="space-y-4 bg-slate-50 p-4 text-slate-900 sm:p-6">
      <ReviewQueue key={`${recentlySelectedCompany}/${ignored}`} companyId={recentlySelectedCompany} canUpdateReceipts={can("104")} ignored={ignored} />
    </div>
  );
}
