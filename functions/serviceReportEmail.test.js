const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const admin = require("firebase-admin");
const { MemoryFirestore } = require("./testSupport/memoryFirestore");
admin.initializeApp({ projectId: "demo-service-report-email" });
const db = new MemoryFirestore({});
admin.firestore().collection = (...args) => db.collection(...args);
process.env.SEND_GRID_API_KEY = "SG.test.test";
const messages = [];
require("@sendgrid/mail").send = async message => { messages.push(message); return [{}]; };
const { sendServiceReportOnFinishCore, sendJobEstimateEmail } = require("./sendGrid/general");
const company = "companies/company", settings = `${company}/settings/emailConfiguration`;
const preferences = `${settings}/customerConfiguration`;
const verifiedInbox = { replyToEmail: "office@example.test", verifiedReplyToEmail: "office@example.test", sendGridVerifiedEmail: "office@example.test" };
function fixture(extra = {}) {
  db.records.clear(); messages.length = 0;
  for (const [path, data] of Object.entries({
    [company]: { name: "Pool Company", email: "office@example.test" },
    [settings]: { ...verifiedInbox, emailIsOn: true, serviceStopCategorySettings: { Route: { sendEmailOnFinish: true } } },
    [`${company}/customers/customer`]: { email: "customer@example.test", customerUserId: "homeowner" },
    [`${company}/serviceStops/stop`]: { customerId: "customer", category: "Route", customerName: "Customer" },
    "featureFlags/feature_flag_012": { enabled: false },
    ...extra,
  })) db.set(path, data);
}
const send = () => sendServiceReportOnFinishCore({ companyId: "company", serviceStopId: "stop" });

test("a new customer with no preference record gets a report through the existing test routing", async () => {
  fixture();
  const result = await send();
  assert.equal(result.status, 200);
  assert.equal(result.account, "Successfully Sent");
  assert.equal(result.testMode, true);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].to, "mespineli@dripdrop-poolapp.com");
  assert.equal(messages[0].replyTo, "office@example.test");
  assert.equal(messages[0].dynamicTemplateData.intendedCustomerEmail, "customer@example.test");
  assert.deepEqual(messages[0].dynamicTemplateData.photoUrls, []);
  assert.deepEqual(messages[0].dynamicTemplateData.stopData.tasks, []);
  assert.deepEqual(messages[0].dynamicTemplateData.stopData.completedTasks, []);
});

test("the weekly service report includes only named, completed tasks from the current stop", async () => {
  const tasks = `${company}/serviceStops/stop/tasks`;
  fixture({
    [`${tasks}/basket`]: { name: "Empty skimmer basket", status: "Finished", workerId: "tech", notes: "Internal note" },
    [`${tasks}/deck`]: { title: "Rinse pool deck", operationStatus: "Skipped" },
    [`${tasks}/pump`]: { name: "Check pump", status: "Pending" },
    [`${tasks}/unnamed`]: { name: " ", status: "Finished" },
    [`${company}/serviceStops/other/tasks/filter`]: { name: "Clean filter", status: "Finished" },
  });

  assert.equal((await send()).account, "Successfully Sent");
  assert.equal(messages[0].templateId, "d-a987a065df0e43378dafd14c1b7ee419");
  const { tasks: reportTasks, completedTasks } = messages[0].dynamicTemplateData.stopData;
  assert.deepEqual(completedTasks, [
    { name: "Empty skimmer basket", status: "Completed" },
  ]);
  assert.deepEqual(reportTasks, completedTasks);
});

test("the service agreement visit recap lists only completed tasks", async () => {
  const stop = `${company}/serviceStops/stop`;
  fixture({
    [stop]: { customerId: "customer", typeId: "system_service_agreement_estimate_service_stop" },
    [`${stop}/tasks/equipment`]: { name: "Inspect pool equipment", status: "Finished" },
    [`${stop}/tasks/dimensions`]: { taskName: "Record pool dimensions", operationStatus: "Done" },
    [`${stop}/tasks/reading`]: { name: "Take a water reading", status: "Skipped" },
    [`${stop}/tasks/deck`]: { name: "Inspect pool deck", status: "Pending" },
  });

  assert.equal((await send()).account, "Successfully Sent");
  assert.equal(messages[0].templateId, "d-866f4368544048aeabf108413f8b8c52");
  const { tasks, completedTasks } = messages[0].dynamicTemplateData.stopData;
  assert.deepEqual(completedTasks, [
    { name: "Record pool dimensions", status: "Completed" },
    { name: "Inspect pool equipment", status: "Completed" },
  ]);
  assert.deepEqual(tasks, completedTasks);
});

test("a service agreement visit with no completed tasks sends an empty list to a custom template", async () => {
  const stop = `${company}/serviceStops/stop`;
  const customTemplateId = "d-00000000000000000000000000000001";
  fixture({
    [settings]: {
      ...verifiedInbox,
      emailIsOn: true,
      serviceStopCategorySettings: {
        "Service Agreement Estimate": { sendEmailOnFinish: true, sendGridTemplateId: customTemplateId },
      },
    },
    [stop]: { customerId: "customer", category: "Service Agreement Estimate" },
    [`${stop}/tasks/reading`]: { name: "Take a water reading", status: "Skipped" },
  });

  assert.equal((await send()).account, "Successfully Sent");
  assert.equal(messages[0].templateId, customTemplateId);
  assert.deepEqual(messages[0].dynamicTemplateData.stopData.tasks, []);
  assert.deepEqual(messages[0].dynamicTemplateData.stopData.completedTasks, []);
});

test("blank visit details are omitted and zero measurements still appear", async () => {
  fixture({ [`${company}/stopData/data`]: {
    serviceStopId: "stop",
    readings: [null, { name: "pH", amount: " " }, { name: "Combined Chlorine", amount: 0, UOM: "ppm" }],
    dosages: [{ name: "Liquid Chlorine" }],
    observation: [" ", null],
    equipmentMeasurements: [{ equipmentId: "filter" }, { equipmentId: "pump", revolutionsPerMinute: 0 }],
  } });

  assert.equal((await send()).account, "Successfully Sent");
  const { readings, dosages, observation, equipmentMeasurements } = messages[0].dynamicTemplateData.stopData;
  assert.deepEqual(readings.map(({ name, amount }) => ({ name, amount })), [{ name: "Combined Chlorine", amount: 0 }]);
  assert.deepEqual(dosages, []);
  assert.deepEqual(observation, []);
  assert.deepEqual(equipmentMeasurements.map(({ equipmentId, revolutionsPerMinute }) => ({ equipmentId, revolutionsPerMinute })), [
    { equipmentId: "pump", revolutionsPerMinute: "0" },
  ]);
});

test("the report uses the stop's first usable photo inline and numbers the remaining photos", async () => {
  const mobileUrl = "https://firebasestorage.googleapis.com/v0/b/test-bucket/o/stop%2Fphoto.jpeg?alt=media&token=test-token";
  fixture();
  db.set(`${company}/serviceStops/stop`, {
    photoUrls: [
      null,
      { imageUrl: "gs://test-bucket/photo.jpeg" },
      { id: "mobile", imageURL: mobileUrl, description: "e4270900-9b7f-4b52-8c04-6382e5ec34a0.jpeg" },
      { id: "web", imageUrl: " ", url: "https://example.test/equipment.jpg", description: " Pump after service " },
      " https://example.test/pool.jpg ",
      { imageUrl: mobileUrl },
    ],
    photos: ["https://example.test/legacy-duplicate.jpg"],
  }, { merge: true });

  assert.equal((await send()).account, "Successfully Sent");
  assert.deepEqual(messages[0].dynamicTemplateData.photoUrls, [
    { id: "mobile", imageUrl: mobileUrl, description: "" },
    { id: "web", imageUrl: "https://example.test/equipment.jpg", description: "Pump after service", additionalPhotoNumber: 2 },
    { id: "", imageUrl: "https://example.test/pool.jpg", description: "", additionalPhotoNumber: 3 },
  ]);
});

test("a photo-required report accepts legacy stop photos and skips sending if no usable photo exists", async () => {
  fixture({ [settings]: {
    ...verifiedInbox,
    emailIsOn: true,
    serviceStopCategorySettings: { Route: { sendEmailOnFinish: true, requirePhotoOnFinish: true } },
  } });
  db.set(`${company}/serviceStops/stop`, { photoUrls: [{ imageURL: " " }, { url: "https://" }] }, { merge: true });
  const missing = await send();
  assert.equal(missing.status, 400);
  assert.match(missing.error, /A photo is required/);
  assert.equal(messages.length, 0);

  const legacyUrl = "https://example.test/legacy.jpg";
  db.set(`${company}/serviceStops/stop`, { photos: [{ downloadURL: legacyUrl }] }, { merge: true });
  assert.equal((await send()).account, "Successfully Sent");
  assert.deepEqual(messages[0].dynamicTemplateData.photoUrls, [{ id: "", imageUrl: legacyUrl, description: "" }]);
});

test("service reports use the verified company sender and configured reply inbox", async (t) => {
  const previous = process.env.SEND_GRID_COMPANY_FROM_EMAILS;
  t.after(() => {
    if (previous === undefined) delete process.env.SEND_GRID_COMPANY_FROM_EMAILS;
    else process.env.SEND_GRID_COMPANY_FROM_EMAILS = previous;
  });
  process.env.SEND_GRID_COMPANY_FROM_EMAILS = JSON.stringify({ company: "service@example.test" });
  fixture();
  db.set(settings, { fromEmail: "service@example.test", replyToEmail: "dispatch@example.test", verifiedReplyToEmail: "dispatch@example.test", sendGridVerifiedEmail: "dispatch@example.test" }, { merge: true });
  assert.equal((await send()).status, 200);
  assert.equal(messages[0].from, "dispatch@example.test");
  assert.equal(messages[0].replyTo, "dispatch@example.test");
  assert.equal(messages[0].to, "mespineli@dripdrop-poolapp.com");
  assert.equal(messages[0].dynamicTemplateData.contactUrl, "mailto:dispatch@example.test");
});
test("an old enabled flag or a mismatched reply address never allows a report to send", async () => {
  for (const verifiedReplyToEmail of ["", "previous@example.test"]) {
    fixture({ [settings]: { ...verifiedInbox, emailIsOn: true, verifiedReplyToEmail } });
    const result = await send();
    assert.equal(result.status, 412);
    assert.match(result.error, /Verify your sender with SendGrid/);
    assert.equal(messages.length, 0);
  }
});
test("company-wide off blocks reports even when the category and customer are enabled", async () => {
  fixture({ [settings]: { emailIsOn: false, serviceStopCategorySettings: { Route: { sendEmailOnFinish: true } } }, [`${preferences}/customer`]: { customerId: "customer", emailIsOn: true } });
  assert.equal((await send()).account, "Company email is turned off");
  assert.equal(messages.length, 0);
});
test("company-wide off also blocks the legacy customer estimate email", async () => {
  fixture({ [settings]: { emailIsOn: false } });
  const result = await sendJobEstimateEmail.run({ companyId: "company", serviceStopId: "stop" }, {});
  assert.equal(result.account, "Company email is turned off");
  assert.equal(messages.length, 0);
});
test("turning the company back on uses the customer's existing enabled preference", async () => {
  fixture({ [settings]: { ...verifiedInbox, emailIsOn: false, serviceStopCategorySettings: { Route: { sendEmailOnFinish: true } } } });
  await send();
  db.set(settings, { emailIsOn: true }, { merge: true });
  assert.equal((await send()).account, "Successfully Sent");
  assert.equal(messages.length, 1);
});
test("explicit customer off is honored, including conflicting legacy duplicates", async () => {
  fixture({ [`${preferences}/a`]: { customerId: "customer", emailIsOn: true }, [`${preferences}/z`]: { customerId: "customer", emailIsOn: false } });
  assert.equal((await send()).account, "Customer email is turned off");
  assert.equal(messages.length, 0);
});
test("the new default still honors disabled categories and homeowner notification preferences", async () => {
  fixture({ [settings]: { ...verifiedInbox, emailIsOn: true, serviceStopCategorySettings: { Route: { sendEmailOnFinish: false } } } });
  assert.equal((await send()).account, "Category email is turned off");
  assert.equal(messages.length, 0);
  fixture({ [`${company}/customers/customer`]: { email: "customer@example.test", linkedCustomerIds: ["homeowner"] }, "users/homeowner": { settings: { emailNotifications: false } } });
  assert.equal((await send()).account, "Homeowner service update emails are turned off");
  assert.equal(messages.length, 0);
});
after(() => admin.app().delete());
