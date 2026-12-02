import React, { useContext, useEffect, useState } from "react";
import { collection, doc, getDoc, getDocs, limit, query, where } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { Link } from "react-router-dom";
import { MapIcon } from "@heroicons/react/24/outline";
import { format } from "date-fns";
import WorkspaceSectionHeader from "../../../components/workspace/WorkspaceSectionHeader";
import { workspaceButtonClass } from "../../../components/workspace/workspaceStyles";
import { Context } from "../../../context/AuthContext";
import { db, functions } from "../../../utils/config";
import { userFacingErrorMessage } from "../../../utils/permissionErrors";
import {
    isRouteContractor, routeHasClosed, routeHasStarted, routeMileageMode,
    useRequireEmployeeRouteMileage, useRouteMileagePreference,
} from "../../../utils/routeMileage";
import RouteMileageControls from "./RouteMileageControls";

function MyRouteForDate({ companyId, uid, day, isToday, accessWorkerType }) {
    const [result, setResult] = useState(null);
    const [readError, setReadError] = useState("");
    const [preparing, setPreparing] = useState(false);
    const [prepareError, setPrepareError] = useState("");
    const required = useRequireEmployeeRouteMileage(companyId);
    const preference = useRouteMileagePreference();
    const type = result?.workerType || accessWorkerType;
    const mode = routeMileageMode(type, required, preference.showPrompts);
    const route = result?.route;

    useEffect(() => {
        let current = true;
        const start = new Date(day + "T00:00:00");
        const end = new Date(start);
        end.setDate(end.getDate() + 1);
        const ownRecords = (name, dateField, ...constraints) => query(
            collection(db, "companies", companyId, name),
            where("techId", "==", uid), where(dateField, ">=", start), where(dateField, "<", end), ...constraints
        );
        const load = async () => {
            const [routes, member] = await Promise.all([
                getDocs(ownRecords("activeRoutes", "date")),
                getDocs(query(collection(db, "companies", companyId, "companyUsers"), where("userId", "==", uid), limit(1)))
                    .catch(() => null),
            ]);
            const selectedRoute = routes.docs.map((row) => ({ ...row.data(), id: row.id }))
                .filter((item) => !item.duplicateOf)
                .sort((a, b) => Number(routeHasStarted(b) || routeHasClosed(b)) - Number(routeHasStarted(a) || routeHasClosed(a)) ||
                    Number(b.totalStops || 0) - Number(a.totalStops || 0) || a.id.localeCompare(b.id))[0];
            const stops = !selectedRoute && isToday ? await getDocs(ownRecords("serviceStops", "serviceDate", limit(1))) : null;
            if (current) setResult({ route: selectedRoute, hasStops: Boolean(stops?.docs.length), workerType: member?.docs[0]?.data().workerType });
        };
        load().catch((error) => {
            if (current) setReadError(userFacingErrorMessage(error, "Could not load your route for this date."));
        });
        return () => { current = false; };
    }, [companyId, day, isToday, uid]);

    const prepare = async () => {
        if (preparing) return;
        setPreparing(true);
        setPrepareError("");
        try {
            const response = await httpsCallable(functions, "ensureOwnTechnicianRoute")({
                companyId, serviceDateMillis: new Date(day + "T12:00:00").getTime(),
                timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            });
            const snapshot = await getDoc(doc(db, "companies", companyId, "activeRoutes", response.data.routeId));
            if (!snapshot.exists()) throw new Error("The prepared route is unavailable.");
            setResult((current) => ({ ...current, route: { ...snapshot.data(), id: snapshot.id } }));
        } catch (error) {
            setPrepareError(userFacingErrorMessage(error, "Could not prepare your route."));
        } finally {
            setPreparing(false);
        }
    };

    if (readError) return <p className="text-sm text-rose-700" role="alert">{readError}</p>;
    if (!result) return <p className="text-sm text-theme-muted" role="status">Loading route…</p>;
    if (!route) return result.hasStops ? (
        <div className="space-y-2">
            <button type="button" disabled={preparing} onClick={prepare} className={workspaceButtonClass()}>
                {preparing ? "Opening Route…" : "Open Today’s Route"}
            </button>
            {prepareError && <p role="alert" className="text-sm text-rose-700">{prepareError}</p>}
        </div>
    ) : <p className="text-sm text-theme-muted">No route for this date.</p>;

    const started = routeHasStarted(route);
    const closed = routeHasClosed(route);
    return (
        <div className="space-y-3">
            <div>
                <p className="font-semibold text-theme">{route.name || "My Route"}</p>
                <p className="text-sm text-theme-muted">
                    {closed ? "Finished" : started ? "In progress" : "Ready to start"} · {route.finishedStops || 0} of {route.totalStops || 0} stops complete
                </p>
            </div>
            <RouteMileageControls
                key={route.id} route={route} companyId={companyId} mode={mode}
                canStart={isToday && !route.startTime && !started} canFinish={started}
                hidePrompts={isRouteContractor(type) ? () => preference.save(false) : undefined}
                onChanged={(patch) => setResult((current) => ({ ...current, route: { ...current.route, ...patch } }))}
            />
        </div>
    );
}

export default function MyRoutePanel() {
    const { recentlySelectedCompany: companyId, user, companyUserAccess } = useContext(Context);
    const today = format(new Date(), "yyyy-MM-dd");
    const [day, setDay] = useState(today);
    if (!companyId || !user?.uid) return null;
    return (
        <section aria-label="My Route" className="overflow-hidden rounded-lg border border-theme bg-surface">
            <WorkspaceSectionHeader title="My Route" icon={MapIcon}
                actions={<Link to="/company/profile" className={workspaceButtonClass({ tone: "slate" })}>Work History</Link>} />
            <div className="space-y-3 p-4">
                <label className="flex flex-wrap items-center gap-2 text-sm font-semibold text-theme">
                    Route Date
                    <input type="date" value={day} max={today} className="rounded-md border border-theme bg-surface px-3 py-2"
                        onChange={(event) => { if (event.target.value && event.target.value <= today) setDay(event.target.value); }} />
                </label>
                <MyRouteForDate key={`${companyId}:${user.uid}:${day}`} companyId={companyId} uid={user.uid} day={day}
                    isToday={day === today} accessWorkerType={companyUserAccess?.workerType} />
            </div>
        </section>
    );
}
