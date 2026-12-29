import React, { useContext, useEffect, useState } from "react";
import { collection, doc, getDoc, getDocs, limit, onSnapshot, query, where } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { Link } from "react-router-dom";
import { MapIcon } from "@heroicons/react/24/outline";
import { format } from "date-fns";
import WorkspaceSectionHeader from "../../../components/workspace/WorkspaceSectionHeader";
import { workspaceButtonClass } from "../../../components/workspace/workspaceStyles";
import { Context } from "../../../context/AuthContext";
import { db, functions } from "../../../utils/config";
import { userFacingErrorMessage } from "../../../utils/permissionErrors";
import { isCancelledVisit } from "../../../utils/plannedVisitSchedule";
import { formatAddressLabel } from "../../../utils/customerLocationData";
import {
    isRouteContractor, routeHasClosed, routeHasStarted, routeMileageMode,
    useRequireEmployeeRouteMileage, useRouteMileagePreference,
} from "../../../utils/routeMileage";
import RouteMileageControls from "./RouteMileageControls";
import { finishAssignedStop, isAssignedStopFinished } from "./assignedRouteStops";
import { MANAGEMENT_ROUTES_FEATURE_FLAG_ID } from "../../../utils/models/FeatureFlag";
import useCompanyPermissions from "../../../hooks/useCompanyPermissions";
import ManagementRideAlong from "./ManagementRideAlong";

function AssignedStop({ companyId, uid, stop }) {
    const [policy, setPolicy] = useState(null);
    const [photo, setPhoto] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const finished = isAssignedStopFinished(stop);
    const status = stop.operationStatus || stop.status;
    const held = stop.agreementServiceHold != null;
    const address = typeof stop.address === "string" ? stop.address : formatAddressLabel(stop.address || {});
    const canFinish = !finished && !held && !isCancelledVisit(status) && !stop.followUpServiceStopId;
    const needsPhoto = policy?.requirePhoto && !stop.photoUrls?.length;

    const prepare = async () => {
        setError("");
        setBusy(true);
        try {
            const response = await httpsCallable(functions, "getTechnicianStopCompletionPolicy")({ companyId, serviceStopId: stop.id });
            setPolicy(response.data);
        } catch (failure) {
            setError(userFacingErrorMessage(failure, "Could not open stop completion."));
        } finally {
            setBusy(false);
        }
    };

    const finish = async () => {
        setError("");
        setBusy(true);
        try {
            await finishAssignedStop(companyId, uid, stop, policy, needsPhoto ? photo : null);
            setPolicy(null);
            setPhoto(null);
        } catch (failure) {
            setError(userFacingErrorMessage(failure));
        } finally {
            setBusy(false);
        }
    };

    return (
        <li className="space-y-2 rounded-md border border-theme p-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                    <p className="text-sm font-semibold text-theme">{stop.customerName || stop.name || stop.type || "Service Stop"}</p>
                    {address && <p className="text-sm text-theme-muted">{address}</p>}
                    {stop.description && <p className="whitespace-pre-line text-sm text-theme-muted">{stop.description}</p>}
                    <p className="text-sm text-theme-muted">{held ? "On hold" : status || "Not Finished"}</p>
                </div>
                {canFinish && !policy && (
                    <button type="button" className={workspaceButtonClass()} disabled={busy} onClick={prepare}>Finish Stop</button>
                )}
            </div>
            {canFinish && policy && (
                <div className="space-y-2">
                    {needsPhoto && (
                        <label className="block text-sm font-semibold text-theme">Photo required to finish
                            <input className="block w-full" type="file" accept="image/*" disabled={busy}
                                onChange={(event) => setPhoto(event.target.files?.[0] || null)} />
                        </label>
                    )}
                    <div className="flex flex-wrap gap-2">
                        <button type="button" className={workspaceButtonClass()} disabled={busy || (needsPhoto && !photo)} onClick={finish}>
                            {busy ? "Finishing…" : "Confirm Finish"}
                        </button>
                        <button type="button" className={workspaceButtonClass({ tone: "slate" })} disabled={busy}
                            onClick={() => { setPolicy(null); setPhoto(null); setError(""); }}>Cancel</button>
                    </div>
                </div>
            )}
            {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
        </li>
    );
}

function MyRouteForDate({ companyId, uid, day, isToday, accessWorkerType, canTrain }) {
    const [result, setResult] = useState(null);
    const [readError, setReadError] = useState("");
    const [preparing, setPreparing] = useState(false);
    const [prepareError, setPrepareError] = useState("");
    const [stops, setStops] = useState(null);
    const [stopError, setStopError] = useState("");
    const [showTraining, setShowTraining] = useState(false);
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
            if (current) setResult({ route: selectedRoute, workerType: member?.docs[0]?.data().workerType });
        };
        load().catch((error) => {
            if (current) setReadError(userFacingErrorMessage(error, "Could not load your route for this date."));
        });
        const stopListening = onSnapshot(ownRecords("serviceStops", "serviceDate"), (snapshot) => {
            if (!current) return;
            setStopError("");
            setStops(snapshot.docs.map(row => ({ ...row.data(), id: row.id })).filter(stop => stop.techId === uid));
        }, error => {
            if (!current) return;
            setStops([]);
            setStopError(userFacingErrorMessage(error, "Could not load your assigned stops."));
        });
        return () => { current = false; stopListening(); };
    }, [companyId, day, uid]);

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

    const started = route && routeHasStarted(route);
    const closed = route && routeHasClosed(route);
    const stopOrder = new Map((route?.order || []).map(entry => [entry.serviceStopId, entry.order]));
    const orderedStops = [...(stops || [])].sort((a, b) => (stopOrder.get(a.id) ?? Infinity) - (stopOrder.get(b.id) ?? Infinity));
    return (
        <div className="space-y-3">
            {readError && <p role="alert" className="text-sm text-rose-700">{readError}</p>}
            {!result && !readError && <p role="status" className="text-sm text-theme-muted">Loading route…</p>}
            {result && !route && orderedStops.some(stop => !isAssignedStopFinished(stop) && !isCancelledVisit(stop.operationStatus || stop.status) && !stop.agreementServiceHold) && (
                <button type="button" disabled={preparing} onClick={prepare} className={workspaceButtonClass()}>
                    {preparing ? "Opening Route…" : "Prepare Route"}
                </button>
            )}
            {prepareError && <p role="alert" className="text-sm text-rose-700">{prepareError}</p>}
            {route && (
                <>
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
                    {canTrain && isToday && started && !closed && <button type="button" className={workspaceButtonClass({ tone: "slate" })}
                        onClick={() => setShowTraining(true)}>Add Trainee</button>}
                    {canTrain && showTraining && <ManagementRideAlong mode="training" routeId={route.id} companyId={companyId} uid={uid}
                        onClose={() => setShowTraining(false)} />}
                </>
            )}
            {stopError && <p role="alert" className="text-sm text-rose-700">{stopError}</p>}
            {stops && !stops.length && !stopError && <p className="text-sm text-theme-muted">No assigned stops for this date.</p>}
            {orderedStops.length > 0 && (
                <ul className="space-y-2" aria-label="Assigned stops">
                    {orderedStops.map(stop => <AssignedStop key={stop.id} companyId={companyId} uid={uid} stop={stop} />)}
                </ul>
            )}
        </div>
    );
}

export default function MyRoutePanel() {
    const { recentlySelectedCompany: companyId, user, companyUserAccess, featureFlagsLoaded, isFeatureEnabled } = useContext(Context);
    const { can } = useCompanyPermissions();
    const today = format(new Date(), "yyyy-MM-dd");
    const [day, setDay] = useState(today);
    const [showRideAlongs, setShowRideAlongs] = useState(false);
    const ridesEnabled = featureFlagsLoaded && isFeatureEnabled?.(MANAGEMENT_ROUTES_FEATURE_FLAG_ID);
    if (!companyId || !user?.uid) return null;
    return (
        <section aria-label="My Route" className="overflow-hidden rounded-lg border border-theme bg-surface">
            <WorkspaceSectionHeader title="My Route" icon={MapIcon}
                actions={<div className="flex flex-wrap gap-2">
                    {ridesEnabled && <button type="button" className={workspaceButtonClass({ tone: "slate" })} onClick={() => setShowRideAlongs(true)}>Ride-Alongs</button>}
                    <Link to="/company/profile" className={workspaceButtonClass({ tone: "slate" })}>Work History</Link>
                </div>} />
            <div className="space-y-3 p-4">
                <label className="flex flex-wrap items-center gap-2 text-sm font-semibold text-theme">
                    Route Date
                    <input type="date" value={day} className="rounded-md border border-theme bg-surface px-3 py-2"
                        onChange={(event) => { if (event.target.value) setDay(event.target.value); }} />
                </label>
                <MyRouteForDate key={`${companyId}:${user.uid}:${day}`} companyId={companyId} uid={user.uid} day={day}
                    isToday={day === today} accessWorkerType={companyUserAccess?.workerType} canTrain={ridesEnabled && can("248")} />
            </div>
            {ridesEnabled && showRideAlongs && <ManagementRideAlong companyId={companyId} uid={user.uid} onClose={() => setShowRideAlongs(false)} />}
        </section>
    );
}
