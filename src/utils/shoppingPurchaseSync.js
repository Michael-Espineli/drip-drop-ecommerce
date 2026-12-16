import { arrayUnion, doc, getDoc, runTransaction, Timestamp, updateDoc } from "firebase/firestore";
import { purchaseInvoiceId } from "./purchaseBillingStatus";
import {
  SHOPPING_LIST_INVOICED_STATUS,
  SHOPPING_LIST_STATUS,
  canonicalShoppingListStatus,
  isShoppingListStatusClosed,
  normalizeShoppingListStatus,
  shoppingItemNeedsAction,
  shoppingBillingIsRecordedSeparately,
} from "./shoppingListStatus";

export {
  SHOPPING_LIST_INVOICED_STATUS,
  isShoppingListStatusClosed,
  shoppingItemNeedsAction,
};

export const shoppingListClosedStatuses = [SHOPPING_LIST_STATUS.installed, SHOPPING_LIST_INVOICED_STATUS];

const cleanString = (value) => {
  if (value === null || value === undefined) return "";
  if (typeof value === "string" || typeof value === "number") return String(value).trim();
  if (typeof value === "boolean") return value ? "true" : "";
  if (value?.id) return String(value.id).trim();
  return "";
};

const firstString = (...values) => {
  for (const value of values) {
    const cleanValue = cleanString(value);
    if (cleanValue) return cleanValue;
  }

  return "";
};

const isInvoicedValue = (value) => {
  const normalizedValue = normalizeShoppingListStatus(value);
  return normalizedValue === "invoiced" || normalizedValue === "paid";
};
const issuedInvoiceStatuses = new Set(["open", "overdue", "partiallypaid", "paid", "uncollectible", "invoiced"]);

const truthyBoolean = (...values) => values.some((value) => Boolean(value));

const linkedJobIdFrom = (shoppingItem = {}, purchasedItem = {}, preferPurchasedContext = false) =>
  preferPurchasedContext
    ? firstString(purchasedItem.jobId, purchasedItem.workOrderId, purchasedItem.assignedJobId, shoppingItem.jobId, shoppingItem.workOrderId)
    : firstString(shoppingItem.jobId, shoppingItem.workOrderId, purchasedItem.jobId, purchasedItem.workOrderId, purchasedItem.assignedJobId);

const firestoreDocRef = (db, companyId, collectionName, itemId) =>
  doc(db, "companies", companyId, collectionName, itemId);

const shoppingDocRef = (db, companyId, shoppingItemId, shoppingCollectionName = "shoppingList") =>
  firestoreDocRef(db, companyId, shoppingCollectionName, shoppingItemId);

const purchaseDocRef = (db, companyId, purchasedItemId) =>
  firestoreDocRef(db, companyId, "purchasedItems", purchasedItemId);

const jobDocRef = (db, companyId, jobId) =>
  firestoreDocRef(db, companyId, "workOrders", jobId);

const safeGetDocData = async (ref) => {
  const snap = await getDoc(ref);
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
};

const addPurchasedItemToJob = async ({
  db,
  companyId,
  jobId,
  purchasedItemId,
  shoppingItemId = "",
  now,
}) => {
  if (!db || !companyId || !jobId || !purchasedItemId) return;

  const updates = {
    purchasedItemsIds: arrayUnion(purchasedItemId),
    updatedAt: now,
  };

  if (shoppingItemId) {
    updates.shoppingListItemIds = arrayUnion(shoppingItemId);
  }

  try {
    await updateDoc(jobDocRef(db, companyId, jobId), updates);
  } catch (error) {
    console.warn(`Could not add purchased item ${purchasedItemId} to job ${jobId}`, error);
  }
};

export const buildShoppingPurchaseSyncPayloads = ({
  shoppingItem = {},
  purchasedItem = {},
  shoppingItemId = "",
  purchasedItemId = "",
  invoiced,
  preferPurchasedContext = false,
  jobData = {},
} = {}) => {
  const jobId = firstString(linkedJobIdFrom(shoppingItem, purchasedItem, preferPurchasedContext), jobData.id);
  const offlineSource = shoppingItem.offlineBillingStatus ? shoppingItem : purchasedItem.offlineBillingStatus ? purchasedItem : null;
  const salesInvoiceSource = !jobId && !offlineSource && (purchaseInvoiceId(shoppingItem) ? shoppingItem : purchaseInvoiceId(purchasedItem) ? purchasedItem : null);
  const salesInvoiceStatus = normalizeShoppingListStatus(salesInvoiceSource?.invoiceStatus);
  const salesInvoiceIssued = salesInvoiceStatus !== "draft" &&
    (salesInvoiceSource?.invoiced === true || issuedInvoiceStatuses.has(salesInvoiceStatus));
  const nextInvoiced = !shoppingItem.materialUsageOnly && (salesInvoiceSource ? salesInvoiceIssued : Boolean(offlineSource) || (jobId
    ? truthyBoolean(shoppingItem.invoiced, purchasedItem.invoiced, isInvoicedValue(shoppingItem.status))
    : invoiced ?? truthyBoolean(purchasedItem.invoiced, shoppingItem.invoiced,
      isInvoicedValue(purchasedItem.invoiceStatus), isInvoicedValue(shoppingItem.invoiceStatus), isInvoicedValue(shoppingItem.status))));
  const invoiceStatus = salesInvoiceSource?.invoiceStatus || offlineSource?.invoiceStatus || (nextInvoiced ? "Invoiced" : "");
  const jobName = preferPurchasedContext
    ? firstString(purchasedItem.jobName, purchasedItem.jobInternalId, shoppingItem.jobName, shoppingItem.jobInternalId, jobData.jobName, jobData.internalId)
    : firstString(shoppingItem.jobName, shoppingItem.jobInternalId, purchasedItem.jobName, purchasedItem.jobInternalId, jobData.jobName, jobData.internalId);
  const customerId = preferPurchasedContext
    ? firstString(purchasedItem.customerId, purchasedItem.customerID, shoppingItem.customerId, shoppingItem.customerID, jobData.customerId, jobData.customerID)
    : firstString(shoppingItem.customerId, shoppingItem.customerID, purchasedItem.customerId, purchasedItem.customerID, jobData.customerId, jobData.customerID);
  const customerName = preferPurchasedContext
    ? firstString(purchasedItem.customerName, shoppingItem.customerName, jobData.customerName)
    : firstString(shoppingItem.customerName, purchasedItem.customerName, jobData.customerName);
  const serviceLocationId = preferPurchasedContext
    ? firstString(purchasedItem.serviceLocationId, shoppingItem.serviceLocationId, jobData.serviceLocationId)
    : firstString(shoppingItem.serviceLocationId, purchasedItem.serviceLocationId, jobData.serviceLocationId);
  const serviceLocationName = preferPurchasedContext
    ? firstString(purchasedItem.serviceLocationName, shoppingItem.serviceLocationName, jobData.serviceLocationName)
    : firstString(shoppingItem.serviceLocationName, purchasedItem.serviceLocationName, jobData.serviceLocationName);
  const serviceLocationAddress = preferPurchasedContext
    ? firstString(purchasedItem.serviceLocationAddress, shoppingItem.serviceLocationAddress, jobData.serviceLocationAddress)
    : firstString(shoppingItem.serviceLocationAddress, purchasedItem.serviceLocationAddress, jobData.serviceLocationAddress);
  const productId = firstString(
    shoppingItem.productId,
    shoppingItem.genericItemId,
    shoppingItem.subCategory === "Product" || shoppingItem.itemType === "Product" ? shoppingItem.itemId : "",
    purchasedItem.productId,
    purchasedItem.genericItemId
  );
  const productName = firstString(
    shoppingItem.productName,
    shoppingItem.genericItemName,
    productId ? shoppingItem.name : "",
    purchasedItem.productName,
    purchasedItem.genericItemName
  );
  const databaseItemId = preferPurchasedContext
    ? firstString(purchasedItem.dbItemId, purchasedItem.dataBaseItemId, purchasedItem.vendorItemId, purchasedItem.itemId, shoppingItem.dbItemId)
    : firstString(shoppingItem.dbItemId, purchasedItem.dbItemId, purchasedItem.dataBaseItemId, purchasedItem.vendorItemId, purchasedItem.itemId);
  const databaseItemName = preferPurchasedContext
    ? firstString(purchasedItem.dbItemName, shoppingItem.dbItemName, shoppingItem.itemName)
    : firstString(shoppingItem.dbItemName, shoppingItem.itemName, purchasedItem.dbItemName);
  const invoiceId = purchaseInvoiceId(salesInvoiceSource || {}) || firstString(
    purchasedItem.invoiceRef,
    purchasedItem.invoiceId,
    purchasedItem.salesInvoiceId,
    shoppingItem.invoiceRef,
    shoppingItem.invoiceId,
    shoppingItem.salesInvoiceId,
    jobData.invoiceRef,
    jobData.invoiceId,
    jobData.salesInvoiceId
  );
  const invoiceType = salesInvoiceSource?.invoiceType || firstString(
    purchasedItem.invoiceType,
    shoppingItem.invoiceType,
    jobData.invoiceType,
    salesInvoiceSource ? "salesInvoice" : invoiceId ? "job" : ""
  );
  const nonInvoicedJobBillingStatus = isInvoicedValue(purchasedItem.jobBillingStatus)
    ? "handledByJob"
    : purchasedItem.jobBillingStatus || "handledByJob";
  const existingShoppingStatus = shoppingItem.status || "";
  const existingShoppingStatusIsInvoiced = isInvoicedValue(existingShoppingStatus);
  const linkedShoppingStatus =
    shoppingItem.installedAt ? "Installed"
      : nextInvoiced && !jobId && !salesInvoiceSource && !shoppingBillingIsRecordedSeparately(shoppingItem)
      ? SHOPPING_LIST_INVOICED_STATUS
      : existingShoppingStatusIsInvoiced
        ? purchasedItemId ? "Purchased" : ""
        : isShoppingListStatusClosed(existingShoppingStatus)
        ? canonicalShoppingListStatus(existingShoppingStatus)
        : purchasedItemId
          ? "Purchased"
          : canonicalShoppingListStatus(existingShoppingStatus);

  const purchasePayload = {
    shoppingListItemId: shoppingItemId,
    invoiced: nextInvoiced,
    invoiceStatus,
    status: nextInvoiced ? "Invoiced" : jobId ? "Connected to Job" : invoiceStatus === "draft" ? "Invoice Draft" : purchasedItem.status || "",
  };

  if (offlineSource) {
    for (const field of ["offlineBillingStatus", "offlineCashAmountCents", "cashReceivedAt", "externalInvoiceReference", "offlineBillingRecordedAt", "offlineBillingRecordedByUserId"]) {
      if (offlineSource[field] !== undefined) purchasePayload[field] = offlineSource[field];
    }
  }

  if (jobId) {
    purchasePayload.jobId = jobId;
    purchasePayload.workOrderId = jobId;
    purchasePayload.assignedJobId = jobId;
    purchasePayload.assignedToJob = true;
    purchasePayload.assignmentStatus = "assignedToJob";
    purchasePayload.billingOwner = "job";
    purchasePayload.jobBillingStatus = nextInvoiced ? "invoiced" : nonInvoicedJobBillingStatus;
    purchasePayload.jobBillable = !shoppingItem.materialUsageOnly && Boolean(purchasedItem.jobBillable ?? purchasedItem.billable);
    if (shoppingItem.materialUsageOnly) purchasePayload.materialUsageOnly = true;
    purchasePayload.jobBillingRate = purchasedItem.jobBillingRate || purchasedItem.billingRate || purchasedItem.price || 0;
  } else if (purchasePayload.billingOwner !== "job") {
    purchasePayload.billingOwner = purchasedItem.billingOwner || "purchasedItem";
  }

  if (jobName) {
    purchasePayload.jobName = jobName;
    purchasePayload.jobInternalId = jobName;
  }

  if (customerId || customerName) {
    purchasePayload.customerId = customerId;
    purchasePayload.customerName = customerName;
  }

  if (serviceLocationId) purchasePayload.serviceLocationId = serviceLocationId;
  if (serviceLocationName) purchasePayload.serviceLocationName = serviceLocationName;
  if (serviceLocationAddress) purchasePayload.serviceLocationAddress = serviceLocationAddress;
  if (productId && !purchasedItem.productId) purchasePayload.productId = productId;
  if (productId && !purchasedItem.genericItemId) purchasePayload.genericItemId = productId;
  if (productName && !purchasedItem.productName) purchasePayload.productName = productName;
  if (databaseItemId && !purchasedItem.itemId) purchasePayload.itemId = databaseItemId;

  if (invoiceId && (salesInvoiceSource || nextInvoiced)) {
    purchasePayload.invoiceId = invoiceId;
    purchasePayload.invoiceRef = invoiceId;
    purchasePayload.invoiceType = invoiceType || "job";
    if (salesInvoiceSource) purchasePayload.salesInvoiceId = invoiceId;
  }

  const shoppingPayload = {
    purchasedItem: purchasedItemId,
    invoiced: nextInvoiced,
    invoiceStatus,
    status: linkedShoppingStatus,
    needsAction: shoppingItemNeedsAction(linkedShoppingStatus),
  };

  if (jobId) {
    shoppingPayload.category = "Job";
    shoppingPayload.jobId = jobId;
    shoppingPayload.jobName = jobName || shoppingItem.jobName || purchasedItem.jobName || "";
  } else if (customerId && !shoppingItem.category) {
    shoppingPayload.category = "Customer";
  }

  if (customerId || customerName) {
    shoppingPayload.customerId = customerId;
    shoppingPayload.customerName = customerName;
  }

  if (serviceLocationId) shoppingPayload.serviceLocationId = serviceLocationId;
  if (serviceLocationName) shoppingPayload.serviceLocationName = serviceLocationName;
  if (serviceLocationAddress) shoppingPayload.serviceLocationAddress = serviceLocationAddress;
  if (productId && !shoppingItem.productId) shoppingPayload.productId = productId;
  if (productId && !shoppingItem.genericItemId) shoppingPayload.genericItemId = productId;
  if (productId && !shoppingItem.itemId) shoppingPayload.itemId = productId;
  if (productId && !shoppingItem.subCategory) shoppingPayload.subCategory = "Product";
  if (productName && !shoppingItem.productName) shoppingPayload.productName = productName;
  if (!productId && databaseItemId && !shoppingItem.dbItemId) shoppingPayload.dbItemId = databaseItemId;
  if (!productId && databaseItemId && !shoppingItem.itemId) shoppingPayload.itemId = databaseItemId;
  if (!productId && databaseItemName && !shoppingItem.dbItemName) shoppingPayload.dbItemName = databaseItemName;
  if (!shoppingItem.name && (productName || purchasedItem.name)) shoppingPayload.name = productName || purchasedItem.name;

  if (invoiceId && (salesInvoiceSource || nextInvoiced)) {
    shoppingPayload.invoiceId = invoiceId;
    shoppingPayload.invoiceRef = invoiceId;
    shoppingPayload.invoiceType = invoiceType || "job";
    if (salesInvoiceSource) shoppingPayload.salesInvoiceId = invoiceId;
  }

  return {
    purchasePayload,
    shoppingPayload,
  };
};

export const syncLinkedShoppingPurchase = async ({
  db,
  companyId,
  shoppingItemId = "",
  purchasedItemId = "",
  shoppingCollectionName = "shoppingList",
  shoppingItemData = null,
  purchasedItemData = null,
  previousShoppingItemId = "",
  previousPurchasedItemId = "",
  invoiced,
  preferPurchasedContext = false,
} = {}) => {
  if (!db || !companyId) return { purchasePayload: {}, shoppingPayload: {} };

  let resolvedShoppingItemId = cleanString(shoppingItemId);
  let resolvedPurchasedItemId = cleanString(purchasedItemId);
  let shoppingItem = shoppingItemData || null;
  let purchasedItem = purchasedItemData || null;

  if (!purchasedItem && resolvedPurchasedItemId) {
    purchasedItem = await safeGetDocData(purchaseDocRef(db, companyId, resolvedPurchasedItemId));
  }

  if (!shoppingItem && resolvedShoppingItemId) {
    shoppingItem = await safeGetDocData(shoppingDocRef(db, companyId, resolvedShoppingItemId, shoppingCollectionName));
  }

  if (!resolvedShoppingItemId && purchasedItem?.shoppingListItemId) {
    resolvedShoppingItemId = cleanString(purchasedItem.shoppingListItemId);
    shoppingItem = await safeGetDocData(shoppingDocRef(db, companyId, resolvedShoppingItemId, shoppingCollectionName));
  }

  if (!resolvedPurchasedItemId && shoppingItem?.purchasedItem) {
    resolvedPurchasedItemId = cleanString(shoppingItem.purchasedItem);
    purchasedItem = await safeGetDocData(purchaseDocRef(db, companyId, resolvedPurchasedItemId));
  }

  const now = Timestamp.now();
  if (resolvedShoppingItemId && shoppingItem && resolvedPurchasedItemId && purchasedItem) {
    const shoppingRef = shoppingDocRef(db, companyId, resolvedShoppingItemId, shoppingCollectionName);
    const purchaseRef = purchaseDocRef(db, companyId, resolvedPurchasedItemId);
    const { purchasePayload, shoppingPayload } = await runTransaction(db, async (transaction) => {
      const [currentShopping, currentPurchase] = await Promise.all([transaction.get(shoppingRef), transaction.get(purchaseRef)]);
      if (!currentShopping.exists() || !currentPurchase.exists()) throw new Error("The shopping item or purchase was removed.");
      const shopping = { ...shoppingItem, ...currentShopping.data() };
      const purchase = { ...purchasedItem, ...currentPurchase.data() };
      const shoppingInvoiceId = purchaseInvoiceId(shopping);
      const existingPurchaseInvoiceId = purchaseInvoiceId(purchase);
      if (shoppingInvoiceId && (
        (existingPurchaseInvoiceId && existingPurchaseInvoiceId !== shoppingInvoiceId) ||
        (purchase.invoiced && !existingPurchaseInvoiceId) || purchase.offlineBillingStatus ||
        purchase.returned || purchase.personalPurchase ||
        (shopping.customerId && purchase.customerId && shopping.customerId !== purchase.customerId)
      )) throw new Error("Review the purchase and invoice before connecting these items.");
      if (existingPurchaseInvoiceId && purchase.shoppingListItemId && purchase.shoppingListItemId !== resolvedShoppingItemId) {
        throw new Error("This purchase is already linked to an invoice on another shopping item.");
      }
      const currentJobId = linkedJobIdFrom(shopping, purchase, preferPurchasedContext);
      if (currentJobId && ((shopping.jobId && purchase.jobId && shopping.jobId !== purchase.jobId) ||
          purchase.returned || purchase.personalPurchase)) {
        throw new Error("Review the purchase assignment before matching this job material.");
      }

      const previousPurchase = previousPurchasedItemId && previousPurchasedItemId !== resolvedPurchasedItemId
        ? await transaction.get(purchaseDocRef(db, companyId, previousPurchasedItemId)) : null;
      const previousShopping = previousShoppingItemId && previousShoppingItemId !== resolvedShoppingItemId
        ? await transaction.get(shoppingDocRef(db, companyId, previousShoppingItemId, shoppingCollectionName)) : null;
      const currentJob = currentJobId ? await transaction.get(jobDocRef(db, companyId, currentJobId)) : null;
      const payloads = buildShoppingPurchaseSyncPayloads({
        shoppingItem: shopping,
        purchasedItem: purchase,
        shoppingItemId: resolvedShoppingItemId,
        purchasedItemId: resolvedPurchasedItemId,
        invoiced: currentJobId ? undefined : invoiced,
        preferPurchasedContext,
        jobData: currentJob?.exists() ? { id: currentJob.id, ...currentJob.data() } : {},
      });

      if (previousPurchase?.exists()) transaction.update(previousPurchase.ref, { shoppingListItemId: "", updatedAt: now });
      if (previousShopping?.exists()) transaction.update(previousShopping.ref, { purchasedItem: "", updatedAt: now });
      transaction.update(purchaseRef, {
        ...payloads.purchasePayload,
        updatedAt: now,
        ...(payloads.purchasePayload.invoiced ? { invoicedAt: purchase.invoicedAt || now } : {}),
      });
      transaction.update(shoppingRef, {
        ...payloads.shoppingPayload,
        updatedAt: now,
        ...(payloads.shoppingPayload.invoiced ? { invoicedAt: shopping.invoicedAt || now } : {}),
      });
      return payloads;
    });
    if (purchasePayload.jobId) {
      await addPurchasedItemToJob({
        db, companyId, jobId: purchasePayload.jobId, purchasedItemId: resolvedPurchasedItemId,
        shoppingItemId: resolvedShoppingItemId, now,
      });
    }
    return { purchasePayload, shoppingPayload, shoppingItemId: resolvedShoppingItemId, purchasedItemId: resolvedPurchasedItemId };
  }

  const linkedJobId = linkedJobIdFrom(shoppingItem || {}, purchasedItem || {}, preferPurchasedContext);
  const linkedJob = linkedJobId ? await safeGetDocData(jobDocRef(db, companyId, linkedJobId)) : null;
  const effectiveInvoiced = linkedJobId ? undefined : invoiced;

  if (previousPurchasedItemId && previousPurchasedItemId !== resolvedPurchasedItemId) {
    const previousPurchaseRef = purchaseDocRef(db, companyId, previousPurchasedItemId);
    const previousPurchase = await safeGetDocData(previousPurchaseRef);
    if (previousPurchase) {
      await updateDoc(previousPurchaseRef, {
        shoppingListItemId: "",
        updatedAt: now,
      });
    }
  }

  if (previousShoppingItemId && previousShoppingItemId !== resolvedShoppingItemId) {
    const previousShoppingRef = shoppingDocRef(db, companyId, previousShoppingItemId, shoppingCollectionName);
    const previousShopping = await safeGetDocData(previousShoppingRef);
    if (previousShopping) {
      await updateDoc(previousShoppingRef, {
        purchasedItem: "",
        updatedAt: now,
      });
    }
  }

  if ((!resolvedShoppingItemId || !shoppingItem) && resolvedPurchasedItemId && purchasedItem && effectiveInvoiced !== undefined) {
    const nextInvoiced = Boolean(effectiveInvoiced);
    const purchaseJobId = firstString(linkedJobId, purchasedItem.jobId, purchasedItem.workOrderId, purchasedItem.assignedJobId);
    const invoiceId = firstString(
      purchasedItem.invoiceRef,
      purchasedItem.invoiceId,
      purchasedItem.salesInvoiceId,
      linkedJob?.invoiceRef,
      linkedJob?.invoiceId,
      linkedJob?.salesInvoiceId
    );
    const invoiceType = firstString(purchasedItem.invoiceType, linkedJob?.invoiceType, invoiceId ? "job" : "");
    await updateDoc(purchaseDocRef(db, companyId, resolvedPurchasedItemId), {
      invoiced: nextInvoiced,
      invoiceStatus: nextInvoiced ? "Invoiced" : "",
      status: nextInvoiced
        ? "Invoiced"
        : purchasedItem.jobId || purchasedItem.workOrderId || purchasedItem.assignedJobId
          ? "Connected to Job"
          : purchasedItem.status || "",
      jobBillingStatus:
        purchaseJobId
          ? nextInvoiced
            ? "invoiced"
            : isInvoicedValue(purchasedItem.jobBillingStatus)
              ? "handledByJob"
              : purchasedItem.jobBillingStatus || "handledByJob"
          : purchasedItem.jobBillingStatus || "",
      updatedAt: now,
      ...(nextInvoiced ? {
        invoicedAt: purchasedItem.invoicedAt || now,
        ...(purchaseJobId ? { jobInvoicedAt: purchasedItem.jobInvoicedAt || now } : {}),
        invoiceId,
        invoiceRef: invoiceId,
        invoiceType: invoiceType || "job",
      } : {}),
    });

    if (purchaseJobId) {
      await addPurchasedItemToJob({
        db,
        companyId,
        jobId: purchaseJobId,
        purchasedItemId: resolvedPurchasedItemId,
        shoppingItemId: resolvedShoppingItemId,
        now,
      });
    }

    return {
      purchasePayload: {
        invoiced: nextInvoiced,
        invoiceStatus: nextInvoiced ? "Invoiced" : "",
        status: nextInvoiced
          ? "Invoiced"
          : purchasedItem.jobId || purchasedItem.workOrderId || purchasedItem.assignedJobId
            ? "Connected to Job"
            : purchasedItem.status || "",
      },
      shoppingPayload: {},
      shoppingItemId: resolvedShoppingItemId,
      purchasedItemId: resolvedPurchasedItemId,
    };
  }

  if ((!resolvedPurchasedItemId || !purchasedItem) && resolvedShoppingItemId && shoppingItem && effectiveInvoiced !== undefined) {
    const nextInvoiced = Boolean(effectiveInvoiced);
    const nextStatus = nextInvoiced
      ? SHOPPING_LIST_INVOICED_STATUS
      : normalizeShoppingListStatus(shoppingItem.status) === "invoiced"
        ? "Purchased"
        : canonicalShoppingListStatus(shoppingItem.status);

    await updateDoc(shoppingDocRef(db, companyId, resolvedShoppingItemId, shoppingCollectionName), {
      invoiced: nextInvoiced,
      invoiceStatus: nextInvoiced ? "Invoiced" : "",
      status: nextStatus,
      needsAction: shoppingItemNeedsAction(nextStatus),
      updatedAt: now,
      ...(nextInvoiced ? {
        invoicedAt: shoppingItem.invoicedAt || now,
        invoiceId: firstString(shoppingItem.invoiceRef, shoppingItem.invoiceId, shoppingItem.salesInvoiceId, linkedJob?.invoiceRef, linkedJob?.invoiceId, linkedJob?.salesInvoiceId),
        invoiceRef: firstString(shoppingItem.invoiceRef, shoppingItem.invoiceId, shoppingItem.salesInvoiceId, linkedJob?.invoiceRef, linkedJob?.invoiceId, linkedJob?.salesInvoiceId),
        invoiceType: firstString(shoppingItem.invoiceType, linkedJob?.invoiceType, "job"),
      } : {}),
    });

    return {
      purchasePayload: {},
      shoppingPayload: {
        invoiced: nextInvoiced,
        invoiceStatus: nextInvoiced ? "Invoiced" : "",
        status: nextStatus,
        needsAction: shoppingItemNeedsAction(nextStatus),
      },
      shoppingItemId: resolvedShoppingItemId,
      purchasedItemId: resolvedPurchasedItemId,
    };
  }

  return { purchasePayload: {}, shoppingPayload: {} };
};
