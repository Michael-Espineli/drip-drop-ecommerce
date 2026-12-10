import React, { useContext, useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { format } from 'date-fns';
import WorkspaceHeader from '../../../components/workspace/WorkspaceHeader';
import { workspaceButtonClass } from '../../../components/workspace/workspaceStyles';
import { Context } from '../../../context/AuthContext';
import useCompanyPermissions from '../../../hooks/useCompanyPermissions';
import { db } from '../../../utils/config';
import { userFacingErrorMessage } from '../../../utils/permissionErrors';
import {
    filterAndSortServiceStops,
    loadServiceStops,
    parseServiceDate,
    SERVICE_STOPS_PATH,
    UNFINISHED_STOPS_PATH,
} from '../../../utils/serviceStops/serviceStopList';

const PAGE_SIZE = 50;
const panelClass = 'rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] shadow-sm';
const controlClass = 'block min-h-[44px] w-full min-w-0 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-surface)] px-3 py-2 text-sm text-[var(--color-text)]';
const statusOptions = {
    all: 'All',
    unfinished: 'Not Finished',
    finished: 'Finished',
    skipped: 'Skipped',
    canceled: 'Canceled',
};
const statusTones = { unfinished: 'amber', finished: 'emerald', skipped: 'slate', canceled: 'rose' };
const sortOptions = { newest: 'Newest date first', oldest: 'Oldest date first', type: 'Service stop type (A–Z)' };

function ServiceDateRange({ from, to, onApply }) {
    const [error, setError] = useState('');
    const submit = (event) => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const start = fields.get('from');
        const end = fields.get('to');
        if (!parseServiceDate(start) || !parseServiceDate(end) || start > end) {
            setError('Choose a valid start and end date. The end date must be on or after the start date.');
            return;
        }
        setError('');
        onApply(start, end);
    };

    return (
        <form onSubmit={submit} className="space-y-2 border-b border-[var(--color-border)] pb-4">
            <div className="flex flex-wrap items-end gap-3">
                <label className="min-w-0 flex-1 basis-32 text-sm font-semibold sm:flex-none">
                    <span className="mb-1 block">Start date</span>
                    <input name="from" type="date" required defaultValue={from} className={controlClass} />
                </label>
                <label className="min-w-0 flex-1 basis-32 text-sm font-semibold sm:flex-none">
                    <span className="mb-1 block">End date</span>
                    <input name="to" type="date" required defaultValue={to} className={controlClass} />
                </label>
                <button type="submit" className={workspaceButtonClass({ className: 'min-h-[44px]' })}>Apply dates</button>
            </div>
            {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
        </form>
    );
}

function ServiceStopResults({ companyId, from, to, status, search, sort, page, onPageChange, returnTo, canManage }) {
    const [result, setResult] = useState(null);
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        if (!companyId) return undefined;
        let active = true;
        loadServiceStops(db, companyId, { from, to, isActive: () => active }).then((rows) => {
            if (active) setResult({ rows });
        }, (error) => {
            if (active) setResult({ error: userFacingErrorMessage(error, 'Could not load service stops. Try again.') });
        });
        return () => { active = false; };
    }, [companyId, from, to, attempt]);

    const stops = useMemo(() => (
        filterAndSortServiceStops(result?.rows || [], { status, search, sort })
    ), [result, status, search, sort]);

    const refresh = () => {
        setResult(null);
        setAttempt((count) => count + 1);
    };

    if (!result) {
        return <p className={`${panelClass} p-4 text-sm`} role="status">Loading service stops…</p>;
    }
    if (result.error) {
        return (
            <div className={`${panelClass} flex flex-wrap items-center justify-between gap-3 p-4`}>
                <p role="alert" className="text-sm">{result.error}</p>
                <button type="button" onClick={refresh} className={workspaceButtonClass()}>Retry</button>
            </div>
        );
    }

    const lastPage = Math.max(1, Math.ceil(stops.length / PAGE_SIZE));
    const currentPage = Math.min(page, lastPage);
    const offset = (currentPage - 1) * PAGE_SIZE;
    const visibleStops = stops.slice(offset, offset + PAGE_SIZE);

    return (
        <section aria-label="Service stop results" className={panelClass}>
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                <p role="status" className="text-sm text-[var(--color-text-subtle)]">
                    {stops.length ? `${offset + 1}–${offset + visibleStops.length} of ${stops.length} stops` : 'No stops match these filters.'}
                </p>
                <button type="button" onClick={refresh} className={workspaceButtonClass({ tone: 'slate' })}>Refresh</button>
            </div>
            {visibleStops.length > 0 && (
                <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-left text-sm">
                        <thead className="border-y border-[var(--color-border)] bg-surface-soft text-[var(--color-text-subtle)]">
                            <tr>
                                {['Date', 'Customer / Address', 'Technician', 'Service Stop Type', 'Status', 'Actions'].map((label) => (
                                    <th key={label} scope="col" className="px-4 py-2.5 font-semibold">{label}</th>
                                ))}
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--color-border)]">
                            {visibleStops.map((stop) => {
                                const detailsPath = `${SERVICE_STOPS_PATH}/detail/${encodeURIComponent(stop.id)}`;
                                const name = stop.customerName || stop.streetAddress || 'Service stop';
                                return (
                                    <tr key={stop.id}>
                                        <td className="whitespace-nowrap px-4 py-3">{stop.serviceDate ? format(stop.serviceDate, 'PP') : 'Unscheduled'}</td>
                                        <td className="min-w-[10rem] px-4 py-3">
                                            <div className="font-medium">{stop.customerName || '—'}</div>
                                            {stop.streetAddress && <div className="text-xs text-[var(--color-text-subtle)]">{stop.streetAddress}</div>}
                                        </td>
                                        <td className="px-4 py-3">{stop.technician || 'Unassigned'}</td>
                                        <td className="px-4 py-3">{stop.type || 'Unspecified'}</td>
                                        <td className="whitespace-nowrap px-4 py-3">
                                            <span className={`workspace-status workspace-status-${statusTones[stop.statusGroup]}`}>
                                                {stop.statusLabel}
                                            </span>
                                        </td>
                                        <td className="px-4 py-3">
                                            <div className="flex flex-wrap items-center gap-2">
                                                <Link to={detailsPath} state={{ serviceStopsReturn: returnTo }} aria-label={`View Details for ${name}`} className={workspaceButtonClass({ tone: 'slate', className: 'whitespace-nowrap' })}>
                                                    View Details
                                                </Link>
                                                {canManage && stop.statusGroup === 'unfinished' && (
                                                    <Link to={detailsPath} state={{ serviceStopsReturn: returnTo, editServiceStop: true }} aria-label={`Manage ${name}`} className={workspaceButtonClass()}>
                                                        Manage
                                                    </Link>
                                                )}
                                            </div>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}
            {lastPage > 1 && (
                <div className="flex flex-wrap items-center justify-end gap-3 border-t border-[var(--color-border)] p-3">
                    <button type="button" disabled={currentPage === 1} onClick={() => onPageChange(currentPage - 1)} className={workspaceButtonClass({ tone: 'slate' })}>Previous page</button>
                    <span className="text-sm">Page {currentPage} of {lastPage}</span>
                    <button type="button" disabled={currentPage === lastPage} onClick={() => onPageChange(currentPage + 1)} className={workspaceButtonClass({ tone: 'slate' })}>Next page</button>
                </div>
            )}
        </section>
    );
}

export default function ServiceStops({ unfinishedOnly = false }) {
    const { recentlySelectedCompany } = useContext(Context);
    const { can } = useCompanyPermissions();
    const { pathname, search: locationSearch } = useLocation();
    const [params, setParams] = useSearchParams();
    const today = format(new Date(), 'yyyy-MM-dd');
    const start = params.get('from');
    const end = params.get('to');
    const validRange = parseServiceDate(start) && parseServiceDate(end) && start <= end;
    const from = unfinishedOnly ? null : validRange ? start : today;
    const to = unfinishedOnly ? null : validRange ? end : today;
    const selectedStatus = params.get('status');
    const status = unfinishedOnly ? 'unfinished' : Object.hasOwn(statusOptions, selectedStatus) ? selectedStatus : 'all';
    const selectedSort = params.get('sort');
    const sort = Object.hasOwn(sortOptions, selectedSort) ? selectedSort : unfinishedOnly ? 'oldest' : 'newest';
    const page = Math.max(1, parseInt(params.get('page'), 10) || 1);
    const search = params.get('q') || '';

    const updateParams = (changes) => {
        const next = new URLSearchParams(params);
        for (const [key, value] of Object.entries({ page: '', ...changes })) {
            if (value) next.set(key, value);
            else next.delete(key);
        }
        setParams(next, { replace: true });
    };

    return (
        <div className="min-h-screen space-y-4 p-4 sm:p-6">
            <WorkspaceHeader
                title={unfinishedOnly ? 'Unfinished Stops' : 'Service Stops'}
                backLink={unfinishedOnly ? { to: SERVICE_STOPS_PATH, label: 'Service Stops' } : undefined}
                actions={!unfinishedOnly && (
                    <div className="flex flex-wrap gap-2">
                        <Link to={UNFINISHED_STOPS_PATH} className={workspaceButtonClass()}>Unfinished Stops</Link>
                        {can('242') && <Link to={`${SERVICE_STOPS_PATH}/createNew`} className={workspaceButtonClass({ tone: 'emerald' })}>Create New</Link>}
                    </div>
                )}
            />

            <section aria-label="Service stop filters" className={`${panelClass} space-y-4 p-4`}>
                {!unfinishedOnly && (
                    <ServiceDateRange key={`${from}:${to}`} from={from} to={to} onApply={(from, to) => updateParams({ from, to })} />
                )}
                <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_repeat(2,minmax(0,1fr))]">
                    <label className="min-w-0 text-sm font-semibold">
                        <span className="mb-1 block">Search</span>
                        <input type="search" value={search} onChange={(event) => updateParams({ q: event.target.value })} placeholder="Customer, technician, address, or type" className={controlClass} />
                    </label>
                    {!unfinishedOnly && (
                        <label className="min-w-0 text-sm font-semibold">
                            <span className="mb-1 block">Status</span>
                            <select value={status} onChange={(event) => updateParams({ status: event.target.value })} className={controlClass}>
                                {Object.entries(statusOptions).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                            </select>
                        </label>
                    )}
                    <label className="min-w-0 text-sm font-semibold">
                        <span className="mb-1 block">Sort by</span>
                        <select value={sort} onChange={(event) => updateParams({ sort: event.target.value })} className={controlClass}>
                            {Object.entries(sortOptions).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                        </select>
                    </label>
                </div>
            </section>

            <ServiceStopResults
                key={`${recentlySelectedCompany}:${from}:${to}`}
                companyId={recentlySelectedCompany}
                from={from}
                to={to}
                status={status}
                search={search}
                sort={sort}
                page={page}
                onPageChange={(nextPage) => updateParams({ page: nextPage })}
                returnTo={{ pathname, search: locationSearch }}
                canManage={can('244') || can('246')}
            />
        </div>
    );
}
