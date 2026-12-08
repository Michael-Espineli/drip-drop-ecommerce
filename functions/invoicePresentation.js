const { HttpsError } = require('./appErrors');

function parseCustomerPresentation(value) {
  if (value === undefined || value === 'itemized' || value === 'totalOnly') return value;
  throw new HttpsError('invalid-argument', 'Choose Itemized or Total only.');
}

function supportsTotalOnly(invoice) {
  return !invoice.stripeInvoiceId && !invoice.stripeHostedInvoiceUrl && !invoice.stripeInvoicePdfUrl &&
    !invoice.stripeSubscriptionId && !invoice.billingSubscriptionId;
}

module.exports = { parseCustomerPresentation, supportsTotalOnly };
