import React, { useId, useState } from "react";
import { userFacingErrorMessage } from "../../../utils/permissionErrors";

export default function StatementNotes({ notes, canEdit, disabled, saving, onSave }) {
  const headingId = useId();
  const hintId = useId();
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState("");
  const value = draft?.value ?? notes;
  const changed = draft !== null && value.trim() !== notes;

  const submit = async event => {
    event.preventDefault();
    if (disabled || !changed) return;
    setError("");
    try {
      await onSave(value.trim() || null, draft.previousNotes);
      setDraft(null);
    } catch (err) {
      setError(userFacingErrorMessage(err, err.message || "Could not save these statement notes."));
    }
  };

  return (
    <section aria-labelledby={headingId} className="mt-5 rounded-lg border border-slate-200 bg-white p-4">
      <h3 id={headingId} className="font-bold text-slate-900">Statement Notes</h3>
      {canEdit ? (
        <form onSubmit={submit} className="mt-2">
          <textarea aria-labelledby={headingId} aria-describedby={hintId} value={value} rows={3} disabled={disabled}
            onChange={event => {
              setDraft({ value: event.target.value, previousNotes: draft?.previousNotes ?? notes });
              setError("");
            }}
            className="block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 disabled:bg-slate-50" />
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <p id={hintId} className="text-xs text-slate-600">Visible to the technician on their paysheet.</p>
            <button type="submit" disabled={disabled || !changed}
              className="rounded-md bg-blue-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50">
              {saving ? "Saving…" : "Save Notes"}
            </button>
          </div>
          {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
        </form>
      ) : <p className="mt-2 whitespace-pre-wrap break-words text-sm text-slate-700">{notes || "No notes."}</p>}
    </section>
  );
}
