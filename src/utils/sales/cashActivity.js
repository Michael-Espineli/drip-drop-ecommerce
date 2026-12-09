import { hasPostedPayment } from './financialMetrics';

const millis = (value) => value?.toMillis?.() ?? value?.getTime?.() ?? (typeof value === 'number' ? value : 0);

export function cashActivity(payments, adjustments, startMillis, endMillis) {
  const movements = [];
  const missing = [];
  const paymentCurrencies = new Map(payments.map((payment) => [payment.id, payment.currency || 'usd']));
  const recordedRefunds = new Set(adjustments.filter((row) => row.kind === 'refund').map((row) => row.paymentId));
  const recordedReversals = new Set(adjustments
    .filter((row) => ['dispute', 'bankReturn', 'reversePayment'].includes(row.kind)).map((row) => row.paymentId));

  for (const payment of payments) {
    if (!hasPostedPayment(payment)) continue;
    if (Number(payment.refundedAmountCents) > 0 && !recordedRefunds.has(payment.id)) missing.push(payment.id);
    if (Number(payment.reversedAmountCents) > 0 && !recordedReversals.has(payment.id)) missing.push(payment.id);
    const date = millis(payment.receivedAt || payment.createdAt);
    if (!date) {
      missing.push(payment.id);
      continue;
    }
    movements.push({
      id: `receipt:${payment.id}`, paymentId: payment.id, customerId: payment.customerId, invoiceId: payment.invoiceId,
      currency: payment.currency || 'usd', amountCents: Number(payment.amountCents) || 0, date, kind: 'receipt',
    });
  }

  const seen = new Set();
  for (const adjustment of adjustments) {
    const reference = { paymentId: adjustment.paymentId, invoiceId: adjustment.invoiceId, customerId: adjustment.customerId };
    if (adjustment.cashMovements?.length) {
      for (const row of adjustment.cashMovements) {
        const date = Number(row.createdAtMillis);
        const amountCents = Number(row.amountCents);
        if (!row.id || !Number.isFinite(date) || date <= 0 || row.amountCents == null || !Number.isFinite(amountCents)) {
          missing.push(adjustment.id);
          continue;
        }
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        movements.push({
          ...reference, id: row.id, currency: row.currency || adjustment.currency || 'usd',
          amountCents, date, kind: adjustment.kind,
        });
      }
    } else if ((adjustment.kind === 'refund' && adjustment.status === 'succeeded') || adjustment.kind === 'reversePayment') {
      const date = millis(adjustment.createdAt);
      if (!date) {
        missing.push(adjustment.id);
        continue;
      }
      movements.push({
        ...reference, id: `adjustment:${adjustment.id}`, kind: adjustment.kind, date,
        currency: adjustment.currency || paymentCurrencies.get(adjustment.paymentId) || 'usd',
        amountCents: -Number(adjustment.amountCents || 0), estimatedDate: adjustment.kind === 'refund',
      });
    } else if (['dispute', 'bankReturn'].includes(adjustment.kind)) {
      missing.push(adjustment.id);
    }
  }

  const rows = movements.filter((row) => row.date >= startMillis && row.date < endMillis);
  const totalsByCurrency = new Map();
  for (const row of rows) {
    const currency = String(row.currency).toLowerCase();
    const totals = totalsByCurrency.get(currency) || { receiptsCents: 0, refundsAndReversalsCents: 0, netCents: 0 };
    if (row.kind === 'receipt') totals.receiptsCents += row.amountCents;
    else totals.refundsAndReversalsCents += row.amountCents;
    totals.netCents += row.amountCents;
    totalsByCurrency.set(currency, totals);
  }
  return { rows, byCurrency: Object.fromEntries(totalsByCurrency), missing: [...new Set(missing)],
    estimatedDates: rows.filter((row) => row.estimatedDate).length };
}
