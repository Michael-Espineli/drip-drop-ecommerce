const { test } = require("node:test");
const assert = require("node:assert/strict");
const { MemoryFirestore } = require("./testSupport/memoryFirestore");
const { createCompanyEmailVerification } = require("./companyEmailVerification");
const { getCompanyCustomerEmailBlock, resolveCompanyEmailHeaders } = require("./emailDelivery");

const settings = "companies/company/settings/emailConfiguration";
const call = (data, uid = "owner", companyId = "company") => ({ auth: { uid }, data: { companyId, ...data } });

function fixture({ config, resolveDelivery, verifySender = async () => true } = {}) {
  const db = new MemoryFirestore({
    "companies/company": { ownerId: "owner" },
    "companies/other": { ownerId: "owner" },
    "users/viewer/userAccess/company": { roleId: "viewer" },
    "companies/company/roles/viewer": { permissionIdList: ["830"] },
    ...(config && { [settings]: config }),
  });
  const messages = [];
  let time = 1_000_000;
  const verify = createCompanyEmailVerification({
    db, verifySender, now: () => time, secret: "test key", resolveDelivery: resolveDelivery || (email => ({ actualTo: email })),
    send: async message => { messages.push(message); },
  });
  const request = async email => {
    const result = await verify(call({ action: "request", email }));
    const code = messages.at(-1).text.match(/\b\d{6}\b/)[0];
    return { action: "confirm", challengeId: result.challengeId, code };
  };
  return { db, messages, verify, request, advance: minutes => { time += 60_000 * minutes; } };
}

test("first verification proves the exact inbox, clears the challenge, and leaves legacy sending off", async () => {
  const f = fixture({ config: { emailIsOn: true, replyToEmail: "old@example.test", emailBody: "Keep me" } });
  const confirm = await f.request(" Office@example.test ");
  assert.equal(f.messages[0].to, "Office@example.test");
  assert.ok(getCompanyCustomerEmailBlock(f.db.records.get(settings)));
  assert.deepEqual(await f.verify(call(confirm)), { verifiedReplyToEmail: "Office@example.test", emailIsOn: false });
  assert.equal(f.db.records.get(settings).emailBody, "Keep me");
  assert.equal(f.db.records.get(settings).replyToEmail, "Office@example.test");
  assert.equal(f.db.records.has("companyEmailVerifications/company"), false);
  await assert.rejects(f.verify(call(confirm)), { code: "failed-precondition" });
});

test("a replacement keeps the previous verified inbox active until the new one is proven", async () => {
  const f = fixture({ config: { emailIsOn: true, replyToEmail: "old@example.test", verifiedReplyToEmail: "old@example.test", sendGridVerifiedEmail: "old@example.test" } });
  const confirm = await f.request("new@example.test");
  const current = f.db.records.get(settings);
  assert.equal(getCompanyCustomerEmailBlock(current), "");
  assert.equal(resolveCompanyEmailHeaders({ settings: current }).replyTo, "old@example.test");
  const results = await Promise.allSettled([f.verify(call(confirm)), f.verify(call(confirm))]);
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(f.db.records.get(settings).emailIsOn, true);
  assert.equal(resolveCompanyEmailHeaders({ settings: f.db.records.get(settings) }).replyTo, "new@example.test");
});

test("canceling a replacement invalidates its code and keeps the verified sender and sending state", async () => {
  const inbox = "old@example.test";
  const config = { emailIsOn: true, replyToEmail: inbox, verifiedReplyToEmail: inbox, sendGridVerifiedEmail: inbox };
  const f = fixture({ config });
  const confirm = await f.request("new@example.test");
  assert.deepEqual(await f.verify(call({ action: "cancel", challengeId: confirm.challengeId })), { canceled: true });
  await assert.rejects(f.verify(call(confirm)), { code: "failed-precondition" });
  assert.deepEqual(f.db.records.get(settings), config);
});

test("a code cannot verify another company or be guessed after repeated failures", async () => {
  const f = fixture();
  const confirm = await f.request("office@example.test");
  await assert.rejects(f.verify(call(confirm, "owner", "other")), { code: "failed-precondition" });
  await assert.rejects(f.verify(call(confirm, "viewer")), { code: "permission-denied" });
  const wrong = { ...confirm, code: confirm.code === "000000" ? "111111" : "000000" };
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await assert.rejects(f.verify(call(wrong)), { code: "invalid-argument" });
  }
  await assert.rejects(f.verify(call(confirm)), { code: "failed-precondition" });
  assert.equal(f.db.records.has(settings), false);
});

test("requests require edit access, resist resend spam, expire, and never verify a redirected inbox", async () => {
  const f = fixture();
  const request = { action: "request", email: "office@example.test" };
  await assert.rejects(f.verify({ data: call(request).data }), { code: "unauthenticated" });
  await assert.rejects(f.verify(call(request, "viewer")), { code: "permission-denied" });
  const oldCode = await f.request(request.email);
  await assert.rejects(f.verify(call(request)), { code: "resource-exhausted" });
  f.advance(10);
  await assert.rejects(f.verify(call(oldCode)), { code: "failed-precondition" });
  const replacement = await f.request(request.email);
  await assert.rejects(f.verify(call(oldCode)), { code: "failed-precondition" });
  assert.equal((await f.verify(call(replacement))).verifiedReplyToEmail, request.email);

  const redirected = fixture({ resolveDelivery: () => ({ actualTo: "test@example.test" }) });
  await assert.rejects(redirected.verify(call(request)), { code: "failed-precondition" });
  assert.equal(redirected.messages.length, 0);
  assert.equal(redirected.db.records.has("companyEmailVerifications/company"), false);
});

test("SendGrid approval is required before sending an inbox code and again before activating it", async () => {
  let approved = false;
  const f = fixture({ verifySender: async () => approved });
  const email = "office@example.test";
  assert.deepEqual(await f.verify(call({ action: "request", email, register: true })), { email, sendGridPending: true });
  assert.equal(f.messages.length, 0);
  approved = true;
  f.advance(1);
  const confirm = await f.request(email);
  approved = false;
  await assert.rejects(f.verify(call(confirm)), { code: "failed-precondition" });
  assert.equal(f.db.records.has(settings), false);
  approved = true;
  await f.verify(call(confirm));
  assert.equal(f.db.records.get(settings).sendGridVerifiedEmail, email);
});

test("development shows the exact configured verification inbox to the company editor", async t => {
  const previous = process.env.FORCE_TEST_EMAIL_DELIVERY;
  process.env.FORCE_TEST_EMAIL_DELIVERY = "true";
  t.after(() => {
    if (previous === undefined) delete process.env.FORCE_TEST_EMAIL_DELIVERY;
    else process.env.FORCE_TEST_EMAIL_DELIVERY = previous;
  });
  const f = fixture();
  const { EMAIL_TEST_RECIPIENT } = require("./emailDelivery");
  assert.deepEqual(await f.verify(call({ action: "setup" })), { testInbox: EMAIL_TEST_RECIPIENT });
  await assert.rejects(f.verify(call({ action: "setup" }, "viewer")), { code: "permission-denied" });
  assert.deepEqual(f.messages, []);
});
