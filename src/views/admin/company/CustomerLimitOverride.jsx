import React, { useState } from 'react';
import useCustomerLimitOverride from '../../../hooks/useCustomerLimitOverride';

const fieldClass = 'w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100';

export default function CustomerLimitOverride({ override, saving, onSave }) {
    const savedMode = override?.mode ?? 'off';
    const [mode, setMode] = useState(savedMode);
    const [throughDate, setThroughDate] = useState(override?.throughDate ?? '');
    const isWaived = useCustomerLimitOverride(override);
    const isDated = mode === 'until';
    const changed = mode !== savedMode || (isDated && throughDate !== override?.throughDate);

    const save = (event) => {
        event.preventDefault();
        if (saving || !changed || (isDated && !throughDate)) return;
        onSave(isDated ? { mode, throughDate } : { mode });
    };

    return (
        <form onSubmit={save} className="space-y-3 rounded-lg border border-slate-800/60 bg-slate-900/40 p-3">
            <div>
                <label htmlFor="customer-limit-override" className="block text-sm font-semibold text-slate-200">
                    Customer Limit Override
                </label>
                <p className="mt-1 text-xs text-slate-400">Waive this company’s active-customer limit at no extra charge.</p>
            </div>
            <select id="customer-limit-override" value={mode} onChange={(event) => setMode(event.target.value)} disabled={saving} className={fieldClass}>
                <option value="off">Off</option>
                <option value="on">On</option>
                <option value="until">Until Date</option>
            </select>
            {isDated && (
                <div>
                    <label htmlFor="customer-limit-through-date" className="mb-1 block text-sm font-semibold text-slate-200">
                        Last day of override
                    </label>
                    <input id="customer-limit-through-date" type="date" value={throughDate} onChange={(event) => setThroughDate(event.target.value)} disabled={saving} required className={fieldClass} />
                    <p className="mt-1 text-xs text-slate-400">Applies through the end of the selected day in the company’s time zone.</p>
                </div>
            )}
            {savedMode === 'until' && !isWaived && (
                <p className="text-sm text-amber-300">Override expired. The subscription limit applies.</p>
            )}
            <button type="submit" disabled={saving || !changed || (isDated && !throughDate)} className="rounded-md bg-[#efb12f] px-3 py-2 text-sm font-semibold text-slate-950 disabled:cursor-not-allowed disabled:opacity-60">
                Save Customer Limit Override
            </button>
        </form>
    );
}
