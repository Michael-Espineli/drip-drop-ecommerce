export const purchaseIsConnectedToJob = (purchase = {}) => Boolean(
  purchase.jobId ||
  purchase.workOrderId ||
  purchase.assignedJobId ||
  purchase.assignedToJob ||
  purchase.assignmentStatus === "assignedToJob" ||
  purchase.billingOwner === "job"
);

export const purchaseInvoiceId = (purchase = {}) => purchase.salesInvoiceId || purchase.invoiceId || purchase.invoiceRef || "";

export const purchaseNeedsStandaloneInvoice = (purchase = {}) => (
  purchase.billable === true && !purchase.invoiced && !purchaseInvoiceId(purchase) && !purchase.returned && !purchaseIsConnectedToJob(purchase)
);
