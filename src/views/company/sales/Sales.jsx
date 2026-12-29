import { netPaymentCents, hasPostedPayment, monthlyRecurringCents, needsBillingFollowUp } from '../../../utils/sales/financialMetrics';
import { failedPayments, failedPaymentsPath } from '../../../utils/sales/failedPayments';
import { ExpenseOverviewPanel } from '../../../components/billing/ExpenseOverviewPanel';
import PaymentAdjustmentNote from '../../../components/billing/PaymentAdjustmentNote';
import PulseMetric from '../../../components/billing/PulseMetric';
import WorkspaceHeader from '../../../components/workspace/WorkspaceHeader';
import { workspaceButtonClass } from '../../../components/workspace/workspaceStyles';
import React, { useContext, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { format } from 'date-fns';
import {
  FaCalendarAlt,
  FaChartLine,
  FaCheckCircle,
  FaCreditCard,
  FaExternalLinkAlt,
  FaExclamationTriangle,
  FaFileInvoiceDollar,
  FaFileSignature,
  FaInfoCircle,
  FaPlus,
  FaReceipt,
  FaTags,
} from 'react-icons/fa';
import { Context } from '../../../context/AuthContext';
import useCompanyPermissions from '../../../hooks/useCompanyPermissions';
import {
  CREATE_SERVICE_AGREEMENTS_PERMISSION_ID,
  FIELD_SERVICE_AGREEMENT_WORKFLOW_PERMISSION_ID,
  FINISHED_JOBS_PERMISSION_ID,
  SERVICE_AGREEMENTS_PERMISSION_ID,
} from '../../../utils/companyPermissions';
import { db } from '../../../utils/config';
import { PNL_VIEWER_FEATURE_FLAG_ID } from '../../../utils/models/FeatureFlag';
import {
  SalesAgreementStatus,
  SalesBillingSubscriptionStatus,
  SalesInvoiceStatus,
  SalesPaymentStatus,
  salesCollectionNames,
} from '../../../utils/models/Sales';
import { JOB_OPERATION_STATUS, isFinishedOutstandingJob } from '../../../utils/jobStatusFilters';
import FeatureInfoButton from '../../../components/FeatureInfoButton';
import BillingReadinessCard from './components/BillingReadinessCard';
import { MonthlyIncomeMetrics, useMonthlyFinanceOverview } from './components/MonthlyFinanceOverview';
import { FinanceDashboardActions } from './components/BillingReviewLinks';

const currencyFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
});
const emptyRows = [];
const previewLimit = 5;

const statusTone = {
  active: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  accepted: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  superseded: 'bg-violet-50 text-violet-700 border-violet-200',
  paid: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  posted: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  sent: 'bg-sky-50 text-sky-700 border-sky-200',
  open: 'bg-sky-50 text-sky-700 border-sky-200',
  partiallypaid: 'bg-amber-50 text-amber-700 border-amber-200',
  draft: 'bg-slate-50 text-slate-700 border-slate-200',
  pending: 'bg-amber-50 text-amber-700 border-amber-200',
  pendingpaymentmethod: 'bg-amber-50 text-amber-700 border-amber-200',
  pendingstripe: 'bg-amber-50 text-amber-700 border-amber-200',
  pastdue: 'bg-rose-50 text-rose-700 border-rose-200',
  overdue: 'bg-rose-50 text-rose-700 border-rose-200',
  failed: 'bg-rose-50 text-rose-700 border-rose-200',
  canceled: 'bg-slate-100 text-slate-500 border-slate-200',
  rejected: 'bg-rose-50 text-rose-700 border-rose-200',
  expired: 'bg-slate-100 text-slate-500 border-slate-200',
  void: 'bg-slate-100 text-slate-500 border-slate-200',
  refunded: 'bg-slate-100 text-slate-500 border-slate-200',
  uncollectible: 'bg-rose-50 text-rose-700 border-rose-200',
};

const toMillis = (value) => {
  if (!value) return 0;
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (typeof value.toDate === 'function') return value.toDate().getTime();
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;

  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
};

const formatCurrency = (amountCents = 0) => currencyFormatter.format((Number(amountCents) || 0) / 100);

const percentOf = (value, total) => {
  if (!total) return 0;
  return Math.max(0, Math.min(100, Math.round((value / total) * 100)));
};

const formatDate = (value) => {
  const millis = toMillis(value);
  if (!millis) return 'Not set';
  return format(new Date(millis), 'MMM d, yyyy');
};

const normalizeStatus = (value) => String(value || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();

const sortByFreshest = (records) =>
  [...records].sort((left, right) => {
    const rightMillis = toMillis(right.updatedAt || right.createdAt);
    const leftMillis = toMillis(left.updatedAt || left.createdAt);
    return rightMillis - leftMillis;
  });

const labelize = (value) => {
  if (!value) return 'Unknown';
  return String(value)
    .replace(/([A-Z])/g, ' $1')
    .replace(/[_-]/g, ' ')
    .trim()
    .replace(/\b\w/g, (char) => char.toUpperCase());
};

const isActiveSubscription = (subscription) => {
  const status = normalizeStatus(subscription.stripeStatus || subscription.status);
  return status === 'active' || status === 'trialing';
};

const invoiceBalanceCents = (invoice) => {
  if (invoice.amountDueCents !== undefined && invoice.amountDueCents !== null) return Number(invoice.amountDueCents) || 0;

  const total = Number(invoice.totalAmountCents || invoice.totalCents) || 0;
  const paid = Number(invoice.amountPaidCents) || 0;
  const writtenOff = Number(invoice.writeOffAmountCents) || 0;

  return Math.max(total - paid - writtenOff - Number(invoice.refundCreditCents || 0) - Number(invoice.creditAmountCents || 0), 0);
};

const appPaymentMethods = new Set(['stripeCard', 'stripeAch']);

const StatusBadge = ({ status }) => {
  const key = normalizeStatus(status);
  const tone = statusTone[key] || 'bg-slate-50 text-slate-700 border-slate-200';

  return (
    <span className={`inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-semibold ${tone}`}>
      {labelize(status)}
    </span>
  );
};

const ProgressBar = ({ value, tone = 'blue' }) => {
  const tones = {
    blue: 'bg-blue-600',
    emerald: 'bg-emerald-500',
    amber: 'bg-amber-400',
    rose: 'bg-rose-500',
    slate: 'bg-slate-500',
  };

  return (
    <div className="h-2 overflow-hidden rounded-full bg-slate-100">
      <div className={`h-full rounded-full ${tones[tone] || tones.blue}`} style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
    </div>
  );
};

const PipelineRow = ({ label, value, maxValue, helper, tone = 'blue' }) => (
  <div>
    <div className="mb-2 flex items-center justify-between gap-3 text-sm">
      <span className="font-semibold text-slate-800">{label}</span>
      <span className="font-bold text-slate-950">{value}</span>
    </div>
    <ProgressBar value={percentOf(value, maxValue)} tone={tone} />
    {helper && <p className="mt-1 text-xs font-semibold text-slate-500">{helper}</p>}
  </div>
);

const EmptyState = ({ title, body }) => (
  <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-6 text-center">
    <p className="font-semibold text-slate-800">{title}</p>
    <p className="mt-1 text-sm text-slate-500">{body}</p>
  </div>
);

const Sales = () => {
  const { recentlySelectedCompany, stripeConnectedAccountId, featureFlagsLoaded, isFeatureEnabled } = useContext(Context);
  const { can } = useCompanyPermissions();
  const showPnlViewer = featureFlagsLoaded && isFeatureEnabled(PNL_VIEWER_FEATURE_FLAG_ID) && can('420');
  const canManageBilling = can('404');
  const canViewAgreements = can(SERVICE_AGREEMENTS_PERMISSION_ID) || canManageBilling;
  const canCreateAgreement = can(CREATE_SERVICE_AGREEMENTS_PERMISSION_ID) ||
    can(FIELD_SERVICE_AGREEMENT_WORKFLOW_PERMISSION_ID) || canManageBilling;
  const showFinishedJobs = featureFlagsLoaded && isFeatureEnabled('feature_flag_007') && can(FINISHED_JOBS_PERMISSION_ID);
  const [loading, setLoading] = useState(true);
  const [errors, setErrors] = useState([]);
  const [agreements, setAgreements] = useState([]);
  const [billingProfiles, setBillingProfiles] = useState([]);
  const [billingSubscriptions, setBillingSubscriptions] = useState([]);
  const [invoiceSnapshot, setInvoiceSnapshot] = useState(null);
  const [paymentSnapshot, setPaymentSnapshot] = useState(null);
  const [finishedJobs, setFinishedJobs] = useState([]);
  const monthlyInvoices = invoiceSnapshot && invoiceSnapshot.companyId === recentlySelectedCompany ? invoiceSnapshot.rows : null;
  const monthlyPayments = paymentSnapshot && paymentSnapshot.companyId === recentlySelectedCompany ? paymentSnapshot.rows : null;
  const { monthlyIncomeProps, expensePanelProps } = useMonthlyFinanceOverview({ invoices: monthlyInvoices, payments: monthlyPayments });
  const showMonthlyIncome = Boolean(monthlyIncomeProps?.area.hasAccess);
  const invoices = monthlyInvoices || emptyRows;
  const payments = monthlyPayments || emptyRows;
  const failedPaymentCount = useMemo(() => canManageBilling && monthlyInvoices && monthlyPayments
    ? failedPayments(invoices, payments).length : 0, [canManageBilling, invoices, monthlyInvoices, monthlyPayments, payments]);

  useEffect(() => {
    setErrors([]);

    if (!recentlySelectedCompany) {
      setLoading(false);
      setAgreements([]);
      setBillingProfiles([]);
      setBillingSubscriptions([]);
      setInvoiceSnapshot(null);
      setPaymentSnapshot(null);
      setFinishedJobs([]);
      return undefined;
    }

    setLoading(true);
    let firstSnapshotsRemaining = 4 + Number(canViewAgreements) + Number(showFinishedJobs);

    const handleSnapshot = (setter) => (snapshot) => {
      setter(snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() })));
      firstSnapshotsRemaining -= 1;

      if (firstSnapshotsRemaining <= 0) {
        setLoading(false);
      }
    };

    const handleError = (collectionName) => (error) => {
      console.error(`Unable to load ${collectionName}`, error);
      setErrors((current) => [...current, `${labelize(collectionName)}: ${error.message}`]);
      setLoading(false);
    };

    const companyFilter = where('companyId', '==', recentlySelectedCompany);
    const subscriptions = [
      onSnapshot(
        query(collection(db, salesCollectionNames.billingProfiles), companyFilter),
        handleSnapshot(setBillingProfiles),
        handleError(salesCollectionNames.billingProfiles)
      ),
      onSnapshot(
        query(collection(db, salesCollectionNames.billingSubscriptions), companyFilter),
        handleSnapshot(setBillingSubscriptions),
        handleError(salesCollectionNames.billingSubscriptions)
      ),
      onSnapshot(
        query(collection(db, salesCollectionNames.invoices), companyFilter),
        handleSnapshot((rows) => setInvoiceSnapshot({ companyId: recentlySelectedCompany, rows })),
        (error) => {
          setInvoiceSnapshot(null);
          handleError(salesCollectionNames.invoices)(error);
        }
      ),
      onSnapshot(
        query(collection(db, salesCollectionNames.payments), companyFilter),
        handleSnapshot((rows) => setPaymentSnapshot({ companyId: recentlySelectedCompany, rows })),
        (error) => {
          setPaymentSnapshot(null);
          handleError(salesCollectionNames.payments)(error);
        }
      ),
    ];

    if (canViewAgreements) {
      subscriptions.push(onSnapshot(
        query(collection(db, salesCollectionNames.agreements), companyFilter),
        handleSnapshot(setAgreements),
        handleError(salesCollectionNames.agreements)
      ));
    } else {
      setAgreements([]);
    }

    if (showFinishedJobs) {
      subscriptions.push(onSnapshot(
        query(
          collection(db, 'companies', recentlySelectedCompany, 'workOrders'),
          where('operationStatus', '==', JOB_OPERATION_STATUS.finished)
        ),
        (snapshot) => {
          handleSnapshot((rows) => setFinishedJobs(rows.filter(isFinishedOutstandingJob)))(snapshot);
        },
        handleError('finished jobs')
      ));
    } else {
      setFinishedJobs([]);
    }

    return () => subscriptions.forEach((unsubscribe) => unsubscribe());
  }, [recentlySelectedCompany, canViewAgreements, showFinishedJobs]);

  const billingProfileByCustomerId = useMemo(() => {
    const profileMap = new Map();

    billingProfiles.forEach((profile) => {
      if (profile.customerId) profileMap.set(profile.customerId, profile);
      if (profile.customerUserId) profileMap.set(profile.customerUserId, profile);
    });

    return profileMap;
  }, [billingProfiles]);

  const activeSubscriptions = useMemo(
    () => billingSubscriptions.filter((subscription) => isActiveSubscription(subscription)),
    [billingSubscriptions]
  );

  const salesSummary = useMemo(() => {
    const mrrCents = activeSubscriptions.reduce(
      (total, subscription) => total + monthlyRecurringCents(subscription),
      0
    );
    const receivableStatuses = new Set([
      normalizeStatus(SalesInvoiceStatus.open),
      normalizeStatus(SalesInvoiceStatus.partiallyPaid),
      normalizeStatus(SalesInvoiceStatus.overdue),
    ]);
    const accountsReceivableCents = invoices
      .filter((invoice) => receivableStatuses.has(normalizeStatus(invoice.status)))
      .reduce((total, invoice) => total + invoiceBalanceCents(invoice), 0);
    const issuedInvoiceCents = invoices
      .filter((invoice) => !['draft', 'void'].includes(normalizeStatus(invoice.status)))
      .reduce((total, invoice) => total + (Number(invoice.totalAmountCents) || 0), 0);
    const postedPayments = payments.filter(hasPostedPayment);
    const postedPaymentCents = postedPayments.reduce((total, payment) => total + netPaymentCents(payment), 0);
    const paidThroughAppCents = postedPayments
      .filter((payment) => appPaymentMethods.has(payment.method) || payment.stripePaymentIntentId || payment.stripeChargeId)
      .reduce((total, payment) => total + netPaymentCents(payment), 0);
    const acceptedAgreements = agreements.filter(
      (agreement) => normalizeStatus(agreement.status) === SalesAgreementStatus.accepted
    );
    const pendingBillingCount = acceptedAgreements.filter(
      (agreement) => needsBillingFollowUp(agreement,billingSubscriptions,invoices)
    ).length;

    return {
      mrrCents,
      issuedInvoiceCents,
      accountsReceivableCents,
      postedPaymentCents,
      paidThroughAppCents,
      pendingBillingCount,
      sentAgreementCount: agreements.filter((agreement) => normalizeStatus(agreement.status) === SalesAgreementStatus.sent)
        .length,
      acceptedAgreementCount: acceptedAgreements.length,
    };
  }, [activeSubscriptions, agreements, billingSubscriptions, invoices, payments]);

  const recentAgreements = useMemo(() => sortByFreshest(agreements).slice(0, 8), [agreements]);
  const recentSubscriptions = useMemo(() => sortByFreshest(billingSubscriptions).slice(0, previewLimit), [billingSubscriptions]);
  const recentInvoices = useMemo(() => sortByFreshest(invoices).slice(0, previewLimit), [invoices]);
  const recentPayments = useMemo(() => payments.filter(hasPostedPayment)
    .sort((left, right) => toMillis(right.receivedAt || right.createdAt || right.updatedAt)
      - toMillis(left.receivedAt || left.createdAt || left.updatedAt))
    .slice(0, previewLimit), [payments]);
  const pendingBillingAgreements = useMemo(() => (
    agreements
      .filter((agreement) => normalizeStatus(agreement.status) === SalesAgreementStatus.accepted)
      .filter((agreement) => needsBillingFollowUp(agreement,billingSubscriptions,invoices))
  ), [agreements, billingSubscriptions, invoices]);
  const openInvoices = useMemo(() => {
    const openStatuses = new Set([
      normalizeStatus(SalesInvoiceStatus.open),
      normalizeStatus(SalesInvoiceStatus.partiallyPaid),
      normalizeStatus(SalesInvoiceStatus.overdue),
      'pastdue',
    ]);

    return invoices.filter((invoice) => openStatuses.has(normalizeStatus(invoice.status)) && invoiceBalanceCents(invoice) > 0);
  }, [invoices]);
  const collectionsPercent = percentOf(salesSummary.postedPaymentCents, salesSummary.issuedInvoiceCents);
  const receivablePercent = percentOf(salesSummary.accountsReceivableCents, salesSummary.issuedInvoiceCents);
  const appPaymentPercent = percentOf(salesSummary.paidThroughAppCents, salesSummary.postedPaymentCents);
  const pipelineMax = Math.max(
    1,
    salesSummary.sentAgreementCount,
    salesSummary.acceptedAgreementCount,
    pendingBillingAgreements.length,
    activeSubscriptions.length
  );

  const customerNameFor = (record) => {
    const profile = billingProfileByCustomerId.get(record.customerId) || billingProfileByCustomerId.get(record.customerUserId);
    return record.customerName || profile?.customerName || profile?.displayName || 'Customer';
  };

  return (
    <div className="company-board min-h-screen bg-slate-50 px-3 py-5 text-slate-900 sm:px-4 lg:px-5">
      <div className="company-board-stack">
        <WorkspaceHeader
          title="Finance Dashboard"
          eyebrow="Company finance"
          description="Monthly income, labor, purchases, and billing activity."
          titleAccessory={<FeatureInfoButton title="How Finance Works" align="left">
                <p>
                  Review issued invoices and payments alongside recorded labor, purchases, and projected month-end expenses.
                </p>
                <p>
                  Manage service agreements, subscriptions, receivables, and customer billing below.
                </p>
              </FeatureInfoButton>}
          actions={(showPnlViewer || canManageBilling || canCreateAgreement) && <FinanceDashboardActions>
            {showPnlViewer && (
              <Link
                to="/company/sales/pnl-viewer"
                className={workspaceButtonClass({ tone: 'emerald' })}
              >
                <FaChartLine aria-hidden="true" className="text-xs" />
                PNL Viewer
              </Link>
            )}
            {canManageBilling && <Link
              to="/company/sales/invoices/new"
              className={workspaceButtonClass({ tone: 'slate' })}
            >
              <FaFileInvoiceDollar aria-hidden="true" className="text-xs" />
              Invoice
            </Link>}
            {canManageBilling && <Link to={failedPaymentsPath} className={workspaceButtonClass({ tone: 'slate' })}>Failed Payments</Link>}
            {canCreateAgreement && <Link
              to="/company/sales/agreements/new"
              className={workspaceButtonClass()}
            >
              <FaPlus aria-hidden="true" className="text-xs" />
              Agreement
            </Link>}
          </FinanceDashboardActions>}
        />

        {failedPaymentCount > 0 && <aside role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 p-4 text-amber-950">
          <p className="flex items-center gap-2 font-semibold"><FaExclamationTriangle aria-hidden="true" />
            {failedPaymentCount === 1 ? '1 failed payment needs attention' : `${failedPaymentCount} failed payments need attention`}
          </p>
          <Link to={failedPaymentsPath} className="text-sm font-bold underline underline-offset-4">Review failed payments</Link>
        </aside>}

        {errors.length > 0 && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
            <div className="flex gap-2">
              <FaInfoCircle className="mt-0.5 shrink-0" />
              <div>
                <p className="font-semibold">Some sales data could not be loaded.</p>
                <p className="mt-1">{errors.join(' ')}</p>
              </div>
            </div>
          </div>
        )}

        <section aria-labelledby="finance-revenue-heading" className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
          <div className="p-5">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
              <div>
                <p className="text-xs font-bold uppercase tracking-wide text-slate-500">Sales Pulse</p>
                <h2 id="finance-revenue-heading" className="mt-1 text-xl font-bold text-slate-950">Revenue and collections</h2>
              </div>
            </div>

            <div className="company-board-summary mt-5">
              <div className="space-y-5">
                {monthlyIncomeProps && <MonthlyIncomeMetrics {...monthlyIncomeProps} />}
                <div className="company-board-metrics">
                  <PulseMetric to="/company/sales/subscriptions" icon={FaCreditCard} label="Monthly Recurring" value={formatCurrency(salesSummary.mrrCents)} helper={`${activeSubscriptions.length} active subs`} tone="blue" />
                  {showFinishedJobs && <PulseMetric to="/company/jobs/billing" icon={FaCheckCircle} label="Finished Jobs" value={finishedJobs.length} helper="ready for billing" tone={finishedJobs.length ? 'amber' : 'emerald'} />}
                  <PulseMetric to="/company/sales/invoices" icon={FaFileInvoiceDollar} label="Receivable" value={formatCurrency(salesSummary.accountsReceivableCents)} helper={`${openInvoices.length} open invoices`} tone={openInvoices.length ? 'amber' : 'emerald'} />
                  {!showMonthlyIncome && <PulseMetric to="/company/sales/payments" icon={FaReceipt} label="Received" value={formatCurrency(salesSummary.postedPaymentCents)} helper={`${collectionsPercent}% of issued`} tone="emerald" />}
                  {canViewAgreements && <PulseMetric to="/company/sales/agreements" icon={FaFileSignature} label="Accepted" value={salesSummary.acceptedAgreementCount} helper={`${pendingBillingAgreements.length} need billing`} tone={pendingBillingAgreements.length ? 'amber' : 'emerald'} />}
                </div>

                <div>
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs font-semibold text-slate-500">
                    <span>All-time collections against issued invoices</span>
                    <span>{showMonthlyIncome && `${formatCurrency(salesSummary.postedPaymentCents)} · `}{collectionsPercent}% collected</span>
                  </div>
                  <ProgressBar value={collectionsPercent} tone="emerald" />
                  <div className="mt-3 grid gap-3 sm:grid-cols-2">
                    <div>
                      <div className="mb-2 flex items-center justify-between gap-3 text-xs font-semibold text-slate-500">
                        <span>Open AR</span>
                        <span>{receivablePercent}%</span>
                      </div>
                      <ProgressBar value={receivablePercent} tone={receivablePercent > 30 ? 'amber' : 'blue'} />
                    </div>
                    <div>
                      <div className="mb-2 flex items-center justify-between gap-3 text-xs font-semibold text-slate-500">
                        <span>Paid in app</span>
                        <span>{appPaymentPercent}%</span>
                      </div>
                      <ProgressBar value={appPaymentPercent} tone="blue" />
                    </div>
                  </div>
                </div>
              </div>

              <div className="company-board-flow">
                <header className="flex items-center justify-between gap-3">
                  <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500">Sales Flow</h3>
                  <span className="text-xs font-semibold text-slate-400">{activeSubscriptions.length} active</span>
                </header>
                {canViewAgreements && <PipelineRow label="Sent" value={salesSummary.sentAgreementCount} maxValue={pipelineMax} helper="waiting on customer" tone="blue" />}
                {canViewAgreements && <PipelineRow label="Accepted" value={salesSummary.acceptedAgreementCount} maxValue={pipelineMax} helper="signed agreements" tone="emerald" />}
                {canViewAgreements && <PipelineRow label="Pending Billing" value={pendingBillingAgreements.length} maxValue={pipelineMax} helper="accepted but not active" tone="amber" />}
                <PipelineRow label="Active Subs" value={activeSubscriptions.length} maxValue={pipelineMax} helper={formatCurrency(salesSummary.mrrCents)} tone="emerald" />
              </div>
            </div>
          </div>
        </section>

        {expensePanelProps && <ExpenseOverviewPanel {...expensePanelProps} variant="pulse" metricsClassName="company-board-metrics finance-board-expenses" />}

        <section className="finance-board-details">
          <div className="company-board-stack">
            {canViewAgreements && <div className="rounded-lg border border-slate-200 bg-white shadow-sm">
              <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
                <div>
                  <h2 id="finance-agreement-pipeline" className="text-lg font-bold text-slate-950">Agreement Pipeline</h2>
                  <p className="mt-1 text-sm text-slate-500">
                    {salesSummary.pendingBillingCount} accepted agreement{salesSummary.pendingBillingCount === 1 ? '' : 's'} need billing.
                  </p>
                </div>
                <FaCalendarAlt className="text-slate-400" />
              </div>

              <div
                className="finance-board-table-scroll"
                role={!loading && recentAgreements.length > 0 ? 'region' : undefined}
                aria-labelledby={!loading && recentAgreements.length > 0 ? 'finance-agreement-pipeline' : undefined}
                tabIndex={!loading && recentAgreements.length > 0 ? 0 : undefined}
              >
                {loading ? (
                  <div className="p-5 text-sm text-slate-500">Loading sales agreements...</div>
                ) : recentAgreements.length === 0 ? (
                  <div className="p-5">
                    <EmptyState title="No agreements yet" body="Accepted homeowner agreements will appear here as the sales slice fills in." />
                  </div>
                ) : (
                  <table className="finance-board-table divide-y divide-slate-200 text-sm">
                    <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                      <tr>
                        <th scope="col">Customer</th>
                        <th scope="col">Agreement</th>
                        <th scope="col">Amount</th>
                        <th scope="col">Status</th>
                        <th scope="col">Updated</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 bg-white">
                      {recentAgreements.map((agreement) => (
                        <tr key={agreement.id} className="transition hover:bg-slate-50">
                          <td className="font-medium text-slate-900">
                            <Link to={`/company/sales/agreements/${agreement.id}`} className="hover:text-blue-700">
                              {customerNameFor(agreement)}
                            </Link>
                          </td>
                          <td className="text-slate-600">
                            <Link to={`/company/sales/agreements/${agreement.id}`} className="hover:text-blue-700">
                              {agreement.title || labelize(agreement.sourceType)}
                            </Link>
                          </td>
                          <td className="text-slate-600">
                            {formatCurrency(agreement.amountCents || agreement.rateAmountCents)}
                          </td>
                          <td>
                            <StatusBadge status={agreement.status} />
                          </td>
                          <td className="text-slate-500">{formatDate(agreement.updatedAt || agreement.createdAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>}

            <div className="company-board-cards">
              <section aria-labelledby="finance-subscription-preview" className="rounded-lg border border-slate-200 bg-white shadow-sm">
                <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
                  <div>
                  <h2 id="finance-subscription-preview" className="text-lg font-bold text-slate-950">Billing Subscriptions</h2>
                  <p className="mt-1 text-sm text-slate-500">Stripe subscription records for homeowners.</p>
                  </div>
                  <Link to="/company/sales/subscriptions" className="board-card-link text-xs font-semibold text-blue-700 hover:text-blue-900">View all</Link>
                </div>

                <div className="divide-y divide-slate-100">
                  {loading ? (
                    <div className="p-5 text-sm text-slate-500">Loading subscriptions...</div>
                  ) : recentSubscriptions.length === 0 ? (
                    <div className="p-5">
                      <EmptyState title="No subscriptions yet" body="Customer billing subscriptions will land here after Stripe setup." />
                    </div>
                  ) : (
                    recentSubscriptions.map((subscription) => (
                      <Link key={subscription.id} to={`/company/sales/subscriptions/${subscription.id}`} className="flex items-start justify-between gap-4 px-5 py-4 transition hover:bg-slate-50">
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-slate-900">{customerNameFor(subscription)}</p>
                          <p className="mt-1 text-sm text-slate-500">{formatCurrency(subscription.amountCents)} every {subscription.intervalCount > 1 ? `${subscription.intervalCount} ` : ''}{subscription.interval || 'month'}</p>
                        </div>
                        <StatusBadge status={subscription.stripeStatus || subscription.status || SalesBillingSubscriptionStatus.notStarted} />
                      </Link>
                    ))
                  )}
                </div>
              </section>

              <section aria-labelledby="finance-invoice-preview" className="rounded-lg border border-slate-200 bg-white shadow-sm">
                <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
                  <div>
                  <h2 id="finance-invoice-preview" className="text-lg font-bold text-slate-950">Invoices</h2>
                  <p className="mt-1 text-sm text-slate-500">Original invoice totals.</p>
                  </div>
                  <Link to="/company/sales/invoices" className="board-card-link text-xs font-semibold text-blue-700 hover:text-blue-900">View all</Link>
                </div>

                <div className="divide-y divide-slate-100">
                  {loading ? (
                    <div className="p-5 text-sm text-slate-500">Loading invoices...</div>
                  ) : recentInvoices.length === 0 ? (
                    <div className="p-5">
                      <EmptyState title="No invoices yet" body="Customer invoice records will appear here when billing starts." />
                    </div>
                  ) : (
                    recentInvoices.map((invoice) => (
                      <Link key={invoice.id} to={`/company/sales/invoices/${invoice.id}`} className="flex items-start justify-between gap-4 px-5 py-4 transition hover:bg-slate-50">
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-slate-900">{customerNameFor(invoice)}</p>
                          <p className="mt-1 text-sm text-slate-500">
                            {labelize(invoice.deliveryMethod || 'email')} · Due {formatDate(invoice.dueDate || invoice.dueAt || invoice.createdAt)}
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="font-semibold text-slate-900">
                            {formatCurrency(invoice.totalAmountCents ?? invoice.totalCents)}
                          </p>
                          <div className="mt-1">
                            <StatusBadge status={invoice.status || SalesInvoiceStatus.draft} />
                          </div>
                        </div>
                      </Link>
                    ))
                  )}
                </div>
              </section>

              <section aria-labelledby="finance-payment-preview" className="rounded-lg border border-slate-200 bg-white shadow-sm">
                <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
                  <div>
                  <h2 id="finance-payment-preview" className="text-lg font-bold text-slate-950">Recently Paid</h2>
                  <p className="mt-1 text-sm text-slate-500">Stripe and recorded physical payments.</p>
                  </div>
                  <Link to="/company/sales/payments" className="board-card-link text-xs font-semibold text-blue-700 hover:text-blue-900">View all</Link>
                </div>

                <div className="divide-y divide-slate-100">
                  {loading ? (
                    <div className="p-5 text-sm text-slate-500">Loading payments...</div>
                  ) : recentPayments.length === 0 ? (
                    <div className="p-5">
                      <EmptyState title="No payments yet" body="Card, ACH, cash, check, and external payments will appear here." />
                    </div>
                  ) : (
                    recentPayments.map((payment) => (
                      <div key={payment.id} className="flex items-start justify-between gap-4 px-5 py-4">
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-slate-900">{customerNameFor(payment)}</p>
                          <p className="mt-1 text-sm text-slate-500">
                            {labelize(payment.method)} · {formatDate(payment.receivedAt || payment.createdAt)}
                          </p>
                          <p className="mt-1 text-xs font-semibold text-slate-500">
                            {appPaymentMethods.has(payment.method) || payment.stripePaymentIntentId || payment.stripeChargeId
                              ? 'Paid through app'
                              : 'Recorded manually'}
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="font-semibold text-slate-900">{formatCurrency(netPaymentCents(payment))}<PaymentAdjustmentNote payment={payment} /></p>
                          <div className="mt-1">
                            <StatusBadge status={payment.status || SalesPaymentStatus.posted} />
                          </div>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </section>
            </div>
          </div>

          <aside className="finance-board-resources content-start">
            <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-lg font-bold text-slate-950">Sales Setup</h2>
                <FaTags className="text-slate-400" />
              </div>
              <div className="mt-4 space-y-3">
                <Link
                  to="/company/sales/catalog-items"
                  className="flex items-center justify-between gap-3 rounded-md border border-slate-200 bg-slate-50 px-3 py-3 text-sm font-semibold text-slate-800 transition hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700"
                >
                  <span className="inline-flex items-center gap-2">
                    <FaTags className="text-xs" />
                    Service Catalog
                  </span>
                  <FaExternalLinkAlt className="text-xs" />
                </Link>
                {canViewAgreements && <Link
                  to="/company/sales/agreements"
                  className="flex items-center justify-between gap-3 rounded-md border border-slate-200 bg-slate-50 px-3 py-3 text-sm font-semibold text-slate-800 transition hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700"
                >
                  <span className="inline-flex items-center gap-2">
                    <FaFileSignature className="text-xs" />
                    Service Agreements
                  </span>
                  <FaExternalLinkAlt className="text-xs" />
                </Link>}
                <Link
                  to="/company/sales/invoices"
                  className="flex items-center justify-between gap-3 rounded-md border border-slate-200 bg-slate-50 px-3 py-3 text-sm font-semibold text-slate-800 transition hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700"
                >
                  <span className="inline-flex items-center gap-2">
                    <FaFileInvoiceDollar className="text-xs" />
                    Invoices
                  </span>
                  <FaExternalLinkAlt className="text-xs" />
                </Link>
                <Link
                  to="/company/sales/payments"
                  className="flex items-center justify-between gap-3 rounded-md border border-slate-200 bg-slate-50 px-3 py-3 text-sm font-semibold text-slate-800 transition hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700"
                >
                  <span className="inline-flex items-center gap-2">
                    <FaReceipt className="text-xs" />
                    Payment History
                  </span>
                  <FaExternalLinkAlt className="text-xs" />
                </Link>
                <Link
                  to="/company/sales/subscriptions"
                  className="flex items-center justify-between gap-3 rounded-md border border-slate-200 bg-slate-50 px-3 py-3 text-sm font-semibold text-slate-800 transition hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700"
                >
                  <span className="inline-flex items-center gap-2">
                    <FaCreditCard className="text-xs" />
                    Billing Subscriptions
                  </span>
                  <FaExternalLinkAlt className="text-xs" />
                </Link>
                {can('880') && <Link
                  to="/company/settings/terms-templates"
                  className="flex items-center justify-between gap-3 rounded-md border border-slate-200 bg-slate-50 px-3 py-3 text-sm font-semibold text-slate-800 transition hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700"
                >
                  <span className="inline-flex items-center gap-2">
                    <FaFileSignature className="text-xs" />
                    Service Agreement Templates
                  </span>
                  <FaExternalLinkAlt className="text-xs" />
                </Link>}
              </div>
            </div>

            <BillingReadinessCard
              key={`${recentlySelectedCompany}/${stripeConnectedAccountId}`}
              activeSubscriptionCount={activeSubscriptions.length}
              companyId={recentlySelectedCompany}
              connectedAccountId={stripeConnectedAccountId}
            />

            <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
              <h2 className="text-lg font-bold text-slate-950">Operational Sources</h2>
              <div className="mt-4 space-y-2">
                <Link
                  to="/company/jobs"
                  className="flex items-center justify-between rounded-md border border-slate-200 px-3 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
                >
                  Jobs
                  <FaExternalLinkAlt className="text-xs text-slate-400" />
                </Link>
              </div>
            </div>
          </aside>
        </section>
      </div>
    </div>
  );
};

export default Sales;
