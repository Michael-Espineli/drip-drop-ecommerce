import React, { useCallback, useContext, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { collection, doc, getDoc, getDocs, limit, orderBy, query, startAfter } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { format } from "date-fns/format";
import { Dialog, DialogPanel, DialogTitle } from "@headlessui/react";
import { ArrowLeftIcon } from "@heroicons/react/24/outline";
import toast from "react-hot-toast";
import { Context } from "../../../context/AuthContext";
import { getCallableAuthPayload } from "../../../utils/callableAuth";
import { getCompanyServiceLabels } from "../../../utils/companyServices";
import { db, functions } from "../../../utils/config";
import { Company } from "../../../utils/models/Company";
import { DEVELOPER_MODE_FEATURE_FLAG_ID } from "../../../utils/models/FeatureFlag";
import { userFacingErrorMessage } from "../../../utils/permissionErrors";
import { CompanyDemoDataSettings } from "../../company/setup/DevMockDataOptions";
import CompanyBillingReset from "./CompanyBillingReset";
import CompanyApiUsage from "./CompanyApiUsage";
import CompanyEmailConnections from "./CompanyEmailConnections";
import CustomerLimitOverride from "./CustomerLimitOverride";

const panel = "min-w-0 rounded-xl border border-slate-800/60 bg-slate-950 p-4 sm:p-5";
const sectionTitle = "text-lg font-bold text-[#efb12f]";
const fieldLabel = "text-sm font-semibold text-slate-200";
const field = "w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-[#efb12f]/60 focus:outline-none focus:ring-2 focus:ring-[#efb12f]/20";
const primaryButton = "inline-flex items-center justify-center rounded-md bg-[#efb12f] px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-[#efb12f]/90 disabled:cursor-not-allowed disabled:opacity-60";
const secondaryButton = "rounded-md border border-[#efb12f]/30 bg-[#efb12f]/10 px-3 py-2 text-sm font-semibold text-[#efb12f] hover:bg-[#efb12f]/15 disabled:cursor-not-allowed disabled:opacity-60";
const textLink = "text-[#efb12f] underline underline-offset-4 hover:text-amber-200";
const activityPageSize = 5;

function activityDate(value) {
  const date = value?.toDate?.() ?? (value ? new Date(value) : null);
  return date && Number.isFinite(date.getTime()) ? date : null;
}

async function loadActivity(companyId, collectionName, cursor) {
  const ref = collection(db, "companies", companyId, collectionName);
  const constraints = [orderBy("date", "desc")];
  if (cursor) constraints.push(startAfter(cursor));
  const { docs } = await getDocs(query(ref, ...constraints, limit(activityPageSize)));
  const entries = docs.map((record) => {
    const data = record.data();
    return {
      ...data,
      id: record.id || data.id,
      date: activityDate(data.date),
      dateResolved: activityDate(data.dateResolved),
    };
  });
  return { entries, cursor: docs.length === activityPageSize ? docs[docs.length - 1] : null };
}

function useCompanyActivity(companyId, collectionName, enabled) {
  const [page, setPage] = useState({ entries: null, cursor: null, loading: false, failedRequest: null });
  const requestVersion = useRef(0);

  const fetchPage = useCallback(async (cursor = null) => {
    const version = ++requestVersion.current;
    setPage((current) => ({ ...current, loading: true, failedRequest: null }));
    try {
      const nextPage = await loadActivity(companyId, collectionName, cursor);
      if (version === requestVersion.current) {
        setPage((current) => ({
          entries: cursor ? [...current.entries, ...nextPage.entries] : nextPage.entries,
          cursor: nextPage.cursor,
          loading: false,
          failedRequest: null,
        }));
      }
    } catch {
      if (version === requestVersion.current) {
        setPage((current) => ({ ...current, loading: false, failedRequest: { cursor } }));
      }
    }
  }, [companyId, collectionName]);

  useEffect(() => {
    if (!enabled) return;
    fetchPage();
    return () => { requestVersion.current += 1; };
  }, [enabled, fetchPage]);

  return { ...page, fetchPage };
}

function TagList({ values, accent = false }) {
  const tags = Array.isArray(values) ? [...new Set(values)] : [];
  if (!tags.length) return null;

  return (
    <ul className="flex flex-wrap gap-2">
      {tags.map((tag) => (
        <li key={tag} className={`max-w-full break-words rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ${
          accent ? "bg-[#efb12f]/10 text-[#efb12f] ring-[#efb12f]/25" : "bg-slate-900/70 text-slate-200 ring-slate-700"
        }`}>
          {tag}
        </li>
      ))}
    </ul>
  );
}

function CompanyField({ label, children }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-semibold uppercase tracking-wide text-slate-400">{label}</dt>
      <dd className="mt-1 break-words text-sm text-slate-100">{children || <span className="text-slate-400">None on file</span>}</dd>
    </div>
  );
}

function ActivityList({ activity, emptyMessage, label, olderLabel }) {
  const { entries, cursor, loading, failedRequest, fetchPage } = activity;
  if (!entries && !failedRequest) return <p role="status" className="text-sm text-slate-400">Loading {label}…</p>;

  return (
    <div className="space-y-3">
      {entries?.length ? (
        <ul aria-label={label} className="divide-y divide-slate-800/60">
          {entries.map((entry) => (
            <li key={entry.id} className="space-y-2 py-4 first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs text-slate-400">
                {entry.updaterName && <span className="break-words font-semibold text-slate-200">{entry.updaterName}</span>}
                {entry.date && <time dateTime={entry.date.toISOString()}>{format(entry.date, "MMM d, yyyy · h:mm a")}</time>}
              </div>
              <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-200">{entry.description}</p>
              {entry.needsResolution && (
                <p className={`text-xs font-medium ${entry.resolved ? "text-slate-400" : "text-[#efb12f]"}`}>
                  {entry.resolved
                    ? ["Resolved", entry.resolverName && `by ${entry.resolverName}`, entry.dateResolved && `on ${format(entry.dateResolved, "MMM d, yyyy")}`].filter(Boolean).join(" ")
                    : "Needs Resolution"}
                </p>
              )}
              <TagList values={entry.tags} accent />
            </li>
          ))}
        </ul>
      ) : !failedRequest && <p className="text-sm text-slate-400">{emptyMessage}</p>}
      {failedRequest && <p role="alert" className="text-sm text-red-300">Could not load {label}.</p>}
      {failedRequest ? (
        <button type="button" className={`${textLink} text-sm font-semibold`} onClick={() => fetchPage(failedRequest.cursor)}>Try again</button>
      ) : cursor && (
        <button type="button" className={`${textLink} text-sm font-semibold disabled:opacity-60`} onClick={() => fetchPage(cursor)} disabled={loading}>
          {loading ? "Loading…" : olderLabel}
        </button>
      )}
    </div>
  );
}

function CompanyProfile({ companyId }) {
  const { user, name, featureFlagsLoaded, isFeatureEnabled } = useContext(Context);
  const developerModeReleased = featureFlagsLoaded && isFeatureEnabled(DEVELOPER_MODE_FEATURE_FLAG_ID);
  const [company, setCompany] = useState(null);
  const [profileError, setProfileError] = useState("");
  const adminNotes = useCompanyActivity(companyId, "adminNotes", Boolean(company));
  const history = useCompanyActivity(companyId, "companyHistory", Boolean(company));
  const [historyOpen, setHistoryOpen] = useState(false);
  const [notes, setNotes] = useState("");
  const [tag, setTag] = useState("");
  const [tagList, setTagList] = useState([]);
  const [needsResolved, setNeedsResolved] = useState(false);
  const [isSavingNote, setIsSavingNote] = useState(false);
  const [noteError, setNoteError] = useState("");
  const [isSavingCompanyFlags, setIsSavingCompanyFlags] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function fetchCompany() {
      try {
        const snapshot = await getDoc(doc(db, "companies", companyId));
        if (cancelled) return;
        if (!snapshot.exists()) {
          setProfileError("Company could not be found.");
          return;
        }
        const data = snapshot.data();
        setCompany({ ...Company.fromFirestore(snapshot), customerLimitOverride: data.customerLimitOverride, apiAccessEnabled: data.apiAccessEnabled === true });
      } catch (error) {
        if (!cancelled) setProfileError(userFacingErrorMessage(error, "Could not load the company profile."));
      }
    }

    fetchCompany();
    return () => { cancelled = true; };
  }, [companyId]);

  function addTag() {
    const value = tag.trim();
    if (value) setTagList((current) => current.includes(value) ? current : [...current, value]);
    setTag("");
  }

  async function submitNewNote(event) {
    event.preventDefault();
    if (!user?.uid || !notes.trim() || isSavingNote) return;

    setIsSavingNote(true);
    setNoteError("");
    try {
      const authPayload = await getCallableAuthPayload();
      const { data: result } = await httpsCallable(functions, "createCompanyAdminNotes")({
        data: {
          ...authPayload,
          updaterId: user.uid,
          updaterName: name || "",
          companyId,
          description: notes,
          tags: tagList,
          needsResolution: needsResolved,
          resolved: false,
          resoloverId: "",
          resolverName: "",
          dateResolved: new Date(),
        },
      });
      if (result?.status !== 200) throw new Error(result?.error || "Could not save the note.");

      setNotes("");
      setTag("");
      setTagList([]);
      setNeedsResolved(false);
      toast.success("Admin note added.");
      await adminNotes.fetchPage();
    } catch (error) {
      setNoteError(userFacingErrorMessage(error, "Could not save the note."));
    } finally {
      setIsSavingNote(false);
    }
  }

  async function updateCompanyAdminFlags(fields, successMessage, callableName = "updateCompanyAdminFlags") {
    setIsSavingCompanyFlags(true);
    try {
      const authPayload = await getCallableAuthPayload();
      const result = await httpsCallable(functions, callableName)({ companyId, ...fields, ...authPayload });
      const updatedFields = result.data?.company || fields;
      setCompany((current) => ({
        ...current,
        ...updatedFields,
        lastVerified: activityDate(updatedFields.lastVerified) || current.lastVerified,
      }));
      toast.success(successMessage);
    } catch (error) {
      toast.error(userFacingErrorMessage(error, "Could not update the company."));
    } finally {
      setIsSavingCompanyFlags(false);
    }
  }

  const verification = company?.needToVerify ? "Verification pending" : company?.verified ? "Verified" : "Unverified";
  const serviceLabels = getCompanyServiceLabels(company?.services);

  return (
    <div className="min-h-screen bg-slate-900 px-4 py-5 text-slate-100 sm:px-6 xl:px-8">
      <div className="mx-auto max-w-screen-2xl space-y-5">
        <header className={`${panel} sm:px-6`}>
          <Link to="/admin/company" className="inline-flex items-center gap-2 text-sm font-medium text-slate-300 hover:text-[#efb12f]">
            <ArrowLeftIcon className="h-4 w-4" aria-hidden="true" />
            Companies
          </Link>
          <div className="mt-4 flex flex-wrap items-end justify-between gap-4">
            <div className="min-w-0">
              <h1 className="break-words text-2xl font-bold tracking-tight text-[#efb12f] sm:text-3xl">
                {company ? company.name || "Unnamed Company" : "Company Profile"}
              </h1>
              {company && (
                <span className={`mt-3 inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ${
                  company.needToVerify || company.verified
                    ? "bg-[#efb12f]/10 text-[#efb12f] ring-[#efb12f]/30"
                    : "bg-red-500/15 text-red-200 ring-red-500/30"
                }`}>{verification}</span>
              )}
            </div>
            {company && !company.verified && (
              <button type="button" className={primaryButton} disabled={isSavingCompanyFlags}
                onClick={() => updateCompanyAdminFlags({ verified: true }, "Company verified.")}>
                Verify Company
              </button>
            )}
          </div>
        </header>

        {profileError && <p role="alert" className="text-sm text-red-300">{profileError}</p>}
        {!company && !profileError && <p role="status" className="text-sm text-slate-300">Loading company profile…</p>}

        {company && (
          <>
            <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
              <div className="min-w-0 space-y-5">
                <section aria-labelledby="company-overview" className={panel}>
                  <h2 id="company-overview" className={sectionTitle}>Company Overview</h2>
                  <dl className="mt-4 grid gap-x-6 gap-y-4 sm:grid-cols-2">
                    <CompanyField label="Owner">{company.ownerName}</CompanyField>
                    <CompanyField label="Email">{company.email}</CompanyField>
                    <CompanyField label="Phone">{company.phoneNumber}</CompanyField>
                    {company.dateCreated && <CompanyField label="Joined">{format(company.dateCreated, "MMM d, yyyy")}</CompanyField>}
                    <CompanyField label="Website">
                      {company.websiteURL && <a className={textLink} href={company.websiteURL} target="_blank" rel="noreferrer">Visit website</a>}
                    </CompanyField>
                    <CompanyField label="Yelp">
                      {company.yelpURL && <a className={textLink} href={company.yelpURL} target="_blank" rel="noreferrer">View on Yelp</a>}
                    </CompanyField>
                  </dl>

                  <div className="mt-5 space-y-4 border-t border-slate-800/60 pt-4">
                    <div>
                      <h3 className={`${fieldLabel} mb-2`}>Services</h3>
                      {serviceLabels.length ? <TagList values={serviceLabels} /> : <p className="text-sm text-slate-400">None on file</p>}
                    </div>
                    <div>
                      <h3 className={`${fieldLabel} mb-2`}>Service ZIP Codes</h3>
                      {company.serviceZipCodes.length ? <TagList values={company.serviceZipCodes} accent /> : <p className="text-sm text-slate-400">None on file</p>}
                    </div>
                  </div>
                </section>

                <section aria-labelledby="company-settings" className={`${panel} space-y-4`}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 id="company-settings" className={sectionTitle}>Company Settings</h2>
                    <Link to="#company-email-connections" className={`${textLink} text-sm font-semibold`}>External Connections</Link>
                  </div>
                  <label className="flex items-center justify-between gap-4 rounded-lg border border-slate-800/60 bg-slate-900/40 p-3">
                    <span>
                      <span className={`block ${fieldLabel}`}>Hide From Browse</span>
                      <span className="mt-1 block text-xs text-slate-400">Hidden companies do not show on Browse Companies pages.</span>
                    </span>
                    <input type="checkbox" checked={company.hideFromBrowse === true} disabled={isSavingCompanyFlags}
                      className="h-5 w-5 shrink-0 accent-[#efb12f]"
                      onChange={(event) => {
                        const hideFromBrowse = event.target.checked;
                        updateCompanyAdminFlags({ hideFromBrowse },
                          hideFromBrowse ? "Company hidden from browse pages." : "Company visible on browse pages.");
                      }} />
                  </label>
                  <CustomerLimitOverride override={company.customerLimitOverride} saving={isSavingCompanyFlags}
                    onSave={(customerLimitOverride) => updateCompanyAdminFlags({ customerLimitOverride }, "Customer limit override saved.")} />
                  <label className="flex items-center justify-between gap-4 rounded-lg border border-slate-800/60 bg-slate-900/40 p-3">
                    <span>
                      <span className={`block ${fieldLabel}`}>API Access</span>
                      <span className="mt-1 block text-xs text-slate-400">
                        {developerModeReleased
                          ? "Allow this company to open Developer Mode and use the read-only API."
                          : "Developer Mode becomes available when feature flag 25 is on."}
                      </span>
                    </span>
                    <input type="checkbox" checked={company.apiAccessEnabled === true} disabled={isSavingCompanyFlags}
                      className="h-5 w-5 shrink-0 accent-[#efb12f]"
                      onChange={(event) => {
                        const apiAccessEnabled = event.target.checked;
                        updateCompanyAdminFlags({ apiAccessEnabled }, apiAccessEnabled ? "Company API access enabled." : "Company API access disabled.",
                          "setCompanyDeveloperApiAccess");
                      }} />
                  </label>
                  <CompanyApiUsage companyId={companyId} />
                  <CompanyDemoDataSettings adminDemo companyId={companyId} companyName={company.name || "this company"}
                    onDemoChange={() => setCompany(current => ({ ...current, hideFromBrowse: true }))} />
                </section>

                <CompanyEmailConnections companyId={companyId} />

                <section aria-labelledby="billing-tools" className={`${panel} flex flex-wrap items-center justify-between gap-3`}>
                  <h2 id="billing-tools" className={sectionTitle}>Billing Tools</h2>
                  <div className="w-full sm:w-auto">
                    <CompanyBillingReset companyId={companyId} companyName={company.name} onComplete={history.fetchPage} />
                  </div>
                </section>
              </div>

              <section aria-labelledby="admin-notes" className={`${panel} space-y-4`}>
                <h2 id="admin-notes" className={sectionTitle}>Admin Notes</h2>
                <form onSubmit={submitNewNote} className="space-y-3 rounded-lg border border-slate-800/60 bg-slate-900/40 p-3 sm:p-4">
                  <label className={`block ${fieldLabel}`}>
                    Note
                    <textarea value={notes} onChange={(event) => setNotes(event.target.value)} rows={3}
                      className={`mt-1.5 block resize-y font-normal ${field}`} />
                  </label>

                  <div className="flex flex-wrap items-end gap-2">
                    <label className={`min-w-36 flex-1 ${fieldLabel}`}>
                      Tag
                      <input value={tag} onChange={(event) => setTag(event.target.value)} className={`mt-1.5 block font-normal ${field}`}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                            event.preventDefault();
                            addTag();
                          }
                        }} />
                    </label>
                    <button type="button" onClick={addTag} disabled={!tag.trim()} className={secondaryButton}>Add Tag</button>
                  </div>

                  <TagList values={tagList} accent />
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <label className="inline-flex items-center gap-2 text-sm text-slate-200">
                      <input type="checkbox" checked={needsResolved} className="h-4 w-4 accent-[#efb12f]"
                        onChange={(event) => setNeedsResolved(event.target.checked)} />
                      Needs Resolution
                    </label>
                    <button type="submit" disabled={!notes.trim() || isSavingNote} className={primaryButton}>
                      {isSavingNote ? "Saving note…" : "Submit Note"}
                    </button>
                  </div>
                  {noteError && <p role="alert" className="text-sm text-red-300">{noteError}</p>}
                </form>
                <div className="max-h-80 overflow-y-auto pr-1" tabIndex={0} role="group" aria-label="Admin note entries">
                  <ActivityList activity={adminNotes} label="admin notes" emptyMessage="No admin notes yet." olderLabel="Load older notes" />
                </div>
              </section>
            </div>

            <footer className="border-t border-slate-800/60 pt-4">
              <button type="button" aria-haspopup="dialog" className={`${textLink} text-sm font-semibold`} onClick={() => setHistoryOpen(true)}>
                Company History
              </button>
            </footer>

            <Dialog open={historyOpen} onClose={() => setHistoryOpen(false)} className="relative z-[70]">
              <div className="fixed inset-0 bg-slate-950/75" aria-hidden="true" />
              <div className="fixed inset-0 flex items-center justify-center p-4">
                <DialogPanel className={`${panel} flex max-h-[85dvh] w-full max-w-2xl flex-col gap-4 border-slate-700 text-slate-100 shadow-2xl`}>
                  <div className="flex shrink-0 items-center justify-between gap-3">
                    <DialogTitle className={sectionTitle}>Company History</DialogTitle>
                    <button type="button" className={secondaryButton} onClick={() => setHistoryOpen(false)} data-autofocus>
                      Close
                    </button>
                  </div>
                  <div className="min-h-0 overflow-y-auto pr-2" tabIndex={0} role="group" aria-label="History entries">
                    <ActivityList activity={history} label="company history" emptyMessage="No company history yet." olderLabel="Load older history" />
                  </div>
                </DialogPanel>
              </div>
            </Dialog>
          </>
        )}
      </div>
    </div>
  );
}

export default function CompanyDetailView() {
  const { companyId } = useParams();
  return <CompanyProfile key={companyId} companyId={companyId} />;
}
