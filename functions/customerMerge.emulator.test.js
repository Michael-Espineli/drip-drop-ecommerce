const assert = require("node:assert/strict");
const { test, after } = require("node:test");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const clientApp = require("firebase/app");
const clientStore = require("firebase/firestore");
const { createCustomerMerge } = require("./customerMerge");

const emulator = process.env.FIRESTORE_EMULATOR_HOST;
const projectId = "demo-customer-merge";
const app = emulator && initializeApp({ projectId });
const db = app && getFirestore(app);
const run = db && createCustomerMerge(db);

after(async () => {
  if (app) await require("firebase-admin/app").deleteApp(app);
});

async function seed(records) {
  const batch = db.batch();
  for (const [path, data] of Object.entries(records)) batch.set(db.doc(path), data);
  await batch.commit();
}

function request(companyId, uid = "owner", action = "merge") {
  return run({ auth: { uid, token: {} }, data: { action, companyId, primaryCustomerId: "keep", duplicateCustomerId: "source" } });
}

const denied = (permissionId) => (error) => error.code === "permission-denied" &&
  error.details.permissionSource === "drip-drop" && error.details.permissionId === permissionId;

test("the callable moves protected links and history atomically and retries return the original result", { skip: !emulator }, async () => {
  const companyId = "full-merge";
  const company = `companies/${companyId}`;
  const customer = `${company}/customers`;
  const protectedInvoice = "salesInvoices/full-merge-invoice";
  const relationship = "customerCompanyRelationships/full-merge-relationship";
  const foreignInvoice = "salesInvoices/another-company-invoice";
  const linked = { companyId, customerId: "source", customerName: "Source Customer" };
  await seed({
    [company]: { ownerId: "owner" },
    [`${customer}/keep`]: { id: "keep", firstName: "Kept", lastName: "Customer", billingAddress: null, billingNotes: "First line\nSecond line", tags: ["North"] },
    [`${customer}/source`]: { id: "source", firstName: "Source", lastName: "Customer", linkedHomeownerUserId: "homeowner", email: "source@example.test", tags: ["East"] },
    [`${customer}/source/contacts/contact`]: { id: "contact", name: "Contact" },
    [`${customer}/source/attachments/report`]: { name: "Report", url: "https://example.test/report", description: "" },
    [`${customer}/source/notes/note`]: { ...linked, id: "note", audience: "office", note: "History note" },
    [`${customer}/source/expiredJobs/expired`]: { ...linked, jobId: "expired" },
    [`${company}/serviceLocations/pool`]: { customerId: "source", streetAddress: "Pool address" },
    [`${company}/stopData/reading`]: { customerId: "source", reading: 3 },
    [`${company}/todoItems/customer-link`]: { relatedEntity: { type: "customer", id: "source", label: "Source Customer", extra: true }, scope: "personal" },
    [`${company}/todoItems/job-link`]: { relatedEntity: { type: "job", id: "source" } },
    [protectedInvoice]: { ...linked, totalAmountCents: 2599, customerUserId: "homeowner" },
    [relationship]: { companyId, companyCustomerId: "source", homeownerUserId: "homeowner" },
    [foreignInvoice]: { companyId: "different-company", customerId: "source" },
  });

  const browser = clientApp.initializeApp({ projectId, apiKey: "local-test" }, "browser-owner");
  const webDb = clientStore.getFirestore(browser);
  const [host, port] = emulator.split(":");
  clientStore.connectFirestoreEmulator(webDb, host, Number(port), { mockUserToken: { sub: "owner", user_id: "owner" } });
  try {
    await assert.rejects(clientStore.getDocs(clientStore.query(
      clientStore.collection(webDb, `${company}/todoItems`),
      clientStore.where("relatedEntity.id", "==", "source")
    )), { code: "permission-denied" });
    await assert.rejects(clientStore.updateDoc(clientStore.doc(webDb, protectedInvoice), { customerId: "keep" }),
      { code: "permission-denied" });
  } finally {
    await clientStore.terminate(webDb);
    await clientApp.deleteApp(browser);
  }

  const preview = await request(companyId, "owner", "preview");
  assert.equal(preview.contacts, 1);
  assert.equal(preview.totalReferences, 8);
  assert.equal((await db.doc(protectedInvoice).get()).get("customerId"), "source");
  assert.equal((await db.doc(`${customer}/source`).get()).exists, true);

  const result = await request(companyId);
  assert.deepEqual(result, { ...preview, mergeId: result.mergeId, writeCount: 16 });
  assert.equal((await db.doc(`${customer}/source`).get()).exists, false);
  const keep = (await db.doc(`${customer}/keep`).get()).data();
  assert.deepEqual(keep.tags, ["North", "East"]);
  assert.deepEqual(keep.mergedCustomerIds, ["source"]);
  assert.equal(keep.email, "source@example.test");
  assert.equal(keep.billingNotes, "First line\nSecond line");
  assert.equal(keep.linkedHomeownerUserId, "homeowner");
  const invoice = (await db.doc(protectedInvoice).get()).data();
  assert.equal(invoice.customerId, "keep");
  assert.equal(invoice.customerUserId, "homeowner");
  assert.equal(invoice.totalAmountCents, 2599);
  assert.equal((await db.doc(relationship).get()).get("companyCustomerId"), "keep");
  assert.equal((await db.doc(foreignInvoice).get()).get("customerId"), "source");
  assert.equal((await db.doc(`${company}/todoItems/job-link`).get()).get("relatedEntity.id"), "source");
  assert.deepEqual((await db.doc(`${company}/todoItems/customer-link`).get()).get("relatedEntity"),
    { type: "customer", id: "keep", label: "Kept Customer", extra: true });
  assert.equal((await db.doc(`${customer}/keep/notes/note`).get()).get("audience"), "office");
  assert.equal((await db.doc(`${customer}/keep/notes/note`).get()).get("customerId"), "keep");
  assert.equal((await db.doc(`${customer}/keep/attachments/report`).get()).get("url"), "https://example.test/report");
  assert.equal((await db.doc(`${customer}/source/contacts/contact`).get()).exists, false);
  assert.equal((await db.doc(`${company}/mergedCustomers/source`).get()).get("mergedIntoCustomerId"), "keep");
  assert.deepEqual(await request(companyId), result);
  assert.equal((await db.doc(`${customer}/keep`).get()).get("mergeHistory").length, 1);
});

test("only authorized company roles and customer areas can preview or merge protected records", { skip: !emulator }, async () => {
  const companyId = "role-checks";
  const company = `companies/${companyId}`;
  const invoice = "salesInvoices/role-checks";
  const membership = (uid) => `users/${uid}/userAccess/${companyId}`;
  await seed({
    [company]: { ownerId: "owner" },
    [`${company}/customers/keep`]: { firstName: "Keep", tags: ["North"] },
    [`${company}/customers/source`]: { firstName: "Source", tags: ["East"] },
    [`${company}/roles/editor`]: { permissionIdList: ["10", "14"] },
    [`${company}/roles/merger`]: { permissionIdList: ["10", "14", "16"] },
    [membership("editor")]: { roleId: "editor", status: "Active" },
    [membership("merger")]: { roleId: "merger", status: "Active" },
    [membership("regional")]: { roleId: "merger", status: "Active", customerRegionTags: ["North"] },
    [membership("revoked")]: { roleId: "merger", status: "Revoked" },
    ["featureFlags/feature_flag_014"]: { enabled: true },
    [invoice]: { companyId, customerId: "source" },
  });
  for (const action of ["preview", "merge"]) {
    await assert.rejects(request(companyId, "outsider", action), denied());
    await assert.rejects(request(companyId, "revoked", action), denied());
    await assert.rejects(request(companyId, "editor", action), denied("16"));
    await assert.rejects(request(companyId, "regional", action), denied());
    await assert.rejects(request(companyId, "merger", action), denied("404"));
  }
  assert.equal((await db.doc(invoice).get()).get("customerId"), "source");
  assert.equal((await db.doc(`${company}/customers/source`).get()).exists, true);

  await db.doc(invoice).delete();
  await request(companyId, "merger");
  assert.equal((await db.doc(`${company}/customers/source`).get()).exists, false);
});

test("merging records linked to different homeowner accounts leaves both customers intact", { skip: !emulator }, async () => {
  const companyId = "different-homeowners";
  const company = `companies/${companyId}`;
  await seed({
    [company]: { ownerId: "owner" },
    [`${company}/customers/keep`]: { firstName: "Keep", linkedHomeownerUserId: "homeowner-1" },
    [`${company}/customers/source`]: { firstName: "Source" },
    "customerCompanyRelationships/different-homeowners": { companyId, companyCustomerId: "source", homeownerUserId: "homeowner-2" },
  });
  await assert.rejects(request(companyId), { code: "failed-precondition" });
  assert.equal((await db.doc(`${company}/customers/source`).get()).exists, true);
  assert.equal((await db.doc("customerCompanyRelationships/different-homeowners").get()).get("companyCustomerId"), "source");
});

test("long service histories merge in one transaction, including links beyond the former batch boundary", { skip: !emulator }, async () => {
  const companyId = "long-history";
  const company = `companies/${companyId}`;
  const stops = db.collection(`${company}/serviceStops`);
  await seed({
    [company]: { ownerId: "owner" },
    [`${company}/customers/keep`]: { firstName: "Keep" },
    [`${company}/customers/source`]: { firstName: "Source" },
  });
  for (const offset of [0, 400]) {
    const batch = db.batch();
    for (let id = offset; id < Math.min(offset + 400, 510); id += 1) {
      batch.set(stops.doc(String(id)), { customerId: "source" });
    }
    await batch.commit();
  }
  const result = await request(companyId);
  assert.equal(result.totalReferences, 510);
  assert.equal((await stops.where("customerId", "==", "source").get()).size, 0);
  assert.equal((await stops.where("customerId", "==", "keep").get()).size, 510);
});
