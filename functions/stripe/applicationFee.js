const CUSTOMER_PAYMENT_FEE_POLICY = Object.freeze({
  cardFeeCents: 5,
  cardMinimumSavingsCents: 1,
  achFeePercent: 0.19,
});

function customerPaymentFeeCents(amountCents, paymentMethodType, currency) {
  if (currency !== 'usd') return 0;

  const { cardFeeCents, cardMinimumSavingsCents, achFeePercent } = CUSTOMER_PAYMENT_FEE_POLICY;
  if (paymentMethodType === 'ach' || paymentMethodType === 'us_bank_account') {
    return Math.round(amountCents * (achFeePercent * 100) / 10_000);
  }
  if (paymentMethodType !== 'card') return 0;

  const quickBooksFeeCents = Math.round(amountCents * 299 / 10_000);
  const stripeFeeCents = Math.round(amountCents * 290 / 10_000) + 30;
  const savingsCents = quickBooksFeeCents - stripeFeeCents - cardFeeCents;
  return savingsCents >= cardMinimumSavingsCents ? cardFeeCents : 0;
}

function stripeSubscriptionApplicationFeePercent(paymentMethodType) {
  // At published Stripe Billing rates the card total already exceeds QuickBooks.
  return paymentMethodType === 'ach' ? CUSTOMER_PAYMENT_FEE_POLICY.achFeePercent : 0;
}

module.exports = { CUSTOMER_PAYMENT_FEE_POLICY, customerPaymentFeeCents, stripeSubscriptionApplicationFeePercent };
