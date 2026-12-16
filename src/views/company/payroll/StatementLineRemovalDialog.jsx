import React, { useRef, useState } from "react";
import { Description, Dialog, DialogPanel, DialogTitle } from "@headlessui/react";
import { v4 as uuidv4 } from "uuid";
import { userFacingErrorMessage } from "../../../utils/permissionErrors";

export default function StatementLineRemovalDialog({ editor, saving, resetsApproval, onSave, onCancel }) {
  const cancelButton = useRef(null);
  const requestId = useRef(null);
  const [error, setError] = useState("");

  const confirm = async () => {
    if (saving) return;
    requestId.current ||= uuidv4();
    setError("");
    try {
      await onSave({ action: "removeLineItem", lineItemId: editor.item.id, requestId: requestId.current });
    } catch (err) {
      setError(userFacingErrorMessage(err, err.message || "Could not remove this payroll item."));
    }
  };

  return (
    <Dialog open role="alertdialog" initialFocus={cancelButton} onClose={() => { if (!saving) onCancel(); }}
      className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/50 p-4">
      <DialogPanel className="max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-xl bg-white p-5 shadow-xl">
        <DialogTitle className="text-lg font-bold text-slate-900">Remove line item?</DialogTitle>
        <Description className="mt-2 break-words text-sm text-slate-700">
          Remove <strong>{editor.title}</strong> from this statement? {editor.item.payrollSource === "statementCustom"
            ? "The custom item will be voided." : "The item will return to the payroll line items list."}
        </Description>
        {resetsApproval && <p className="mt-2 text-sm text-slate-700">The statement will return to Draft for review.</p>}
        {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" ref={cancelButton} onClick={onCancel} disabled={saving}
            className="rounded-md border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">No</button>
          <button type="button" onClick={confirm} disabled={saving}
            className="rounded-md bg-red-700 px-4 py-2 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-50">
            {saving ? "Removing…" : "Yes"}
          </button>
        </div>
      </DialogPanel>
    </Dialog>
  );
}
