import React, { useState } from 'react';
import { Dialog, DialogPanel, DialogTitle } from '@headlessui/react';
import { workspaceButtonClass } from '../workspace/workspaceStyles';

export function canSendTotalOnly(invoice) {
  return !invoice?.stripeInvoiceId && !invoice?.stripeHostedInvoiceUrl && !invoice?.stripeInvoicePdfUrl &&
    !invoice?.stripeSubscriptionId && !invoice?.billingSubscriptionId;
}

export default function InvoiceEmailDialog({ invoice, sending, onClose, onSend }) {
  const allowTotalOnly = canSendTotalOnly(invoice);
  const [presentation, setPresentation] = useState(
    allowTotalOnly && invoice?.customerPresentation === 'totalOnly' ? 'totalOnly' : 'itemized'
  );
  const close = () => { if (!sending) onClose(); };

  return (
    <Dialog open onClose={close} className="company-theme relative z-[70]">
      <div className="fixed inset-0 bg-slate-950/60" aria-hidden="true" />
      <div className="fixed inset-0 grid place-items-center overflow-y-auto p-4">
        <DialogPanel className="w-full max-w-md rounded-lg border border-slate-200 bg-white p-5 shadow-xl">
          <DialogTitle className="text-lg font-bold text-slate-950">Email invoice</DialogTitle>
          <form onSubmit={(event) => {
            event.preventDefault();
            if (!sending) onSend(allowTotalOnly ? presentation : 'itemized');
          }}>
            <fieldset className="mt-4 space-y-2" disabled={sending}>
              <legend className="mb-2 text-sm font-semibold text-slate-700">Customer invoice format</legend>
              <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-md border border-slate-200 p-3">
                <input className="mt-1" type="radio" name="presentation" value="itemized"
                  checked={presentation === 'itemized' || !allowTotalOnly} onChange={() => setPresentation('itemized')} />
                <span className="text-sm text-slate-700">
                  <span className="block font-semibold text-slate-950">Itemized</span>
                  Show services, products, and prices.
                </span>
              </label>
              {allowTotalOnly && (
                <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-md border border-slate-200 p-3">
                  <input className="mt-1" type="radio" name="presentation" value="totalOnly"
                    checked={presentation === 'totalOnly'} onChange={() => setPresentation('totalOnly')} />
                  <span className="text-sm text-slate-700">
                    <span className="block font-semibold text-slate-950">Total only</span>
                    Show one total in the email and customer portal. Your team keeps the full breakdown.
                  </span>
                </label>
              )}
            </fieldset>
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button type="button" disabled={sending} onClick={close} className={workspaceButtonClass({ tone: 'slate' })}>Cancel</button>
              <button type="submit" disabled={sending} className={workspaceButtonClass({ tone: 'blue' })}>
                {sending ? 'Sending…' : 'Send email'}
              </button>
            </div>
          </form>
        </DialogPanel>
      </div>
    </Dialog>
  );
}
