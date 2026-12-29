import React from 'react';
import { Link } from 'react-router-dom';

const iconTones = {
    slate: 'text-slate-500',
    blue: 'text-blue-600',
    emerald: 'text-emerald-600',
    amber: 'text-amber-600',
    rose: 'text-rose-600',
};

export default function PulseMetric({ icon: Icon, label, value, helper, tone = 'slate', to, projection }) {
    const content = (
        <>
            <div className="flex items-start gap-2">
                <Icon aria-hidden="true" className={`h-4 w-4 shrink-0 ${iconTones[tone] || iconTones.slate}`} />
                <p className="text-xs font-bold uppercase tracking-wide text-slate-500">{label}</p>
            </div>
            <p className="mt-2 break-words text-2xl font-bold leading-none text-slate-950">{value}</p>
            {helper && <p className="mt-1 text-xs font-semibold text-slate-500">{helper}</p>}
            {projection && <div className="mt-auto pt-3">
                <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1 border-t border-slate-200 pt-2 text-xs">
                    <span className="font-medium text-slate-600">{projection.label}</span>
                    <span className="font-semibold tabular-nums text-slate-800">{projection.value}</span>
                </div>
            </div>}
        </>
    );

    const className = 'flex min-w-0 flex-col rounded-md border border-slate-200 px-3 py-3';
    if (to) {
        return <Link to={to} className={`${className} transition hover:border-blue-200 hover:bg-blue-50/60 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2`}>
            {content}
        </Link>;
    }
    return <div role="group" aria-label={label} className={className}>{content}</div>;
}
