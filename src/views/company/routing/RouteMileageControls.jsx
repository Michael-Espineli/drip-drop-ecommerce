import React, { useState } from "react";
import { workspaceButtonClass } from "../../../components/workspace/workspaceStyles";
import { userFacingErrorMessage } from "../../../utils/permissionErrors";
import { endReading, routeHasClosed, startReading, updateRouteMileage } from "../../../utils/routeMileage";

const actionLabels = { start: "Start Route", finish: "Finish Route", mileage: "Save Mileage" };
const inputClass = "w-full rounded-md border border-theme bg-surface px-3 py-2 text-sm text-theme";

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
    const required = action === "finish" && (mode === "required" || needsMileage);
    const showMileage = action === "mileage" || required || mileageVisible;
    const showEnd = action === "finish" || closed;
    const hasCompleteMileage = startReading(route) !== "" && endReading(route) !== "";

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

    const begin = (nextAction) => {
        setError("");
        setNotice("");
        setDraft({ startMileage: startReading(route), endMileage: endReading(route), completionNotes: route.completionNotes || "" });
        setMileageVisible(mode === "prompt" || mode === "required");
        if (nextAction === "mileage" || mode !== "optional" || (nextAction === "finish" && (allowNotes || needsMileage))) {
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
        const fields = {};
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
                onChange={(event) => setDraft({ ...draft, [field]: event.target.value })} className={inputClass} />
        </label>
    );

    return (
        <div className="space-y-2">
            {!action ? (
                <div className="flex flex-wrap gap-2">
                    {canStart && !closed && <button type="button" disabled={saving} className={workspaceButtonClass()} onClick={() => begin("start")}>Start Route</button>}
                    {canFinish && !closed && <button type="button" disabled={saving} className={workspaceButtonClass({ tone: "emerald" })} onClick={() => begin("finish")}>Finish Route</button>}
                    <button type="button" disabled={saving} className={workspaceButtonClass({ tone: "slate" })} onClick={() => begin("mileage")}>
                        {hasCompleteMileage ? "Edit Mileage" : "Add Mileage"}
                    </button>
                </div>
            ) : (
                <form onSubmit={save} className="space-y-3">
                    {required && <p className="text-sm text-theme-muted">Your company requires both odometer readings to finish this route.</p>}
                    {showMileage && (
                        <div className="grid gap-3 sm:grid-cols-2">
                            {mileageInput("startMileage", "Start Mileage")}
                            {showEnd && mileageInput("endMileage", "End Mileage")}
                        </div>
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
                                onClick={() => submit(action, allowNotes && action === "finish" ? { completionNotes: draft.completionNotes } : {})}>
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
