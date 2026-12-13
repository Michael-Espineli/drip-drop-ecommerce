import React, { useState } from "react";
import { workspaceButtonClass } from "../../../components/workspace/workspaceStyles";
import { userFacingErrorMessage } from "../../../utils/permissionErrors";
import { savePersonalVehicle } from "../../../utils/routeMileage";

const fields = [
    ["nickName", "Nickname"], ["year", "Year"], ["make", "Make"], ["model", "Model"],
    ["color", "Color"], ["plate", "License Plate"], ["miles", "Current Mileage"],
];
const fieldClass = "w-full rounded-md border border-theme bg-surface px-3 py-2 text-sm text-theme";

export default function PersonalVehicleForm({ companyId, initialVehicle, onSaved, onCancel }) {
    const [draft, setDraft] = useState({ vehicalType: "Car", ...initialVehicle });
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    const canSave = ["nickName", "make", "model", "plate"].some((field) => draft[field]?.trim());

    const submit = async (event) => {
        event.preventDefault();
        if (saving) return;
        setSaving(true);
        setError("");
        try {
            const mileage = draft.miles == null || draft.miles === "" ? null : Number(draft.miles);
            onSaved(await savePersonalVehicle(companyId, {
                ...draft, miles: String(mileage ?? "") === String(initialVehicle?.miles ?? "") ? null : mileage,
            }));
        } catch (problem) {
            setError(userFacingErrorMessage(problem, "Could not save your personal vehicle."));
        } finally {
            setSaving(false);
        }
    };

    return (
        <form aria-label="Personal Vehicle" onSubmit={submit} className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
                {fields.map(([field, label]) => (
                    <label key={field} className="space-y-1 text-sm font-semibold text-theme">
                        <span>{label}</span>
                        <input className={fieldClass} value={draft[field] ?? ""}
                            {...(field === "miles" ? { type: "number", min: "0", step: "any" } : { maxLength: 100 })}
                            onChange={(event) => setDraft({ ...draft, [field]: event.target.value })} />
                    </label>
                ))}
                <label className="space-y-1 text-sm font-semibold text-theme">
                    <span>Vehicle Type</span>
                    <select className={fieldClass} value={draft.vehicalType || "Car"}
                        onChange={(event) => setDraft({ ...draft, vehicalType: event.target.value })}>
                        {Array.from(new Set(["Car", "Truck", "Van", draft.vehicalType].filter(Boolean)))
                            .map((type) => <option key={type}>{type}</option>)}
                    </select>
                </label>
            </div>
            <div className="flex flex-wrap gap-2">
                <button className={workspaceButtonClass({ active: true })} disabled={!canSave || saving}>Save Personal Vehicle</button>
                <button type="button" className={workspaceButtonClass({ tone: "slate" })} onClick={onCancel} disabled={saving}>Cancel</button>
            </div>
            {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
        </form>
    );
}
