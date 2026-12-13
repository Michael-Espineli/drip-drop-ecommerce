import React from "react";

import { waterReadingRows } from "./waterSurveyReadings";

const present = (value) => value !== undefined && value !== null && String(value).trim() !== "";
const rowsWithValues = (rows) => rows.filter(([, value]) => present(value));

function formatDate(value, includeTime = false) {
    if (!value) return "";
    const date = typeof value.toDate === "function" ? value.toDate() : new Date(value);
    if (!Number.isFinite(date.getTime())) return "";
    return date.toLocaleString(undefined, includeTime ? { dateStyle: "medium", timeStyle: "short" } : { dateStyle: "medium" });
}

function formatPrice(cents) {
    return Number.isFinite(cents) ? (cents / 100).toLocaleString(undefined, { style: "currency", currency: "USD" }) : "";
}

export function SurveyFields({ title, rows }) {
    const fields = rowsWithValues(rows);
    if (!fields.length) return null;
    return (
        <div className="space-y-2">
            {title && <h4 className="font-semibold text-slate-900">{title}</h4>}
            <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
                {fields.map(([label, value]) => (
                    <div key={label}>
                        <dt className="text-xs font-semibold text-slate-600">{label}</dt>
                        <dd className="whitespace-pre-wrap break-words text-sm text-slate-900">{value}</dd>
                    </div>
                ))}
            </dl>
        </div>
    );
}

export function SurveyPropertyAccess({ access, showLockboxCode = false }) {
    if (!access) return null;
    const instruction = (status, value) => status === "N/A" ? status : value;
    return (
        <SurveyFields title="Property Access" rows={[
            ["Point of Entry", access.entry],
            ["Gate Code Applies", access.gate],
            ["Lockbox Location", instruction(access.lockbox, access.lockboxLocation)],
            ["Lockbox Code", showLockboxCode && access.lockbox !== "N/A" ? access.lockboxCode : ""],
            ["Key Received", access.keyReceived],
            ["HOA Access", instruction(access.hoa, access.hoaInstructions)],
            ["Parking", instruction(access.parking, access.parkingInstructions)],
            ["Pets", instruction(access.pets, access.petInstructions)],
        ]} />
    );
}

export function SurveyWaterFeatures({ profile }) {
    if (!profile) return null;
    return (
        <SurveyFields title="Pool Features" rows={[
            ["Body of Water Type", profile.kind],
            ...Object.entries(profile.features || {}).map(([label, feature]) => [
                label,
                [
                    present(feature.count) && `Count ${feature.count}`,
                    feature.details,
                    feature.condition,
                    feature.recommendReplacement && `Replacement: ${feature.recommendReplacement}`,
                ].filter(Boolean).join(" · "),
            ]),
        ]} />
    );
}

export function SurveyEquipmentAudit({ audit }) {
    if (!audit) return null;
    return <SurveyFields rows={[
        ["Condition", audit.condition],
        ["Recommend Replacement", audit.recommendReplacement],
    ]} />;
}

export default function FieldSurveyDetails({ survey, location, stop = {} }) {
    if (!survey) return null;
    const followUp = survey.followUp || {};
    const recommendation = stop.fieldEstimateWorkflow?.initialSurveyRecommendation ||
        stop.fieldEstimateWorkflow?.serviceAgreementRecommendation || {};
    const rate = recommendation.rateType || stop.recommendedServiceAgreementRateType;
    return (
        <div className="mt-5 space-y-5 border-t border-slate-200 pt-5">
            <SurveyFields rows={[
                ["Route Stop", survey.routeStop],
                ["Site Contact", location?.mainContact?.name],
                ["Phone", location?.mainContact?.phoneNumber],
                ["Email", location?.mainContact?.email],
            ]} />
            <SurveyPropertyAccess access={location?.fieldSurveyAccess} />
            <SurveyFields title="Photo Checklist" rows={[
                ...Object.entries(survey.photoChecklist || {}),
                ["Photo Notes / Where Filed", survey.photoNotes],
            ]} />

            {Object.entries(survey.waters || {}).map(([id, water]) => (
                <section key={id} className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
                    <h4 className="font-semibold text-slate-900">{water.name || "Body of Water"}</h4>
                    <SurveyWaterFeatures profile={water.profile} />
                    <SurveyFields title="Water Testing and Condition" rows={[
                        ["Water Tested and Recorded", water.tested],
                        ["Sample Date and Time", waterReadingRows(water).length ? formatDate(water.sampleAt, true) : ""],
                        ...waterReadingRows(water),
                        ["Water Condition", water.condition],
                        ["Recommend Draining", water.recommendDraining],
                        ["Reason for Draining", water.drainReason],
                        ["Pool Condition Observations", (water.observations || []).join(", ")],
                        ["Condition Notes", water.notes],
                    ]} />
                </section>
            ))}

            {!!Object.keys(survey.equipment || {}).length && (
                <section className="space-y-2">
                    <h4 className="font-semibold text-slate-900">Equipment Audit</h4>
                    <div className="grid gap-2 sm:grid-cols-2">
                        {Object.entries(survey.equipment).map(([id, item]) => (
                            <div key={id} className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                                <SurveyFields title={item.name || "Equipment"} rows={[
                                    ["Body of Water", item.waterName],
                                    ["Make", item.make],
                                    ["Model", item.model],
                                    ["Already Recorded", item.alreadyRecorded ? "Yes" : "No"],
                                ]} />
                                <SurveyEquipmentAudit audit={item.audit} />
                            </div>
                        ))}
                    </div>
                </section>
            )}
            <SurveyFields rows={[["Special Equipment / Notes", survey.specialEquipmentNotes]]} />

            {!!survey.findings?.length && (
                <section className="space-y-2">
                    <h4 className="font-semibold text-slate-900">Service Recommendations</h4>
                    {survey.findings.map((finding) => (
                        <div key={finding.id} className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                            <SurveyFields title={finding.title} rows={[
                                ["Area", finding.area],
                                ["Priority", finding.priority],
                                ["Estimated Amount", formatPrice(finding.estimatedAmountCents)],
                                ["Scope", finding.details],
                            ]} />
                        </div>
                    ))}
                </section>
            )}
            <SurveyFields title="Estimate Follow-up" rows={[
                ["Recommended Service Price", formatPrice(recommendation.recommendedPriceCents ??
                    stop.recommendedServiceAgreementPriceCents ?? stop.fieldRecommendedServiceAgreementPriceCents)],
                ["Rate", { perMonth: "Monthly", perVisit: "Per Visit", oneTime: "One Time" }[rate] || rate],
                ["Field Notes", recommendation.notes || stop.recommendedServiceAgreementNotes],
                ["Recommended By", recommendation.recommendedByUserName || stop.recommendedServiceAgreementByUserName],
                ["Recommendation Date", formatDate(recommendation.recommendedAt || stop.recommendedServiceAgreementAt, true)],
                ["Estimate Status", followUp.status],
                ["Estimate Owner", followUp.owner],
                ["Date Sent", formatDate(followUp.sentAt)],
                ["Follow-up Date", formatDate(followUp.followUpAt)],
                ["Other Recommendations", followUp.otherRecommendations],
                ["Customer Conversation Notes", followUp.customerConversation],
            ]} />
        </div>
    );
}
