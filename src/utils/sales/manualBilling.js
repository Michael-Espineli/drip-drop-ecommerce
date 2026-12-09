import { httpsCallable } from 'firebase/functions';
import { functions } from '../config';
import { billingPeriod } from './billingCalendar';
import { manageSalesInvoice } from './invoiceCommands';

export { invoiceBalanceCents } from './financialMetrics';

export const getSubscriptionBillingPeriodPreview = (subscription = {}) => billingPeriod(subscription);

export const createManualSubscriptionInvoice = async (_db, subscription = {}, options = {}) => {
  const period = getSubscriptionBillingPeriodPreview(subscription);
  const response = await httpsCallable(functions, 'createManualSalesSubscriptionInvoice')({
    companyId: subscription.companyId, billingSubscriptionId: subscription.id,
    expectedPeriodStartMillis: (() => {
      const value=subscription.manualBillingNextPeriodStart||subscription.currentPeriodStart||subscription.agreementSnapshot?.acceptedAt||subscription.createdAt;
      return value?.toMillis?.() ?? value?.getTime?.() ?? (typeof value==='number'?value:Date.parse(value));
    })(), memo: options.memo || '',
  });
  return {...response.data, period};
};

export const recordManualSalesPayment = async (_db, invoiceId, payment = {}, options = {}) => {
  if (!invoiceId || !options.companyId || !options.requestId) throw new Error('An invoice, company, and saved receipt request are required.');
  return manageSalesInvoice({
    action: 'recordPayment', invoiceId, companyId: options.companyId, requestId: options.requestId,
    payment: { amountCents: payment.amountCents, method: payment.method, referenceNumber: payment.referenceNumber || '',
      memo: payment.memo || '', receivedAtMillis: payment.receivedAtMillis },
  });
};
