import React from 'react';
import { FaClipboardCheck, FaClock, FaFileInvoiceDollar, FaHardHat, FaReceipt, FaShoppingCart } from 'react-icons/fa';
import WorkspaceSectionHeader from '../workspace/WorkspaceSectionHeader';
import PulseMetric from './PulseMetric';

export const financeMonthFormatter = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' });
const currencyFormatter = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const formatCurrency = (amountCents) => currencyFormatter.format(amountCents / 100);

export const MoneyMetric = ({ label, value, helper, tone = 'slate' }) => {
    const tones = {
        slate: 'border-slate-200 bg-slate-50 text-slate-950',
        blue: 'border-blue-100 bg-blue-50 text-blue-950',
        emerald: 'border-emerald-100 bg-emerald-50 text-emerald-950',
        amber: 'border-amber-100 bg-amber-50 text-amber-950',
        rose: 'border-rose-100 bg-rose-50 text-rose-950',
    };

    return (
        <div role="group" aria-label={label} className={`rounded-lg border p-3 ${tones[tone] || tones.slate}`}>
            <p className="text-xs font-bold uppercase tracking-wide text-slate-500">{label}</p>
            <p className="mt-1 text-2xl font-bold">{value}</p>
            {helper && <p className="mt-1 text-xs font-semibold text-slate-500">{helper}</p>}
        </div>
    );
};

export const ExpenseOverviewPanel = ({ expenses, today, canViewPayroll, canViewPurchases, payrollLoading, purchasingLoading = false, variant, metricsClassName }) => {
    if (!canViewPayroll && !canViewPurchases) return null;

    const usePulseCards = variant === 'pulse';
    const Metric = usePulseCards ? PulseMetric : MoneyMetric;
    const metricGrid = metricsClassName || (usePulseCards
        ? 'grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5'
        : 'grid gap-3 sm:grid-cols-2 xl:grid-cols-4');
    const { earnedLabor, paidLabor, outstandingLabor, productSpend, plannedLabor, plannedMaterials, recordedExpenses, projection } = expenses;
    const display = (amount) => amount === null ? '—' : formatCurrency(amount);
    const projectionFooter = (label, amount) => usePulseCards ? { label, value: display(amount) } : undefined;
    const coverage = [
        expenses.payrollReviews && `Payroll records needing review (${expenses.payrollReviews})`,
        expenses.unpricedPurchases && `Purchases without a recorded cost (${expenses.unpricedPurchases})`,
        expenses.unpricedStops && `Scheduled visits without a labor estimate (${expenses.unpricedStops})`,
        expenses.unpricedMaterials && `Planned materials without a price (${expenses.unpricedMaterials})`,
        expenses.undatedMaterials && `Undated materials outside the projection (${expenses.undatedMaterials})`,
    ].filter(Boolean);

    return (
        <section aria-labelledby="dashboard-expense-heading" className={`rounded-lg border border-slate-200 bg-white shadow-sm ${usePulseCards ? 'p-5' : 'p-4'}`}>
            {usePulseCards ? (
                <header>
                    <h2 id="dashboard-expense-heading" className="text-xl font-bold text-slate-950">Expenses</h2>
                    <p className="mt-1 text-sm text-slate-500">{financeMonthFormatter.format(today)}</p>
                </header>
            ) : (
                <WorkspaceSectionHeader headingId="dashboard-expense-heading" icon={FaClipboardCheck} title="Expenses" subtitle={financeMonthFormatter.format(today)} />
            )}
            {payrollLoading && <p role="status" className="mt-3 text-sm text-slate-500">Loading payroll and labor estimates…</p>}
            {purchasingLoading && <p role="status" className="mt-3 text-sm text-slate-500">Loading purchases and materials…</p>}
            {((canViewPayroll && !payrollLoading && (earnedLabor === null || plannedLabor === null)) ||
                (canViewPurchases && !purchasingLoading && (productSpend === null || plannedMaterials === null))) && (
                <p role="status" className="mt-3 text-sm text-slate-600">Some expense data is unavailable.</p>
            )}
            <div className={`${usePulseCards ? 'mt-5' : 'mt-3'} ${metricGrid}`}>
                {canViewPayroll && canViewPurchases && <>
                    <Metric icon={FaFileInvoiceDollar} label="Recorded Expenses This Month" value={display(recordedExpenses)}
                        helper="Earned labor and recorded company purchases" tone="emerald"
                        projection={projectionFooter('Projected month-end expenses', projection)} />
                    {!usePulseCards && <MoneyMetric label="Projected Month-End Expenses" value={display(projection)} helper="Recorded expenses plus scheduled labor and dated materials" tone="blue" />}
                </>}
                {canViewPayroll && <>
                    <Metric icon={FaClock} label="Outstanding Labor" value={display(outstandingLabor)} helper="Recorded unpaid earnings across all months" tone="amber" />
                    <Metric icon={FaHardHat} label="Labor Earned This Month" value={display(earnedLabor)} helper="Paid and unpaid earnings by work date"
                        projection={projectionFooter('Planned labor this month', plannedLabor)} />
                    <Metric icon={FaReceipt} label="Labor Paid This Month" value={display(paidLabor)} helper="Payroll marked paid by payment date" />
                    {!usePulseCards && <MoneyMetric label="Planned Labor This Month" value={display(plannedLabor)} helper="Remaining scheduled visits with a pay estimate" />}
                </>}
                {canViewPurchases && <>
                    <Metric icon={FaShoppingCart} label="Products Purchased This Month" value={display(productSpend)} helper="Includes receipt tax and vendor credits"
                        projection={projectionFooter('Planned materials this month', plannedMaterials)} />
                    {!usePulseCards && <MoneyMetric label="Planned Material Purchases This Month" value={display(plannedMaterials)} helper="Open shopping items with a date or visit this month" />}
                </>}
            </div>
            {coverage.length > 0 && <p className="mt-3 text-sm text-slate-600">{coverage.join(' · ')}.</p>}
            {canViewPayroll && canViewPurchases && <p className="mt-3 text-xs text-slate-500">Covers direct labor and purchases recorded in Drip Drop. Overhead and employer payroll taxes are outside these totals.</p>}
        </section>
    );
};
