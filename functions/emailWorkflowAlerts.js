const { FieldValue } = require('firebase-admin/firestore');
const { alphaNeedsCreditReview, clean } = require('./emailWorkflowParsing');

function emailWorkflowAlert({ id, companyId, source, sourceId, title, message, severity, type, route }) {
  return {
    id, companyId, recipientCompanyId: companyId, source, sourceId,
    title, name: title, message, description: message, severity, type, route,
    status: 'unread', read: false, targetScope: 'team',
    deliveryTargets: ['web', 'ios'], channels: { dashboard: true, ios: true, push: true },
    date: FieldValue.serverTimestamp(), createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
  };
}

function alphaReceiptAlert(companyId, sourceId, draft, receiptId) {
  const credit = alphaNeedsCreditReview(draft);
  const invoiceNumber = clean(draft.number, 61);
  const document = credit ? 'Alpha Water return or credit' : 'Alpha Water invoice';
  return emailWorkflowAlert({
    id: 'email_alpha_receipt_' + sourceId,
    companyId, source: 'emailAlphaReceipts', sourceId,
    title: document + (receiptId ? ' saved' : ' received'),
    message: `${document}${invoiceNumber ? ' #' + invoiceNumber : ''}`
      + (receiptId ? ' was saved automatically to Receipts.' : ' is ready for receipt review.'),
    severity: receiptId ? 'success' : credit ? 'warning' : 'info',
    type: receiptId ? 'alpha_receipt_saved' : 'alpha_receipt_received',
    route: receiptId ? `/company/receipts/detail/${encodeURIComponent(receiptId)}`
      : `/company/receipts/review/${encodeURIComponent(sourceId)}`,
  });
}

function quickBooksApprovalAlertId(sourceId) {
  return 'email_quickbooks_approval_' + sourceId;
}

function writeQuickBooksApprovalAlert(tx, company, sourceId, approval, jobId, existingAlert, planName) {
  const route = jobId ? `/company/jobs/detail/${encodeURIComponent(jobId)}/billing` : '/company/jobs/billing';
  const message = `QuickBooks approved estimate #${approval.number}${planName ? ' for ' + planName : ''}.`
    + (jobId ? '' : ' Add its email estimate number to the matching job or plan.');
  const id = quickBooksApprovalAlertId(sourceId);
  const ref = company.collection('alerts').doc(id);
  const relatedJob = jobId ? {
    hasItem: true, itemId: jobId, itemName: 'Linked job',
    relatedEntity: { type: 'job', id: jobId, label: 'Linked job', companyId: company.id, webPath: route },
  } : {};

  if (existingAlert) {
    tx.update(ref, { route, message, description: message, ...relatedJob, updatedAt: FieldValue.serverTimestamp() });
    return;
  }
  tx.create(ref, {
    ...emailWorkflowAlert({
      id, companyId: company.id, source: 'emailQuickBooksEstimates', sourceId,
      title: 'QuickBooks estimate approved', message, severity: 'success',
      type: 'quickbooks_estimate_accepted', route,
    }),
    ...relatedJob,
  });
}

module.exports = { alphaReceiptAlert, quickBooksApprovalAlertId, writeQuickBooksApprovalAlert };
