const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

export function getSubscriptionPriceCents(subscription) {
  for (const price of [subscription.price, subscription.rate, subscription.cost]) {
    if (typeof price !== 'number' && (typeof price !== 'string' || !price.trim())) continue;

    const cents = Number(price);
    if (Number.isFinite(cents)) return cents;
  }
  return null;
}

export function formatSubscriptionPrice(cents) {
  return cents === null ? 'Not set' : dollars.format(cents / 100);
}
