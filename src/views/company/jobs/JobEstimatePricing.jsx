import React, { useCallback, useEffect, useState } from "react";
import { Dialog, DialogPanel, DialogTitle } from "@headlessui/react";
import { httpsCallable } from "firebase/functions";
import { Link } from "react-router-dom";
import { functions } from "../../../utils/config";
import { appConfirm } from "../../../utils/appDialog";
import { getCallableAuthPayload } from "../../../utils/callableAuth";
import { userFacingErrorMessage } from "../../../utils/permissionErrors";

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
export const jobPricingMoney = (cents) => money.format((cents ?? 0) / 100);

export function jobPricingCents(value) {
    const input = String(value ?? "").trim();
    if (!/^(?:[0-9]+(?:\.[0-9]{1,2})?|\.[0-9]{1,2})$/.test(input)) return null;
    const [dollars, decimal = ""] = input.split(".");
    const cents = Number(dollars) * 100 + Number(decimal.padEnd(2, "0"));
    return Number.isSafeInteger(cents) && cents > 0 && cents <= 999999999999 ? cents : null;
}

export function jobPricingTerms({ mode, hourlyRate, cap }) {
    if (mode === "fixed") return { mode };
    const hourlyRateCents = jobPricingCents(hourlyRate);
    const capCents = jobPricingCents(cap);
    return hourlyRateCents && (capCents || !cap.trim())
        ? { mode, hourlyRateCents, ...(capCents ? { capCents } : {}) }
        : null;
}

export const fixedJobPricing = { mode: "fixed", hourlyRate: "", cap: "" };

export function JobPricingFields({ value, onChange, disabled }) {
    const set = (field) => (event) => onChange({ ...value, [field]: event.target.value });
    return (
        <fieldset disabled={disabled} className="grid gap-3">
            <label className="grid gap-1 text-sm font-medium">Pricing
                <select value={value.mode} onChange={set("mode")} className="rounded-md border border-slate-300 bg-white px-3 py-2">
                    <option value="fixed">Fixed price</option>
                    <option value="updating">Updating estimate</option>
                </select>
            </label>
            {value.mode === "updating" && (
                <div className="grid gap-3 sm:grid-cols-2">
                    <label className="grid gap-1 text-sm font-medium">Hourly customer rate
                        <input required inputMode="decimal" value={value.hourlyRate} onChange={set("hourlyRate")}
                            className="rounded-md border border-slate-300 px-3 py-2" />
                    </label>
                    <label className="grid gap-1 text-sm font-medium">Not-to-exceed amount (optional)
                        <input inputMode="decimal" value={value.cap} onChange={set("cap")}
                            className="rounded-md border border-slate-300 px-3 py-2" />
                    </label>
                    <p className="text-sm text-slate-600 sm:col-span-2">Leave the amount blank for a flexible job with no spending cap. The customer must approve any increase to an agreed limit.</p>
                </div>
            )}
        </fieldset>
    );
}

export async function callJobPricing(endpoint, data) {
    const auth = await getCallableAuthPayload();
    const response = await httpsCallable(functions, endpoint)({ ...auth, ...data });
    return response.data;
}

const buttonClass = "rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-semibold disabled:opacity-50";
const linkClass = "text-sm font-semibold text-blue-700 underline";
const waitStatuses = ["draft", "sent", "revised"];
const dollarInput = (cents) => cents == null ? "" : (cents / 100).toFixed(2);
const pricingLabel = ({ mode, capCents }) => mode !== "updating" ? "Fixed price"
    : capCents == null ? "Flexible (no spending cap)" : "Updating estimate with a spending cap";
const failureTitles = {
    load: "Job pricing couldn’t load.",
    prepare: "The approval request couldn’t be prepared.",
    approvalEmail: "The approval email couldn’t be sent.",
    configure: "Pricing terms couldn’t be saved.",
    issue: "The invoice couldn’t be issued.",
    invoiceEmail: "The invoice email couldn’t be sent.",
};

function billingFailure(failure, action, { jobId, customerId, invoiceId }) {
    const code = String(failure?.code || "").split("/").pop();
    const message = ["failed-precondition", "invalid-argument", "not-found", "already-exists", "permission-denied", "unauthenticated"].includes(code)
        ? userFacingErrorMessage(failure) : "";
    const issue = failure?.message || "";
    const result = { title: failureTitles[action], message };
    const jobUrl = `/company/jobs/detail/${jobId}`;
    if (code === "permission-denied") return { ...result, guidance: "Ask a company administrator to check your billing and email permissions.",
        to: "/company/companyUsers", label: "Open Company Users" };
    if (code === "unauthenticated") return { ...result, guidance: "Sign in again and return to this job." };
    if (/verify your sender|sender identity|no longer accepts the company sender/i.test(issue)) {
        return { ...result, guidance: "Enter your company email address and finish SendGrid verification, then retry from Billing.",
            to: "/Company/EmailConfiguration", label: "Verify company sender" };
    }
    if (/\b(?:customer(?:’s|'s)? (?:billing )?email|recipient email)\b/i.test(issue)) {
        if (action === "invoiceEmail" && invoiceId) return { ...result, guidance: "Edit the Billing Email on the saved invoice and retry sending it.",
            to: `/company/sales/invoices/${invoiceId}`, label: "Open sales invoice" };
        if (customerId) return { ...result, guidance: "Save a valid email on the customer’s profile, then return here and retry.",
            to: `/company/customers/details/${customerId}/profile`, label: "Open customer profile" };
    }
    if (/company email|sendgrid|(?:agreement|invoice) review base url|email configuration/i.test(issue) ||
        (!message && ["approvalEmail", "invoiceEmail"].includes(action))) {
        return { ...result, guidance: "Check that company email is enabled and the sender is verified, then retry from Billing.",
            to: "/Company/EmailConfiguration", label: "Open Email Configuration" };
    }
    if (/billable minutes|completed visit/i.test(issue)) return { ...result, guidance: "Open the completed visits and confirm their billable time.",
        to: `${jobUrl}/actual`, label: "Open Schedule & Work" };
    if (/legacy task|price breakdown|taxable|pricing lines|billing lines|billing quantities|needs terms|line item|unit price|priced service/i.test(issue)) {
        return { ...result, guidance: "Review the saved services, products, and prices in the Job Plan, then return to Billing.",
            to: `${jobUrl}/create-plans`, label: "Open Job Plan" };
    }
    if (/^(?:The customer must accept|The customer must approve)/i.test(issue)) {
        return { ...result, guidance: "Open the estimate and use the approval controls on this page to request customer approval.",
            to: "#job-estimate-recap", label: "View estimate recap" };
    }
    if (/current job price/i.test(issue)) return { ...result, message: "The invoice review is out of date.",
        guidance: "Refresh pricing, then review the updated invoice before issuing it." };
    return { ...result, guidance: action === "load" ? "Refresh pricing to try loading it again."
        : "Refresh pricing to check the latest billing status, then retry the action if it’s still available." };
}

function billingEstimate(summary, job) {
    if (summary?.originalEstimate) return summary.originalEstimate;
    const accepted = summary?.accepted || Boolean(job.dateEstimateAccepted);
    const totalAmountCents = summary?.originalTotalCents ?? (accepted ? job.acceptedEstimateTotalCents : null) ?? job.estimateTotalCents ?? job.rate;
    const discountAmountCents = (accepted ? job.acceptedEstimateDiscountCents : null) ?? job.estimateDiscountCents ?? 0;
    const taxAmountCents = (accepted ? job.acceptedEstimateTaxAmountCents : null) ?? job.estimateTaxAmountCents ?? 0;
    return {
        lines: (accepted ? job.acceptedEstimateLineItems : null) ?? job.estimateLineItems ?? [],
        subtotalAmountCents: (accepted ? job.acceptedEstimateSubtotalCents : null) ?? job.estimateSubtotalCents ??
            (totalAmountCents == null ? null : Number(totalAmountCents) + Number(discountAmountCents) - Number(taxAmountCents)),
        discountAmountCents, taxAmountCents, totalAmountCents,
    };
}

function EstimateAmounts({ estimate }) {
    return (
        <>
            {estimate.lines.length > 0 ? (
                <ul className="divide-y divide-slate-100 text-sm">
                    {estimate.lines.map((line, index) => {
                        const name = line.name || line.title || line.description || "Estimate item";
                        const amount = line.totalAmountCents ?? (line.unitAmountCents == null ? null : Math.round((line.quantity ?? 1) * line.unitAmountCents));
                        return <li key={`${line.id || "line"}-${index}`} className="flex items-start justify-between gap-3 py-2">
                            <span>{name}
                                {line.quantity != null && <span className="ml-2 text-slate-500">× {line.quantity}</span>}
                                {line.description && line.description !== name && <span className="block text-slate-500">{line.description}</span>}
                            </span>
                            {amount != null && <span className="tabular-nums">{jobPricingMoney(amount)}</span>}
                        </li>;
                    })}
                </ul>
            ) : <p className="text-sm text-slate-600">No itemized prices are saved for this estimate.</p>}
            <dl className="grid gap-1 border-t border-slate-200 pt-3 text-sm">
                {estimate.subtotalAmountCents != null && <div className="flex justify-between gap-2"><dt>Subtotal</dt><dd>{jobPricingMoney(estimate.subtotalAmountCents)}</dd></div>}
                {Number(estimate.discountAmountCents) > 0 && <div className="flex justify-between gap-2"><dt>Discount</dt><dd>{jobPricingMoney(-estimate.discountAmountCents)}</dd></div>}
                {Number(estimate.taxAmountCents) > 0 && <div className="flex justify-between gap-2"><dt>Tax</dt><dd>{jobPricingMoney(estimate.taxAmountCents)}</dd></div>}
                {estimate.totalAmountCents != null && <div className="flex justify-between gap-2 font-semibold"><dt>Estimate total</dt><dd>{jobPricingMoney(estimate.totalAmountCents)}</dd></div>}
            </dl>
        </>
    );
}

function EstimateRecap({ estimate, estimateUrl, pendingUrl, job }) {
    const [showPreview, setShowPreview] = useState(false);

    return (
        <section id="job-estimate-recap" aria-labelledby="job-estimate-recap-title" className="grid gap-3 rounded-lg border border-slate-200 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 id="job-estimate-recap-title" className="font-semibold text-slate-900">Estimate recap</h4>
                <div className="flex flex-wrap gap-3">
                    {estimateUrl ? <Link to={estimateUrl} className={linkClass}>Open DripDrop estimate</Link>
                        : <button type="button" className={linkClass} onClick={() => setShowPreview(true)}>Preview DripDrop estimate</button>}
                    {pendingUrl && <Link to={pendingUrl} className={linkClass}>Open higher-limit request</Link>}
                </div>
            </div>
            <EstimateAmounts estimate={estimate} />
            <Dialog open={showPreview} onClose={setShowPreview} className="company-theme relative z-[70]">
                <div className="fixed inset-0 bg-slate-950/60" aria-hidden="true" />
                <div className="fixed inset-0 grid place-items-center overflow-y-auto p-4">
                    <DialogPanel className="grid w-full max-w-xl gap-3 rounded-lg border border-slate-200 bg-white p-5 shadow-xl">
                        <DialogTitle className="text-lg font-bold text-slate-950">DripDrop estimate preview</DialogTitle>
                        {(job.internalId || job.customerName) && <p className="text-sm text-slate-600">{[job.internalId, job.customerName].filter(Boolean).join(" · ")}</p>}
                        {job.description && <p className="whitespace-pre-wrap text-sm text-slate-700">{job.description}</p>}
                        <EstimateAmounts estimate={estimate} />
                        <button type="button" className={`${buttonClass} justify-self-end`} onClick={() => setShowPreview(false)}>Close</button>
                    </DialogPanel>
                </div>
            </Dialog>
        </section>
    );
}

export function FollowUpPricing({ companyId, jobId, onReviewPricing, disabled }) {
    const [summary, setSummary] = useState(null);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        let active = true;
        callJobPricing("manageJobEstimatePricing", { companyId, jobId, action: "summary" }).then(
            (result) => { if (active) setSummary(result); },
            () => { if (active) setFailed(true); },
        );
        return () => { active = false; };
    }, [companyId, jobId]);

    const atCap = summary?.accepted && summary.capCents != null && summary.totalCents >= summary.capCents;
    return (
        <section aria-label="Follow-up pricing" className="mx-5 mt-4 space-y-1 rounded-md border border-slate-200 bg-slate-50 p-3 text-sm">
            <p className="font-semibold">{summary ? pricingLabel(summary) : failed ? "Job pricing unavailable" : "Checking job pricing…"}</p>
            {summary?.capCents != null && (
                <p>{summary.accepted ? "Approved limit" : "Not-to-exceed amount"} {jobPricingMoney(summary.capCents)}</p>
            )}
            {atCap && <p className="text-amber-950">The approved limit has been reached. Get customer approval before doing work above the limit.</p>}
            {Boolean(summary?.accepted && summary.capCents != null && summary.unconfirmed) && (
                <p>Confirm billable time on completed visits to see the current charges against the limit.</p>
            )}
            <button type="button" className={linkClass} disabled={disabled} onClick={onReviewPricing}>Review job pricing</button>
        </section>
    );
}

export default function JobEstimatePricing({ companyId, jobId, job = {}, customerId = job.customerId,
    estimatePath = "/company/sales/agreements", externalBilling = false, onConfigured }) {
    const [summary, setSummary] = useState(null);
    const [draft, setDraft] = useState(null);
    const [newCap, setNewCap] = useState(null);
    const [showReview, setShowReview] = useState(false);
    const [busy, setBusy] = useState(false);
    const [loadError, setLoadError] = useState(null);
    const [actionError, setActionError] = useState(null);
    const [preparedRequest, setPreparedRequest] = useState(null);
    const [message, setMessage] = useState("");
    const command = useCallback((action, extra = {}) =>
        callJobPricing("manageJobEstimatePricing", { companyId, jobId, action, ...extra }),
    [companyId, jobId]);

    const refresh = useCallback(async () => {
        try {
            const next = await command("summary");
            setSummary(next);
            setPreparedRequest(null);
            setLoadError(null);
        } catch (failure) {
            setLoadError(failure);
        }
    }, [command]);

    useEffect(() => {
        void refresh();
        window.addEventListener("focus", refresh);
        return () => window.removeEventListener("focus", refresh);
    }, [refresh]);

    const run = async (action, perform) => {
        if (busy) return;
        let step = action;
        setBusy(true);
        setActionError(null);
        setMessage("");
        try {
            await perform((next) => { step = next; });
        } catch (failure) {
            setActionError({ failure, step });
        } finally {
            await refresh();
            setBusy(false);
        }
    };

    const sendApproval = (capCents) => run("prepare", async (setStep) => {
        if (externalBilling) return;
        const requestedCap = capCents ?? (summary.accepted ? summary.pendingCapCents : null);
        const { agreementId } = requestedCap == null ? await command("prepare") : await command("increaseCap", { capCents: requestedCap });
        setPreparedRequest({ id: agreementId, isCapRequest: requestedCap != null });
        setStep("approvalEmail");
        const result = await callJobPricing("sendServiceAgreementEmail", { companyId, agreementId });
        if (result.status !== 200) throw new Error("The approval email could not be sent.");
        setNewCap(null);
        setMessage(result.testMode ? "Approval email sent in test mode." : "Approval email sent.");
    });

    const issueInvoice = () => run("issue", async () => {
        if (externalBilling) return;
        if (!await appConfirm({
            title: "Issue invoice",
            message: `Issue the reviewed invoice for ${jobPricingMoney(summary.totalCents)}?`,
            confirmLabel: "Issue invoice",
        })) return;
        await callJobPricing("createJobSalesInvoice", { companyId, jobId, pricingReviewHash: summary.reviewHash });
        setMessage("Invoice issued.");
    });

    const sendInvoice = () => run("invoiceEmail", async () => {
        if (externalBilling) return;
        const result = await callJobPricing("sendSalesInvoiceEmail", {
            companyId, invoiceId: summary.invoiceId, invoiceBaseUrl: window.location.origin,
        });
        if (result.status !== 200) throw new Error("The invoice email could not be sent.");
        setMessage(result.testMode ? "Invoice email sent in test mode." : "Invoice emailed.");
    });

    const waiting = waitStatuses.includes(summary?.pendingStatus);
    const configured = draft && jobPricingTerms(draft);
    const proposedCap = jobPricingCents(newCap);
    const accepted = summary?.accepted ?? Boolean(job.dateEstimateAccepted);
    const estimateId = summary?.originalAgreementId || job.salesEstimateAgreementId || job.salesAgreementId ||
        (!accepted ? preparedRequest?.id || summary?.pendingAgreementId : "");
    const pendingId = accepted && (preparedRequest?.isCapRequest ? preparedRequest.id : summary?.pendingAgreementId);
    const estimateUrl = (id) => id ? `${estimatePath}/${encodeURIComponent(id)}` : "";
    const recovery = { jobId, customerId, invoiceId: summary?.invoiceId };
    const error = actionError && (!externalBilling || actionError.step === "configure") ? billingFailure(actionError.failure, actionError.step, recovery)
        : loadError ? billingFailure(loadError, "load", recovery) : null;
    return (
        <section id="job-pricing" aria-label="Job pricing" className="grid scroll-mt-4 gap-4 rounded-xl border border-slate-200 bg-white p-5">
            <h3 className="text-lg font-bold text-slate-900">Job Pricing</h3>
            {error && <div role="alert" className="grid gap-1 rounded-lg bg-red-50 p-3 text-sm text-red-900">
                <p className="font-semibold">{error.title}</p>
                {error.message && <p>{error.message}</p>}
                <p>{error.guidance}</p>
                {error.to?.startsWith("#") ? <a href={error.to} className={linkClass}>{error.label}</a>
                    : error.to ? <Link to={error.to} className={linkClass}>{error.label}</Link>
                    : <button type="button" className={`${linkClass} justify-self-start`} onClick={refresh} disabled={busy}>Refresh job pricing</button>}
            </div>}
            {message && <p role="status" className="text-sm text-slate-700">{message}</p>}
            {!summary ? (
                !loadError && <p>Loading job pricing…</p>
            ) : (
                <>
                    <dl className="grid gap-3 text-sm sm:grid-cols-3">
                        <div><dt>Pricing</dt><dd className="font-semibold">{pricingLabel(summary)}</dd></div>
                        {summary.totalCents != null && <div><dt>{summary.invoiceId ? "Invoice total" : summary.overCap ? "Recorded charges" : "Billable to date"}</dt><dd className="font-semibold">{jobPricingMoney(summary.totalCents)}</dd></div>}
                        {summary.hourlyRateCents != null && <div><dt>Customer labor rate</dt><dd>{jobPricingMoney(summary.hourlyRateCents)} / hour</dd></div>}
                        {summary.capCents != null && <div><dt>{summary.accepted ? "Approved limit" : "Not-to-exceed amount"}</dt><dd>{jobPricingMoney(summary.capCents)}</dd></div>}
                        {waiting && summary.accepted && summary.pendingCapCents != null && <div><dt>Requested limit</dt><dd>{jobPricingMoney(summary.pendingCapCents)}</dd></div>}
                    </dl>
                    {summary.overCap && <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-950">Customer approval required. Pause further billable work above the approved limit.</p>}
                    {Boolean(summary.unconfirmed) && <p className="text-sm">Confirm billable minutes for {summary.unconfirmed} completed visit(s) before invoicing.</p>}
                    {Boolean(summary.unpricedParts) && <p className="text-sm">{summary.unpricedParts} part line(s) are outside accepted pricing.</p>}
                    {!externalBilling && waiting && <p className="text-sm">{summary.pendingStatus === "draft" ? "Approval email pending" : "Waiting for customer approval"}</p>}
                    {summary.pendingStatus === "rejected" && <p className="text-sm">Customer declined the request.</p>}
                    <div className="flex flex-wrap gap-2">
                        <button type="button" className={buttonClass} onClick={refresh} disabled={busy}>Refresh pricing</button>
                        {summary.canConfigure && <button type="button" className={buttonClass} disabled={busy} onClick={() => setDraft({
                            mode: summary.mode, hourlyRate: dollarInput(summary.hourlyRateCents), cap: dollarInput(summary.capCents),
                        })}>Edit pricing</button>}
                        {!externalBilling && summary.canManage && !summary.invoiceId && (!summary.accepted || waiting) && (
                            <button type="button" className={buttonClass} disabled={busy} onClick={() => sendApproval()}>
                                {waiting ? "Resend approval email" : "Send estimate for approval"}
                            </button>
                        )}
                        {!externalBilling && summary.canManage && !summary.invoiceId && summary.accepted && summary.mode === "updating" && summary.capCents != null && (
                            <button type="button" className={buttonClass} disabled={busy} onClick={() => setNewCap("")}>Request higher limit</button>
                        )}
                        {summary.accepted && (!externalBilling || summary.invoiceId) && (
                            <button type="button" className={buttonClass} aria-expanded={showReview} onClick={() => setShowReview(!showReview)}>
                                {summary.invoiceId ? "View invoice" : "Review invoice"}
                            </button>
                        )}
                        {summary.invoiceId && <Link to={`/company/sales/invoices/${summary.invoiceId}`} className={buttonClass}>Open sales invoice</Link>}
                        {!externalBilling && summary.canManage && summary.invoiceId && <button type="button" className={buttonClass} disabled={busy} onClick={sendInvoice}>Email invoice</button>}
                    </div>
                    {draft && (
                        <form className="grid gap-3 rounded-lg border p-3" onSubmit={(event) => {
                            event.preventDefault();
                            if (!configured) return;
                            run("configure", async () => {
                                await command("configure", { pricing: configured });
                                setDraft(null);
                                onConfigured?.(configured);
                            });
                        }}>
                            <JobPricingFields value={draft} onChange={setDraft} disabled={busy} />
                            <div className="flex gap-2">
                                <button type="submit" className={buttonClass} disabled={busy || !configured}>Save pricing</button>
                                <button type="button" className={buttonClass} disabled={busy} onClick={() => setDraft(null)}>Cancel</button>
                            </div>
                        </form>
                    )}
                    {!externalBilling && newCap !== null && (
                        <form className="grid gap-3 rounded-lg border p-3" onSubmit={(event) => {
                            event.preventDefault();
                            if (proposedCap > summary.capCents) sendApproval(proposedCap);
                        }}>
                            <label className="grid gap-1 text-sm font-medium">New not-to-exceed amount
                                <input required inputMode="decimal" value={newCap} onChange={(event) => setNewCap(event.target.value)} className="rounded-md border p-2" />
                            </label>
                            <p className="text-sm">The new limit takes effect when the customer approves it.</p>
                            <div className="flex gap-2">
                                <button type="submit" className={buttonClass} disabled={busy || !(proposedCap > summary.capCents)}>Send approval request</button>
                                <button type="button" className={buttonClass} disabled={busy} onClick={() => setNewCap(null)}>Cancel</button>
                            </div>
                        </form>
                    )}
                    {showReview && (!externalBilling || summary.invoiceId) && (
                        <section aria-label="Invoice review" className="grid gap-3 rounded-lg border p-3">
                            <dl className="grid gap-2 text-sm">
                                {(summary.lines || []).map((line) => (
                                    <div key={line.id} className="flex justify-between gap-2">
                                        <dt>{line.name} · {line.description || line.quantity}</dt>
                                        <dd>{jobPricingMoney(line.totalAmountCents)}</dd>
                                    </div>
                                ))}
                                {Boolean(summary.price?.discountAmountCents) && <div className="flex justify-between"><dt>Discount</dt><dd>{jobPricingMoney(-summary.price.discountAmountCents)}</dd></div>}
                                {Boolean(summary.price?.taxAmountCents) && <div className="flex justify-between"><dt>Tax</dt><dd>{jobPricingMoney(summary.price.taxAmountCents)}</dd></div>}
                                <div className="flex justify-between font-semibold"><dt>Total</dt><dd>{jobPricingMoney(summary.totalCents)}</dd></div>
                            </dl>
                            {!externalBilling && summary.canManage && !summary.invoiceId && <button type="button" className={buttonClass} disabled={busy || !summary.reviewHash} onClick={issueInvoice}>Issue invoice</button>}
                        </section>
                    )}
                </>
            )}
            <EstimateRecap estimate={billingEstimate(summary, job)} estimateUrl={estimateUrl(estimateId)}
                pendingUrl={estimateUrl(pendingId !== estimateId ? pendingId : "")} job={job} />
        </section>
    );
}

export function JobVisitBillableTime({ companyId, serviceStopId, materialsVersion, stopStatus }) {
    const [visit, setVisit] = useState(null);
    const [draft, setDraft] = useState(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    const command = useCallback((action, extra = {}) => callJobPricing("manageJobEstimatePricing", {
        companyId, serviceStopId, action, ...extra,
    }), [companyId, serviceStopId]);

    const refresh = useCallback(async () => {
        try {
            setVisit(await command("visit"));
            setError("");
        } catch (failure) {
            setError(userFacingErrorMessage(failure, "Could not load billable time for this visit."));
        }
    }, [command]);

    useEffect(() => { void refresh(); }, [refresh, materialsVersion, stopStatus]);
    useEffect(() => {
        window.addEventListener("focus", refresh);
        return () => window.removeEventListener("focus", refresh);
    }, [refresh]);

    const minutes = draft ?? String(visit?.minutes ?? "");
    const validMinutes = /^\d+$/.test(minutes) && Number(minutes) <= 1440;
    const save = async (event) => {
        event.preventDefault();
        if (!validMinutes || saving) return;
        setSaving(true);
        setError("");
        try {
            const saved = await command("time", { minutes: Number(minutes) });
            setVisit((current) => ({ ...current, minutes: saved.minutes }));
            setDraft(null);
            await refresh();
        } catch (failure) {
            setError(userFacingErrorMessage(failure, "Could not save billable time."));
        } finally {
            setSaving(false);
        }
    };

    if (visit?.mode !== "updating") return error && <div role="alert" className="mb-4 text-sm text-red-700">
        {error} <button type="button" className="underline" onClick={() => { setError(""); void refresh(); }}>Retry</button>
    </div>;
    return (
        <form className="mb-4 grid gap-2 rounded-lg border border-slate-200 p-4 text-sm" onSubmit={save}>
            <h4 className="font-semibold">Billable time</h4>
            {error && <p role="alert" className="text-red-700">{error}</p>}
            {visit.accepted && visit.capCents == null && <p>Flexible pricing with no spending cap.</p>}
            {visit.atCap ? (
                <p className="text-amber-900">Pause work above the approved limit until the customer approves a higher amount.</p>
            ) : visit.remainingCents != null && (
                <p>{jobPricingMoney(visit.remainingCents)} remaining under the approved limit.</p>
            )}
            {visit.approvalPending && <p>Customer pricing approval pending.</p>}
            <div className="flex flex-wrap items-end gap-2">
                <label className="grid gap-1 font-medium">Billable minutes
                    <input type="number" required min="0" max="1440" step="1" value={minutes} disabled={saving}
                        onChange={(event) => setDraft(event.target.value)} className="w-36 rounded-md border px-3 py-2" />
                </label>
                <button type="submit" className={buttonClass} disabled={saving || !validMinutes}>
                    {visit.minutes == null ? "Confirm billable time" : "Update billable time"}
                </button>
            </div>
            {visit.minutes != null && <p role="status">{visit.minutes} minutes confirmed. Time counts when the visit is complete.</p>}
        </form>
    );
}
