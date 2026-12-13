const assert = require("node:assert/strict");
const { test } = require("node:test");
const admin = require("firebase-admin");
const { MemoryFirestore } = require("./testSupport/memoryFirestore");

admin.initializeApp({ projectId: "demo-company-startup" });
const firestore = admin.firestore();
let memory;
let failAccount;
let failCompanyCommit;
let stripeCalls;

const createStripeRecord = (type) => async (_, { idempotencyKey }) => {
  stripeCalls.push(idempotencyKey);
  if (type === "account" && failAccount) throw new Error("Stripe unavailable");
  return { id: idempotencyKey };
};

require("./stripe/stripeClient").createStripeProxy = () => ({
  customers: { create: createStripeRecord("customer") },
  accounts: { create: createStripeRecord("account") },
});
firestore.collection = (path) => memory.collection(path);
firestore.batch = () => {
  const writes = [];
  return {
    set: (ref, data, options) => writes.push({ ref, data, options }),
    create: (ref, data) => writes.push({ ref, data, create: true }),
    update: (ref, data) => writes.push({ ref, data, options: { merge: true } }),
    commit: async () => {
      const companyWrite = writes.find(({ create }) => create);
      if (companyWrite && failCompanyCommit) throw new Error("Firestore unavailable");
      if (companyWrite && memory.records.has(companyWrite.ref.path)) throw new Error("Already exists");
      for (const { ref, data, options } of writes) memory.set(ref.path, data, options);
    },
  };
};
const { createCompanyAfterSignUp } = require("./callableFunctions/general");

const builtIns = { userOnboarding: true, weeklyService: true, waterChemistry: true, payroll: true };
const defaultIntakeQuestions = ["Name:", "Phone Number:", "Email:", "Address:", "What kind of service do they want?"];
const companyInput = {
  companyName: "Example Pool Care",
  address: { streetAddress: "10 Example St", city: "Example", state: "CA", zipCode: "90001" },
  phoneNumber: "5550100",
};

const reset = () => {
  memory = new MemoryFirestore({
    "featureFlags/feature_flag_000": { enabled: true },
    "subscriptions/free": { name: "Free" },
    "users/owner": { recentlySelectedCompany: "" },
  });
  failAccount = false;
  failCompanyCommit = false;
  stripeCalls = [];
};

const create = (data) => createCompanyAfterSignUp.run({
  data: { ...companyInput, ...data },
  auth: { uid: "owner", token: { name: "Example Owner", email: "owner@example.test" } },
});

const companyDocs = () => [...memory.records.keys()].filter((path) => path.startsWith("companies/"));
const documentCount = (path) => memory.read(memory.collection(path)).size;

test("the authenticated callable provisions all prebuilt options and selects the company", async () => {
  reset();
  const { companyId } = await create({ requestId: "create-defaults-fixture", startupOptions: { mode: "defaults", defaults: builtIns } });
  const root = "companies/" + companyId;
  const settings = root + "/settings";
  assert.equal(memory.records.get(root).name, companyInput.companyName);
  assert.equal(memory.records.get(root).stripeConnectedAccountStatus, "Not Started");
  assert.equal(memory.records.get(settings + "/emailConfiguration").emailIsOn, false);
  assert.equal(memory.records.get(settings + "/companyWide").customerBillingEnabled, false);
  assert.deepEqual(memory.records.get(settings + "/leadIntake").questions, defaultIntakeQuestions);
  assert.equal(memory.records.get("users/owner").recentlySelectedCompany, companyId);
  assert.equal(memory.records.get("users/owner/userAccess/" + companyId).roleId, "1");
  assert.equal(memory.records.get(settings + "/startupGuide").startupOptions.mode, "defaults");
  assert.equal(documentCount(root + "/subscriptions"), 1);
  assert.equal(documentCount(root + "/companyUsers"), 1);
  assert.equal(documentCount(root + "/roles"), 5);
  assert.ok(documentCount(root + "/companyPayTypes") > 0);
  assert.equal(documentCount(settings + "/onboardingChecklist/items"), 5);
  assert.ok(documentCount(settings + "/customerPipeline/items") > 0);
  assert.ok(documentCount(settings + "/readings/readings") > 0);
  assert.ok(documentCount(settings + "/dosages/dosages") > 0);
  assert.equal(documentCount(settings + "/taskGroup/taskGroup/com_set_tg_recurring_service_stops/taskItems"), 5);
});

test("import-first setup respects deselected options and preserves a customizable Weekly Service group", async () => {
  reset();
  const defaults = Object.fromEntries(Object.keys(builtIns).map((key) => [key, false]));
  const { companyId } = await create({ requestId: "import-first-fixture", startupOptions: { mode: "import", defaults } });
  const root = "companies/" + companyId;
  const settings = root + "/settings";
  assert.deepEqual(memory.records.get(settings + "/startupGuide").startupOptions, { mode: "import", defaults });
  assert.deepEqual(memory.records.get(settings + "/leadIntake").questions, defaultIntakeQuestions);
  assert.equal(memory.records.get(root).payrollEnabled, false);
  assert.equal(memory.records.get(root + "/paySettings/main").payrollEnabled, false);
  assert.equal(documentCount(root + "/companyPayTypes"), 0);
  assert.equal(documentCount(settings + "/onboardingChecklist/items"), 0);
  assert.equal(memory.records.get(settings + "/onboardingChecklist").templateInitialized, true);
  assert.equal(documentCount(settings + "/readings/readings"), 0);
  assert.equal(documentCount(settings + "/dosages/dosages"), 0);
  assert.equal(documentCount(root + "/customers"), 0);
  assert.equal(documentCount(settings + "/taskGroup/taskGroup"), 1);
  assert.equal(documentCount(settings + "/taskGroup/taskGroup/com_set_tg_recurring_service_stops/taskItems"), 0);
});

test("a Stripe or Firestore failure publishes no partial company and retry reuses the provisioning keys", async () => {
  reset();
  const payload = { requestId: "repeat-startup-fixture", startupOptions: { mode: "defaults", defaults: builtIns } };
  failAccount = true;
  await assert.rejects(create(payload), { code: "internal" });
  assert.deepEqual(companyDocs(), []);
  assert.equal(memory.records.get("users/owner").recentlySelectedCompany, "");

  failAccount = false;
  failCompanyCommit = true;
  await assert.rejects(create(payload), { code: "internal" });
  assert.deepEqual(companyDocs(), []);

  failCompanyCommit = false;
  const [firstResponse, secondResponse] = await Promise.all([create(payload), create(payload)]);
  assert.deepEqual(firstResponse, secondResponse);
  assert.equal(new Set(stripeCalls).size, 2);
  const templatePath = `companies/${firstResponse.companyId}/settings/leadIntake`;
  memory.set(templatePath, { questions: [] }, { merge: true });
  const before = new Map(memory.records);
  assert.deepEqual(await create(payload), firstResponse);
  assert.deepEqual(memory.records, before);
});

test("the previous native payload receives the original defaults and the launch gate still applies", async () => {
  reset();
  memory.set("featureFlags/feature_flag_000", { enabled: false });
  await assert.rejects(create({}), { code: "failed-precondition" });
  await assert.rejects(create({ ownerId: "someone-else" }), { code: "permission-denied" });
  assert.equal(stripeCalls.length, 0);
  memory.set("featureFlags/feature_flag_000", { enabled: true });

  const { companyId } = await create({ address: { line1: "10 Example St", postalCode: "90001" } });
  assert.equal(memory.records.get("companies/" + companyId).payrollEnabled, true);
  assert.deepEqual(memory.records.get(`companies/${companyId}/settings/leadIntake`).questions, defaultIntakeQuestions);
  assert.equal(memory.records.get("users/owner").recentlySelectedCompany, "");
  assert.equal(documentCount("companies/" + companyId + "/companyPayTypes") > 0, true);
});

test("native signup saves the selected company address and both business URLs", async () => {
  reset();
  const address = {
    ...companyInput.address,
    line1: companyInput.address.streetAddress,
    postalCode: companyInput.address.zipCode,
    latitude: 34.02,
    longitude: -118.29,
  };
  const websiteURL = "https://example.test";
  const yelpURL = "https://www.yelp.com/biz/example";
  const { companyId } = await create({
    requestId: "native-company-details-fixture", address, websiteURL, yelpURL, selectCompany: true,
  });
  const company = memory.records.get("companies/" + companyId);
  assert.deepEqual(company.address, address);
  assert.equal(company.websiteURL, websiteURL);
  assert.equal(company.yelpURL, yelpURL);
  assert.equal(memory.records.get("users/owner").recentlySelectedCompany, companyId);
});
