export const purchaseIsConnectedToJob = (purchase = {}) => Boolean(
  purchase.jobId ||
  purchase.workOrderId ||
  purchase.assignedJobId ||
  purchase.assignedToJob ||
  purchase.assignmentStatus === "assignedToJob" ||
  purchase.billingOwner === "job"
);

export const purchaseNeedsStandaloneInvoice = (purchase = {}) => (
  purchase.billable === true && !purchase.invoiced && !purchase.returned && !purchaseIsConnectedToJob(purchase)
);
