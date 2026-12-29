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
  FaBan,
  FaCalendarAlt,
  FaCreditCard,
  FaEdit,
  FaExternalLinkAlt,
  FaFileInvoiceDollar,
  FaFileContract,
  FaRoute,
  FaSave,
  FaSlidersH,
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
import { subscriptionBilling } from '../../../utils/sales/subscriptionBilling';
import CustomerBillingNotesPanel from './components/CustomerBillingNotesPanel';
import LineItemSectionTables from '../../../components/billing/LineItemSectionTables';
import WorkspaceHeader from '../../../components/workspace/WorkspaceHeader';
import WorkspaceSectionHeader from '../../../components/workspace/WorkspaceSectionHeader';
import { workspaceButtonClass } from '../../../components/workspace/workspaceStyles';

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

const formatDateTime = (value, timeZone) => {
  const millis = toMillis(value);
  if (!millis) return 'Not set';
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    ...(timeZone && { timeZone, timeZoneName: 'short' }),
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

const invoiceEmailModes = {
  blocked: { label: 'Blocked', tone: 'amber' },
  test: { label: 'Test inbox', tone: 'blue', detail: 'Invoice emails go to the test inbox.' },
  customer: { label: 'Customer email', tone: 'emerald' },
  checking: { label: 'Checking…', tone: 'slate' },
  unavailable: { label: 'Unavailable', tone: 'slate', detail: 'Could not check the company email settings.' },
};

function InvoiceEmailDeliveryStatus({ companyId, billingEmail }) {
  const { featureFlags } = useContext(Context);
  const realEmailsEnabled = featureFlags?.feature_flag_012?.enabled;
  const hasBillingEmail = typeof billingEmail === 'string' && Boolean(billingEmail.trim());
  const [delivery, setDelivery] = useState(null);

  useEffect(() => {
    if (!companyId || !hasBillingEmail) return undefined;
    let current = true;
    setDelivery(null);
    const getEmailStatus = httpsCallable(functions, 'getServiceAgreementEmailStatus');
    getEmailStatus({ companyId }).then(({ data }) => {
      if (current) setDelivery(data);
    }).catch(() => {
      if (current) setDelivery({ deliveryMode: 'unavailable' });
    });
    return () => { current = false; };
  }, [companyId, hasBillingEmail, realEmailsEnabled]);

  const mode = !hasBillingEmail ? 'blocked' : delivery ? delivery.deliveryMode : 'checking';
  const { label, tone, detail } = invoiceEmailModes[mode] || invoiceEmailModes.unavailable;
  const message = !hasBillingEmail ? 'Add a billing email to this subscription.' : delivery?.blockedReason || detail;
  return (
    <div role="status" className="mt-4 border-t border-slate-200 pt-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold text-slate-900">Invoice email delivery</span>
        <span className={`workspace-status workspace-status-${tone}`}>{label}</span>
      </div>
      {message && <p className="mt-1.5 text-sm text-slate-600">{message}</p>}
    </div>
  );
}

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

const StatusBadge = ({ status, label }) => {
  const key = normalizeStatus(status);
  const tone = statusTone[key] || statusTone.notstarted;

  return (
    <span className={`inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-semibold ${tone}`}>
      {label || labelize(status)}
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
  manualBillingAutoSendChanged: false,
  manualBillingNextInvoiceAt: toInputDateTime(subscription?.manualBillingNextInvoiceAt || subscription?.manualBillingNextPeriodStart || subscription?.currentPeriodStart,subscription?.billingTimeZone||'UTC'),
  manualBillingNextInvoiceAtChanged: false,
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
  const { status, statusLabel, workflow, stripeManaged, autopay, agreementOnHold, manualBillingAllowed, autoSend } =
    subscriptionBilling(subscription || undefined);
  const statusKey = normalizeStatus(status);
  const canEditSubscription = Boolean(canManageBilling && subscription && !companyMismatch && !autopay &&
    !subscription.checkoutHold && subscription.onboardingWorkflowVersion !== 1);
  const receiptWorkflowLabel = subscription?.receiptsEnabled === false
    ? 'Receipts disabled'
    : labelize(subscription?.receiptDeliveryMethod || subscription?.invoiceDeliveryMethod || SalesInvoiceDeliveryMethod.email);
  const canStartCheckout = Boolean(
    canManageBilling &&
    subscription &&
    !companyMismatch &&
    !autopay && !agreementOnHold && subscription.onboardingWorkflowVersion !== 1 &&
    !subscription.checkoutCancellationRequested && !['canceled','expired','superseded','cancellationpending'].includes(statusKey) &&
    Number(subscription.amountCents || 0) > 0 &&
    subscription.stripeConnectedAccountId &&
    !startingCheckout &&
    !stripeAction
  );
  const canEnableInvoices = Boolean(canManageBilling && !companyMismatch && !agreementOnHold && subscription?.agreementId &&
    subscription?.manualBillingEnabled !== true && subscription.onboardingWorkflowVersion !== 1 && !autopay &&
    subscription.billingCollectionMethod !== 'externalBilling' &&
    !subscription.stripeSubscriptionId && !subscription.checkoutHold && !subscription.checkoutCancellationRequested &&
    !['canceled', 'expired', 'superseded', 'paused'].includes(statusKey));
  const canCreateManualInvoice = Boolean(
    canManageBilling &&
    subscription &&
    !companyMismatch &&
    manualBillingAllowed &&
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
    () => (subscription && (subscription.manualBillingNextInvoiceAt || subscription.manualBillingNextPeriodStart || subscription.currentPeriodStart)
      ? getSubscriptionBillingPeriodPreview(subscription) : null),
    [subscription]
  );

  const updateDraft = (field, value) => {
    setDraft((current) => ({ ...current, [field]: value }));
  };

  const startEditing = () => {
    if (!canEditSubscription) return;
    setDraft(createDraft(subscription));
    setEditing(true);
  };

  const cancelEditing = () => {
    setDraft(createDraft(subscription));
    setEditing(false);
  };

  const saveSubscription = async (event) => {
    event.preventDefault();
    if (!canEditSubscription || !draft || saving) return;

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
    const invoiceDateChanged = draft.manualBillingNextInvoiceAtChanged || draft.billingTimeZone !== (subscription.billingTimeZone || 'UTC');
    const manualBillingNextInvoiceAt = invoiceDateChanged
      ? dateTimeFromInput(draft.manualBillingNextInvoiceAt, draft.billingTimeZone)
      : subscription.manualBillingNextInvoiceAt || subscription.manualBillingNextPeriodStart || subscription.currentPeriodStart;

    if (amountCents < 0) {
      toast.error('Amount cannot be negative.');
      return;
    }

    if (applicationFeePercent !== null && (!Number.isFinite(applicationFeePercent) || applicationFeePercent < 0)) {
      toast.error('Application fee percent must be a positive number.');
      return;
    }

    const autoSendEnabled = draft.manualBillingAutoSendChanged ? draft.manualBillingAutoSendEnabled : subscription.manualBillingAutoSendEnabled === true;
    if (autoSendEnabled && !manualBillingNextInvoiceAt) {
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
        ...(draft.manualBillingAutoSendChanged && {
          manualBillingAutoSendEnabled: autoSendEnabled,
          manualBillingScheduleUpdatedAt: serverTimestamp(),
        }),
        ...(invoiceDateChanged && { manualBillingNextInvoiceAt }),
        ...((invoiceDateChanged || draft.paymentTerms !== (subscription.paymentTerms || 'dueOnReceipt')) && {
          manualBillingNextDueDate: dueDateTimestampForTerms(draft.paymentTerms, manualBillingNextInvoiceAt),
        }),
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
    <div className="workspace-screen min-h-screen bg-slate-50 px-2 py-4 text-slate-900 sm:px-3 sm:py-6 lg:px-4">
      <div className="w-full space-y-4 sm:space-y-6">
        <WorkspaceHeader
          title={subscription?.customerName || 'Billing Subscription'}
          eyebrow="Billing subscription"
          backLink={{ to: '/company/sales/subscriptions', label: 'Back to Billing Subscriptions' }}
          meta={subscription && !companyMismatch && (
            <>
              {status && <StatusBadge status={status} label={statusLabel} />}
              {(recentlySelectedCompanyName || subscription.companyName) && (
                <span className="workspace-header-badge">{recentlySelectedCompanyName || subscription.companyName}</span>
              )}
            </>
          )}
          actions={subscription && !companyMismatch && (
            <div className="flex w-full flex-wrap items-start justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                {subscription.agreementId && (
                  <Link to={`/company/sales/agreements/${subscription.agreementId}`} className={workspaceButtonClass({ tone: 'slate' })}>
                    <FaFileContract aria-hidden="true" />
                    Service Agreement
                  </Link>
                )}
                <ChemicalBillingLink />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {canManageBilling && !editing && !autopay && subscription.onboardingWorkflowVersion !== 1 &&
                  (subscription.stripeConnectedAccountId || subscription.checkoutHold || subscription.checkoutCancellationRequested) && (
                    <button type="button" onClick={startCheckout} disabled={!canStartCheckout}
                      className={workspaceButtonClass({ tone: 'slate' })}>
                      <FaCreditCard aria-hidden="true" />
                      {startingCheckout ? 'Opening Stripe…' : 'Start Checkout'}
                    </button>
                  )}
                {canManageBilling && !editing && manualBillingAllowed && (
                  <button type="button" onClick={createManualInvoice} disabled={!canCreateManualInvoice}
                    className={workspaceButtonClass({ tone: 'emerald' })}>
                    <FaFileInvoiceDollar aria-hidden="true" />
                    {creatingManualInvoice ? 'Creating…' : 'Create Invoice'}
                  </button>
                )}
                {canEditSubscription && !editing && (
                  <button type="button" onClick={startEditing} className={workspaceButtonClass()}>
                    <FaEdit aria-hidden="true" />
                    Edit
                  </button>
                )}
                {editing && (
                  <>
                    {canDeleteSubscription && (
                      <button type="button" onClick={() => {
                        setConfirmingDelete(true);
                        setDeleteConfirmation('');
                      }} className={workspaceButtonClass({ tone: 'rose' })}>
                        <FaTrash aria-hidden="true" />
                        Delete
                      </button>
                    )}
                    <button type="button" onClick={cancelEditing} className={workspaceButtonClass({ tone: 'slate' })}>
                      <FaTimes aria-hidden="true" />
                      Cancel
                    </button>
                  </>
                )}
              </div>
            </div>
          )}
        />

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

        {stripeManaged && statusKey === 'pastdue' && !companyMismatch && (
          <div role="status" className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
            Stripe marked this subscription as past due. Update the customer’s payment method to resume billing.
          </div>
        )}

        {subscription && !companyMismatch && (
          <div className="grid items-start gap-4 sm:gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(16rem,29%)]">
            <div className="min-w-0 space-y-4 sm:space-y-6">
              <form onSubmit={saveSubscription} className="rounded-lg border border-slate-200 bg-white shadow-sm">
                <WorkspaceSectionHeader
                  title="Billing Setup"
                  icon={FaSlidersH}
                  actions={editing && (
                    <button type="submit" disabled={saving || !canEditSubscription} className={workspaceButtonClass()}>
                      <FaSave aria-hidden="true" />
                      {saving ? 'Saving…' : 'Save Changes'}
                    </button>
                  )}
                />

                {editing ? (
                  <div className="grid gap-4 p-4 sm:grid-cols-2 sm:p-5">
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
                    <p className="text-sm text-slate-500 sm:col-span-2">Send times use this billing timezone. Scheduled invoices run within 15 minutes of the chosen time.</p>
                    <TextInput label="Next Invoice Send" value={draft.manualBillingNextInvoiceAt}
                      onChange={value => setDraft(current => ({
                        ...current, manualBillingNextInvoiceAt: value, manualBillingNextInvoiceAtChanged: true,
                      }))}
                      type="datetime-local" />
                    <TextInput label="Application Fee Percent" value={draft.applicationFeePercent} onChange={(value) => updateDraft('applicationFeePercent', value)} type="number" min="0" step="0.01" />
                    <label className="space-y-1.5 sm:col-span-2">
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
                        onChange={(event) => {
                          const checked = event.target.checked;
                          setDraft(current => ({ ...current, manualBillingAutoSendEnabled: checked, manualBillingAutoSendChanged: true }));
                        }}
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
                  <div className="space-y-5 p-4 sm:p-5">
                    <dl className="grid gap-4 rounded-md border border-slate-200 bg-slate-50 p-4 sm:grid-cols-3">
                      <Field label="Recurring Amount" value={formatCurrency(subscription.amountCents)} />
                      <Field label="Billing Frequency" value={formatBillingFrequency(subscription) || `Every ${subscription.intervalCount > 1 ? `${subscription.intervalCount} ` : ''}${subscription.interval || 'month'}`} />
                      <Field label="Collection" value={workflow} />
                    </dl>
                    <dl className="grid grid-cols-2 gap-4 sm:gap-5">
                      <Field label="Billing Email" value={subscription.email} />
                      <Field label="Service Frequency" value={formatServiceFrequency(subscription)} />
                      <Field label="Payment Terms" value={labelize(subscription.paymentTerms)} />
                      <Field label="Autopay Status" value={labelize(subscription.autopayStatus || 'unavailable')} />
                      <Field label="Current Period" value={subscription.currentPeriodStart && `${formatDate(subscription.currentPeriodStart)} – ${formatDate(subscription.currentPeriodEnd)}`} />
                      <Field label="Receipts" value={receiptWorkflowLabel} />
                      {subscription.cancelAtPeriodEnd && <Field label="Cancel At Period End" value="Yes" />}
                      {(subscription.stripeCancelAt || subscription.billingEndAt) && (
                        <Field label="Scheduled Billing End" value={formatDate(subscription.stripeCancelAt || subscription.billingEndAt)} />
                      )}
                    </dl>
                  </div>
                )}
              </form>

              {(!autopay || subscription.manualBillingLastInvoiceId) && (
                <section className="rounded-lg border border-slate-200 bg-white shadow-sm">
                  <WorkspaceSectionHeader
                    title="Recurring Invoices"
                    icon={FaCalendarAlt}
                    actions={canEnableInvoices && (
                      <button type="button" onClick={enableRecurringInvoices} disabled={Boolean(stripeAction)} className={workspaceButtonClass()}>
                        Enable Recurring Invoices
                      </button>
                    )}
                  />
                  <div className="p-4 sm:p-5">
                    <dl className="grid grid-cols-2 gap-4 sm:gap-5">
                      <Field label="Invoice Delivery" value={labelize(subscription.invoiceDeliveryMethod || SalesInvoiceDeliveryMethod.email)} />
                      <Field label="Automatic Delivery" value={autoSend ? 'Enabled' : 'Off'} />
                      {manualBillingAllowed && (
                        <>
                          <Field label="Next Invoice Sends" value={autoSend ? formatDateTime(manualInvoicePreview?.invoiceSendAt, manualInvoicePreview?.timeZone) : 'Send manually'} />
                          <Field label="Next Invoice Due" value={formatDate(subscription.manualBillingNextDueDate || manualInvoicePreview?.dueDate)} />
                          {manualInvoicePreview && (
                            <Field label="Next Invoice Period" value={`${formatDate(manualInvoicePreview.periodStart)} – ${formatDate(manualInvoicePreview.periodEnd)}`} />
                          )}
                        </>
                      )}
                      {subscription.billingReviewRequired && <Field label="Billing Status" value={labelize(subscription.manualBillingStatus)} />}
                      <Field label="Last Invoice">
                        {subscription.manualBillingLastInvoiceId ? (
                          <Link to={`/company/sales/invoices/${subscription.manualBillingLastInvoiceId}`} className="text-blue-700 hover:underline">
                            {subscription.manualBillingLastInvoiceNumber || 'Open invoice'}
                          </Link>
                        ) : 'None yet'}
                      </Field>
                    </dl>
                    {manualBillingAllowed &&
                      [SalesInvoiceDeliveryMethod.email, SalesInvoiceDeliveryMethod.customerPortal].includes(
                        subscription.invoiceDeliveryMethod || SalesInvoiceDeliveryMethod.email
                      ) && (
                        <InvoiceEmailDeliveryStatus key={subscriptionCompanyId} companyId={subscriptionCompanyId} billingEmail={subscription.email} />
                      )}
                  </div>
                </section>
              )}

              <section className="rounded-lg border border-slate-200 bg-white shadow-sm">
                <WorkspaceSectionHeader title="Services & Products" icon={FaFileInvoiceDollar} />
                <div className="p-4 sm:p-5">
                  <LineItemSectionTables
                    lineItems={lineItems}
                    formatCurrency={formatCurrency}
                    emptyMessage="No services or products saved."
                    includeStripePrice={hasStripeSubscription}
                    mobileCards
                  />
                </div>
              </section>
            </div>

            <aside className="min-w-0 space-y-4 sm:space-y-6">
              <section className="rounded-lg border border-slate-200 bg-white shadow-sm">
                <WorkspaceSectionHeader title="Related Records" icon={FaRoute} />
                <div className="p-4 sm:p-5">
                  <dl className="grid gap-4">
                    <Field label="Customer">
                      {subscription.customerId ? (
                        <Link to={`/company/customers/details/${subscription.customerId}`} className="text-blue-700 hover:underline">
                          {subscription.customerName || 'Open customer'}
                        </Link>
                      ) : 'Not linked'}
                    </Field>
                    <Field label="Billing Profile" value={subscription.billingProfileId ? 'Linked' : 'Not linked'} />
                    <Field label="Service Locations" value={subscription.serviceLocationIds?.length ? `${subscription.serviceLocationIds.length} linked` : 'Not linked'} />
                    <Field label="Recurring Service" value={hasRecurringServiceStop ? 'Recurring stop linked' : labelize(recurringSetupStatus)} />
                  </dl>
                  {!hasRecurringServiceStop && (
                    <Link to={recurringSetupUrl} className={workspaceButtonClass({ className: 'mt-4' })}>
                      <FaRoute aria-hidden="true" />
                      Create Recurring Stop
                    </Link>
                  )}
                </div>
              </section>

              <CustomerBillingNotesPanel
                companyId={subscriptionCompanyId}
                customerId={subscription.customerId}
                customerName={subscription.customerName}
              />

              <details className="rounded-lg border border-slate-200 bg-white shadow-sm" open={stripeManaged || subscription.checkoutHold || undefined}>
                <summary className="cursor-pointer p-4 text-base font-bold text-slate-950 sm:p-5">Payment Settings</summary>
                <div className="space-y-4 border-t border-slate-200 p-4 sm:p-5">
                  {canManageBilling && subscription.variableAutopayAuthorization?.id && (
                    <VariableAutopayAuthorization authorization={subscription.variableAutopayAuthorization}
                      subscriptionId={billingSubscriptionId} companyId={subscriptionCompanyId} />
                  )}
                  <dl className="space-y-4">
                    <Field label="Connected Account" value={displayReferenceValue(subscription.stripeConnectedAccountId, "Connected Account")} />
                    <Field label="Stripe Customer" value={displayReferenceValue(subscription.stripeCustomerId, "Stripe Customer")} />
                    <Field label="Stripe Subscription" value={displayReferenceValue(subscription.stripeSubscriptionId, "Stripe Subscription")} />
                    <Field label="Stripe Status" value={subscription.stripeStatus || 'Not synced'} />
                    <Field label="Checkout Status" value={labelize(subscription.checkoutStatus)} />
                  </dl>
                  <div className="grid gap-2">
                    {hasStripeSubscription && (
                      <>
                        <button
                          type="button"
                          onClick={syncStripeSubscription}
                          disabled={!canSyncStripe}
                          className={workspaceButtonClass({ tone: 'slate', className: 'justify-center' })}
                        >
                          <FaSyncAlt className="text-xs" />
                          {stripeAction === 'syncSalesBillingSubscriptionFromStripe' ? 'Syncing...' : 'Sync Stripe'}
                        </button>
                        <button
                          type="button"
                          onClick={applyPricingToStripe}
                          disabled={!canApplyStripePricing}
                          className={workspaceButtonClass({ className: 'justify-center' })}
                        >
                          <FaUpload className="text-xs" />
                          {stripeAction === 'updateSalesBillingSubscriptionStripeItems' ? 'Updating...' : 'Apply Items To Stripe'}
                        </button>
                      </>
                    )}
                    {canResumeStripe ? (
                      <button
                        type="button"
                        onClick={resumeStripeSubscription}
                        disabled={!canResumeStripe}
                        className={workspaceButtonClass({ tone: 'emerald', className: 'justify-center' })}
                      >
                        <FaUndo className="text-xs" />
                        {stripeAction === 'resumeSalesBillingSubscription' ? 'Resuming...' : 'Resume Stripe Billing'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={cancelStripeSubscription}
                        disabled={!canCancelStripe}
                        className={workspaceButtonClass({ tone: 'rose', className: 'justify-center' })}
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
                  {subscription.checkoutUrl && !stripeManaged && (
                    <a
                      href={subscription.checkoutUrl}
                      target="_blank"
                      rel="noreferrer"
                      className={workspaceButtonClass({ className: 'w-full justify-center' })}
                    >
                      Existing Checkout Link
                      <FaExternalLinkAlt className="text-xs" />
                    </a>
                  )}
                </div>
              </details>

              <details className="rounded-lg border border-slate-200 bg-white shadow-sm">
                <summary className="cursor-pointer p-4 text-base font-bold text-slate-950 sm:p-5">Record History</summary>
                <dl className="space-y-4 border-t border-slate-200 p-4 sm:p-5">
                  <Field label="Created" value={formatDate(subscription.createdAt)} />
                  <Field label="Updated" value={formatDate(subscription.updatedAt)} />
                  <Field label="Last Invoice Generated" value={formatDate(subscription.manualBillingLastInvoiceAt)} />
                  <Field label="Last Automatic Run" value={formatDateTime(subscription.manualBillingLastAutoRunAt)} />
                  <Field label="Latest Stripe Invoice" value={displayReferenceValue(subscription.stripeLatestInvoiceId, 'Latest Invoice')} />
                  <Field label="Default Payment Method" value={displayReferenceValue(subscription.stripeDefaultPaymentMethodId, 'Default Payment Method')} />
                </dl>
              </details>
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
