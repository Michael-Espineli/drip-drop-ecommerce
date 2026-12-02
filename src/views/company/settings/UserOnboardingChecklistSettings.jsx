import { userFacingErrorMessage } from '../../../utils/permissionErrors';
import React, { useCallback, useContext, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { deleteDoc, doc, serverTimestamp, setDoc, updateDoc } from "firebase/firestore";
import toast from "react-hot-toast";
import {
  PlusIcon,
  TrashIcon,
} from "@heroicons/react/24/outline";
import { Context } from "../../../context/AuthContext";
import useCompanyPermissions from "../../../hooks/useCompanyPermissions";
import { appConfirm } from "../../../utils/appDialog";
import OnboardingDialog from "../../../components/onboarding/OnboardingDialog";
import WorkspaceHeader from "../../../components/workspace/WorkspaceHeader";
import { workspaceButtonClass } from "../../../components/workspace/workspaceStyles";
import {
  loadEditableOnboardingTemplate,
  normalizeOnboardingTemplateItem,
  onboardingTemplateItemsRef,
  sortOnboardingItems,
  USER_ONBOARDING_MATRIX_PATH,
} from "../../../utils/userOnboarding";

const emptyDraft = {
  id: "",
  name: "",
  description: "",
  sortOrder: "",
  active: true,
};

const inputClass = "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none transition focus:border-blue-600 focus:ring-2 focus:ring-blue-100";

const CompanyOnboardingTemplate = ({ companyId: recentlySelectedCompany }) => {
  const { can, requirePermission } = useCompanyPermissions();
  const [items, setItems] = useState([]);
  const [draft, setDraft] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [loadError, setLoadError] = useState("");

  const sortedItems = useMemo(
    () => sortOnboardingItems(items),
    [items]
  );

  const loadItems = useCallback(async () => {
    if (!recentlySelectedCompany) {
      setItems([]);
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    setLoadError("");
    try {
      setItems(await loadEditableOnboardingTemplate(recentlySelectedCompany));
    } catch (error) {
      console.error("Error loading onboarding templates:", error);
      setLoadError(userFacingErrorMessage(error, "Could not load the company template."));
    } finally {
      setIsLoading(false);
    }
  }, [recentlySelectedCompany]);

  useEffect(() => {
    loadItems();
  }, [loadItems]);

  const editItem = (item) => {
    setDraft({
      id: item.id,
      name: item.name || "",
      description: item.description || "",
      sortOrder: String(item.sortOrder ?? ""),
      active: item.active !== false,
    });
  };

  const closeEditor = () => setDraft(null);

  const saveItem = async (event) => {
    event.preventDefault();
    if (!requirePermission("900", "edit the user onboarding template")) return;
    if (!recentlySelectedCompany || !draft || isSaving) return;

    const name = draft.name.trim();
    if (!name) {
      toast.error("Add a name before saving.");
      return;
    }

    setIsSaving(true);
    try {
      const itemRef = draft.id
        ? doc(onboardingTemplateItemsRef(recentlySelectedCompany), draft.id)
        : doc(onboardingTemplateItemsRef(recentlySelectedCompany));
      const payload = {
        id: itemRef.id,
        name,
        description: draft.description.trim(),
        sortOrder: Number(draft.sortOrder || 0),
        active: draft.active !== false,
        updatedAt: serverTimestamp(),
        ...(draft.id ? {} : { createdAt: serverTimestamp() }),
      };

      if (draft.id) {
        await updateDoc(itemRef, payload);
      } else {
        await setDoc(itemRef, payload, { merge: true });
      }
      setItems((current) => {
        const next = current.filter((item) => item.id !== itemRef.id);
        return [...next, normalizeOnboardingTemplateItem(payload)];
      });
      closeEditor();
      toast.success("Onboarding item saved.");
    } catch (error) {
      console.error("Error saving onboarding item:", error);
      toast.error(userFacingErrorMessage(error, "Could not save onboarding item."));
    } finally {
      setIsSaving(false);
    }
  };

  const removeItem = async (item) => {
    if (!requirePermission("900", "edit the user onboarding template")) return;
    if (!recentlySelectedCompany || !item?.id) return;
    const confirmed = await appConfirm({
      title: "Delete Onboarding Item",
      message: `Delete "${item.name}" from the onboarding template?`,
      confirmLabel: "Delete Item",
      variant: "danger",
    });
    if (!confirmed) return;

    setIsSaving(true);
    try {
      await deleteDoc(doc(onboardingTemplateItemsRef(recentlySelectedCompany), item.id));
      setItems((current) => current.filter((currentItem) => currentItem.id !== item.id));
      toast.success("Onboarding item deleted.");
    } catch (error) {
      console.error("Error deleting onboarding item:", error);
      toast.error(userFacingErrorMessage(error, "Could not delete onboarding item."));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 px-4 py-6 text-slate-950 sm:px-6 lg:px-8">
      <div className="w-full space-y-6">
        <WorkspaceHeader
          title="User Onboarding Checklist"
          backLink={{ to: "/company/settings", label: "Back to Settings" }}
          description="Edit the standard checklist for new company users. Active steps are added when a user joins and can also be added from their Onboarding tab."
          actions={<>
            {can("260") && <Link to={USER_ONBOARDING_MATRIX_PATH} className={workspaceButtonClass({ tone: "slate" })}>Onboarding Matrix</Link>}
            <button type="button" disabled={isSaving || isLoading || Boolean(loadError)} aria-haspopup="dialog" onClick={() => setDraft(emptyDraft)}
              className={workspaceButtonClass({ tone: "blue" })}>
              <PlusIcon className="h-4 w-4" />
              Add Template Step
            </button>
          </>}
        />

        <section className="rounded-lg border border-slate-200 bg-white shadow-sm">
          <div className="border-b border-slate-200 px-5 py-4">
            <h2 className="text-lg font-semibold text-slate-950">Company Template</h2>
            <p className="mt-1 text-sm text-slate-500">{sortedItems.filter((item) => item.active).length} of {sortedItems.length} saved steps are active. Edits apply to future copies.</p>
          </div>
          {isLoading ? (
            <p className="p-5 text-sm text-slate-500">Loading user onboarding checklist...</p>
          ) : loadError ? (
            <p role="alert" className="p-5 text-sm text-rose-700">{loadError}</p>
          ) : sortedItems.length === 0 ? (
            <div className="p-5">
              <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-6 text-center">
                <p className="text-sm font-semibold text-slate-800">Your company template is empty.</p>
                <p className="mt-1 text-sm text-slate-500">Add a template step to include it in future checklists.</p>
              </div>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {sortedItems.map((item) => (
                <article key={item.id} className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-semibold text-slate-950">{item.name}</h3>
                      <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${item.active ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600"}`}>
                        {item.active ? "Active" : "Inactive"}
                      </span>
                    </div>
                    <p className="mt-1 text-sm text-slate-500">{item.description || "No description"}</p>
                    <p className="mt-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Sort {item.sortOrder}</p>
                  </div>
                  <div className="flex shrink-0 gap-2">
                    <button type="button" aria-haspopup="dialog" aria-label={`Edit ${item.name}`} disabled={isSaving} onClick={() => editItem(item)} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50">
                      Edit
                    </button>
                    <button type="button" aria-label={`Delete ${item.name}`} disabled={isSaving} onClick={() => removeItem(item)} className="inline-flex items-center rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700 transition hover:bg-rose-100">
                      <TrashIcon className="h-4 w-4" />
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
        {draft && (
          <OnboardingDialog title={draft.id ? "Edit Template Step" : "New Template Step"} onClose={closeEditor} busy={isSaving}>
            <form onSubmit={saveItem} className="p-4 sm:p-5">
              <fieldset disabled={isSaving} className="space-y-4">
                <label className="block space-y-1.5">
                  <span className="text-sm font-semibold text-slate-700">Name</span>
                  <input data-autofocus required value={draft.name} onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))} className={inputClass} />
                </label>
                <label className="block space-y-1.5">
                  <span className="text-sm font-semibold text-slate-700">Description</span>
                  <textarea value={draft.description} onChange={(event) => setDraft((current) => ({ ...current, description: event.target.value }))} rows={5} className={`${inputClass} min-h-[130px]`} />
                </label>
                <label className="block space-y-1.5">
                  <span className="text-sm font-semibold text-slate-700">Sort Order</span>
                  <input type="number" value={draft.sortOrder} onChange={(event) => setDraft((current) => ({ ...current, sortOrder: event.target.value }))} className={inputClass} />
                </label>
                <label className="inline-flex items-center gap-2 text-sm font-semibold text-slate-700">
                  <input type="checkbox" checked={draft.active} onChange={(event) => setDraft((current) => ({ ...current, active: event.target.checked }))} className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500" />
                  Include when copying the template
                </label>
              </fieldset>
              <div className="mt-5 flex justify-end gap-2 border-t border-slate-200 pt-4">
                <button type="button" disabled={isSaving} onClick={closeEditor} className={workspaceButtonClass({ tone: "slate" })}>
                  Cancel
                </button>
                <button type="submit" disabled={isSaving || !draft.name.trim()} className={workspaceButtonClass({ tone: "blue" })}>
                  {isSaving ? "Saving…" : "Save Template Step"}
                </button>
              </div>
            </form>
          </OnboardingDialog>
        )}
      </div>
    </div>
  );
};

export default function UserOnboardingChecklistSettings() {
  const { recentlySelectedCompany } = useContext(Context);
  return <CompanyOnboardingTemplate key={recentlySelectedCompany} companyId={recentlySelectedCompany} />;
}
