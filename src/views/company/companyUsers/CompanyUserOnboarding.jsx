import React, { useEffect, useId, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { doc, onSnapshot, runTransaction, serverTimestamp, Timestamp, updateDoc } from "firebase/firestore";
import { getDownloadURL, listAll, ref, uploadBytes } from "firebase/storage";
import { ChevronRightIcon, ClipboardDocumentCheckIcon } from "@heroicons/react/24/outline";
import toast from "react-hot-toast";
import OnboardingDialog from "../../../components/onboarding/OnboardingDialog";
import WorkspaceSectionHeader from "../../../components/workspace/WorkspaceSectionHeader";
import { workspaceButtonClass } from "../../../components/workspace/workspaceStyles";
import useCompanyPermissions from "../../../hooks/useCompanyPermissions";
import { db, storage } from "../../../utils/config";
import { userFacingErrorMessage } from "../../../utils/permissionErrors";
import {
    activeOnboardingTemplateItems,
    companyUserOnboardingItemsRef,
    normalizeOnboardingTemplateItem,
    onboardingTemplateItemsRef,
    readOnboardingTemplate,
    readUserOnboardingChecklist,
    USER_ONBOARDING_MATRIX_PATH,
} from "../../../utils/userOnboarding";

const inputClass = "rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 disabled:bg-slate-50";
const maxFileBytes = 25 * 1024 * 1024;

function dateInputValue(value) {
    if (!value) return "";
    if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
    const date = value.toDate?.() || new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
        .map((part) => String(part).padStart(2, "0")).join("-");
}

function finishedDate(key) {
    return new Date(`${key}T12:00:00`);
}

function OnboardingAttachments({ itemRef, itemName, canEdit, requireEdit }) {
    const [files, setFiles] = useState([]);
    const [loading, setLoading] = useState(true);
    const [readError, setReadError] = useState("");
    const [uploading, setUploading] = useState(false);
    const [downloading, setDownloading] = useState("");
    const path = `${itemRef.path}/attachments`;

    useEffect(() => {
        let active = true;
        listAll(ref(storage, path)).then(({ items }) => {
            if (active) setFiles(items);
        }).catch((error) => {
            if (active) setReadError(userFacingErrorMessage(error, "Could not load attachments."));
        }).finally(() => {
            if (active) setLoading(false);
        });
        return () => { active = false; };
    }, [path]);

    const upload = async (event) => {
        const selected = Array.from(event.target.files || []);
        event.target.value = "";
        if (!selected.length || !requireEdit("attach onboarding files")) return;
        setUploading(true);
        try {
            const results = [];
            for (const file of selected) {
                if (file.size > maxFileBytes) {
                    toast.error(`${file.name} exceeds the 25 MB limit.`);
                    continue;
                }
                const originalName = Array.from(file.name.replace(/[/\\]/g, "_")).slice(0, 140).join("") || "attachment";
                const fileRef = ref(storage, `${path}/${doc(itemRef.parent).id}_${originalName}`);
                try {
                    const result = await uploadBytes(fileRef, file, {
                        contentType: file.type || "application/octet-stream",
                        contentDisposition: `attachment; filename*=UTF-8''${encodeURIComponent(originalName).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16)}`)}`,
                    });
                    results.push(result.ref);
                } catch (error) {
                    toast.error(userFacingErrorMessage(error, `Could not upload ${file.name}.`));
                }
            }
            if (results.length) {
                setFiles((current) => [...current, ...results]);
                toast.success(`${results.length} ${results.length === 1 ? "file" : "files"} attached.`);
            }
        } finally {
            setUploading(false);
        }
    };

    const download = async (file, name) => {
        setDownloading(file.name);
        try {
            const url = await getDownloadURL(file);
            const link = document.createElement("a");
            link.href = url;
            link.download = name;
            link.referrerPolicy = "no-referrer";
            link.click();
        } catch (error) {
            toast.error(userFacingErrorMessage(error, `Could not download ${name}.`));
        } finally {
            setDownloading("");
        }
    };

    return (
        <div className="space-y-2">
            <h4 className="text-sm font-semibold text-slate-900">Attachments</h4>
            {loading && <p role="status" className="text-sm text-slate-500">Loading attachments…</p>}
            {readError && <p role="alert" className="text-sm text-rose-700">{readError}</p>}
            {!loading && !readError && files.length === 0 && <p className="text-sm text-slate-500">No files attached.</p>}
            {files.length > 0 && <ul className="space-y-1">
                {files.map((file) => {
                    const name = file.name.replace(/^[A-Za-z0-9]{20}_/, "");
                    return <li key={file.fullPath}>
                        <button type="button" className="max-w-full break-all text-left text-sm font-semibold text-blue-700 hover:underline"
                            disabled={Boolean(downloading)} onClick={() => download(file, name)}>
                            {downloading === file.name ? `Downloading ${name}…` : name}
                        </button>
                    </li>;
                })}
            </ul>}
            {canEdit && <label className="block space-y-2 text-sm text-slate-700">
                <span>{uploading ? "Uploading…" : "Attach files (up to 25 MB each)"}</span>
                <input type="file" multiple onChange={upload} disabled={loading || uploading}
                    aria-label={`Attach files to ${itemName}`} className="block w-full text-sm file:mr-2 file:rounded-md file:border-0 file:px-3 file:py-2" />
            </label>}
        </div>
    );
}

function ChecklistItemDialog({ item, itemRef, actorId, actorName, canEdit, requireEdit, onClose }) {
    const [notesDraft, setNotesDraft] = useState(null);
    const [dateDraft, setDateDraft] = useState(null);
    const [saving, setSaving] = useState("");
    const dateKey = dateInputValue(item.completionDateKey || item.dateCompleted || item.completedAt);
    const today = dateInputValue(new Date());
    const selectedDate = dateDraft ?? (item.isComplete ? dateKey : today);
    const notes = notesDraft ?? (item.notes || "");

    const saveNotes = async () => {
        if (!requireEdit("save onboarding notes")) return;
        setSaving("notes");
        try {
            await updateDoc(itemRef, { notes, updatedAt: serverTimestamp(), updatedByUserId: actorId });
            setNotesDraft(null);
            toast.success("Notes saved.");
        } catch (error) {
            toast.error(userFacingErrorMessage(error, "Could not save notes."));
        } finally {
            setSaving("");
        }
    };

    const saveCompletion = async (action) => {
        if (!requireEdit("update onboarding completion")) return;
        if (action === "complete" && !actorName) {
            toast.error("Add a name to your profile before marking a step complete.");
            return;
        }
        const date = finishedDate(selectedDate);
        if (action !== "reopen" && (dateInputValue(date) !== selectedDate || !selectedDate || selectedDate > today)) {
            toast.error("Choose a valid date finished.");
            return;
        }
        const dateFields = action === "reopen"
            ? { completionDateKey: "", dateCompleted: null }
            : { completionDateKey: selectedDate, dateCompleted: Timestamp.fromDate(date) };
        const completionFields = action === "date" ? {} : {
            isComplete: action === "complete",
            completedAt: action === "complete" ? serverTimestamp() : null,
            completedByUserId: action === "complete" ? actorId : "",
            completedByName: action === "complete" ? actorName : "",
        };

        setSaving(action);
        try {
            const savedChange = await runTransaction(db, async (transaction) => {
                const saved = (await transaction.get(itemRef)).data();
                if (!saved || (saved.isComplete === true) !== (item.isComplete === true)) {
                    return false;
                }
                transaction.update(itemRef, {
                    ...dateFields,
                    ...completionFields,
                    updatedAt: serverTimestamp(),
                    updatedByUserId: actorId,
                });
                return true;
            });
            if (!savedChange) {
                toast.error("This item changed. Review its current status and try again.");
                return;
            }
            setDateDraft(null);
            toast.success(action === "date" ? "Date finished saved." : action === "complete" ? "Item marked complete." : "Item reopened.");
        } catch (error) {
            toast.error(userFacingErrorMessage(error, "Could not update completion."));
        } finally {
            setSaving("");
        }
    };

    return (
        <OnboardingDialog title={item.name} onClose={onClose} busy={Boolean(saving)}>
            <div className="space-y-4 p-4 sm:p-5">
                {item.description && <p className="break-words text-sm text-slate-600">{item.description}</p>}
                <div className="flex flex-wrap items-center gap-2">
                    <ChecklistStatus isComplete={item.isComplete} />
                    {item.isComplete && <CompletionSummary item={item} />}
                </div>
                {canEdit && <div className="flex flex-wrap items-end gap-2">
                    <label className="grid gap-1 text-sm font-semibold text-slate-700">
                        Date finished
                        <input type="date" aria-label={`Date finished for ${item.name}`} max={today} value={selectedDate}
                            className={inputClass} disabled={Boolean(saving)} onChange={(event) => setDateDraft(event.target.value)} />
                    </label>
                    {item.isComplete ? <>
                        <button type="button" disabled={Boolean(saving) || !selectedDate || selectedDate === dateKey}
                            className={workspaceButtonClass({ tone: "blue" })} onClick={() => saveCompletion("date")}>Save date</button>
                        <button type="button" disabled={Boolean(saving)} className={workspaceButtonClass({ tone: "slate" })}
                            onClick={() => saveCompletion("reopen")}>Reopen</button>
                    </> : <button type="button" disabled={Boolean(saving) || !selectedDate} className={workspaceButtonClass({ tone: "emerald" })}
                        onClick={() => saveCompletion("complete")}>Mark complete</button>}
                </div>}
                {canEdit ? <div className="space-y-2">
                    <label className="grid gap-1 text-sm font-semibold text-slate-700">
                        Notes
                        <textarea rows={3} value={notes} className={`${inputClass} w-full font-normal`}
                            aria-label={`Notes for ${item.name}`} disabled={Boolean(saving)} onChange={(event) => setNotesDraft(event.target.value)} />
                    </label>
                    <button type="button" disabled={Boolean(saving) || notes === (item.notes || "")}
                        className={workspaceButtonClass({ tone: "blue" })} onClick={saveNotes}>
                        {saving === "notes" ? "Saving…" : "Save notes"}
                    </button>
                </div> : <div>
                    <h4 className="text-sm font-semibold text-slate-700">Notes</h4>
                    <p className="whitespace-pre-wrap break-words text-sm text-slate-600">{notes || "No notes yet."}</p>
                </div>}
                <OnboardingAttachments itemRef={itemRef} itemName={item.name} canEdit={canEdit} requireEdit={requireEdit} />
            </div>
        </OnboardingDialog>
    );
}

function ChecklistStatus({ isComplete, id }) {
    return (
        <span id={id} className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold ${isComplete ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600"}`}>
            {isComplete ? "Complete" : "Open"}
        </span>
    );
}

function CompletionSummary({ item }) {
    const dateKey = dateInputValue(item.completionDateKey || item.dateCompleted || item.completedAt);
    return (
        <span className="block break-words text-sm text-slate-600">
            {dateKey ? `Finished ${finishedDate(dateKey).toLocaleDateString()}` : "Date finished unavailable"}
            {item.completedByName ? ` · Marked complete by ${item.completedByName}` : " · Completer not recorded"}
        </span>
    );
}

function ChecklistItemRow({ item, onOpen }) {
    const statusId = useId();
    return (
        <article className="border-b border-slate-200 last:border-b-0">
            <h3>
                <button type="button" aria-haspopup="dialog" aria-label={item.name} aria-describedby={statusId} onClick={onOpen}
                    className="flex w-full items-start gap-2 p-4 text-left hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-600 sm:gap-3">
                    <span className="min-w-0 flex-1 space-y-1">
                        <span className="block break-words text-sm font-semibold text-slate-950">{item.name}</span>
                        {item.description && <span className="block break-words text-sm text-slate-500">{item.description}</span>}
                        {item.isComplete && <CompletionSummary item={item} />}
                    </span>
                    <ChecklistStatus isComplete={item.isComplete} id={statusId} />
                    <ChevronRightIcon className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
                </button>
            </h3>
        </article>
    );
}

export default function CompanyUserOnboarding({ companyId, companyUserId, actorId, actorName }) {
    const { can, requirePermission } = useCompanyPermissions();
    const canEdit = Boolean(actorId && can("264"));
    const requireEdit = (action) => Boolean(actorId && requirePermission("264", action));
    const [items, setItems] = useState(null);
    const [selectedItemId, setSelectedItemId] = useState("");
    const [template, setTemplate] = useState(null);
    const [templateIsCurrent, setTemplateIsCurrent] = useState(false);
    const [itemsError, setItemsError] = useState("");
    const [templateError, setTemplateError] = useState("");
    const [copying, setCopying] = useState(false);
    const itemsRef = useMemo(() => companyUserOnboardingItemsRef(companyId, companyUserId), [companyId, companyUserId]);

    useEffect(() => onSnapshot(itemsRef, (snapshot) => {
        setItems(readUserOnboardingChecklist(snapshot));
        setItemsError("");
    }, (error) => setItemsError(userFacingErrorMessage(error, "Could not load the user's checklist."))), [itemsRef]);

    useEffect(() => onSnapshot(onboardingTemplateItemsRef(companyId), { includeMetadataChanges: true }, (snapshot) => {
        setTemplate(readOnboardingTemplate(snapshot));
        setTemplateIsCurrent(!snapshot.metadata.fromCache);
        setTemplateError("");
    }, (error) => setTemplateError(userFacingErrorMessage(error, "Could not load the company template."))), [companyId]);

    const sourceItems = activeOnboardingTemplateItems(template);
    const selectedItem = items?.find((item) => item.id === selectedItemId);
    const copiedIds = new Set((items || []).flatMap(({ id, templateItemId }) => [id, templateItemId]));
    const missing = sourceItems.filter((item) => !copiedIds.has(item.id));
    const completed = (items || []).filter((item) => item.isComplete).length;

    const copy = async () => {
        if (!requireEdit("add onboarding template steps") || !items || !templateIsCurrent || !missing.length) return;
        setCopying(true);
        try {
            let added = 0;
            for (let offset = 0; offset < missing.length; offset += 200) {
                const steps = missing.slice(offset, offset + 200);
                added += await runTransaction(db, async (transaction) => {
                    const templateRef = onboardingTemplateItemsRef(companyId);
                    const candidates = await Promise.all(steps.map(async ({ id, sortOrder }) => {
                        const userItemRef = doc(itemsRef, id);
                        const [existing, templateItem] = await Promise.all([
                            transaction.get(userItemRef),
                            transaction.get(doc(templateRef, id)),
                        ]);
                        return { userItemRef, existing, templateItem, sortOrder };
                    }));
                    let count = 0;
                    for (const { userItemRef, existing, templateItem, sortOrder: fallbackOrder } of candidates) {
                        if (existing.exists() || !templateItem.exists()) continue;
                        const { id, name, description, sortOrder, active } = normalizeOnboardingTemplateItem(
                            { ...templateItem.data(), id: templateItem.id }, fallbackOrder,
                        );
                        if (!active || !name) continue;
                        transaction.set(userItemRef, {
                            id, templateItemId: id, name, description, sortOrder, companyId, companyUserId,
                            copiedFromTemplate: true, isComplete: false, dateCompleted: null, completedAt: null,
                            completedByUserId: "", completedByName: "", notes: "",
                            createdAt: serverTimestamp(), createdByUserId: actorId,
                            updatedAt: serverTimestamp(), updatedByUserId: actorId,
                        });
                        count += 1;
                    }
                    return count;
                });
            }
            toast.success(added ? `Added ${added} ${added === 1 ? "step" : "steps"} to this checklist.` : "No missing steps were added.");
        } catch (error) {
            toast.error(userFacingErrorMessage(error, "Could not add all steps. Try again to add any that are still missing."));
        } finally {
            setCopying(false);
        }
    };

    return (
        <div className="space-y-4">
            <section className="rounded-lg border border-slate-200 bg-white shadow-sm">
                <WorkspaceSectionHeader title="Onboarding Checklist" icon={ClipboardDocumentCheckIcon}
                    subtitle={items ? `${completed} of ${items.length} steps complete` : undefined}
                    actions={can("260") && <Link to={USER_ONBOARDING_MATRIX_PATH} className={workspaceButtonClass({ tone: "slate" })}>Onboarding Matrix</Link>} />
                {itemsError ? <p role="alert" className="p-4 text-sm text-rose-700">{itemsError}</p> : !items ? (
                    <p role="status" className="p-4 text-sm text-slate-500">Loading onboarding checklist…</p>
                ) : items.length ? items.map((item) => (
                    <ChecklistItemRow key={item.id} item={item} onOpen={() => setSelectedItemId(item.id)} />
                )) : <p className="p-4 text-sm text-slate-500">This user has no checklist steps yet.</p>}
            </section>
            <section className="rounded-lg border border-slate-200 bg-white shadow-sm">
                <WorkspaceSectionHeader title="Company Onboarding Template"
                    actions={can("900") && <Link to="/company/settings/user-onboarding-checklist" className={workspaceButtonClass({ tone: "slate" })}>Edit Company Template</Link>} />
                <div className="space-y-3 p-4">
                    {templateError ? <p role="alert" className="text-sm text-rose-700">{templateError}</p> : !template ? (
                        <p role="status" className="text-sm text-slate-500">Loading company template…</p>
                    ) : sourceItems.length ? <>
                        <p className="text-sm text-slate-600">Adding missing steps keeps this user’s existing checklist and progress.</p>
                        <ol className="divide-y divide-slate-200 rounded-md border border-slate-200">
                            {sourceItems.map((item) => (
                                <li key={item.id} className="flex flex-wrap items-start justify-between gap-2 p-3 text-sm">
                                    <div className="min-w-0 flex-1">
                                        <p className="break-words font-semibold text-slate-900">{item.name}</p>
                                        {item.description && <p className="break-words text-slate-500">{item.description}</p>}
                                    </div>
                                    {items && <span className="text-xs font-medium text-slate-600">{copiedIds.has(item.id) ? "Already on checklist" : "Missing"}</span>}
                                </li>
                            ))}
                        </ol>
                        {canEdit && items && !itemsError && missing.length > 0 && <button type="button" onClick={copy} disabled={copying || !templateIsCurrent}
                            className={workspaceButtonClass({ tone: "blue" })}>
                            {copying ? "Adding steps…" : !templateIsCurrent ? "Checking company template…" :
                                `Add ${missing.length} Missing ${missing.length === 1 ? "Step" : "Steps"}`}
                        </button>}
                    </> : <p className="text-sm text-slate-500">The company template has no active steps.</p>}
                </div>
            </section>
            {selectedItem && !itemsError && <ChecklistItemDialog key={selectedItem.id} item={selectedItem} itemRef={doc(itemsRef, selectedItem.id)}
                actorId={actorId} actorName={actorName} canEdit={canEdit} requireEdit={requireEdit} onClose={() => setSelectedItemId("")} />}
        </div>
    );
}
