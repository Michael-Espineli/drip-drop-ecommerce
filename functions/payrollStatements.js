const { HttpsError } = require('./appErrors');
const { Timestamp } = require("firebase-admin/firestore");
const { createHash } = require("node:crypto");
const { isEmployeeClockEarning } = require("./employeePayroll");

const PREVIEW_PAGE_SIZE = 200;
const STATEMENT_LINE_LIMIT = 400;
const fail = (code, message) => { throw new HttpsError(code, message); };
const validId = value => typeof value === "string" && value.trim() === value && value.length > 0 && value.length <= 1500 && ![".", ".."].includes(value) && !value.includes("/");
const asTimestamp = value => value instanceof Date ? Timestamp.fromDate(value) : value;
const eligible = line => line.calculationStatus === "approved" && validId(line.technicianId) &&
  !isEmployeeClockEarning(line) &&
  !line.paidAt && !line.voidedAt && !line.payStatementId && !line.exportBatchId &&
  ["number", "string"].includes(typeof line.totalAmountCents) && String(line.totalAmountCents).trim() !== "" &&
  Number.isSafeInteger(Number(line.totalAmountCents)) && Number(line.totalAmountCents) !== 0;
const jsonValue = value => value instanceof Date ? value.getTime() : value?.toMillis ? value.toMillis()
  : Array.isArray(value) ? value.map(jsonValue) : value && typeof value === "object"
    ? Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => [k, jsonValue(v)])) : value;
const firstText = (...values) => values.find(value => typeof value === "string" && value.trim())?.trim() || "";
const statementCustomer = (id, data) => {
  const company = firstText(data.company, data.companyName, data.businessName);
  const person = [firstText(data.firstName), firstText(data.lastName)].filter(Boolean).join(" ");
  return { id, name: firstText(data.displayAsCompany === true ? company : "", person, data.customerName, data.displayName, data.name, company, id),
    company, city: firstText(data.billingAddress?.city, data.address?.city, data.city) };
};
const validDateKey = value => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

function createPayrollStatements(db) {
  function scope(request) {
    if (!request.auth?.uid) fail("unauthenticated", "Sign in to generate payroll statements.");
    const { companyId, startDateMillis, endDateExclusiveMillis, technicianId = "" } = request.data || {};
    const validDate = value => Number.isSafeInteger(value) && Number.isFinite(new Date(value).getTime());
    if (!validId(companyId) || !validDate(startDateMillis) || !validDate(endDateExclusiveMillis) ||
      startDateMillis >= endDateExclusiveMillis || technicianId !== "" && !validId(technicianId)) {
      fail("invalid-argument", "Choose a company, valid payroll dates, and a technician.");
    }
    return { companyId, startDateMillis, endDateExclusiveMillis, technicianId };
  }

  async function authorize(transaction, companyRef, uid) {
    const [company, access] = await Promise.all([transaction.get(companyRef),
      transaction.get(db.collection("users").doc(uid).collection("userAccess").doc(companyRef.id))]);
    const member = access.data() || {};
    const active = access.exists && member.active !== false && member.isActive !== false && member.revoked !== true &&
      !["inactive", "revoked", "past", "deleted", "declined", "pending", "invited", "rejected", "cancelled", "canceled", "expired"].includes(String(member.status || member.userStatus || member.companyUserStatus || "").trim().toLowerCase());
    if (!company.exists || company.data().ownerId !== uid && !active) fail("permission-denied", "Active company payroll access is required.");
    const administrator = company.data().ownerId === uid || ["owner", "admin", "manager"].includes(String(member.roleName || "").trim().toLowerCase());
    const role = !administrator && active && validId(member.roleId) ? await transaction.get(companyRef.collection("roles").doc(member.roleId)) : null;
    if (!administrator && !(role?.data()?.permissionIdList || []).map(String).includes("424")) fail("permission-denied", "Manage Payroll permission is required.");
  }

  async function preview(request) {
    const selected = scope(request), { companyId, startDateMillis, endDateExclusiveMillis, technicianId } = selected;
    const { cursor = null, summaryBeforePage } = request.data;
    if (summaryBeforePage !== undefined && (!cursor || !summaryBeforePage ||
      !Array.isArray(summaryBeforePage.technicianIds) || !summaryBeforePage.technicianIds.every(validId) ||
      !Array.isArray(summaryBeforePage.serviceStopIds) || !summaryBeforePage.serviceStopIds.every(validId) ||
      !Number.isSafeInteger(summaryBeforePage.totalAmountCents))) {
      fail("invalid-argument", "Invalid preview summary. Generate previews again.");
    }
    let after = null;
    if (cursor !== null) {
      if (!cursor || !validId(cursor.id) || !Number.isInteger(cursor.seconds) || !Number.isInteger(cursor.nanoseconds) || cursor.nanoseconds < 0 || cursor.nanoseconds >= 1e9) fail("invalid-argument", "Invalid preview cursor. Generate previews again.");
      try { after = new Timestamp(cursor.seconds, cursor.nanoseconds); } catch (_) { fail("invalid-argument", "Invalid preview cursor."); }
      if (after.toMillis() < startDateMillis || after.toMillis() >= endDateExclusiveMillis) fail("invalid-argument", "Preview cursor is outside the selected dates.");
    }
    const companyRef = db.collection("companies").doc(companyId);
    return db.runTransaction(async transaction => {
      await authorize(transaction, companyRef, request.auth.uid);
      let query = companyRef.collection("technicianPayLineItems").where("calculationStatus", "==", "approved")
        .where("completedDate", ">=", new Date(startDateMillis)).where("completedDate", "<", new Date(endDateExclusiveMillis));
      if (technicianId) query = query.where("technicianId", "==", technicianId);
      query = query.orderBy("completedDate", "asc").orderBy("__name__", "asc").limit(PREVIEW_PAGE_SIZE);
      if (after) query = query.startAfter(after, cursor.id);
      const page = await transaction.get(query);
      const lineItems = page.docs.filter(doc => eligible(doc.data()) && (!doc.data().companyId || doc.data().companyId === companyId))
        .map(doc => jsonValue({ ...doc.data(), id: doc.id }));
      const last = page.docs.at(-1), date = last ? asTimestamp(last.data().completedDate) : null;
      const nextCursor = page.size === PREVIEW_PAGE_SIZE ? { id: last.id, seconds: date.seconds, nanoseconds: date.nanoseconds } : null;
      const generatedAt = new Date();
      // Carry the already-returned pages' display totals, avoiding a second read
      // of the full range. This metadata never determines payable earnings.
      let summary = null;
      if (!nextCursor && (!cursor || summaryBeforePage)) {
        const technicianIds = new Set(summaryBeforePage?.technicianIds || []);
        const serviceStopIds = new Set(summaryBeforePage?.serviceStopIds || []);
        let totalAmountCents = summaryBeforePage?.totalAmountCents || 0;
        lineItems.forEach(line => {
          technicianIds.add(line.technicianId);
          if (validId(line.serviceStopId)) serviceStopIds.add(line.serviceStopId);
          totalAmountCents += Number(line.totalAmountCents);
        });
        if (!Number.isSafeInteger(totalAmountCents)) fail("invalid-argument", "The preview total is invalid. Generate previews again.");
        summary = { technicianCount: technicianIds.size, totalAmountCents, stopCount: serviceStopIds.size };
      }
      if (!nextCursor) {
        const settingsRef = companyRef.collection("settings").doc("payStatements");
        const settings = await transaction.get(settingsRef);
        transaction.set(settingsRef, {
          category: "payStatements", ...(settings.data()?.increment === undefined ? { increment: 0 } : {}),
          lastPreviewGeneratedAt: generatedAt, lastPreviewGeneratedByUserId: request.auth.uid,
          lastPreviewStartDate: new Date(startDateMillis), lastPreviewEndDateExclusive: new Date(endDateExclusiveMillis),
          lastPreviewTechnicianId: technicianId || null,
          lastPreviewSummary: summary,
        }, { merge: true });
      }
      return { lineItems, processedCount: page.size, skippedCount: page.size - lineItems.length, nextCursor,
        generatedAtMillis: nextCursor ? null : generatedAt.getTime(), summary };
    });
  }

  async function create(request) {
    const { companyId, startDateMillis, endDateExclusiveMillis, technicianId } = scope(request);
    const { lineItemIds, requestId, expectedTotalCents, expectedLineAmountsCents } = request.data;
    if (!validId(technicianId) || typeof requestId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(requestId) ||
      !Array.isArray(lineItemIds) || !lineItemIds.length || lineItemIds.length > STATEMENT_LINE_LIMIT ||
      !lineItemIds.every(validId) || new Set(lineItemIds).size !== lineItemIds.length || !Number.isSafeInteger(expectedTotalCents) ||
      !Array.isArray(expectedLineAmountsCents) || expectedLineAmountsCents.length !== lineItemIds.length || !expectedLineAmountsCents.every(Number.isSafeInteger)) {
      fail("invalid-argument", "Choose a generated preview containing up to 400 pay items.");
    }
    const companyRef = db.collection("companies").doc(companyId);
    const statementRef = companyRef.collection("technicianPayStatements").doc(`comp_pay_stmt_${requestId}`);
    const fingerprint = createHash("sha256").update(JSON.stringify([startDateMillis, endDateExclusiveMillis, technicianId,
      lineItemIds.map((id, index) => [id, expectedLineAmountsCents[index]]).sort((a, b) => a[0].localeCompare(b[0])), expectedTotalCents])).digest("hex");
    return db.runTransaction(async transaction => {
      await authorize(transaction, companyRef, request.auth.uid);
      const previous = await transaction.get(statementRef);
      if (previous.exists) {
        if (previous.data().generationFingerprint !== fingerprint || previous.data().createdByUserId !== request.auth.uid) fail("already-exists", "This statement request was already used. Generate previews again.");
        return { statement: jsonValue({ ...previous.data(), id: previous.id }), alreadyCreated: true };
      }
      const settingsRef = companyRef.collection("settings").doc("payStatements");
      const [settings, ...lineDocs] = await Promise.all([transaction.get(settingsRef),
        ...lineItemIds.map(id => transaction.get(companyRef.collection("technicianPayLineItems").doc(id)))]);
      const lines = lineDocs.map((doc, index) => {
        const line = doc.data() || {};
        const completed = asTimestamp(line.completedDate)?.toMillis?.();
        if (!doc.exists || !eligible(line) || line.companyId && line.companyId !== companyId || line.technicianId !== technicianId ||
          !Number.isFinite(completed) || completed < startDateMillis || completed >= endDateExclusiveMillis ||
          Number(line.totalAmountCents) !== expectedLineAmountsCents[index]) {
          fail("failed-precondition", "A previewed pay item changed or belongs to a statement already. Generate previews again before creating this statement.");
        }
        return line;
      });
      const subtotalCents = lines.reduce((sum, line) => sum + Number(line.totalAmountCents), 0);
      if (!Number.isSafeInteger(subtotalCents) || subtotalCents !== expectedTotalCents) fail("failed-precondition", "Pay amounts changed after the preview. Generate previews again.");
      const increment = Number(settings.data()?.increment || 0);
      if (!Number.isSafeInteger(increment) || increment < 0) fail("failed-precondition", "The statement number needs correction before creating statements.");
      const now = new Date(), statementNumber = increment + 1;
      const statement = {
        id: statementRef.id, companyId, technicianId, technicianName: lines.find(line => line.technicianName)?.technicianName || technicianId,
        workerType: lines.find(line => line.workerType)?.workerType || "notAssigned",
        startDate: new Date(startDateMillis), endDate: new Date(endDateExclusiveMillis - 1), lineItemIds,
        subtotalCents, adjustmentCents: 0, totalCents: subtotalCents, status: "draft",
        createdAt: now, createdByUserId: request.auth.uid, approvedAt: null, approvedByUserId: null, paidAt: null, paidByUserId: null,
        exportedAt: null, exportProvider: null, externalReferenceId: null, notes: null, paymentReference: null, paidNotes: null,
        statementNumber, statementReference: `PS-${String(statementNumber).padStart(6, "0")}`,
        generationRequestId: requestId, generationFingerprint: fingerprint,
      };
      transaction.set(settingsRef, { category: "payStatements", increment: statementNumber,
        lastStatementsGeneratedAt: now, lastStatementsGeneratedByUserId: request.auth.uid }, { merge: true });
      transaction.set(statementRef, statement);
      lineDocs.forEach(doc => transaction.set(doc.ref, { payStatementId: statement.id }, { merge: true }));
      return { statement: jsonValue(statement), alreadyCreated: false };
    });
  }

  async function manage(request) {
    const uid = request.auth?.uid;
    if (!uid) fail("unauthenticated", "Sign in to manage payroll statements.");
    const { companyId, statementId, action, expectedRevision, lineItemId, requestId, amountCents, paidAtMillis, dateKey, customerId } = request.data || {};
    if (!validId(companyId)) fail("invalid-argument", "Choose a valid company.");
    const companyRef = db.collection("companies").doc(companyId);
    if (action === "listCustomers") {
      return db.runTransaction(async transaction => {
        await authorize(transaction, companyRef, uid);
        const snapshot = await transaction.get(companyRef.collection("customers"));
        return { customers: snapshot.docs.map(doc => statementCustomer(doc.id, doc.data())) };
      }, { readOnly: true });
    }
    const revising = ["addLineItem", "editLineItem", "removeLineItem"].includes(action);
    const writingAmount = action === "addLineItem" || action === "editLineItem";
    const description = typeof request.data?.description === "string" ? request.data.description.trim() : "";
    if (!validId(statementId) || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 ||
      (!revising && !["approve", "markPaid"].includes(action)) ||
      (revising && (typeof requestId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(requestId))) ||
      (["editLineItem", "removeLineItem"].includes(action) && !validId(lineItemId)) ||
      (writingAmount && (!description || description.length > 160 || !Number.isSafeInteger(amountCents))) ||
      (action === "markPaid" && (!Number.isSafeInteger(paidAtMillis) || !Number.isFinite(new Date(paidAtMillis).getTime()) ||
        [request.data.paymentReference, request.data.paidNotes].some(value => value != null && typeof value !== "string")))) {
      fail("invalid-argument", "Provide a valid statement and line item or payment details.");
    }
    if (dateKey !== undefined && (!writingAmount || (dateKey !== null && !validDateKey(dateKey)))) {
      fail("invalid-argument", "Choose a valid date for the statement line.");
    }
    if (customerId !== undefined && (!writingAmount || (customerId !== null && !validId(customerId)))) {
      fail("invalid-argument", "Choose a valid customer for the statement line.");
    }
    const statementRef = companyRef.collection("technicianPayStatements").doc(statementId);
    const pay = companyRef.collection("technicianPayLineItems");
    const changeFields = [action, expectedRevision, lineItemId, description, amountCents];
    if (dateKey !== undefined || customerId !== undefined) changeFields.push({ dateKey, customerId });
    const fingerprint = revising ? JSON.stringify(changeFields) : null;

    return db.runTransaction(async transaction => {
      await authorize(transaction, companyRef, uid);
      const snapshot = await transaction.get(statementRef);
      if (!snapshot.exists) fail("not-found", "This pay statement no longer exists.");
      const statement = { ...snapshot.data(), id: snapshot.id };
      const revision = statement.lineItemsRevision ?? 0;
      const previousChange = revising && statement.lastLineItemChange?.requestId === requestId ? statement.lastLineItemChange : null;
      if (previousChange && (previousChange.fingerprint !== fingerprint || previousChange.changedByUserId !== uid)) {
        fail("already-exists", "This statement change request has already been used.");
      }
      const retry = previousChange && revision === expectedRevision + 1;
      if (!retry && revision !== expectedRevision) fail("aborted", "This statement changed. Reopen it to review the latest items and total.");
      if (statement.paidAt || statement.voidedAt || ["paid", "voided"].includes(statement.status)) {
        fail("failed-precondition", "This statement is already paid or voided.");
      }
      if (revising && (statement.exportedAt || !["draft", "readyForReview", "approved"].includes(statement.status || "draft"))) {
        fail("failed-precondition", "Only draft, review, or approved statements can be edited before export.");
      }

      if (!validId(statement.technicianId) || (statement.companyId && statement.companyId !== companyId) ||
        (statement.lineItemIds != null && (!Array.isArray(statement.lineItemIds) || !statement.lineItemIds.every(validId)))) {
        fail("failed-precondition", "The statement's payroll links need review.");
      }
      const ids = [...new Set(statement.lineItemIds || [])];
      const limit = revising ? STATEMENT_LINE_LIMIT : 499;
      const linked = await transaction.get(pay.where("payStatementId", "==", statementId).limit(limit + 1));
      const lines = new Map(linked.docs.map(doc => [doc.id, { ...doc.data(), id: doc.id }]));
      if (new Set([...ids, ...lines.keys()]).size > limit) {
        fail("failed-precondition", `This statement exceeds the ${limit}-item limit.`);
      }
      const missing = await Promise.all(ids.filter(id => !lines.has(id)).map(id => transaction.get(pay.doc(id))));
      missing.forEach(doc => {
        if (!doc.exists) fail("failed-precondition", "A linked payroll item is missing from this statement.");
        lines.set(doc.id, { ...doc.data(), id: doc.id });
      });
      for (const line of lines.values()) {
        if (line.technicianId !== statement.technicianId || (line.companyId && line.companyId !== companyId) ||
          (line.payStatementId && line.payStatementId !== statementId)) {
          fail("failed-precondition", "A payroll item belongs to another statement or technician.");
        }
      }
      const result = (updatedStatement, changedLine = null) => jsonValue({ statement: updatedStatement,
        lineItems: [...lines.values()].sort((a, b) => a.id.localeCompare(b.id)), changedLine });
      if (retry) {
        const id = previousChange.lineItemId;
        const savedLine = lines.get(id) || (await transaction.get(pay.doc(id))).data();
        return result(statement, savedLine ? { ...savedLine, id } : null);
      }

      const now = new Date();
      const approval = { approvedAt: now, approvedByUserId: uid };
      const live = line => !line.voidedAt && line.calculationStatus !== "voided";
      const paid = line => line.paidAt || line.calculationStatus === "paid";
      if (!revising) {
        const activeLines = [...lines.values()].filter(live);
        if (revision > 0 && !activeLines.length) fail("failed-precondition", "Add a line item before approving or marking this statement paid.");
        const payment = action === "markPaid" ? {
          paidAt: new Date(paidAtMillis), paidByUserId: uid, paymentMode: "manual", paymentSource: "manual",
          paymentReference: request.data.paymentReference?.trim() || null,
          externalReferenceId: request.data.paymentReference?.trim() || null, paidNotes: request.data.paidNotes?.trim() || null,
        } : null;
        const statementPatch = payment ? { ...(statement.approvedAt ? {} : approval), ...payment, status: "paid" }
          : { ...approval, status: "approved" };
        for (const line of activeLines.filter(line => !paid(line))) {
          if (typeof line.exportBatchId === "string" && line.exportBatchId.startsWith("payrollRun_")) {
            fail("failed-precondition", "This item is reserved for a payroll run.");
          }
          const patch = payment ? { ...(line.approvedAt || statement.approvedAt ? {} : approval), ...payment,
            calculationStatus: "paid", payStatementId: statementId } : { ...approval, calculationStatus: "approved" };
          lines.set(line.id, { ...line, ...patch });
          transaction.set(pay.doc(line.id), patch, { merge: true });
        }
        transaction.set(statementRef, statementPatch, { merge: true });
        return result({ ...statement, ...statementPatch });
      }

      if ([...lines.values()].some(line => paid(line) || line.exportBatchId)) {
        fail("failed-precondition", "This statement contains a paid or exported line item.");
      }
      const id = action === "addLineItem" ? `comp_pay_stmt_manual_${createHash("sha256").update(JSON.stringify([statementId, requestId])).digest("hex")}` : lineItemId;
      const before = lines.get(id);
      let patch;
      if (action === "addLineItem") {
        if (lines.size >= STATEMENT_LINE_LIMIT) fail("failed-precondition", `A statement can contain up to ${STATEMENT_LINE_LIMIT} items.`);
        const completedDate = asTimestamp(statement.endDate);
        if (!completedDate?.toDate) fail("failed-precondition", "The statement needs a valid end date before adding custom items.");
        if ((await transaction.get(pay.doc(id))).exists) fail("already-exists", "This custom payroll item already exists.");
        patch = {
          id, companyId, technicianId: statement.technicianId, technicianName: statement.technicianName || "",
          workerType: statement.workerType || "notAssigned", source: "manualAdjustment", payrollSource: "statementCustom",
          rateType: "manual", payBasis: "manualAdjustment", quantity: 1, quantityUnit: "each", calculationStatus: "approved",
          completedDate, calculatedAt: now, ...approval,
        };
      } else if (!before || !live(before)) {
        fail("failed-precondition", "This line item is no longer available on the statement.");
      }

      const custom = action === "addLineItem" || before?.payrollSource === "statementCustom";
      if (action === "removeLineItem") {
        patch = { payStatementId: null, payStatementReference: null,
          ...(custom ? { calculationStatus: "voided", voidedAt: now, voidedByUserId: uid } : {}) };
      } else {
        patch = { ...patch, payStatementId: statementId, totalAmountCents: amountCents, statementLineDescription: description,
          ...(custom ? { rateAmountCents: amountCents, payTypeName: description, workTypeName: description } : {}) };
        if (dateKey !== undefined) patch.statementLineDateKey = dateKey;
        if (customerId !== undefined) {
          patch.statementLineCustomer = null;
          if (customerId !== null) {
            const customer = await transaction.get(companyRef.collection("customers").doc(customerId));
            if (!customer.exists) fail("failed-precondition", "This customer is no longer available. Choose another customer.");
            const { id, name } = statementCustomer(customer.id, customer.data());
            patch.statementLineCustomer = { id, name };
          }
        }
      }
      patch.statementLineChangedAt = now;
      patch.statementLineChangedByUserId = uid;
      if (before && before.originalStatementLineAmountCents === undefined) {
        patch.originalStatementLineAmountCents = before.totalAmountCents ?? null;
      }
      const after = { ...before, ...patch };
      if (action === "removeLineItem") lines.delete(id);
      else lines.set(id, after);
      const amounts = [...lines.values()].filter(live).map(line => Number(line.totalAmountCents));
      const subtotalCents = amounts.reduce((sum, amount) => sum + amount, 0);
      const totalCents = subtotalCents + Number(statement.adjustmentCents ?? 0);
      if (!amounts.every(Number.isSafeInteger) || !Number.isSafeInteger(totalCents) || !Number.isSafeInteger(subtotalCents)) {
        fail("failed-precondition", "The statement contains an invalid pay amount.");
      }
      const statementPatch = { lineItemIds: [...lines.keys()], subtotalCents, totalCents, lineItemsRevision: revision + 1,
        lastLineItemChange: { requestId, fingerprint, lineItemId: id, changedAt: now, changedByUserId: uid },
        ...(statement.approvedAt || statement.status === "approved" ? { status: "draft", approvedAt: null, approvedByUserId: null } : {}) };
      transaction.set(pay.doc(id), patch, { merge: true });
      transaction.set(statementRef, statementPatch, { merge: true });
      return result({ ...statement, ...statementPatch }, after);
    });
  }

  return { preview, create, manage };
}

module.exports = { createPayrollStatements, PREVIEW_PAGE_SIZE, STATEMENT_LINE_LIMIT };
