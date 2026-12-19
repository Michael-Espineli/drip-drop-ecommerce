const text = (value) => typeof value === "string" ? value.trim() : "";
const status = (value) => text(value).toLowerCase().replace(/[^a-z0-9]/g, "");
const hasId = (...values) => values.some(text);

export const shoppingPurchaseLink = (purchase) =>
  [purchase.shoppingListItemId, purchase.sourceShoppingListItemId, purchase.installedShoppingListItemId].map(text).find(Boolean);

export const linkedPurchaseId = (shopping) =>
  [shopping.purchasedItem, shopping.purchasedItemId, shopping.sourcePurchasedItemId, shopping.installedPurchasedItemId].map(text).find(Boolean);

export function purchaseResolution(purchase = {}) {
  if (purchase.returned === true || status(purchase.status) === "returned") return "Returned";
  if (purchase.personalPurchase === true || status(purchase.assignmentStatus) === "personal" ||
      status(purchase.billingOwner) === "personal" || status(purchase.status) === "personalpurchase") return "Personal";
  if (hasId(purchase.partApprovalRequestId, purchase.approvalRequestId, purchase.customerApprovalRequestId, purchase.partApprovalId)) {
    return "Part approval";
  }
  if (purchase.assignedToJob === true ||
      hasId(purchase.jobId, purchase.workOrderId, purchase.assignedJobId, purchase.installationJobId,
        purchase.installationTaskId, purchase.jobInternalId, purchase.jobName) ||
      status(purchase.billingOwner) === "job" ||
      [purchase.status, purchase.assignmentStatus].some((value) => ["assignedtojob", "connectedtojob"].includes(status(value))) ||
      ["handledbyjob", "invoiced", "paid"].includes(status(purchase.jobBillingStatus))) return "Job";
  if (shoppingPurchaseLink(purchase)) return "Shopping list";
  return "";
}

export function purchaseNeedsReconciliation(purchase) {
  return !purchaseResolution(purchase) && purchase.billable !== false && purchase.invoiced !== true &&
    !hasId(purchase.invoiceId, purchase.invoiceRef, purchase.salesInvoiceId) &&
    !["invoiced", "paid", "invoicedraft"].includes(status(purchase.status));
}

export function shoppingAvailableForReconciliation(item) {
  return item.billable !== false && item.vendorItem?.billable !== false && item.shoppingListActive !== false &&
    !item.planWorkspaceOnly && !item.returned &&
    !["returned", "rejected", "customerrejected", "canceled", "cancelled"].includes(status(item.status)) &&
    (!item.customerApprovalRequired ||
      ["approved", "resolved"].includes(status(item.customerApprovalStatus || item.customerApprovalResponse)));
}
