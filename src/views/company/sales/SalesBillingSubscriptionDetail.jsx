import { displayReferenceValue } from '../../../utils/displayReferences';
import { ChemicalBillingLink } from './components/BillingReviewLinks';
import { userFacingErrorMessage } from '../../../utils/permissionErrors';
import {parts as billingDateParts,zonedDate} from '../../../utils/sales/billingCalendar';
import { canManageCustomerBilling } from '../../../utils/companyPermissionAccess';
import React, { useContext, useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { doc, getDoc, onSnapshot, serverTimestamp, Timestamp, updateDoc, writeBatch } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import toast from 'react-hot-toast';
import {
  FaArrowLeft,
  FaBan,
  FaCreditCard,
  FaEdit,
  FaExternalLinkAlt,
  FaFileInvoiceDollar,
  FaFileContract,
  FaRoute,
  FaSave,
  FaSyncAlt,
  FaTimes,
  FaTrash,
  FaUndo,
  FaUpload,
} from 'react-icons/fa';
import { Context } from '../../../context/AuthContext';
import { getCallableAuthPayload } from '../../../utils/callableAuth';
import { db, functions } from '../../../utils/config';
import {
  SalesBillingCollectionMethod,
  SalesBillingSubscriptionStatus,
  SalesInvoiceDeliveryMethod,
  salesCollectionNames,
} from '../../../utils/models/Sales';
import {
  formatBillingFrequency,
  formatServiceFrequency,
} from '../../../utils/sales/agreementCadence';
import {
  createManualSubscriptionInvoice,
  getSubscriptionBillingPeriodPreview,
} from '../../../utils/sales/manualBilling';
import CustomerBillingNotesPanel from './components/CustomerBillingNotesPanel';
import LineItemSectionTables from '../../../components/billing/LineItemSectionTables';

const currencyFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
});

const normalizeStatus = (value) => String(value || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();

const canDeleteBillingSubscriptionRecord = (subscription = {}) => (
  !subscription.agreementId && !subscription.checkoutHold && (!subscription.checkoutCancellationRequested || subscription.checkoutCancellationStatus==='complete') &&
  (!subscription?.stripeSubscriptionId || normalizeStatus(subscription.stripeStatus || subscription.status) === 'canceled')
);

const labelize = (value) => {
  if (!value) return 'Unknown';
  return String(value)
    .replace(/([A-Z])/g, ' $1')
    .replace(/[_-]/g, ' ')
    .trim()
    .replace(/\b\w/g, (char) => char.toUpperCase());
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

const formatDate = (value) => {
  const millis = toMillis(value);
  if (!millis) return 'Not set';
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(millis));
};

const formatDateTime = (value) => {
  const millis = toMillis(value);
  if (!millis) return 'Not set';
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(millis));
};

const toInputDate = (value,timeZone='UTC') => {
  if (!toMillis(value)) return '';
  const p=billingDateParts(new Date(toMillis(value)),timeZone);
  return `${p.year}-${String(p.month).padStart(2,'0')}-${String(p.day).padStart(2,'0')}`;
};
const toInputDateTime = (value,timeZone='UTC') => {
  if (!toMillis(value)) return '';
  const p=billingDateParts(new Date(toMillis(value)),timeZone);
  return `${toInputDate(value,timeZone)}T${String(p.hour).padStart(2,'0')}:${String(p.minute).padStart(2,'0')}`;
};
const dateTimeFromInput = (value,timeZone='UTC') => {
  if (!value) return null;
  const [year,month,day,hour=0,minute=0]=value.split(/[-T:]/).map(Number);
  return Timestamp.fromDate(zonedDate({year,month,day,hour,minute,second:0},timeZone));
};
const dateFromInput = (value,timeZone='UTC') => dateTimeFromInput(value,timeZone);

const paymentTermsDueDays = (paymentTerms = '') => {
  const key = normalizeStatus(paymentTerms);
  if (key === 'net7') return 7;
  if (key === 'net14') return 14;
  if (key === 'net15') return 15;
  if (key === 'net30') return 30;
  return 0;
};

const dueDateTimestampForTerms = (paymentTerms, baseTimestamp) => {
  const millis = toMillis(baseTimestamp);
  if (!millis) return null;
  const date = new Date(millis);
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() + paymentTermsDueDays(paymentTerms));
  return Timestamp.fromDate(date);
};

const formatCurrency = (amountCents = 0) => currencyFormatter.format((Number(amountCents) || 0) / 100);

function VariableAutopayAuthorization({ authorization, subscriptionId, companyId }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [revoked, setRevoked] = useState(false);
  async function stop() {
    setBusy(true); setError('');
    try {
      await httpsCallable(functions, 'revokeVariableChemicalAutopay')({ subscriptionId, companyId });
      setRevoked(true);
    } catch (err) { setError(userFacingErrorMessage(err, 'Could not turn off variable autopay.')); }
    finally { setBusy(false); }
  }
  if (revoked || authorization.revokedAt) return <p className="rounded-md bg-slate-100 px-3 py-2 text-sm font-semibold text-slate-700">Variable autopay turned off</p>;
  return <details className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm">
    <summary className="cursor-pointer font-semibold">Variable autopay · {formatCurrency(authorization.limitCents)} limit</summary>
    <p className="my-2 text-slate-600">Turn off future automatic charges when the customer revokes authorization.</p>
    <button type="button" disabled={busy} onClick={stop} className="rounded-md border border-slate-300 px-3 py-2 font-semibold">{busy ? 'Updating…' : 'Turn off variable autopay'}</button>
    {error && <p role="alert" className="mt-2 text-rose-800">{error}</p>}
  </details>;
}

const centsToInput = (amountCents = 0) => ((Number(amountCents) || 0) / 100).toFixed(2);

const moneyInputToCents = (value) => Math.round((Number(value) || 0) * 100);

const statusTone = {
  active: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  trialing: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  pendingpaymentmethod: 'border-amber-200 bg-amber-50 text-amber-700',
  pendingstripe: 'border-amber-200 bg-amber-50 text-amber-700',
  notstarted: 'border-slate-200 bg-slate-50 text-slate-700',
  pastdue: 'border-rose-200 bg-rose-50 text-rose-700',
  paused: 'border-slate-200 bg-slate-100 text-slate-600',
  canceled: 'border-slate-200 bg-slate-100 text-slate-600',
};

const StatusBadge = ({ status }) => {
  const key = normalizeStatus(status);
  const tone = statusTone[key] || statusTone.notstarted;

  return (
    <span className={`inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-semibold ${tone}`}>
      {labelize(status)}
    </span>
  );
};

const Field = ({ label, value, children }) => (
  <div>
    <dt className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</dt>
    <dd className="mt-1 break-words text-sm font-semibold text-slate-900">{children || value || 'Not set'}</dd>
  </div>
);

const TextInput = ({ label, value, onChange, type = 'text', min, step }) => (
  <label className="space-y-1.5">
    <span className="text-sm font-semibold text-slate-700">{label}</span>
    <input
      type={type}
      min={min}
      step={step}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
    />
  </label>
);

const SelectInput = ({ label, value, onChange, options }) => (
  <label className="space-y-1.5">
    <span className="text-sm font-semibold text-slate-700">{label}</span>
    <select
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
    >
      {options.map((option) => (
        <option key={option} value={option}>{labelize(option)}</option>
      ))}
    </select>
  </label>
);

const createDraft = (subscription) => ({
  customerName: subscription?.customerName || '',
  email: subscription?.email || '',
  status: subscription?.status || SalesBillingSubscriptionStatus.notStarted,
  amount: centsToInput(subscription?.amountCents),
  currency: subscription?.currency || 'usd',
  billingTimeZone: subscription?.billingTimeZone || 'UTC',
  interval: subscription?.interval || 'month',
  intervalCount: String(subscription?.intervalCount || 1),
  billingFrequency: subscription?.billingFrequency || '',
  billingFrequencyCount: String(subscription?.billingFrequencyCount || subscription?.intervalCount || 1),
  serviceCadence: subscription?.serviceCadence || '',
  serviceCadenceCount: String(subscription?.serviceCadenceCount || 1),
  rateType: subscription?.rateType || '',
  paymentTerms: subscription?.paymentTerms || 'dueOnReceipt',
  invoiceDeliveryMethod: subscription?.invoiceDeliveryMethod || SalesInvoiceDeliveryMethod.email,
  nextAction: subscription?.nextAction || 'collectPaymentMethod',
  currentPeriodStart: toInputDate(subscription?.currentPeriodStart,subscription?.billingTimeZone||'UTC'),
  currentPeriodEnd: toInputDate(subscription?.currentPeriodEnd,subscription?.billingTimeZone||'UTC'),
  manualBillingAutoSendEnabled: subscription?.manualBillingAutoSendEnabled === true,
  manualBillingNextInvoiceAt: toInputDateTime(subscription?.manualBillingNextInvoiceAt || subscription?.manualBillingNextPeriodStart || subscription?.currentPeriodStart,subscription?.billingTimeZone||'UTC'),
  cancelAtPeriodEnd: Boolean(subscription?.cancelAtPeriodEnd),
  customerCanPayImmediately: Boolean(subscription?.customerCanPayImmediately),
  applicationFeePercent: subscription?.applicationFeePercent === null || subscription?.applicationFeePercent === undefined
    ? ''
    : String(subscription.applicationFeePercent),
  serviceLocationIds: Array.isArray(subscription?.serviceLocationIds) ? subscription.serviceLocationIds.join(', ') : '',
});

const SalesBillingSubscriptionDetail = () => {
  const { billingSubscriptionId } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const authContext = useContext(Context);
  const { recentlySelectedCompany, recentlySelectedCompanyName, stripeConnectedAccountId, user } = authContext;
  const canManageBilling = canManageCustomerBilling(authContext);
  const [subscription, setSubscription] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(null);
  const [saving, setSaving] = useState(false);
  const [startingCheckout, setStartingCheckout] = useState(false);
  const [stripeAction, setStripeAction] = useState('');
  const [creatingManualInvoice, setCreatingManualInvoice] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleteConfirmation, setDeleteConfirmation] = useState('');
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (!billingSubscriptionId) {
      setSubscription(null);
      setLoading(false);
      setError('Missing billing subscription id.');
      return undefined;
    }

    setLoading(true);
    setError('');

    return onSnapshot(
      doc(db, salesCollectionNames.billingSubscriptions, billingSubscriptionId),
      (snapshot) => {
        if (!snapshot.exists()) {
          setSubscription(null);
          setError('Billing subscription not found.');
          setLoading(false);
          return;
        }

        const nextSubscription = { id: snapshot.id, ...snapshot.data() };
        setSubscription(nextSubscription);
        setDraft((current) => (current && editing ? current : createDraft(nextSubscription)));
        setLoading(false);
      },
      (snapshotError) => {
        console.error('Unable to load billing subscription', snapshotError);
        setError(snapshotError.message || 'Unable to load billing subscription.');
        setLoading(false);
      }
    );
  }, [billingSubscriptionId, editing]);

  const companyMismatch = Boolean(
    subscription &&
    recentlySelectedCompany &&
    subscription.companyId &&
    subscription.companyId !== recentlySelectedCompany
  );
  const statusKey = normalizeStatus(subscription?.checkoutCancellationRequested ? subscription?.status : subscription?.stripeStatus || subscription?.status);
  const hasActiveStripeSubscription = ['active', 'trialing'].includes(statusKey);
  const billingCollectionMethod = subscription?.billingCollectionMethod || SalesBillingCollectionMethod.manualUntilAutopay;
  const isStripeManagedBilling = billingCollectionMethod === SalesBillingCollectionMethod.automaticStripe || hasActiveStripeSubscription;
  const agreementOnHold = Boolean(subscription?.serviceLifecycle?.status && subscription.serviceLifecycle.status !== 'active');
  const manualBillingAllowed = Boolean(!agreementOnHold && subscription?.manualBillingEnabled !== false && !isStripeManagedBilling && !subscription?.checkoutHold && !subscription?.stripeSubscriptionId);
  const billingWorkflowLabel = isStripeManagedBilling ? 'Automatic Stripe billing' : 'Manual invoices until autopay';
  const receiptWorkflowLabel = subscription?.receiptsEnabled === false
    ? 'Receipts disabled'
    : labelize(subscription?.receiptDeliveryMethod || subscription?.invoiceDeliveryMethod || SalesInvoiceDeliveryMethod.email);
  const canStartCheckout = Boolean(
    canManageBilling &&
    subscription &&
    !companyMismatch &&
    !isStripeManagedBilling && !agreementOnHold && subscription.onboardingWorkflowVersion !== 1 &&
    !hasActiveStripeSubscription &&
    !subscription.checkoutCancellationRequested && !['canceled','expired','superseded','cancellationpending'].includes(statusKey) &&
    Number(subscription.amountCents || 0) > 0 &&
    subscription.stripeConnectedAccountId &&
    !startingCheckout &&
    !stripeAction
  );
  const canEnableInvoices = Boolean(canManageBilling && !companyMismatch && !agreementOnHold && subscription?.agreementId &&
    subscription?.manualBillingEnabled === false && subscription.onboardingWorkflowVersion !== 1 && !isStripeManagedBilling &&
    !subscription.stripeSubscriptionId && !subscription.checkoutHold && !subscription.checkoutCancellationRequested &&
    !['canceled', 'expired', 'superseded', 'paused'].includes(statusKey));
  const canCreateManualInvoice = Boolean(
    canManageBilling &&
    subscription &&
    !companyMismatch &&
    manualBillingAllowed &&
    !hasActiveStripeSubscription &&
    !editing &&
    !creatingManualInvoice &&
    Number(subscription.amountCents || 0) > 0
  );

  const lineItems = useMemo(
    () => (Array.isArray(subscription?.lineItems) ? subscription.lineItems : []),
    [subscription]
  );
  const hasStripeSubscription = Boolean(subscription?.stripeSubscriptionId);
  const lineItemsMissingStripePrices = lineItems.filter((item) => !item.stripePriceId);
  const subscriptionCompanyId = subscription?.companyId || recentlySelectedCompany || '';
  const canSyncStripe = Boolean(canManageBilling && hasStripeSubscription && !companyMismatch && !stripeAction);
  const canApplyStripePricing = Boolean(canManageBilling && hasStripeSubscription && !subscription?.checkoutCancellationRequested && !['canceled','expired','superseded'].includes(statusKey) && !companyMismatch && !editing && !stripeAction && lineItems.length > 0);
  const canCancelStripe = Boolean(
    canManageBilling && !agreementOnHold &&
    Boolean(subscription) &&
    !companyMismatch &&
    (!subscription?.cancelAtPeriodEnd || subscription?.checkoutCancellationRequested) &&
    !['canceled','expired','superseded'].includes(statusKey) &&
    !stripeAction
  );
  const canResumeStripe = Boolean(
    canManageBilling && !agreementOnHold &&
    hasStripeSubscription &&
    !companyMismatch &&
    subscription?.cancelAtPeriodEnd &&
    !subscription?.checkoutCancellationRequested &&
    !['canceled'].includes(statusKey) &&
    !stripeAction
  );
  const canDeleteSubscription = Boolean(
    canManageBilling &&
    subscription &&
    editing &&
    !companyMismatch &&
    !deleting &&
    canDeleteBillingSubscriptionRecord(subscription)
  );
  const firstServiceLocationId = Array.isArray(subscription?.serviceLocationIds)
    ? subscription.serviceLocationIds.find(Boolean) || ''
    : '';
  const recurringSetupStatus = subscription?.operationsSetupStatus || subscription?.agreementSnapshot?.operationsSetupStatus || 'needsRecurringServiceStop';
  const hasRecurringServiceStop = Boolean(subscription?.recurringServiceStopId || subscription?.agreementSnapshot?.recurringServiceStopId);
  const returnTo = `${location.pathname}${location.search}`;
  const recurringSetupQuery = new URLSearchParams({
    agreementId: subscription?.agreementId || '',
    billingSubscriptionId: subscription?.id || '',
    serviceLocationId: firstServiceLocationId,
    returnTo,
  });
  const recurringSetupUrl = `/company/recurring-service-stops/create/${encodeURIComponent(subscription?.customerId || 'NA')}?${recurringSetupQuery.toString()}`;
  const manualInvoicePreview = useMemo(
    () => (subscription ? getSubscriptionBillingPeriodPreview(subscription) : null),
    [subscription]
  );

  const updateDraft = (field, value) => {
    setDraft((current) => ({ ...current, [field]: value }));
  };

  const startEditing = () => {
    if (!canManageBilling || subscription?.stripeSubscriptionId || subscription?.checkoutHold) return;
    setDraft(createDraft(subscription));
    setEditing(true);
  };

  const cancelEditing = () => {
    setDraft(createDraft(subscription));
    setEditing(false);
  };

  const saveSubscription = async (event) => {
    event.preventDefault();
    if (!subscription || !draft || saving || companyMismatch || !canManageBilling || subscription.stripeSubscriptionId || subscription.checkoutHold) return;

    const amountCents = moneyInputToCents(draft.amount);
    const intervalCount = Math.max(Number(draft.intervalCount || 1), 1);
    const serviceLocationIds = draft.serviceLocationIds
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
    const applicationFeePercent = draft.applicationFeePercent === ''
      ? null
      : Number(draft.applicationFeePercent);
    try { new Intl.DateTimeFormat('en-US',{timeZone:draft.billingTimeZone}).format(new Date()); }
    catch (_) { toast.error(userFacingErrorMessage(_, 'Choose a valid billing timezone, such as America/Los_Angeles.')); return; }
    const manualBillingNextInvoiceAt = dateTimeFromInput(draft.manualBillingNextInvoiceAt,draft.billingTimeZone);

    if (amountCents < 0) {
      toast.error('Amount cannot be negative.');
      return;
    }

    if (applicationFeePercent !== null && (!Number.isFinite(applicationFeePercent) || applicationFeePercent < 0)) {
      toast.error('Application fee percent must be a positive number.');
      return;
    }

    if (draft.manualBillingAutoSendEnabled && !manualBillingNextInvoiceAt) {
      toast.error('Choose when the next recurring invoice should be sent.');
      return;
    }

    setSaving(true);

    try {
      const updatePayload = {
        customerName: draft.customerName.trim(),
        email: draft.email.trim(),
        status: draft.status,
        amountCents,
        billingTimeZone: draft.billingTimeZone,
        currency: draft.currency.trim().toLowerCase() || 'usd',
        interval: draft.interval,
        intervalCount,
        billingFrequency: draft.billingFrequency.trim(),
        billingFrequencyCount: Math.max(Number(draft.billingFrequencyCount || 1), 1),
        serviceCadence: draft.serviceCadence.trim(),
        serviceCadenceCount: Math.max(Number(draft.serviceCadenceCount || 1), 1),
        rateType: draft.rateType.trim(),
        paymentTerms: draft.paymentTerms,
        invoiceDeliveryMethod: draft.invoiceDeliveryMethod,
        nextAction: draft.nextAction.trim() || 'collectPaymentMethod',
        currentPeriodStart: dateFromInput(draft.currentPeriodStart,draft.billingTimeZone),
        currentPeriodEnd: dateFromInput(draft.currentPeriodEnd,draft.billingTimeZone),
        manualBillingAutoSendEnabled: Boolean(draft.manualBillingAutoSendEnabled),
        manualBillingNextInvoiceAt,
        manualBillingNextDueDate: dueDateTimestampForTerms(draft.paymentTerms, manualBillingNextInvoiceAt),
        manualBillingScheduleUpdatedAt: serverTimestamp(),
        cancelAtPeriodEnd: Boolean(draft.cancelAtPeriodEnd),
        customerCanPayImmediately: Boolean(draft.customerCanPayImmediately),
        applicationFeePercent,
        serviceLocationIds,
        updatedAt: serverTimestamp(),
        updatedByUserId: user?.uid || '',
      };

      await updateDoc(doc(db, salesCollectionNames.billingSubscriptions, subscription.id), updatePayload);

      if (subscription.agreementId) {
        await updateDoc(doc(db, salesCollectionNames.agreements, subscription.agreementId), {
          billingFlowStatus: updatePayload.status,
          billingFlowNextAction: updatePayload.nextAction,
          billingFlowUpdatedAt: serverTimestamp(),
          customerCanPayImmediately: updatePayload.customerCanPayImmediately,
          updatedAt: serverTimestamp(),
        });
      }

      toast.success('Billing subscription updated.');
      setEditing(false);
    } catch (saveError) {
      console.error('Unable to update billing subscription', saveError);
      toast.error(userFacingErrorMessage(saveError, saveError.message || 'Failed to update billing subscription.'));
    } finally {
      setSaving(false);
    }
  };

  const startCheckout = async () => {
    if (!canStartCheckout) return;

    setStartingCheckout(true);

    try {
      const startCheckoutCallable = httpsCallable(functions, 'createSalesBillingSubscriptionCheckoutSession');
      const authPayload = await getCallableAuthPayload();
      const result = await startCheckoutCallable({
        ...authPayload,
        billingSubscriptionId: subscription.id,
        agreementId: subscription.agreementId || '',
        companyId: subscription.companyId || recentlySelectedCompany,
        successUrl: `${window.location.origin}/company/sales/subscriptions/${encodeURIComponent(subscription.id)}?stripeCheckout=success`,
        cancelUrl: `${window.location.origin}/company/sales/subscriptions/${encodeURIComponent(subscription.id)}?stripeCheckout=canceled`,
      });

      if (result.data?.url) {
        window.location.href = result.data.url;
        return;
      }

      if (['already_active','processing'].includes(result.data?.status)) {
        toast(result.data?.message || 'Billing setup is being confirmed.');
        return;
      }

      throw new Error(result.data?.message || 'Stripe did not return a Checkout URL.');
    } catch (checkoutError) {
      console.error('Unable to start Stripe Checkout', checkoutError);
      toast.error(userFacingErrorMessage(checkoutError, checkoutError.message || 'Failed to start Stripe Checkout.'));
      setStartingCheckout(false);
    }
  };

  const createManualInvoice = async () => {
    if (!canCreateManualInvoice) return;

    setCreatingManualInvoice(true);

    try {
      const result = await createManualSubscriptionInvoice(db, subscription, {
        companyName: recentlySelectedCompanyName,
        stripeConnectedAccountId,
        userId: user?.uid || '',
      });

      toast.success(result.created ? 'Manual recurring invoice created.' : 'Invoice for this billing period already exists.');
      navigate(`/company/sales/invoices/${result.invoiceId}`);
    } catch (invoiceError) {
      console.error('Unable to create manual recurring invoice', invoiceError);
      toast.error(userFacingErrorMessage(invoiceError, invoiceError.message || 'Failed to create manual invoice.'));
    } finally {
      setCreatingManualInvoice(false);
    }
  };

  const runStripeAction = async ({ callableName, payload = {}, successMessage }) => {
    if (!subscription || !subscriptionCompanyId || stripeAction || companyMismatch) return;

    setStripeAction(callableName);

    try {
      const callable = httpsCallable(functions, callableName);
      const result = await callable({
        billingSubscriptionId: subscription.id,
        companyId: subscriptionCompanyId,
        ...payload,
      });

      toast.success(successMessage || result.data?.message || 'Stripe subscription updated.');
    } catch (actionError) {
      console.error(`Unable to run Stripe action ${callableName}`, actionError);
      toast.error(userFacingErrorMessage(actionError, actionError.message || 'Unable to update Stripe subscription.'));
    } finally {
      setStripeAction('');
    }
  };

  const syncStripeSubscription = () => runStripeAction({
    callableName: 'syncSalesBillingSubscriptionFromStripe',
    successMessage: 'Stripe subscription synced.',
  });

  const cancelStripeSubscription = () => runStripeAction({
    callableName: 'cancelSalesBillingSubscription',
    payload: { cancelAtPeriodEnd: true },
    successMessage: hasStripeSubscription && !subscription?.checkoutCancellationRequested ? 'Stripe subscription will cancel at period end.' : 'Billing setup canceled.',
  });

  const resumeStripeSubscription = () => runStripeAction({
    callableName: 'resumeSalesBillingSubscription',
    successMessage: 'Stripe subscription resumed.',
  });

  const enableRecurringInvoices = async () => {
    setStripeAction('enableInvoices');
    try {
      const command = httpsCallable(functions, 'manageAcceptedAgreementBilling');
      await command({ ...(await getCallableAuthPayload()), action: 'enableInvoices',
        companyId: subscription.companyId, agreementId: subscription.agreementId });
      toast.success('Recurring invoices enabled.');
    } catch (error) {
      toast.error(userFacingErrorMessage(error, 'Unable to enable recurring invoices.'));
    } finally {
      setStripeAction('');
    }
  };

  const applyPricingToStripe = () => runStripeAction({
    callableName: 'updateSalesBillingSubscriptionStripeItems',
    payload: { prorationBehavior: 'none' },
    successMessage: 'Stripe subscription pricing updated.',
  });

  const deleteBillingSubscription = async () => {
    if (!subscription || deleteConfirmation.trim().toUpperCase() !== 'DELETE' || deleting) return;

    if (!canDeleteBillingSubscriptionRecord(subscription)) {
      toast.error('Cancel the active Stripe billing subscription before deleting this billing record.');
      return;
    }

    setDeleting(true);

    try {
      const deleteBatch = writeBatch(db);
      deleteBatch.delete(doc(db, salesCollectionNames.billingSubscriptions, subscription.id));
      if (subscription.agreementId) {
        const agreementRef = doc(db, salesCollectionNames.agreements, subscription.agreementId);
        const agreementSnap = await getDoc(agreementRef);
        if (agreementSnap.exists()) {
          deleteBatch.update(agreementRef, {
            billingSubscriptionId: '',
            billingFlowStatus: 'notStarted',
            billingFlowNextAction: 'createBillingSubscription',
            billingFlowUpdatedAt: serverTimestamp(),
            autopayStatus: 'unavailable',
            customerCanPayImmediately: false,
            updatedAt: serverTimestamp(),
          });
        }
      }
      await deleteBatch.commit();

      toast.success('Billing subscription deleted.');
      navigate('/company/sales/subscriptions');
    } catch (deleteError) {
      console.error('Unable to delete billing subscription', deleteError);
      toast.error(userFacingErrorMessage(deleteError, deleteError.message || 'Failed to delete billing subscription.'));
    } finally {
      setDeleting(false);
    }
  };

  if (loading) {
    return <div className="min-h-screen bg-slate-50 p-6 text-sm text-slate-500">Loading billing subscription...</div>;
  }

  return (
    <div className="min-h-screen bg-slate-50 px-3 py-5 text-slate-900 sm:px-4 lg:px-5">
      <div className="w-full space-y-6">
        <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <Link to="/company/sales/subscriptions" className="inline-flex items-center gap-2 text-sm font-semibold text-slate-600 hover:text-slate-900">
                <FaArrowLeft className="text-xs" />
                Billing Subscriptions
              </Link>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <span className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-semibold text-slate-600">
                  {recentlySelectedCompanyName || subscription?.companyName || 'Selected company'}
                </span>
                {subscription?.status && <StatusBadge status={subscription.stripeStatus || subscription.status} />}
              </div>
              <h1 className="mt-3 text-3xl font-bold text-slate-950">
                {subscription?.customerId ? (
                  <Link
                    to={`/company/customers/details/${subscription.customerId}`}
                    className="text-blue-700 hover:text-blue-900"
                  >
                    {subscription?.customerName || 'Billing Subscription'}
                  </Link>
                ) : (
                  subscription?.customerName || 'Billing Subscription'
                )}
              </h1>
            </div>

            <div className="flex flex-wrap gap-2">
              {!companyMismatch && <ChemicalBillingLink />}
              {!companyMismatch && canManageBilling && subscription?.variableAutopayAuthorization?.id &&
                <VariableAutopayAuthorization authorization={subscription.variableAutopayAuthorization} subscriptionId={billingSubscriptionId} companyId={subscriptionCompanyId} />}
              {subscription?.agreementId && (
                <Link
                  to={`/company/sales/agreements/${subscription.agreementId}`}
                  className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
                >
                  <FaFileContract className="text-xs" />
                  Agreement
                </Link>
              )}
              <button
                type="button"
                onClick={startCheckout}
                disabled={!canStartCheckout}
                className="inline-flex items-center gap-2 rounded-md bg-slate-950 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <FaCreditCard className="text-xs" />
                {startingCheckout ? 'Opening Stripe...' : hasActiveStripeSubscription ? 'Stripe Active' : 'Start Checkout'}
              </button>
              <button
                type="button"
                onClick={createManualInvoice}
                disabled={!canCreateManualInvoice}
                className="inline-flex items-center gap-2 rounded-md border border-blue-200 bg-blue-50 px-4 py-2 text-sm font-semibold text-blue-700 shadow-sm transition hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <FaFileInvoiceDollar className="text-xs" />
                {creatingManualInvoice ? 'Creating...' : 'Create Manual Invoice'}
              </button>
              {!editing ? (
                <button
                  type="button"
                  onClick={startEditing}
                  disabled={!subscription || companyMismatch || !canManageBilling || Boolean(subscription.stripeSubscriptionId || subscription.checkoutHold)}
                  className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <FaEdit className="text-xs" />
                  Edit
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmingDelete(true);
                      setDeleteConfirmation('');
                    }}
                    disabled={!canDeleteSubscription}
                    title={canDeleteSubscription ? 'Delete billing subscription' : 'Cancel active Stripe billing before deleting'}
                    className="inline-flex items-center gap-2 rounded-md border border-rose-200 bg-rose-50 px-4 py-2 text-sm font-semibold text-rose-700 transition hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <FaTrash className="text-xs" />
                    Delete
                  </button>
                  <button
                    type="button"
                    onClick={cancelEditing}
                    className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
                  >
                    <FaTimes className="text-xs" />
                    Cancel
                  </button>
                </>
              )}
            </div>
          </div>
        </section>

        {error && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">
            {error}
          </div>
        )}

        {companyMismatch && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
            This billing subscription belongs to another company. Select the matching company before editing.
          </div>
        )}

        {statusKey === 'pastdue' && !companyMismatch && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
            Stripe marked this subscription as past due. The next action is to collect or update the customer payment method before billing can continue normally.
          </div>
        )}

        {hasActiveStripeSubscription && editing && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
            This subscription is active in Stripe. These edits update DripDrop billing records only; they do not change the Stripe subscription amount, price, or schedule yet.
          </div>
        )}

        {subscription && !companyMismatch && (
          <div className={`rounded-lg border p-4 text-sm ${isStripeManagedBilling ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-blue-200 bg-blue-50 text-blue-800'}`}>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
              <div className="mt-0.5">
                {isStripeManagedBilling ? <FaCreditCard className="text-base" /> : <FaFileInvoiceDollar className="text-base" />}
              </div>
              <div>
                <p className="font-bold">{billingWorkflowLabel}</p>
                <p className="mt-1 leading-6">
                  {isStripeManagedBilling
                    ? 'Stripe is the billing source for this recurring agreement. DripDrop records invoices, payments, and receipt links from Stripe events, while manual recurring invoices stay disabled.'
                    : 'Manual recurring invoices are the default for this agreement until the customer completes automatic payment setup.'}
                </p>
              </div>
            </div>
          </div>
        )}

        {subscription && !companyMismatch && (
          <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
            <main className="space-y-6">
              <form onSubmit={saveSubscription} className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
                <div className="flex items-center justify-between gap-3">
                  <h2 className="text-lg font-bold text-slate-950">Billing Setup</h2>
                  {editing && (
                    <button
                      type="submit"
                      disabled={saving}
                      className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <FaSave className="text-xs" />
                      {saving ? 'Saving...' : 'Save Changes'}
                    </button>
                  )}
                </div>

                {editing ? (
                  <div className="mt-5 grid gap-4 md:grid-cols-2">
                    <TextInput label="Customer Name" value={draft.customerName} onChange={(value) => updateDraft('customerName', value)} />
                    <TextInput label="Billing Email" value={draft.email} onChange={(value) => updateDraft('email', value)} type="email" />
                    <TextInput label="Amount" value={draft.amount} onChange={(value) => updateDraft('amount', value)} type="number" min="0" step="0.01" />
                    <TextInput label="Currency" value={draft.currency} onChange={(value) => updateDraft('currency', value)} />
                    <SelectInput
                      label="Status"
                      value={draft.status}
                      onChange={(value) => updateDraft('status', value)}
                      options={Object.values(SalesBillingSubscriptionStatus)}
                    />
                    <SelectInput
                      label="Interval"
                      value={draft.interval}
                      onChange={(value) => updateDraft('interval', value)}
                      options={['day', 'week', 'month', 'year']}
                    />
                    <TextInput label="Interval Count" value={draft.intervalCount} onChange={(value) => updateDraft('intervalCount', value)} type="number" min="1" step="1" />
                    <TextInput label="Billing Frequency" value={draft.billingFrequency} onChange={(value) => updateDraft('billingFrequency', value)} />
                    <TextInput label="Billing Count" value={draft.billingFrequencyCount} onChange={(value) => updateDraft('billingFrequencyCount', value)} type="number" min="1" step="1" />
                    <TextInput label="Service Cadence" value={draft.serviceCadence} onChange={(value) => updateDraft('serviceCadence', value)} />
                    <TextInput label="Service Count" value={draft.serviceCadenceCount} onChange={(value) => updateDraft('serviceCadenceCount', value)} type="number" min="1" step="1" />
                    <TextInput label="Rate Type" value={draft.rateType} onChange={(value) => updateDraft('rateType', value)} />
                    <SelectInput
                      label="Payment Terms"
                      value={draft.paymentTerms}
                      onChange={(value) => updateDraft('paymentTerms', value)}
                      options={['dueOnReceipt', 'net7', 'net14', 'net15', 'net30', 'manual']}
                    />
                    <SelectInput
                      label="Invoice Delivery"
                      value={draft.invoiceDeliveryMethod}
                      onChange={(value) => updateDraft('invoiceDeliveryMethod', value)}
                      options={Object.values(SalesInvoiceDeliveryMethod)}
                    />
                    <TextInput label="Next Action" value={draft.nextAction} onChange={(value) => updateDraft('nextAction', value)} />
                    <TextInput label="Current Period Start" value={draft.currentPeriodStart} onChange={(value) => updateDraft('currentPeriodStart', value)} type="date" />
                    <TextInput label="Current Period End" value={draft.currentPeriodEnd} onChange={(value) => updateDraft('currentPeriodEnd', value)} type="date" />
                    <TextInput label="Billing Timezone" value={draft.billingTimeZone} onChange={(value) => updateDraft('billingTimeZone', value)} />
                    <p className="text-sm text-slate-500 md:col-span-2">Send times use this billing timezone. Scheduled invoices run within 15 minutes of the chosen time.</p>
                    <TextInput label="Next Invoice Send" value={draft.manualBillingNextInvoiceAt} onChange={(value) => updateDraft('manualBillingNextInvoiceAt', value)} type="datetime-local" />
                    <TextInput label="Application Fee Percent" value={draft.applicationFeePercent} onChange={(value) => updateDraft('applicationFeePercent', value)} type="number" min="0" step="0.01" />
                    <label className="space-y-1.5 md:col-span-2">
                      <span className="text-sm font-semibold text-slate-700">Service Locations</span>
                      <input
                        value={draft.serviceLocationIds}
                        onChange={(event) => updateDraft('serviceLocationIds', event.target.value)}
                        className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                        placeholder="Comma separated location references"
                      />
                    </label>
                    <label className="flex items-center gap-2 rounded-md border border-slate-200 bg-slate-50 p-3 text-sm font-semibold text-slate-700">
                      <input
                        type="checkbox"
                        checked={draft.manualBillingAutoSendEnabled}
                        onChange={(event) => updateDraft('manualBillingAutoSendEnabled', event.target.checked)}
                      />
                      Email invoices automatically after they are created
                    </label>
                    <label className="flex items-center gap-2 rounded-md border border-slate-200 bg-slate-50 p-3 text-sm font-semibold text-slate-700">
                      <input
                        type="checkbox"
                        checked={draft.customerCanPayImmediately}
                        onChange={(event) => updateDraft('customerCanPayImmediately', event.target.checked)}
                      />
                      Customer can pay immediately
                    </label>
                    <label className="flex items-center gap-2 rounded-md border border-slate-200 bg-slate-50 p-3 text-sm font-semibold text-slate-700">
                      <input
                        type="checkbox"
                        checked={draft.cancelAtPeriodEnd}
                        onChange={(event) => updateDraft('cancelAtPeriodEnd', event.target.checked)}
                      />
                      Cancel at period end
                    </label>
                  </div>
                ) : (
                  <dl className="mt-5 grid gap-5 md:grid-cols-2">
                    <Field label="Billing Workflow" value={billingWorkflowLabel} />
                    <Field label="Autopay Status" value={labelize(subscription.autopayStatus)} />
                    <Field label="Manual Invoicing" value={manualBillingAllowed ? 'Enabled' : 'Disabled'} />
                    <Field label="Receipts" value={receiptWorkflowLabel} />
                    <Field label="Amount" value={formatCurrency(subscription.amountCents)} />
                    <Field label="Billing Frequency" value={formatBillingFrequency(subscription) || `Every ${subscription.intervalCount > 1 ? `${subscription.intervalCount} ` : ''}${subscription.interval || 'month'}`} />
                    <Field label="Service Frequency" value={formatServiceFrequency(subscription)} />
                    <Field label="Payment Terms" value={labelize(subscription.paymentTerms)} />
                    <Field label="Invoice Delivery" value={labelize(subscription.invoiceDeliveryMethod)} />
                    <Field label="Next Action" value={labelize(subscription.nextAction)} />
                    <Field label="Next Invoice Sends" value={formatDateTime(manualInvoicePreview?.invoiceSendAt || subscription.manualBillingNextInvoiceAt)} />
                    <Field label="Next Invoice Due" value={formatDate(subscription.manualBillingNextDueDate || manualInvoicePreview?.dueDate)} />
                    <Field label="Customer Can Pay" value={subscription.customerCanPayImmediately ? 'Ready' : 'No'} />
                    <Field label="Current Period" value={`${formatDate(subscription.currentPeriodStart)} - ${formatDate(subscription.currentPeriodEnd)}`} />
                    <Field label="Cancel At Period End" value={subscription.cancelAtPeriodEnd ? 'Yes' : 'No'} />
                    <Field label="Scheduled Billing End" value={formatDate(subscription.stripeCancelAt || subscription.billingEndAt)} />
                  </dl>
                )}
              </form>

              <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
                <h2 className="text-lg font-bold text-slate-950">Services & Products</h2>
                <div className="mt-4">
                  <LineItemSectionTables
                    lineItems={lineItems}
                    formatCurrency={formatCurrency}
                    emptyMessage="No services or products saved."
                    includeStripePrice
                  />
                </div>
              </section>
            </main>

            <aside className="space-y-6">
              <CustomerBillingNotesPanel
                companyId={subscription.companyId || recentlySelectedCompany}
                customerId={subscription.customerId}
                customerName={subscription.customerName}
              />

              <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
                <h2 className="text-lg font-bold text-slate-950">Manual Billing</h2>
                <dl className="mt-4 space-y-4">
                  <Field label="Manual Status" value={labelize(subscription.manualBillingStatus || (manualBillingAllowed ? 'readyToInvoice' : 'disabled'))} />
                  <Field label="Reason" value={labelize(subscription.manualBillingReason || (manualBillingAllowed ? 'manualUntilAutopay' : 'automaticBilling'))} />
                  <Field label="Auto Send" value={subscription.manualBillingAutoSendEnabled ? 'Enabled' : 'Disabled'} />
                  <Field label="Next Invoice Sends" value={formatDateTime(manualInvoicePreview?.invoiceSendAt || subscription.manualBillingNextInvoiceAt)} />
                  <Field label="Next Invoice Due" value={formatDate(subscription.manualBillingNextDueDate || manualInvoicePreview?.dueDate)} />
                  <Field label="Next Invoice Period" value={manualInvoicePreview ? `${formatDate(manualInvoicePreview.periodStart)} - ${formatDate(manualInvoicePreview.periodEnd)}` : 'Not set'} />
                  <Field label="Invoice Number" value={manualInvoicePreview?.invoiceNumber} />
                  <Field label="Last Manual Invoice">
                    {subscription.manualBillingLastInvoiceId ? (
                      <Link to={`/company/sales/invoices/${subscription.manualBillingLastInvoiceId}`} className="text-blue-700 hover:text-blue-900">
                        {subscription.manualBillingLastInvoiceNumber || 'Open invoice'}
                      </Link>
                    ) : 'Not created'}
                  </Field>
                  <Field label="Last Generated" value={formatDate(subscription.manualBillingLastInvoiceAt)} />
                  <Field label="Last Auto Run" value={formatDateTime(subscription.manualBillingLastAutoRunAt)} />
                </dl>
                <button
                  type="button"
                  onClick={createManualInvoice}
                  disabled={!canCreateManualInvoice}
                  className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <FaFileInvoiceDollar className="text-xs" />
                  {creatingManualInvoice ? 'Creating...' : 'Create Invoice For Period'}
                </button>
                {canEnableInvoices && (
                  <button type="button" onClick={enableRecurringInvoices} disabled={Boolean(stripeAction)}
                    className="mt-3 w-full rounded-md border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 disabled:opacity-50">
                    Enable Recurring Invoices
                  </button>
                )}
                {manualBillingAllowed ? (
                  <p className="mt-3 text-xs leading-5 text-slate-500">
                    Use manual invoices for each recurring period until the customer completes automatic payment setup.
                  </p>
                ) : (
                  <p className="mt-3 text-xs leading-5 text-slate-500">
                    {agreementOnHold ? 'Recurring billing is held by the service agreement.' : 'Recurring invoices are unavailable for the current billing setup.'}
                  </p>
                )}
              </section>

              <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
                <h2 className="text-lg font-bold text-slate-950">Stripe</h2>
                <dl className="mt-4 space-y-4">
                  <Field label="Connected Account" value={displayReferenceValue(subscription.stripeConnectedAccountId, "Connected Account")} />
                  <Field label="Stripe Customer" value={displayReferenceValue(subscription.stripeCustomerId, "Stripe Customer")} />
                  <Field label="Stripe Subscription" value={displayReferenceValue(subscription.stripeSubscriptionId, "Stripe Subscription")} />
                  <Field label="Stripe Status" value={subscription.stripeStatus || 'Not synced'} />
                  <Field label="Checkout Status" value={labelize(subscription.checkoutStatus)} />
                </dl>
                <div className="mt-4 grid gap-2">
                  <button
                    type="button"
                    onClick={syncStripeSubscription}
                    disabled={!canSyncStripe}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <FaSyncAlt className="text-xs" />
                    {stripeAction === 'syncSalesBillingSubscriptionFromStripe' ? 'Syncing...' : 'Sync Stripe'}
                  </button>
                  <button
                    type="button"
                    onClick={applyPricingToStripe}
                    disabled={!canApplyStripePricing}
                    className="inline-flex w-full items-center justify-center gap-2 rounded-md border border-blue-200 bg-blue-50 px-4 py-2 text-sm font-semibold text-blue-700 transition hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <FaUpload className="text-xs" />
                    {stripeAction === 'updateSalesBillingSubscriptionStripeItems' ? 'Updating...' : 'Apply Items To Stripe'}
                  </button>
                  {canResumeStripe ? (
                    <button
                      type="button"
                      onClick={resumeStripeSubscription}
                      disabled={!canResumeStripe}
                      className="inline-flex w-full items-center justify-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm font-semibold text-emerald-700 transition hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <FaUndo className="text-xs" />
                      {stripeAction === 'resumeSalesBillingSubscription' ? 'Resuming...' : 'Resume Stripe Billing'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={cancelStripeSubscription}
                      disabled={!canCancelStripe}
                      className="inline-flex w-full items-center justify-center gap-2 rounded-md border border-rose-200 bg-rose-50 px-4 py-2 text-sm font-semibold text-rose-700 transition hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <FaBan className="text-xs" />
                      {stripeAction === 'cancelSalesBillingSubscription' ? 'Canceling...' : subscription.checkoutCancellationRequested && subscription.checkoutCancellationStatus!=='complete' ? 'Finish cancellation' : hasStripeSubscription ? 'Cancel At Period End' : 'Cancel billing setup'}
                    </button>
                  )}
                </div>
                {lineItemsMissingStripePrices.length > 0 && hasStripeSubscription && (
                  <div className="mt-4 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs font-medium text-amber-800">
                    {lineItemsMissingStripePrices.length} line item{lineItemsMissingStripePrices.length === 1 ? '' : 's'} will get connected-account Stripe prices when you apply items to Stripe.
                  </div>
                )}
                {subscription.checkoutUrl && !isStripeManagedBilling && (
                  <a
                    href={subscription.checkoutUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-md border border-blue-200 bg-blue-50 px-4 py-2 text-sm font-semibold text-blue-700 transition hover:bg-blue-100"
                  >
                    Existing Checkout Link
                    <FaExternalLinkAlt className="text-xs" />
                  </a>
                )}
              </section>

              <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
                <h2 className="text-lg font-bold text-slate-950">Operations Setup</h2>
                <dl className="mt-4 space-y-4">
                  <Field label="Setup Status" value={labelize(recurringSetupStatus)} />
                  <Field label="Recurring Stop" value={displayReferenceValue(subscription.recurringServiceStopId || 'Not created', "Recurring Stop")} />
                  <Field label="Service Location" value={firstServiceLocationId ? "Location linked" : "Not linked"} />
                </dl>
                {!hasRecurringServiceStop && (
                  <Link
                    to={recurringSetupUrl}
                    className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-md bg-slate-950 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-slate-800"
                  >
                    <FaRoute className="text-xs" />
                    Create Recurring Stop
                  </Link>
                )}
              </section>

              <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
                <h2 className="text-lg font-bold text-slate-950">Source</h2>
                <dl className="mt-4 space-y-4">
                  <Field label="Agreement">
                    {subscription.agreementId ? (
                      <Link to={`/company/sales/agreements/${subscription.agreementId}`} className="text-blue-700 hover:text-blue-900">
                        Open Service Agreement
                      </Link>
                    ) : 'Not linked'}
                  </Field>
                  <Field label="Billing Profile" value={subscription.billingProfileId ? 'Billing profile linked' : 'Not linked'} />
                  <Field label="Customer" value={displayReferenceValue(subscription.customerName || (subscription.customerId ? 'Customer' : ''), "Customer")} />
                  <Field label="Service Locations" value={(subscription.serviceLocationIds || []).length ? `${subscription.serviceLocationIds.length} linked` : 'Not linked'} />
                </dl>
              </section>

              <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
                <h2 className="text-lg font-bold text-slate-950">Audit</h2>
                <dl className="mt-4 space-y-4">
                  <Field label="Created" value={formatDate(subscription.createdAt)} />
                  <Field label="Updated" value={formatDate(subscription.updatedAt)} />
                  <Field label="Latest Invoice" value={displayReferenceValue(subscription.stripeLatestInvoiceId, "Latest Invoice")} />
                  <Field label="Default Payment Method" value={displayReferenceValue(subscription.stripeDefaultPaymentMethodId, "Default Payment Method")} />
                </dl>
              </section>
            </aside>
          </div>
        )}
      </div>

      {confirmingDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-lg bg-white p-5 shadow-2xl">
            <h2 className="text-xl font-bold text-slate-950">Delete Billing Subscription</h2>
            <p className="mt-2 text-sm text-slate-600">
              This permanently removes the billing subscription record and clears the linked service agreement billing reference.
              Active Stripe subscriptions must be canceled before deleting.
            </p>
            <label className="mt-4 block text-sm font-semibold text-slate-700" htmlFor="deleteBillingSubscriptionConfirmation">
              Type DELETE to confirm
            </label>
            <input
              id="deleteBillingSubscriptionConfirmation"
              value={deleteConfirmation}
              onChange={(event) => setDeleteConfirmation(event.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-rose-500 focus:outline-none focus:ring-2 focus:ring-rose-100"
            />
            <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={() => {
                  setConfirmingDelete(false);
                  setDeleteConfirmation('');
                }}
                disabled={deleting}
                className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={deleteBillingSubscription}
                disabled={deleteConfirmation.trim().toUpperCase() !== 'DELETE' || deleting}
                className="rounded-md bg-rose-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-rose-700 disabled:cursor-not-allowed disabled:bg-rose-300"
              >
                {deleting ? 'Deleting...' : 'Delete Billing Subscription'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default SalesBillingSubscriptionDetail;
