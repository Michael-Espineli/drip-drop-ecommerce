const admin = require("firebase-admin");

const REAL_EMAILS_FEATURE_FLAG_ID = "feature_flag_012";
const VARIABLE_AUTOPAY_EMAIL_FLAG_ID = "variableAutopayNotices";
const EMAIL_TEST_RECIPIENT = process.env.SEND_GRID_TEST_RECIPIENT || "mespineli@dripdrop-poolapp.com";
const DEFAULT_FROM_EMAIL = "info@dripdrop-poolapp.com";

const mailbox = (value) => {
  const email = typeof value === "string" ? value.trim() : "";
  return email.length <= 254 && /^[^\s@<>,;"()]+@[^\s@<>,;"()]+\.[^\s@<>,;"()]+$/.test(email) ? email : "";
};

const getVerifiedCompanyReplyTo = (settings = {}) => {
  const verified = mailbox(settings.verifiedReplyToEmail);
  return verified && settings.replyToEmail === verified && settings.sendGridVerifiedEmail === verified ? verified : "";
};

const getCompanyCustomerEmailBlock = (settings = {}) => {
  if (settings.emailIsOn !== true) return "Company email is turned off";
  if (!getVerifiedCompanyReplyTo(settings)) return "Verify your sender with SendGrid in Email Configuration before sending customer emails.";
  return "";
};

const getCompanyContactEmail = (company = {}) => (
  mailbox(company.email) || mailbox(company.companyEmail) ||
  mailbox(company.billingEmail) || mailbox(company.mainContact?.email)
);

const getVerifiedCompanySender = (companyId) => {
  const setting = process.env.SEND_GRID_COMPANY_FROM_EMAILS;
  if (!companyId || !setting) return "";

  try {
    const senders = JSON.parse(setting);
    if (senders && typeof senders === "object" && !Array.isArray(senders) && Object.hasOwn(senders, companyId)) {
      return mailbox(senders[companyId]);
    }
  } catch {
    console.warn("SEND_GRID_COMPANY_FROM_EMAILS must be a JSON object mapping company IDs to verified senders.");
  }
  return "";
};

const resolveCompanyEmailHeaders = ({ companyId, company = {}, settings = {}, usePlatformFrom = false }) => {
  const platformFrom = mailbox(process.env.SEND_GRID_FROM_EMAIL) || DEFAULT_FROM_EMAIL;
  const configuredFrom = mailbox(settings.fromEmail);
  // The server binds a verified SendGrid mailbox to its company. Editable settings
  // alone cannot authorize a company to send from an address on the shared account.
  const verifiedInbox = getVerifiedCompanyReplyTo(settings);
  const legacySender = getVerifiedCompanySender(companyId);
  const legacyFrom = !configuredFrom || configuredFrom.toLowerCase() === legacySender.toLowerCase()
    ? legacySender
    : "";

  return {
    from: usePlatformFrom ? platformFrom : verifiedInbox || legacyFrom || platformFrom,
    replyTo: verifiedInbox || mailbox(settings.replyToEmail) || legacyFrom || getCompanyContactEmail(company) || configuredFrom || platformFrom,
  };
};

const isFeatureFlagEnabled = async (flagId) => {
  const flagDoc = await admin.firestore().collection("featureFlags").doc(flagId).get();

  if (!flagDoc.exists) return false;

  return flagDoc.data()?.enabled === true;
};

const resolveCompanyEmailDeliveryRecipient = (intendedTo) => {
  const recipient = String(intendedTo || "").trim();
  if (!recipient) throw new Error("A company email recipient is required.");
  const forceTest = process.env.FORCE_TEST_EMAIL_DELIVERY === 'true';
  return {
    intendedTo: recipient,
    actualTo: forceTest ? EMAIL_TEST_RECIPIENT : recipient,
    testMode: forceTest,
    realEmailsEnabled: !forceTest,
    realEmailsFeatureFlagId: null,
  };
};

const resolveEmailDeliveryRecipient = async (intendedTo, flagId = REAL_EMAILS_FEATURE_FLAG_ID) => {
  const realEmailsEnabled = process.env.FORCE_TEST_EMAIL_DELIVERY !== 'true' && await isFeatureFlagEnabled(flagId);
  const normalizedIntendedTo = String(intendedTo || "").trim();

  return {
    realEmailsEnabled,
    intendedTo: normalizedIntendedTo,
    actualTo: realEmailsEnabled && normalizedIntendedTo ? normalizedIntendedTo : EMAIL_TEST_RECIPIENT,
    testMode: !realEmailsEnabled || !normalizedIntendedTo,
    realEmailsFeatureFlagId: flagId,
  };
};

const addDeliveryModeTemplateData = (templateData, emailDelivery) => ({
  ...templateData,
  deliveryMode: emailDelivery.testMode ? "test" : "real",
  intendedCustomerEmail: emailDelivery.intendedTo,
  actualRecipientEmail: emailDelivery.actualTo,
});

module.exports = {
  REAL_EMAILS_FEATURE_FLAG_ID,
  VARIABLE_AUTOPAY_EMAIL_FLAG_ID,
  EMAIL_TEST_RECIPIENT,
  mailbox,
  getVerifiedCompanyReplyTo,
  getCompanyCustomerEmailBlock,
  getCompanyContactEmail,
  resolveCompanyEmailHeaders,
  isFeatureFlagEnabled,
  resolveCompanyEmailDeliveryRecipient,
  resolveEmailDeliveryRecipient,
  addDeliveryModeTemplateData,
};
