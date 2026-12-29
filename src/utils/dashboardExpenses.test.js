import { buildDashboardExpenses, expenseMonthKey } from './dashboardExpenses';

const now = new Date(2026, 11, 22);
const thisMonth = new Date(2026, 11, 10);
const lastMonth = new Date(2026, 10, 20);
const expenses = (purchases, receipts, matchesArea = () => true) => buildDashboardExpenses({
    now, purchases, receipts, matchesArea, jobs: [], serviceStops: [],
});

test('uses each receipt total on the receipt date and retains independent purchases', () => {
    const receipts = [
        { id: 'invoice', date: thisMonth, cost: 10500, tax: 1100, costAfterTax: 11600, purchasedItemIds: ['first', 'second'] },
        { id: 'credit', date: thisMonth, cost: -2500, tax: -250, costAfterTax: -2750 },
        { id: 'receipt-only', date: thisMonth, cost: 500, tax: 50 },
    ];
    const purchases = [
        { id: 'first', receiptId: 'invoice', date: lastMonth, price: 4000 },
        { id: 'second', date: thisMonth, lineAmountCents: 6000 },
        { id: 'returned', receiptId: 'credit', date: thisMonth, originalPurchaseId: 'first', returned: true, lineAmountCents: -2500 },
        { id: 'independent', date: thisMonth, totalAfterTaxCents: 600 },
    ];
    const result = expenses(purchases, receipts);
    expect(result.productSpend).toBe(10000);
    expect(result.costsByMonth.get(expenseMonthKey(lastMonth))).toBeUndefined();
});

test('allocates receipt totals before filtering areas or excluding personal and returned purchases', () => {
    const receipts = [{ id: 'mixed', date: thisMonth, costAfterTax: 3301 }];
    const purchases = [
        { id: 'north', receiptId: 'mixed', customerId: 'north', price: 1000 },
        { id: 'south', receiptId: 'mixed', customerId: 'south', price: 1000 },
        { id: 'personal', receiptId: 'mixed', customerId: 'north', price: 1000, personalPurchase: true },
        { id: 'manual-return', date: thisMonth, price: 900, returned: true },
    ];
    expect(expenses(purchases, receipts).productSpend).toBe(2201);
    expect(expenses(purchases, receipts, (row) => row.customerId === 'north').productSpend).toBe(1100);
    expect(expenses(purchases, receipts, (row) => row.customerId === 'south').productSpend).toBe(1101);
});

test('keeps an incomplete receipt balance at company level and omits voided receipts', () => {
    const receipts = [
        { id: 'partial', date: thisMonth, costAfterTax: 3200, purchasedItemIds: ['north', 'missing'] },
        { id: 'voided', date: thisMonth, costAfterTax: 500, status: 'voided' },
    ];
    const purchases = [
        { id: 'north', customerId: 'north', receiptId: 'partial', lineAmountCents: 1000, date: thisMonth },
        { id: 'voided-line', receiptId: 'voided', lineAmountCents: 450, date: thisMonth },
    ];
    expect(expenses(purchases, receipts).productSpend).toBe(3200);
    expect(expenses(purchases, receipts, (row) => row.customerId === 'north').productSpend).toBe(1000);
    expect(expenses(purchases, null).productSpend).toBeNull();
});
