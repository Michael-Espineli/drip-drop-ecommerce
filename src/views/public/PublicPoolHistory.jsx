import React, { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { httpsCallable } from 'firebase/functions';
import { functions } from '../../utils/config';
import { POOL_HISTORY_TOKEN_PATTERN } from '../../utils/poolHistoryShare';

const dayLabel = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const formatDate = (day) => dayLabel.format(new Date(`${day}T00:00:00Z`));
const RANGE_OPTIONS = [1, 7, 14, 30, 60];

function Measurements({ title, items, empty }) {
    return (
        <div className="min-w-0">
            <h3 className="font-semibold text-slate-900">{title}</h3>
            {items.length ? (
                <dl className="mt-1 divide-y divide-slate-100 text-sm">
                    {items.map(({ name, amount, unit }, index) => (
                        <div key={`${name}-${index}`} className="flex justify-between gap-3 py-2">
                            <dt className="min-w-0 break-words text-slate-600">{name}</dt>
                            <dd className="min-w-0 break-words text-right font-semibold tabular-nums text-slate-900">
                                {amount}{unit && <span className="ml-1 font-normal text-slate-500">{unit}</span>}
                            </dd>
                        </div>
                    ))}
                </dl>
            ) : <p className="mt-2 text-sm text-slate-500">{empty}</p>}
        </div>
    );
}

function History({ token }) {
    const validLink = POOL_HISTORY_TOKEN_PATTERN.test(token);
    const [range, setRange] = useState('');
    const [history, setHistory] = useState(null);
    const [status, setStatus] = useState(validLink ? 'loading' : 'unavailable');
    const [retry, setRetry] = useState(0);

    useEffect(() => {
        if (!validLink) return undefined;
        let cancelled = false;
        setStatus('loading');
        const options = range ? { days: Number(range) } : {};
        httpsCallable(functions, 'getPublicPoolHistory')({ token, ...options }).then(({ data }) => {
            if (cancelled) return;
            setHistory(data);
            setStatus('ready');
        }).catch((error) => {
            if (cancelled) return;
            setStatus(error.code === 'functions/not-found' ? 'unavailable' : 'error');
        });
        return () => { cancelled = true; };
    }, [range, retry, token, validLink]);

    const showHeader = history && status !== 'unavailable';
    const maxDays = history?.maxDays;
    const selectedRange = Number(range) < maxDays ? range : '';

    return (
        <main className="min-h-screen bg-slate-50 px-4 py-7 text-slate-900 sm:py-12">
            <div className="mx-auto max-w-3xl">
                <header className="rounded-xl border border-slate-200 border-t-4 border-t-blue-600 bg-white px-5 py-5 shadow-sm sm:px-7 sm:py-6">
                    <p className="text-sm font-semibold text-blue-700">Drip Drop</p>
                    <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">Pool Service History</h1>
                    {showHeader && <p className="mt-2 break-words text-base text-slate-600">{history.label}</p>}
                </header>

                {showHeader && (
                    <div className="flex flex-wrap items-center justify-between gap-3 py-4">
                        <p className="text-sm text-slate-600">{formatDate(history.fromDate)} – {formatDate(history.throughDate)}</p>
                        {maxDays > 1 && (
                            <label className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-700">
                                History range
                                <select value={selectedRange} onChange={(event) => setRange(event.target.value)} className="rounded-md border border-slate-300 bg-white px-3 py-2 font-normal text-slate-900">
                                    <option value="">Last {maxDays} days</option>
                                    {RANGE_OPTIONS.filter((days) => days < maxDays).map((days) => (
                                        <option key={days} value={days}>{days === 1 ? 'Today' : `Last ${days} days`}</option>
                                    ))}
                                </select>
                            </label>
                        )}
                    </div>
                )}

                {status === 'loading' && <p role="status" className="py-5 text-sm text-slate-600">Loading pool history…</p>}
                {status === 'unavailable' && <p role="status" className="py-5 text-sm text-slate-600">This pool history link is unavailable.</p>}
                {status === 'error' && (
                    <div className="flex flex-wrap items-center gap-3 py-5 text-sm">
                        <p role="alert" className="text-slate-700">Could not load pool history.</p>
                        <button type="button" onClick={() => setRetry((value) => value + 1)} className="rounded-md border border-blue-200 bg-white px-3 py-2 font-semibold text-blue-700 hover:bg-blue-50">Try Again</button>
                    </div>
                )}
                {status === 'ready' && (history.entries.length ? (
                    <div className="space-y-3">
                        {history.entries.map((entry, index) => (
                            <article key={`${entry.date}-${index}`} className="rounded-xl border border-slate-200 bg-white shadow-sm">
                                <h2 className="border-b border-slate-200 px-5 py-3 font-bold text-slate-950">
                                    <time dateTime={entry.date}>{formatDate(entry.date)}</time>
                                    {entry.time && <span className="ml-2 text-sm font-normal text-slate-500">{entry.time}</span>}
                                </h2>
                                <div className="grid gap-5 px-5 py-4 sm:grid-cols-2 sm:gap-8">
                                    <Measurements title="Water Readings" items={entry.readings} empty="No readings recorded." />
                                    <Measurements title="Chemical Dosages" items={entry.dosages} empty="No dosages recorded." />
                                </div>
                            </article>
                        ))}
                    </div>
                ) : (
                    <p className="rounded-xl border border-slate-200 bg-white p-5 text-sm text-slate-600">No readings or dosages were recorded in this range.</p>
                ))}
            </div>
        </main>
    );
}

export default function PublicPoolHistory() {
    const { hash } = useLocation();
    const token = hash.slice(1);
    useEffect(() => {
        const previousTitle = document.title;
        document.title = 'Pool Service History | Drip Drop';
        return () => { document.title = previousTitle; };
    }, []);
    return <History key={token} token={token} />;
}
