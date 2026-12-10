import { useContext, useEffect, useRef, useState } from "react";
import { collection, getDocs } from "firebase/firestore";
import toast from "react-hot-toast";
import { Context } from "../../context/AuthContext";
import useCompanyPermissions from "../../hooks/useCompanyPermissions";
import { auth, db } from "../../utils/config";
import { createTaskGroup } from "../../utils/createTaskGroup";
import { jobTaskTypeOptionsFromDocs } from "../../utils/jobTaskTypes";
import { userFacingErrorMessage } from "../../utils/permissionErrors";
import TaskDraftEditor, { taskActionClass, taskInputClass } from "./TaskDraftEditor";

function TaskGroupEditor({ onCreated, onCancel, disabled }) {
  const { recentlySelectedCompany } = useContext(Context);
  const { requirePermission } = useCompanyPermissions();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [tasks, setTasks] = useState([]);
  const [types, setTypes] = useState(() => jobTaskTypeOptionsFromDocs([]));
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  useEffect(() => {
    let active = true;
    getDocs(collection(db, "universal", "settings", "taskTypes"))
      .then((snapshot) => {
        if (active) setTypes(jobTaskTypeOptionsFromDocs(snapshot.docs));
      })
      .catch(() => {}); // Built-in types are available if settings cannot be loaded.
    return () => { active = false; };
  }, []);

  const save = async () => {
    if (!name.trim() || !tasks.length || disabled || savingRef.current || !recentlySelectedCompany) return;
    if (!requirePermission("822", "create task groups")) return;

    savingRef.current = true;
    setSaving(true);
    let group;
    try {
      group = await createTaskGroup({
        db,
        companyId: recentlySelectedCompany,
        userId: auth.currentUser?.uid,
        name,
        description,
        tasks,
      });
    } catch (error) {
      toast.error(userFacingErrorMessage(error, "Could not create the task group."));
      return;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
    toast.success("Task group created.");
    onCreated(group);
  };

  return (
    <fieldset disabled={saving || disabled} className="mt-3 space-y-3 rounded-md border border-slate-200 bg-white p-3">
      <legend className="px-1 font-semibold text-slate-900">New Task Group</legend>
      <div className="grid gap-3 sm:grid-cols-2" onKeyDown={(event) => {
        if (event.key === "Enter" && event.target.tagName === "INPUT") event.preventDefault();
      }}>
        <label className="text-sm font-medium">
          Group name
          <input className={taskInputClass} value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        <label className="text-sm font-medium">
          Group description
          <input className={taskInputClass} value={description} onChange={(event) => setDescription(event.target.value)} />
        </label>
      </div>

      {tasks.length > 0 && (
        <ul className="divide-y divide-slate-200 rounded-md border border-slate-200">
          {tasks.map((task) => (
            <li key={task.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
              <span className="min-w-0 break-words">{task.name} · {task.type} · {task.estimatedTime} min</span>
              <button type="button" aria-label={`Remove ${task.name}`} className="shrink-0 text-red-700" onClick={() => setTasks((current) => current.filter(({ id }) => id !== task.id))}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <TaskDraftEditor types={types} disabled={tasks.length >= 499} onAdd={(task) => setTasks((current) => [...current, task])} actionLabel="Add Task to Group" />
      <div className="flex flex-wrap justify-end gap-2">
        {onCancel && <button type="button" className={taskActionClass} onClick={onCancel}>Cancel New Group</button>}
        <button type="button" onClick={save} disabled={saving || !name.trim() || !tasks.length} className="rounded-md bg-blue-600 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50">
          {saving ? "Saving..." : "Save Task Group"}
        </button>
      </div>
    </fieldset>
  );
}

export default function CreateTaskGroupAction({ onCreated, disabled }) {
  const { recentlySelectedCompany } = useContext(Context);
  const { can } = useCompanyPermissions();
  const [open, setOpen] = useState(false);
  if (!recentlySelectedCompany || !can("822")) return null;

  return open ? (
    <TaskGroupEditor key={recentlySelectedCompany} disabled={disabled} onCancel={() => setOpen(false)} onCreated={(group) => {
      setOpen(false);
      onCreated(group);
    }} />
  ) : (
    <button type="button" disabled={disabled} className={`mt-2 ${taskActionClass}`} onClick={() => setOpen(true)}>
      Create New Task Group
    </button>
  );
}
