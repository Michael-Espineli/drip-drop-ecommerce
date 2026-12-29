import { normalizeShoppingListStatus } from "./shoppingListStatus";

const issuedInvoiceStatuses = new Set([
  "open", "overdue", "partiallypaid", "paid", "uncollectible", "partiallyrefunded", "refunded",
  "issued", "invoiced", "external",
]);

export const purchaseIsConnectedToJob = (purchase = {}) => Boolean(
  purchase.jobId ||
  purchase.workOrderId ||
  purchase.assignedJobId ||
  purchase.assignedToJob ||
  purchase.assignmentStatus === "assignedToJob" ||
  purchase.billingOwner === "job"
);

export const purchaseInvoiceId = (purchase = {}) => purchase.salesInvoiceId || purchase.invoiceId || purchase.invoiceRef || "";

export const purchaseInvoiceStatusLabel = (purchase = {}) => {
  const status = normalizeShoppingListStatus(purchase.invoiceStatus);
  if (status === "draft" || (!status && normalizeShoppingListStatus(purchase.status) === "invoicedraft")) {
    return "Invoice Draft";
  }
  if (issuedInvoiceStatuses.has(status) || (!status && purchase.invoiced === true)) return "Invoiced";
  return purchaseInvoiceId(purchase) ? "Invoice Linked" : "";
};

export const purchaseNeedsStandaloneInvoice = (purchase = {}) => (
  purchase.billable === true && !purchase.invoiced && !purchaseInvoiceId(purchase) && !purchase.returned && !purchaseIsConnectedToJob(purchase)
);
