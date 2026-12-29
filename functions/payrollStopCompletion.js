const { createHash } = require("node:crypto");
const { companyActor, can, documentId, fail, key } = require("./companyActor");
const { addCalendarDays, calendarDate, date, dateKey, finished, timeZone } = require("./routeState");
const { serviceSetupWarning, SERVICE_SETUP_CHECK_FAILED } = require("./serviceOnboardingGate");
const { isTaskPayLine } = require("./payrollCalculation");

const COMPANY_ID = "com_b0a2fcda-6eb8-4024-8703-23aa6c53f78e";
const AUTHORIZED_UID = "tFkiKf61vdgcUD3wR6CP6qf30od2";
const AUTHORIZED_EMAIL = "michaelespineli@murdockpoolservice.com";
const SOURCE = "payroll_bulk_completion";
const MAX_STOPS = 40;
const MAX_SCAN = 1000;
const RETRY_AFTER_MS = 180000;
const openStop = stop => ["", "notfinished", "scheduled", "inprogress", "started"].includes(key(stop.operationStatus || stop.status)) &&
  !finished(stop) && !finished({ status: stop.status }) && !stop.cancelledAt && !stop.canceledAt && !stop.skippedAt;
const openTask = task => ["", "notfinished", "scheduled", "inprogress", "accepted", "started"].includes(key(task.status)) &&
  !task.completedAt && !task.finishedAt && !task.cancelledAt && !task.canceledAt;
const asId = value => typeof value === "object" ? value?.id || "" : value || "";
const fingerprint = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const snapshotVersion = snap => [snap.id, snap.updateTime?.seconds, snap.updateTime?.nanoseconds];
const pickTaskIds = values => {
  if (!Array.isArray(values) || values.length > 150) fail("invalid-argument", "Choose up to 150 tasks per stop.");
  return [...new Set(values.map(value => documentId(value, "Task")))].sort();
};
function picksFrom(values, isFinish) {
  if (!Array.isArray(values) || values.length > (isFinish ? MAX_STOPS : 200)) fail("invalid-argument", "Choose up to 40 stops to finish at a time.");
  const picks = new Map();
  for (const value of values) {
    const stopId = documentId(value?.stopId, "Service stop");
    if (picks.has(stopId) || isFinish && !/^[a-f0-9]{64}$/.test(value?.version || "")) {
      fail("invalid-argument", "Refresh the preview and choose each stop once.");
    }
    picks.set(stopId, { stopId, version: value.version, taskIds: pickTaskIds(value.taskIds) });
  }
  if (isFinish && !picks.size) fail("invalid-argument", "Choose at least one stop to finish.");
  return picks;
}
function serviceRange(company, options) {
  const zone = timeZone(company, "America/Los_Angeles");
  const { startDate, endDate } = options;
  const start = calendarDate(startDate, zone, 0);
  calendarDate(endDate, zone, 0);
  const end = calendarDate(addCalendarDays(endDate, 1), zone, 0);
  if (startDate > endDate) fail("invalid-argument", "Choose a valid service date range.");
  return { start, end, zone };
}
function statusFor(work, now, pay) {
  if (["completed", "completedWithErrors"].includes(work.status)) {
    if (!pay) return "failed";
    if (pay.needsReviewCount || pay.conflictLineItemIds?.length) return "needsReview";
    return pay.lineItems.length ? "recorded" : "noPay";
  }
  if (work.status === "error" || work.status === "skipped") return "failed";
  const since = date(work.startedAt) || date(work.queuedAt);
  return since && now - since > RETRY_AFTER_MS ? "failed" : work.status;
}

function createPayrollStopCompletion(db, { payroll, requirePhoto, now = () => new Date(), serverTimestamp = now }) {
  const reader = { get: ref => ref.get() };
  const payRun = (company, runId) => company.collection("payrollStopCompletionRuns").doc(runId);
  const workFor = (company, stopId) => company.collection("serviceStopCompletionWork").doc(stopId);
  const resetFor = company => db.collection("adminCompanyBillingResets").doc(company.id);

  async function authorize(transaction, { auth }, companyId, edit = false) {
    if (companyId !== COMPANY_ID) fail("permission-denied", "This payroll action is available for Murdock Pool Service.");
    if (!auth?.uid) fail("unauthenticated", "Sign in first.");
    if (auth.uid !== AUTHORIZED_UID || String(auth.token?.email || "").toLowerCase() !== AUTHORIZED_EMAIL) {
      fail("permission-denied", "This payroll action is restricted to the designated account.");
    }
    const actor = await companyActor(db, transaction, companyId, auth.uid, auth.token);
    if (!can(actor, "240") || !can(actor, "420") || edit && !can(actor, "244")) {
      fail("permission-denied", edit ? "View Payroll, View Service Stops, and Edit Service Stops access are required." : "View Payroll and View Service Stops access are required.");
    }
    return actor;
  }

  function execution(stop, zone, now) {
    const previous = stop.reopenedVisit;
    if (previous && date(previous.endTime)) return { operationStatus: "Finished", completedAt: date(previous.endTime),
      endTime: date(previous.endTime), duration: Number(previous.duration) || 0 };
    const serviceDay = dateKey(stop.serviceDate, zone);
    const start = date(stop.startTime);
    const recordedMinutes = Number(stop.actualDuration);
    const hasActualDuration = Number.isFinite(recordedMinutes) && recordedMinutes > 0;
    // A historical service date places flat pay in the correct period. Only a
    // recorded duration can supply actual hours for a historical completion.
    const recordedEnd = start && hasActualDuration ? new Date(start.getTime() + recordedMinutes * 60000) : null;
    const verifiedEnd = recordedEnd && recordedEnd <= now && dateKey(recordedEnd, zone) === serviceDay ? recordedEnd : null;
    const finish = verifiedEnd || (serviceDay === dateKey(now, zone) ? now : date(stop.serviceDate));
    return {
      operationStatus: "Finished",
      completedAt: finish,
      ...(verifiedEnd ? { endTime: verifiedEnd } : {}),
      duration: hasActualDuration ? recordedMinutes : null,
    };
  }

  async function inspect(transaction, company, snapshot, pick, actor, range, config, at) {
    const stop = snapshot.data();
    if (!stop || !openStop(stop)) return null;
    const serviceDate = date(stop.serviceDate);
    const day = serviceDate && dateKey(serviceDate, range.zone);
    if (!day || day > dateKey(at, range.zone) || serviceDate < range.start || serviceDate >= range.end) return null;

    const tasks = (await transaction.get(snapshot.ref.collection("tasks"))).docs;
    const pending = tasks.filter(task => openTask(task.data()));
    const linkedJobId = asId(stop.jobId || stop.workOrderId);
    const jobTasks = company.collection("workOrders").doc(linkedJobId || "_").collection("tasks");
    const choices = await Promise.all(pending.map(async task => {
      const data = task.data();
      const linked = asId(data.jobTaskId || data.workOrderTaskId);
      let reason = "";
      let canonical = null;
      if (["install", "installation", "remove", "removal", "replace", "replacement", "fillwater", "emptywater"].includes(key(data.type))) {
        reason = "Finish this task from the service stop so equipment or water history is recorded.";
      } else if (linked) {
        if (stop.otherCompany === true || !linkedJobId) {
          reason = "Finish this linked task from its job.";
        } else {
          canonical = await transaction.get(jobTasks.doc(linked));
          if (!canonical.exists || !openTask(canonical.data()) && !["finished", "complete", "completed", "done"].includes(key(canonical.data()?.status))) {
            reason = "The linked job task is unavailable for completion.";
          } else if (openTask(canonical.data()) && !can(actor, "24") && canonical.data().workerId !== actor.uid) {
            reason = "Edit Jobs access is required to finish the linked task.";
          } else if (asId(canonical.data().serviceStopId) && asId(canonical.data().serviceStopId) !== snapshot.id) {
            reason = "The linked job task is assigned to another visit.";
          }
        }
      }
      return { task, canonical, reason, title: data.name || data.type || "Service task",
        technicianName: data.workerName || stop.tech || stop.technicianName || "" };
    }));
    const selected = (pick?.taskIds || []).map(taskId => choices.find(choice => choice.task.id === taskId));
    const patch = execution(stop, range.zone, at);
    const version = fingerprint([
      snapshotVersion(snapshot), tasks.map(snapshotVersion),
      selected.map(choice => choice?.canonical ? snapshotVersion(choice.canonical) : null),
      pick?.taskIds || [],
    ]);
    const item = {
      stopId: snapshot.id, version, serviceDate: day, title: stop.type || "Service stop",
      customerName: stop.customerName || "", technicianName: stop.tech || stop.technicianName || "",
      technicianId: asId(stop.techId || stop.technicianId), offeredWork: Boolean(stop.workOfferId || stop.payrollAgreement?.offerId),
      tasks: choices.map(({ task, reason, title, technicianName }) => ({ id: task.id, reason, title, technicianName })),
      selectedTaskIds: pick?.taskIds || [],
    };
    let blockedReason = "";
    if (requirePhoto(config, stop) && (!Array.isArray(stop.photoUrls) || !stop.photoUrls.length)) {
      blockedReason = "A service photo is required to finish this stop.";
    }
    if (selected.some(choice => !choice || choice.reason)) blockedReason = "A selected task changed or must be finished from its service stop.";
    const taskPatch = { status: "Finished", completedAt: patch.completedAt };
    return { stop, patch, item: { ...item, blockedReason }, selected, taskPatch, simulation: {
      stop: patch, tasks: new Map(selected.filter(choice => choice && !choice.reason).map(choice => [choice.task.id, taskPatch])),
    } };
  }

  async function preview(company, options, actor) {
    const picks = picksFrom(options.stops || [], false);
    const at = now();
    const range = serviceRange(actor.company, options);
    const configRef = company.collection("settings").doc("emailConfiguration");
    const [snapshot, config, cached, reset] = await Promise.all([
      company.collection("serviceStops").where("serviceDate", ">=", range.start).where("serviceDate", "<", range.end).limit(MAX_SCAN + 1).get(),
      configRef.get(),
      payroll.loadStopPayContext(company.id),
      resetFor(company).get(),
    ]);
    const historyCutoff = date(reset.data()?.laborHistoryResetAt);
    if (snapshot.size > MAX_SCAN) fail("resource-exhausted", "Choose a shorter service date range to preview payroll.");
    const candidates = snapshot.docs.filter(snap => openStop(snap.data()) && dateKey(snap.data().serviceDate, range.zone) <= dateKey(at, range.zone));
    const items = [];
    // Bound the concurrent Firestore work for large date ranges.
    for (let offset = 0; offset < candidates.length; offset += 10) {
      const page = await Promise.all(candidates.slice(offset, offset + 10).map(async snap => {
        const plan = await inspect(reader, company, snap, picks.get(snap.id), actor, range, config.data() || {}, at);
        if (!plan || plan.item.blockedReason) return plan?.item;
        const warning = serviceSetupWarning(reader, db, company.id, plan.stop, { checkRecordedVisit: true }).catch(error => {
          console.error("[payrollStopCompletion][serviceSetup]", error);
          return SERVICE_SETUP_CHECK_FAILED;
        });
        if (historyCutoff && plan.patch.completedAt <= historyCutoff) {
          return { ...plan.item, serviceSetupWarning: await warning,
            pay: { lineItems: [], conflictLineItemIds: [], skippedHistoricalWork: true, historyResetAtMillis: historyCutoff.getTime() } };
        }
        const [pay, setupWarning] = await Promise.all([
          payroll.reconcileStop(company.id, snap.id, { simulation: plan.simulation, includeLineItems: true, loadBatchContext: () => cached }), warning,
        ]);
        return { ...plan.item, pay, serviceSetupWarning: setupWarning };
      }));
      items.push(...page.filter(Boolean));
    }
    return { items, maxStops: MAX_STOPS, timeZone: range.zone };
  }

  async function finish(company, options, request) {
    const requestId = documentId(options.runId, "Run");
    const picks = picksFrom(options.stops, true);
    const signature = fingerprint([options.startDate, options.endDate, [...picks.values()]]);
    const runRef = payRun(company, requestId);
    const at = now();
    await db.runTransaction(async tx => {
      const actor = await authorize(tx, request, company.id, true);
      const existing = await tx.get(runRef);
      if (existing.exists) {
        if (existing.data().fingerprint !== signature) fail("already-exists", "This run was already submitted with a different selection.");
        return;
      }
      const range = serviceRange(actor.company, options);
      const config = (await tx.get(company.collection("settings").doc("emailConfiguration"))).data() || {};
      const plans = await Promise.all([...picks.values()].map(async pick => {
        const snapshot = await tx.get(company.collection("serviceStops").doc(pick.stopId));
        const plan = await inspect(tx, company, snapshot, pick, actor, range, config, at);
        if (!plan || plan.item.version !== pick.version || plan.item.blockedReason) {
          fail("failed-precondition", plan?.item.blockedReason || "A selected stop or its tasks changed. Refresh the payroll preview.");
        }
        return { ...plan, ref: snapshot.ref };
      }));
      const taskPaths = plans.flatMap(plan => plan.selected.flatMap(({ task, canonical }) => [task.ref.path, ...(canonical && openTask(canonical.data()) ? [canonical.ref.path] : [])]));
      if (taskPaths.length + plans.length * 2 > 400) fail("resource-exhausted", "Confirm fewer stops or tasks at a time.");
      if (new Set(taskPaths).size !== taskPaths.length) fail("failed-precondition", "A linked job task appears on multiple selected stops. Confirm it on one visit.");
      for (const { stop, item, patch, ref, selected, taskPatch } of plans) {
        const queuedAt = serverTimestamp();
        tx.update(ref, {
          ...patch, manuallyFinished: true, manualFinishSource: SOURCE, completedByUserId: actor.uid,
          completedWithoutCustomerEmail: true, updatedAt: queuedAt,
          completionWorkStatus: "queued", completionWorkRequestId: requestId, completionWorkQueuedAt: queuedAt,
          completionWorkQueuedByUserId: actor.uid, completionWorkSendServiceReport: false,
        });
        tx.set(workFor(company, ref.id), {
          id: ref.id, requestId, companyId: company.id, serviceStopId: ref.id, status: "queued",
          source: SOURCE, queuedAt, queuedByUserId: actor.uid, sendServiceReport: false, operationStatus: "Finished",
          serviceDate: stop.serviceDate, techId: item.technicianId, techName: item.technicianName, attempts: 0,
          startedAt: null, result: null, errorMessages: [],
        });
        const taskUpdate = { ...taskPatch, completedByUserId: actor.uid, updatedAt: queuedAt };
        for (const { task, canonical } of selected) {
          if (canonical && openTask(canonical.data())) tx.update(canonical.ref, taskUpdate);
          tx.update(task.ref, taskUpdate);
        }
      }
      tx.create(runRef, {
        requestedBy: actor.uid, fingerprint: signature, createdAt: at,
        items: plans.map(({ item, selected }) => ({
          stopId: item.stopId, title: item.title, customerName: item.customerName, technicianId: item.technicianId,
          technicianName: item.technicianName, serviceDate: item.serviceDate, finishedTaskCount: selected.length,
        })),
      });
    });
    return status(company, requestId);
  }

  async function getRun(company, runId, transaction = reader) {
    const run = (await transaction.get(payRun(company, runId))).data();
    if (!run) fail("not-found", "This completion run is no longer available.");
    return run;
  }

  async function status(company, runId) {
    return db.runTransaction(async tx => {
      const run = await getRun(company, runId, tx);
      const [work, receipts] = await Promise.all([
        tx.getAll(...run.items.map(item => workFor(company, item.stopId))),
        tx.getAll(...run.items.map(item => payRun(company, runId).collection("results").doc(item.stopId))),
      ]);
      const historyCutoff = receipts.some(receipt => receipt.data()?.pay?.skippedHistoricalWork)
        ? date((await tx.get(resetFor(company))).data()?.laborHistoryResetAt) : null;
      const items = run.items.map((item, index) => {
        const data = work[index].data();
        if (data?.requestId !== runId) return { ...item, status: "superseded", errorMessages: ["A newer stop completion replaced this run."] };
        const receipt = receipts[index].data();
        const receiptPay = receipt?.attempt === data.attempts && ["completed", "completedWithErrors"].includes(data.status) ? receipt.pay : null;
        const pay = historyCutoff && receiptPay?.skippedHistoricalWork ? { ...receiptPay, historyResetAtMillis: historyCutoff.getTime() } : receiptPay;
        const status = statusFor(data, now(), pay);
        const messages = data.errorMessages || [];
        return { ...item, status, pay, serviceSetupWarning: data.result?.serviceSetup?.warning ?? "",
          ...(Object.hasOwn(run.clearedClosedHistory || {}, item.stopId) && { closedHistoryReviewCleared: true }),
          errorMessages: status === "failed" && messages.length === 0
          ? [data.skippedReason || "Payroll did not finish processing. Retry this stop."] : messages };
      });
      return { runId, items, pending: items.some(item => ["queued", "processing"].includes(item.status)) };
    }, { readOnly: true });
  }

  async function clearClosedHistory(company, options, request) {
    const runId = documentId(options.runId, "Run");
    if (!Array.isArray(options.stopIds) || !options.stopIds.length || options.stopIds.length > MAX_STOPS) {
      fail("invalid-argument", `Choose up to ${MAX_STOPS} stops from this run to clear.`);
    }
    const stopIds = [...new Set(options.stopIds.map(id => documentId(id, "Service stop")))];
    const runRef = payRun(company, runId);
    return db.runTransaction(async tx => {
      const actor = await authorize(tx, request, company.id);
      if (!can(actor, "424")) fail("permission-denied", "Manage Payroll access is required to clear closed-history reviews.");
      const run = await getRun(company, runId, tx);
      const inRun = new Set(run.items.map(item => item.stopId));
      if (stopIds.some(id => !inRun.has(id))) fail("not-found", "A selected stop is outside this run.");
      const [reset, stops, work] = await Promise.all([
        tx.get(resetFor(company)),
        tx.getAll(...stopIds.map(id => company.collection("serviceStops").doc(id))),
        tx.getAll(...stopIds.map(id => workFor(company, id))),
      ]);
      const cutoff = date(reset.data()?.laborHistoryResetAt);
      const clearedStopIds = [];
      const newClearances = [];
      for (const [index, stopId] of stopIds.entries()) {
        if (Object.hasOwn(run.clearedClosedHistory || {}, stopId)) {
          clearedStopIds.push(stopId);
          continue;
        }
        const stop = stops[index].data();
        const completion = work[index].data();
        const completedAt = date(stop?.completedAt || stop?.finishedAt || stop?.endTime || stop?.serviceDate || stops[index].createTime);
        if (cutoff && completedAt && completedAt <= cutoff && finished({ status: stop?.operationStatus || stop?.status }) &&
          stop.completionWorkRequestId === runId && completion?.requestId === runId && completion.source === SOURCE &&
          ["completed", "completedWithErrors"].includes(completion.status)) {
          clearedStopIds.push(stopId);
          newClearances.push([stopId, { clearedAt: now(), clearedByUserId: actor.uid }]);
        }
      }
      if (newClearances.length) tx.set(runRef, { clearedClosedHistory: Object.fromEntries(newClearances) }, { merge: true });
      return { clearedStopIds };
    });
  }

  async function retry(company, options, request) {
    const runId = documentId(options.runId, "Run");
    const stopId = documentId(options.stopId, "Service stop");
    await db.runTransaction(async tx => {
      const actor = await authorize(tx, request, company.id, true);
      const run = await getRun(company, runId, tx);
      if (!run.items.some(item => item.stopId === stopId)) fail("not-found", "This stop is outside the selected run.");
      const ref = workFor(company, stopId);
      const [workSnapshot, stopSnapshot, receipt] = await Promise.all([tx.get(ref), tx.get(company.collection("serviceStops").doc(stopId)),
        tx.get(payRun(company, runId).collection("results").doc(stopId))]);
      const work = workSnapshot.data(), stop = stopSnapshot.data();
      if (work?.source !== SOURCE || work.requestId !== runId || stop?.completionWorkRequestId !== runId || stop.operationStatus !== "Finished") {
        fail("failed-precondition", "This completion was changed. Review the current service stop.");
      }
      if (statusFor(work, now(), receipt.data()?.attempt === work.attempts ? receipt.data().pay : null) !== "failed") return;
      tx.update(ref, { status: "queued", queuedAt: serverTimestamp(), retriedByUserId: actor.uid, sendServiceReport: false,
        startedAt: null, errorMessages: [], result: null });
      tx.update(stopSnapshot.ref, { completionWorkStatus: "queued" });
    });
    return status(company, runId);
  }

  async function overridePay(company, options, request) {
    const runId = documentId(options.runId, "Run");
    const stopId = documentId(options.stopId, "Service stop");
    const { amountCents } = options;
    const reason = typeof options.reason === "string" ? options.reason.trim() : "";
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || !reason || reason.length > 500) {
      fail("invalid-argument", "Enter a positive override amount and a reason of up to 500 characters.");
    }
    const stopRef = company.collection("serviceStops").doc(stopId);
    const lines = company.collection("technicianPayLineItems");
    const overrideRef = lines.doc(`stop_review_override_${fingerprint([runId, stopId])}`);
    return db.runTransaction(async tx => {
      const actor = await authorize(tx, request, company.id, true);
      if (!can(actor, "424")) fail("permission-denied", "Manage Payroll access is required to approve an override.");
      const run = await getRun(company, runId, tx);
      if (!run.items.some(item => item.stopId === stopId)) fail("not-found", "This stop is outside the selected run.");
      const [stopSnap, workSnap, paySnap, settings, companyWide, reset] = await Promise.all([
        tx.get(stopRef), tx.get(workFor(company, stopId)), tx.get(lines.where("serviceStopId", "==", stopId)),
        tx.get(company.collection("paySettings").doc("main")), tx.get(company.collection("settings").doc("companyWide")),
        tx.get(resetFor(company)),
      ]);
      const stop = stopSnap.data();
      const work = workSnap.data();
      if (!stop || stop.completionWorkRequestId !== runId || work?.source !== SOURCE || work.requestId !== runId ||
        !["completed", "completedWithErrors"].includes(work.status) || !finished({ status: stop.operationStatus || stop.status })) {
        fail("failed-precondition", "This stop’s completion changed or is still processing. Refresh the review before approving pay.");
      }
      const technicianId = asId(stop.techId || stop.technicianId);
      if (!technicianId) fail("failed-precondition", "Assign a technician on the service stop before approving pay.");
      const completionDate = date(stop.completedAt || stop.finishedAt || stop.endTime || stop.serviceDate);
      const resetState = reset.data();
      const resetAt = date(resetState?.laborHistoryResetAt);
      if (!completionDate || (resetAt && completionDate <= resetAt) || (resetState?.activeRequestId && ["all", "laborHistory", "payrollSettings"].includes(resetState.activeScope))) {
        fail("failed-precondition", "This stop is in closed payroll history or payroll is being reset.");
      }
      if ([settings.data(), companyWide.data()].some(value => value && (value.payrollEnabled === false || value.companyPayrollEnabled === false || value.payrollDisabled === true))) {
        fail("failed-precondition", "Payroll is disabled in company settings.");
      }
      if (stop.employeePayBasis === "hourly") fail("failed-precondition", "This employee is paid through tracked shift hours.");

      const existing = paySnap.docs.filter(snap => snap.data().calculationStatus !== "voided" && !snap.data().voidedAt);
      const previous = existing.find(snap => snap.id === overrideRef.id)?.data();
      if (previous?.totalAmountCents === amountCents && previous.notes === reason && previous.approvedByUserId === actor.uid) {
        return { lineId: overrideRef.id };
      }
      if (existing.some(snap => {
        const line = snap.data();
        return line.approvedAt || line.paidAt || line.payStatementId || line.exportBatchId ||
          ["approved", "paid", "adjusted"].includes(line.calculationStatus) || Number(line.totalAmountCents);
      })) fail("failed-precondition", "This stop already has payable or locked earnings. Review those lines before changing pay.");

      const component = `stop:${stopId}:base`;
      const placeholders = existing.filter(snap => {
        const line = snap.data();
        return !isTaskPayLine(line) && line.payrollSource !== "workOfferIncentive" &&
          (!line.payrollComponentId || line.payrollComponentId === component);
      });
      if (existing.length !== placeholders.length || placeholders.length > 399 || stop.payrollReconcileConflictIds?.length) {
        fail("failed-precondition", "Other payroll issues on this stop must be reviewed before overriding its pay.");
      }
      const approvedAt = now();
      const payTypeId = asId(stop.payTypeId || stop.payWorkTypeId || stop.workTypeId || stop.estimatedPayLines?.[0]?.payTypeId) || null;
      const title = stop.type || "Service stop";
      tx.create(overrideRef, {
        companyId: company.id, technicianId, technicianName: stop.tech || stop.technicianName || "", source: "manualAdjustment",
        payrollSource: "manualAdjustment", payrollMode: "custom", payrollComponentId: component, payrollStopReviewOverride: true,
        serviceStopId: stopId, jobId: asId(stop.jobId) || null, customerId: asId(stop.customerId) || null,
        customerName: stop.customerName || null, serviceLocationId: asId(stop.serviceLocationId) || null,
        serviceStopTypeName: title, title, displayTitle: `${title} · Pay override`, payTypeId,
        workTypeId: payTypeId, payTypeName: stop.payTypeName || null, workTypeName: stop.payTypeName || null,
        completedDate: completionDate, calculatedAt: approvedAt, rateAmountCents: amountCents, totalAmountCents: amountCents,
        rateType: "manual", payBasis: "manualAdjustment", quantity: 1, quantityUnit: "each", calculationStatus: "approved",
        approvedAt, approvedByUserId: actor.uid, notes: reason, adminReviewNotes: reason,
      });
      for (const placeholder of placeholders) {
        tx.update(placeholder.ref, { calculationStatus: "voided", voidedAt: approvedAt, voidedByUserId: actor.uid,
          voidReason: "supersededByApprovedStopOverride", autoReconciled: true });
      }
      return { lineId: overrideRef.id };
    });
  }

  return async request => {
    const options = request.data || {};
    const companyId = documentId(options.companyId, "Company");
    const actor = await authorize(reader, request, companyId, ["finish", "retry"].includes(options.action));
    const company = db.collection("companies").doc(companyId);
    switch (options.action) {
      case "preview": return preview(company, options, actor);
      case "finish": return finish(company, options, request);
      case "status": return status(company, documentId(options.runId, "Run"));
      case "clearClosedHistory": return clearClosedHistory(company, options, request);
      case "retry": return retry(company, options, request);
      case "overridePay": return overridePay(company, options, request);
      default: fail("invalid-argument", "Choose a payroll stop completion action.");
    }
  };
}

module.exports = { createPayrollStopCompletion, SOURCE, COMPANY_ID };
