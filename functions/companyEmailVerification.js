const { createHash, createHmac, randomInt, randomUUID, timingSafeEqual } = require("node:crypto");
const admin = require("firebase-admin");
const { onCall } = require("firebase-functions/v2/https");
const sgMail = require("@sendgrid/mail");
const { companyActor, can, documentId, fail } = require("./companyActor");
const {
  mailbox, getCompanyCustomerEmailBlock, resolveCompanyEmailDeliveryRecipient, resolveCompanyEmailHeaders,
} = require("./emailDelivery");

const MINUTE = 60_000;
const CODE_LIFETIME = 10 * MINUTE;
const MAX_CODE_ATTEMPTS = 5;
const SEND_WINDOW = 60 * MINUTE;
const hash = value => createHash("sha256").update(value).digest("hex");

function createCompanyEmailVerification({ db, send, secret, now = Date.now, resolveDelivery = resolveCompanyEmailDeliveryRecipient }) {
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

    if (action === "request") {
      const email = mailbox(requestedEmail);
      if (!email) fail("invalid-argument", "Enter a valid reply-to email address.");
      const delivery = resolveDelivery(email);
      // Redirecting the code would let the test inbox verify an address it does not own.
      if (delivery.actualTo !== email) fail("failed-precondition", "This environment can only verify the configured test inbox.");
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
        tx.set(challenge, { id, uid, email, codeHash, attempts: 0, expiresAt: new Date(time + CODE_LIFETIME) });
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

    if (action !== "confirm" || typeof challengeId !== "string" || !/^[\da-f-]{36}$/.test(challengeId) ||
        typeof code !== "string" || !/^\d{6}$/.test(code)) {
      fail("invalid-argument", "Enter the six-digit verification code.");
    }
    const result = await db.runTransaction(async tx => {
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
      const emailIsOn = !getCompanyCustomerEmailBlock(config.data());
      tx.set(settings, {
        ...(!config.exists && { id: companyId, emailBody: "", requirePhoto: false }),
        replyToEmail: saved.email, verifiedReplyToEmail: saved.email, replyToVerifiedAt: new Date(time), emailIsOn,
      }, { merge: true });
      tx.delete(challenge);
      return { verifiedReplyToEmail: saved.email, emailIsOn };
    });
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
    send: message => { sgMail.setApiKey(apiKey); return sgMail.send(message); },
  })(request);
});
