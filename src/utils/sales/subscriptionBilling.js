import { SalesBillingCollectionMethod } from '../models/Sales';

const statusKey = value => String(value || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
const invoiceStatuses = ['active', 'notstarted', 'pastdue', 'pendingpaymentmethod', 'pendingstripe', 'pending', 'manual', 'draft', ''];

export function subscriptionBilling(subscription = {}) {
  const method = subscription.billingCollectionMethod;
  const status = subscription.checkoutCancellationRequested ? subscription.status : subscription.stripeStatus || subscription.status;
  const active = statusKey(status) === 'active';
  const agreementOnHold = ['pausing', 'paused', 'resuming', 'ending', 'ended'].includes(
    subscription.serviceLifecycle?.status || subscription.agreementServiceStatus
  );
  const stripeManaged = method === SalesBillingCollectionMethod.automaticStripe || Boolean(subscription.stripeSubscriptionId) ||
    ['active', 'trialing', 'pastdue', 'unpaid', 'paused'].includes(statusKey(subscription.stripeStatus));
  const savedMethod = method === 'authorizedSavedMethod' || subscription.onboardingCollectionMethod === 'savedMethod';
  const autopay = stripeManaged || savedMethod || subscription.autopayEnabled === true || ['active', 'pastdue'].includes(statusKey(subscription.autopayStatus));
  const checkoutFinished = ['expired', 'canceled', 'failed', 'completed'].includes(statusKey(subscription.checkoutStatus));
  const checkoutStarted = Boolean(subscription.checkoutSessionId) || statusKey(subscription.autopayStatus) === 'checkoutstarted';
  const checkoutPending = Boolean(subscription.checkoutHold || (checkoutStarted && !checkoutFinished));
  const external = method === 'externalBilling';
  const manualBillingAllowed = subscription.manualBillingEnabled === true && !autopay && !agreementOnHold &&
    !external && method !== 'onboardingPending' && !checkoutPending && !subscription.checkoutCancellationRequested &&
    invoiceStatuses.includes(statusKey(status));
  const autoSend = manualBillingAllowed && subscription.manualBillingAutoSendEnabled === true &&
    ['email', 'customerPortal'].includes(subscription.invoiceDeliveryMethod || 'email');

  let workflow = 'Invoice setup needed';
  if (agreementOnHold) workflow = 'Billing on hold';
  else if (external) workflow = 'External billing';
  else if (checkoutPending) workflow = 'Autopay setup pending';
  else if (stripeManaged) workflow = 'Automatic Stripe billing';
  else if (autopay) workflow = 'Automatic payments';
  else if (method === 'onboardingPending') workflow = 'Billing setup pending';
  else if (autoSend) workflow = 'Sending invoices';
  else if (manualBillingAllowed) workflow = 'Recurring invoices';

  const statusLabel = active && !subscription.checkoutCancellationRequested
    ? `Active · ${autopay && !agreementOnHold && !checkoutPending ? 'Autopay' : workflow}`
    : '';
  return { status, statusLabel, workflow, stripeManaged, autopay, manualBillingAllowed, autoSend, agreementOnHold };
}
