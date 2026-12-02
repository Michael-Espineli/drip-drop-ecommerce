import React, { useContext, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { collection, getDocsFromServer } from "firebase/firestore";
import { ArrowPathIcon } from "@heroicons/react/24/outline";
import WorkspaceHeader from "../../../components/workspace/WorkspaceHeader";
import { workspaceButtonClass } from "../../../components/workspace/workspaceStyles";
import { Context } from "../../../context/AuthContext";
import useCompanyPermissions from "../../../hooks/useCompanyPermissions";
import { compareCompanyUsersByName, getCompanyUserDisplayName } from "../../../utils/companyUsers";
import { db } from "../../../utils/config";
import { userFacingErrorMessage } from "../../../utils/permissionErrors";
import {
    activeOnboardingTemplateItems,
    companyUserOnboardingItemsRef,
    onboardingTemplateItemsRef,
    readOnboardingTemplate,
    readUserOnboardingChecklist,
    sortOnboardingItems,
} from "../../../utils/userOnboarding";

const cellStyles = {
    Complete: "bg-emerald-50 text-emerald-700",
    Open: "bg-amber-50 text-amber-800",
    Missing: "bg-slate-100 text-slate-700",
};
const filterClass = "block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900";

function buildMatrix(template, users, checklists) {
    const activeSteps = activeOnboardingTemplateItems(template).map((step) => ({ ...step, active: true }));
    const activeIds = new Set(activeSteps.map((step) => step.id));
    const previouslyAssigned = new Map();
    const rows = users.map((user, index) => {
        const checklist = checklists[index];
        if (checklist.status === "rejected") return { user, progress: "Unavailable" };

        const items = new Map();
        for (const item of readUserOnboardingChecklist(checklist.value)) {
            const id = item.templateItemId || item.id;
            if (!activeIds.has(id) && !previouslyAssigned.has(id)) {
                previouslyAssigned.set(id, { id, name: item.name || "Unnamed step", sortOrder: item.sortOrder, active: false });
            }
            if (!items.has(id) || item.isComplete === true) items.set(id, item);
        }

        const total = new Set([...activeIds, ...items.keys()]).size;
        const complete = Array.from(items.values()).filter((item) => item.isComplete === true).length;
        const progress = !total ? "No steps" : complete === total ? "Complete" : items.size ? "In progress" : "Not started";
        return { user, items, complete, total, progress };
    });

    return { rows, columns: [...activeSteps, ...sortOnboardingItems(previouslyAssigned.values())] };
}

function MatrixTable({ rows, columns }) {
    return (
        <div role="region" aria-label="Onboarding progress table" tabIndex={0}
            className="max-h-[70vh] overflow-auto rounded-lg border border-slate-200 focus-visible:outline focus-visible:outline-blue-600">
            <table className="w-full border-separate border-spacing-0 text-sm">
                <caption className="sr-only">Onboarding progress by company user and checklist step</caption>
                <thead>
                    <tr>
                        <th scope="col" className="sticky left-0 top-0 z-30 min-w-[8.5rem] border-b border-r border-slate-200 bg-slate-100 px-3 py-3 text-left sm:min-w-[12rem]">User</th>
                        <th scope="col" className="sticky top-0 z-20 min-w-[8rem] border-b border-r border-slate-200 bg-slate-100 px-3 py-3 text-left">Progress</th>
                        {columns.map((step) => (
                            <th key={step.id} scope="col" className="sticky top-0 z-20 min-w-[9rem] border-b border-r border-slate-200 bg-slate-100 px-3 py-3 text-left align-top last:border-r-0">
                                <span className="block break-words">{step.name}</span>
                                {!step.active && <span className="block text-xs font-normal text-slate-500">Previously assigned</span>}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {rows.map(({ user, items, complete, total, progress }) => (
                        <tr key={user.id}>
                            <th scope="row" className="sticky left-0 z-10 max-w-[10rem] border-b border-r border-slate-200 bg-white px-3 py-2.5 text-left align-top sm:max-w-[14rem]">
                                <Link className="break-words font-semibold text-blue-700 hover:underline" to={`/company/companyUsers/${encodeURIComponent(user.id)}/onboarding`}>
                                    {getCompanyUserDisplayName(user)}
                                </Link>
                                {user.roleName && <span className="block break-words text-xs font-normal text-slate-500">{user.roleName}</span>}
                            </th>
                            {items ? <>
                                <td className="border-b border-r border-slate-200 px-3 py-2.5 align-top">
                                    <span className="block font-semibold text-slate-900">{complete} / {total}</span>
                                    <span className="text-xs text-slate-600">{progress}</span>
                                </td>
                                {columns.map((step) => {
                                    const item = items.get(step.id);
                                    const status = item ? (item.isComplete === true ? "Complete" : "Open") : (step.active ? "Missing" : "");
                                    return (
                                        <td key={step.id} className="border-b border-r border-slate-200 px-3 py-2.5 align-top last:border-r-0">
                                            {status ? <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-semibold ${cellStyles[status]}`}>{status}</span>
                                                : <span className="text-xs text-slate-500">Not assigned</span>}
                                        </td>
                                    );
                                })}
                            </> : (
                                <td colSpan={columns.length + 1} className="border-b border-slate-200 px-3 py-2.5 text-sm text-slate-600">Checklist unavailable</td>
                            )}
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

function OnboardingMatrix({ companyId }) {
    const { can } = useCompanyPermissions();
    const [matrix, setMatrix] = useState(null);
    const [loadError, setLoadError] = useState("");
    const [refresh, setRefresh] = useState(0);
    const [search, setSearch] = useState("");
    const [progressFilter, setProgressFilter] = useState("");

    useEffect(() => {
        if (!companyId) return undefined;
        let cancelled = false;
        setMatrix(null);
        setLoadError("");

        const loadMatrix = async () => {
            try {
                const [template, roster] = await Promise.all([
                    getDocsFromServer(onboardingTemplateItemsRef(companyId)),
                    getDocsFromServer(collection(db, "companies", companyId, "companyUsers")),
                ]);
                const users = roster.docs.map((entry) => ({ ...entry.data(), id: entry.id })).sort(compareCompanyUsersByName);
                const checklists = [];
                for (let offset = 0; offset < users.length && !cancelled; offset += 12) {
                    const chunk = users.slice(offset, offset + 12);
                    const results = await Promise.allSettled(chunk.map(({ id }) => getDocsFromServer(companyUserOnboardingItemsRef(companyId, id))));
                    checklists.push(...results);
                }
                if (!cancelled) setMatrix(buildMatrix(readOnboardingTemplate(template), users, checklists));
            } catch (error) {
                if (!cancelled) setLoadError(userFacingErrorMessage(error, "Could not load the onboarding matrix."));
            }
        };
        loadMatrix();
        return () => { cancelled = true; };
    }, [companyId, refresh]);

    const visibleRows = useMemo(() => {
        const term = search.trim().toLowerCase();
        return (matrix?.rows || []).filter(({ user, progress }) => (
            (!progressFilter || progressFilter === progress) &&
            getCompanyUserDisplayName(user).toLowerCase().includes(term)
        ));
    }, [matrix, progressFilter, search]);
    const isLoading = Boolean(companyId && !matrix && !loadError);

    return (
        <div className="min-h-screen space-y-4 bg-slate-50 px-2 py-4 text-slate-900 sm:space-y-6 sm:px-3 sm:py-6 lg:px-4">
            <WorkspaceHeader title="Onboarding Matrix" backLink={{ to: "/company/companyUsers", label: "Back to Users" }}
                description="Track active template steps and previously assigned work across company users."
                actions={<>
                    {can("900") && <Link to="/company/settings/user-onboarding-checklist" className={workspaceButtonClass({ tone: "slate" })}>Edit Company Template</Link>}
                    <button type="button" disabled={isLoading} onClick={() => setRefresh((current) => current + 1)} className={workspaceButtonClass({ tone: "blue" })}>
                        <ArrowPathIcon className="h-4 w-4" aria-hidden="true" /> Refresh
                    </button>
                </>}
            />
            <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
                {loadError ? <p role="alert" className="text-sm text-rose-700">{loadError}</p> : isLoading ? (
                    <p role="status" className="text-sm text-slate-600">Loading user checklists…</p>
                ) : matrix?.rows.length ? <>
                    <div className="flex flex-wrap items-end gap-3">
                        <label className="grid w-full gap-1 text-sm font-semibold sm:w-64">
                            Search users
                            <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} className={filterClass} />
                        </label>
                        <label className="grid gap-1 text-sm font-semibold">
                            Progress
                            <select value={progressFilter} onChange={(event) => setProgressFilter(event.target.value)} className={filterClass}>
                                <option value="">All progress</option>
                                {["Not started", "In progress", "Complete", "No steps", "Unavailable"].map((progress) => <option key={progress}>{progress}</option>)}
                            </select>
                        </label>
                        <p className="text-sm text-slate-600">{visibleRows.length} of {matrix.rows.length} users</p>
                    </div>
                    {visibleRows.length ? <MatrixTable rows={visibleRows} columns={matrix.columns} /> : (
                        <p className="text-sm text-slate-600">No users match the filters.</p>
                    )}
                </> : <p className="text-sm text-slate-600">No company users to show.</p>}
            </section>
        </div>
    );
}

export default function CompanyUserOnboardingMatrix() {
    const { recentlySelectedCompany } = useContext(Context);
    return <OnboardingMatrix key={recentlySelectedCompany} companyId={recentlySelectedCompany} />;
}
