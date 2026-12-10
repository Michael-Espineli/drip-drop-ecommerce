const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const admin = require("firebase-admin");
const { MemoryFirestore } = require("./testSupport/memoryFirestore");
admin.initializeApp({ projectId: "demo-email-delivery" });
const db = new MemoryFirestore({});
admin.firestore().collection = (...args) => db.collection(...args);
const { resolveCompanyEmailHeaders, resolveEmailDeliveryRecipient, resolveCompanyEmailDeliveryRecipient } = require("./emailDelivery");
process.env.SEND_GRID_API_KEY = "SG.test.test";
process.env.SEND_GRID_COMPANY_USER_INVITE_TEMPLATE_ID = "test-company-invite";
const sgMail = require("@sendgrid/mail");
const messages = [];
sgMail.send = async message => { messages.push(message); return [{}]; };
const { sendCompanyUserInviteEmailInternal, sendInvoiceEmail } = require("./sendGrid/general");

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
  db.set("companies/issuer/settings/emailConfiguration", { emailIsOn: true, replyToEmail: "billing@issuer.test", verifiedReplyToEmail: "billing@issuer.test" });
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
