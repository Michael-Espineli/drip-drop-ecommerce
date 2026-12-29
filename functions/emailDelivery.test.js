const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const admin = require("firebase-admin");
const { MemoryFirestore } = require("./testSupport/memoryFirestore");
admin.initializeApp({ projectId: "demo-email-delivery" });
const db = new MemoryFirestore({});
admin.firestore().collection = (...args) => db.collection(...args);
const { VARIABLE_AUTOPAY_EMAIL_FLAG_ID, resolveCompanyEmailHeaders, resolveEmailDeliveryRecipient, resolveCompanyEmailDeliveryRecipient } = require("./emailDelivery");
process.env.SEND_GRID_API_KEY = "SG.test.test";
process.env.SEND_GRID_COMPANY_USER_INVITE_TEMPLATE_ID = "test-company-invite";
const sgMail = require("@sendgrid/mail");
const messages = [];
sgMail.send = async message => { messages.push(message); return [{}]; };
const { getPublicServiceAgreement, getServiceAgreementEmailStatus, sendServiceAgreementEmail, sendCompanyUserInviteEmailInternal, sendInvoiceEmail, sendSalesInvoiceEmailForAutomation } = require("./sendGrid/general");
const { createCompanyEmailVerification } = require("./companyEmailVerification");

test("only the company's verified mailbox can override the platform sender", (t) => {
  const senders = process.env.SEND_GRID_COMPANY_FROM_EMAILS;
  const fallback = process.env.SEND_GRID_FROM_EMAIL;
  t.after(() => {
    if (senders === undefined) delete process.env.SEND_GRID_COMPANY_FROM_EMAILS;
    else process.env.SEND_GRID_COMPANY_FROM_EMAILS = senders;
    if (fallback === undefined) delete process.env.SEND_GRID_FROM_EMAIL;
    else process.env.SEND_GRID_FROM_EMAIL = fallback;
  });
  process.env.SEND_GRID_COMPANY_FROM_EMAILS = JSON.stringify({ poolCompany: "service@example.test" });
  process.env.SEND_GRID_FROM_EMAIL = " sender@dripdrop.test ";

  const company = { email: " ", companyEmail: " office@example.test " };
  const settings = { fromEmail: " Service@example.test ", replyToEmail: " billing@example.test " };
  assert.deepEqual(resolveCompanyEmailHeaders({ companyId: "poolCompany", company, settings }), {
    from: "service@example.test", replyTo: "billing@example.test",
  });
  assert.deepEqual(resolveCompanyEmailHeaders({ companyId: "poolCompany", company }), {
    from: "service@example.test", replyTo: "service@example.test",
  });
  assert.deepEqual(resolveCompanyEmailHeaders({ companyId: "poolCompany", usePlatformFrom: true }), {
    from: "sender@dripdrop.test", replyTo: "service@example.test",
  });
  assert.deepEqual(resolveCompanyEmailHeaders({ companyId: "anotherCompany", company, settings: { fromEmail: settings.fromEmail } }), {
    from: "sender@dripdrop.test", replyTo: "office@example.test",
  });
  assert.deepEqual(resolveCompanyEmailHeaders({ companyId: "poolCompany", settings: { fromEmail: "new@example.test", replyToEmail: "malformed" } }), {
    from: "sender@dripdrop.test", replyTo: "new@example.test",
  });
});

test("company invitations always resolve directly without reading the customer flag", async () => {
  const before = db.readLog.length;
  const result = resolveCompanyEmailDeliveryRecipient("  staff@example.test  ");
  assert.equal(result.actualTo, "staff@example.test");
  assert.equal(result.testMode, false);
  assert.equal(result.realEmailsFeatureFlagId, null);
  assert.equal(db.readLog.length, before);
  assert.throws(() => resolveCompanyEmailDeliveryRecipient(" "));
});
test("customer emails default to the internal inbox with a missing or disabled flag", async () => {
  for (const flag of [null, { enabled: false }, { enabled: "true" }]) {
    db.records.clear();
    if (flag) db.set("featureFlags/feature_flag_012", flag);
    const result = await resolveEmailDeliveryRecipient("client@example.test");
    assert.equal(result.actualTo, "mespineli@dripdrop-poolapp.com");
    assert.equal(result.testMode, true);
  }
});
test("customer delivery responds to flag changes without a cached live mode", async () => {
  db.set("featureFlags/feature_flag_012", { enabled: true });
  assert.equal((await resolveEmailDeliveryRecipient("client@example.test")).actualTo, "client@example.test");
  db.set("featureFlags/feature_flag_012", { enabled: false });
  assert.equal((await resolveEmailDeliveryRecipient("client@example.test")).actualTo, "mespineli@dripdrop-poolapp.com");
});
test('the production notice flag delivers itemized opted-in bills and leaves ordinary customer email in test mode', async t => {
  const previous = process.env.GCLOUD_PROJECT;
  process.env.GCLOUD_PROJECT = 'the-pool-app-3e652';
  const firestore = admin.firestore();
  const originalTransaction = firestore.runTransaction;
  firestore.runTransaction = db.runTransaction.bind(db);
  t.after(() => {
    if (previous === undefined) delete process.env.GCLOUD_PROJECT;
    else process.env.GCLOUD_PROJECT = previous;
    firestore.runTransaction = originalTransaction;
    db.records.clear();
  });
  const email = 'billing@pool.test';
  db.set('companies/pool', { name: 'Pool Company' });
  db.set('companies/pool/settings/emailConfiguration', { emailIsOn: true, verifiedReplyToEmail: email, replyToEmail: email, sendGridVerifiedEmail: email });
  db.set('featureFlags/feature_flag_012', { enabled: false });
  db.set(`featureFlags/${VARIABLE_AUTOPAY_EMAIL_FLAG_ID}`, { enabled: true });
  const invoice = { companyId: 'pool', status: 'draft', email: 'customer@example.test', currency: 'usd',
    customerPresentation: 'totalOnly', totalAmountCents: 14000, amountDueCents: 14000,
    lineItems: [{ name: 'Pool service', quantity: 1, totalAmountCents: 12500 }, { name: 'Extra chlorine', quantity: 2, totalAmountCents: 1500 }],
    automationDeliveryKey: 'reservation', chemicalInvoiceReview: { status: 'notifying', collection: 'variable',
      authorizationId: 'seti_opted_in', deliveryKey: 'reservation', chargeAt: new Date('2027-01-12T16:00:00Z'), timeZone: 'America/Los_Angeles' } };
  const task = { companyId: 'pool', invoiceId: 'bill', invoiceBaseUrl: 'https://dripdrop-poolapp.com',
    automationDeliveryKey: 'reservation', chemicalReviewDelivery: true, requireCustomerDelivery: true };
  db.set('salesInvoices/bill', invoice);
  const before = messages.length;
  const notice = await sendSalesInvoiceEmailForAutomation(task);
  assert.equal(notice.testMode, false);
  assert.equal(notice.realEmailsFeatureFlagId, VARIABLE_AUTOPAY_EMAIL_FLAG_ID);
  assert.equal(messages.at(-1).to, 'customer@example.test');
  assert.match(messages.at(-1).text, /January 12, 2027/);
  assert.match(messages.at(-1).text, /Extra chlorine × 2: \$15\.00/);
  assert.equal(messages.length, before + 1);
  assert.equal((await resolveEmailDeliveryRecipient('regular@example.test')).testMode, true);

  db.set('salesInvoices/bill', { ...invoice, customerPresentation: 'itemized',
    chemicalInvoiceReview: { ...invoice.chemicalInvoiceReview, collection: 'manual', authorizationId: '' } });
  await assert.rejects(sendSalesInvoiceEmailForAutomation(task), { code: 'failed-precondition' });
  db.set(`featureFlags/${VARIABLE_AUTOPAY_EMAIL_FLAG_ID}`, { enabled: false });
  db.set('salesInvoices/bill', invoice);
  await assert.rejects(sendSalesInvoiceEmailForAutomation(task), { code: 'failed-precondition' });
  assert.equal(messages.length, before + 1);
});
test("agreement senders and finance readers can check delivery status without reading email settings", async (t) => {
  const previousTestMode = process.env.FORCE_TEST_EMAIL_DELIVERY;
  t.after(() => {
    if (previousTestMode === undefined) delete process.env.FORCE_TEST_EMAIL_DELIVERY;
    else process.env.FORCE_TEST_EMAIL_DELIVERY = previousTestMode;
  });
  delete process.env.FORCE_TEST_EMAIL_DELIVERY;
  const companyId = "agreement-company";
  const settingsPath = `companies/${companyId}/settings/emailConfiguration`;
  const data = { companyId };
  const auth = { uid: "agreement-sender" };
  db.set(`companies/${companyId}`, { ownerId: "agreement-owner" });
  db.set(`companies/${companyId}/roles/sender`, { permissionIdList: ["438"] });
  db.set(`users/${auth.uid}/userAccess/${companyId}`, { active: true, roleId: "sender" });
  const billingReader = { uid: "billing-reader" };
  db.set(`companies/${companyId}/roles/finance`, { permissionIdList: ["400"] });
  db.set(`users/${billingReader.uid}/userAccess/${companyId}`, { active: true, roleId: "finance" });

  await assert.rejects(getServiceAgreementEmailStatus.run({ data }), { code: "unauthenticated" });
  await assert.rejects(getServiceAgreementEmailStatus.run({ data, auth: { uid: "other-company-user" } }), { code: "permission-denied" });
  assert.deepEqual(await getServiceAgreementEmailStatus.run({ data, auth }), {
    enabled: false, senderVerified: false, deliveryMode: "blocked", blockedReason: "Company email is turned off",
  });

  const replyToEmail = "office@example.test";
  db.set(settingsPath, { emailIsOn: true, replyToEmail });
  assert.deepEqual(await getServiceAgreementEmailStatus.run({ data, auth: billingReader }), {
    enabled: false, senderVerified: false, deliveryMode: "blocked",
    blockedReason: "Verify your sender with SendGrid in Email Configuration before sending customer emails.",
  });
  db.set(settingsPath, { emailIsOn: true, replyToEmail, verifiedReplyToEmail: replyToEmail, sendGridVerifiedEmail: replyToEmail });
  db.set("featureFlags/feature_flag_012", { enabled: false });
  assert.deepEqual(await getServiceAgreementEmailStatus.run({ data, auth: billingReader }), {
    enabled: true, senderVerified: true, deliveryMode: "test",
  });
  db.set("featureFlags/feature_flag_012", { enabled: true });
  assert.deepEqual(await getServiceAgreementEmailStatus.run({ data, auth: billingReader }), {
    enabled: true, senderVerified: true, deliveryMode: "customer",
  });
  process.env.FORCE_TEST_EMAIL_DELIVERY = "true";
  assert.deepEqual(await getServiceAgreementEmailStatus.run({ data, auth: billingReader }), {
    enabled: true, senderVerified: true, deliveryMode: "test",
  });
  db.set(settingsPath, { emailIsOn: false, replyToEmail, verifiedReplyToEmail: replyToEmail, sendGridVerifiedEmail: replyToEmail });
  assert.deepEqual(await getServiceAgreementEmailStatus.run({ data, auth }), {
    enabled: false, senderVerified: true, deliveryMode: "blocked", blockedReason: "Company email is turned off",
  });
});

test("agreement sends use the current verified From and Reply-To through a pending sender replacement", async () => {
  const companyId = "test-agreement-delivery";
  const agreementId = "test-agreement";
  const settings = `companies/${companyId}/settings/emailConfiguration`;
  const auth = { uid: "test-agreement-owner" };
  const prior = "current@example.test";
  const replacement = "replacement@example.test";
  db.set(`companies/${companyId}`, { ownerId: auth.uid, name: "Test Pool Company" });
  db.set(`companies/${companyId}/customers/guest`, { firstName: "Test", email: "customer@example.test" });
  db.set(`salesAgreements/${agreementId}`, {
    companyId, customerId: "guest", status: "draft", customerName: "Test Customer", email: "customer@example.test",
    terms: "Test terms", lineItems: [{ name: "Test service", quantity: 1, totalAmountCents: 10000 }],
  });
  db.set("featureFlags/feature_flag_012", { enabled: false });
  let code;
  let now = Date.now();
  const verify = createCompanyEmailVerification({
    db, secret: "test-key", now: () => now, verifySender: async () => true,
    send: async message => { code = message.text.match(/\b\d{6}\b/)[0]; },
    resolveDelivery: email => ({ actualTo: email }),
  });
  const request = data => verify({ auth, data: { companyId, ...data } });
  const sendAgreement = () => sendServiceAgreementEmail.run({ companyId, agreementId }, { auth });
  const first = await request({ action: "request", email: prior });
  await request({ action: "confirm", challengeId: first.challengeId, code });
  db.set(settings, { emailIsOn: true }, { merge: true });
  await sendAgreement();
  assert.equal(messages.at(-1).to, "mespineli@dripdrop-poolapp.com");
  assert.equal(messages.at(-1).from, prior);
  assert.equal(messages.at(-1).replyTo, prior);

  now += 60_000;
  const pending = await request({ action: "request", email: replacement });
  await sendAgreement();
  assert.equal(messages.at(-1).from, prior);
  assert.equal(messages.at(-1).replyTo, prior);
  await request({ action: "confirm", challengeId: pending.challengeId, code });
  await sendAgreement();
  const message = messages.at(-1);
  const headers = require("@sendgrid/helpers").classes.Mail.create(message).toJSON();
  assert.equal(headers.from.email, replacement);
  assert.equal(headers.reply_to.email, replacement);
  assert.equal(headers.personalizations[0].to[0].email, "mespineli@dripdrop-poolapp.com");
  assert.ok(message.dynamicTemplateData.claimAccountUrl);
  assert.equal(message.dynamicTemplateData.primaryCustomerUrl, message.dynamicTemplateData.agreementUrl);
  const review = new URL(message.dynamicTemplateData.primaryCustomerUrl);
  assert.equal(review.pathname, `/customer/service-agreements/${agreementId}`);
  const result = await getPublicServiceAgreement.run({ agreementId, ...Object.fromEntries(review.searchParams) });
  assert.equal(result.agreement.customerName, "Test Customer");
});
test("chemical labels resolve for the linked homeowner and for valid guest links", async () => {
  const agreementId = "chemical-terms-test";
  db.set(`salesAgreements/${agreementId}`, { companyId: "chemical-company", customerUserId: "home", email: "home@example.test", status: "accepted",
    separatelyBilledChemicalIds: ["draft-only"], acceptedSnapshot: { chemicalTerms: {
      separatelyBilledChemicalIds: ["chlorine-alias"], customerPurchasedChemicalIds: ["universal-tablets", "missing-template"],
    } }, emailDelivery: { reviewAccessToken: "review-token" } });
  db.set("companies/chemical-company/settings/dosages/dosages/chlorine", { name: "Liquid chlorine", dosageTemplateId: "chlorine-alias" });
  db.set("universal/settings/dosageTemplates/universal-tablets", { name: "Chlorine tablets" });
  const { chemicalLabels } = await getPublicServiceAgreement.run({ agreementId, chemicalLabelsOnly: true }, { auth: { uid: "home" } });
  assert.deepEqual(chemicalLabels.separatelyBilledChemicalNames, ["Liquid chlorine"]);
  assert.deepEqual(chemicalLabels.customerPurchasedChemicalNames, ["Chlorine tablets"]);
  const { agreement } = await getPublicServiceAgreement.run({ agreementId, accessToken: "review-token", email: "home@example.test" });
  assert.deepEqual(agreement.customerPurchasedChemicalNames, ["Chlorine tablets"]);
  assert.equal(agreement.customerPurchasedChemicalNamesUnavailable, true);
  await assert.rejects(getPublicServiceAgreement.run({ agreementId, chemicalLabelsOnly: true }, { auth: { uid: "other", token: { email_verified: true, email: "home@example.test" } } }), { code: "permission-denied" });
});
test("the company invitation sender delivers live while customer messages remain redirected", async () => {
  db.set("featureFlags/feature_flag_012", { enabled: false });
  const result = await sendCompanyUserInviteEmailInternal({
    invite: { id: "invite", email: "staff@example.test", companyId: "company" },
    companyData: { name: "Test Company" },
  });
  assert.equal(messages.at(-1).to, "staff@example.test");
  assert.equal(messages.at(-1).dynamicTemplateData.deliveryMode, "real");
  assert.equal(result.testMode, false);
  assert.equal((await resolveEmailDeliveryRecipient("client@example.test")).actualTo, "mespineli@dripdrop-poolapp.com");
});

test("legacy invoices keep the billed company's recipient and use the issuing company's reply inbox", async () => {
  db.set("companies/issuer", { ownerId: "issuer-owner", email: "office@issuer.test" });
  db.set("companies/issuer/settings/emailConfiguration", { emailIsOn: true, replyToEmail: "billing@issuer.test", verifiedReplyToEmail: "billing@issuer.test", sendGridVerifiedEmail: "billing@issuer.test" });
  db.set("companies/billed", { ownerId: "billed-owner", email: "office@billed.test" });
  db.set("invoices/legacy", { senderId: "issuer", receiverId: "billed" });
  await assert.rejects(sendInvoiceEmail.run({ invoiceId: "legacy" }, {}), { code: "unauthenticated" });
  await assert.rejects(sendInvoiceEmail.run({ invoiceId: "legacy" }, { auth: { uid: "billed-owner" } }), { code: "permission-denied" });
  const result = await sendInvoiceEmail.run({ invoiceId: "legacy" }, { auth: { uid: "issuer-owner" } });
  assert.equal(result.status, 200);
  assert.equal(result.intendedTo, "office@billed.test");
  assert.equal(messages.at(-1).replyTo, "billing@issuer.test");
});
after(() => admin.app().delete());
test('development override redirects company and customer messages even when live email flags are enabled',async()=>{
 const previous=process.env.FORCE_TEST_EMAIL_DELIVERY;
 process.env.FORCE_TEST_EMAIL_DELIVERY='true';
 try{
  db.set('featureFlags/feature_flag_012',{enabled:true});
  assert.equal((await resolveEmailDeliveryRecipient('client@example.test')).actualTo,'mespineli@dripdrop-poolapp.com');
  const company=resolveCompanyEmailDeliveryRecipient('staff@example.test');assert.equal(company.actualTo,'mespineli@dripdrop-poolapp.com');assert.equal(company.testMode,true);
 }finally{if(previous===undefined)delete process.env.FORCE_TEST_EMAIL_DELIVERY;else process.env.FORCE_TEST_EMAIL_DELIVERY=previous;}
});
