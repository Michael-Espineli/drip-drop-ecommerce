const { calculatePayLines, reconcilePayLines, isNormalPayrollRouteStop, isTaskPayLine, canClearZeroTask } = require("./payrollCalculation");
const { createPayrollRefreshQueue, rateScopes, matchesScopes } = require("./payrollRefreshQueue");
const { operationalTask } = require("./taskFields");
const { loadPayrollBodyOfWaterScope } = require("./payrollBodyOfWaterScope");
const { loadRouteStopPayRule } = require("./routeStopPay");
const { employeePayBasis, hourlyPayrollFlag, isEmployee, scheduleRef } = require("./employeePayroll");
const { date: workDate } = require("./routeState");
const { actualEnd, reopenPatch } = require("./serviceStopTransitions");
const { resetStateRef, skipPayrollSettingsResetEvent } = require("./companyBillingResetState");
const { companyActor, can, documentId, fail } = require("./companyActor");

const data = (snap) => snap.exists ? { ...snap.data(), id: snap.id } : null;
const rows = (snap) => snap.docs.map((doc) => ({ ...doc.data(), id: doc.id }));
const id = (value) => String(typeof value === "object" ? value?.id || "" : value || "").trim();
const payKeys = ["status", "operationStatus", "techId", "tech", "workerId", "workerName", "workerType", "serviceDate", "startTime", "startedAt", "completedAt", "finishedAt", "endTime",
  "jobId", "jobTaskId", "workOrderTaskId", "serviceStopId", "typeId", "type", "payTypeId", "payTypeName", "payWorkTypeId", "workTypeId",
  "contractedRate", "manualPayOverrideCents", "manualPayOverrideNotes", "payrollMode", "payrollStackBehavior", "payQuantity",
  "recurringServiceStopId", "recurringStopId", "serviceStopTypeUseCaseRawValue", "category", "otherCompany", "laborContractId", "contractedCompanyId",
  "workerAssignmentMode", "payrollAgreement", "workOfferId", "workOfferClaimId", "estimatedTime", "estimatedMinutes", "estimatedDuration", "actualTime", "duration", "bodyOfWaterIds", "bodyOfWaterId", "bodyOfWaterCount",
  "serviceLocationIds", "serviceLocationId", "serviceLocationCount", "payrollBaseAmountCents", "defaultWorkTypeIds", "name", "description"];
const signature = (record) => JSON.stringify(payKeys.map((key) => record?.[key] ?? null));
const changed = (before, after) => signature(before) !== signature(after);

// Compare generated values with stored Firestore values without treating a new
// calculation timestamp (including one inside a preview) as a payroll change.
const comparable = value => {
  if (value?.toMillis) return value.toMillis();
  if (value instanceof Date) return value.getTime();
  if (Array.isArray(value)) return value.map(comparable);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).filter(key => key !== "calculatedAt").sort().map(key => [key, comparable(value[key])]));
  return value ?? null;
};
const equal = (a, b) => JSON.stringify(comparable(a)) === JSON.stringify(comparable(b));
const BULK_FINISH_SOURCE = "payroll_setup_bulk_finish";
const visitStatus = stop => String(stop?.operationStatus || stop?.status || "").trim().toLowerCase();
const visitFinished = stop => ["finished", "completed", "complete", "done"].includes(visitStatus(stop));
const editableLineStatuses = ["pending", "calculated", "needsReview", "approved"];
const canEditLinePay = line => editableLineStatuses.includes(line.calculationStatus) &&
  !line.paidAt && !line.voidedAt && !line.payStatementId && !line.exportBatchId && !line.statementLineChangedAt;

function summarizeStopPay(lines, result) {
  return {
    ...result,
    lineItems: lines.filter(line => line.calculationStatus !== "voided").map(line => ({
      id: line.id,
      title: line.displayTitle || line.title || line.taskName || "Work pay",
      technicianId: line.technicianId || "",
      technicianName: line.technicianName || "",
      completedDateMillis: new Date(comparable(line.completedDate)).getTime() || null,
      rateAmountCents: line.rateAmountCents ?? 0,
      rateType: line.rateType || "",
      quantity: line.quantity ?? 0,
      quantityUnit: line.quantityUnit || "",
      totalAmountCents: line.totalAmountCents ?? 0,
      calculationStatus: line.calculationStatus || "",
      notes: line.notes || "",
    })),
  };
}

function createPayrollWorkflow(db, options = {}) {
  const company = (companyId) => db.collection("companies").doc(companyId);
  const refreshQueue = createPayrollRefreshQueue(db, { reconcileStop, reconcileJob,
    loadContext: companyId => context({ get: ref => ref.get() }, company(companyId)) }, options);
  const currentLines = (existing, writes) => [...new Map([...existing, ...writes].map(line => [line.id, line])).values()];
  const component = line => line.payrollComponentId || (line.jobId && line.jobTaskId ? `job:${id(line.jobId)}:task:${line.jobTaskId}`
    : line.serviceStopTaskId ? `stop:${line.serviceStopId}:task:${line.serviceStopTaskId}` : `stop:${line.serviceStopId}:base`);
  const isBaseStopLine = line => Boolean(line?.serviceStopId && component(line) === `stop:${line.serviceStopId}:base` &&
    !isTaskPayLine(line) && ["serviceStop", "manualAdjustment"].includes(line.source) &&
    (!line.payrollSource || ["serviceStop", "manualAdjustment"].includes(line.payrollSource)));
  const removeClearedZeroTasks = (generated, existing) => generated.filter(line => !(line.totalAmountCents === 0 &&
    existing.some(old => old.zeroDollarTaskCleared && old.calculationStatus === "voided" &&
      (old.id === line.id || component(old) === component(line)))));

  async function clearZeroDollarTasks(request) {
    const { HttpsError } = require('./appErrors');
    const fail = (code, message) => { throw new HttpsError(code, message); };
    const uid = request.auth?.uid;
    if (!uid) fail("unauthenticated", "Sign in to clear payroll tasks.");
    const { companyId, lineItemIds } = request.data || {};
    const validId = value => typeof value === "string" && value.trim() === value && value.length > 0 && value.length <= 1500 && ![".", ".."].includes(value) && !value.includes("/");
    if (!validId(companyId) || !Array.isArray(lineItemIds) || !lineItemIds.length || lineItemIds.length > 200 || !lineItemIds.every(validId)) {
      fail("invalid-argument", "Choose a company and up to 200 zero-dollar task lines.");
    }
    return db.runTransaction(async transaction => {
      const companyRef = company(companyId);
      const [owner, access] = await Promise.all([transaction.get(companyRef),
        transaction.get(db.collection("users").doc(uid).collection("userAccess").doc(companyId))]);
      const membership = access.data() || {};
      const active = access.exists && membership.active !== false && membership.isActive !== false && membership.revoked !== true &&
        !["inactive", "revoked", "past", "deleted", "declined", "pending", "invited", "rejected", "cancelled", "canceled", "expired"].includes(String(membership.status || membership.userStatus || membership.companyUserStatus || "").trim().toLowerCase());
      if (!owner.exists || owner.data().ownerId !== uid && !active) fail("permission-denied", "Active company payroll access is required.");
      const role = active && validId(membership.roleId) ? await transaction.get(companyRef.collection("roles").doc(membership.roleId)) : null;
      const administrator = owner.data().ownerId === uid || ["owner", "admin", "manager"].includes(String(membership.roleName || "").trim().toLowerCase());
      if (!administrator && !(role?.data()?.permissionIdList || []).map(String).includes("424")) fail("permission-denied", "Manage Payroll permission is required to clear tasks.");
      const ids = [...new Set(lineItemIds)];
      const snapshots = await Promise.all(ids.map(value => transaction.get(companyRef.collection("technicianPayLineItems").doc(value))));
      const now = new Date();
      const updates = [];
      snapshots.forEach(snap => {
        const line = snap.data();
        if (!snap.exists || line.companyId && line.companyId !== companyId) fail("failed-precondition", "A selected payroll task is no longer available. Reload the page.");
        if (line.calculationStatus === "voided" && line.zeroDollarTaskCleared) return;
        if (!canClearZeroTask(line)) fail("failed-precondition", "Only unpaid $0 task lines outside statements and exports can be cleared. Reload and review the selected tasks.");
        updates.push({ id: snap.id, calculationStatus: "voided", voidReason: "adminVoided", autoReconciled: false,
          zeroDollarTaskCleared: true, voidedAt: now, voidedByUserId: uid,
          adminReviewNotes: [line.adminReviewNotes, "Reviewed $0 task: no additional task pay. Cleared from payroll."].filter(Boolean).join("\n") });
      });
      updates.forEach(({ id: lineId, ...payload }) => transaction.set(companyRef.collection("technicianPayLineItems").doc(lineId), payload, { merge: true }));
      return { clearedLineItemIds: ids, updates: updates.map(({ voidedAt, ...line }) => ({ ...line, voidedAtMillis: voidedAt.getTime() })) };
    });
  }
  async function acceptedAgreement(transaction, companyRef, record, cache) {
    if (!record) return record;
    const reference = record.payrollAgreement;
    const offerId = record.workOfferId || reference?.offerId;
    const unagreed = { ...record, payrollAgreement: null };
    if (!offerId) return unagreed;
    if (!cache.has(offerId)) cache.set(offerId, transaction.get(companyRef.collection("workOffers").doc(offerId)));
    const snap = await cache.get(offerId), offer = snap.exists ? snap.data() : null;
    const claimId = record.workOfferClaimId || reference?.claimId;
    const claim = (offer?.claims || []).find(v => v.id === claimId || !claimId && v.workerId === (record.techId || record.technicianId));
    if (!claim || !["Accepted", "Scheduled", "In Progress", "Completed"].includes(claim.status)) return unagreed;
    if (!(claim.stopIds || []).includes(record.id) && claim.serviceStopId !== record.id) return unagreed;
    const terms = { ...claim.agreement, claimId: claim.id, completionReady: claim.status === "Completed", incentiveReady: claim.status === "Completed", incentivePaymentStopId:claim.stopIds?.[0] || claim.serviceStopId || null };
    terms.rateDate = offer.scopeSnapshot?.stops?.find(v=>v.id===record.id)?.serviceDate || terms.rateDate;
    const originalScope = terms.scopeStopIds || claim.stopIds || [];
    if (terms.paySource === "Task Contracted Rates") {
      terms.fixedAmountCents = Number(terms.baseCents || 0);
    }
    const flat = Number(terms.incentive?.amountCents || 0);
    terms.flatIncentiveClaimCents = originalScope.length ? (claim.stopIds || []).reduce((sum,value)=>{const index=originalScope.indexOf(value);return sum+(index<0?0:Math.floor(flat/originalScope.length)+(index<flat%originalScope.length?1:0));},0) : flat;

    const scope = terms.scopeStopIds || claim.stopIds;
    if (scope?.length) {
      const index = scope.indexOf(record.id), count = scope.length;
      const portion = value => Math.floor(value / count) + (index >= 0 && index < value % count ? 1 : 0);
      terms.fixedAmountCents = portion(terms.fixedAmountCents || 0);
      terms.incentiveCents = terms.incentive?.type === "flat" ? portion(terms.incentive.amountCents || 0) : 0;
    }
    return { ...record, payrollAgreement: terms };
  }
  async function context(transaction, companyRef, cached) {
    // Flags stay inside each transaction so disabling payroll takes effect even
    // while a batch is running. The much larger catalogs are reused per page.
    if (cached) {
      const [settings, wide] = await Promise.all([transaction.get(companyRef.collection("paySettings").doc("main")),
        transaction.get(companyRef.collection("settings").doc("companyWide"))]);
      const paySettings = settings.data() || {};
      if (wide.exists && (wide.data().payrollEnabled === false || wide.data().companyPayrollEnabled === false || wide.data().payrollDisabled === true)) paySettings.payrollEnabled = false;
      return { ...cached, settings: paySettings };
    }
    const [settings, wide, canonical, legacyWork, legacyStops, rates, users] = await Promise.all([
      transaction.get(companyRef.collection("paySettings").doc("main")),
      transaction.get(companyRef.collection("settings").doc("companyWide")),
      transaction.get(companyRef.collection("companyPayTypes")),
      transaction.get(companyRef.collection("companyWorkTypes")),
      transaction.get(companyRef.collection("companyServiceStopTypes")),
      transaction.get(companyRef.collection("technicianRates")),
      transaction.get(companyRef.collection("companyUsers")),
    ]);
    const types = new Map(rows(legacyWork).map((row) => [row.id, row]));
    rows(canonical).forEach((row) => types.set(row.id, row));
    const stopTypes = new Map(rows(legacyStops).map((row) => [row.id, row]));
    const paySettings = { ...(settings.exists ? settings.data() : {}) };
    if (wide.exists && (wide.data().payrollEnabled === false || wide.data().companyPayrollEnabled === false || wide.data().payrollDisabled === true)) paySettings.payrollEnabled = false;
    return { settings: paySettings, workTypes: [...types.values()], rates: rows(rates), workers: rows(users), stopTypes };
  }
  function apply(transaction, companyRef, result, existing) {
    const previous = new Map(existing.map(line => [line.id, line]));
    result.writes = result.writes.filter(line => {
      const old = previous.get(line.id);
      return !old || Object.entries(line).some(([key, value]) => key !== "calculatedAt" && !equal(old[key], value));
    });
    if (result.writes.length > 450) throw new Error("Payroll scope exceeds the atomic reconciliation limit. Split this work into visits.");
    result.writes.forEach((line) => transaction.set(companyRef.collection("technicianPayLineItems").doc(line.id), line, { merge: true }));
  }
  function saveSummary(transaction, ref, previous, summary) {
    if (!previous.payrollLastProcessedAt || Object.entries(summary).some(([key, value]) => !equal(previous[key], value))) {
      transaction.set(ref, { ...summary, payrollLastProcessedAt: new Date() }, { merge: true });
    }
  }
  async function reconcileStop(companyId, stopId, { ratesChanged = false, scopes, loadBatchContext, simulation, includeLineItems = false,
    lineEdit, transaction: existingTransaction } = {}) {
    const companyRef = company(companyId);
    const stopRef = companyRef.collection("serviceStops").doc(stopId);
    const reconcile = async transaction => {
      const [stopSnap, resetState] = await Promise.all([
        transaction.get(stopRef), transaction.get(resetStateRef(db, companyId)),
      ]);
      let stop = data(stopSnap);
      if (!matchesScopes(stop || { id: stopId }, scopes)) return { skippedUnchangedScope: true };
      const resetAt = workDate(resetState.data()?.laborHistoryResetAt);
      const completionDate = workDate(stop?.endTime || stop?.completedAt || stop?.finishedAt || stop?.serviceDate || stopSnap.createTime);
      const isHistorical = resetAt && completionDate && completionDate <= resetAt &&
        [stop?.operationStatus, stop?.status].some(status => ["finished", "completed", "complete", "done"].includes(String(status || "").toLowerCase()));
      const paySnap = await transaction.get(companyRef.collection("technicianPayLineItems").where("serviceStopId", "==", stopId));
      if (isHistorical && !simulation) {
        if (lineEdit) fail("failed-precondition", "This stop is in closed payroll history.");
        const result = { generatedLineItemCount: 0, savedLineItemCount: 0, needsReviewCount: 0, conflictLineItemIds: [], skippedHistoricalWork: true };
        return includeLineItems ? summarizeStopPay(rows(paySnap), result) : result;
      }
      if (ratesChanged && stop && ["finished", "completed", "complete", "done"].includes(String(stop.status || stop.operationStatus || "").toLowerCase()) && !stop.payrollLastProcessedAt && paySnap.empty) {
        return { generatedLineItemCount: 0, savedLineItemCount: 0, needsReviewCount: 0, conflictLineItemIds: [], skippedHistoricalWork: true };
      }
      const tasksSnap = await transaction.get(stopRef.collection("tasks"));
      const ctx = await context(transaction, companyRef, loadBatchContext ? await loadBatchContext() : null);
      if (ctx.settings.payrollEnabled === false || ctx.settings.companyPayrollEnabled === false || ctx.settings.payrollDisabled === true) {
        if (lineEdit) fail("failed-precondition", "Enable payroll before changing stop pay.");
        if (stop && !simulation) saveSummary(transaction, stopRef, stop, { estimatedPayCents: 0, estimatedPayLines: [], estimatedPayNeedsReview: false, payrollReconcileStatus: "disabled" });
        const result = { generatedLineItemCount: 0, savedLineItemCount: 0, needsReviewCount: 0, conflictLineItemIds: [], payrollDisabled: true };
        return includeLineItems ? summarizeStopPay([], result) : result;
      }
      const agreementCache = new Map();
      if (simulation && stop) stop = { ...stop, ...simulation.stop };
      const workerId = id(stop?.techId || stop?.technicianId);
      const worker = ctx.workers.find(value => (value.userId || value.id) === workerId);
      const [scheduleSnap, hourlyFlag] = isEmployee(worker)
        ? await Promise.all([transaction.get(scheduleRef(companyRef)), transaction.get(hourlyPayrollFlag(db))])
        : [];
      const schedule = scheduleSnap?.data();
      const started = workDate(stop?.startTime || stop?.startedAt || stop?.completedAt || stop?.endTime);
      let employeeBasis = employeePayBasis(schedule, worker, started || stop?.serviceDate, workerId, hourlyFlag?.data()?.enabled === true);
      if (started && (schedule?.employeeHistory?.length || schedule?.employeeOverrides?.[workerId]?.length)) {
        const recent = await transaction.get(companyRef.collection("shifts").where("techId", "==", workerId)
          .where("startTime", "<=", started).orderBy("startTime", "desc").limit(1));
        const shift = recent.docs[0]?.data();
        if (shift && Object.hasOwn(shift, "employeePayBasis") && (shift.isCurrent || workDate(shift.endTime) >= started)) {
          employeeBasis = shift.employeePayBasis;
        }
      }
      if (!simulation && stop?.employeePayBasis === "hourly" && !hourlyFlag?.data()?.enabled) employeeBasis = "hourly";
      if (employeeBasis === "hourly") stop = { ...stop, employeePayBasis: "hourly", payrollAgreement: null };
      else {
        stop = await acceptedAgreement(transaction, companyRef, stop, agreementCache);
        if (employeeBasis) stop = { ...stop, employeePayBasis: employeeBasis };
      }
      if (lineEdit) {
        if (!stop || !visitFinished(stop) || workerId !== id(lineEdit.line.technicianId)) {
          fail("failed-precondition", "The stop or its assigned technician changed. Reload the payroll line and review the current stop.");
        }
        if (employeeBasis === "hourly" || stop.payrollAgreement || stop.workOfferId || stop.workOfferClaimId) {
          fail("failed-precondition", "This stop is paid through shift hours or an accepted work offer.");
        }
        stop = { ...stop, ...lineEdit.stopPatch };
      }
      const tasks = rows(tasksSnap).map(task => ({ ...task, ...simulation?.tasks.get(task.id) }));
      const jobId = id(stop?.jobId);
      const jobPaySnap = jobId ? await transaction.get(companyRef.collection("technicianPayLineItems").where("jobId", "==", jobId)) : null;
      if (stop) {
        const legacyType = ctx.stopTypes.get(stop.typeId);
        if (!stop.payTypeId && !ctx.workTypes.some((type) => type.id === stop.typeId)) stop.defaultWorkTypeIds = legacyType?.defaultWorkTypeIds || [];
      }
      const [bodyOfWaterIdsByServiceLocation, routeStopPayRule] = await Promise.all([
        employeeBasis === "hourly" ? {} : loadPayrollBodyOfWaterScope(transaction, companyRef, [stop, ...tasks], ctx.rates),
        employeeBasis !== "hourly" && stop && isNormalPayrollRouteStop(stop) ? loadRouteStopPayRule(transaction, companyRef, stop) : null,
      ]);
      const input = { ...ctx, companyId, bodyOfWaterIdsByServiceLocation, routeStopPayRule, serviceStop: stop || { id: stopId, operationStatus: "Deleted" }, tasks: stop ? tasks : [] };
      const offerPaySnaps = await Promise.all([...agreementCache.keys()].map(value=>transaction.get(companyRef.collection("technicianPayLineItems").where("workOfferId","==",value))));
      const generated = calculatePayLines({...input, payHistory:offerPaySnaps.flatMap(rows)});
      const components = new Set(generated.map((line) => line.payrollComponentId));
      const jobLines = jobPaySnap ? rows(jobPaySnap) : [];
      const existing = new Map(rows(paySnap).map((line) => [line.id, line]));
      jobLines.filter((line) => components.has(line.payrollComponentId)).forEach((line) => existing.set(line.id, line));
      const linkedTaskIds = new Set(tasks.map((task) => id(task.jobTaskId || task.workOrderTaskId)).filter(Boolean));
      const relatedTaskHistory = jobLines.filter((line) => !line.serviceStopId && isTaskPayLine(line)
        && (linkedTaskIds.has(id(line.jobTaskId || line.sourceTaskId))
          || (stop?.workOfferId && line.workOfferId === stop.workOfferId
            && (!line.workOfferClaimId || line.workOfferClaimId === stop.workOfferClaimId))));
      const originalLines = [...existing.values()];
      const linesForReconciliation = lineEdit ? originalLines.map(line => line.id === lineEdit.line.id
        ? { ...line, calculationStatus: "calculated", approvedAt: null, approvedByUserId: null } : line) : originalLines;
      const result = reconcilePayLines({
        generated, existing: linesForReconciliation, relatedTaskHistory,
        ...(lineEdit ? { voidReason: "payrollLineRecalculated" } : {}),
        preserveCalculated: ratesChanged && ctx.settings.recalculateUnapprovedPayWhenRatesChange === false,
      });
      const editedBaseLine = lineEdit ? generated.find(isBaseStopLine) : null;
      if (lineEdit) {
        if (result.conflicts.length || (editedBaseLine && !result.writes.some(line => line.id === editedBaseLine.id && line.calculationStatus !== "voided"))) {
          fail("failed-precondition", "This stop has protected payroll lines. Review its payroll history before changing pay.");
        }
        for (const line of result.writes) {
          if (line.id === lineEdit.line.id || line.id === editedBaseLine?.id) {
            Object.assign(line, lineEdit.audit);
          }
          if (line.id === editedBaseLine?.id && line.id !== lineEdit.line.id && lineEdit.line.adminReviewNotes) {
            line.adminReviewNotes = [...new Set([line.adminReviewNotes, lineEdit.line.adminReviewNotes].filter(Boolean))].join("\n");
          }
        }
        transaction.update(stopRef, { ...lineEdit.stopPatch, payEditedByUserId: lineEdit.audit.payEditedByUserId,
          updatedAt: lineEdit.audit.payEditedAt });
      }
      if (!simulation) apply(transaction, companyRef, result, originalLines);
      const resultingLines = currentLines(originalLines, result.writes);
      const needsReview = resultingLines.filter((line) => line.calculationStatus === "needsReview").length;
      if (stop && !simulation) {
        const preview = removeClearedZeroTasks(calculatePayLines({ ...input, mode: "preview" }), [...existing.values()]);
        saveSummary(transaction, stopRef, stopSnap.data(), {
          ...(employeeBasis || stopSnap.data()?.employeePayBasis ? { employeePayBasis: employeeBasis } : {}),
          estimatedPayCents: preview.reduce((sum, line) => sum + line.totalAmountCents, 0),
          estimatedPayLines: preview, estimatedPayNeedsReview: preview.some((line) => line.calculationStatus === "needsReview"),
          payrollReconcileStatus: result.conflicts.length ? "adjustmentRequired" : needsReview ? "needsReview" : "current",
          payrollReconcileConflictIds: result.conflicts, payrollNeedsReviewCount: needsReview,
        });
      }
      const summary = { generatedLineItemCount: generated.length, savedLineItemCount: simulation ? 0 : result.writes.length,
        needsReviewCount: needsReview, conflictLineItemIds: result.conflicts };
      if (lineEdit) return { lineItemId: editedBaseLine?.id || lineEdit.line.id, noPay: !editedBaseLine };
      return includeLineItems ? summarizeStopPay(resultingLines, summary) : summary;
    };
    return existingTransaction ? reconcile(existingTransaction) : db.runTransaction(reconcile, simulation ? { readOnly: true } : undefined);
  }
  async function reconcileJob(companyId, jobId, { ratesChanged = false, scopes, loadBatchContext } = {}) {
    if (scopes?.length && !scopes.some(scope => scope.kind === "company")) return { skippedUnchangedScope: true };
    const companyRef = company(companyId);
    const jobRef = companyRef.collection("workOrders").doc(jobId);
    return db.runTransaction(async (transaction) => {
      const [jobSnap, paySnap] = await Promise.all([transaction.get(jobRef),
        transaction.get(companyRef.collection("technicianPayLineItems").where("jobId", "==", jobId))]);
      const job = data(jobSnap);
      if (ratesChanged && job && !job.payrollLastProcessedAt && paySnap.empty) {
        return { generatedLineItemCount: 0, savedLineItemCount: 0, needsReviewCount: 0, conflictLineItemIds: [], skippedHistoricalWork: true };
      }
      const ctx = await context(transaction, companyRef, loadBatchContext ? await loadBatchContext() : null);
      if (ctx.settings.payrollEnabled === false || ctx.settings.companyPayrollEnabled === false || ctx.settings.payrollDisabled === true) {
        if (job) saveSummary(transaction, jobRef, job, { payrollReconcileStatus: "disabled" });
        return { generatedLineItemCount: 0, savedLineItemCount: 0, needsReviewCount: 0, conflictLineItemIds: [], payrollDisabled: true };
      }
      const existing = rows(paySnap).filter((line) => !line.serviceStopId &&
        (isTaskPayLine(line) || line.payrollSource === "workOfferIncentive"));
      const result = reconcilePayLines({ existing, voidReason: "taskPayRetired" });
      apply(transaction, companyRef, result, existing);
      const needsReview = currentLines(existing, result.writes).filter((line) => line.calculationStatus === "needsReview").length;
      if (job) saveSummary(transaction, jobRef, job, { payrollReconcileStatus: result.conflicts.length ? "adjustmentRequired" : needsReview ? "needsReview" : "current",
        payrollReconcileConflictIds: result.conflicts, payrollNeedsReviewCount: needsReview });
      return { generatedLineItemCount: 0, savedLineItemCount: result.writes.length, needsReviewCount: needsReview, conflictLineItemIds: result.conflicts };
    });
  }
  async function syncJobTask(companyId, jobId, taskId, task, detached = false) {
    const stopId = id(task?.serviceStopId);
    if (!stopId || !task) return;
    const stopRef = company(companyId).collection("serviceStops").doc(stopId);
    await db.runTransaction(async (transaction) => {
      const [stop, a, b] = await Promise.all([transaction.get(stopRef),
        transaction.get(stopRef.collection("tasks").where("jobTaskId", "==", taskId)),
        transaction.get(stopRef.collection("tasks").where("workOrderTaskId", "==", taskId))]);
      if (!stop.exists) return;
      const matches = new Map([...a.docs, ...b.docs].map((doc) => [doc.id, doc]));
      matches.forEach((doc) => {
        const existing = doc.data();
        if (existing.movedToServiceStopId) return;
        const updates = detached ? { status: "Deleted", payrollSourceDetached: true } : operationalTask(Object.fromEntries(payKeys.filter((key) => !["serviceStopId", "jobId", "jobTaskId", "workOrderTaskId", "workerId", "workerName", "workerType", "operationStatus", "serviceDate"].includes(key) && task[key] !== undefined).map((key) => [key, task[key]])));
        if (!detached && task.workerId) Object.assign(updates, { workerId: task.workerId, workerName: task.workerName || "", workerType: task.workerType || existing.workerType || "Not Assigned",
          workerAssignmentMode: task.workerAssignmentMode === "task" || task.workerId !== id(stop.data().techId || stop.data().technicianId) ? "task" : "stop" });
        if (changed(existing, { ...existing, ...updates })) transaction.set(doc.ref, updates, { merge: true });
      });
    });
  }
  async function syncStopAssignment(companyId, stopId, before, after) {
    const previousWorker = id(before?.techId || before?.technicianId);
    const nextWorker = id(after?.techId || after?.technicianId);
    if (!before || !after || previousWorker === nextWorker) return;
    const companyRef = company(companyId), stopRef = companyRef.collection("serviceStops").doc(stopId);
    await db.runTransaction(async (transaction) => {
      // Re-read the stop because trigger deliveries can arrive after a newer assignment.
      const [fresh, tasks] = await Promise.all([transaction.get(stopRef), transaction.get(stopRef.collection("tasks"))]);
      if (!fresh.exists) return;
      const currentWorker = id(fresh.data().techId || fresh.data().technicianId);
      const inherited = tasks.docs.filter((doc) => { const task = doc.data(); return !["finished", "completed", "done"].includes(String(task.status || "").toLowerCase()) && task.workerAssignmentMode !== "task" && (!task.workerId || task.workerId === previousWorker || task.workerAssignmentMode === "stop"); });
      const jobId = id(fresh.data().jobId);
      const jobTasks = await Promise.all(inherited.map((doc) => {
        const taskId = id(doc.data().jobTaskId || doc.data().workOrderTaskId);
        return jobId && taskId ? transaction.get(companyRef.collection("workOrders").doc(jobId).collection("tasks").doc(taskId)) : null;
      }));
      if (inherited.length * 2 > 450) throw new Error("Too many tasks to reassign atomically. Split this work into visits.");
      const updates = { workerId: currentWorker, workerName: fresh.data().tech || fresh.data().technicianName || "", workerAssignmentMode: "stop" };
      inherited.forEach((doc, index) => {
        transaction.set(doc.ref, updates, { merge: true });
        const task = jobTasks[index];
        if (task?.exists && id(task.data().serviceStopId) === stopId && task.data().workerAssignmentMode !== "task" && (!task.data().workerId || task.data().workerId === previousWorker || task.data().workerAssignmentMode === "stop")) transaction.set(task.ref, updates, { merge: true });
      });
    });
  }
  async function onStopWrite(event) {
    const before = event.data?.before?.exists ? event.data.before.data() : null;
    const after = event.data?.after?.exists ? event.data.after.data() : null;
    if (!changed(before, after)) return;
    if (before && after && visitStatus(before) !== visitStatus(after)) {
      await preserveLegacyVisitHistory(event.params.companyId, event.params.serviceStopId, before, after);
    }
    await syncStopAssignment(event.params.companyId, event.params.serviceStopId, before, after);
    if (after?.manualFinishSource === BULK_FINISH_SOURCE) {
      return refreshQueue.enqueue(event.params.companyId, event.id, [{ kind: "stop", stopId: event.params.serviceStopId }]);
    }
    await reconcileStop(event.params.companyId, event.params.serviceStopId);
  }
  async function preserveLegacyVisitHistory(companyId, stopId, before, after) {
    const reopening = visitFinished(before) && visitStatus(after) === "not finished" && !after.reopenedVisit;
    const finishing = visitStatus(before) === "not finished" && visitFinished(after) && (before.reopenedVisit || actualEnd(before));
    if (!reopening && !finishing) return;
    const stopRef = company(companyId).collection("serviceStops").doc(stopId);
    await db.runTransaction(async transaction => {
      const current = data(await transaction.get(stopRef));
      if (!current || current.followUpServiceStopId || current.agreementServiceHold || current.customerDeactivatedAt ||
          (current.assignmentRevision || 0) !== (after.assignmentRevision || 0) || current.techId !== after.techId ||
          !equal(current.serviceDate, after.serviceDate)) return;
      if (reopening && visitStatus(current) === "not finished" && !current.reopenedVisit) {
        transaction.update(stopRef, reopenPatch({ ...current, endTime: actualEnd(before) || workDate(before.serviceDate) }, new Date()));
      } else if (finishing && visitFinished(current)) {
        const previous = current.reopenedVisit || before.reopenedVisit || reopenPatch(before, new Date()).reopenedVisit;
        const endTime = previous.endTime;
        const patch = { reopenedVisit: previous, endTime, completedAt: endTime, finishedAt: endTime, duration: previous.duration };
        if (Object.entries(patch).some(([key, value]) => !equal(current[key], value))) transaction.update(stopRef, patch);
      }
    });
  }
  async function onStopTaskWrite(event) {
    const before = event.data?.before?.exists ? event.data.before.data() : null;
    const after = event.data?.after?.exists ? event.data.after.data() : null;
    if (!changed(before, after)) return;
    const { companyId, serviceStopId } = event.params;
    const companyRef = company(companyId);
    // Checklist updates can retire a legacy earning but never calculate a visit payment.
    await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(companyRef.collection("technicianPayLineItems").where("serviceStopId", "==", serviceStopId));
      const existing = rows(snapshot).filter(isTaskPayLine);
      if (existing.length) apply(transaction, companyRef, reconcilePayLines({ existing, voidReason: "taskPayRetired" }), existing);
    });
  }
  async function onJobTaskWrite(event) {
    const before = event.data?.before?.exists ? event.data.before.data() : null;
    const after = event.data?.after?.exists ? event.data.after.data() : null;
    if (!changed(before, after)) return;
    const { companyId, jobId, taskId } = event.params;
    if (before && id(before.serviceStopId) !== id(after?.serviceStopId)) await syncJobTask(companyId, jobId, taskId, before, true);
    await syncJobTask(companyId, jobId, taskId, after);
    await reconcileJob(companyId, jobId);
  }
  const processRefresh = refreshQueue.process;
  const onRouteStopPayWrite = event => refreshQueue.enqueue(event.params.companyId, event.id,
    [{ kind: "location", locationId: event.params.locationId }]);
  async function onRateWrite(event) {
    const before = event.data?.before?.exists ? event.data.before.data() : null;
    const after = event.data?.after?.exists ? event.data.after.data() : null;
    const keys = ["technicianId", "payTypeId", "workTypeId", "amountCents", "rateType", "payBasis", "status", "effectiveStartDate", "effectiveEndDate"];
    if (JSON.stringify(keys.map((key) => before?.[key] ?? null)) === JSON.stringify(keys.map((key) => after?.[key] ?? null))) return;
    if (await skipPayrollSettingsResetEvent(db, event)) return;
    await refreshQueue.enqueue(event.params.companyId, event.id, rateScopes(before, after));
  }
  async function onSettingsWrite(event) {
    const before = event.data?.before?.exists ? event.data.before.data() : null;
    const after = event.data?.after?.exists ? event.data.after.data() : null;
    const wide = event.data?.after?.ref?.path?.endsWith("settings/companyWide");
    const keys = wide ? ["payrollEnabled", "companyPayrollEnabled", "payrollDisabled"] : event.params.payTypeId
      ? ["name", "isActive", "active", "archived", "category", "defaultRateType", "defaultStackBehavior"]
      : ["payrollEnabled", "payMode", "routePaySource", "hourlyPaySource", "defaultStackBehavior", "recalculateUnapprovedPayWhenRatesChange"];
    if (JSON.stringify(keys.map((key) => before?.[key] ?? null)) === JSON.stringify(keys.map((key) => after?.[key] ?? null))) return;
    if (await skipPayrollSettingsResetEvent(db, event)) return;
    await refreshQueue.enqueue(event.params.companyId, event.id, [{ kind: "company" }]);
  }
  async function refreshRequestedStop(request) {
    const { HttpsError } = require('./appErrors');
    if (!request.auth?.uid) throw new HttpsError("unauthenticated", "Sign in to refresh payroll.");
    const { companyId, serviceStopId } = request.data || {};
    if (![companyId, serviceStopId].every((value) => typeof value === "string" && value.trim() && value.length <= 200 && !value.includes("/"))) {
      throw new HttpsError("invalid-argument", "Choose a company and service stop.");
    }
    const [owner, access, stop] = await Promise.all([company(companyId).get(),
      db.collection("users").doc(request.auth.uid).collection("userAccess").doc(companyId).get(),
      company(companyId).collection("serviceStops").doc(serviceStopId).get()]);
    if (!owner.exists || owner.data().ownerId !== request.auth.uid && !access.exists) throw new HttpsError("permission-denied", "You do not have access to this company.");
    if (!stop.exists) throw new HttpsError("not-found", "This service stop is no longer available.");
    // This endpoint calculates from stored work and setup only; callers cannot supply rates or earnings.
    return reconcileStop(companyId, serviceStopId);
  }
  async function updatePayrollLinePay(request) {
    const { companyId: requestedCompany, lineItemId, payTypeId, amountCents, expected } = request.data || {};
    const companyId = documentId(requestedCompany, "Company");
    documentId(lineItemId, "Payroll line");
    if (payTypeId !== undefined) documentId(payTypeId, "Pay type");
    if ((payTypeId === undefined && amountCents === undefined) ||
        (amountCents != null && (!Number.isSafeInteger(amountCents) || amountCents < 0)) ||
        !expected || !Number.isSafeInteger(expected.totalAmountCents) || typeof expected.payTypeId !== "string" ||
        typeof expected.technicianId !== "string" || !editableLineStatuses.includes(expected.calculationStatus)) {
      fail("invalid-argument", "Choose a pay type or enter a valid non-negative amount for the current payroll line.");
    }
    return db.runTransaction(async transaction => {
      const actor = await companyActor(db, transaction, companyId, request.auth?.uid, request.auth?.token);
      if (!can(actor, "424")) fail("permission-denied", "Manage Payroll access is required to edit line pay.");
      const companyRef = company(companyId);
      const lineRef = companyRef.collection("technicianPayLineItems").doc(lineItemId);
      const line = data(await transaction.get(lineRef));
      if (!line || (line.companyId && line.companyId !== companyId)) fail("not-found", "This payroll line is no longer available.");
      if (!canEditLinePay(line)) fail("failed-precondition", "This payroll line is paid, voided, exported, or linked to a statement.");
      if (Number(line.totalAmountCents || 0) !== expected.totalAmountCents || id(line.technicianId) !== expected.technicianId ||
          id(line.payTypeId || line.workTypeId) !== expected.payTypeId || line.calculationStatus !== expected.calculationStatus) {
        fail("failed-precondition", "This payroll line changed. Close the detail and inspect the current line before saving.");
      }
      const statements = await transaction.get(companyRef.collection("technicianPayStatements").where("lineItemIds", "array-contains", lineItemId).limit(1));
      if (!statements.empty) fail("failed-precondition", "Manage this line through its pay statement.");
      const stopLine = isBaseStopLine(line);
      const manualLine = !line.serviceStopId && !isTaskPayLine(line) && !line.shiftId && !line.activeRouteId && !line.workOfferId &&
        line.source === "manualAdjustment" && (!line.payrollSource || line.payrollSource === "manualAdjustment");
      if ((!stopLine && !manualLine) || (manualLine && amountCents === null)) {
        fail("failed-precondition", "Edit a service stop’s base pay or a standalone manual payroll line.");
      }
      let payTypeFields = {};
      if (payTypeId !== undefined) {
        const payType = data(await transaction.get(companyRef.collection("companyPayTypes").doc(payTypeId)));
        if (!payType || payType.isActive === false || payType.active === false || payType.archived === true) {
          fail("failed-precondition", "Choose an active company pay type.");
        }
        payTypeFields = { payTypeId, payTypeName: payType.name || payType.label || payTypeId };
      }
      const audit = { payEditedAt: new Date(), payEditedByUserId: actor.uid,
        ...(line.approvedAt || line.calculationStatus === "approved" ? { payEditPreviousApproval: {
          at: line.approvedAt || null, byUserId: line.approvedByUserId || null,
        } } : {}) };
      if (stopLine) {
        const stopPatch = { ...payTypeFields, ...(amountCents !== undefined ? {
          payrollMode: amountCents === null ? "automatic" : "custom",
          manualPayOverrideCents: amountCents,
        } : {}) };
        return reconcileStop(companyId, documentId(line.serviceStopId, "Service stop"), {
          transaction, lineEdit: { line, stopPatch, audit },
        });
      }
      transaction.update(lineRef, { ...audit,
        ...(payTypeId !== undefined ? { ...payTypeFields, workTypeId: payTypeId, workTypeName: payTypeFields.payTypeName } : {}),
        ...(amountCents !== undefined ? { totalAmountCents: amountCents, rateAmountCents: amountCents, rateId: null,
          rateType: "manual", payBasis: "manualAdjustment", quantity: 1, quantityUnit: "each", calculationNotes: null } : {}),
        calculationStatus: amountCents === undefined && line.calculationStatus === "needsReview" ? "needsReview" : "calculated",
        approvedAt: null, approvedByUserId: null,
      });
      return { lineItemId };
    });
  }
  async function reconcileOffer(companyId, offerId) {
    if (!offerId) return;
    const snap = await company(companyId).collection("workOffers").doc(offerId).get();
    if (!snap.exists) return;
    const offer = snap.data(), stopIds = new Set();
    for (const claim of offer.claims || []) {
      (claim.stopIds || []).forEach(value=>stopIds.add(value));
      if (claim.serviceStopId) stopIds.add(claim.serviceStopId);
    }
    for (const stopId of stopIds) await reconcileStop(companyId, stopId);
    if (offer.jobId) await reconcileJob(companyId, id(offer.jobId));
  }
  async function onOfferWrite(event) {
    const before=event.data?.before?.data(),after=event.data?.after?.data();
    const states=value=>JSON.stringify((value?.claims || []).map(v=>[v.id,v.status,v.stopIds,v.taskIds,v.serviceStopId]));
    if (states(before)===states(after)) return;
    return reconcileOffer(event.params.companyId,event.params.offerId);
  }
  async function onPayLineWrite(event) {
    const before=event.data?.before?.data(),after=event.data?.after?.data();
    const line = after || before;
    if (!line || isTaskPayLine(line) || line.payrollSource === "workOfferIncentive") return;
    const sig=v=>JSON.stringify([v?.workOfferId,v?.workOfferClaimId,v?.technicianId,v?.totalAmountCents,v?.calculationStatus]);
    if (sig(before)===sig(after)) return;
    for(const offerId of new Set([before?.workOfferId,after?.workOfferId].filter(Boolean))) await reconcileOffer(event.params.companyId,offerId);
  }
  return { clearZeroDollarTasks, reconcileOffer, onOfferWrite, onPayLineWrite, refreshRequestedStop, updatePayrollLinePay, reconcileStop, reconcileJob, onStopWrite, onStopTaskWrite, onJobTaskWrite, onRateWrite, onSettingsWrite, onRouteStopPayWrite, processRefresh,
    loadStopPayContext: companyId => context({ get: ref => ref.get() }, company(companyId)) };
}

module.exports = { createPayrollWorkflow };
