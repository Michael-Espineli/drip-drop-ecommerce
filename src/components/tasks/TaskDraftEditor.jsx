import { useState } from "react";
import { v4 as uuidv4 } from "uuid";
import { taskWaterScopeLabel } from "../../utils/serviceStops/taskWaterScope";
import { taskTypeRequiresBodyOfWater } from "../../utils/jobTaskTypes";

export const taskInputClass = "mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900";
export const taskActionClass = "rounded-md border border-blue-200 bg-white px-3 py-2 text-sm font-semibold text-blue-700 hover:bg-blue-50 disabled:opacity-50";

export default function TaskDraftEditor({ onAdd, onCancel, types, disabled, actionLabel = "Add Task", bodiesOfWater }) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [minutes, setMinutes] = useState("");
  const [typeId, setTypeId] = useState("");
  const [bodyOfWaterId, setBodyOfWaterId] = useState("");
  const selectedType = types?.find((type) => type.id === typeId) || types?.find((type) => type.name === "Basic");
  const estimatedTime = Number(minutes || 0);
  const needsBodyOfWater = bodiesOfWater && taskTypeRequiresBodyOfWater(selectedType?.name);
  const canAdd = name.trim() && Number.isSafeInteger(estimatedTime) && estimatedTime >= 0 &&
    (!needsBodyOfWater || bodyOfWaterId);

  const addTask = async () => {
    if (!canAdd || disabled) return;
    const added = await onAdd({
      id: `com_set_tg_tas_${uuidv4()}`,
      name: name.trim(),
      description: description.trim(),
      type: selectedType?.name || "Basic",
      typeId: selectedType?.id || "basic",
      estimatedTime,
      ...(bodiesOfWater && { bodyOfWaterId }),
    });
    if (added === false) return;
    setName("");
    setDescription("");
    setMinutes("");
    setTypeId("");
    setBodyOfWaterId("");
  };

  return (
    <fieldset
      disabled={disabled}
      className="grid gap-3 rounded-md border border-slate-200 bg-slate-50 p-3 sm:grid-cols-2"
      onKeyDown={(event) => {
        if (event.key === "Enter" && event.target.tagName === "INPUT") {
          event.preventDefault();
          addTask();
        }
      }}
    >
      <label className="text-sm font-medium">
        Task name
        <input className={taskInputClass} value={name} onChange={(event) => setName(event.target.value)} />
      </label>
      {types && (
        <label className="text-sm font-medium">
          Task type
          <select className={taskInputClass} value={selectedType?.id || ""} onChange={(event) => setTypeId(event.target.value)}>
            {types.map((type) => <option key={type.id} value={type.id}>{type.label}</option>)}
          </select>
        </label>
      )}
      {(bodiesOfWater?.length > 0 || needsBodyOfWater) && (
        <label className="text-sm font-medium">
          Body of Water
          <select className={taskInputClass} value={bodyOfWaterId} onChange={(event) => setBodyOfWaterId(event.target.value)}>
            <option value="">{needsBodyOfWater ? "Select body of water" : "Service Location"}</option>
            {bodiesOfWater.map(({ id }) => <option key={id} value={id}>{taskWaterScopeLabel(id, bodiesOfWater)}</option>)}
          </select>
        </label>
      )}
      <label className="text-sm font-medium">
        Estimated minutes
        <input className={taskInputClass} inputMode="numeric" value={minutes} onChange={(event) => setMinutes(event.target.value)} />
      </label>
      <label className="text-sm font-medium sm:col-span-2">
        Task description
        <textarea className={taskInputClass} rows={2} value={description} onChange={(event) => setDescription(event.target.value)} />
      </label>
      <div className="flex flex-wrap justify-end gap-2 sm:col-span-2">
        {onCancel && <button type="button" className={taskActionClass} onClick={onCancel}>Cancel</button>}
        <button type="button" className={taskActionClass} disabled={!canAdd || disabled} onClick={addTask}>{actionLabel}</button>
      </div>
    </fieldset>
  );
}
