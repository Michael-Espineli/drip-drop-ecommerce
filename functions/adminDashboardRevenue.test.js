const assert = require('node:assert/strict');
const test = require('node:test');
const { createAdminDashboardRevenue } = require('./adminDashboardRevenue');

const { PLATFORM_OWNER_UID } = require('./platformAccess');
const admin = { auth: { uid: PLATFORM_OWNER_UID } };
const timestamp = Date.parse('2026-12-08T20:00:00Z');

const charge = ({ amount_captured = 2000, amount = amount_captured, ...attributes } = {}) => ({
  currency: 'usd', status: 'succeeded', captured: true, amount, amount_captured, amount_refunded: 0, ...attributes,
});
const fee = (attributes = {}) => ({ currency: 'usd', amount: 50, amount_refunded: 0, ...attributes });

function fixture() {
  const calls = [];
  const stripe = {
    charges: { async *list(params) {
      calls.push(['charges', params]);
      yield charge({ invoice: { subscription: 'sub_plan' }, amount_refunded: 500 });
      yield charge({ invoice: 'in_legacy' });
      yield charge({ amount_captured: 7000, amount_refunded: 2000 });
      yield charge({ invoice: { subscription: null } });
      yield charge({ id: 'ch_partial', amount: 4500, amount_captured: 2500, amount_refunded: 2250 });
      yield charge({ transfer_data: { destination: 'acct_company' } });
      yield charge({ transfer_group: 'split_payment' });
      yield charge({ source_transfer: 'tr_company' });
      yield charge({ status: 'pending' });
      yield charge({ captured: false });
      yield charge({ currency: 'eur' });
    } },
    invoices: { async retrieve(id) {
      assert.equal(id, 'in_legacy');
      return { subscription: 'sub_legacy' };
    } },
    refunds: { async *list(params) {
      assert.equal(params.charge, 'ch_partial');
      yield { amount: 2000, status: 'succeeded', balance_transaction: { reporting_category: 'partial_capture_reversal' } };
      yield { amount: 250, status: 'succeeded', balance_transaction: { reporting_category: 'refund' } };
    } },
    applicationFees: { async *list(params) {
      calls.push(['fees', params]);
      yield fee();
      yield fee({ amount: 100, amount_refunded: 20 });
      yield fee({ currency: 'eur' });
    } },
    balanceTransactions: { async *list(params) {
      calls.push(['balance', params]);
      yield { currency: 'usd', type: 'charge', amount: 5000, fee: 175, reporting_category: 'charge' };
      yield { currency: 'usd', type: 'stripe_fee', amount: -30, fee: 0, reporting_category: 'fee' };
      yield { currency: 'usd', type: 'stripe_fee', amount: 5, fee: 0, reporting_category: 'fee' };
      yield { currency: 'usd', type: 'application_fee_refund', amount: -20, fee: 0, reporting_category: 'fee' };
      yield { currency: 'usd', type: 'payout', amount: -800, fee: 0, reporting_category: 'payout' };
      yield { currency: 'eur', type: 'stripe_fee', amount: -200, fee: 0, reporting_category: 'fee' };
    } },
  };
  return { stripe, calls };
}

test('isolates captured platform payments from company funds and subtracts refunds and fee refunds', async () => {
  const { stripe, calls } = fixture();
  const report = await createAdminDashboardRevenue(stripe, () => timestamp)(admin);

  assert.equal(report.subscriptionCents, 3500);
  assert.equal(report.directSalesCents, 9250);
  assert.equal(report.processingFeeCents, 130);
  assert.equal(report.stripeCostCents, 200);
  assert.equal(report.currency, 'usd');
  assert.equal(report.asOf, timestamp);
  assert.deepEqual(report.feePolicy, { achPercent: 0.19, cardMaxCents: 5, recurringCardPercent: 0 });
  const end = timestamp / 1000;
  assert.deepEqual(calls, [
    ['charges', { created: { gte: end - 30 * 86_400, lte: end }, limit: 100, expand: ['data.invoice'] }],
    ['fees', { created: { gte: end - 30 * 86_400, lte: end }, limit: 100 }],
    ['balance', { created: { gte: end - 30 * 86_400, lte: end }, limit: 100 }],
  ]);
});

test('enforces trusted platform access before calling Stripe or reading a cached report', async () => {
  const { stripe, calls } = fixture();
  const read = createAdminDashboardRevenue(stripe, () => timestamp);
  await assert.rejects(read({}), { code: 'unauthenticated' });
  await assert.rejects(read({ auth: { uid: 'company-owner', token: { accountType: 'Admin' } } }), { code: 'permission-denied' });
  assert.equal(calls.length, 0);

  await read(admin);
  await assert.rejects(read({ auth: { uid: 'company-owner', token: {} } }), { code: 'permission-denied' });
});

test('shares concurrent reports and refreshes them after the cache expires', async () => {
  const { stripe, calls } = fixture();
  let now = timestamp;
  const read = createAdminDashboardRevenue(stripe, () => now);

  const [first, second] = await Promise.all([read(admin), read(admin)]);
  assert.equal(second, first);
  assert.equal(await read(admin), first);
  assert.equal(calls.length, 3);

  now += 60_000;
  assert.equal((await read(admin)).asOf, now);
  assert.equal(calls.length, 6);
});

test('keeps Stripe revenue available when the platform balance fee query fails', async () => {
  const { stripe } = fixture();
  stripe.balanceTransactions.list = async function* () { throw Error('Balance transactions unavailable'); };
  const report = await createAdminDashboardRevenue(stripe, () => timestamp)(admin);
  assert.equal(report.subscriptionCents, 3500);
  assert.equal(report.stripeCostCents, null);
});
