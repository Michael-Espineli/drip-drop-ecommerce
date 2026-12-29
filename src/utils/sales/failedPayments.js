import { invoiceBalanceCents } from './financialMetrics';

export const failedPaymentsPath = '/company/sales/failed-payments';
const statusKey = value => String(value || '').replace(/[^a-z0-9]/gi, '').toLowerCase();
const time = value => value?.toMillis?.() ?? (typeof value === 'number' ? value : Date.parse(value) || 0);
const settledStatuses = new Set(['paid', 'void', 'voided', 'canceled', 'cancelled', 'uncollectible', 'refunded', 'writtenoff']);

export function failedPayments(invoices, payments) {
  const latestByInvoice = new Map();
  for (const payment of payments) {
    const key = `${payment.companyId}/${payment.invoiceId}`;
    const date = time(payment.updatedAt || payment.receivedAt || payment.createdAt);
    const latest = latestByInvoice.get(key);
    if (payment.invoiceId && (!latest || date > latest.date)) latestByInvoice.set(key, { payment, date });
  }

  return invoices.flatMap(invoice => {
    const status = statusKey(invoice.status);
    const balance = invoiceBalanceCents(invoice);
    const failedFinalization = status === 'draft' && (invoice.paymentFailureCode === 'invoice_finalization_failed' ||
      (invoice.lastStripeEventType === 'invoice.finalization_failed' && invoice.lastPaymentFailure));
    if (settledStatuses.has(status) || (status === 'draft' && !failedFinalization) ||
        (balance <= 0 && !failedFinalization) || invoice.paymentProcessing) return [];

    const latest = latestByInvoice.get(`${invoice.companyId}/${invoice.id}`);
    const latestStatus = statusKey(latest?.payment.status);
    const needsReview = invoice.paymentReviewRequired || status === 'paymentreview';
    let code = invoice.paymentFailureCode;
    if (needsReview && invoice.paymentReviewReason === 'stripeReversal') code = 'bank_return';
    else if (failedFinalization) code = 'invoice_finalization_failed';
    else if (invoice.paymentActionRequired) code = 'authentication_required';
    else if (!code && (invoice.lastPaymentFailure ||
      (invoice.paymentFailureCode == null && invoice.lastStripeEventType === 'invoice.payment_failed') || latestStatus === 'failed')) code = 'payment_failed';
    else if (!code && latestStatus === 'reversed') code = 'bank_return';
    if (!code || (!needsReview && ['pending', 'processing'].includes(latestStatus) && latest.date > time(invoice.paymentFailureAt))) return [];

    const date = time(invoice.paymentFailureAt) || (['failed', 'reversed'].includes(latestStatus) ? latest.date : 0) || time(invoice.updatedAt);
    return [{ invoice, code, date, balance, needsReview }];
  }).sort((left, right) => right.date - left.date || left.invoice.id.localeCompare(right.invoice.id));
}

export function paymentFailureGuidance({ code, needsReview }) {
  if (code === 'bank_return') return {
    label: 'Payment returned',
    instructions: needsReview
      ? 'Open the invoice and confirm the return and outstanding balance in its payment history. After confirming the return, ask the customer for a different payment method and resend the invoice.'
      : 'The invoice is open for payment. Resend it so the customer can pay the outstanding balance with a different card or bank account.',
  };
  if (needsReview) return {
    label: 'Payment needs reconciliation',
    instructions: 'Open the invoice and review its payment history and adjustments. Confirm the outstanding balance before asking the customer to pay again.',
  };
  if (code === 'invoice_finalization_failed') return {
    label: 'Stripe could not issue the invoice',
    instructions: 'Open the invoice and refresh its Stripe status. Review the Stripe error, line items, and customer billing details. Send the invoice after it is issued.',
  };
  if (code === 'authentication_required') return {
    label: 'Customer authentication required',
    instructions: 'Resend the invoice with its secure payment link so the customer can authenticate and complete payment. Ask for a different payment method if authentication keeps failing.',
  };
  if (code === 'insufficient_funds') return {
    label: 'Insufficient funds',
    instructions: 'Ask the customer when funds will be available or resend the invoice so they can pay the outstanding balance with another method. Check for a scheduled Stripe retry before arranging another attempt.',
  };
  if (['expired_card', 'incorrect_number', 'incorrect_cvc', 'invalid_account', 'account_closed', 'bank_debit_failed', 'payment_method_unactivated', 'bank_account_unusable', 'bank_authorization_inactive', 'payment_method_unavailable'].includes(code)) return {
    label: 'Payment method needs attention',
    instructions: 'Resend the invoice so the customer can choose a valid card or bank account and pay the outstanding balance. Ask them to update their recurring payment method if this invoice is part of autopay.',
  };
  return {
    label: 'Payment failed',
    instructions: 'Resend the invoice so the customer can pay the outstanding balance through its secure link. Ask the customer to try another payment method if the original method still fails.',
  };
}
