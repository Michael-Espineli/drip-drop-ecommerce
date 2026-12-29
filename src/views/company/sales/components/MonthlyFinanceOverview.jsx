import React, { useContext, useEffect, useMemo, useState } from 'react';
import { collection, getDocs, query, where } from 'firebase/firestore';
import { FaFileInvoiceDollar, FaReceipt } from 'react-icons/fa';
import { Context } from '../../../../context/AuthContext';
import { db } from '../../../../utils/config';
import { financeMonthFormatter } from '../../../../components/billing/ExpenseOverviewPanel';
import PulseMetric from '../../../../components/billing/PulseMetric';
import useCompanyPermissions from '../../../../hooks/useCompanyPermissions';
import useCompanyExpensePayroll, { readExpenseCompanyRecords, readExpenseShoppingItems } from '../../../../hooks/useCompanyExpensePayroll';
import { buildDashboardExpenses, expenseMonthEnd } from '../../../../utils/dashboardExpenses';
import { getEffectiveDashboardScopeAccess, getManagerDashboardArea, recordMatchesManagerDashboardArea } from '../../../../utils/dashboardAccess';
import { getCustomerTagOptions, getEffectiveCustomerRegionAccess } from '../../../../utils/customerTags';
import { JOB_OPERATIONS_STATUSES } from '../../../../utils/jobStatusFilters';
import { itemDate } from '../../../../utils/reports/reportEngine';
import { invoiceIssued } from '../../../../utils/reports/managementFinancialReports';
import { cashActivity } from '../../../../utils/sales/cashActivity';

const emptyRows = [];
const readRows = (source) => getDocs(source).then(({ docs }) => docs.map((row) => ({ ...row.data(), id: row.id })));
const safeRead = (promise) => promise.catch(() => null);
const currencyTotals = (totals) => {
    if (!totals) return '—';
    const values = Object.entries(totals);
    return (values.length ? values : [['usd', 0]]).map(([currency, amount]) => new Intl.NumberFormat('en-US', {
        style: 'currency', currency: /^[a-z]{3}$/i.test(currency) ? currency : 'usd',
    }).format(amount / 100)).join(' / ');
};

const monthlyIncome = ({ invoices, payments, adjustments, matchesArea, start, end }) => {
    const issued = invoices ? {} : null;
    for (const invoice of invoices || emptyRows) {
        if (!invoiceIssued(invoice) || !matchesArea(invoice)) continue;
        const date = itemDate(invoice, ['issuedAt', 'invoiceDate', 'sentAt', 'createdAt']);
        if (!date || date < start || date >= end) continue;
        const currency = String(invoice.currency || 'usd').trim().toLowerCase();
        issued[currency] = (issued[currency] || 0) + (Number(invoice.totalAmountCents ?? invoice.totalCents) || 0);
    }
    if (!payments || !adjustments) return { issued, cash: null, needsReview: false };
    const paymentsById = new Map(payments.map((payment) => [payment.id, payment]));
    const cash = cashActivity(payments.filter(matchesArea), adjustments.filter((row) => {
        const payment = paymentsById.get(row.paymentId);
        return matchesArea({ ...row, customerId: row.customerId || payment?.customerId });
    }), +start, +end);
    return {
        issued,
        cash: Object.fromEntries(Object.entries(cash.byCurrency).map(([currency, totals]) => [currency, totals.netCents])),
        needsReview: Boolean(cash.missing.length || cash.estimatedDates),
    };
};

export function useMonthlyFinanceOverview({ invoices, payments }) {
    const {
        recentlySelectedCompany: companyId, user, companyRole, companyUserAccess, selectedCustomerRegionTag,
        setSelectedCustomerRegionTag, featureFlagsLoaded, isFeatureEnabled,
    } = useContext(Context);
    const { can, permissionsReady } = useCompanyPermissions();
    const canViewPurchases = can('100');
    const canViewPayroll = featureFlagsLoaded && isFeatureEnabled('feature_flag_006') && can('420');
    const canViewCustomers = can('10');
    const canViewSchedules = can('240');
    const canViewJobs = can('20');
    const [today] = useState(() => new Date());
    const [snapshot, setSnapshot] = useState(null);

    const regionalAccess = useMemo(() => getEffectiveCustomerRegionAccess({ userAccess: companyUserAccess, role: companyRole }), [companyRole, companyUserAccess]);
    const { scopes } = useMemo(() => getEffectiveDashboardScopeAccess({ userAccess: companyUserAccess, role: companyRole }), [companyRole, companyUserAccess]);
    const canViewOverview = permissionsReady && (can('400') || can('404')) && (scopes.includes('company') || scopes.includes('regional'));
    const sourceKey = canViewOverview && companyId && user?.uid
        ? [companyId, user.uid, canViewPurchases, canViewPayroll, canViewCustomers, canViewSchedules, canViewJobs].join('/') : '';
    const sources = sourceKey && snapshot?.key === sourceKey ? snapshot : null;
    const customerRows = sources?.customers || emptyRows;
    const customersById = useMemo(() => new Map(customerRows.map((row) => [row.id, row])), [customerRows]);
    const availableTags = useMemo(() => getCustomerTagOptions(customerRows), [customerRows]);
    const area = useMemo(() => getManagerDashboardArea({ scopes, regionAccess: regionalAccess, availableTags, selectedTag: selectedCustomerRegionTag }),
        [availableTags, regionalAccess, scopes, selectedCustomerRegionTag]);
    const matchesArea = useMemo(() => (row) => recordMatchesManagerDashboardArea(row, customersById, regionalAccess, area), [area, customersById, regionalAccess]);

    useEffect(() => {
        if (!sourceKey) return undefined;
        let current = true;
        const readSchedule = canViewSchedules && (canViewPayroll || canViewPurchases);
        const scheduleStart = new Date(today.getFullYear(), today.getMonth() - 6, 1);
        const scheduleEnd = expenseMonthEnd(today);
        Promise.all([
            canViewCustomers ? safeRead(readExpenseCompanyRecords(companyId, 'customers')) : null,
            canViewPurchases ? safeRead(readExpenseCompanyRecords(companyId, 'purchasedItems')) : null,
            canViewPurchases ? safeRead(readExpenseCompanyRecords(companyId, 'receipts')) : null,
            canViewPurchases ? safeRead(readExpenseShoppingItems(companyId)) : null,
            canViewJobs && (canViewPayroll || canViewPurchases) ? safeRead(readRows(query(collection(db, 'companies', companyId, 'workOrders'),
                where('operationStatus', 'in', JOB_OPERATIONS_STATUSES)))) : null,
            readSchedule ? safeRead(readRows(query(collection(db, 'companies', companyId, 'serviceStops'),
                where('serviceDate', '>=', scheduleStart), where('serviceDate', '<', scheduleEnd)))) : null,
            safeRead(readRows(query(collection(db, 'salesPaymentAdjustments'), where('companyId', '==', companyId)))),
        ]).then(([customers, purchases, receipts, shoppingItems, jobs, serviceStops, adjustments]) => {
            if (current) setSnapshot({ key: sourceKey, customers, purchases, receipts, shoppingItems, jobs, serviceStops, adjustments });
        });
        return () => { current = false; };
    }, [canViewCustomers, canViewJobs, canViewPayroll, canViewPurchases, canViewSchedules, companyId, sourceKey, today]);

    const { payrollLines, rateInputs, payrollLoading } = useCompanyExpensePayroll({
        companyId, userId: user?.uid, enabled: Boolean(sourceKey && canViewPayroll && area.hasAccess),
        canPlanLabor: canViewSchedules, canViewBodiesOfWater: can('50'),
    });
    const expenses = useMemo(() => buildDashboardExpenses({
        now: today, payrollLines, rateInputs, matchesArea, purchases: sources?.purchases, receipts: sources?.receipts, shoppingItems: sources?.shoppingItems,
        jobs: sources?.jobs || emptyRows, serviceStops: sources?.serviceStops || emptyRows,
        canPlanLabor: Boolean(sources?.serviceStops && !payrollLoading),
    }), [matchesArea, payrollLines, payrollLoading, rateInputs, sources, today]);
    const income = useMemo(() => monthlyIncome({
        invoices, payments, adjustments: sources?.adjustments, matchesArea,
        start: new Date(today.getFullYear(), today.getMonth(), 1), end: new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1),
    }), [invoices, payments, matchesArea, sources, today]);

    const needsCustomerRecords = !regionalAccess.fullAccess || Boolean(area.selectedTag);
    const customerRecordsUnavailable = needsCustomerRecords && !sources?.customers;

    return {
        monthlyIncomeProps: sourceKey ? { today, area, setSelectedCustomerRegionTag, income, sources, customerRecordsUnavailable } : null,
        expensePanelProps: sourceKey && area.hasAccess && !customerRecordsUnavailable ? {
            expenses, today, canViewPayroll, canViewPurchases, purchasingLoading: !sources, payrollLoading: payrollLoading || !sources,
        } : null,
    };
}

export function MonthlyIncomeMetrics({ today, area, setSelectedCustomerRegionTag, income, sources, customerRecordsUnavailable }) {
    if (!area.hasAccess) return <p className="text-sm text-slate-500">No customer areas are available for the monthly overview.</p>;

    return (
        <div>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500">{financeMonthFormatter.format(today)}</h3>
                {area.tags.length > 0 && <label className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-700">
                    Customer area
                    <select value={area.selectedTag} onChange={(event) => setSelectedCustomerRegionTag(event.target.value)}
                        className="h-9 rounded-md border border-slate-300 bg-white px-2 text-sm">
                        {area.canViewAllAreas && <option value="">{area.allAreasLabel}</option>}
                        {area.tags.map((tag) => <option key={tag} value={tag}>{tag}</option>)}
                    </select>
                </label>}
            </div>
            {customerRecordsUnavailable ? (
                <p role="status" className="text-sm text-slate-500">{sources ? 'Customer area records are unavailable.' : 'Loading customer area records…'}</p>
            ) : <div className="grid gap-3 sm:grid-cols-2">
                <PulseMetric icon={FaFileInvoiceDollar} label="Invoiced This Month" value={currencyTotals(income.issued)} helper="Total on invoices by issue date" tone="blue" />
                <PulseMetric icon={FaReceipt} label="Net Cash Received This Month" value={currencyTotals(income.cash)} helper="Posted payments less recorded refunds and reversals" tone="emerald" />
            </div>}
            {income.needsReview && <p className="mt-3 text-sm text-slate-600">Some cash activity dates or amounts need review.</p>}
            {sources && !sources.adjustments && <p role="status" className="mt-3 text-sm text-slate-600">Payment adjustments are unavailable.</p>}
        </div>
    );
}
