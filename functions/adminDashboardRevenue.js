const { onCall } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');
const logger = require('firebase-functions/logger');
const { HttpsError } = require('./appErrors');
const { hasPlatformAdminAccess } = require('./platformAccess');
const { CUSTOMER_PAYMENT_FEE_POLICY, stripeSubscriptionApplicationFeePercent } = require('./stripe/applicationFee');
const { createStripeProxy } = require('./stripe/stripeClient');

const REPORT_DAYS = 30;
const DAY_SECONDS = 86_400;
const CACHE_MS = 60_000;
const CURRENCY = 'usd';

async function actualRefundCents(stripe, charge) {
  if (charge.amount_captured === charge.amount || !charge.amount_refunded) return charge.amount_refunded;

  // Acacia also records released authorizations as refunds on partial captures.
  let total = 0;
  for await (const refund of stripe.refunds.list({ charge: charge.id, limit: 100, expand: ['data.balance_transaction'] })) {
    if (refund.balance_transaction?.reporting_category === 'partial_capture_reversal'
      || refund.reason === 'expired_uncaptured_charge' || ['failed', 'canceled'].includes(refund.status)) continue;
    total += refund.amount;
  }
  return total;
}

async function readPlatformCharges(stripe, created) {
  const totals = { subscriptionCents: 0, directSalesCents: 0 };

  // No connected-account header. Destination charges and transfers that pass
  // through the platform balance are also excluded from platform sales.
  for await (const charge of stripe.charges.list({ created, limit: 100, expand: ['data.invoice'] })) {
    if (charge.currency !== CURRENCY || charge.status !== 'succeeded' || !charge.captured
      || charge.transfer_data || charge.source_transfer || charge.on_behalf_of
      || charge.destination || charge.transfer || charge.transfer_group) continue;

    const invoice = typeof charge.invoice === 'string'
      ? await stripe.invoices.retrieve(charge.invoice)
      : charge.invoice;
    const subscription = invoice?.subscription || invoice?.parent?.subscription_details?.subscription;
    const amount = charge.amount_captured - await actualRefundCents(stripe, charge);
    if (subscription) totals.subscriptionCents += amount;
    else totals.directSalesCents += amount;
  }

  return totals;
}

async function readProcessingFees(stripe, created) {
  let processingFeeCents = 0;
  for await (const fee of stripe.applicationFees.list({ created, limit: 100 })) {
    if (fee.currency === CURRENCY) processingFeeCents += fee.amount - fee.amount_refunded;
  }
  return processingFeeCents;
}

async function readStripeCosts(stripe, created) {
  let stripeCostCents = 0;
  for await (const transaction of stripe.balanceTransactions.list({ created, limit: 100 })) {
    if (transaction.currency !== CURRENCY
      || ['application_fee', 'application_fee_refund'].includes(transaction.type)) continue;

    stripeCostCents += transaction.fee;
    // Stripe records some fees and fee credits as standalone balance movements.
    if (transaction.reporting_category === 'fee'
      || ['stripe_fee', 'stripe_fx_fee', 'tax_fee'].includes(transaction.type)) stripeCostCents -= transaction.amount;
  }
  return stripeCostCents;
}

function createAdminDashboardRevenue(stripe, now = Date.now) {
  let cached;
  let pending;

  async function readRevenue(asOf) {
    const end = Math.floor(asOf / 1000);
    const created = { gte: end - REPORT_DAYS * DAY_SECONDS, lte: end };
    const [charges, processingFeeCents, stripeCostCents] = await Promise.all([
      readPlatformCharges(stripe, created),
      readProcessingFees(stripe, created),
      readStripeCosts(stripe, created).catch((error) => {
        logger.warn('Could not read Stripe platform costs', { code: error.code });
        return null;
      }),
    ]);

    return {
      ...charges,
      processingFeeCents,
      stripeCostCents,
      asOf,
      days: REPORT_DAYS,
      currency: CURRENCY,
      feePolicy: {
        achPercent: CUSTOMER_PAYMENT_FEE_POLICY.achFeePercent,
        cardMaxCents: CUSTOMER_PAYMENT_FEE_POLICY.cardFeeCents,
        recurringCardPercent: stripeSubscriptionApplicationFeePercent('card'),
      },
    };
  }

  return async ({ auth }) => {
    if (!auth?.uid) throw new HttpsError('unauthenticated', 'Sign in to view platform revenue.');
    if (!(await hasPlatformAdminAccess(auth.uid, auth.token || {}))) {
      throw new HttpsError('permission-denied', 'Only platform admins can view platform revenue.');
    }

    const asOf = now();
    if (cached && asOf - cached.asOf < CACHE_MS) return cached;

    if (!pending) {
      pending = readRevenue(asOf)
        .then((report) => {
          cached = report;
          return report;
        })
        .catch((error) => {
          if (error instanceof HttpsError) throw error;
          logger.error('Could not read Stripe platform revenue', { code: error.code });
          throw new HttpsError('unavailable', 'Stripe revenue could not be loaded.');
        })
        .finally(() => { pending = undefined; });
    }
    return pending;
  };
}

const stripeApiKey = defineSecret('STRIPE_API_KEY');
const getAdminDashboardRevenue = onCall({
  timeoutSeconds: 60,
  secrets: [stripeApiKey],
}, createAdminDashboardRevenue(createStripeProxy()));

module.exports = { createAdminDashboardRevenue, getAdminDashboardRevenue };
