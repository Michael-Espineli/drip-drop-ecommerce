import React from "react";
import { TODO_PRIORITY_LABELS, TODO_SCOPE } from "../../../utils/models/TodoItem";

export default function TodoCreateFields({
  form,
  updateForm,
  boards,
  companyUserOptions,
  idPrefix = "todo",
  focusTitle = false,
  canAssignOthers = true,
}) {
  return (
    <>
      <div>
        <label className="text-sm font-semibold text-slate-700" htmlFor={`${idPrefix}-title`}>Title</label>
        <input
          id={`${idPrefix}-title`}
          value={form.title}
          onChange={(event) => updateForm("title", event.target.value)}
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
          data-autofocus={focusTitle || undefined}
          placeholder="Follow up on customer estimate"
        />
      </div>

      <div>
        <label className="text-sm font-semibold text-slate-700" htmlFor={`${idPrefix}-description`}>Notes</label>
        <textarea
          id={`${idPrefix}-description`}
          value={form.description}
          onChange={(event) => updateForm("description", event.target.value)}
          className="mt-1 min-h-[92px] w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
          placeholder="Add context for the team."
        />
      </div>

      <div>
        <label className="text-sm font-semibold text-slate-700" htmlFor={`${idPrefix}-board`}>Board</label>
        <select
          id={`${idPrefix}-board`}
          value={form.boardId}
          onChange={(event) => updateForm("boardId", event.target.value)}
          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
        >
          <option value="">No board</option>
          {boards.map((board) => (
            <option key={board.id} value={board.id}>{board.name}</option>
          ))}
        </select>
      </div>

      <div>
        <p className="text-sm font-semibold text-slate-700">Assignment</p>
        <div className="mt-2 grid grid-cols-3 gap-2 rounded-md bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => updateForm("scope", TODO_SCOPE.me)}
            aria-pressed={form.scope === TODO_SCOPE.me}
            className={`rounded-md px-3 py-2 text-sm font-semibold transition ${form.scope === TODO_SCOPE.me ? "bg-white text-slate-950 shadow-sm" : "text-slate-600 hover:text-slate-950"}`}
          >
            Me
          </button>
          <button
            type="button"
            onClick={() => updateForm("scope", TODO_SCOPE.team)}
            aria-pressed={form.scope === TODO_SCOPE.team}
            className={`rounded-md px-3 py-2 text-sm font-semibold transition ${form.scope === TODO_SCOPE.team ? "bg-white text-slate-950 shadow-sm" : "text-slate-600 hover:text-slate-950"}`}
          >
            Board members
          </button>
          <button
            type="button"
            onClick={() => updateForm("scope", TODO_SCOPE.specific)}
            aria-pressed={form.scope === TODO_SCOPE.specific}
            disabled={!canAssignOthers}
            className={`rounded-md px-3 py-2 text-sm font-semibold transition disabled:opacity-50 ${form.scope === TODO_SCOPE.specific ? "bg-white text-slate-950 shadow-sm" : "text-slate-600 hover:text-slate-950"}`}
          >
            Specific person
          </button>
        </div>
        <p className="mt-2 text-xs text-slate-500">
          {form.scope === TODO_SCOPE.team ? "Everyone on the selected board can see this task." : "Only the assignee and the person assigning it can see this task."}
        </p>
      </div>

      {form.scope === TODO_SCOPE.specific && (
        <div>
          <label className="text-sm font-semibold text-slate-700" htmlFor={`${idPrefix}-assignee`}>Assignee</label>
          <select
            id={`${idPrefix}-assignee`}
            value={form.assignedToUserId}
            onChange={(event) => updateForm("assignedToUserId", event.target.value)}
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
          >
            <option value="">Choose team member</option>
            {companyUserOptions.map((option) => (
              <option key={option.id} value={option.userId}>
                {option.userName}{option.roleName ? ` - ${option.roleName}` : ""}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="text-sm font-semibold text-slate-700" htmlFor={`${idPrefix}-priority`}>Priority</label>
          <select
            id={`${idPrefix}-priority`}
            value={form.priority}
            onChange={(event) => updateForm("priority", event.target.value)}
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
          >
            {Object.entries(TODO_PRIORITY_LABELS).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </div>

        <div>
          <label className="text-sm font-semibold text-slate-700" htmlFor={`${idPrefix}-due`}>Due date</label>
          <input
            id={`${idPrefix}-due`}
            type="datetime-local"
            value={form.dueAt}
            onChange={(event) => updateForm("dueAt", event.target.value)}
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
          />
        </div>
      </div>

      <label className="flex items-start gap-3 rounded-md border border-slate-200 bg-slate-50 p-3">
        <input
          type="checkbox"
          checked={form.reminderEnabled}
          onChange={(event) => updateForm("reminderEnabled", event.target.checked)}
          className="mt-1"
        />
        <span>
          <span className="block text-sm font-semibold text-slate-800">Set reminder</span>
          <span className="block text-sm text-slate-500">Flags this task for attention at the reminder time.</span>
        </span>
      </label>

      {form.reminderEnabled && (
        <div>
          <label className="text-sm font-semibold text-slate-700" htmlFor={`${idPrefix}-reminder`}>Reminder time</label>
          <input
            id={`${idPrefix}-reminder`}
            type="datetime-local"
            value={form.reminderAt}
            onChange={(event) => updateForm("reminderAt", event.target.value)}
            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
          />
        </div>
      )}
    </>
  );
}
