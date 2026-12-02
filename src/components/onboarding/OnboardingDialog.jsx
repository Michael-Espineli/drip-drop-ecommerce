import React from "react";
import { Dialog, DialogPanel, DialogTitle } from "@headlessui/react";
import { XMarkIcon } from "@heroicons/react/24/outline";
import { workspaceButtonClass } from "../workspace/workspaceStyles";

export default function OnboardingDialog({ title, onClose, busy, children }) {
    return (
        <Dialog open onClose={() => !busy && onClose()} className="company-theme relative z-[70]">
            <div className="fixed inset-0 bg-slate-950/60" aria-hidden="true" />
            <div className="fixed inset-0 grid place-items-center overflow-y-auto p-3 sm:p-6">
                <DialogPanel className="max-h-[90dvh] w-full min-w-0 max-w-xl overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-xl">
                    <div className="flex items-start justify-between gap-4 border-b border-slate-200 p-4 sm:px-5">
                        <DialogTitle className="min-w-0 break-words text-lg font-bold text-slate-950">{title}</DialogTitle>
                        <button type="button" aria-label="Close" disabled={busy} onClick={onClose}
                            className={workspaceButtonClass({ tone: "slate", className: "shrink-0" })}>
                            <XMarkIcon className="h-4 w-4" aria-hidden="true" />
                        </button>
                    </div>
                    {children}
                </DialogPanel>
            </div>
        </Dialog>
    );
}
