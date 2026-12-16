import { userFacingErrorMessage } from '../../../utils/permissionErrors';
import WorkspaceRecordHeader from '../../../components/workspace/WorkspaceRecordHeader';
import {netPaymentCents} from '../../../utils/sales/financialMetrics';
import PaymentAdjustmentNote from '../../../components/billing/PaymentAdjustmentNote';
import { ClientInvoicePayment } from '../../../components/billing/ClientPaymentActions';
import ClientInvoiceStatus, { clientInvoiceStatus } from '../../../components/billing/ClientInvoiceStatus';
import React, { useContext, useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { collection, doc, onSnapshot, query, where } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import toast from 'react-hot-toast';
import {
  ArrowLeftIcon,
  BanknotesIcon,
  DocumentTextIcon,
  ExclamationTriangleIcon,
} from '@heroicons/react/24/outline';
import PaymentMethodSelector from '../../../components/sales/PaymentMethodSelector';
import LineItemSectionTables from '../../../components/billing/LineItemSectionTables';
import { Context } from '../../../context/AuthContext';
import { getCallableAuthPayload } from '../../../utils/callableAuth';
import { db, functions } from '../../../utils/config';
import {
  SalesPaymentStatus,
  salesCollectionNames,
} from '../../../utils/models/Sales';
import { SalesPaymentMethodType } from '../../../utils/sales/paymentMethodFees';
import { watchCustomerSalesInvoices } from '../../../utils/sales/customerInvoices';

const currencyFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
});

const normalizeStatus = (value) => String(value || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();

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

const formatCurrency = (amountCents = 0) => currencyFormatter.format((Number(amountCents) || 0) / 100);

const invoiceBalanceCents = (invoice) => {
  if (invoice.amountDueCents !== undefined && invoice.amountDueCents !== null) return Number(invoice.amountDueCents) || 0;

  const total = Number(invoice.totalAmountCents || invoice.totalCents) || 0;
  const paid = Number(invoice.amountPaidCents) || 0;
  const writtenOff = Number(invoice.writeOffAmountCents) || 0;

  return Math.max(total - paid - writtenOff, 0);
};

const statusTone = {
  draft: 'border-slate-200 bg-slate-50 text-slate-700',
  open: 'border-sky-200 bg-sky-50 text-sky-700',
  partiallypaid: 'border-amber-200 bg-amber-50 text-amber-700',
  paid: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  posted: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  overdue: 'border-rose-200 bg-rose-50 text-rose-700',
  failed: 'border-rose-200 bg-rose-50 text-rose-700',
  void: 'border-slate-200 bg-slate-100 text-slate-600',
};

const StatusBadge = ({ status }) => {
  const key = normalizeStatus(status);
  const tone = statusTone[key] || statusTone.draft;

  return (
    <span className={`inline-flex rounded-full border px-2.5 py-1 text-xs font-semibold ${tone}`}>
      {labelize(status)}
    </span>
  );
};

const Field = ({ label, value }) => (
  <div>
    <dt className="text-xs font-bold uppercase tracking-wide text-slate-500">{label}</dt>
    <dd className="mt-1 text-sm font-semibold text-slate-950">{value || 'Not set'}</dd>
  </div>
);

const ClientInvoiceDetail = () => {
  const { invoiceId } = useParams();
  const location = useLocation();
  const { user } = useContext(Context);
  const [invoice, setInvoice] = useState(null);
  const [payments, setPayments] = useState([]);
  const [billingSubscription, setBillingSubscription] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [startingCheckout, setStartingCheckout] = useState(false);
  const [refreshTick,setRefreshTick] = useState(0);
  const [selectedPaymentMethodType, setSelectedPaymentMethodType] = useState(SalesPaymentMethodType.ach);
  const isPublicInvoiceRoute = location.pathname.startsWith('/customer/invoices/');
  const queryParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const emailParam = queryParams.get('email') || '';
  const accessToken = queryParams.get('accessToken') || queryParams.get('reviewToken') || '';

  useEffect(() => {
    const checkoutResult = queryParams.get('stripeCheckout');
    if (checkoutResult === 'success') {
      toast('Returned from Stripe. Payment status updates after confirmation.');
    }
  }, [queryParams]);

  useEffect(() => {
    if (!invoiceId) {
      setInvoice(null);
      setLoading(false);
      setError('Missing invoice id.');
      return undefined;
    }

    setLoading(true);
    setError('');

    if (isPublicInvoiceRoute) {
      if (!accessToken) {
        setInvoice(null);
        setPayments([]);
        setBillingSubscription(null);
        setError('Open the invoice from the latest invoice email link.');
        setLoading(false);
        return undefined;
      }

      let isActive = true;

      const loadPublicInvoice = async () => {
        try {
          const getPublicInvoice = httpsCallable(functions, 'getPublicSalesInvoice');
          const result = await getPublicInvoice({
            invoiceId,
            email: emailParam,
            accessToken,
          });

          if (!isActive) return;

          setInvoice(result.data?.invoice || null);
          setPayments(Array.isArray(result.data?.payments) ? result.data.payments : []);
          setBillingSubscription(result.data?.billingSubscription || null);
          if (!result.data?.invoice) setError('Invoice not found.');
        } catch (loadError) {
          console.error('Unable to load public invoice', loadError);
          if (isActive) {
            setInvoice(null);
            setPayments([]);
            setBillingSubscription(null);
            setError(userFacingErrorMessage(loadError, loadError.message || 'Unable to verify this invoice link.'));
          }
        } finally {
          if (isActive) setLoading(false);
        }
      };

      loadPublicInvoice();

      return () => {
        isActive = false;
      };
    }

    return watchCustomerSalesInvoices(
      { invoiceId },
      ({ invoice: snapshot }) => {
        setInvoice(snapshot || null);
        setError(snapshot ? '' : 'Invoice not found.');
        setLoading(false);
      },
      (snapshotError) => {
        console.error('Unable to load invoice', snapshotError);
        setInvoice(null);
        setError(userFacingErrorMessage(snapshotError, 'Unable to load invoice.'));
        setLoading(false);
      }
    );
  }, [accessToken, emailParam, invoiceId, isPublicInvoiceRoute, refreshTick, user?.uid, user?.emailVerified]);

  useEffect(() => {
    if (isPublicInvoiceRoute) return undefined;

    if (!invoiceId || !user?.uid) {
      setPayments([]);
      return undefined;
    }

    const paymentMap = new Map();

    const publish = (snapshot) => {
      snapshot.docs.forEach((paymentDoc) => {
        paymentMap.set(paymentDoc.id, { ...paymentDoc.data(), id: paymentDoc.id });
      });

      const nextPayments = Array.from(paymentMap.values()).sort(
        (left, right) => toMillis(right.receivedAt || right.createdAt) - toMillis(left.receivedAt || left.createdAt)
      );
      setPayments(nextPayments);
    };

    const onError = (snapshotError) => {
      console.error('Unable to load invoice payments', snapshotError);
    };

    const unsubscribes = [
      onSnapshot(
        query(
          collection(db, salesCollectionNames.payments),
          where('invoiceId', '==', invoiceId),
          where('customerUserId', '==', user.uid)
        ),
        publish,
        onError
      ),
    ];

    return () => unsubscribes.forEach((unsubscribe) => unsubscribe());
  }, [invoiceId, isPublicInvoiceRoute, user]);

  useEffect(() => {
    if (isPublicInvoiceRoute) return undefined;

    const billingSubscriptionId = invoice?.billingSubscriptionId;
    if (!billingSubscriptionId || !user?.uid) {
      setBillingSubscription(null);
      return undefined;
    }

    return onSnapshot(
      doc(db, salesCollectionNames.billingSubscriptions, billingSubscriptionId),
      (snapshot) => {
        setBillingSubscription(snapshot.exists() ? { ...snapshot.data(), id: snapshot.id } : null);
      },
      (snapshotError) => {
        console.error('Unable to load billing subscription', snapshotError);
      }
    );
  }, [invoice?.billingSubscriptionId, isPublicInvoiceRoute, user?.uid]);

  useEffect(() => {
    const refresh = () => { if (!document.hidden) setRefreshTick(value => value + 1); };
    if (isPublicInvoiceRoute) {
      window.addEventListener('focus', refresh);
      document.addEventListener('visibilitychange', refresh);
    }
    let count=0;
    const timer=queryParams.get('invoiceCheckout')==='returned' && invoice?.status!=='paid' ? window.setInterval(()=>{refresh();if(++count>=10)window.clearInterval(timer);},3000):null;
    return ()=>{window.removeEventListener('focus',refresh);document.removeEventListener('visibilitychange',refresh);if(timer)window.clearInterval(timer);};
  }, [queryParams, invoice?.status, isPublicInvoiceRoute]);

  const lineItems = useMemo(
    () => (Array.isArray(invoice?.lineItems) ? invoice.lineItems : []),
    [invoice]
  );
  const balanceCents = invoice ? invoiceBalanceCents(invoice) : 0;
  const totalOnly = invoice?.customerPresentation === 'totalOnly';
  const invoiceTotalCents = Number(invoice?.totalAmountCents || 0);
  const invoiceReviewPath = `${location.pathname || `/customer/invoices/${invoiceId}`}${location.search || ''}`;
  const redirectParam = encodeURIComponent(invoiceReviewPath);
  const signInPath = `/homeownerSignIn?redirect=${redirectParam}`;
  const signUpEmail = invoice?.email || emailParam;
  const signUpPath = `/homeownerSignUp?redirect=${redirectParam}${signUpEmail ? `&email=${encodeURIComponent(signUpEmail)}` : ''}`;
  const backPath = isPublicInvoiceRoute ? '/' : '/client/finance';
  const backLabel = isPublicInvoiceRoute ? 'Drip Drop' : 'Finance';
  const subscriptionStatusKey = normalizeStatus(billingSubscription?.stripeStatus || billingSubscription?.status);
  const hasActiveStripeSubscription = ['active', 'trialing'].includes(subscriptionStatusKey);
  const billingSubscriptionId = billingSubscription?.id || invoice?.billingSubscriptionId || '';
  const billingSetupReady = Boolean(
    billingSubscriptionId &&
    (billingSubscription?.stripeConnectedAccountReady || billingSubscription?.stripeConnectedAccountId)
  );
  const canStartCheckout = Boolean(
    user?.uid &&
    invoice &&
    billingSetupReady &&
    !hasActiveStripeSubscription &&
    !billingSubscription?.checkoutCancellationRequested && !billingSubscription?.stripeSubscriptionId && !['canceled','cancelled','expired','superseded','cancellationpending'].includes(String(billingSubscription?.status || '').toLowerCase()) &&
    Number(billingSubscription?.amountCents || invoice.totalAmountCents || 0) > 0 &&
    !startingCheckout
  );

  const checkoutReturnUrl = (checkoutStatus) => {
    const url = new URL(window.location.href);
    url.searchParams.set('stripeCheckout', checkoutStatus);
    if (billingSubscriptionId) url.searchParams.set('billingSubscriptionId', billingSubscriptionId);
    return url.toString();
  };

  const startCheckout = async () => {
    if (!canStartCheckout) return;

    setStartingCheckout(true);

    try {
      const startCheckoutCallable = httpsCallable(functions, 'createSalesBillingSubscriptionCheckoutSession');
      const authPayload = await getCallableAuthPayload();
      const result = await startCheckoutCallable({
        ...authPayload,
        billingSubscriptionId,
        agreementId: invoice.agreementId || billingSubscription?.agreementId || '',
        companyId: invoice.companyId || billingSubscription?.companyId || '',
        paymentMethodType: selectedPaymentMethodType,
        successUrl: checkoutReturnUrl('success'),
        cancelUrl: checkoutReturnUrl('canceled'),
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
    } finally {
      setStartingCheckout(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 p-6">
        <div className="rounded-lg border border-slate-200 bg-white p-8 text-center text-sm text-slate-500 shadow-sm">
          Loading invoice...
        </div>
      </div>
    );
  }

  if (error || !invoice) {
    return (
      <div className="min-h-screen bg-slate-50 p-6">
        <Link to={backPath} className="mb-4 inline-flex items-center gap-2 text-sm font-semibold text-blue-700 hover:text-blue-900">
          <ArrowLeftIcon className="h-4 w-4" />
          {backLabel}
        </Link>
        <div className="rounded-lg border border-rose-200 bg-rose-50 p-8 text-center shadow-sm">
          <ExclamationTriangleIcon className="mx-auto h-10 w-10 text-rose-500" />
          <p className="mt-3 font-semibold text-rose-800">{error || 'Invoice not found.'}</p>
          {isPublicInvoiceRoute && (
            <div className="mt-5 flex flex-col justify-center gap-2 sm:flex-row">
              <Link
                to={signInPath}
                className="inline-flex justify-center rounded-md bg-rose-600 px-4 py-2 text-sm font-bold text-white hover:bg-rose-700"
              >
                Sign In
              </Link>
              <Link
                to="/"
                className="inline-flex justify-center rounded-md border border-rose-300 bg-white px-4 py-2 text-sm font-bold text-rose-800 hover:bg-rose-100"
              >
                Drip Drop
              </Link>
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="client-theme workspace-screen min-h-screen min-w-0 bg-slate-50 p-4 sm:p-6 lg:p-8">
        <WorkspaceRecordHeader title={invoice.invoiceNumber || 'Invoice'} eyebrow="My billing"
          description={`Invoice from ${invoice.companyName || 'your pool company'} for ${invoice.email || emailParam || user?.email || 'your account'}.`}>
          <div className="flex w-full flex-wrap items-center justify-between gap-3">
          <Link to={backPath} className="inline-flex min-h-[44px] items-center gap-2 text-sm font-semibold text-blue-700 hover:text-blue-900">
            <ArrowLeftIcon className="h-4 w-4" />
            {backLabel}
          </Link>

        <ClientInvoiceStatus invoice={invoice} balanceCents={balanceCents} onRefresh={()=>setRefreshTick(value=>value+1)} />
          </div>
        </WorkspaceRecordHeader>

      <section className="mb-5 rounded-xl border border-blue-200 bg-white p-5">
        <p className="text-sm text-slate-500">{totalOnly && balanceCents === invoiceTotalCents ? 'Invoice total' : 'Amount due'}</p>
        <p className="mt-1 break-words text-2xl font-bold leading-tight">{formatCurrency(balanceCents)}</p>
        {totalOnly && balanceCents !== invoiceTotalCents && (
          <p className="mt-1 text-sm text-slate-600">Invoice total {formatCurrency(invoiceTotalCents)}</p>
        )}
        {totalOnly && invoice.dueDate && <p className="mt-1 text-sm text-slate-600">Due {formatDate(invoice.dueDate)}</p>}
        {invoice.scheduledAutopayDate && balanceCents > 0 && <p role="status" className="mt-3 font-semibold text-blue-900">Automatic payment of {formatCurrency(balanceCents)} scheduled for {invoice.scheduledAutopayDate}.</p>}
        {invoice.chemicalPaymentOnHold ? (!invoice.scheduledAutopayDate && <p className="mt-3 text-sm text-slate-600">Your service company is reviewing payment for this invoice.</p>) :
          <ClientInvoicePayment invoice={invoice} balanceCents={balanceCents} accessToken={accessToken} user={user}/>}
        {(queryParams.get('invoiceCheckout')==='returned' || invoice.paymentProcessing) && balanceCents>0 && <p role="status" className="mt-3 text-sm text-slate-600">Payment confirmation may take a moment. Your balance updates when the payment is recorded.</p>}
        <button type="button" onClick={()=>setRefreshTick(value=>value+1)} className="mt-2 min-h-[44px] text-sm font-semibold text-blue-700">Refresh payment status</button>
      </section>
      <div className={`grid grid-cols-1 gap-5 ${totalOnly ? '' : 'xl:grid-cols-[minmax(0,1fr)_360px]'}`}>
        {!totalOnly && <div className="space-y-5">
          <section className="rounded-lg border border-slate-200 bg-white shadow-sm">
            <div className="border-b border-slate-200 p-5">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="text-lg font-bold text-slate-950">Invoice Summary</h2>
                  <p className="mt-1 text-sm text-slate-500">{invoice.memo || 'Review the invoice details and balance below.'}</p>
                </div>
                <DocumentTextIcon className="h-6 w-6 text-slate-400" />
              </div>
            </div>

            <dl className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="Total" value={formatCurrency(invoice.totalAmountCents)} />
              <Field label="Paid" value={formatCurrency(invoice.amountPaidCents)} />
              <Field label="Balance" value={formatCurrency(balanceCents)} />
              <Field label="Due Date" value={formatDate(invoice.dueDate)} />
            </dl>
          </section>

          <section className="rounded-lg border border-slate-200 bg-white shadow-sm">
            <div className="border-b border-slate-200 p-5">
              <h2 className="text-lg font-bold text-slate-950">Services & Products</h2>
            </div>

            <div className="p-5">
              <LineItemSectionTables mobileCards
                lineItems={lineItems}
                formatCurrency={formatCurrency}
                emptyMessage="No services or products were included."
              />
            </div>
          </section>

          {invoice.memo && (
            <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
              <h2 className="text-lg font-bold text-slate-950">Memo</h2>
              <p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-slate-700">{invoice.memo}</p>
            </section>
          )}
        </div>}

        <aside className="space-y-5">
          <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="flex items-center gap-2 text-lg font-bold text-slate-950">
              <BanknotesIcon className="h-5 w-5 text-slate-400" />
              Payment
            </h2>
            <dl className="mt-5 space-y-4">
              {!totalOnly && <Field label="Amount Due" value={formatCurrency(balanceCents)} />}
              <Field label="Status" value={clientInvoiceStatus(invoice, balanceCents).label} />
              <Field label="Last Payment" value={formatDate(invoice.lastPaymentAt || invoice.paidAt)} />
            </dl>


            {invoice.stripeInvoicePdfUrl && (
              <a
                href={invoice.stripeInvoicePdfUrl}
                target="_blank"
                rel="noreferrer"
                className="mt-3 inline-flex w-full items-center justify-center rounded-md border border-blue-200 bg-blue-50 px-4 py-3 text-sm font-bold text-blue-700 hover:bg-blue-100"
              >
                Download PDF
              </a>
            )}

            {billingSubscriptionId && (
              <div className="mt-5 rounded-md border border-slate-200 bg-slate-50 p-3">
                <p className="text-sm font-bold text-slate-900">Recurring Billing Setup</p>
                <p className="mt-1 text-xs leading-5 text-slate-600">
                  Set up automatic billing for future recurring service charges from your homeowner account.
                </p>

                {user?.uid ? (
                  <div className="mt-4 space-y-3">
                    <PaymentMethodSelector showFees={false}
                      amountCents={billingSubscription?.amountCents || invoice.totalAmountCents || balanceCents}
                      value={selectedPaymentMethodType}
                      onChange={setSelectedPaymentMethodType}
                      disabled={!canStartCheckout}
                      compact
                    />
                    {hasActiveStripeSubscription ? (
                      <div className="rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm font-semibold text-emerald-700">
                        Billing is active.
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={startCheckout}
                        disabled={!canStartCheckout}
                        className="inline-flex w-full items-center justify-center rounded-md bg-slate-950 px-4 py-3 text-sm font-bold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {startingCheckout ? 'Opening Stripe...' : 'Set Up Recurring Billing'}
                      </button>
                    )}
                    {!canStartCheckout && !hasActiveStripeSubscription && (
                      <p className="text-xs text-slate-500">
                        Billing setup appears when this invoice is tied to an online billing subscription.
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="mt-4 flex flex-col gap-2">
                    <Link
                      to={signInPath}
                      className="inline-flex w-full justify-center rounded-md bg-slate-950 px-4 py-3 text-sm font-bold text-white hover:bg-slate-800"
                    >
                      Sign In To Set Up Billing
                    </Link>
                    <Link
                      to={signUpPath}
                      className="inline-flex w-full justify-center rounded-md border border-blue-200 bg-blue-50 px-4 py-3 text-sm font-bold text-blue-700 hover:bg-blue-100"
                    >
                      Create Homeowner Account
                    </Link>
                  </div>
                )}
              </div>
            )}

          </section>

          <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="text-lg font-bold text-slate-950">Payment History</h2>
            <div className="mt-4 divide-y divide-slate-100 rounded-md border border-slate-200">
              {payments.length === 0 ? (
                <div className="p-4 text-sm text-slate-500">No payments recorded for this invoice.</div>
              ) : payments.map((payment) => (
                <div key={payment.id} className="p-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="font-semibold text-slate-900">{formatCurrency(netPaymentCents(payment))}<PaymentAdjustmentNote payment={payment} /></p>
                      <p className="mt-1 text-xs text-slate-500">{labelize(payment.method)} - {formatDate(payment.receivedAt || payment.createdAt)}</p>
                    </div>
                    <StatusBadge status={payment.status || SalesPaymentStatus.posted} />
                    {payment.receiptUrl && <a href={payment.receiptUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-[44px] items-center text-sm font-semibold text-blue-700">View receipt</a>}
                  </div>
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="text-lg font-bold text-slate-950">Details</h2>
            <dl className="mt-5 space-y-4">
              <Field label="Company" value={invoice.companyName || 'Pool company'} />
              <Field label="Invoice Reference" value={invoice.invoiceNumber || 'Invoice'} />
              <Field label="Sent" value={formatDate(invoice.sentAt)} />
              <Field label="Created" value={formatDate(invoice.createdAt)} />
            </dl>
            {invoice.agreementId && !isPublicInvoiceRoute && (
              <Link to={`/client/service-agreements/${invoice.agreementId}`} className="mt-5 inline-flex w-full items-center justify-center rounded-md border border-slate-300 px-4 py-3 text-sm font-bold text-slate-700 hover:bg-slate-50">
                View Service Agreement
              </Link>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
};

export default ClientInvoiceDetail;
