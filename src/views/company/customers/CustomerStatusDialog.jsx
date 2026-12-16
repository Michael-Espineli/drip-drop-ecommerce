import React, { useRef, useState } from 'react';
import { Description, Dialog, DialogPanel, DialogTitle } from '@headlessui/react';
import { ArrowPathIcon } from '@heroicons/react/24/outline';
import { userFacingErrorMessage } from '../../../utils/permissionErrors';

const options = [
    { id: 'routes', label: 'End routes and service visits', detail: 'End recurring schedules and cancel upcoming unstarted service visits. Visits tied to jobs or crew commitments require review.', permissions: ['244'] },
    { id: 'billing', label: 'Stop recurring billing', detail: 'Stop automatic charges, recurring invoices, and pending payment setup now. Existing invoices and payments stay on the account.', permissions: ['404'] },
    { id: 'agreements', label: 'End service agreements', detail: 'Close open service agreements. Billing linked to an agreement needs to be stopped first.', permissions: ['434', '404'] },
    { id: 'locations', label: 'Disable service locations and pools', detail: 'Mark the customer’s properties and bodies of water inactive.', permissions: ['44'], additionalPermissions: ['54'] },
    { id: 'equipment', label: 'Disable equipment', detail: 'Mark equipment inactive and keep its service history.', permissions: ['64'] },
    { id: 'repairRequests', label: 'Close open repair requests', detail: 'Cancel requests that are still waiting for work.', permissions: ['34'] },
    { id: 'pipeline', label: 'Close pipeline entries', detail: 'Mark the customer’s open pipeline entries inactive.', permissions: ['634'] },
];

export default function CustomerStatusDialog({ nextActive, customerName, can, onStep, onSave, onClose }) {
    const available = options.filter(option => option.permissions.some(can) && (option.additionalPermissions || []).every(can));
    const [selected, setSelected] = useState(() => available.map(option => option.id));
    const [completed, setCompleted] = useState({});
    const [progress, setProgress] = useState('');
    const [error, setError] = useState('');
    const running = useRef(false);
    const busy = Boolean(progress);
    const actionLabel = nextActive ? 'Make Active' : 'Make Inactive';

    const submit = async () => {
        if (running.current) return;
        running.current = true;
        setError('');
        let current = '';
        const results = { ...completed };
        try {
            if (!nextActive) {
                for (const option of available) {
                    if (!selected.includes(option.id) || Object.hasOwn(results, option.id)) continue;
                    current = option.label;
                    setProgress(current);
                    results[option.id] = (await onStep(option.id)) || {};
                    setCompleted({ ...results });
                }
            }
            current = nextActive ? 'Making customer active' : 'Making customer inactive';
            setProgress(current);
            await onSave(results);
        } catch (failure) {
            const detail = userFacingErrorMessage(failure);
            setError(`${current} could not finish. ${detail}`);
        } finally {
            running.current = false;
            setProgress('');
        }
    };

    const close = () => { if (!running.current) onClose(); };

    return (
        <Dialog open onClose={close} className="relative z-50">
            <div className="fixed inset-0 bg-slate-950/60" aria-hidden="true" />
            <div className="fixed inset-0 flex items-center justify-center p-4">
                <DialogPanel className="flex max-h-[calc(100dvh-2rem)] w-full max-w-lg flex-col rounded-xl bg-white shadow-xl">
                    <header className="px-5 pb-3 pt-5 sm:px-6">
                        <DialogTitle className="text-xl font-bold text-slate-950">
                            {nextActive ? 'Make customer active' : 'Make customer inactive'}
                        </DialogTitle>
                        <Description className="mt-1 text-sm text-slate-600">
                            {nextActive
                                ? `Restore ${customerName} and their linked locations, pools, and installed equipment.`
                                : `Choose what to turn off for ${customerName}. Their customer record and history will be kept.`}
                        </Description>
                    </header>
                    {!nextActive && (
                        <fieldset disabled={busy} className="min-h-0 space-y-1.5 overflow-y-auto px-5 pb-3 sm:px-6">
                            <legend className="sr-only">Customer deactivation options</legend>
                            {options.map(option => {
                                const allowed = available.includes(option);
                                const done = Object.hasOwn(completed, option.id);
                                return (
                                    <label key={option.id} className={`flex gap-3 rounded-lg border p-2.5 ${allowed && !done ? 'border-slate-200' : 'border-slate-100 bg-slate-50'}`}>
                                        <input
                                            type="checkbox"
                                            checked={selected.includes(option.id)}
                                            disabled={!allowed || done}
                                            onChange={event => {
                                                const checked = event.target.checked;
                                                setSelected(previous => checked ? [...previous, option.id] : previous.filter(id => id !== option.id));
                                            }}
                                            className="mt-0.5 size-4 shrink-0 rounded border-slate-300 text-amber-700"
                                        />
                                        <span className="min-w-0">
                                            <span className="block text-sm font-semibold text-slate-900">{option.label}</span>
                                            <span className="block text-xs leading-relaxed text-slate-600">
                                                {done ? 'Completed' : allowed ? option.detail : 'Requires additional permissions.'}
                                            </span>
                                        </span>
                                    </label>
                                );
                            })}
                        </fieldset>
                    )}
                    <footer className="space-y-3 border-t border-slate-200 px-5 py-4 sm:px-6">
                        <div role="status" aria-live="polite">
                            {busy && <p className="flex items-center gap-2 text-sm font-medium text-slate-700">
                                <ArrowPathIcon className="size-4 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                                <span>In progress · {progress}</span>
                            </p>}
                        </div>
                        {error && <p role="alert" className="rounded-md bg-rose-50 p-2.5 text-sm text-rose-800">{error}</p>}
                        <div className="flex justify-end gap-2">
                            <button type="button" onClick={close} disabled={busy} className="rounded-md border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 disabled:opacity-50" data-autofocus>
                                {Object.keys(completed).length ? 'Close' : 'Cancel'}
                            </button>
                            <button type="button" onClick={submit} disabled={busy} className="rounded-md bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-60">
                                {busy ? (nextActive ? 'Making active…' : 'Making inactive…') : error ? 'Retry' : actionLabel}
                            </button>
                        </div>
                    </footer>
                </DialogPanel>
            </div>
        </Dialog>
    );
}
