import React, { useEffect, useState } from "react";
import { workspaceButtonClass } from "../../../components/workspace/workspaceStyles";
import { userFacingErrorMessage } from "../../../utils/permissionErrors";
import { endReading, loadRouteVehicles, routeHasClosed, routeVehicleSelection, startReading, updateRouteMileage } from "../../../utils/routeMileage";
import PersonalVehicleForm from "./PersonalVehicleForm";

const actionLabels = { start: "Start Route", finish: "Finish Route", mileage: "Save Mileage" };
const inputClass = "w-full rounded-md border border-theme bg-surface px-3 py-2 text-sm text-theme";

const withVehicle = (draft, selection, options) => {
    const suggested = options.find((option) => option.selection === selection)?.previousMileage ?? "";
    const canPrefill = !draft.startEdited && draft.savedStart === "";
    return { ...draft, vehicleSelection: selection, startMileage: canPrefill ? suggested : draft.startMileage };
};

export default function RouteMileageControls({
    companyId, route, mode, canStart = false, canFinish = false, allowNotes = false,
    hidePrompts, onChanged,
}) {
    const closed = routeHasClosed(route);
    const [action, setAction] = useState("");
    const [draft, setDraft] = useState({});
    const [mileageVisible, setMileageVisible] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [needsMileage, setNeedsMileage] = useState(false);
    const [vehicles, setVehicles] = useState(null);
    const [vehicleError, setVehicleError] = useState("");
    const [editingPersonalVehicle, setEditingPersonalVehicle] = useState(false);
    const [vehicleRevision, setVehicleRevision] = useState(0);
    const required = action === "finish" && (mode === "required" || needsMileage);
    const showMileage = Boolean(action) && (action === "mileage" || required || mileageVisible);
    const showEnd = action === "finish" || closed;
    const hasCompleteMileage = startReading(route) !== "" && endReading(route) !== "";
    const attachedVehicle = routeVehicleSelection(route);
    const vehicleChange = typeof draft.vehicleSelection === "string" && draft.vehicleSelection !== attachedVehicle
        ? { vehicleSelection: draft.vehicleSelection || "none" } : {};

    useEffect(() => {
        if (!showMileage) return undefined;
        let current = true;
        setVehicles(null);
        setVehicleError("");
        loadRouteVehicles(companyId, route.id).then((result) => {
            if (!current) return;
            setVehicles(result);
            setDraft((previous) => withVehicle(previous, previous.vehicleSelection, result.options));
        }).catch((problem) => {
            if (current) setVehicleError(userFacingErrorMessage(problem, "Could not load route vehicles."));
        });
        return () => { current = false; };
    }, [companyId, route.id, showMileage, vehicleRevision]);

    const submit = async (nextAction, fields) => {
        if (saving) return;
        setError("");
        setNotice("");
        setSaving(true);
        try {
            const updated = await updateRouteMileage(companyId, route.id, nextAction, fields);
            onChanged(updated);
            setAction("");
            setNeedsMileage(false);
            setNotice(nextAction === "mileage" ? "Mileage saved." : nextAction === "start" ? "Route started." : "Route finished.");
        } catch (problem) {
            const message = ["functions/failed-precondition", "functions/invalid-argument"].includes(problem.code)
                ? userFacingErrorMessage(problem) : userFacingErrorMessage(problem, "Could not save the route.");
            if (nextAction === "finish" && /requires both starting and ending mileage/i.test(message)) {
                setNeedsMileage(true);
                setAction("finish");
            }
            setError(message);
        } finally {
            setSaving(false);
        }
    };

    const begin = (nextAction, enterMileage = false) => {
        setError("");
        setNotice("");
        setDraft({
            startMileage: startReading(route), savedStart: startReading(route), endMileage: endReading(route),
            completionNotes: route.completionNotes || "", vehicleSelection: attachedVehicle, startEdited: false,
        });
        setMileageVisible(enterMileage || mode === "prompt" || mode === "required");
        if (enterMileage || nextAction === "mileage" || mode !== "optional" || (nextAction === "finish" && (allowNotes || needsMileage))) {
            setAction(nextAction);
        } else {
            submit(nextAction, {});
        }
    };

    const dismissPrompts = async () => {
        setError("");
        setSaving(true);
        try {
            await hidePrompts();
            setMileageVisible(false);
        } catch (problem) {
            setError(userFacingErrorMessage(problem, "Could not save your mileage preference."));
        } finally {
            setSaving(false);
        }
    };

    const save = (event) => {
        event.preventDefault();
        const fields = { ...vehicleChange };
        if (showMileage) {
            for (const field of showEnd ? ["startMileage", "endMileage"] : ["startMileage"]) {
                const value = draft[field];
                const saved = field === "startMileage" ? startReading(route) : endReading(route);
                if (value !== "" && (saved === "" || Number(value) !== Number(saved))) fields[field] = Number(value);
            }
        }
        if (allowNotes && action !== "start") fields.completionNotes = draft.completionNotes;
        submit(action, fields);
    };

    const mileageInput = (field, label) => (
        <label className="space-y-1 text-sm font-semibold text-theme">
            <span>{label}</span>
            <input type="number" min="0" step="any" required={required} value={draft[field]}
                onChange={(event) => setDraft({
                    ...draft, [field]: event.target.value, startEdited: draft.startEdited || field === "startMileage",
                })} className={inputClass} />
        </label>
    );

    return (
        <div className="space-y-2">
            {route.vehicleLabel && <p className="text-sm text-theme-muted">Vehicle · {route.vehicleLabel}</p>}
            {!action ? (
                <div className="flex flex-wrap gap-2">
                    {canStart && !closed && <button type="button" disabled={saving} className={workspaceButtonClass()} onClick={() => begin("start")}>Start Route</button>}
                    {canFinish && !closed && <button type="button" disabled={saving} className={workspaceButtonClass({ tone: "emerald" })} onClick={() => begin("finish")}>Finish Route</button>}
                    {canFinish && !closed && mode === "optional" && <button type="button" disabled={saving}
                        className={workspaceButtonClass({ tone: "slate" })} onClick={() => begin("finish", true)}>Finish with Mileage</button>}
                    <button type="button" disabled={saving} className={workspaceButtonClass({ tone: "slate" })} onClick={() => begin("mileage")}>
                        {hasCompleteMileage ? "Edit Mileage" : "Vehicle & Mileage"}
                    </button>
                </div>
            ) : editingPersonalVehicle ? (
                <PersonalVehicleForm companyId={companyId} initialVehicle={vehicles?.personalVehicle}
                    onCancel={() => setEditingPersonalVehicle(false)}
                    onSaved={() => {
                        if (vehicles.personalAllowed && !vehicles.selectionLocked) {
                            setDraft((previous) => withVehicle(previous, "personal", []));
                        }
                        setEditingPersonalVehicle(false);
                        setVehicleRevision((revision) => revision + 1);
                    }} />
            ) : (
                <form onSubmit={save} className="space-y-3">
                    {required && <p className="text-sm text-theme-muted">Your company requires both odometer readings to finish this route.</p>}
                    {showMileage && (
                        <>
                            {vehicles && (
                                <div className="space-y-2">
                                    <label className="block space-y-1 text-sm font-semibold text-theme">
                                        <span>Route Vehicle</span>
                                        <select className={inputClass} value={draft.vehicleSelection} disabled={vehicles.selectionLocked || saving}
                                            onChange={(event) => setDraft(withVehicle(draft, event.target.value, vehicles.options))}>
                                            {!vehicles.selectionLocked && <option value="">No vehicle</option>}
                                            {vehicles.options.map((option) => (
                                                <option key={option.selection} value={option.selection}>
                                                    {option.selection === "personal" ? "Personal" : "Company"} · {option.label}
                                                </option>
                                            ))}
                                        </select>
                                    </label>
                                    {vehicles.canEditPersonalVehicle && (
                                        <button type="button" disabled={saving} className={workspaceButtonClass({ tone: "slate" })}
                                            onClick={() => setEditingPersonalVehicle(true)}>
                                            {vehicles.personalVehicle ? "Edit Personal Vehicle" : "Add Personal Vehicle"}
                                        </button>
                                    )}
                                    {vehicles.canEditPersonalVehicle && !vehicles.personalAllowed &&
                                        <p className="text-sm text-theme-muted">Company settings allow fleet vehicles for this route.</p>}
                                </div>
                            )}
                            {vehicleError && <p role="status" className="text-sm text-rose-700">{vehicleError}</p>}
                            <div className="grid gap-3 sm:grid-cols-2">
                                {mileageInput("startMileage", "Start Mileage")}
                                {showEnd && mileageInput("endMileage", "End Mileage")}
                            </div>
                        </>
                    )}
                    {allowNotes && action !== "start" && (
                        <label className="block space-y-1 text-sm font-semibold text-theme">
                            <span>Completion Notes</span>
                            <textarea value={draft.completionNotes} onChange={(event) => setDraft({ ...draft, completionNotes: event.target.value })} rows={2} className={inputClass} />
                        </label>
                    )}
                    <div className="flex flex-wrap gap-2">
                        <button type="submit" disabled={saving} className={workspaceButtonClass({ tone: "emerald", active: true })}>
                            {actionLabels[action]}
                        </button>
                        {showMileage && !required && action !== "mileage" && (
                            <button type="button" disabled={saving} className={workspaceButtonClass({ tone: "slate" })}
                                onClick={() => submit(action, {
                                    ...vehicleChange, ...(allowNotes && action === "finish" ? { completionNotes: draft.completionNotes } : {}),
                                })}>
                                Continue Without Mileage
                            </button>
                        )}
                        {hidePrompts && showMileage && !required && action !== "mileage" && (
                            <button type="button" disabled={saving} className={workspaceButtonClass({ tone: "slate" })} onClick={dismissPrompts}>Don’t Ask Again</button>
                        )}
                        <button type="button" disabled={saving} className={workspaceButtonClass({ tone: "slate" })}
                            onClick={() => { setAction(""); setError(""); }}>Cancel</button>
                    </div>
                </form>
            )}
            {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
            {notice && <p role="status" className="text-sm text-theme-muted">{notice}</p>}
        </div>
    );
}
