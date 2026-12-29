const { billingEmailAmount, renderBillingEmail } = require("../customerBillingEmail");
const {legacyCallable}=require('../legacyCallable');
const { HttpsError } = require('../appErrors');

const { onCall } = require("firebase-functions/v2/https");
const functions = require("firebase-functions");
const functions1 = require('firebase-functions/v1');
const { getFirestore } = require("firebase-admin/firestore");
const { v4: uuidv4 } = require('uuid');
const { Timestamp } = require('firebase-admin/firestore');
// The Firebase Admin SDK to access Firestore.
const admin = require("firebase-admin");
const { title } = require("process");

const sgMail = require("@sendgrid/mail");
const { ensureCustomerAccountInvite } = require("../customerAccountInvites");
const { linkedId, publicServiceStopTask } = require("../homeownerServicePublishing");
const { hasDraftTaskCharges, draftTaskChargeMessage } = require("../jobScopePricing");
const { parseCustomerPresentation, supportsTotalOnly } = require("../invoicePresentation");
const { documentId } = require("../companyActor");
const {
    VARIABLE_AUTOPAY_EMAIL_FLAG_ID,
    getCompanyCustomerEmailBlock,
    getCompanyContactEmail,
    getVerifiedCompanyReplyTo,
    resolveCompanyEmailHeaders,
    resolveEmailDeliveryRecipient,
    resolveCompanyEmailDeliveryRecipient,
    addDeliveryModeTemplateData,
} = require("../emailDelivery");
if (process.env.SEND_GRID_API_KEY && process.env.SEND_GRID_API_KEY.startsWith('SG.')) {
    sgMail.setApiKey(process.env.SEND_GRID_API_KEY);
}

const db = admin.firestore();
const recurringReportAccess = require("../recurringAccess").createRecurringAccess(db, {
    verifyIdToken: (token) => admin.auth().verifyIdToken(token, true),
});
const DEFAULT_SERVICE_STOP_REPORT_TEMPLATE_ID = "d-a987a065df0e43378dafd14c1b7ee419";
const DEFAULT_JOB_ESTIMATE_TEMPLATE_ID = "d-566087cd96864db0a07167e8a080cc12";
const DEFAULT_SERVICE_AGREEMENT_TEMPLATE_ID = "d-866f4368544048aeabf108413f8b8c52";
const { jobPricingRef, managedJobEstimate, jobEstimateTokenMatches } = require("../jobEstimatePricing");
const { hash: billingHash } = require("../billingMath");

const agreementBaseUrlFromEnvironment = () =>
    process.env.SERVICE_AGREEMENT_BASE_URL || process.env.APP_BASE_URL || "https://dripdrop-poolapp.com";

const FINANCE_PERMISSION_ID = "404";
const SEND_SERVICE_AGREEMENTS_PERMISSION_ID = "438";
const FIELD_SERVICE_AGREEMENT_WORKFLOW_PERMISSION_ID = "628";
const SERVICE_AGREEMENT_SEND_PERMISSIONS = [
    FINANCE_PERMISSION_ID,
    SEND_SERVICE_AGREEMENTS_PERMISSION_ID,
    FIELD_SERVICE_AGREEMENT_WORKFLOW_PERMISSION_ID,
];
const SERVICE_STOP_CATEGORIES = {
    route: "Route",
    job: "Job",
    jobEstimate: "Job Estimate",
    serviceAgreementEstimate: "Service Agreement Estimate",
    customerRelationship: "Customer Relationship",
};

const defaultServiceStopCategoryEmailSetting = (category, companyName = "Your Pool Company", legacyEmailConfig = {}) => {
    const legacyBody = String(legacyEmailConfig.emailBody || "").trim();

    const defaultByCategory = {
        [SERVICE_STOP_CATEGORIES.route]: {
            emailSubject: `${companyName} Service Report`,
            emailBody: `Thank you for letting ${companyName} service your pool. Here is a summary of today's visit.`,
            sendGridTemplateId: DEFAULT_SERVICE_STOP_REPORT_TEMPLATE_ID,
        },
        [SERVICE_STOP_CATEGORIES.job]: {
            emailSubject: `${companyName} Job Visit Summary`,
            emailBody: `Thank you for choosing ${companyName}. Here is a summary of the work completed during this visit.`,
            sendGridTemplateId: DEFAULT_SERVICE_STOP_REPORT_TEMPLATE_ID,
        },
        [SERVICE_STOP_CATEGORIES.jobEstimate]: {
            emailSubject: `${companyName} Estimate Visit Recap`,
            emailBody: `Thank you for meeting with ${companyName}. Here is a recap of the information gathered for your estimate.`,
            sendGridTemplateId: DEFAULT_JOB_ESTIMATE_TEMPLATE_ID,
        },
        [SERVICE_STOP_CATEGORIES.serviceAgreementEstimate]: {
            emailSubject: `${companyName} Service Agreement Visit Recap`,
            emailBody: `Thank you for considering ${companyName} for recurring service. Here is a recap of the service location information we gathered.`,
            sendGridTemplateId: DEFAULT_SERVICE_AGREEMENT_TEMPLATE_ID,
        },
        [SERVICE_STOP_CATEGORIES.customerRelationship]: {
            emailSubject: `${companyName} Visit Recap`,
            emailBody: `Thank you for taking the time to meet with ${companyName}. Here is a recap of the visit and any follow-up notes.`,
            sendGridTemplateId: DEFAULT_SERVICE_STOP_REPORT_TEMPLATE_ID,
        },
    };

    const defaults = defaultByCategory[category] || defaultByCategory[SERVICE_STOP_CATEGORIES.route];

    return {
        category,
        sendEmailOnFinish: legacyEmailConfig.emailIsOn === true,
        requirePhotoOnFinish: legacyEmailConfig.requirePhoto === true,
        emailSubject: defaults.emailSubject,
        emailBody: legacyBody || defaults.emailBody,
        emailFooter: "Please contact us with any questions.",
        sendGridTemplateId: defaults.sendGridTemplateId,
    };
};

const inferServiceStopCategory = (serviceStopData = {}) => {
    const explicitCategory = String(serviceStopData.category || "").trim();
    if (Object.values(SERVICE_STOP_CATEGORIES).includes(explicitCategory)) {
        return explicitCategory;
    }

    const typeId = String(serviceStopData.typeId || "").trim();
    switch (typeId) {
        case "system_recurring_service_stop":
            return SERVICE_STOP_CATEGORIES.route;
        case "system_job_service_stop":
            return SERVICE_STOP_CATEGORIES.job;
        case "system_job_estimate_service_stop":
            return SERVICE_STOP_CATEGORIES.jobEstimate;
        case "system_service_agreement_estimate_service_stop":
            return SERVICE_STOP_CATEGORIES.serviceAgreementEstimate;
        case "system_customer_relationship_service_stop":
            return SERVICE_STOP_CATEGORIES.customerRelationship;
        default:
            break;
    }

    if (String(serviceStopData.recurringServiceStopId || "").trim()) {
        return SERVICE_STOP_CATEGORIES.route;
    }

    if (String(serviceStopData.jobId || "").trim()) {
        return SERVICE_STOP_CATEGORIES.job;
    }

    const searchableText = `${serviceStopData.type || ""} ${serviceStopData.description || ""}`.toLowerCase();
    if (
        searchableText.includes("service agreement") ||
        searchableText.includes("recurring service estimate") ||
        searchableText.includes("new pool") ||
        searchableText.includes("new service") ||
        searchableText.includes("startup") ||
        searchableText.includes("start up")
    ) {
        return SERVICE_STOP_CATEGORIES.serviceAgreementEstimate;
    }

    if (searchableText.includes("estimate") || searchableText.includes("estiamte")) {
        return SERVICE_STOP_CATEGORIES.jobEstimate;
    }

    // Legacy service stops predate categories; keep them on the original route email flow.
    return SERVICE_STOP_CATEGORIES.route;
};

const resolveServiceStopCategoryEmailSetting = ({
    emailConfigData = {},
    serviceStopData = {},
    companyName = "Your Pool Company",
}) => {
    const category = inferServiceStopCategory(serviceStopData);
    const categorySettings = emailConfigData.serviceStopCategorySettings || {};
    const configuredSetting = categorySettings[category];
    const fallbackSetting = defaultServiceStopCategoryEmailSetting(category, companyName, emailConfigData);

    return {
        ...fallbackSetting,
        ...(configuredSetting || {}),
        category,
    };
};

const getCallableData = (data) => data?.data || data || {};

const getCallableAuth = async (data, context, message) => {
    if (context.auth?.uid) {
        return {
            uid: context.auth.uid,
            token: context.auth.token || {}
        };
    }

    const payload = getCallableData(data);
    const authorizationHeader =
        context.rawRequest?.headers?.authorization ||
        context.rawRequest?.headers?.Authorization ||
        "";
    const bearerToken = String(authorizationHeader).startsWith("Bearer ")
        ? String(authorizationHeader).slice("Bearer ".length).trim()
        : "";
    const idToken = [
        payload.idToken,
        payload.auth?.idToken,
        payload.data?.idToken,
        bearerToken,
    ].find((candidate) => String(candidate || "").trim());

    if (!idToken) {
        throw new HttpsError("unauthenticated", message);
    }

    try {
        const decodedToken = await admin.auth().verifyIdToken(idToken);

        return {
            uid: decodedToken.uid,
            token: decodedToken
        };
    } catch (error) {
        console.error("Unable to verify callable id token", error);
        throw new HttpsError("unauthenticated", message);
    }
};

const getCompanyCustomerEmail = async ({ companyId, customerId }) => {
    if (!companyId || !customerId) return "";

    const customerDoc = await db
        .collection("companies")
        .doc(companyId)
        .collection("customers")
        .doc(customerId)
        .get();

    if (!customerDoc.exists) return "";

    const customer = customerDoc.data() || {};
    return (
        customer.email ||
        customer.billingEmail ||
        customer.mainContact?.email ||
        customer.contact?.email ||
        ""
    );
};

const normalizeEmail = (email) => String(email || "").trim().toLowerCase();

const isValidEmail = (email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || "").trim());

const normalizeEmailList = (value = []) => {
    const rawValues = Array.isArray(value)
        ? value
        : String(value || "").split(/[\s,;]+/);
    const seen = new Set();

    return rawValues
        .map((email) => normalizeEmail(email))
        .filter(Boolean)
        .filter((email) => {
            if (seen.has(email)) return false;
            seen.add(email);
            return true;
        });
};

const getFirstLinkedCustomerId = (customer = {}) => (
    Array.isArray(customer.linkedCustomerIds)
        ? customer.linkedCustomerIds.find(Boolean) || ""
        : ""
);

const getCustomerUserIdFromRecord = (record = {}) => (
    record.customerUserId ||
    record.userId ||
    record.homeownerUserId ||
    record.homeownerId ||
    record.linkedCustomerUserId ||
    record.linkedHomeownerUserId ||
    getFirstLinkedCustomerId(record) ||
    ""
);

const getCustomerRelationshipIdFromRecord = (record = {}) => (
    record.relationshipId ||
    record.customerCompanyRelationshipId ||
    record.linkedRelationshipId ||
    ""
);

const resolveCustomerRelationshipContext = async ({
    companyId,
    customerId,
    record = {},
    email = "",
}) => {
    const context = {
        companyId: companyId || record.companyId || "",
        customerId: customerId || record.customerId || record.companyCustomerId || "",
        customerUserId: getCustomerUserIdFromRecord(record),
        relationshipId: getCustomerRelationshipIdFromRecord(record),
        customerCompanyRelationshipId: record.customerCompanyRelationshipId || record.relationshipId || "",
        linkedInviteId: record.linkedInviteId || record.inviteId || "",
        customerEmail: normalizeEmail(email || record.email || record.customerEmail || record.homeownerEmail),
    };

    if (context.companyId && context.customerId) {
        try {
            const customerDoc = await db
                .collection("companies")
                .doc(context.companyId)
                .collection("customers")
                .doc(context.customerId)
                .get();

            if (customerDoc.exists) {
                const customer = customerDoc.data() || {};
                context.customerUserId = context.customerUserId || getCustomerUserIdFromRecord(customer);
                context.relationshipId = context.relationshipId || getCustomerRelationshipIdFromRecord(customer);
                context.customerCompanyRelationshipId = (
                    context.customerCompanyRelationshipId ||
                    customer.customerCompanyRelationshipId ||
                    customer.relationshipId ||
                    context.relationshipId ||
                    ""
                );
                context.linkedInviteId = context.linkedInviteId || customer.linkedInviteId || "";
                context.customerEmail = context.customerEmail || normalizeEmail(
                    customer.email ||
                    customer.billingEmail ||
                    customer.mainContact?.email ||
                    customer.contact?.email
                );
            }
        } catch (error) {
            console.warn("Unable to resolve customer relationship context", error.message);
        }
    }

    context.customerCompanyRelationshipId = context.customerCompanyRelationshipId || context.relationshipId || "";
    context.hasLinkedCustomerAccount = Boolean(context.customerUserId || context.relationshipId);

    return context;
};

const getAppBaseUrl = (preferredBaseUrl = "") => (
    String(preferredBaseUrl || process.env.APP_BASE_URL || "https://dripdrop-poolapp.com")
        .trim()
        .replace(/\/+$/, "")
);

const buildUrl = (baseUrl, path, query = {}) => {
    const cleanBaseUrl = getAppBaseUrl(baseUrl);
    const cleanPath = String(path || "").startsWith("/") ? path : `/${path || ""}`;
    const params = new URLSearchParams();

    Object.entries(query).forEach(([key, value]) => {
        if (value !== undefined && value !== null && String(value).trim() !== "") {
            params.set(key, String(value));
        }
    });

    const queryString = params.toString();
    return `${cleanBaseUrl}${cleanPath}${queryString ? `?${queryString}` : ""}`;
};

const buildCompanyUserInviteUrl = (baseUrl, inviteId) => (
    inviteId ? buildUrl(baseUrl, `/company/invite/${inviteId}`) : ""
);

const buildCustomerAccessTemplateData = async ({
    companyId,
    customerId,
    email = "",
    record = {},
    actionUrl = "",
    baseUrl = "",
}) => {
    const relationshipContext = await resolveCustomerRelationshipContext({
        companyId,
        customerId,
        record,
        email,
    });
    const appBaseUrl = getAppBaseUrl(baseUrl);
    let claimAccountUrl = "";
    let customerAccountInviteId = relationshipContext.linkedInviteId || "";

    if (!relationshipContext.hasLinkedCustomerAccount && relationshipContext.companyId && relationshipContext.customerId) {
        try {
            const invite = await ensureCustomerAccountInvite({
                companyId: relationshipContext.companyId,
                customerId: relationshipContext.customerId,
                createdByUserId: "sendgrid-email",
                source: "customerEmail",
                baseUrl: appBaseUrl,
                email: relationshipContext.customerEmail,
            });

            if (invite.status === 200) {
                claimAccountUrl = invite.inviteUrl || invite.claimAccountUrl || "";
                customerAccountInviteId = invite.inviteId || customerAccountInviteId;
            } else {
                console.warn("Unable to create customer account invite link", invite.error);
            }
        } catch (error) {
            console.warn("Unable to create customer account invite link", error.message);
        }
    }

    if (!claimAccountUrl && relationshipContext.companyId && relationshipContext.customerId) {
        claimAccountUrl = buildUrl(appBaseUrl, "/client/connect-to-company", {
            companyId: relationshipContext.companyId,
            customerId: relationshipContext.customerId,
            email: relationshipContext.customerEmail,
        });
    }
    const returnUrl = new URL((!relationshipContext.hasLinkedCustomerAccount && claimAccountUrl) || actionUrl || "/client/dashboard", appBaseUrl);
    const returnPath = returnUrl.origin === new URL(appBaseUrl).origin
        ? `${returnUrl.pathname}${returnUrl.search}`
        : "/client/dashboard";
    const homeownerSignInUrl = buildUrl(appBaseUrl, "/homeownerSignIn", {
        redirect: returnPath,
        email: relationshipContext.customerEmail,
    });
    const homeownerSignUpUrl = buildUrl(appBaseUrl, "/homeownerSignUp", {
        email: relationshipContext.customerEmail,
        redirect: returnPath,
    });
    const customerPortalUrl = relationshipContext.hasLinkedCustomerAccount
        ? buildUrl(appBaseUrl, "/client/dashboard")
        : "";
    const customerActionUrl = actionUrl || customerPortalUrl || claimAccountUrl || homeownerSignInUrl;
    const hasGuestReviewUrl = Boolean(actionUrl && /^\/customer\/(service-agreements|invoices)\//.test(new URL(actionUrl, appBaseUrl).pathname));

    return {
        ...relationshipContext,
        linkedInviteId: customerAccountInviteId,
        customerAccountInviteId,
        customerActionUrl,
        customerPortalUrl,
        claimAccountUrl: relationshipContext.hasLinkedCustomerAccount ? "" : claimAccountUrl,
        homeownerSignInUrl,
        homeownerSignUpUrl,
        primaryCustomerUrl: hasGuestReviewUrl || relationshipContext.hasLinkedCustomerAccount
            ? customerActionUrl
            : claimAccountUrl || customerActionUrl,
        shouldShowClaimAccountLink: !relationshipContext.hasLinkedCustomerAccount && Boolean(claimAccountUrl),
    };
};

const { hasActiveCompanyPermission } = require('../billingAccess');
const userHasCompanyAccess = (uid, companyId) => hasActiveCompanyPermission(db, companyId, uid, ['404']);
const userHasAnyCompanyPermission = (uid, companyId, permissionIds = []) => (
    hasActiveCompanyPermission(db, companyId, uid, permissionIds)
);
const formatCurrency = (amountCents = 0) => {
    const amount = (Number(amountCents) || 0) / 100;
    return new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: "USD"
    }).format(amount);
};

const formatDate = (value) => {
    if (!value) return "";

    const date =
        typeof value.toDate === "function"
            ? value.toDate()
            : new Date(value);

    if (Number.isNaN(date.getTime())) return "";

    return date.toLocaleDateString("en-US", {
        month: "long",
        day: "numeric",
        year: "numeric",
        timeZone: "America/Los_Angeles"
    });
};

const serializeDateValue = (value) => {
    if (!value) return null;
    if (typeof value.toDate === "function") return value.toDate().toISOString();
    if (value instanceof Date) return value.toISOString();
    if (typeof value === "number" || typeof value === "string") return value;
    return null;
};

const serializePublicValue = (value) => {
    if (value === null || value === undefined) return value;
    if (typeof value.toDate === "function") return value.toDate().toISOString();
    if (value instanceof Date) return value.toISOString();
    if (Array.isArray(value)) return value.map(serializePublicValue);
    if (typeof value === "object") {
        return Object.entries(value).reduce((next, [key, entry]) => ({
            ...next,
            [key]: serializePublicValue(entry),
        }), {});
    }
    return value;
};

const labelize = (value) => {
    if (!value) return "";
    return String(value)
        .replace(/([A-Z])/g, " $1")
        .replace(/[_-]/g, " ")
        .trim()
        .replace(/\b\w/g, (char) => char.toUpperCase());
};

const normalizeStatusKey = (value) => String(value || "").replace(/[^a-zA-Z0-9]/g, "").toLowerCase();

const linkedJobIdForAgreement = (agreement = {}) => {
    if (agreement.jobId) return agreement.jobId;
    if (agreement.workOrderId) return agreement.workOrderId;
    if (normalizeStatusKey(agreement.sourceType) === "oneoffjob" && agreement.sourceId) return agreement.sourceId;
    return "";
};

const linkedLeadIdForAgreement = (agreement = {}) => {
    if (agreement.leadId) return agreement.leadId;
    if (agreement.homeownerServiceRequestId) return agreement.homeownerServiceRequestId;
    if (normalizeStatusKey(agreement.sourceType) === "lead" && agreement.sourceId) return agreement.sourceId;
    return "";
};

const linkedInspectionServiceStopIdForAgreement = (agreement = {}) => {
    if (agreement.inspectionServiceStopId) return agreement.inspectionServiceStopId;
    if (agreement.serviceAgreementEstimateServiceStopId) return agreement.serviceAgreementEstimateServiceStopId;
    if (agreement.estimateServiceStopId) return agreement.estimateServiceStopId;
    if (agreement.serviceStopId) return agreement.serviceStopId;
    if (Array.isArray(agreement.serviceStopIds) && agreement.serviceStopIds.length) return agreement.serviceStopIds[0];
    return "";
};

const inspectionReportUrlForAgreement = (agreement = {}, baseUrl = "") => {
    const explicitUrl = (
        agreement.inspectionReportUrl ||
        agreement.serviceAgreementInspectionReportUrl ||
        agreement.inspectionReport?.url ||
        ""
    );
    if (explicitUrl) return explicitUrl;

    const serviceStopId = linkedInspectionServiceStopIdForAgreement(agreement);
    return serviceStopId ? buildUrl(baseUrl, `/serviceStop/detail/${serviceStopId}`) : "";
};

const publicInspectionReportUrlForAgreement = ({
    agreement = {},
    baseUrl = "",
    agreementId = "",
    email = "",
    accessToken = "",
}) => {
    const explicitUrl = (
        agreement.inspectionReportUrl ||
        agreement.serviceAgreementInspectionReportUrl ||
        agreement.inspectionReport?.url ||
        ""
    );
    if (explicitUrl) return explicitUrl;

    const serviceStopId = linkedInspectionServiceStopIdForAgreement(agreement);
    return serviceStopId && agreementId && accessToken
        ? buildUrl(baseUrl, `/customer/service-agreements/${agreementId}/inspection-report`, { email, accessToken })
        : "";
};

const syncLinkedJobForAgreementStatus = async ({
    agreement,
    status,
    actorUserId = "",
    actorUserName = "",
    timestamp = admin.firestore.FieldValue.serverTimestamp(),
}) => {
    const jobId = linkedJobIdForAgreement(agreement);
    const companyId = agreement.companyId || "";
    if (!companyId || !jobId) return;

    const jobRef = db.collection("companies").doc(companyId).collection("workOrders").doc(jobId);
    const jobDoc = await jobRef.get();
    if (!jobDoc.exists) return;

    const job = jobDoc.data() || {};
    const statusKey = normalizeStatusKey(status);
    const update = {
        salesAgreementId: agreement.id || agreement.agreementId || "",
        salesAgreementStatus: status,
        salesAgreementStatusUpdatedAt: timestamp,
        salesAgreementStatusUpdatedByUserId: actorUserId,
        salesAgreementStatusUpdatedByUserName: actorUserName,
        updatedAt: timestamp,
    };

    if (statusKey === "sent") {
        update.billingStatus = "Estimate";
        update.salesAgreementSentAt = timestamp;
        if (!job.operationStatus || job.operationStatus === "Estimate Pending") {
            update.operationStatus = "Unscheduled";
        }
    }

    if (statusKey === "accepted") {
        update.billingStatus = "Accepted";
        update.salesAgreementAcceptedAt = timestamp;
        if (!job.operationStatus || ["Estimate Pending", "Unscheduled"].includes(job.operationStatus)) {
            update.operationStatus = "Unscheduled";
        }
    }

    await jobRef.set(update, { merge: true });
};

const syncLinkedLeadForAgreementStatus = async ({
    agreement,
    status,
    timestamp = admin.firestore.FieldValue.serverTimestamp(),
}) => {
    const leadId = linkedLeadIdForAgreement(agreement);
    if (!leadId) return;

    const statusKey = normalizeStatusKey(status);
    const update = {
        serviceAgreementId: agreement.id || agreement.agreementId || "",
        serviceAgreementTitle: agreement.title || "Service Agreement",
        serviceAgreementStatus: status,
        updatedAt: timestamp,
    };

    if (statusKey === "sent") {
        update.status = "In Progress";
        update.leadStatus = "In Progress";
        update.dateCompleted = null;
        update.lostReason = "";
        update.cancelReason = "";
    }

    if (statusKey === "accepted") {
        update.status = "Completed";
        update.leadStatus = "Completed";
        update.serviceAgreementAcceptedAt = timestamp;
        update.dateCompleted = timestamp;
        update.lostReason = "";
        update.cancelReason = "";
    }

    await db.collection("homeownerServiceRequests").doc(leadId).set(update, { merge: true });
};

const escapeHtml = (value) => String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const getCompanyInviteeName = (invite = {}) => (
    `${invite.firstName || ""} ${invite.lastName || ""}`.trim() ||
    invite.email ||
    "there"
);

const buildCompanyUserInviteFallbackText = (templateData = {}) => ([
    `${templateData.companyName} invited you to join DripDrop.`,
    "",
    `Role: ${templateData.roleName || "Company User"}`,
    templateData.workerType ? `Worker type: ${templateData.workerType}` : "",
    "",
    templateData.inviteMessage || "Use the invite link below to accept your invitation:",
    templateData.inviteUrl || "",
    "",
    templateData.companyProfileUrl ? `Company profile: ${templateData.companyProfileUrl}` : "",
    templateData.signInUrl ? `Already have an account? Sign in: ${templateData.signInUrl}` : "",
    "",
    `Invite ID: ${templateData.inviteId || ""}`,
    `This message was sent by ${templateData.companyName} through DripDrop.`,
].filter(Boolean).join("\n"));

const buildCompanyUserInviteFallbackHtml = (templateData = {}) => `
    <div style="background:#f8fafc;padding:32px 16px;font-family:Arial,sans-serif;color:#0f172a;">
        <div style="max-width:640px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:18px;overflow:hidden;box-shadow:0 16px 32px rgba(15,23,42,0.08);">
            <div style="padding:28px 28px 18px;background:linear-gradient(135deg,#0f172a 0%,#1d4ed8 100%);color:#ffffff;">
                <div style="font-size:12px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;opacity:0.85;">Company Invitation</div>
                <h1 style="margin:12px 0 8px;font-size:28px;line-height:1.2;">Join ${escapeHtml(templateData.companyName || "DripDrop")}</h1>
                <p style="margin:0;font-size:15px;line-height:1.6;opacity:0.92;">
                    ${escapeHtml(templateData.inviteMessage || "You have been invited to join a company workspace on DripDrop.")}
                </p>
            </div>

            <div style="padding:28px;">
                <p style="margin:0 0 16px;font-size:16px;line-height:1.6;">
                    Hi ${escapeHtml(templateData.inviteeName || "there")},
                </p>

                <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin:0 0 24px;">
                    <div style="border:1px solid #e2e8f0;border-radius:12px;padding:14px;background:#f8fafc;">
                        <div style="font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#64748b;">Role</div>
                        <div style="margin-top:6px;font-size:16px;font-weight:700;color:#0f172a;">${escapeHtml(templateData.roleName || "Company User")}</div>
                    </div>
                    <div style="border:1px solid #e2e8f0;border-radius:12px;padding:14px;background:#f8fafc;">
                        <div style="font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#64748b;">Worker Type</div>
                        <div style="margin-top:6px;font-size:16px;font-weight:700;color:#0f172a;">${escapeHtml(templateData.workerType || "Not specified")}</div>
                    </div>
                </div>

                <a href="${escapeHtml(templateData.inviteUrl || "")}" style="display:inline-block;background:#0f172a;color:#ffffff;text-decoration:none;border-radius:10px;padding:14px 18px;font-weight:700;">
                    Accept Invite
                </a>

                <p style="margin:18px 0 0;font-size:14px;line-height:1.6;color:#475569;">
                    If the button does not work, copy and paste this link into your browser:
                </p>
                <p style="margin:10px 0 0;padding:12px 14px;border-radius:10px;background:#f8fafc;border:1px solid #e2e8f0;word-break:break-all;font-size:13px;color:#1d4ed8;">
                    ${escapeHtml(templateData.inviteUrl || "")}
                </p>

                ${templateData.companyProfileUrl ? `
                    <p style="margin:20px 0 0;font-size:14px;line-height:1.6;color:#475569;">
                        You can also preview the company profile here:
                        <a href="${escapeHtml(templateData.companyProfileUrl)}" style="color:#2563eb;font-weight:700;">${escapeHtml(templateData.companyProfileUrl)}</a>
                    </p>
                ` : ""}

                ${templateData.signInUrl ? `
                    <p style="margin:16px 0 0;font-size:14px;line-height:1.6;color:#475569;">
                        Already have a DripDrop company account? <a href="${escapeHtml(templateData.signInUrl)}" style="color:#2563eb;font-weight:700;">Sign in and accept the invite</a>.
                    </p>
                ` : ""}

                <div style="margin-top:24px;padding-top:18px;border-top:1px solid #e2e8f0;font-size:12px;line-height:1.7;color:#64748b;">
                    <div>Invite ID: ${escapeHtml(templateData.inviteId || "")}</div>
                    <div>This message was sent by ${escapeHtml(templateData.companyName || "DripDrop")} through DripDrop.</div>
                    <div>Questions? Reply to this email.</div>
                </div>
            </div>
        </div>
    </div>
`;

const sendCompanyUserInviteEmailInternal = async ({
    invite = {},
    companyData = {},
    baseUrl = "",
} = {}) => {
    const inviteId = String(invite.id || "").trim();
    const inviteEmail = normalizeEmail(invite.email);
    const companyName = companyData.name || companyData.companyName || invite.companyName || "DripDrop";

    if (!inviteId) {
        throw new HttpsError("invalid-argument", "Invite id is required to send an invite email.");
    }

    if (!inviteEmail) {
        throw new HttpsError("invalid-argument", "Invite email is required to send an invite email.");
    }

    if (!process.env.SEND_GRID_API_KEY || !process.env.SEND_GRID_API_KEY.startsWith("SG.")) {
        throw new HttpsError("failed-precondition", "Invite email delivery is not configured.");
    }

    const emailConfigDoc = invite.companyId
        ? await db.collection("companies").doc(invite.companyId).collection("settings").doc("emailConfiguration").get()
        : null;
    const emailConfig = emailConfigDoc?.exists ? emailConfigDoc.data() : {};
    const emailDelivery = resolveCompanyEmailDeliveryRecipient(inviteEmail);
    const { from: fromEmail, replyTo: replyToEmail } = resolveCompanyEmailHeaders({
        companyId: invite.companyId, company: companyData, settings: emailConfig,
    });
    const templateId = process.env.SEND_GRID_COMPANY_USER_INVITE_TEMPLATE_ID || process.env.SENDGRID_COMPANY_USER_INVITE_TEMPLATE_ID || "";
    const inviteUrl = buildCompanyUserInviteUrl(baseUrl, inviteId);
    const redirectPath = `/company/invite/${inviteId}`;

    const templateData = addDeliveryModeTemplateData({
        subject: `${companyName} invited you to join DripDrop`,
        preHeader: `Accept your invitation to join ${companyName}.`,
        inviteId,
        inviteUrl,
        inviteeName: getCompanyInviteeName(invite),
        inviteEmail,
        companyName,
        companyId: invite.companyId || "",
        roleName: invite.roleName || "Company User",
        workerType: invite.workerType || "",
        inviteMessage: `Use the link below to accept your invite and join ${companyName} on DripDrop.`,
        companyProfileUrl: invite.companyId ? buildUrl(baseUrl, `/companies/profile/${invite.companyId}`) : "",
        signInUrl: buildUrl(baseUrl, "/signIn", { redirect: redirectPath }),
        signUpUrl: buildUrl(baseUrl, "/signUp"),
        isExistingUserInvite: invite.currentUser === true,
    }, emailDelivery);

    const msg = templateId
        ? {
            to: emailDelivery.actualTo,
            from: fromEmail,
            replyTo: replyToEmail,
            templateId,
            dynamicTemplateData: templateData,
        }
        : {
            to: emailDelivery.actualTo,
            from: fromEmail,
            replyTo: replyToEmail,
            subject: templateData.subject,
            text: buildCompanyUserInviteFallbackText(templateData),
            html: buildCompanyUserInviteFallbackHtml(templateData),
        };

    await sgMail.send(msg);

    return {
        inviteUrl,
        to: emailDelivery.actualTo,
        intendedTo: emailDelivery.intendedTo,
        testMode: emailDelivery.testMode,
        provider: "sendGrid",
        templateId: templateId || "fallback-html",
        templateMode: templateId ? "sendGridDynamicTemplate" : "fallbackHtml",
        from: fromEmail,
        replyTo: replyToEmail,
    };
};

exports.sendCompanyUserInviteEmailInternal = sendCompanyUserInviteEmailInternal;

const normalizeAgreementLocation = (agreement) => {
    const firstLocation = Array.isArray(agreement.serviceLocationSnapshots)
        ? agreement.serviceLocationSnapshots[0]
        : null;

    return firstLocation || {};
};

const numberedTermsText = (terms = []) => terms
    .map((term) => String(term || "").trim())
    .filter(Boolean)
    .map((term, index) => `${index + 1}. ${term}`)
    .join("\n");

const stripNumberedTermsFromContent = (content = "", terms = []) => {
    const text = String(content || "").trim();
    const numberedTerms = numberedTermsText(terms).trim();

    if (!text || !numberedTerms || !text.includes(numberedTerms)) return text;

    return text.replace(numberedTerms, "").trim();
};

const buildAgreementTerms = (agreement) => {
    if (Array.isArray(agreement.termsList) && agreement.termsList.length > 0) {
        const termItems = agreement.termsList
            .filter(Boolean)
            .map((term, index) => {
                if (typeof term === "string") {
                    return {
                        title: `Term ${index + 1}`,
                        description: term
                    };
                }

                return {
                    title: term?.title || term?.label || `Term ${index + 1}`,
                    description: String(term?.description || term?.value || term?.text || "")
                };
            })
            .filter((term) => term.description);
        const intro = stripNumberedTermsFromContent(
            agreement.terms,
            termItems.map((term) => term.description)
        );

        return [
            intro ? { title: "Agreement Terms", description: intro } : null,
            ...termItems
        ].filter(Boolean);
    }

    if (agreement.terms) {
        return [{
            title: "Agreement Terms",
            description: String(agreement.terms)
        }];
    }

    return [];
};

const normalizeFrequencyKey = (value) => String(value || "").replace(/[^a-zA-Z0-9]/g, "").toLowerCase();

const normalizeDaysOfWeek = (value) => {
    if (!value) return [];
    if (Array.isArray(value)) return value.filter(Boolean);
    if (typeof value === "string") {
        return value
            .split(",")
            .map((day) => day.trim())
            .filter(Boolean);
    }
    return [];
};

const billingFrequencyForAgreement = (agreement = {}) => (
    agreement.billingFrequency ||
    agreement.billingCadence ||
    agreement.invoiceFrequency ||
    agreement.serviceCadence ||
    agreement.rateType ||
    "monthly"
);

const billingFrequencyCountForAgreement = (agreement = {}) => Math.max(Number(
    agreement.billingFrequencyCount ||
    agreement.billingCadenceCount ||
    agreement.invoiceFrequencyCount ||
    agreement.serviceCadenceCount ||
    1
), 1);

const formatBillingFrequency = (agreement = {}) => {
    const frequency = billingFrequencyForAgreement(agreement);
    const count = billingFrequencyCountForAgreement(agreement);
    const key = normalizeFrequencyKey(frequency);

    if (key === "biweekly") return "Biweekly";
    if (key === "quarterly") return "Quarterly";
    if (key === "annually" || key === "annual") return "Annually";
    if (count > 1 && !["custom", "onetime"].includes(key)) return `Every ${count} ${labelize(frequency).toLowerCase()}`;
    return labelize(frequency);
};

const serviceFrequencyForAgreement = (agreement = {}) => (
    agreement.serviceCadence ||
    agreement.serviceFrequency ||
    ""
);

const serviceFrequencyCountForAgreement = (agreement = {}) => Math.max(Number(
    agreement.serviceCadenceCount ||
    agreement.serviceFrequencyCount ||
    1
), 1);

const formatServiceFrequency = (agreement = {}) => {
    const frequency = serviceFrequencyForAgreement(agreement);
    const count = serviceFrequencyCountForAgreement(agreement);
    const key = normalizeFrequencyKey(frequency);
    const days = normalizeDaysOfWeek(agreement.serviceDaysOfWeek || agreement.daysOfWeek || agreement.serviceDays || agreement.day);
    const dayText = days.length ? ` on ${days.join(", ")}` : "";

    if (key === "twiceweekly") return `Twice Weekly${dayText}`;
    if (key === "threetimesweekly" || key === "tripleweekly") return `Three Times Weekly${dayText}`;
    if (key === "biweekly" || key === "everyotherweek") return `Every Other Week${dayText}`;
    if (count > 1 && !["custom", "onetime"].includes(key)) return `${count}x ${labelize(frequency)}${dayText}`;
    return `${labelize(frequency || "notSet")}${dayText}`;
};

const chemicalBillingModeLabel = (agreement = {}) => {
    const mode = normalizeFrequencyKey(agreement.chemicalBillingMode || agreement.chemicalBillingTreatment || agreement.chemicalBilling || "");
    if (mode === "billallseparately" || mode === "billall" || mode === "separateall") return "Bill All Chemicals Separately";
    if (mode === "mixed" || mode === "selected" || mode === "billselectedseparately") return "Mixed Chemical Billing";
    return "Chemicals Included In Service";
};

const normalizeAgreementList = (value) => (
    Array.isArray(value)
        ? value.map((item) => String(item || "").trim()).filter(Boolean)
        : String(value || "").split(/[\n,]/).map((item) => item.trim()).filter(Boolean)
);

const buildServiceAgreementTemplateData = ({
    agreement,
    companyData,
    agreementUrl,
    customerAccess = {},
    includeInspectionReport = false,
    inspectionReportUrl = "",
    inspectionReportTitle = "Inspection Report",
}) => {
    const companyName = agreement.companyName || companyData.name || companyData.companyName || "Your Pool Company";
    const location = normalizeAgreementLocation(agreement);
    const lineItems = Array.isArray(agreement.lineItems) ? agreement.lineItems : [];
    const planOptions = Array.isArray(agreement.planOptions) && agreement.planOptions.length
        ? agreement.planOptions
        : Array.isArray(agreement.solutionOptions)
            ? agreement.solutionOptions
            : [];
    const agreementIsJobEstimate = normalizeFrequencyKey(agreement.sourceType) === "oneoffjob" ||
        agreement.jobId ||
        agreement.workOrderId ||
        agreement.rateType === "oneTime" ||
        agreement.serviceCadence === "oneTime";
    const documentLabel = agreementIsJobEstimate ? "Estimate" : "Service Agreement";
    const documentLabelLower = agreementIsJobEstimate ? "estimate" : "service agreement";
    const terms = buildAgreementTerms(agreement);
    const includedChemicalKeywords = normalizeAgreementList(agreement.includedChemicalKeywords);
    const includedChemicalIds = normalizeAgreementList(agreement.includedChemicalIds);
    const separatelyBilledChemicalKeywords = normalizeAgreementList(agreement.separatelyBilledChemicalKeywords);
    const separatelyBilledChemicalIds = normalizeAgreementList(agreement.separatelyBilledChemicalIds);
    const customerPurchasedChemicalKeywords = normalizeAgreementList(agreement.customerPurchasedChemicalKeywords);
    const customerPurchasedChemicalIds = normalizeAgreementList(agreement.customerPurchasedChemicalIds);
    const customerMessage = agreement.customerMessage || agreement.customerFacingNote || agreement.estimateNote || agreement.description || "";

    return {
        subject: `${companyName} ${documentLabel}`,
        preHeader: `Your pool ${documentLabelLower} is ready to review.`,
        customer: agreement.customerName || "Customer",
        companyName,
        agreementTitle: agreement.title || documentLabel,
        documentTitle: agreement.title || documentLabel,
        documentLabel,
        documentLabelLower,
        isJobEstimate: Boolean(agreementIsJobEstimate),
        agreementNumber: agreement.id || "",
        agreementStatus: labelize(agreement.status || "sent"),
        agreementUrl,
        reviewRequiresAccount: false,
        acceptanceRequiresAccount: false,
        reviewAccessText: `No account is required to review the ${documentLabelLower} from this email link.`,
        accountAccessText: customerAccess.hasLinkedCustomerAccount
            ? "Sign in to your homeowner account for portal access."
            : "Create or connect a homeowner account for future portal access.",
        ...customerAccess,
        includeInspectionReport: Boolean(includeInspectionReport),
        hasInspectionReport: Boolean(includeInspectionReport && inspectionReportUrl),
        inspectionReportUrl,
        inspectionReportTitle,
        inspectionReportCtaLabel: "View Inspection Report",
        inspectionReportSummary: includeInspectionReport
            ? `The company included the site inspection report gathered before preparing this ${documentLabelLower}.`
            : "",
        sentDate: formatDate(new Date()),
        expiresAt: formatDate(agreement.expiresAt),
        address01: location.streetAddress || "",
        address02: location.address02 || "",
        city: location.city || "",
        state: location.state || "",
        zip: location.zip || "",
        billingAmount: formatCurrency(agreement.totalAmountCents || agreement.rateAmountCents),
        billingFrequency: formatBillingFrequency(agreement),
        serviceFrequency: formatServiceFrequency(agreement),
        chemicalBillingMode: agreement.chemicalBillingMode || "includedAll",
        chemicalBillingModeLabel: chemicalBillingModeLabel(agreement),
        chemicalBillingNotes: agreement.chemicalBillingNotes || "",
        includedChemicalKeywords,
        includedChemicalIds,
        separatelyBilledChemicalKeywords,
        separatelyBilledChemicalIds,
        customerPurchasedChemicalKeywords,
        customerPurchasedChemicalIds,
        includedChemicalsSummary: includedChemicalKeywords.join(", "),
        separatelyBilledChemicalsSummary: separatelyBilledChemicalKeywords.join(", "),
        customerPurchasedChemicalsSummary: customerPurchasedChemicalKeywords.join(", "),
        billingStartDate: formatDate(agreement.startDate),
        paymentTerms: labelize(agreement.paymentTerms || "dueOnReceipt"),
        autopayStatus: "Optional",
        allowPlanSelection: agreement.allowPlanSelection === true || agreement.allowSolutionSelection === true,
        allowSolutionSelection: agreement.allowSolutionSelection === true || agreement.allowPlanSelection === true,
        selectedPlanId: agreement.selectedPlanId || agreement.selectedSolutionId || "",
        selectedSolutionId: agreement.selectedSolutionId || "",
        planOptions: planOptions.map((option) => ({
            id: option.planId || option.solutionId || option.id || "",
            planId: option.planId || option.solutionId || option.id || "",
            solutionId: option.solutionId || option.planId || option.id || "",
            title: option.title || option.name || "Plan Option",
            description: option.description || "",
            planTier: option.planTier || option.solutionTier || "",
            planTierLabel: option.planTierLabel || option.solutionTierLabel || "",
            solutionTier: option.solutionTier || option.planTier || "",
            solutionTierLabel: option.solutionTierLabel || option.planTierLabel || "",
            totalAmount: formatCurrency(option.totalAmountCents || option.rateAmountCents),
            taskCount: Number(option.taskCount || 0),
            plannedStopCount: Number(option.plannedStopCount || 0),
            materialCount: Number(option.materialCount || 0),
        })),
        solutionOptions: planOptions.map((option) => ({
            id: option.solutionId || option.planId || option.id || "",
            solutionId: option.solutionId || option.planId || option.id || "",
            title: option.title || option.name || "Plan Option",
            description: option.description || "",
            solutionTier: option.solutionTier || option.planTier || "",
            solutionTierLabel: option.solutionTierLabel || option.planTierLabel || "",
            totalAmount: formatCurrency(option.totalAmountCents || option.rateAmountCents),
            taskCount: Number(option.taskCount || 0),
            plannedStopCount: Number(option.plannedStopCount || 0),
            materialCount: Number(option.materialCount || 0),
        })),
        lineItems: [...lineItems, ...(Number(agreement.discountAmountCents) > 0 ? [{
            name: "Discount", quantity: 1,
            unitAmountCents: -Number(agreement.discountAmountCents), totalAmountCents: -Number(agreement.discountAmountCents),
        }] : [])].map((item) => ({
            name: item.name || item.description || "Service",
            description: item.description || "",
            quantity: String(item.quantity || 1),
            unitAmount: formatCurrency(item.unitAmountCents),
            totalAmount: formatCurrency(item.totalAmountCents)
        })),
        termsSummary: agreement.termsTemplateName
            ? `This ${documentLabelLower} uses the ${agreement.termsTemplateName} terms template.`
            : "",
        terms,
        companyPhone: companyData.phoneNumber || companyData.phone || "",
        companyEmail: companyData.email || companyData.companyEmail || "",
        description: customerMessage,
        customerMessage,
        customerFacingNote: customerMessage,
        estimateNote: customerMessage,
        supportUrl: process.env.SUPPORT_URL || "https://dripdrop-poolapp.com/support",
        contactUrl: companyData.email ? `mailto:${companyData.email}` : "https://dripdrop-poolapp.com/contact",
        legalUrl: process.env.LEGAL_URL || "https://dripdrop-poolapp.com/legal"
    };
};

const publicServiceAgreementSnapshot = (agreement = {}, options = {}) => {
    const agreementEmail = agreement.email || agreement.customerEmail || agreement.billingEmail || "";
    const accessToken = options.accessToken || agreement.emailDelivery?.reviewAccessToken || "";
    const inspectionReportUrl = publicInspectionReportUrlForAgreement({
        agreement,
        baseUrl: options.baseUrl || "",
        agreementId: agreement.id || "",
        email: agreementEmail,
        accessToken,
    });
    const includeInspectionReport = agreement.emailDelivery?.includeInspectionReport === true;

    return {
        id: agreement.id || "",
        companyId: agreement.companyId || "",
        companyName: agreement.companyName || "",
        customerId: agreement.customerId || "",
        customerName: agreement.customerName || "",
        email: agreementEmail,
        title: agreement.title || "Service Agreement",
        description: agreement.description || "",
        customerMessage: agreement.customerMessage || agreement.customerFacingNote || agreement.estimateNote || agreement.description || "",
        customerFacingNote: agreement.customerFacingNote || agreement.customerMessage || agreement.estimateNote || agreement.description || "",
        estimateNote: agreement.estimateNote || agreement.customerMessage || agreement.customerFacingNote || agreement.description || "",
        status: agreement.status || "",
        serviceLocationIds: Array.isArray(agreement.serviceLocationIds) ? agreement.serviceLocationIds : [],
        serviceLocationSnapshots: Array.isArray(agreement.serviceLocationSnapshots) ? agreement.serviceLocationSnapshots : [],
        lineItems: Array.isArray(agreement.lineItems) ? agreement.lineItems : [],
        planOptions: Array.isArray(agreement.planOptions) ? agreement.planOptions : Array.isArray(agreement.solutionOptions) ? agreement.solutionOptions : [],
        solutionOptions: Array.isArray(agreement.solutionOptions) ? agreement.solutionOptions : [],
        allowPlanSelection: agreement.allowPlanSelection === true || agreement.allowSolutionSelection === true,
        allowSolutionSelection: agreement.allowSolutionSelection === true || agreement.allowPlanSelection === true,
        selectedPlanId: agreement.selectedPlanId || agreement.selectedSolutionId || "",
        selectedSolutionId: agreement.selectedSolutionId || agreement.selectedPlanId || "",
        acceptedPlanId: agreement.acceptedPlanId || agreement.acceptedSolutionId || "",
        acceptedSolutionId: agreement.acceptedSolutionId || agreement.acceptedPlanId || "",
        terms: agreement.terms || "",
        termsList: Array.isArray(agreement.termsList) ? agreement.termsList : [],
        termsTemplateName: agreement.termsTemplateName || "",
        totalAmountCents: Number(agreement.totalAmountCents || agreement.rateAmountCents || 0),
        rateAmountCents: Number(agreement.rateAmountCents || agreement.totalAmountCents || 0),
        subtotalAmountCents: Number(agreement.subtotalAmountCents || 0),
        discountAmountCents: Number(agreement.discountAmountCents || 0),
        taxAmountCents: Number(agreement.taxAmountCents || 0),
        rateType: agreement.rateType || "",
        serviceCadence: agreement.serviceCadence || "",
        serviceCadenceCount: Number(agreement.serviceCadenceCount || 1),
        serviceFrequencyLabel: agreement.serviceFrequencyLabel || "",
        billingFrequency: agreement.billingFrequency || "",
        billingFrequencyCount: Number(agreement.billingFrequencyCount || 1),
        paymentTerms: agreement.paymentTerms || "",
        invoiceDeliveryMethod: agreement.invoiceDeliveryMethod || "",
        chemicalBillingMode: agreement.chemicalBillingMode || "",
        includedChemicalKeywords: Array.isArray(agreement.includedChemicalKeywords) ? agreement.includedChemicalKeywords : [],
        includedChemicalIds: Array.isArray(agreement.includedChemicalIds) ? agreement.includedChemicalIds : [],
        separatelyBilledChemicalKeywords: Array.isArray(agreement.separatelyBilledChemicalKeywords) ? agreement.separatelyBilledChemicalKeywords : [],
        separatelyBilledChemicalIds: Array.isArray(agreement.separatelyBilledChemicalIds) ? agreement.separatelyBilledChemicalIds : [],
        customerPurchasedChemicalKeywords: Array.isArray(agreement.customerPurchasedChemicalKeywords) ? agreement.customerPurchasedChemicalKeywords : [],
        customerPurchasedChemicalIds: Array.isArray(agreement.customerPurchasedChemicalIds) ? agreement.customerPurchasedChemicalIds : [],
        chemicalBillingNotes: agreement.chemicalBillingNotes || "",
        includeInspectionReport,
        hasInspectionReport: includeInspectionReport && Boolean(inspectionReportUrl),
        inspectionReportUrl,
        inspectionReportTitle: agreement.emailDelivery?.inspectionReportTitle || "Inspection Report",
        inspectionReportSummary: includeInspectionReport
            ? "The company included the site inspection report gathered before preparing this service agreement."
            : "",
        startDate: serializeDateValue(agreement.startDate),
        expiresAt: serializeDateValue(agreement.expiresAt),
        sentAt: serializeDateValue(agreement.sentAt),
        createdAt: serializeDateValue(agreement.createdAt),
        acceptedAt: serializeDateValue(agreement.acceptedAt),
        acceptedByUserName: agreement.acceptedByUserName || "",
        acceptedByEmail: agreement.acceptedByEmail || "",
        rejectedAt: serializeDateValue(agreement.rejectedAt),
        rejectedByEmail: agreement.rejectedByEmail || "",
        rejectedNote: agreement.rejectedNote || "",
        customerResponseType: agreement.customerResponseType || "",
        supersedesAgreementId: agreement.supersedesAgreementId || "",
        previousAgreementId: agreement.previousAgreementId || "",
        renewalSourceAgreementId: agreement.renewalSourceAgreementId || "",
        billingSubscriptionId: agreement.billingSubscriptionId || "",
        onboardingWorkflowVersion: agreement.onboardingWorkflowVersion || 0,
        onboardingRequirePaymentBeforeRouting: agreement.onboardingRequirePaymentBeforeRouting === true,
        billingFlowStatus: agreement.billingFlowStatus || "",
        billingFlowNextAction: agreement.billingFlowNextAction || "",
        customerCanPayImmediately: agreement.customerCanPayImmediately === true,
    };
};

const invoiceBalanceCents = (invoice = {}) => {
    if (invoice.amountDueCents !== undefined && invoice.amountDueCents !== null) {
        return Number(invoice.amountDueCents) || 0;
    }

    const total = Number(invoice.totalAmountCents ?? invoice.totalCents ?? 0);
    const paid = Number(invoice.amountPaidCents || 0);
    const writtenOff = Number(invoice.writeOffAmountCents || 0);

    return Math.max(total - paid - writtenOff, 0);
};

const salesInvoiceSummary = (invoice) => ({
    id: invoice.id || "",
    companyId: invoice.companyId || "",
    companyName: invoice.companyName || "",
    customerId: invoice.customerId || "",
    customerName: invoice.customerName || "",
    email: invoice.email || invoice.customerEmail || invoice.billingEmail || "",
    invoiceNumber: invoice.invoiceNumber || invoice.id || "",
    status: invoice.status || "",
    totalAmountCents: Number(invoice.totalAmountCents ?? invoice.totalCents ?? 0),
    amountPaidCents: Number(invoice.amountPaidCents || 0),
    amountDueCents: invoiceBalanceCents(invoice),
    currency: invoice.currency || "usd",
    dueDate: serializeDateValue(invoice.dueDate),
    sentAt: serializeDateValue(invoice.sentAt),
    createdAt: serializeDateValue(invoice.createdAt),
    updatedAt: serializeDateValue(invoice.updatedAt),
    paidAt: serializeDateValue(invoice.paidAt),
    scheduledAutopayDate: invoice.chemicalInvoiceReview?.collection === 'variable' &&
        ['scheduled', 'collecting', 'submitted'].includes(invoice.chemicalInvoiceReview.status)
        ? require('../chemicalInvoiceReview').displayDate(invoice.chemicalInvoiceReview.chargeAt, invoice.chemicalInvoiceReview.timeZone) : '',
});

const customerCanSeeSalesInvoice = invoice => !invoice.chemicalInvoiceReview || Boolean(invoice.sentAt) ||
    ['sent', 'scheduled', 'collecting', 'submitted', 'paid', 'closed'].includes(invoice.chemicalInvoiceReview.status);

const publicSalesInvoiceSnapshot = (invoice, options = {}) => {
    const summary = salesInvoiceSummary(invoice);
    const totalOnly = invoice.customerPresentation === "totalOnly";
    return {
        ...summary,
        customerPresentation: totalOnly ? "totalOnly" : "itemized",
        title: totalOnly ? "Invoice" : invoice.title || "Invoice",
        type: invoice.type || "",
        sourceType: invoice.sourceType || "",
        ...(!totalOnly && {
            lineItems: Array.isArray(invoice.lineItems) ? invoice.lineItems : [],
            serviceLocationIds: Array.isArray(invoice.serviceLocationIds) ? invoice.serviceLocationIds : [],
            serviceLocationSnapshots: Array.isArray(invoice.serviceLocationSnapshots) ? invoice.serviceLocationSnapshots : [],
            subtotalAmountCents: Number(invoice.subtotalAmountCents || 0),
            discountAmountCents: Number(invoice.discountAmountCents || 0),
            taxAmountCents: Number(invoice.taxAmountCents || 0),
            memo: invoice.memo || "",
            stripeHostedInvoiceUrl: invoice.stripeHostedInvoiceUrl || "",
            stripeInvoicePdfUrl: invoice.stripeInvoicePdfUrl || "",
            receiptUrl: invoice.receiptUrl || "",
            paymentReviewReason: invoice.paymentReviewReason || "",
        }),
        grossAmountPaidCents: Number(invoice.grossAmountPaidCents ?? invoice.amountPaidCents ?? 0),
        amountRefundedCents: Number(invoice.amountRefundedCents || 0),
        amountReversedCents: Number(invoice.amountReversedCents || 0),
        creditAmountCents: Number(invoice.creditAmountCents || 0),
        refundCreditCents: Number(invoice.refundCreditCents || 0),
        paymentReviewRequired: invoice.paymentReviewRequired === true,
        paymentProcessing: Boolean(invoice.paymentProcessing),
        chemicalPaymentOnHold: require('../chemicalInvoiceReview').blocksCustomerPayment(invoice),
        balanceCents: summary.amountDueCents,
        paymentTerms: invoice.paymentTerms || "",
        billingSubscriptionId: invoice.billingSubscriptionId || "",
        agreementId: invoice.agreementId || "",
        receiptDeliveryMethod: invoice.receiptDeliveryMethod || invoice.deliveryMethod || "",
        lastPaymentAt: serializeDateValue(invoice.lastPaymentAt),
        emailDelivery: {
            lastSentAt: serializeDateValue(invoice.emailDelivery?.lastSentAt),
            intendedTo: invoice.emailDelivery?.intendedTo || summary.email,
        },
        ...(options.accessToken && {
            invoiceUrl: buildUrl(options.baseUrl || "", `/customer/invoices/${summary.id}`, {
                email: summary.email,
                accessToken: options.accessToken,
            }),
        }),
    };
};

const publicSalesPaymentSnapshot = (payment = {}) => ({
    id: payment.id || "",
    invoiceId: payment.invoiceId || "",
    amountCents: Number(payment.amountCents || 0),
    netAmountCents: Number(payment.netAmountCents ?? payment.amountCents ?? 0),
    refundedAmountCents: Number(payment.refundedAmountCents || 0),
    reversedAmountCents: Number(payment.reversedAmountCents || 0),
    currency: payment.currency || "usd",
    method: payment.method || "",
    paymentMethodType: payment.paymentMethodType || "",
    status: payment.status || "",
    referenceNumber: payment.referenceNumber || "",
    receiptUrl: payment.receiptUrl || "",
    receivedAt: serializeDateValue(payment.receivedAt),
    createdAt: serializeDateValue(payment.createdAt),
});

const publicBillingSubscriptionSnapshot = (subscription = {}) => ({
    id: subscription.id || "",
    companyId: subscription.companyId || "",
    customerId: subscription.customerId || "",
    customerName: subscription.customerName || "",
    email: subscription.email || "",
    agreementId: subscription.agreementId || "",
    amountCents: Number(subscription.amountCents || 0),
    firstAutomaticChargeAt: serializeDateValue(subscription.firstAutomaticChargeAt),
    checkoutHold: subscription.checkoutHold === true,
    currency: subscription.currency || "usd",
    interval: subscription.interval || "month",
    intervalCount: Number(subscription.intervalCount || 1),
    status: subscription.status || "",
    stripeStatus: subscription.stripeStatus || "",
    autopayStatus: subscription.autopayStatus || "",
    checkoutStatus: subscription.checkoutStatus || "",
    nextAction: subscription.nextAction || "",
    paymentMethodType: subscription.paymentMethodType || "",
    paymentMethodLabel: subscription.paymentMethodLabel || "",
    stripeConnectedAccountReady: Boolean(subscription.stripeConnectedAccountId),
    stripeSubscriptionActive: ["active", "trialing"].includes(normalizeStatusKey(subscription.stripeStatus || subscription.status)),
});

const loadPublicSalesInvoiceForToken = async ({
    invoiceId = "",
    accessToken = "",
    email = "",
} = {}) => {
    if (!invoiceId) {
        throw new HttpsError("invalid-argument", "Missing invoiceId.");
    }

    if (!accessToken) {
        throw new HttpsError("invalid-argument", "Open the invoice from the latest invoice email.");
    }

    const invoiceDoc = await db.collection("salesInvoices").doc(invoiceId).get();

    if (!invoiceDoc.exists) {
        throw new HttpsError("not-found", "Invoice not found.");
    }

    const invoice = {
        id: invoiceDoc.id,
        ...invoiceDoc.data()
    };
    const requestedEmail = normalizeEmail(email);
    const invoiceEmail = normalizeEmail(invoice.email || invoice.customerEmail || invoice.billingEmail);
    const savedAccessToken = String(invoice.emailDelivery?.reviewAccessToken || "").trim();

    if (!savedAccessToken || savedAccessToken !== accessToken) {
        throw new HttpsError("permission-denied", "This invoice review link is invalid or has been replaced by a newer email.");
    }

    if (requestedEmail && invoiceEmail && invoiceEmail !== requestedEmail) {
        throw new HttpsError("permission-denied", "This email address does not match the invoice recipient.");
    }

    if (normalizeStatusKey(invoice.status) === "draft") {
        throw new HttpsError("failed-precondition", "This invoice has not been sent yet.");
    }

    return invoice;
};

const loadPublicServiceAgreementForToken = async ({
    agreementId = "",
    accessToken = "",
    email = "",
} = {}) => {
    if (!agreementId) {
        throw new HttpsError("invalid-argument", "Missing agreementId.");
    }

    if (!accessToken) {
        throw new HttpsError("invalid-argument", "Open the review link from the service agreement email.");
    }

    const agreementDoc = await db.collection("salesAgreements").doc(agreementId).get();

    if (!agreementDoc.exists) {
        throw new HttpsError("not-found", "Service agreement not found.");
    }

    const agreement = {
        id: agreementDoc.id,
        ...agreementDoc.data()
    };
    const requestedEmail = normalizeEmail(email);
    const agreementEmail = normalizeEmail(agreement.email || agreement.customerEmail || agreement.billingEmail);
    if (!jobEstimateTokenMatches(agreement, accessToken)) {
        throw new HttpsError("permission-denied", "This service agreement review link is invalid or has been replaced by a newer email.");
    }

    if (requestedEmail && agreementEmail && agreementEmail !== requestedEmail) {
        throw new HttpsError("permission-denied", "This email address does not match the service agreement recipient.");
    }

    if (!["sent", "revised", "accepted", "superseded", "canceled", "rejected", "expired"].includes(normalizeStatusKey(agreement.status))) {
        throw new HttpsError("failed-precondition", "This service agreement has not been sent yet.");
    }

    return agreement;
};

const docToPublicData = (docSnap) => (
    docSnap?.exists
        ? {
            id: docSnap.id,
            ...serializePublicValue(docSnap.data() || {}),
        }
        : null
);

const docsToPublicData = (querySnapshot) => (
    querySnapshot.docs.map((docSnap) => ({
        id: docSnap.id,
        ...serializePublicValue(docSnap.data() || {}),
    }))
);

const buildPublicInspectionReportSnapshot = async (agreement = {}) => {
    if (agreement.emailDelivery?.includeInspectionReport !== true) {
        throw new HttpsError("failed-precondition", "This service agreement email did not include an inspection report.");
    }

    const companyId = agreement.companyId || "";
    const serviceStopId = linkedInspectionServiceStopIdForAgreement(agreement);

    if (!companyId || !serviceStopId) {
        throw new HttpsError("not-found", "No linked inspection report was found for this service agreement.");
    }

    const companyRef = db.collection("companies").doc(companyId);
    const serviceStopRef = companyRef.collection("serviceStops").doc(serviceStopId);
    const [companyDoc, serviceStopDoc] = await Promise.all([
        companyRef.get(),
        serviceStopRef.get(),
    ]);

    if (!serviceStopDoc.exists) {
        throw new HttpsError("not-found", "Inspection service stop not found.");
    }

    const serviceStopData = {
        id: serviceStopDoc.id,
        ...serviceStopDoc.data(),
    };
    if (agreement.customerId && serviceStopData.customerId && serviceStopData.customerId !== agreement.customerId) {
        throw new HttpsError("not-found", "No linked inspection report was found for this service agreement.");
    }
    const mainCompanyId = serviceStopData.mainCompanyId || companyId;
    const stopDataSnapshot = await db
        .collection("companies")
        .doc(mainCompanyId)
        .collection("stopData")
        .where("serviceStopId", "==", serviceStopId)
        .get();
    const stopDataRecords = docsToPublicData(stopDataSnapshot);
    const serviceLocationId = (
        serviceStopData.serviceLocationId ||
        stopDataRecords[0]?.serviceLocationId ||
        agreement.serviceLocationIds?.[0] ||
        ""
    );

    let serviceLocation = null;
    let bodiesOfWater = [];
    let equipment = [];

    if (serviceLocationId) {
        const [serviceLocationDoc, bodyOfWaterSnapshot, equipmentSnapshot] = await Promise.all([
            companyRef.collection("serviceLocations").doc(serviceLocationId).get(),
            companyRef.collection("bodiesOfWater").where("serviceLocationId", "==", serviceLocationId).get(),
            companyRef.collection("equipment").where("serviceLocationId", "==", serviceLocationId).get(),
        ]);

        serviceLocation = docToPublicData(serviceLocationDoc);
        if (agreement.customerId && serviceLocation?.customerId && serviceLocation.customerId !== agreement.customerId) {
            throw new HttpsError("not-found", "No linked inspection report was found for this service agreement.");
        }
        bodiesOfWater = docsToPublicData(bodyOfWaterSnapshot);
        equipment = docsToPublicData(equipmentSnapshot);
    }

    const tasksSnapshot = await serviceStopRef.collection("tasks").get();
    const companyData = companyDoc.exists ? companyDoc.data() || {} : {};

    return {
        agreementId: agreement.id || "",
        agreementTitle: agreement.title || "Service Agreement",
        companyId,
        companyName: agreement.companyName || companyData.name || companyData.companyName || "Your Pool Company",
        customerName: agreement.customerName || serviceStopData.customerName || "",
        serviceStopId,
        ...require("../publicSurveyReport").publicSurveyReport({
            serviceStop: serializePublicValue(serviceStopData),
            serviceLocation,
            bodiesOfWater,
            equipment,
            stopDataRecords,
            tasks: docsToPublicData(tasksSnapshot),
        }),
    };
};

const serviceAgreementChemicalLabels = async (agreement) => {
    const terms = require("../recurringChemicalCharges").chemicalTerms(normalizeStatusKey(agreement.status) === "accepted" && agreement.acceptedSnapshot?.chemicalTerms
        ? agreement.acceptedSnapshot.chemicalTerms : agreement);
    const lists = ["included", "separatelyBilled", "customerPurchased"];
    const selectedIds = new Set(lists.flatMap(prefix => terms[prefix + "ChemicalIds"]));
    const dosageNames = new Map();
    if (selectedIds.size && agreement.companyId) {
        const templates = await db.collection("companies").doc(agreement.companyId)
            .collection("settings").doc("dosages").collection("dosages").get();
        for (const snap of templates.docs) {
            const template = snap.data();
            if (template.name) {
                for (const alias of [snap.id, template.id, template.templateId, template.dosageTemplateId, template.universalTemplateId].filter(Boolean)) {
                    dosageNames.set(alias, template.name);
                }
            }
        }
        const universal = db.collection("universal").doc("settings").collection("dosageTemplates");
        const missingIds = [...selectedIds].filter(id => !dosageNames.has(id) && id !== "." && id !== ".." && !id.includes("/") && Buffer.byteLength(id) <= 1500 && !/^__.*__$/.test(id));
        await Promise.all(missingIds.map(async id => {
            const { name } = (await universal.doc(id).get()).data() || {};
            if (name) dosageNames.set(id, name);
        }));
    }
    const labels = { chemicalBillingMode: terms.chemicalBillingMode, chemicalBillingMixedSelectionMode: terms.chemicalBillingMixedSelectionMode };
    for (const prefix of lists) {
        const ids = terms[prefix + "ChemicalIds"];
        const names = ids.map(id => dosageNames.get(id)).filter(Boolean);
        labels[prefix + "ChemicalNames"] = [...new Set([...names, ...terms[prefix + "ChemicalKeywords"]])];
        labels[prefix + "ChemicalNamesUnavailable"] = names.length < ids.length;
    }
    return labels;
};

exports.getPublicServiceAgreement = legacyCallable(async (data, context) => {
    const payload = getCallableData(data);
    const agreementId = require("../companyActor").documentId(payload.agreementId, "Agreement");
    const accessToken = String(payload.accessToken || payload.reviewToken || "").trim();
    if (payload.chemicalLabelsOnly === true) {
        const actor = context.auth;
        if (!actor?.uid) throw new HttpsError("unauthenticated", "Sign in to view chemical billing details.");
        const agreement = (await db.collection("salesAgreements").doc(agreementId).get()).data();
        const actorEmail = normalizeEmail(actor.token?.email);
        const matchesVerifiedEmail = !agreement?.customerUserId && actor.token?.email_verified === true && actorEmail &&
            [agreement?.email, agreement?.customerEmail, agreement?.billingEmail].some(email => normalizeEmail(email) === actorEmail);
        if (!agreement || !["sent", "revised", "accepted", "superseded", "canceled", "rejected", "expired"].includes(normalizeStatusKey(agreement.status)) ||
            (agreement.customerUserId !== actor.uid && !matchesVerifiedEmail)) {
            throw new HttpsError("permission-denied", "This service agreement does not belong to your account.");
        }
        return { chemicalLabels: await serviceAgreementChemicalLabels(agreement) };
    }

    const agreement = await loadPublicServiceAgreementForToken({ agreementId, accessToken, email: payload.email });
    return {
        status: 200,
        agreement: {
            ...publicServiceAgreementSnapshot(agreement, { accessToken, baseUrl: payload.baseUrl || payload.appBaseUrl || "" }),
            ...await serviceAgreementChemicalLabels(agreement),
        },
    };
});

exports.getPublicServiceAgreementInspectionReport = legacyCallable(async (data) => {
    const payload = getCallableData(data);
    const agreementId = String(payload.agreementId || "").trim();
    const accessToken = String(payload.accessToken || payload.reviewToken || "").trim();
    const agreement = await loadPublicServiceAgreementForToken({
        agreementId,
        accessToken,
        email: payload.email,
    });

    return {
        status: 200,
        report: await buildPublicInspectionReportSnapshot(agreement),
    };
});

exports.getCustomerSalesInvoices = onCall(async (request) => {
    const { auth, data = {} } = request;
    if (!auth?.uid) throw new HttpsError("unauthenticated", "Sign in to view your invoices.");

    const invoices = db.collection("salesInvoices");
    const email = auth.token?.email_verified === true ? auth.token.email : "";
    const emailFields = ["email", "customerEmail", "billingEmail"];
    const belongsToCustomer = (invoice) => invoice.customerUserId === auth.uid ||
        (!invoice.customerUserId && email && emailFields.some((field) => invoice[field] === email));

    if (data.invoiceId !== undefined) {
        const snap = await invoices.doc(documentId(data.invoiceId, "Invoice")).get();
        if (!snap.exists || !belongsToCustomer(snap.data()) || !customerCanSeeSalesInvoice(snap.data())) {
            throw new HttpsError("permission-denied", "This invoice is unavailable for your account.");
        }
        return { invoice: publicSalesInvoiceSnapshot({ ...snap.data(), id: snap.id }) };
    }

    const queries = [invoices.where("customerUserId", "==", auth.uid)];
    if (email) queries.push(...emailFields.map((field) => invoices.where(field, "==", email)));
    const snapshots = await Promise.all(queries.map((query) => query.get()));
    const summaries = new Map();
    for (const snapshot of snapshots) {
        for (const doc of snapshot.docs) {
            const invoice = doc.data();
            if (belongsToCustomer(invoice) && customerCanSeeSalesInvoice(invoice)) summaries.set(doc.id, {
                ...salesInvoiceSummary({ ...invoice, id: doc.id }),
                customerUserId: invoice.customerUserId || "",
            });
        }
    }
    return { invoices: [...summaries.values()] };
});

exports.getPublicSalesInvoice = legacyCallable(async (data) => {
    const payload = getCallableData(data);
    const invoiceId = String(payload.invoiceId || "").trim();
    const accessToken = String(payload.accessToken || payload.reviewToken || "").trim();
    const invoice = await loadPublicSalesInvoiceForToken({
        invoiceId,
        accessToken,
        email: payload.email,
    });
    const [paymentsSnapshot, billingSubscriptionDoc, companySnapshot] = await Promise.all([
        db.collection("salesPayments").where("invoiceId", "==", invoiceId).get(),
        invoice.billingSubscriptionId
            ? db.collection("salesBillingSubscriptions").doc(invoice.billingSubscriptionId).get()
            : Promise.resolve(null),
        db.collection('companies').doc(invoice.companyId).get(),
    ]);
    const billingSubscription = billingSubscriptionDoc?.exists
        ? {
            id: billingSubscriptionDoc.id,
            ...billingSubscriptionDoc.data()
        }
        : null;

    return {
        status: 200,
        invoice: { ...publicSalesInvoiceSnapshot(invoice, {
            accessToken,
            baseUrl: payload.baseUrl || payload.appBaseUrl || "",
        }), onlinePaymentAvailable: Boolean((companySnapshot.data()?.customerBillingEnabled || companySnapshot.data()?.salesBillingEnabled || companySnapshot.data()?.salesBillingAutomationEnabled) && (companySnapshot.data()?.stripeConnectedAccountId || companySnapshot.data()?.stripeConnectAccountId)) },
        payments: paymentsSnapshot.docs.map((paymentDoc) => publicSalesPaymentSnapshot({
            ...paymentDoc.data(),
            id: paymentDoc.id
        })),
        billingSubscription: billingSubscription
            ? publicBillingSubscriptionSnapshot(billingSubscription)
            : null,
    };
});

//----------Send Grid Functions//----------Send Grid Functions
exports.getServiceAgreementEmailStatus = onCall(async ({ auth, data }) => {
    if (!auth?.uid) {
        throw new HttpsError("unauthenticated", "Sign in to check company email settings.");
    }

    const companyId = documentId(data?.companyId, "Company");
    if (!(await userHasAnyCompanyPermission(auth.uid, companyId, [...SERVICE_AGREEMENT_SEND_PERMISSIONS, "400"]))) {
        throw new HttpsError("permission-denied", "You do not have permission to view email delivery status for this company.");
    }

    const settings = await db.collection("companies").doc(companyId).collection("settings").doc("emailConfiguration").get();
    const config = settings.data();
    const blockedReason = getCompanyCustomerEmailBlock(config);
    const senderVerified = Boolean(getVerifiedCompanyReplyTo(config));
    if (blockedReason) {
        return { enabled: false, senderVerified, deliveryMode: "blocked", blockedReason };
    }
    const { realEmailsEnabled } = await resolveEmailDeliveryRecipient();
    return { enabled: true, senderVerified, deliveryMode: realEmailsEnabled ? "customer" : "test" };
});

exports.sendServiceAgreementEmail = legacyCallable(async (data, context) => {
    console.log("Send Service Agreement Email");

    const callableAuth = await getCallableAuth(
        data,
        context,
        "You must be signed in to send a service agreement."
    );

    const payload = getCallableData(data);
    const companyId = payload.companyId;
    const agreementId = payload.agreementId;
    let agreementBaseUrl = payload.agreementBaseUrl || agreementBaseUrlFromEnvironment();
    const includeInspectionReport = payload.includeInspectionReport === true || payload.includeInspectionReport === "true";
    const templateId = process.env.SEND_GRID_SERVICE_AGREEMENT_TEMPLATE_ID || process.env.SENDGRID_SERVICE_AGREEMENT_TEMPLATE_ID || DEFAULT_SERVICE_AGREEMENT_TEMPLATE_ID;

    if (!companyId) {
        throw new HttpsError("invalid-argument", "Missing companyId.");
    }

    if (!agreementId) {
        throw new HttpsError("invalid-argument", "Missing agreementId.");
    }

    if (!(await userHasAnyCompanyPermission(callableAuth.uid, companyId, SERVICE_AGREEMENT_SEND_PERMISSIONS))) {
        throw new HttpsError("permission-denied", "You do not have permission to send service agreements for this company.");
    }

    if (!templateId) {
        throw new HttpsError("failed-precondition", "Missing SEND_GRID_SERVICE_AGREEMENT_TEMPLATE_ID.");
    }

    if (!agreementBaseUrl) {
        throw new HttpsError("failed-precondition", "Missing agreement review base URL.");
    }

    if (!process.env.SEND_GRID_API_KEY || !process.env.SEND_GRID_API_KEY.startsWith("SG.")) {
        throw new HttpsError("failed-precondition", "SendGrid API key is not configured.");
    }

    const agreementRef = db.collection("salesAgreements").doc(agreementId);
    const agreementDoc = await agreementRef.get();

    if (!agreementDoc.exists) {
        throw new HttpsError("not-found", "Service agreement not found.");
    }

    const agreement = {
        id: agreementDoc.id,
        ...agreementDoc.data()
    };

    if (agreement.companyId !== companyId) {
        throw new HttpsError("permission-denied", "Agreement does not belong to the selected company.");
    }

    const managedEstimate = managedJobEstimate(agreement);
    const projectId = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || admin.app().options.projectId;
    const managedBaseUrl = projectId === "the-pool-app-dev"
        ? "https://the-pool-app-dev.web.app"
        : agreementBaseUrlFromEnvironment();
    if (managedEstimate) agreementBaseUrl = managedBaseUrl;
    if (managedEstimate && (!["draft", "sent"].includes(normalizeStatusKey(agreement.status)) || includeInspectionReport)) {
        throw new HttpsError("failed-precondition", "This job estimate is unavailable to send.");
    }
    // A customer approval link must only be delivered to the customer on the estimate.
    if (managedEstimate && ((payload.primaryEmail || payload.email) &&
        normalizeEmail(payload.primaryEmail || payload.email) !== normalizeEmail(agreement.email) ||
        normalizeEmailList(payload.additionalEmails).length ||
        payload.agreementBaseUrl && payload.agreementBaseUrl !== managedBaseUrl)) {
        throw new HttpsError("permission-denied", "Send the job approval request to the customer email on the estimate.");
    }

    const primaryEmail = normalizeEmail(
        payload.primaryEmail ||
        payload.email ||
        agreement.email ||
        agreement.customerEmail ||
        agreement.billingEmail
    );
    const additionalEmails = normalizeEmailList(payload.additionalEmails)
        .filter((email) => email !== primaryEmail);
    const recipientEmails = [primaryEmail, ...additionalEmails].filter(Boolean);
    const invalidRecipientEmails = recipientEmails.filter((email) => !isValidEmail(email));

    if (!primaryEmail) {
        throw new HttpsError("failed-precondition", "Add a primary recipient email before sending.");
    }

    if (invalidRecipientEmails.length) {
        throw new HttpsError("invalid-argument", `Check recipient email: ${invalidRecipientEmails.join(", ")}`);
    }

    const lineItems = Array.isArray(agreement.lineItems) ? agreement.lineItems : [];
    const planOptions = Array.isArray(agreement.planOptions) && agreement.planOptions.length
        ? agreement.planOptions
        : Array.isArray(agreement.solutionOptions)
            ? agreement.solutionOptions
            : [];
    const hasPricedPlanOption = planOptions.some((option) => (
        Number(option.totalAmountCents || option.rateAmountCents || 0) > 0 ||
        (Array.isArray(option.lineItems) && option.lineItems.length > 0)
    ));
    const agreementIsJobEstimate = normalizeFrequencyKey(agreement.sourceType) === "oneoffjob" ||
        agreement.jobId ||
        agreement.workOrderId ||
        agreement.rateType === "oneTime" ||
        agreement.serviceCadence === "oneTime";
    if (!lineItems.length && !hasPricedPlanOption) {
        throw new HttpsError("failed-precondition", `${agreementIsJobEstimate ? "Estimate" : "Agreement"} needs at least one line item or plan option before sending.`);
    }

    if (!agreement.terms && !(Array.isArray(agreement.termsList) && agreement.termsList.length)) {
        throw new HttpsError("failed-precondition", `${agreementIsJobEstimate ? "Estimate" : "Agreement"} needs terms before sending.`);
    }

    const companyRef = db.collection("companies").doc(companyId);
    const companyDoc = await companyRef.get();

    if (!companyDoc.exists) {
        throw new HttpsError("not-found", "Company not found.");
    }

    const companyData = companyDoc.data() || {};
    const emailConfigDoc = await companyRef.collection("settings").doc("emailConfiguration").get();
    const emailConfig = emailConfigDoc.exists ? emailConfigDoc.data() : {};

    const blocked = getCompanyCustomerEmailBlock(emailConfig);
    if (blocked) throw new HttpsError("failed-precondition", blocked);

    const { from: fromEmail, replyTo: replyToEmail } = resolveCompanyEmailHeaders({ companyId, company: companyData, settings: emailConfig });
    const reviewAccessToken = uuidv4();
    const agreementForEmail = {
        ...agreement,
        email: primaryEmail,
    };
    const agreementUrl = buildUrl(agreementBaseUrl, `/customer/service-agreements/${agreementId}`, {
        email: primaryEmail,
        accessToken: reviewAccessToken,
    });
    const inspectionReportUrl = includeInspectionReport
        ? publicInspectionReportUrlForAgreement({
            agreement: agreementForEmail,
            baseUrl: agreementBaseUrl,
            agreementId,
            email: primaryEmail,
            accessToken: reviewAccessToken,
        })
        : "";
    const customerAccess = await buildCustomerAccessTemplateData({
        companyId,
        customerId: agreement.customerId || "",
        email: primaryEmail,
        record: agreementForEmail,
        actionUrl: agreementUrl,
        baseUrl: agreementBaseUrl,
    });
    const dynamicTemplateData = buildServiceAgreementTemplateData({
        agreement: agreementForEmail,
        companyData,
        agreementUrl,
        customerAccess,
        includeInspectionReport,
        inspectionReportUrl,
    });

    const deliveryResults = [];
    for (const recipientEmail of recipientEmails) {
        const emailDelivery = await resolveEmailDeliveryRecipient(recipientEmail);
        const msg = {
            to: emailDelivery.actualTo,
            from: fromEmail,
            replyTo: replyToEmail,
            templateId,
            dynamicTemplateData: addDeliveryModeTemplateData(dynamicTemplateData, emailDelivery)
        };

        let sendResult;
        try {
            sendResult = await sgMail.send(msg);
        } catch (error) {
            const providerErrors = error.response?.body?.errors || [];
            const providerMessage = providerErrors.length
                ? providerErrors.map((item) => item.message).filter(Boolean).join("; ")
                : error.message || "SendGrid rejected the request.";

            if (providerMessage.includes("verified Sender Identity")) {
                throw new HttpsError("failed-precondition", "SendGrid no longer accepts the company sender. Check SendGrid verification in Email Configuration.");
            }

            console.error("Unable to send service agreement email through SendGrid", {
                message: error.message,
                code: error.code,
                responseBody: error.response?.body,
                intendedTo: recipientEmail,
            });

            throw new HttpsError("internal", `Unable to send service agreement email: ${providerMessage}`);
        }

        deliveryResults.push({
            to: emailDelivery.actualTo,
            intendedTo: emailDelivery.intendedTo,
            testMode: emailDelivery.testMode,
            realEmailsFeatureFlagId: emailDelivery.realEmailsFeatureFlagId,
            realEmailsEnabled: emailDelivery.realEmailsEnabled,
            messageId: sendResult?.[0]?.headers?.["x-message-id"] || "",
        });
    }

    const primaryDelivery = deliveryResults[0] || {};
    const messageId = primaryDelivery.messageId || "";
    const messageIds = deliveryResults.map((delivery) => delivery.messageId).filter(Boolean);

    const sentAt = admin.firestore.FieldValue.serverTimestamp();

    const sentFields = {
        status: "sent",
        email: primaryEmail,
        customerUserId: agreement.customerUserId || customerAccess.customerUserId || null,
        relationshipId: agreement.relationshipId || customerAccess.relationshipId || "",
        customerCompanyRelationshipId: agreement.customerCompanyRelationshipId || customerAccess.customerCompanyRelationshipId || "",
        sentAt,
        sentByUserId: callableAuth.uid,
        updatedAt: sentAt,
        emailDelivery: {
            provider: "sendGrid",
            templateId,
            to: primaryDelivery.to || "",
            intendedTo: primaryEmail,
            additionalEmails,
            recipientEmails,
            deliveries: deliveryResults,
            from: fromEmail,
            replyTo: replyToEmail,
            messageId,
            messageIds,
            ...(managedEstimate ? { reviewAccessTokenHash: billingHash(reviewAccessToken) } : { agreementUrl, reviewAccessToken }),
            reviewAccessTokenCreatedAt: sentAt,
            includeInspectionReport,
            hasInspectionReport: Boolean(includeInspectionReport && inspectionReportUrl),
            inspectionReportUrl,
            inspectionReportTitle: "Inspection Report",
            ...(!managedEstimate ? { customerActionUrl: customerAccess.customerActionUrl } : {}),
            customerPortalUrl: customerAccess.customerPortalUrl,
            ...(!managedEstimate ? { claimAccountUrl: customerAccess.claimAccountUrl } : {}),
            hasLinkedCustomerAccount: customerAccess.hasLinkedCustomerAccount,
            testMode: deliveryResults.some((delivery) => delivery.testMode),
            realEmailsFeatureFlagId: primaryDelivery.realEmailsFeatureFlagId || "",
            realEmailsEnabled: primaryDelivery.realEmailsEnabled === true,
            lastSentAt: sentAt,
        }
    };
    if (managedEstimate) {
        await db.runTransaction(async (transaction) => {
            const fresh = (await transaction.get(agreementRef)).data();
            if (!fresh || !["draft", "sent"].includes(normalizeStatusKey(fresh.status))) {
                throw new HttpsError("failed-precondition", "The approval request was closed while sending.");
            }
            const jobRef = companyRef.collection("workOrders").doc(fresh.jobId);
            const [job, pricing] = await Promise.all([
                transaction.get(jobRef), transaction.get(jobPricingRef(jobRef))
            ]);
            if (pricing.data()?.pending?.agreementId !== agreementId || job.data()?.salesInvoiceId) {
                throw new HttpsError("failed-precondition", "This job approval request is no longer current.");
            }
            transaction.set(agreementRef, sentFields, { merge: true });
            if (!pricing.data().accepted) {
                transaction.set(jobRef, { billingStatus: "Estimate", updatedAt: sentAt }, { merge: true });
            }
        });
    } else {
        await agreementRef.set(sentFields, { merge: true });
    }

    if (!managedEstimate) await syncLinkedJobForAgreementStatus({
        agreement: {
            ...agreementForEmail,
            customerUserId: agreement.customerUserId || customerAccess.customerUserId || null,
        },
        status: "sent",
        actorUserId: callableAuth.uid,
        actorUserName: callableAuth.token?.name || callableAuth.token?.email || "Company user",
        timestamp: sentAt,
    });
    await syncLinkedLeadForAgreementStatus({
        agreement: agreementForEmail,
        status: "sent",
        timestamp: sentAt,
    });

    return {
        status: 200,
        message: `Service agreement email sent to ${recipientEmails.length} recipient${recipientEmails.length === 1 ? "" : "s"}.`,
        messageId,
        messageIds,
        ...(!managedEstimate ? { agreementUrl } : {}),
        includeInspectionReport,
        hasInspectionReport: Boolean(includeInspectionReport && inspectionReportUrl),
        inspectionReportUrl,
        to: primaryDelivery.to || "",
        intendedTo: primaryEmail,
        additionalEmails,
        recipientEmails,
        deliveries: deliveryResults,
        sentCount: recipientEmails.length,
        testMode: deliveryResults.some((delivery) => delivery.testMode)
    };
});

const buildSalesInvoiceTemplateData = ({
    invoice,
    companyData,
    invoiceUrl,
    customerAccess = {},
}) => {
    const companyName = invoice.companyName || companyData.name || companyData.companyName || "Your Pool Company";
    const totalOnly = invoice.customerPresentation === "totalOnly";
    const totalAmount = invoice.totalAmountCents ?? invoice.totalCents ?? 0;
    const lineItems = Array.isArray(invoice.lineItems) ? invoice.lineItems : [];
    const locations = Array.isArray(invoice.serviceLocationSnapshots) ? invoice.serviceLocationSnapshots : [];
    const firstLocation = locations[0] || {};

    return {
        subject: `${companyName} Invoice ${invoice.invoiceNumber || invoice.id}`,
        preHeader: "Your pool service invoice is ready to review.",
        customer: invoice.customerName || "Customer",
        companyName,
        invoiceTitle: totalOnly ? "Invoice" : invoice.title || "Invoice",
        invoiceNumber: invoice.invoiceNumber || invoice.id || "",
        invoiceStatus: labelize(invoice.status || "open"),
        invoiceUrl,
        ...customerAccess,
        sentDate: formatDate(new Date()),
        dueDate: formatDate(invoice.dueDate),
        address01: firstLocation.streetAddress || "",
        address02: firstLocation.address02 || "",
        city: firstLocation.city || "",
        state: firstLocation.state || "",
        zip: firstLocation.zip || "",
        subtotalAmount: totalOnly ? "" : formatCurrency(invoice.subtotalAmountCents),
        discountAmount: totalOnly ? "" : formatCurrency(invoice.discountAmountCents),
        taxAmount: totalOnly ? "" : formatCurrency(invoice.taxAmountCents),
        totalAmount: formatCurrency(totalAmount),
        amountPaid: formatCurrency(invoice.amountPaidCents),
        amountDue: formatCurrency(invoiceBalanceCents(invoice)),
        memo: totalOnly ? "" : invoice.memo || "",
        lineItems: totalOnly ? [] : lineItems.map((item) => ({
            name: item.name || item.description || "Service",
            description: item.description || "",
            quantity: String(item.quantity || 1),
            unitAmount: formatCurrency(item.unitAmountCents),
            totalAmount: formatCurrency(item.totalAmountCents)
        })),
        companyPhone: companyData.phoneNumber || companyData.phone || "",
        companyEmail: companyData.email || companyData.companyEmail || "",
        supportUrl: process.env.SUPPORT_URL || "https://dripdrop-poolapp.com/support",
        contactUrl: companyData.email ? `mailto:${companyData.email}` : "https://dripdrop-poolapp.com/contact",
        legalUrl: process.env.LEGAL_URL || "https://dripdrop-poolapp.com/legal"
    };
};

const buildSalesInvoiceFallbackText = (templateData) => {
    const lines = [
        `${templateData.companyName} sent you ${templateData.invoiceTitle || "an invoice"}.`,
        `Invoice: ${templateData.invoiceNumber}`,
        templateData.totalAmount !== templateData.amountDue ? `Invoice total: ${templateData.totalAmount}` : "",
        `Amount due: ${templateData.amountDue}`,
        templateData.scheduledChargeDate ? `Automatic payment scheduled for ${templateData.scheduledChargeDate}: ${templateData.amountDue}.` :
            templateData.dueDate ? `Due date: ${templateData.dueDate}` : "",
        ...(templateData.scheduledChargeDate ? templateData.lineItems.map(item => `${item.name} × ${item.quantity}: ${item.totalAmount}`) : []),
        "",
        `Review invoice: ${templateData.invoiceUrl}`,
        templateData.chemicalAuthorizationText ? `Autopay authorization: ${templateData.chemicalAuthorizationText}` : "",
        templateData.claimAccountUrl ? `Create or link your homeowner account: ${templateData.claimAccountUrl}` : "",
    ];

    return lines.filter((line) => line !== "").join("\n");
};

const buildSalesInvoiceFallbackHtml = (templateData) => {
    const rows = Array.isArray(templateData.lineItems)
        ? templateData.lineItems.map((item) => `
            <tr>
                <td style="padding:10px 0;border-bottom:1px solid #e5e7eb;">
                    <strong>${escapeHtml(item.name)}</strong>
                    ${item.description ? `<div style="color:#64748b;font-size:13px;margin-top:3px;">${escapeHtml(item.description)}</div>` : ""}
                </td>
                <td style="padding:10px 0;border-bottom:1px solid #e5e7eb;text-align:center;">${escapeHtml(item.quantity)}</td>
                <td style="padding:10px 0;border-bottom:1px solid #e5e7eb;text-align:right;">${escapeHtml(item.totalAmount)}</td>
            </tr>
        `).join("")
        : "";

    const amountDetails = [
        templateData.totalAmount !== templateData.amountDue && `Invoice total ${templateData.totalAmount}`,
        templateData.scheduledChargeDate
            ? `Automatic payment scheduled for ${templateData.scheduledChargeDate}`
            : templateData.dueDate && `Due ${templateData.dueDate}`,
    ].filter(Boolean).map(value => `<div style="font-size:13px;margin-top:5px;">${escapeHtml(value)}</div>`).join("");
    const amount = billingEmailAmount("Amount due", templateData.amountDue, amountDetails);
    const items = rows ? `
        <table style="width:100%;border-collapse:collapse;font-size:14px;">
            <thead>
                <tr>
                    <th style="padding:8px;background:#1e394e;color:#fff;text-align:left;">Item</th>
                    <th style="padding:8px;background:#1e394e;color:#fff;text-align:center;">Qty</th>
                    <th style="padding:8px;background:#1e394e;color:#fff;text-align:right;">Total</th>
                </tr>
            </thead>
            <tbody>${rows}</tbody>
        </table>` : "";
    return renderBillingEmail({
        companyName: templateData.companyName,
        title: templateData.scheduledChargeDate ? "Upcoming automatic payment" : `Invoice ${templateData.invoiceNumber}`,
        intro: templateData.scheduledChargeDate
            ? `Invoice ${templateData.invoiceNumber} is available for review before your scheduled payment.`
            : `Hi ${templateData.customer}, your pool service invoice is ready.`,
        content: amount + items,
        actionUrl: templateData.invoiceUrl,
        actionLabel: "Review Invoice",
        afterAction: [
            templateData.claimAccountUrl ? `<p style="margin:16px 0 0;color:#4f6575;font-size:14px;">Need to link your homeowner account? <a href="${escapeHtml(templateData.claimAccountUrl)}" style="color:#28649a;font-weight:700;">Connect your account</a>.</p>` : "",
            templateData.memo ? `<p style="margin:16px 0 0;color:#4f6575;">${escapeHtml(templateData.memo)}</p>` : "",
            templateData.chemicalAuthorizationText ? `<p style="margin:16px 0 0;color:#4f6575;font-size:13px;">${escapeHtml(templateData.chemicalAuthorizationText)}</p>` : "",
        ].join(""),
    });
};

const sendSalesInvoiceEmailCore = async ({
    companyId,
    invoiceId,
    automationDeliveryKey = "",
    chemicalReviewDelivery = false,
    chemicalAuthorizationText = '',
    requireCustomerDelivery = false,
    paymentRecovery = false,
    customerPresentation,
    invoiceBaseUrl = process.env.SALES_INVOICE_BASE_URL || process.env.APP_BASE_URL || "",
}) => {
    if (!companyId) {
        throw new HttpsError("invalid-argument", "Missing companyId.");
    }

    if (!invoiceId) {
        throw new HttpsError("invalid-argument", "Missing invoiceId.");
    }

    if (!invoiceBaseUrl) {
        throw new HttpsError("failed-precondition", "Missing invoice review base URL.");
    }

    if (!process.env.SEND_GRID_API_KEY || !process.env.SEND_GRID_API_KEY.startsWith("SG.")) {
        throw new HttpsError("failed-precondition", "SendGrid API key is not configured.");
    }

    const invoiceRef = db.collection("salesInvoices").doc(invoiceId);
    const invoiceDoc = await invoiceRef.get();

    if (!invoiceDoc.exists) {
        throw new HttpsError("not-found", "Sales invoice not found.");
    }

    const invoice = {
        id: invoiceDoc.id,
        ...invoiceDoc.data()
    };

    if (invoice.companyId !== companyId) {
        throw new HttpsError("permission-denied", "Invoice does not belong to the selected company.");
    }
    if (paymentRecovery && (!['open', 'overdue', 'partiallypaid'].includes(require('../companyActor').key(invoice.status)) ||
        require('../billingMath').invoiceDue(invoice) <= 0)) {
        throw new HttpsError('failed-precondition', 'Only an outstanding invoice can be sent for payment recovery.');
    }
    const chemicalReview = require('../chemicalInvoiceReview');
    const chemicalState = invoice.chemicalInvoiceReview;
    const reviewSending = chemicalReviewDelivery && chemicalState?.status === 'notifying' && chemicalState.deliveryKey === automationDeliveryKey;
    const scheduledNotice = reviewSending && chemicalState.collection === 'variable';
    if ((chemicalReview.blocksCustomerPayment(invoice) || chemicalReviewDelivery) && !reviewSending) {
        throw new HttpsError('failed-precondition', 'Send this invoice from the Chemical Billing review.');
    }

    const presentation = scheduledNotice ? "itemized" : parseCustomerPresentation(customerPresentation) ??
        (invoice.customerPresentation === "totalOnly" ? "totalOnly" : "itemized");
    require('../chemicalDeliveryBilling').assertDeliveryReady(invoice);
    if (presentation === "totalOnly" && !supportsTotalOnly(invoice)) {
        throw new HttpsError("failed-precondition", "Total only is available for one-time Drip Drop invoices.");
    }
    // The configured template can have a published layout that always shows an item table.
    const templateId = presentation === "totalOnly" || scheduledNotice ? "" :
        process.env.SEND_GRID_SALES_INVOICE_TEMPLATE_ID || process.env.SENDGRID_SALES_INVOICE_TEMPLATE_ID || "";

    if (hasDraftTaskCharges(invoice)) {
        throw new HttpsError("failed-precondition", draftTaskChargeMessage);
    }
    if (invoice.stripeInvoiceId && invoice.status === "draft") {
        throw new HttpsError("failed-precondition", "Stripe is still preparing this recurring invoice. Wait until it is issued before sending it.");
    }
    if (invoice.billingMutation || invoice.paymentProcessing) {
        throw new HttpsError("failed-precondition", "Wait for the invoice payment or update to finish before sending it.");
    }
    if (invoice.automationEmailStatus === "sending" && invoice.automationDeliveryKey !== automationDeliveryKey &&
        Date.now() - (invoice.automationEmailStartedAt?.toMillis?.() || new Date(invoice.automationEmailStartedAt || Date.now()).getTime()) < 300000) {
        throw new HttpsError("failed-precondition", "An automatic invoice email is being sent. Wait for its result before sending again.");
    }
    if (["void", "voided", "canceled", "cancelled", "uncollectible"].includes(String(invoice.status || "").toLowerCase())) {
        throw new HttpsError("failed-precondition", "A closed invoice cannot be sent for collection.");
    }

    if (invoice.paymentReviewRequired) throw new HttpsError('failed-precondition','Resolve the payment adjustment before sending a collection reminder.');

    if (!invoice.email) {
        throw new HttpsError("failed-precondition", "Invoice is missing a customer email.");
    }

    const lineItems = Array.isArray(invoice.lineItems) ? invoice.lineItems : [];
    if (!lineItems.length) {
        throw new HttpsError("failed-precondition", "Invoice needs at least one line item before sending.");
    }

    const companyRef = db.collection("companies").doc(companyId);
    const companyDoc = await companyRef.get();

    if (!companyDoc.exists) {
        throw new HttpsError("not-found", "Company not found.");
    }

    const companyData = companyDoc.data() || {};
    if (invoice.billingScope === "approvedPart") {
        const settings = await companyRef.collection("settings").doc("companyWide").get();
        if (!require("../partBillingSettings").customerBillingEnabled(companyData, settings.data())) {
            throw new HttpsError("failed-precondition", "Customer billing is turned off. Record offline billing for this part.");
        }
    }

    const emailConfigDoc = await companyRef.collection("settings").doc("emailConfiguration").get();
    const emailConfig = emailConfigDoc.exists ? emailConfigDoc.data() : {};

    const blocked = getCompanyCustomerEmailBlock(emailConfig);
    if (blocked) throw new HttpsError("failed-precondition", blocked);

    const { from: fromEmail, replyTo: replyToEmail } = resolveCompanyEmailHeaders({ companyId, company: companyData, settings: emailConfig });
    const reviewAccessToken = uuidv4();
    const invoiceUrl = buildUrl(invoiceBaseUrl, `/customer/invoices/${invoiceId}`, {
        email: invoice.email,
        accessToken: reviewAccessToken,
    });
    const customerAccess = await buildCustomerAccessTemplateData({
        companyId,
        customerId: invoice.customerId || "",
        email: invoice.email,
        record: invoice,
        actionUrl: invoiceUrl,
        baseUrl: invoiceBaseUrl,
    });
    const useVariableAutopayEmail = reviewSending && Boolean(chemicalState.authorizationId) &&
        (process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT) === 'the-pool-app-3e652';
    const emailDelivery = await resolveEmailDeliveryRecipient(invoice.email,
        useVariableAutopayEmail ? VARIABLE_AUTOPAY_EMAIL_FLAG_ID : undefined);
    const fixtureNotice = scheduledNotice && emailDelivery.testMode &&
        (process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT) === 'the-pool-app-dev' &&
        process.env.FORCE_TEST_EMAIL_DELIVERY === 'true' && companyData.devVariableAutopayFixture === true &&
        Boolean(emailDelivery.intendedTo) && emailDelivery.intendedTo.toLowerCase() === emailDelivery.actualTo.toLowerCase();
    if (emailDelivery.testMode && ((scheduledNotice && !fixtureNotice) || (reviewSending && requireCustomerDelivery))) {
        throw new HttpsError('failed-precondition', 'Actual customer email delivery is required before sending from Chemical Billing.');
    }
    const dynamicTemplateData = buildSalesInvoiceTemplateData({
        invoice: { ...invoice, customerPresentation: presentation },
        companyData,
        invoiceUrl,
        customerAccess,
    });
    if (scheduledNotice) {
        dynamicTemplateData.scheduledChargeDate = chemicalReview.displayDate(chemicalState.chargeAt, chemicalState.timeZone);
        dynamicTemplateData.subject = `${dynamicTemplateData.companyName} automatic payment on ${dynamicTemplateData.scheduledChargeDate}`;
        dynamicTemplateData.chemicalAuthorizationText = chemicalAuthorizationText;
    }
    const invoiceTemplateData = addDeliveryModeTemplateData(dynamicTemplateData, emailDelivery);
    const templateMode = templateId ? "sendGridDynamicTemplate" : "fallbackHtml";

    const msg = templateId ? {
        to: emailDelivery.actualTo,
        from: fromEmail,
        replyTo: replyToEmail,
        templateId,
        dynamicTemplateData: invoiceTemplateData
    } : {
        to: emailDelivery.actualTo,
        from: fromEmail,
        replyTo: replyToEmail,
        subject: invoiceTemplateData.subject,
        text: buildSalesInvoiceFallbackText(invoiceTemplateData),
        html: buildSalesInvoiceFallbackHtml(invoiceTemplateData)
    };

    const deliveryKey = automationDeliveryKey || `manual_${uuidv4()}`;
    if (!automationDeliveryKey) {
        const { hash, millis } = require("../billingMath");
        await db.runTransaction(async transaction => {
            const current = (await transaction.get(invoiceRef)).data();
            if (!current || current.companyId !== companyId) {
                throw new HttpsError("failed-precondition", "This invoice changed. Reload it before sending.");
            }
            if (current.automationEmailStatus === "sending" && Date.now() - millis(current.automationEmailStartedAt) < 300000) {
                throw new HttpsError("failed-precondition", "An invoice email is already being sent. Wait for its result.");
            }
            if (current.billingMutation || current.paymentProcessing || current.paymentReviewRequired ||
                current.status !== invoice.status || current.totalAmountCents !== invoice.totalAmountCents ||
                current.amountDueCents !== invoice.amountDueCents || current.email !== invoice.email ||
                millis(current.updatedAt) !== millis(invoice.updatedAt) ||
                current.customerPresentation !== invoice.customerPresentation ||
                (presentation === "totalOnly" && !supportsTotalOnly(current)) ||
                JSON.stringify(current.lineItems) !== JSON.stringify(invoice.lineItems)) {
                throw new HttpsError("failed-precondition", "This invoice changed. Reload it before sending.");
            }
            transaction.set(invoiceRef, {
                automationEmailStatus: "sending",
                automationDeliveryKey: deliveryKey,
                automationEmailStartedAt: new Date(),
                ...(presentation === "totalOnly" && { customerPresentation: presentation }),
            }, { merge: true });
            if (invoice.billingScope === "approvedPart") {
                transaction.set(db.collection("billingEmailQueue").doc(`part_${hash(invoiceId)}`), { companyId, invoiceId, source: "partApproval", status: "manualHandling", updatedAt: new Date() }, { merge: true });
            }
        });
    }
    const sendResult = await sgMail.send(msg).catch(async error => {
        if (!automationDeliveryKey) {
            await db.runTransaction(async transaction => {
                const current = (await transaction.get(invoiceRef)).data();
                if (current?.automationDeliveryKey === deliveryKey) {
                    transaction.set(invoiceRef, { automationEmailStatus: "needsReview", automationEmailError: "Invoice email failed or delivery is uncertain. Review before sending again." }, { merge: true });
                }
            });
        }
        throw error;
    });
    const messageId = sendResult?.[0]?.headers?.["x-message-id"] || "";

    await db.runTransaction(async transaction => {
        const current = (await transaction.get(invoiceRef)).data();
        if (!current || current.companyId !== companyId || current.automationDeliveryKey !== deliveryKey) {
            throw new HttpsError("failed-precondition", "Invoice delivery could not be recorded. Review the invoice before sending again.");
        }
        transaction.set(invoiceRef, {
            status: !current.status || current.status === "draft" ? "open" : current.status,
            customerPresentation: presentation,
            customerUserId: current.customerUserId || customerAccess.customerUserId || null,
            relationshipId: current.relationshipId || customerAccess.relationshipId || "",
            customerCompanyRelationshipId: current.customerCompanyRelationshipId || customerAccess.customerCompanyRelationshipId || "",
            automationEmailStatus: "sent",
            automationEmailError: "",
            sentAt: admin.firestore.FieldValue.serverTimestamp(),
            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            emailDelivery: {
                provider: "sendGrid",
                templateId: templateId || "fallback-html",
                templateMode,
                to: emailDelivery.actualTo,
                intendedTo: emailDelivery.intendedTo,
                from: fromEmail,
                replyTo: replyToEmail,
                messageId,
                invoiceUrl,
                reviewAccessToken,
                reviewAccessTokenCreatedAt: admin.firestore.FieldValue.serverTimestamp(),
                customerActionUrl: customerAccess.customerActionUrl,
                customerPortalUrl: customerAccess.customerPortalUrl,
                claimAccountUrl: customerAccess.claimAccountUrl,
                hasLinkedCustomerAccount: customerAccess.hasLinkedCustomerAccount,
                testMode: emailDelivery.testMode,
                realEmailsFeatureFlagId: emailDelivery.realEmailsFeatureFlagId,
                realEmailsEnabled: emailDelivery.realEmailsEnabled,
                lastSentAt: admin.firestore.FieldValue.serverTimestamp(),
            }
        }, { merge: true });
    });

    return {
        status: 200,
        message: "Sales invoice email sent.",
        messageId,
        invoiceUrl,
        to: emailDelivery.actualTo,
        intendedTo: emailDelivery.intendedTo,
        testMode: emailDelivery.testMode,
        realEmailsFeatureFlagId: emailDelivery.realEmailsFeatureFlagId,
        realEmailsEnabled: emailDelivery.realEmailsEnabled,
        ...(fixtureNotice ? { devNoticeDeliveredToFixture: true } : {}),
        templateMode
    };
};

exports.sendSalesInvoiceEmailForAutomation = sendSalesInvoiceEmailCore;

exports.sendSalesInvoiceEmail = legacyCallable(async (data, context) => {
    console.log("Send Sales Invoice Email");

    const callableAuth = await getCallableAuth(
        data,
        context,
        "You must be signed in to send an invoice."
    );

    const payload = getCallableData(data);
    const companyId = payload.companyId;
    const invoiceId = payload.invoiceId;
    let invoiceBaseUrl = payload.invoiceBaseUrl || process.env.SALES_INVOICE_BASE_URL || process.env.APP_BASE_URL || "";

    if (!companyId) {
        throw new HttpsError("invalid-argument", "Missing companyId.");
    }

    if (!invoiceId) {
        throw new HttpsError("invalid-argument", "Missing invoiceId.");
    }

    if (payload.paymentRecovery === true) {
        await require('../billingAccess').requireBillingActor(db, companyId, callableAuth.uid);
        const url = require('../customerPortalBilling').customerBillingReturnUrl(`${invoiceBaseUrl}/customer/billing`, context.rawRequest?.headers?.origin);
        invoiceBaseUrl = url.origin;
    } else if (!(await userHasCompanyAccess(callableAuth.uid, companyId))) {
        throw new HttpsError("permission-denied", "You do not have access to send email for this company.");
    }

    const customerPresentation = parseCustomerPresentation(payload.customerPresentation);
    return sendSalesInvoiceEmailCore({ companyId, invoiceId, invoiceBaseUrl, customerPresentation, paymentRecovery: payload.paymentRecovery === true });
});

const sendServiceReportOnFinishCore = async (payload = {}) => {
    console.log("Send Service Report On Finish");

    try {
        const companyId = payload.companyId;
        const serviceStopId = payload.serviceStopId;

        if (!companyId) {
            throw new Error("Missing companyId");
        }

        if (!serviceStopId) {
            throw new Error("Missing serviceStopId");
        }

        console.log("Company Id:", companyId);
        console.log("Service Stop Id:", serviceStopId);

        // 1. Get Service Stop
        const serviceStopRef = db
            .collection("companies")
            .doc(companyId)
            .collection("serviceStops")
            .doc(serviceStopId);

        const serviceStopDoc = await serviceStopRef.get();

        if (!serviceStopDoc.exists) {
            console.log("Did not Find Service Stop");
            return {
                status: 404,
                error: "Service stop not found"
            };
        }

        const serviceStopData = serviceStopDoc.data();

        // If this service stop belongs to a main company, use that for stopData.
        // Otherwise fall back to companyId.
        const mainCompanyId = serviceStopData.mainCompanyId || companyId;

        console.log("Main Company Id:", mainCompanyId);

        // 2. Get StopData from companies/{mainCompanyId}/stopData
        // where stopData.serviceStopId == serviceStopId

        const stopDataSnapshot = await db
            .collection("companies")
            .doc(mainCompanyId)
            .collection("stopData")
            .where("serviceStopId", "==", serviceStopId)
            .limit(1)
            .get();

        let stopDataDoc = null;
        let stopData = {};

        if (stopDataSnapshot.empty) {
            console.log("Did not Find Stop Data. Continuing with service stop details only.");
        } else {
            stopDataDoc = stopDataSnapshot.docs[0];
            stopData = stopDataDoc.data();

            console.log("Stop Data Doc Id:", stopDataDoc.id);
            console.log("Stop Data:", stopData);
        }

        // 3. Get Company
        const companyRef = db.collection("companies").doc(companyId);
        const companyDoc = await companyRef.get();

        if (!companyDoc.exists) {
            console.log("Company Doc DNE");
            return {
                status: 404,
                error: "Company not found"
            };
        }

        const companyData = companyDoc.data();
        const companyName = companyData.name || serviceStopData.companyName || "Your Pool Company";

        console.log("Company data:", companyData);

        // 4. Check company email config
        const emailConfigRef = db
            .collection("companies")
            .doc(companyId)
            .collection("settings")
            .doc("emailConfiguration");

        const emailConfigDoc = await emailConfigRef.get();

        if (!emailConfigDoc.exists) {
            console.log("Company Email Config DNE");
            return {
                status: 404,
                error: "Company email configuration not found"
            };
        }

        const emailConfigData = emailConfigDoc.data();
        const blocked = getCompanyCustomerEmailBlock(emailConfigData);
        if (blocked) return emailConfigData.emailIsOn === true
            ? { status: 412, error: blocked }
            : { status: 200, account: blocked };
        const categoryEmailSetting = resolveServiceStopCategoryEmailSetting({
            emailConfigData,
            serviceStopData,
            companyName,
        });

        if (!categoryEmailSetting.sendEmailOnFinish) {
            console.log("Email Not Turned on for Service Stop Category", categoryEmailSetting.category);
            return {
                status: 200,
                account: "Category email is turned off",
                category: categoryEmailSetting.category
            };
        }

        // 5. Check customer email config
        const customerIdForPreferences = serviceStopData.customerId || stopData.customerId || "";
        if (!customerIdForPreferences) {
            return { status: 400, error: "Service stop is missing a customer id" };
        }
        const customerEmailConfigSnapshot = await db
            .collection("companies")
            .doc(companyId)
            .collection("settings")
            .doc("emailConfiguration")
            .collection("customerConfiguration")
            .where("customerId", "==", customerIdForPreferences)
            .get();

        const customerEmailConfigs = customerEmailConfigSnapshot.docs.map(doc => doc.data() || {});
        const customerEmailConfigData = customerEmailConfigs[0] || {};
        // No saved choice means on, including before the customer-create trigger runs.
        // An explicit off in a legacy duplicate must still be respected.
        if (customerEmailConfigs.some(config => config.emailIsOn === false)) {
            console.log("Email Not Turned on for Customer");
            return {
                status: 200,
                account: "Customer email is turned off"
            };
        }

        const customerEmail = (
            serviceStopData.email ||
            serviceStopData.customerEmail ||
            stopData.email ||
            stopData.customerEmail ||
            customerEmailConfigData.email ||
            await getCompanyCustomerEmail({
                companyId,
                customerId: serviceStopData.customerId || stopData.customerId || "",
            })
        );
        const customerForPreferences = customerIdForPreferences ? await db.collection('companies').doc(companyId).collection('customers').doc(customerIdForPreferences).get() : null;
        const linkedHomeowners = customerForPreferences?.data()?.linkedCustomerIds || [];
        if (linkedHomeowners.length) {
            const profiles = await Promise.all(linkedHomeowners.map(uid => db.collection('users').doc(uid).get()));
            if (profiles.some(profile => profile.data()?.settings?.emailNotifications === false)) return { status: 200, account: 'Homeowner service update emails are turned off' };
        }
        const serviceReportBaseUrl = payload.serviceReportBaseUrl || process.env.SERVICE_REPORT_BASE_URL || process.env.APP_BASE_URL || "";
        const serviceReportUrl = buildUrl(serviceReportBaseUrl, `/serviceStop/detail/${linkedId('hoss', companyId, serviceStopId)}`);
        const customerAccess = await buildCustomerAccessTemplateData({
            companyId,
            customerId: serviceStopData.customerId || stopData.customerId || "",
            email: customerEmail,
            record: {
                ...serviceStopData,
                ...stopData,
                customerId: serviceStopData.customerId || stopData.customerId || "",
            },
            actionUrl: serviceReportUrl,
            baseUrl: serviceReportBaseUrl,
        });
        const emailDelivery = await resolveEmailDeliveryRecipient(customerEmail);

        // Helpers
        const formatDate = (value) => {
            if (!value) return "";

            const date =
                typeof value.toDate === "function"
                    ? value.toDate()
                    : new Date(value);

            return date.toLocaleDateString("en-US", {
                month: "numeric",
                day: "numeric",
                year: "numeric",
                timeZone: "America/Los_Angeles"
            });
        };

        const formatTime = (value) => {
            if (!value) return "";

            const date =
                typeof value.toDate === "function"
                    ? value.toDate()
                    : new Date(value);

            return date.toLocaleTimeString("en-US", {
                hour: "numeric",
                minute: "2-digit",
                timeZone: "America/Los_Angeles"
            });
        };

        const normalizePhotoUrls = (photoUrls) => {
            if (!Array.isArray(photoUrls)) return [];

            const normalized = [];
            const seenUrls = new Set();
            for (const photo of photoUrls) {
                const candidates = typeof photo === "string" ? [photo] : [
                    photo?.imageUrl, photo?.imageURL, photo?.url, photo?.downloadURL, photo?.photoUrl
                ];
                const imageUrl = candidates
                    .map((value) => typeof value === "string" ? value.trim() : "")
                    .find((value) => /^https:\/\/[^\s]+$/i.test(value) && URL.canParse(value));
                if (!imageUrl || seenUrls.has(imageUrl)) continue;

                seenUrls.add(imageUrl);
                const description = typeof photo?.description === "string" ? photo.description.trim() : "";
                // Both mobile apps use the upload filename when there is no customer-facing caption.
                const isUploadFilename = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\.jpe?g$/i.test(description);
                normalized.push({
                    id: photo?.id || "",
                    description: isUploadFilename ? "" : description,
                    imageUrl,
                    ...(normalized.length ? { additionalPhotoNumber: normalized.length + 1 } : {})
                });
            }
            return normalized;
        };

        const hasReportValue = (value) => typeof value === "string" ? value.trim() !== "" : Number.isFinite(value);

        const normalizeReadings = (readings) => {
            if (!Array.isArray(readings)) return [];

            return readings.filter((reading) => hasReportValue(reading?.amount)).map((reading) => ({
                id: reading.id || "",
                templateId: reading.templateId || "",
                universalTemplateId: reading.universalTemplateId || "",
                dosageType: reading.dosageType || "",
                name: reading.name || "",
                amount: reading.amount,
                UOM: reading.UOM || "",
                bodyOfWaterId: reading.bodyOfWaterId || ""
            }));
        };

        const normalizeDosages = (dosages) => {
            if (!Array.isArray(dosages)) return [];

            return dosages.filter((dosage) => hasReportValue(dosage?.amount)).map((dosage) => ({
                id: dosage.id || "",
                templateId: dosage.templateId || "",
                universalTemplateId: dosage.universalTemplateId || "",
                name: dosage.name || "",
                amount: dosage.amount,
                UOM: dosage.UOM || "",
                rate: dosage.rate || "",
                linkedItem: dosage.linkedItem || "",
                bodyOfWaterId: dosage.bodyOfWaterId || ""
            }));
        };

        const normalizeEquipmentMeasurements = (equipmentMeasurements) => {
            if (!Array.isArray(equipmentMeasurements)) return [];

            return equipmentMeasurements.filter((measurement) => [
                measurement?.status, measurement?.poundForcePerSquareInch, measurement?.revolutionsPerMinute
            ].some(hasReportValue)).map((measurement) => ({
                id: measurement.id || "",
                equipmentId: measurement.equipmentId || "",
                date: formatDate(measurement.date),
                status: measurement.status || "",
                poundForcePerSquareInch:
                    hasReportValue(measurement.poundForcePerSquareInch) ? String(measurement.poundForcePerSquareInch) : "",
                revolutionsPerMinute:
                    hasReportValue(measurement.revolutionsPerMinute) ? String(measurement.revolutionsPerMinute) : ""
            }));
        };

        const attachedPhotos = normalizePhotoUrls(serviceStopData.photoUrls);
        const photoUrls = attachedPhotos.length ? attachedPhotos : normalizePhotoUrls(serviceStopData.photos);
        if (categoryEmailSetting.requirePhotoOnFinish && photoUrls.length === 0) {
            console.log("Photo Required For Service Stop Category", categoryEmailSetting.category);
            return {
                status: 400,
                error: "A photo is required before this service stop can be finished.",
                category: categoryEmailSetting.category
            };
        }

        const templateId = categoryEmailSetting.sendGridTemplateId || DEFAULT_SERVICE_STOP_REPORT_TEMPLATE_ID;
        const completedTasksOnly = categoryEmailSetting.category === SERVICE_STOP_CATEGORIES.route
            || categoryEmailSetting.category === SERVICE_STOP_CATEGORIES.serviceAgreementEstimate
            || templateId === DEFAULT_SERVICE_STOP_REPORT_TEMPLATE_ID
            || templateId === DEFAULT_SERVICE_AGREEMENT_TEMPLATE_ID;
        const taskSnapshot = await serviceStopRef.collection("tasks").get();
        const tasks = taskSnapshot.docs.map(publicServiceStopTask)
            .filter((task) => task.name && (!completedTasksOnly || task.completed))
            .map(({ name, status, completed }) => ({ name, status: completed ? "Completed" : status || "Not recorded" }));

        const emailStopData = {
            id: stopData.id || serviceStopId,
            date: formatDate(stopData.date),
            serviceStopId: stopData.serviceStopId || serviceStopId,
            tasks,
            ...(completedTasksOnly ? { completedTasks: tasks } : {}),
            readings: normalizeReadings(stopData.readings),
            dosages: normalizeDosages(stopData.dosages),
            observation: Array.isArray(stopData.observation)
                ? stopData.observation.map((note) => typeof note === "string" ? note.trim() : "").filter(Boolean)
                : [],
            bodyOfWaterId: stopData.bodyOfWaterId || "",
            customerId: stopData.customerId || serviceStopData.customerId || "",
            serviceLocationId: stopData.serviceLocationId || serviceStopData.serviceLocationId || "",
            userId: stopData.userId || serviceStopData.techId || "",
            equipmentMeasurements: normalizeEquipmentMeasurements(stopData.equipmentMeasurements)
        };

        // 6. Build SendGrid Message
        const headers = resolveCompanyEmailHeaders({ companyId, company: companyData, settings: emailConfigData });
        const serviceReportTemplateData = addDeliveryModeTemplateData({
            subject: categoryEmailSetting.emailSubject || `${companyName} Service Stop Recap`,
            preHeader: categoryEmailSetting.emailBody || "Your service stop recap is ready.",

            customer: serviceStopData.customerName || "",
            customerId: serviceStopData.customerId || "",

            technician: serviceStopData.tech || "",
            technicianId: serviceStopData.techId || "",

            companyName: companyName,
            companyPhone: companyData.phoneNumber || companyData.phone || "",
            companyEmail: headers.replyTo,
            supportUrl: process.env.SUPPORT_URL || "https://dripdrop-poolapp.com/contact",
            contactUrl: `mailto:${headers.replyTo}`,
            legalUrl: process.env.LEGAL_URL || "https://dripdrop-poolapp.com/termsOfService",
            serviceStopCategory: categoryEmailSetting.category,
            category: categoryEmailSetting.category,
            emailSubject: categoryEmailSetting.emailSubject || "",
            emailBody: categoryEmailSetting.emailBody || "",
            emailFooter: categoryEmailSetting.emailFooter || "",
            categoryMessage: categoryEmailSetting.emailBody || "",
            ...customerAccess,

            stopData: emailStopData,

            address01: serviceStopData.address?.streetAddress || "",
            address02: serviceStopData.address?.address02 || "",
            city: serviceStopData.address?.city || "",
            state: serviceStopData.address?.state || "",
            zip: serviceStopData.address?.zip || "",

            serviceTime: formatTime(serviceStopData.endTime || serviceStopData.startTime || serviceStopData.serviceDate),
            serviceDate: formatDate(serviceStopData.serviceDate),

            photoUrls
        }, emailDelivery);
        const msg = {

            to: emailDelivery.actualTo,
            ...headers,
            templateId,
            dynamicTemplateData: serviceReportTemplateData
        };

        await sgMail.send(msg);

        console.log("Successfully Sent Service Stop Email");

        return {
            status: 200,
            account: "Successfully Sent",
            category: categoryEmailSetting.category,
            customerActionUrl: customerAccess.customerActionUrl,
            claimAccountUrl: customerAccess.claimAccountUrl,
            to: emailDelivery.actualTo,
            intendedTo: emailDelivery.intendedTo,
            testMode: emailDelivery.testMode,
            realEmailsFeatureFlagId: emailDelivery.realEmailsFeatureFlagId,
            realEmailsEnabled: emailDelivery.realEmailsEnabled
        };
    } catch (error) {
        console.log("Failed To Send Service Stop Email");
        console.error(error);

        return {
            status: error.code || 500,
            error: error.response?.body || error.message
        };
    }
};

exports.sendServiceReportOnFinishCore = sendServiceReportOnFinishCore;

exports.sendServiceReportOnFinish = functions.https.onCall(
    recurringReportAccess.wrap("report", (payload) => sendServiceReportOnFinishCore(payload))
);
exports.sendJobEstimateEmail = legacyCallable(async (data, context) => {

    console.log('Send Job Estiamte Email')

    try {
        const payload = getCallableData(data);
        let companyId = payload.companyId;
        const mainCompanyId = payload.mainCompanyId || payload.companyId;
        const serviceStopId = payload.serviceStopId;

        if (!companyId) {
            throw new Error("Missing companyId");
        }

        if (!serviceStopId) {
            throw new Error("Missing serviceStopId");
        }

        //Get Service Stop
        const ssRef = db.collection("companies").doc(mainCompanyId).collection("serviceStops").doc(serviceStopId);
        const ssdoc = await ssRef.get();

        if (!ssdoc.exists) {
            return {
                status: 404,
                error: "Service stop not found"
            };
        }

        const serviceStopData = ssdoc.data();
        const contractedCompanyId = serviceStopData.otherCompany && serviceStopData.contractedCompanyId;
        companyId = contractedCompanyId || companyId;

        const companyRef = db.collection("companies").doc(companyId);
        const companyDoc = await companyRef.get();

        if (!companyDoc.exists) {
            return {
                status: 404,
                error: "Company not found"
            };
        }

        const companyData = companyDoc.data();
        const companyName = companyData.name || companyData.companyName || serviceStopData.companyName || "Your Pool Company";
        const emailConfigDoc = await companyRef.collection("settings").doc("emailConfiguration").get();
        const emailConfig = emailConfigDoc.data() || {};
        const blocked = getCompanyCustomerEmailBlock(emailConfig);
        if (blocked) return emailConfig.emailIsOn === true
            ? { status: 412, error: blocked }
            : { status: 200, account: blocked };
        const companyOwnsEstimate = companyId === (contractedCompanyId || mainCompanyId);
        const canSendFromCompany = companyOwnsEstimate && context.auth?.uid && await userHasAnyCompanyPermission(context.auth.uid, companyId, [
            FINANCE_PERMISSION_ID,
            SEND_SERVICE_AGREEMENTS_PERMISSION_ID, FIELD_SERVICE_AGREEMENT_WORKFLOW_PERMISSION_ID,
        ]);
        const headers = resolveCompanyEmailHeaders({
            companyId, company: companyData, settings: emailConfig, usePlatformFrom: !canSendFromCompany,
        });
        const customerEmail = (
            serviceStopData.email ||
            serviceStopData.customerEmail ||
            await getCompanyCustomerEmail({
                companyId,
                customerId: serviceStopData.customerId || "",
            })
        );
        const estimateBaseUrl = payload.estimateBaseUrl || process.env.JOB_ESTIMATE_BASE_URL || process.env.APP_BASE_URL || "";
        const estimateUrl = buildUrl(estimateBaseUrl, `/serviceStop/detail/${serviceStopId}`);
        const customerAccess = await buildCustomerAccessTemplateData({
            companyId,
            customerId: serviceStopData.customerId || "",
            email: customerEmail,
            record: serviceStopData,
            actionUrl: estimateUrl,
            baseUrl: estimateBaseUrl,
        });
        const emailDelivery = await resolveEmailDeliveryRecipient(customerEmail);
        const templateData = addDeliveryModeTemplateData({
            subject: `${companyName} Job Estimate Recap`,
            preHeader: "Your estimate visit recap is ready.",
            customer: serviceStopData.customerName,
            customerId: serviceStopData.customerId,
            ...customerAccess,
            technician: serviceStopData.tech,
            technicianId: serviceStopData.techId,
            stopData: {},
            companyName: companyName,
            address01: serviceStopData.address?.streetAddress || "",
            city: serviceStopData.address?.city || "",
            state: serviceStopData.address?.state || "",
            zip: serviceStopData.address?.zip || "",
            serviceTime: formatTime(serviceStopData.endTime || serviceStopData.serviceDate),
            serviceDate: formatDate(serviceStopData.serviceDate),
            photoUrls: []
        }, emailDelivery);
        const msg = {
            to: emailDelivery.actualTo,
            ...headers,
            templateId: 'd-566087cd96864db0a07167e8a080cc12',
            dynamicTemplateData: templateData
        };

        await sgMail.send(msg);

        return {
            status: 200,
            account: "Successfully Sent",
            customerActionUrl: customerAccess.customerActionUrl,
            claimAccountUrl: customerAccess.claimAccountUrl,
            to: emailDelivery.actualTo,
            intendedTo: emailDelivery.intendedTo,
            testMode: emailDelivery.testMode
        };
    } catch (error) {
        console.error(
            "An error occurred when calling the Create New Recurring Service Stop API",
            error
        );
        return {
            status: 500,
            error: error.message
        };
    }
});

exports.sendInvoiceEmail = legacyCallable(async (data, context) => {
    const callableAuth = await getCallableAuth(data, context, 'Sign in to send an invoice.');

    console.log('Send Service Report On Finish')

    try {
        const payload = getCallableData(data);
        const invoiceId = payload.invoiceId;

        if (!invoiceId) {
            throw new Error("Missing invoiceId");
        }

        //Get Invoice
        const invoiceRef = db.collection("invoices").doc(invoiceId);
        const invoiceDoc = await invoiceRef.get();

        if (!invoiceDoc.exists) {
            return {
                status: 404,
                error: "Invoice not found"
            };
        }

        const invoiceData = invoiceDoc.data();
        const receiverCompanyId = invoiceData.receiverId;
        const senderCompanyId = invoiceData.senderId || receiverCompanyId;
        if (!(await userHasCompanyAccess(callableAuth.uid, senderCompanyId))) {
            throw new HttpsError('permission-denied', 'Manage Customer Billing permission is required.');
        }
        const receiverDoc = await db.collection("companies").doc(receiverCompanyId).get();

        if (!receiverDoc.exists) {
            return {
                status: 404,
                error: "Receiver company not found"
            };
        }

        const senderRef = db.collection("companies").doc(senderCompanyId);
        const sender = senderCompanyId === receiverCompanyId ? receiverDoc : await senderRef.get();
        const settings = await senderRef.collection("settings").doc("emailConfiguration").get();
        const blocked = getCompanyCustomerEmailBlock(settings.data());
        if (blocked) throw new HttpsError("failed-precondition", blocked);
        const headers = resolveCompanyEmailHeaders({ companyId: senderCompanyId, company: sender.data(), settings: settings.data() });
        const companyName = sender.data()?.name || sender.data()?.companyName || invoiceData.senderName || "Your Pool Company";
        const intendedEmail = invoiceData.email || invoiceData.receiverEmail || getCompanyContactEmail(receiverDoc.data());
        const emailDelivery = await resolveEmailDeliveryRecipient(intendedEmail);
        const lineItems = Array.isArray(invoiceData.lineItems) ? invoiceData.lineItems : [];
        const pushLineItems = lineItems.map((lineItem) => ({
            id: lineItem.id,
            description: lineItem.description,
            induvidualCost: ((Number(lineItem.induvidualCost) || 0) / 100).toFixed(2),
            itemId: lineItem.itemId,
            total: ((Number(lineItem.total) || 0) / 100).toFixed(2),
            quantity: Number(lineItem.induvidualCost)
                ? ((Number(lineItem.total) || 0) / Number(lineItem.induvidualCost))
                : 0
        }));
        const templateData = addDeliveryModeTemplateData({
            subject: companyName + " Invoice " + invoiceData.internalIdenifier + " for $" + ((Number(invoiceData.total) || 0) / 100).toFixed(2),
            invoiceId: invoiceData.internalIdenifier,
            preHeader: "Pre-header",
            receiverCompany: invoiceData.receiverName,
            receiverCompanyId: invoiceData.receiverId,
            senderCompany: invoiceData.senderName,
            senderCompanyId: invoiceData.senderId,
            terms: invoiceData.terms,
            total: ((Number(invoiceData.total) || 0) / 100).toFixed(2),
            lineItems: pushLineItems,
        }, emailDelivery);
        const msg = {
            to: emailDelivery.actualTo,
            ...headers,
            templateId: 'd-16d13e4c5d7e4c6f91667c76a3513c41',
            dynamicTemplateData: templateData
        };

        await sgMail.send(msg);

        return {
            status: 200,
            account: "Successfully Sent",
            to: emailDelivery.actualTo,
            intendedTo: emailDelivery.intendedTo,
            testMode: emailDelivery.testMode
        };
    } catch (error) {
        if (error instanceof HttpsError) throw error;
        console.error(
            "An error occurred when calling the Create New Recurring Service Stop API",
            error
        );
        return {
            status: 500,
            error: error.message
        };
    }
});

exports.sendPaymentConfirmationEmail = legacyCallable(async (data, context) => {
    const callableAuth = await getCallableAuth(data, context, 'Sign in to send a payment confirmation.');

    console.log('Send Service Report On Finish')

    try {
        const payload = getCallableData(data);
        const invoiceId = payload.invoiceId;

        if (!invoiceId) {
            throw new Error("Missing invoiceId");
        }

        //Get Service Stop
        const invoiceRef = db.collection("invoices").doc(invoiceId);
        const invoiceDoc = await invoiceRef.get();

        if (!invoiceDoc.exists) {
            return {
                status: 404,
                error: "Invoice not found"
            };
        }

        const invoiceData = invoiceDoc.data();
        const receiverCompanyId = invoiceData.receivedData || invoiceData.receiverId;

        if (!receiverCompanyId) {
            throw new Error("Invoice is missing receiver company id");
        }
        if (!(await userHasCompanyAccess(callableAuth.uid, receiverCompanyId))) {
            throw new HttpsError('permission-denied', 'Manage Customer Billing permission is required.');
        }

        const companyRef = db.collection("companies").doc(receiverCompanyId);
        const companyDoc = await companyRef.get();

        if (!companyDoc.exists) {
            return {
                status: 404,
                error: "Receiver company not found"
            };
        }

        const companyData = companyDoc.data();
        const companyName = companyData.name || companyData.companyName || invoiceData.receiverName || "Your Pool Company";
        const senderCompanyId = invoiceData.senderId || receiverCompanyId;
        const senderRef = db.collection("companies").doc(senderCompanyId);
        const [sender, settings] = await Promise.all([
            senderCompanyId === receiverCompanyId ? companyDoc : senderRef.get(),
            senderRef.collection("settings").doc("emailConfiguration").get(),
        ]);
        const blocked = getCompanyCustomerEmailBlock(settings.data());
        if (blocked) throw new HttpsError("failed-precondition", blocked);
        const canSendFromCompany = senderCompanyId === receiverCompanyId || await userHasCompanyAccess(callableAuth.uid, senderCompanyId);
        const headers = resolveCompanyEmailHeaders({
            companyId: senderCompanyId, company: sender.data(), settings: settings.data(), usePlatformFrom: !canSendFromCompany,
        });
        const intendedEmail = invoiceData.email || invoiceData.receiverEmail || getCompanyContactEmail(companyData);
        const emailDelivery = await resolveEmailDeliveryRecipient(intendedEmail);
        const lineItems = Array.isArray(invoiceData.lineItems) ? invoiceData.lineItems : [];
        const pushLineItems = lineItems.map((lineItem) => ({
            id: lineItem.id,
            description: lineItem.description,
            induvidualCost: ((Number(lineItem.induvidualCost) || 0) / 100).toFixed(2),
            itemId: lineItem.itemId,
            total: ((Number(lineItem.total) || 0) / 100).toFixed(2),
            quantity: Number(lineItem.induvidualCost)
                ? ((Number(lineItem.total) || 0) / Number(lineItem.induvidualCost))
                : 0
        }));
        const templateData = addDeliveryModeTemplateData({
            subject: companyName + " Invoice " + invoiceData.internalIdenifier + " for " + ((Number(invoiceData.total) || 0) / 100).toFixed(2),
            invoiceId: invoiceData.internalIdenifier,
            preHeader: "Pre-header",
            receiverCompany: invoiceData.receiverName,
            receiverCompanyId: invoiceData.receiverId,
            senderCompany: invoiceData.senderName,
            senderCompanyId: invoiceData.senderId,
            terms: invoiceData.terms,
            total: ((Number(invoiceData.total) || 0) / 100).toFixed(2),
            lineItems: pushLineItems,
        }, emailDelivery);
        const msg = {
            to: emailDelivery.actualTo,
            ...headers,
            templateId: 'd-6f7f138176c747be80aabd671e67577a',
            dynamicTemplateData: templateData
        };

        await sgMail.send(msg);

        return {
            status: 200,
            account: "Successfully Sent",
            to: emailDelivery.actualTo,
            intendedTo: emailDelivery.intendedTo,
            testMode: emailDelivery.testMode
        };
    } catch (error) {
        if (error instanceof HttpsError) throw error;
        console.error(
            "An error occurred when calling the Create New Recurring Service Stop API",
            error
        );
        return {
            status: 500,
            error: error.message
        };
    }
});
