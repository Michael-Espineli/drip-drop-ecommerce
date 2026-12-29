import { estimateServiceStopPaySummary } from './payroll/payEstimate';
import { linkedPurchaseId, purchaseResolution, shoppingPurchaseLink } from './purchaseReconciliation';
import { actualPurchaseCost, savedAmount } from './reports/managementFinancialReports';
import { itemDate, isPayrollLinePaid, isPayrollLineVoided, payrollLineCents, reportStatusKey } from './reports/reportEngine';
import { jobReference, recordId } from './reports/managementReportSources';
import { shoppingItemIsReadyToPurchase } from './shoppingListStatus';

export const expenseMonthKey = (date) => `${date.getFullYear()}-${date.getMonth()}`;
export const expenseMonthEnd = (date) => new Date(date.getFullYear(), date.getMonth() + 1, 1);

const stopReference = (row) => recordId(row.serviceStopId || row.scheduledServiceStopId || row.serviceStopID || row.stopId);
const scheduledStopDate = (row) => itemDate(row, ['serviceDate', 'scheduledDate', 'date']);
const purchaseDate = (row) => itemDate(row, ['date', 'purchasedAt', 'purchaseDate', 'datePurchased', 'createdAt', 'dateCreated']);
const earnedDate = (row) => itemDate(row, ['completedDate', 'workDate', 'serviceDate', 'completedAt', 'createdAt']);
const terminalStopStatuses = new Set(['finished', 'complete', 'completed', 'done', 'canceled', 'cancelled', 'skipped', 'archived', 'deleted']);
const excludedPurchaseStatuses = new Set(['canceled', 'cancelled', 'deleted', 'void', 'voided']);
const excludedShoppingStatuses = new Set(['canceled', 'cancelled', 'complete', 'completed', 'closed', 'deleted', 'returned', 'archived']);
const stopIsOpen = (stop) => !stop.completed && !stop.isFinished && !stop.endTime && !stop.completedAt && !stop.finishedAt &&
    !stop.agreementServiceHold && !terminalStopStatuses.has(reportStatusKey(stop.operationStatus || stop.status));

const purchaseCost = (row) => {
    const amount = actualPurchaseCost({
        ...row,
        subtotalAmountCents: row.subtotalAmountCents ?? row.lineAmountCents,
        totalAmountCents: row.totalAmountCents ?? row.totalCostCents ?? row.purchaseTotalCents ?? row.extendedCostCents ?? row.amountCents,
    });
    if (row.originalPurchaseId && amount !== null && amount < 0) return amount;
    // Vendor credits have their own dated records. Restore the original before applying a credit.
    if (row.lastVendorReturnReceiptId) {
        return savedAmount(row.originalPurchaseLineAmountCents,
            row.returned ? amount : null,
            row.originalPurchaseQuantity == null || row.price == null ? null : Number(row.originalPurchaseQuantity) * Number(row.price), amount);
    }
    return amount;
};

const purchaseIsExcluded = (row) => row.personalPurchase === true ||
    ['assignmentStatus', 'billingOwner'].some((field) => reportStatusKey(row[field]) === 'personal') ||
    reportStatusKey(row.status) === 'personalpurchase' || excludedPurchaseStatuses.has(reportStatusKey(row.status));

const receiptCost = (receipt) => {
    const subtotal = savedAmount(receipt.cost);
    const tax = savedAmount(receipt.tax);
    return savedAmount(receipt.costAfterTax, subtotal !== null && tax !== null ? subtotal + tax : null);
};
const receiptPurchaseIds = (receipt) => Array.isArray(receipt.purchasedItemIds) ? receipt.purchasedItemIds.map(recordId).filter(Boolean) : [];

// Spread receipt-level differences over the linked lines before applying customer filters.
// Cumulative rounding keeps the allocated cents equal to the paid receipt total.
const allocateReceiptCost = (total, lines) => {
    const subtotal = lines.reduce((sum, { amount }) => sum + (amount ?? 0), 0);
    const totalWeight = lines.reduce((sum, { amount }) => sum + Math.abs(amount ?? 0), 0);
    const difference = total - subtotal;
    let weight = 0;
    let previousShare = 0;
    return lines.map((line) => {
        weight += totalWeight ? Math.abs(line.amount ?? 0) : 1;
        const share = Math.round((weight / (totalWeight || lines.length)) * difference);
        const amount = (line.amount ?? 0) + share - previousShare;
        previousShare = share;
        return { ...line, amount };
    });
};

const plannedStopCost = (stop, date, rateInputs) => {
    if (stop.employeePayBasis === 'hourly') return null;
    if (stop.workOfferId && stop.payrollAgreement && Array.isArray(stop.estimatedPayLines)) {
        return stop.estimatedPayNeedsReview || stop.estimatedPayLines.some((line) => reportStatusKey(line.calculationStatus) === 'needsreview')
            ? null : savedAmount(stop.estimatedPayCents, stop.estimatedPayTotalCents, stop.estimatedPayLines.reduce((total, line) => total + payrollLineCents(line), 0));
    }
    if (rateInputs) {
        const estimate = estimateServiceStopPaySummary({ ...rateInputs, serviceStop: stop, date });
        if (!estimate.needsReview) return estimate.totalAmountCents;
    }
    if (stop.estimatedPayNeedsReview || (Array.isArray(stop.estimatedPayLines) &&
        stop.estimatedPayLines.some((line) => reportStatusKey(line.calculationStatus) === 'needsreview'))) return null;
    return savedAmount(stop.estimatedPayCents, stop.estimatedPayTotalCents, stop.plannedLaborCostCents,
        stop.payrollMode === 'automatic' ? null : stop.manualPayOverrideCents);
};

export const buildDashboardExpenses = ({ now, payrollLines, purchases, receipts, shoppingItems, jobs, serviceStops, rateInputs, matchesArea, canPlanLabor }) => {
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const monthEnd = expenseMonthEnd(now);
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const inMonth = (date) => date && date >= monthStart && date < monthEnd;
    const costsByMonth = new Map();
    const addCost = (date, amount) => {
        const key = expenseMonthKey(date);
        costsByMonth.set(key, (costsByMonth.get(key) || 0) + amount);
    };

    const jobsById = new Map(jobs.map((row) => [row.id, row]));
    const stopsById = new Map(serviceStops.map((row) => [row.id, row]));
    const shoppingById = new Map(shoppingItems?.map((row) => [row.id, row]));
    const purchasesById = new Map(purchases?.map((row) => [row.id, row]));
    const withCustomer = (row, ...related) => {
        const customerId = [row, ...related].map((record) => recordId(record?.customerId || record?.internalCustomerId || record?.companyCustomerId || record?.customer)).find(Boolean);
        return customerId ? { ...row, customerId } : row;
    };
    const linkedStop = (row = {}) => stopsById.get(stopReference(row));
    const linkedJob = (row = {}) => jobsById.get(jobReference(row));
    const matchesWorkArea = (row) => matchesArea(withCustomer(row, linkedStop(row), linkedJob(row)));

    let outstandingLabor = payrollLines ? 0 : null;
    let earnedLabor = payrollLines ? 0 : null;
    let paidLabor = payrollLines ? 0 : null;
    let payrollReviews = 0;
    const stopsWithPayroll = new Set();
    for (const row of payrollLines || []) {
        if (isPayrollLineVoided(row)) continue;
        const stopId = stopReference(row);
        if (stopId) stopsWithPayroll.add(stopId);
        if (!matchesWorkArea(row)) continue;
        const date = earnedDate(row);
        const paidDate = itemDate(row, ['paidAt', 'paidDate']);
        const paid = isPayrollLinePaid(row);
        const amount = payrollLineCents(row);
        if (paid && inMonth(paidDate) && paidDate < tomorrow) paidLabor += amount;
        if (date && date >= tomorrow) continue;
        if (!paid) outstandingLabor += amount;
        if (date) addCost(date, amount);
        if (inMonth(date)) earnedLabor += amount;
        if (reportStatusKey(row.calculationStatus) === 'needsreview' && (!paid || inMonth(date))) payrollReviews += 1;
    }

    let productSpend = purchases && receipts ? 0 : null;
    let unpricedPurchases = 0;
    const purchasedShoppingIds = new Set();
    const receiptsById = new Map(receipts?.map((row) => [row.id, row]));
    const receiptIdsByPurchaseId = new Map();
    const receiptLines = new Map();
    for (const receipt of receipts || []) {
        for (const id of receiptPurchaseIds(receipt)) receiptIdsByPurchaseId.set(id, receipt.id);
    }
    const addPurchaseCost = ({ row, included, date, amount }) => {
        if (productSpend === null || !included || !matchesArea(row) || !date || date >= tomorrow) return;
        if (amount !== null) addCost(date, amount);
        if (!inMonth(date)) return;
        productSpend += amount ?? 0;
        if (amount === null) unpricedPurchases += 1;
    };
    for (const row of purchases || []) {
        const assignment = purchaseResolution(row);
        const linkedShoppingId = shoppingPurchaseLink(row);
        const shopping = shoppingById.get(linkedShoppingId);
        const original = purchasesById.get(recordId(row.originalPurchaseId));
        const receipt = receiptsById.get(recordId(row.receiptId) || receiptIdsByPurchaseId.get(row.id));
        if (receipt && purchaseIsExcluded(receipt)) continue;
        const excluded = purchaseIsExcluded(row) || (original && purchaseIsExcluded(original));
        const returned = assignment === 'Returned' || Boolean(row.returnedAt);
        const amount = purchaseCost(row);
        const vendorCredit = row.originalPurchaseId && (amount < 0 || (receipt && receiptCost(receipt) < 0));
        const included = !excluded && (!returned || Boolean(row.lastVendorReturnReceiptId) || Boolean(vendorCredit));
        if (!excluded && !returned && linkedShoppingId) purchasedShoppingIds.add(linkedShoppingId);
        const originalShopping = shoppingById.get(shoppingPurchaseLink(original || {}));
        const line = {
            row: withCustomer(row, original, shopping, originalShopping, linkedStop(shopping), linkedStop(originalShopping),
                linkedJob(shopping), linkedJob(originalShopping), linkedJob(original)),
            included,
            amount,
            date: purchaseDate(row),
        };
        if (receipt && receiptCost(receipt) !== null) {
            if (!receiptLines.has(receipt.id)) receiptLines.set(receipt.id, []);
            receiptLines.get(receipt.id).push(line);
        } else {
            addPurchaseCost(line);
        }
    }
    for (const receipt of receipts || []) {
        const total = receiptCost(receipt);
        if (total === null || purchaseIsExcluded(receipt)) continue;
        const date = purchaseDate(receipt);
        const lines = receiptLines.get(receipt.id) || [];
        const lineIds = new Set(lines.map(({ row }) => row.id));
        const hasAllLines = receiptPurchaseIds(receipt).every((id) => lineIds.has(id));
        if (lines.length && hasAllLines) {
            allocateReceiptCost(total, lines).forEach((line) => addPurchaseCost({ ...line, date: date || line.date }));
        } else {
            lines.forEach((line) => addPurchaseCost({ ...line, date: date || line.date }));
            addPurchaseCost({ row: receipt, included: true, date,
                amount: total - lines.reduce((subtotal, line) => subtotal + (line.amount ?? 0), 0) });
        }
    }

    let plannedLabor = payrollLines && canPlanLabor ? 0 : null;
    let unpricedStops = 0;
    if (plannedLabor !== null) {
        for (const stop of serviceStops) {
            if (stopsWithPayroll.has(stop.id) || !stopIsOpen(stop) || !matchesWorkArea(stop)) continue;
            const date = scheduledStopDate(stop);
            if (!inMonth(date)) continue;
            const amount = plannedStopCost(stop, date, rateInputs);
            if (amount === null) unpricedStops += 1;
            else plannedLabor += amount;
        }
    }

    let plannedMaterials = shoppingItems && purchases ? 0 : null;
    let unpricedMaterials = 0;
    let undatedMaterials = 0;
    if (plannedMaterials !== null) {
        const nextVisitByJob = new Map();
        for (const stop of serviceStops) {
            const jobId = jobReference(stop);
            const date = scheduledStopDate(stop);
            if (!jobId || !date || date < today || !stopIsOpen(stop)) continue;
            if (!nextVisitByJob.has(jobId) || date < nextVisitByJob.get(jobId).date) nextVisitByJob.set(jobId, { date, stop });
        }
        for (const item of shoppingItems) {
            if (item.shoppingListActive === false || item.planWorkspaceOnly || item.materialUsageOnly || item.returned || item.datePurchased ||
                linkedPurchaseId(item) || purchasedShoppingIds.has(item.id) || excludedShoppingStatuses.has(reportStatusKey(item.status)) ||
                !shoppingItemIsReadyToPurchase(item)) continue;
            const stop = linkedStop(item);
            const nextVisit = nextVisitByJob.get(jobReference(item));
            if (!matchesArea(withCustomer(item, stop, linkedJob(item), nextVisit?.stop))) continue;
            const date = itemDate(item, ['scheduledDate']) || (stop && scheduledStopDate(stop)) || nextVisit?.date;
            if (!date) undatedMaterials += 1;
            if (!inMonth(date)) continue;
            const unit = savedAmount(item.plannedUnitCostCents, item.cost);
            const quantity = Number(item.quantity ?? item.quantityString ?? 1);
            const amount = savedAmount(item.plannedTotalCostCents, unit == null || !Number.isFinite(quantity) ? null : unit * quantity);
            if (amount === null) unpricedMaterials += 1;
            else plannedMaterials += amount;
        }
    }

    const recordedExpenses = earnedLabor === null || productSpend === null ? null : earnedLabor + productSpend;
    const projection = recordedExpenses === null || plannedLabor === null || plannedMaterials === null
        ? null : recordedExpenses + plannedLabor + plannedMaterials;

    return { earnedLabor, paidLabor, outstandingLabor, productSpend, plannedLabor, plannedMaterials, recordedExpenses, projection,
        costsByMonth, payrollReviews, unpricedPurchases, unpricedStops, unpricedMaterials, undatedMaterials };
};
