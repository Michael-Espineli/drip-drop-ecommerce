import React, { useRef, useState } from "react";
import { Dialog, DialogPanel, DialogTitle } from "@headlessui/react";
import { v4 as uuidv4 } from "uuid";
import { workspaceButtonClass } from "../../../components/workspace/workspaceStyles";
import { userFacingErrorMessage } from "../../../utils/permissionErrors";
import { receiptLineSubtotalCents } from "./receiptLineItems";

const inputClass = "mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100";

export default function ReceiptLineItemDialog({ lineItem, subtotalDifferenceCents, formatCurrency, onSave, onClose }) {
    const [name, setName] = useState(lineItem?.name ?? "");
    const [quantity, setQuantity] = useState(lineItem?.quantityString ?? "1");
    const [unitCost, setUnitCost] = useState(lineItem ? (lineItem.priceCents / 100).toFixed(2) : "");
    const [notes, setNotes] = useState(lineItem?.notes ?? "");
    const [error, setError] = useState("");
    const [saving, setSaving] = useState(false);
    const savingRef = useRef(false);
    const purchaseId = useRef(null);

    const quantityNumber = Number(quantity);
    const price = Math.round(Number(unitCost) * 100);
    const legacyNegativeQuantity = Number(lineItem?.quantityString) < 0;
    const samePriceAndQuantity = lineItem && price === lineItem.priceCents && quantityNumber === Number(lineItem.quantityString);
    const totalCents = samePriceAndQuantity ? lineItem.totalCents : receiptLineSubtotalCents(price, quantityNumber);
    const validAmount = unitCost !== "" && (quantityNumber > 0 || (legacyNegativeQuantity && quantityNumber < 0)) && Number.isSafeInteger(price)
        && price / 100 === Number(unitCost) && Number.isSafeInteger(totalCents);
    const title = lineItem ? "Edit line item" : "Add line item";

    const close = () => {
        if (!savingRef.current) onClose();
    };

    const save = async (event) => {
        event.preventDefault();
        if (savingRef.current) return;

        if (!name.trim() || !validAmount) {
            setError("Enter an item name, a valid nonzero quantity, and a unit cost with up to two decimal places.");
            return;
        }

        savingRef.current = true;
        setSaving(true);
        setError("");
        try {
            purchaseId.current ||= lineItem?.documentId || `comp_pi_${uuidv4()}`;
            await onSave({ id: purchaseId.current, name: name.trim(), quantityString: quantity, price, notes });
        } catch (saveError) {
            setError(userFacingErrorMessage(saveError));
        } finally {
            savingRef.current = false;
            setSaving(false);
        }
    };

    return (
        <Dialog open onClose={close} className="company-theme relative z-[70]">
            <div className="fixed inset-0 bg-slate-950/60" aria-hidden="true" />
            <div className="fixed inset-0 grid place-items-center overflow-y-auto p-4">
                <DialogPanel className="w-full max-w-md rounded-lg border border-slate-200 bg-white p-5 shadow-xl">
                    <DialogTitle className="text-lg font-bold text-slate-950">{title}</DialogTitle>
                    <p className="mt-1 text-sm text-slate-600">
                        {lineItem ? "Changes also update the linked purchased item." : "Creates a purchased item linked to this receipt."}
                    </p>
                    <form onSubmit={save} className="mt-4 space-y-4">
                        <fieldset disabled={saving} className="space-y-3">
                            <label className="block text-sm font-semibold text-slate-700">
                                Item name
                                <input type="text" data-autofocus required className={inputClass} value={name}
                                    onChange={(event) => setName(event.target.value)} />
                            </label>
                            <div className="grid grid-cols-2 gap-3">
                                <label className="block min-w-0 text-sm font-semibold text-slate-700">
                                    Quantity
                                    <input type="number" min={legacyNegativeQuantity ? undefined : 0} step="any" required className={inputClass}
                                        value={quantity} onChange={(event) => setQuantity(event.target.value)} />
                                </label>
                                <label className="block min-w-0 text-sm font-semibold text-slate-700">
                                    Unit cost ($)
                                    <input type="number" step="0.01" required className={inputClass}
                                        value={unitCost} onChange={(event) => setUnitCost(event.target.value)} />
                                </label>
                            </div>
                            {lineItem && (
                                <label className="block text-sm font-semibold text-slate-700">
                                    Notes
                                    <textarea rows={2} value={notes} className={inputClass}
                                        onChange={(event) => setNotes(event.target.value)} />
                                </label>
                            )}
                            {!lineItem && subtotalDifferenceCents !== 0 && (
                                <button type="button" className="text-sm font-semibold text-blue-700 hover:underline disabled:opacity-50"
                                    onClick={() => {
                                        setQuantity("1");
                                        setUnitCost((subtotalDifferenceCents / 100).toFixed(2));
                                    }}>
                                    Use subtotal difference ({formatCurrency(subtotalDifferenceCents / 100)})
                                </button>
                            )}
                        </fieldset>
                        <div className="flex justify-between gap-3 border-t border-slate-200 pt-3 text-sm font-semibold text-slate-900">
                            <span>Line subtotal</span>
                            <output>{validAmount ? formatCurrency(totalCents / 100) : "—"}</output>
                        </div>
                        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
                        <div className="flex flex-wrap justify-end gap-2">
                            <button type="button" disabled={saving} onClick={close} className={workspaceButtonClass({ tone: "slate" })}>
                                Cancel
                            </button>
                            <button type="submit" disabled={saving} className={workspaceButtonClass({ tone: "blue" })}>
                                {saving ? "Saving…" : lineItem ? "Save changes" : "Add line item"}
                            </button>
                        </div>
                    </form>
                </DialogPanel>
            </div>
        </Dialog>
    );
}
