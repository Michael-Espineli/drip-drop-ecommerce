import { failedPayments, paymentFailureGuidance } from './failedPayments';

const invoice = { id: 'invoice', companyId: 'pool-co', status: 'open', amountDueCents: 12000 };
const payment = { invoiceId: invoice.id, companyId: invoice.companyId, status: 'failed', updatedAt: 10 };

test('counts each failed invoice once and excludes payments that are resolved or processing', () => {
  expect(failedPayments([invoice], [payment, { ...payment, updatedAt: 12 }])).toHaveLength(1);
  expect(failedPayments([{ ...invoice, amountDueCents: 0 }], [payment])).toEqual([]);
  expect(failedPayments([{ ...invoice, paymentProcessing: true }], [payment])).toEqual([]);
  expect(failedPayments([invoice], [payment, { ...payment, updatedAt: 12, status: 'posted' }])).toEqual([]);
  expect(failedPayments([invoice], [{ ...payment, companyId: 'other' }])).toEqual([]);
});

test('guidance distinguishes authentication, returns and invoice finalization', () => {
  const action = { ...invoice, paymentActionRequired: true };
  const bankReturn = { ...invoice, id: 'return', paymentReviewRequired: true, paymentReviewReason: 'stripeReversal' };
  const draft = { ...invoice, id: 'draft', status: 'draft', paymentFailureCode: 'invoice_finalization_failed' };
  const guidance = failedPayments([action, bankReturn, draft], []).map(paymentFailureGuidance);
  expect(guidance.map(item => item.label)).toEqual(['Stripe could not issue the invoice', 'Customer authentication required', 'Payment returned']);
});
