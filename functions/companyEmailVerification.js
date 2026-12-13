const { createHash, createHmac, randomInt, randomUUID, timingSafeEqual } = require("node:crypto");
const admin = require("firebase-admin");
const { onCall } = require("firebase-functions/v2/https");
const sgMail = require("@sendgrid/mail");
const { companyActor, can, documentId, fail } = require("./companyActor");
const {
  EMAIL_TEST_RECIPIENT, mailbox, getVerifiedCompanyReplyTo, resolveCompanyEmailDeliveryRecipient, resolveCompanyEmailHeaders,
} = require("./emailDelivery");

const MINUTE = 60_000;
const CODE_LIFETIME = 10 * MINUTE;
const MAX_CODE_ATTEMPTS = 5;
const SEND_WINDOW = 60 * MINUTE;
const hash = value => createHash("sha256").update(value).digest("hex");

async function sendGridSenderStatus(apiKey, email, { register = false } = {}) {
  const address = email.toLowerCase();
  const domain = address.split("@").at(-1);
  const call = async (path, options = {}) => {
    const response = await fetch(`https://api.sendgrid.com/v3/${path}`, {
      ...options, headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw Object.assign(new Error("SendGrid sender check failed"), { status: response.status });
    return response.status === 204 ? null : response.json();
  };
  try {
    const domains = await call(`whitelabel/domains?${new URLSearchParams({ domain })}`);
    if (domains.some(record => record.valid === true && record.domain?.toLowerCase() === domain)) return true;
    const { results } = await call("verified_senders");
    const sender = results.find(record => record.from_email?.toLowerCase() === address);
    if (sender?.verified === true) return true;
    if (register && !sender) {
      const created = await call("verified_senders", {
        method: "POST", body: JSON.stringify({ nickname: address.slice(0, 100), from_email: email, reply_to: email }),
      });
      return created.verified === true;
    }
    if (register && sender) await call(`verified_senders/resend/${sender.id}`, { method: "POST" });
    return false;
  } catch (error) {
    console.error("SendGrid sender verification unavailable", { status: error.status });
    if (register && error.status === 400) fail("failed-precondition", "SendGrid could not register this address. Use an inbox on your company domain or contact DripDrop support.");
    fail("unavailable", "Could not check SendGrid verification. Try again shortly.");
  }
}

function createCompanyEmailVerification({ db, send, verifySender, secret, now = Date.now, resolveDelivery = resolveCompanyEmailDeliveryRecipient }) {
  const digest = (companyId, challengeId, code) => createHmac("sha256", secret)
    .update(JSON.stringify(["company-reply-to", companyId, challengeId, code])).digest();

  return async request => {
    const uid = request.auth?.uid;
    if (!uid) fail("unauthenticated", "Sign in to verify your company inbox.");
    const { action, email: requestedEmail, challengeId, code } = request.data || {};
    const companyId = documentId(request.data?.companyId, "Company");
    const company = db.collection("companies").doc(companyId);
    const settings = company.collection("settings").doc("emailConfiguration");
    const challenge = db.collection("companyEmailVerifications").doc(companyId);
    const authorize = async tx => {
      const actor = await companyActor(db, tx, companyId, uid, request.auth.token, { allowPlatformAdmin: false });
      if (!can(actor, "834")) fail("permission-denied", "You need Edit Email Configuration permission to verify the inbox.");
    };

    if (action === "setup") {
      await db.runTransaction(authorize);
      return { testInbox: process.env.FORCE_TEST_EMAIL_DELIVERY === "true" ? EMAIL_TEST_RECIPIENT : "" };
    }

    if (action === "request") {
      const enteredEmail = mailbox(requestedEmail);
      if (!enteredEmail) fail("invalid-argument", "Enter a valid reply-to email address.");
      const delivery = resolveDelivery(enteredEmail);
      // Redirecting the code would let the test inbox verify an address it does not own.
      if (delivery.actualTo.toLowerCase() !== enteredEmail.toLowerCase()) {
        fail("failed-precondition", "Development can only verify its configured test inbox. Reload Email Configuration to use that address.");
      }
      const email = delivery.actualTo;
      const id = randomUUID();
      const nextCode = String(randomInt(1_000_000)).padStart(6, "0");
      const codeHash = digest(companyId, id, nextCode).toString("hex");
      const limits = db.collection("companyEmailVerificationLimits");
      const limitRefs = [
        { ref: limits.doc(hash(`company:${companyId}`)), max: 5 },
        { ref: limits.doc(hash(`mailbox:${email.toLowerCase()}`)), max: 5 },
        { ref: limits.doc(hash(`user:${uid}`)), max: 10 },
      ];
      await db.runTransaction(async tx => {
        await authorize(tx);
        const time = now();
        const snapshots = await Promise.all(limitRefs.map(({ ref }) => tx.get(ref)));
        const rates = snapshots.map((snapshot, index) => {
          const saved = snapshot.data() || {};
          const sameWindow = time - saved.windowStartedAt < SEND_WINDOW;
          if (time - saved.lastRequestedAt < MINUTE || (sameWindow && saved.count >= limitRefs[index].max)) {
            fail("resource-exhausted", "Please wait before requesting another verification code.");
          }
          return {
            windowStartedAt: sameWindow ? saved.windowStartedAt : time,
            count: sameWindow ? saved.count + 1 : 1,
            lastRequestedAt: time,
            expiresAt: new Date(time + SEND_WINDOW),
          };
        });
        limitRefs.forEach(({ ref }, index) => tx.set(ref, rates[index]));
      });
      const senderVerified = await verifySender(email, { register: request.data?.register === true });
      if (!senderVerified) return { email, sendGridPending: true };
      await db.runTransaction(async tx => {
        await authorize(tx);
        tx.set(challenge, { id, uid, email, codeHash, attempts: 0, expiresAt: new Date(now() + CODE_LIFETIME) });
      });
      try {
        await send({
          to: email,
          from: resolveCompanyEmailHeaders({}).from,
          subject: "Verify your DripDrop company reply-to inbox",
          text: `Enter this code in DripDrop Email Configuration to verify your company inbox: ${nextCode}\n\nThe code expires in 10 minutes. If you did not request it, ignore this email.`,
        });
      } catch (error) {
        console.error("Company inbox verification email failed", { code: error.code || "unknown" });
        fail("unavailable", "Could not send the verification code. Wait a minute and try again.");
      }
      return { challengeId: id, email };
    }

    const validChallenge = typeof challengeId === "string" && /^[\da-f-]{36}$/.test(challengeId);
    if (action === "cancel" && validChallenge) {
      await db.runTransaction(async tx => {
        await authorize(tx);
        const saved = (await tx.get(challenge)).data();
        if (saved?.id === challengeId && saved.uid === uid) tx.delete(challenge);
      });
      return { canceled: true };
    }

    if (action !== "confirm" || !validChallenge ||
        typeof code !== "string" || !/^\d{6}$/.test(code)) {
      fail("invalid-argument", "Enter the six-digit verification code.");
    }
    const checkCode = async (tx, verifiedEmail = "") => {
      await authorize(tx);
      const [pending, config] = await Promise.all([tx.get(challenge), tx.get(settings)]);
      const saved = pending.data();
      const time = now();
      const expiresAt = saved?.expiresAt?.toMillis?.() ?? saved?.expiresAt?.getTime?.();
      if (saved?.id !== challengeId || saved.uid !== uid || !(expiresAt > time) || saved.attempts >= MAX_CODE_ATTEMPTS) {
        return { expired: true };
      }
      if (!timingSafeEqual(Buffer.from(saved.codeHash, "hex"), digest(companyId, challengeId, code))) {
        tx.set(challenge, { attempts: saved.attempts + 1 }, { merge: true });
        return { wrongCode: true };
      }
      if (!verifiedEmail) return { email: saved.email };
      if (verifiedEmail !== saved.email) return { expired: true };
      const current = config.data() || {};
      const emailIsOn = current.emailIsOn === true && Boolean(getVerifiedCompanyReplyTo(current));
      tx.set(settings, {
        ...(!config.exists && { id: companyId, emailBody: "", requirePhoto: false }),
        fromEmail: saved.email, replyToEmail: saved.email, verifiedReplyToEmail: saved.email,
        sendGridVerifiedEmail: saved.email, replyToVerifiedAt: new Date(time), emailIsOn,
      }, { merge: true });
      tx.delete(challenge);
      return { verifiedReplyToEmail: saved.email, emailIsOn };
    };
    let result = await db.runTransaction(checkCode);
    if (result.email) {
      if (!await verifySender(result.email)) fail("failed-precondition", "This address still needs SendGrid verification. Complete the SendGrid email and try again.");
      result = await db.runTransaction(tx => checkCode(tx, result.email));
    }
    if (result.expired) fail("failed-precondition", "This code is no longer active. Request a new code.");
    if (result.wrongCode) fail("invalid-argument", "That code is incorrect.");
    return result;
  };
}

exports.createCompanyEmailVerification = createCompanyEmailVerification;
exports.verifyCompanyReplyToEmail = onCall(async request => {
  const apiKey = process.env.SEND_GRID_API_KEY;
  if (!apiKey?.startsWith("SG.")) fail("failed-precondition", "Company inbox verification is unavailable.");
  return createCompanyEmailVerification({
    db: admin.firestore(), secret: apiKey,
    verifySender: (email, options) => sendGridSenderStatus(apiKey, email, options),
    send: message => { sgMail.setApiKey(apiKey); return sgMail.send(message); },
  })(request);
});
