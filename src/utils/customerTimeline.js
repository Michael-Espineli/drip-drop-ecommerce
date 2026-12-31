import {
  collection,
  getDocs,
  query,
  where,
  orderBy,
  limit,
} from "firebase/firestore";
import { readCompanyTodos } from "./companyTodoAccess";
import { salesCollectionNames } from "./models/Sales";
import {
  getSuggestedWorkTierLabel,
  normalizeSuggestedWorkTier,
} from "./models/SuggestedWork";
import { TODO_STATUS, TODO_STATUS_LABELS } from "./models/TodoItem";

const toDate = (value) => {
  if (!value) return new Date();
  if (value instanceof Date) return value;
  if (typeof value.toDate === "function") return value.toDate();
  return new Date(value);
};

const validDate = (value) => {
  const date = toDate(value);
  return Number.isNaN(date.getTime()) ? new Date() : date;
};

const compact = (items) => items.filter((item) => item !== undefined && item !== null && item !== "");

const previewList = (items, formatter) => {
  const values = compact(items.map(formatter));
  if (values.length === 0) return "";
  const visible = values.slice(0, 3).join(", ");
  return values.length > 3 ? `${visible}, +${values.length - 3} more` : visible;
};

const safeGetDocs = async (queryRef, label) => {
  try {
    return await getDocs(queryRef);
  } catch (error) {
    console.warn(`Unable to load customer timeline ${label}.`, error);
    return { docs: [] };
  }
};

const valueWithUnit = (value, unit) => {
  if (value === undefined || value === null || value === "") return "";
  return `${value}${unit ? ` ${unit}` : ""}`;
};

const buildServiceStopEvent = (stop) => ({
  id: `service-stop-${stop.id}`,
  type: "serviceStop",
  label: "Service Stop",
  title: stop.type || stop.jobName || "Service stop",
  subtitle: compact([stop.tech, stop.operationStatus, stop.billingStatus]).join(" • "),
  detail: stop.description || "",
  date: validDate(stop.serviceDate),
  bodyOfWaterId: stop.bodyOfWaterId || "",
  serviceLocationId: stop.serviceLocationId || "",
  target: `/company/serviceStops/detail/${stop.id}`,
});

const buildStopDataEvents = (stopData) => {
  const recordBodyId = stopData.bodyOfWaterId || "";
  const date = validDate(stopData.date);
  const byBody = new Map();
  const measurementsForBody = (bodyOfWaterId) => {
    if (!byBody.has(bodyOfWaterId)) {
      byBody.set(bodyOfWaterId, { readings: [], dosages: [], observations: [] });
    }
    return byBody.get(bodyOfWaterId);
  };

  for (const field of ["readings", "dosages"]) {
    if (!Array.isArray(stopData[field])) continue;
    for (const item of stopData[field]) {
      if (item) measurementsForBody(item.bodyOfWaterId || recordBodyId)[field].push(item);
    }
  }
  if (Array.isArray(stopData.observation) && stopData.observation.length) {
    measurementsForBody(recordBodyId).observations = stopData.observation;
  }

  return Array.from(byBody, ([bodyOfWaterId, { readings, dosages, observations }]) => ({
    id: `stop-data-${stopData.id}:${bodyOfWaterId}`,
    type: "chemistry",
    label: "Readings & Dosages",
    title: "Water readings recorded",
    subtitle: `${readings.length} ${readings.length === 1 ? "reading" : "readings"} • ${dosages.length} ${dosages.length === 1 ? "dosage" : "dosages"}`,
    detail: compact([
      previewList(readings, (item) => compact([item.name || "Reading", valueWithUnit(item.amount, item.UOM)]).join(" ")),
      previewList(dosages, (item) => compact([item.name || "Dosage", valueWithUnit(item.amount, item.UOM)]).join(" ")),
    ]).join(" • ") || observations.slice(0, 2).join(", "),
    date,
    readings,
    dosages,
    observations,
    bodyOfWaterId,
    bodyOfWaterName: bodyOfWaterId && bodyOfWaterId === recordBodyId
      ? stopData.migrationSource?.sourcePoolName || ""
      : "",
    serviceLocationId: stopData.serviceLocationId || "",
    serviceStopId: stopData.serviceStopId || "",
    target: stopData.serviceStopId ? `/company/serviceStops/detail/${stopData.serviceStopId}` : "",
  }));
};

const buildHistoryWaterOptions = (bodiesOfWater, chemistryEvents) => {
  const namesById = new Map(bodiesOfWater.map((body) => [body.id, body.name || body.type || "Unnamed body of water"]));
  for (const event of chemistryEvents) {
    if (event.bodyOfWaterId && !namesById.has(event.bodyOfWaterId)) {
      namesById.set(event.bodyOfWaterId, event.bodyOfWaterName || "Unavailable body of water");
    }
  }

  const totalsByName = new Map();
  for (const name of namesById.values()) {
    totalsByName.set(name, (totalsByName.get(name) || 0) + 1);
  }
  const countsByName = new Map();
  return Array.from(namesById.keys()).sort().map((id) => {
    const name = namesById.get(id);
    const count = (countsByName.get(name) || 0) + 1;
    countsByName.set(name, count);
    return { id, name: totalsByName.get(name) > 1 ? `${name} (${count})` : name };
  }).sort((left, right) => left.name.localeCompare(right.name, undefined, { numeric: true }));
};

const buildEquipmentReadingEvents = (stopData, equipmentById = new Map(), bodyOfWaterById = new Map()) => {
  const measurements = Array.isArray(stopData.equipmentMeasurements) ? stopData.equipmentMeasurements : [];

  return measurements.map((measurement, index) => {
    const equipment = equipmentById.get(measurement.equipmentId) || {};
    const bodyOfWaterId = measurement.bodyOfWaterId || equipment.bodyOfWaterId || stopData.bodyOfWaterId || "";
    const bodyOfWater = bodyOfWaterById.get(bodyOfWaterId) || {};
    const pressure =
      measurement.poundForcePerSquareInch ??
      measurement.psi ??
      measurement.pressure ??
      measurement.currentPressure;
    const rpm =
      measurement.revolutionsPerMinute ??
      measurement.rpm;
    const equipmentName = measurement.equipmentName || equipment.name || equipment.type || "Equipment";

    return {
      id: `equipment-reading-${stopData.id}-${measurement.id || measurement.equipmentId || index}`,
      type: "equipmentReading",
      label: "Equipment Reading",
      title: `${equipmentName} reading`,
      subtitle: compact([
        equipment.type || measurement.equipmentType,
        bodyOfWater.name,
        measurement.status,
      ]).join(" • "),
      detail: compact([
        valueWithUnit(pressure, "PSI"),
        valueWithUnit(rpm, "RPM"),
      ]).join(" • "),
      date: validDate(measurement.date || stopData.date),
      equipmentId: measurement.equipmentId || "",
      equipmentName,
      equipmentType: equipment.type || measurement.equipmentType || "",
      bodyOfWaterId,
      bodyOfWaterName: bodyOfWater.name || "",
      serviceLocationId: equipment.serviceLocationId || stopData.serviceLocationId || "",
      serviceStopId: stopData.serviceStopId || "",
      target: measurement.equipmentId
        ? `/company/equipment/detail/${measurement.equipmentId}`
        : stopData.serviceStopId
          ? `/company/serviceStops/detail/${stopData.serviceStopId}`
          : "",
    };
  });
};

const buildEquipmentEvent = (equipment, history) => ({
  id: `equipment-${equipment.id}-${history.id}`,
  type: history.type === "Repair" ? "equipmentRepair" : "equipmentMaintenance",
  label: history.type || "Equipment",
  title: history.name || `${equipment.name || "Equipment"} ${history.type || "service"}`,
  subtitle: compact([equipment.name, history.techName, history.performedBy]).join(" • "),
  detail: history.description || "",
  date: validDate(history.date),
  equipmentId: equipment.id,
  equipmentName: equipment.name || "",
  equipmentType: equipment.type || "",
  bodyOfWaterId: equipment.bodyOfWaterId || "",
  serviceLocationId: equipment.serviceLocationId || "",
  historyType: history.type || "",
  target: `/company/equipment/detail/${equipment.id}`,
});

const buildWaterHistoryEvent = (bodyOfWater, history) => ({
  id: `water-${bodyOfWater.id}-${history.id}`,
  type: history.type === "Empty" ? "waterEmpty" : "waterFill",
  label: history.type === "Empty" ? "Water Empty" : "Water Fill",
  title: `${history.type || "Water"} - ${bodyOfWater.name || "Body of water"}`,
  subtitle: compact([history.techName, history.gallons ? `${history.gallons} gal` : ""]).join(" • "),
  detail: history.description || "",
  date: validDate(history.date),
  bodyOfWaterId: bodyOfWater.id,
  bodyOfWaterName: bodyOfWater.name || "",
  gallons: history.gallons || "",
  historyType: history.type || "",
  target: `/company/bodiesOfWater/detail/${bodyOfWater.id}`,
});

const buildWorkOrderEvent = (job) => ({
  id: `work-order-${job.id}`,
  type: "workOrder",
  label: "Work Order",
  title: job.type || "Work order",
  subtitle: compact([job.adminName, job.operationStatus, job.billingStatus]).join(" • "),
  detail: job.description || "",
  date: validDate(job.dateCreated),
  target: `/company/jobs/detail/${job.id}`,
});

const buildWorkOrderCommentEvent = (job, comment) => ({
  id: `work-order-comment-${job.id}-${comment.id}`,
  type: "note",
  label: comment.resolved ? "Resolved Note" : "Open Note",
  title: comment.resolved ? "Work order comment resolved" : "Work order comment",
  subtitle: compact([comment.userName || comment.authorName, job.type || "Work order"]).join(" • "),
  detail: comment.comment || "",
  date: validDate(comment.date),
  target: `/company/jobs/detail/${job.id}`,
});

const buildCustomerNoteEvent = (note) => ({
  id: `customer-note-${note.id}`,
  type: "note",
  label: note.resolved ? "Resolved Note" : "Customer Note",
  title: note.bodyOfWaterName ? `Customer note - ${note.bodyOfWaterName}` : "Customer note",
  subtitle: compact([note.userName || note.authorName, note.resolved ? "Resolved" : "Open"]).join(" • "),
  detail: note.note || note.comment || note.text || "",
  date: validDate(note.date || note.createdAt || note.dateMillis || note.createdAtMillis),
  bodyOfWaterId: note.bodyOfWaterId || "",
  serviceLocationId: note.serviceLocationId || "",
});

const buildExpiredJobEvent = (expiredJob) => ({
  id: `expired-job-${expiredJob.id || expiredJob.jobId}`,
  type: "expiredJob",
  label: "Expired Job",
  title: expiredJob.title || `Expired job: ${expiredJob.jobInternalId || expiredJob.jobType || "Work order"}`,
  subtitle: compact([
    expiredJob.jobInternalId,
    expiredJob.previousBillingStatus ? `${expiredJob.previousBillingStatus} -> Expired` : "Expired",
    moneyFromCents(expiredJob.jobRateCents || expiredJob.rate),
  ]).join(" • "),
  detail: expiredJob.note || expiredJob.jobDescription || "",
  date: validDate(expiredJob.expiredAt || expiredJob.updatedAt || expiredJob.createdAt || expiredJob.expiredAtMillis),
  bodyOfWaterId: expiredJob.bodyOfWaterId || "",
  serviceLocationId: expiredJob.serviceLocationId || "",
  target: expiredJob.jobId ? `/company/jobs/detail/${expiredJob.jobId}` : "",
});

const buildOutstandingWorkEvent = (work) => ({
  id: `outstanding-work-${work.id || work.jobId || work.sourceId}`,
  type: "outstandingWork",
  label: work.billingStatus === "Rejected" ? "Rejected Work" : "Outstanding Work",
  title: work.title || `${work.billingStatus || "Outstanding"} work`,
  subtitle: compact([
    work.jobInternalId,
    compact([work.operationStatus, work.billingStatus]).join(" / "),
    moneyFromCents(work.jobRateCents || work.rate),
  ]).join(" • "),
  detail: work.note || work.jobDescription || "",
  date: validDate(work.statusChangedAt || work.updatedAt || work.createdAt || work.statusChangedAtMillis || work.updatedAtMillis),
  bodyOfWaterId: work.bodyOfWaterId || "",
  serviceLocationId: work.serviceLocationId || "",
  target: work.jobId ? `/company/jobs/detail/${work.jobId}` : "",
});

const buildSuggestedWorkEvent = (work) => {
  const priorityLevel = normalizeSuggestedWorkTier(work.priorityLevel || work.solutionTier);

  return {
    id: `suggested-work-${work.id || work.sourceId}`,
    type: "suggestedWork",
    label: "Suggested Work",
    title: work.title || `${priorityLevel} - ${getSuggestedWorkTierLabel(priorityLevel)} suggested work`,
    subtitle: compact([
      `${priorityLevel} - ${getSuggestedWorkTierLabel(priorityLevel)}`,
      work.status || "Open",
      moneyFromCents(work.estimatedPriceCents || work.jobRateCents || work.rate),
    ]).join(" • "),
    detail: work.description || work.note || work.jobDescription || "",
    date: validDate(work.statusChangedAt || work.updatedAt || work.createdAt || work.statusChangedAtMillis || work.updatedAtMillis),
    bodyOfWaterId: work.bodyOfWaterId || "",
    serviceLocationId: work.serviceLocationId || "",
    target: work.jobId ? `/company/jobs/detail/${work.jobId}` : "/company/suggested-work",
  };
};

const buildToDoEvent = (toDo) => {
  const status = String(toDo.status || "").trim();
  const finished = [TODO_STATUS.done, "finished", "complete", "completed"].includes(status.toLowerCase());
  const relatedJobId = toDo.relatedEntity?.type === "job" ? toDo.relatedEntity.id : "";
  const jobId = relatedJobId || toDo.linkedJobId || toDo.jobId;

  return {
    id: `todo-${toDo.id}`,
    type: "toDo",
    label: finished ? "Finished Follow-Up" : "Follow-Up",
    title: toDo.title || "Follow-up",
    subtitle: compact([
      toDo.assignedToName || toDo.assignedTechName,
      finished ? TODO_STATUS_LABELS[TODO_STATUS.done] : TODO_STATUS_LABELS[status] || status,
    ]).join(" • "),
    detail: toDo.description || "",
    date: validDate(toDo.createdAt || toDo.dateCreated),
    target: jobId ? `/company/jobs/detail/${jobId}` : "",
  };
};

const loadCustomerToDos = async ({ db, companyId, customerId, todoIdentity }) => {
  if (!todoIdentity?.userId) return [];

  try {
    const documents = await readCompanyTodos({ db, companyId, ...todoIdentity });
    return documents
      .map((item) => ({ ...item.data(), id: item.id }))
      .filter((toDo) => {
        const relatedCustomerId = toDo.relatedEntity?.type === "customer" ? toDo.relatedEntity.id : "";
        return (relatedCustomerId || toDo.linkedCustomerId || toDo.customerId) === customerId;
      });
  } catch (error) {
    console.warn("Unable to load customer timeline to-dos.", error);
    return [];
  }
};

const buildRepairRequestEvent = (request) => ({
  id: `repair-request-${request.id}`,
  type: "repairRequest",
  label: "Repair Request",
  title: request.title || request.issue || request.description || "Repair request",
  subtitle: compact([request.status, request.createdByName || request.userName, request.equipmentName]).join(" • "),
  detail: request.description || request.notes || "",
  date: validDate(request.dateCreated || request.createdAt || request.updatedAt),
  bodyOfWaterId: request.bodyOfWaterId || "",
  equipmentId: request.equipmentId || "",
  target: `/company/repair-requests/detail/${request.id}`,
});

const moneyFromCents = (value) => {
  const cents = Number(value || 0);
  if (!Number.isFinite(cents) || cents <= 0) return "";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(cents / 100);
};

const purchaseAmount = (purchase) => {
  const price = Number(purchase.price || purchase.cost || purchase.unitCost || 0);
  const quantity = Number(purchase.quantity || purchase.quantityString || 1);
  if (!Number.isFinite(price) || price <= 0) return "";
  const amount = price > 1000 ? price : price * quantity * 100;
  return moneyFromCents(amount);
};

const buildPurchaseEvent = (purchase) => ({
  id: `purchase-${purchase.id}`,
  type: "purchase",
  label: "Purchase",
  title: purchase.name || "Purchased item",
  subtitle: compact([purchase.venderName, purchase.assignmentStatus, purchase.invoiced ? "Invoiced" : "Not invoiced"]).join(" • "),
  detail: compact([purchaseAmount(purchase), purchase.invoiceNum ? `Invoice ${purchase.invoiceNum}` : "", purchase.notes]).join(" • "),
  date: validDate(purchase.date || purchase.datePurchased || purchase.createdAt),
  target: `/company/purchasedItems/detail/${purchase.id}`,
});

const buildSalesAgreementEvent = (agreement) => ({
  id: `sales-agreement-${agreement.id}`,
  type: "salesAgreement",
  label: "Agreement",
  title: agreement.title || "Service agreement",
  subtitle: compact([agreement.status, agreement.sourceType, moneyFromCents(agreement.totalAmountCents || agreement.rateAmountCents)]).join(" • "),
  detail: agreement.description || agreement.termsTemplateName || "",
  date: validDate(agreement.acceptedAt || agreement.sentAt || agreement.updatedAt || agreement.createdAt),
  target: `/company/sales/agreements/${agreement.id}`,
});

const buildSalesSubscriptionEvent = (subscription) => ({
  id: `sales-subscription-${subscription.id}`,
  type: "salesSubscription",
  label: "Subscription",
  title: subscription.title || subscription.agreementSnapshot?.title || "Billing subscription",
  subtitle: compact([subscription.status, moneyFromCents(subscription.amountCents), subscription.interval]).join(" • "),
  detail: subscription.nextAction || subscription.operationsSetupStatus || "",
  date: validDate(subscription.currentPeriodStart || subscription.updatedAt || subscription.createdAt),
  target: `/company/sales/subscriptions/${subscription.id}`,
});

const buildSalesInvoiceEvent = (invoice) => ({
  id: `sales-invoice-${invoice.id}`,
  type: "salesInvoice",
  label: "Invoice",
  title: invoice.invoiceNumber || invoice.title || "Sales invoice",
  subtitle: compact([invoice.status, moneyFromCents(invoice.totalAmountCents || invoice.amountDueCents)]).join(" • "),
  detail: invoice.description || invoice.invoiceNotes || "",
  date: validDate(invoice.invoiceDate || invoice.dueDate || invoice.updatedAt || invoice.createdAt),
  target: `/company/sales/invoices/${invoice.id}`,
});

const buildSalesPaymentEvent = (payment) => ({
  id: `sales-payment-${payment.id}`,
  type: "salesPayment",
  label: "Payment",
  title: payment.paymentNumber || "Payment received",
  subtitle: compact([payment.status, payment.method, moneyFromCents(payment.amountCents)]).join(" • "),
  detail: payment.memo || payment.notes || "",
  date: validDate(payment.postedAt || payment.paidAt || payment.createdAt),
  target: "/company/sales/payments",
});

export const loadCustomerTimeline = async ({ db, companyId, customerId, todoIdentity }) => {
  if (!db || !companyId || !customerId) return { events: [], bodyOfWaterOptions: [], expiredJobs: [] };

  const [
    serviceStopsSnap,
    stopDataSnap,
    equipmentSnap,
    bodiesOfWaterSnap,
    workOrdersSnap,
    expiredJobsSnap,
    outstandingWorkSnap,
    suggestedWorkSnap,
    customerNotesSnap,
    toDos,
    repairRequestsSnap,
    homeownerRepairRequestsSnap,
    purchasesSnap,
    agreementsSnap,
    subscriptionsSnap,
    invoicesSnap,
    paymentsSnap,
  ] = await Promise.all([
    safeGetDocs(query(collection(db, "companies", companyId, "serviceStops"), where("customerId", "==", customerId)), "service stops"),
    safeGetDocs(query(collection(db, "companies", companyId, "stopData"), where("customerId", "==", customerId)), "stop data"),
    safeGetDocs(query(collection(db, "companies", companyId, "equipment"), where("customerId", "==", customerId)), "equipment"),
    safeGetDocs(query(collection(db, "companies", companyId, "bodiesOfWater"), where("customerId", "==", customerId)), "bodies of water"),
    safeGetDocs(query(collection(db, "companies", companyId, "workOrders"), where("customerId", "==", customerId)), "jobs"),
    safeGetDocs(collection(db, "companies", companyId, "customers", customerId, "expiredJobs"), "expired jobs"),
    safeGetDocs(collection(db, "companies", companyId, "customers", customerId, "outstandingWork"), "outstanding work"),
    safeGetDocs(query(collection(db, "companies", companyId, "suggestedWork"), where("customerId", "==", customerId)), "suggested work"),
    safeGetDocs(collection(db, "companies", companyId, "customers", customerId, "notes"), "customer notes"),
    loadCustomerToDos({ db, companyId, customerId, todoIdentity }),
    safeGetDocs(query(collection(db, "companies", companyId, "repairRequests"), where("customerId", "==", customerId)), "repair requests"),
    safeGetDocs(query(collection(db, "homeownerRepairRequests"), where("companyId", "==", companyId), where("customerId", "==", customerId)), "homeowner repair requests"),
    safeGetDocs(query(collection(db, "companies", companyId, "purchasedItems"), where("customerId", "==", customerId)), "purchases"),
    safeGetDocs(query(collection(db, salesCollectionNames.agreements), where("companyId", "==", companyId), where("customerId", "==", customerId)), "sales agreements"),
    safeGetDocs(query(collection(db, salesCollectionNames.billingSubscriptions), where("companyId", "==", companyId), where("customerId", "==", customerId)), "billing subscriptions"),
    safeGetDocs(query(collection(db, salesCollectionNames.invoices), where("companyId", "==", companyId), where("customerId", "==", customerId)), "invoices"),
    safeGetDocs(query(collection(db, salesCollectionNames.payments), where("companyId", "==", companyId), where("customerId", "==", customerId)), "payments"),
  ]);

  const serviceStops = serviceStopsSnap.docs.map((item) => ({ id: item.id, ...item.data() }));
  const stopData = stopDataSnap.docs.map((item) => ({ id: item.id, ...item.data() }));
  const equipment = equipmentSnap.docs.map((item) => ({ id: item.id, ...item.data() }));
  const bodiesOfWater = bodiesOfWaterSnap.docs.map((item) => ({ id: item.id, ...item.data() }));
  const equipmentById = new Map(equipment.map((item) => [item.id, item]));
  const bodyOfWaterById = new Map(bodiesOfWater.map((item) => [item.id, item]));
  const workOrders = workOrdersSnap.docs.map((item) => ({ id: item.id, ...item.data() }));
  const expiredJobs = expiredJobsSnap.docs.map((item) => ({ id: item.id, ...item.data() }));
  const outstandingWork = outstandingWorkSnap.docs
    .map((item) => ({ id: item.id, ...item.data() }))
    .filter((item) => item.billingStatus !== "Expired");
  const suggestedWork = suggestedWorkSnap.docs.map((item) => ({ id: item.id, ...item.data() }));
  const customerNotes = customerNotesSnap.docs.map((item) => ({ id: item.id, ...item.data() }));
  const repairRequestsById = new Map();
  [...repairRequestsSnap.docs, ...homeownerRepairRequestsSnap.docs].forEach((item) => {
    repairRequestsById.set(item.id, { id: item.id, ...item.data() });
  });
  const repairRequests = Array.from(repairRequestsById.values());
  const purchases = purchasesSnap.docs.map((item) => ({ id: item.id, ...item.data() }));
  const agreements = agreementsSnap.docs.map((item) => ({ id: item.id, ...item.data() }));
  const subscriptions = subscriptionsSnap.docs.map((item) => ({ id: item.id, ...item.data() }));
  const invoices = invoicesSnap.docs.map((item) => ({ id: item.id, ...item.data() }));
  const payments = paymentsSnap.docs.map((item) => ({ id: item.id, ...item.data() }));

  const equipmentEvents = (
    await Promise.all(
      equipment.map(async (item) => {
        const historySnap = await safeGetDocs(
          query(
            collection(db, "companies", companyId, "equipment", item.id, "serviceHistory"),
            orderBy("date", "desc"),
            limit(10)
          ),
          "equipment service history"
        );
        return historySnap.docs.map((historyDoc) =>
          buildEquipmentEvent(item, { id: historyDoc.id, ...historyDoc.data() })
        );
      })
    )
  ).flat();

  const waterEvents = (
    await Promise.all(
      bodiesOfWater.map(async (item) => {
        const historySnap = await safeGetDocs(
          query(
            collection(db, "companies", companyId, "bodiesOfWater", item.id, "waterHistory"),
            orderBy("date", "desc"),
            limit(10)
          ),
          "body of water history"
        );
        return historySnap.docs.map((historyDoc) =>
          buildWaterHistoryEvent(item, { id: historyDoc.id, ...historyDoc.data() })
        );
      })
    )
  ).flat();

  const commentEvents = (
    await Promise.all(
      workOrders.map(async (item) => {
        const commentsSnap = await safeGetDocs(
          query(
            collection(db, "companies", companyId, "workOrders", item.id, "comments"),
            orderBy("date", "desc"),
            limit(10)
          ),
          "job comments"
        );
        return commentsSnap.docs.map((commentDoc) =>
          buildWorkOrderCommentEvent(item, { id: commentDoc.id, ...commentDoc.data() })
        );
      })
    )
  ).flat();

  const chemistryEvents = stopData.flatMap(buildStopDataEvents);
  const bodyOfWaterOptions = buildHistoryWaterOptions(bodiesOfWater, chemistryEvents);
  const waterNameById = new Map(bodyOfWaterOptions.map(({ id, name }) => [id, name]));

  const events = [
    ...serviceStops.map(buildServiceStopEvent),
    ...workOrders.map(buildWorkOrderEvent),
    ...expiredJobs.map(buildExpiredJobEvent),
    ...outstandingWork.map(buildOutstandingWorkEvent),
    ...suggestedWork.map(buildSuggestedWorkEvent),
    ...repairRequests.map(buildRepairRequestEvent),
    ...purchases.map(buildPurchaseEvent),
    ...agreements.map(buildSalesAgreementEvent),
    ...subscriptions.map(buildSalesSubscriptionEvent),
    ...invoices.map(buildSalesInvoiceEvent),
    ...payments.map(buildSalesPaymentEvent),
    ...customerNotes.map(buildCustomerNoteEvent),
    ...commentEvents,
    ...chemistryEvents.map((event) => {
      const bodyOfWaterName = waterNameById.get(event.bodyOfWaterId) || "Body of water not recorded";
      return { ...event, bodyOfWaterName, subtitle: `${bodyOfWaterName} • ${event.subtitle}` };
    }),
    ...stopData.flatMap((item) => buildEquipmentReadingEvents(item, equipmentById, bodyOfWaterById)),
    ...equipmentEvents,
    ...waterEvents,
    ...toDos.map(buildToDoEvent),
  ].sort((a, b) => b.date - a.date);

  return { events, bodyOfWaterOptions, expiredJobs };
};
