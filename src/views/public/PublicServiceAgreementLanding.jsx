import ServiceOnboardingPayment, { ServiceAgreementNextStep } from '../../components/sales/ServiceOnboardingPayment';
import { userFacingErrorMessage } from '../../utils/permissionErrors';
import React, { useContext, useEffect, useMemo, useState } from 'react';
import { Link, Navigate, useLocation, useParams } from 'react-router-dom';
import { httpsCallable } from 'firebase/functions';
import toast from 'react-hot-toast';
import {
  CheckCircleIcon,
  CreditCardIcon,
  DocumentTextIcon,
  ExclamationTriangleIcon,
} from '@heroicons/react/24/outline';
import LineItemSectionTables from '../../components/billing/LineItemSectionTables';
import { functions } from '../../utils/config';
import { SalesAgreementStatus } from '../../utils/models/Sales';
import {
  formatBillingFrequency,
  formatServiceFrequency,
} from '../../utils/sales/agreementCadence';
import { chemicalBillingLabel, customerChemicalSelection } from '../../utils/sales/chemicalBilling';
import { Context } from '../../context/AuthContext';
import { clientServiceAgreementPath } from '../../utils/clientNavigation';
import { isCustomerVisibleAgreement } from '../../utils/sales/customerAgreementVisibility';
import ServiceAgreementAcceptanceCard, { emptyAgreementAcceptance } from '../../components/sales/ServiceAgreementAcceptanceCard';
import AgreementPlanPicker from '../../components/sales/AgreementPlanPicker';
import useAgreementPlanSelection from '../../hooks/useAgreementPlanSelection';
import { getJobPlanDisplayName } from '../../utils/models/JobPlan';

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

const statusTone = {
  accepted: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  sent: 'border-sky-200 bg-sky-50 text-sky-700',
  revised: 'border-amber-200 bg-amber-50 text-amber-700',
  canceled: 'border-slate-200 bg-slate-100 text-slate-600',
  rejected: 'border-rose-200 bg-rose-50 text-rose-700',
  expired: 'border-slate-200 bg-slate-100 text-slate-600',
  superseded: 'border-violet-200 bg-violet-50 text-violet-700',
};

const StatusBadge = ({ status }) => {
  const key = normalizeStatus(status);
  const tone = statusTone[key] || 'border-slate-200 bg-slate-50 text-slate-700';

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

const PublicServiceAgreementLanding = () => {
  const { agreementId } = useParams();
  const { user, accountType } = useContext(Context);
  const profileAgreementPath = clientServiceAgreementPath(agreementId);
  const openInProfile = Boolean(user?.uid && accountType === 'Client');
  const location = useLocation();
  const queryParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const emailParam = queryParams.get('email') || '';
  const accessToken = queryParams.get('accessToken') || queryParams.get('reviewToken') || '';
  const paymentSetup = queryParams.get('paymentSetup') === 'returned' ? 'returned' : '';
  const [agreement, setAgreement] = useState(null);
  const [acceptance, setAcceptance] = useState(emptyAgreementAcceptance);
  const { note: acceptanceNote, acceptedTerms, acceptedPricing, acceptedAutopayNotice, signatureName } = acceptance;
  const updateAcceptance = patch => setAcceptance(current => ({ ...current, ...patch }));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [responseNote, setResponseNote] = useState('');
  const [accepting, setAccepting] = useState(false);
  const [responding, setResponding] = useState('');
  const { planOptions, selectedPlanOption, selectedPlanId, displayLineItems, displayTotalAmountCents, displayDiscountAmountCents, selectPlan } = useAgreementPlanSelection(agreement);
  const handlePlanSelection = (planId) => {
    selectPlan(planId);
    updateAcceptance({ acceptedTerms: false, acceptedPricing: false, acceptedAutopayNotice: false });
  };

  useEffect(() => {
    if (openInProfile) return undefined;
    if (!agreementId) {
      setError('Missing service agreement id.');
      setLoading(false);
      return undefined;
    }

    if (!accessToken) {
      setError('This private review link is missing its email access token. Open the latest service agreement email link.');
      setLoading(false);
      return undefined;
    }

    let isActive = true;

    const loadAgreement = async () => {
      setLoading(true);
      setError('');

      try {
        const getPublicAgreement = httpsCallable(functions, 'getPublicServiceAgreement');
        const result = await getPublicAgreement({
          agreementId,
          email: emailParam,
          accessToken,
        });

        if (!isActive) return;
        const nextAgreement = result.data?.agreement;
        setAgreement(nextAgreement && isCustomerVisibleAgreement(nextAgreement) ? nextAgreement : null);
        if (nextAgreement && isCustomerVisibleAgreement(nextAgreement)) {
          setAcceptance(current => current.signatureName ? current : {
            ...current, signatureName: nextAgreement.customerName || nextAgreement.email || emailParam || '',
          });
        }
        if (!nextAgreement || !isCustomerVisibleAgreement(nextAgreement)) setError('Service agreement not found.');
      } catch (loadError) {
        console.error('Unable to load public service agreement', loadError);
        if (isActive) {
          setAgreement(null);
          setError(userFacingErrorMessage(loadError, loadError.message || 'Unable to verify this service agreement link.'));
        }
      } finally {
        if (isActive) setLoading(false);
      }
    };

    loadAgreement();

    return () => {
      isActive = false;
    };
  }, [accessToken, agreementId, emailParam, openInProfile]);

  const termsList = Array.isArray(agreement?.termsList) ? agreement.termsList : [];
  const statusKey = normalizeStatus(agreement?.status);
  const isJobEstimate = Boolean(
    normalizeStatus(agreement?.sourceType) === 'oneoffjob' ||
    agreement?.jobId ||
    agreement?.workOrderId ||
    agreement?.rateType === 'oneTime' ||
    agreement?.serviceCadence === 'oneTime'
  );
  const documentLabel = isJobEstimate ? 'Estimate' : 'Service Agreement';
  const documentLabelLower = isJobEstimate ? 'estimate' : 'agreement';
  const isAccepted = statusKey === normalizeStatus(SalesAgreementStatus.accepted);
  const isRejected = statusKey === normalizeStatus(SalesAgreementStatus.rejected);
  const customerResponseType = agreement?.customerResponseType || '';
  const customerRequestedChanges = isRejected && customerResponseType === 'changesRequested';
  const isClosed = ['canceled', 'rejected', 'expired', 'superseded'].includes(statusKey);
  const redirectParam = encodeURIComponent(profileAgreementPath);
  const signInPath = `/homeownerSignIn?redirect=${redirectParam}`;
  const signUpPath = `/homeownerSignUp?redirect=${redirectParam}${agreement?.email || emailParam ? `&email=${encodeURIComponent(agreement?.email || emailParam)}` : ''}`;
  const inspectionReportIncluded = agreement?.includeInspectionReport === true;
  const hasInspectionReport = agreement?.hasInspectionReport === true && agreement?.inspectionReportUrl;
  const publicInspectionReportPath = agreement?.id
    ? `/customer/service-agreements/${agreement.id}/inspection-report${location.search || ''}`
    : '';
  const inspectionReportUrl = String(agreement?.inspectionReportUrl || '');
  const usePublicInspectionReportRoute = (
    !inspectionReportUrl ||
    inspectionReportUrl.includes('/serviceStop/detail/') ||
    inspectionReportUrl.includes('/customer/service-agreements/')
  );


  const acceptAgreement = async () => {
    if (!agreement || accepting || isAccepted || isClosed) return;

    if (!acceptedTerms || !acceptedPricing || !acceptedAutopayNotice) {
      toast.error(`Confirm the ${documentLabelLower} terms, pricing, and payment authorization.`);
      return;
    }

    if (signatureName.trim().length < 2) {
      toast.error('Enter your name as the acceptance signature.');
      return;
    }

    setAccepting(true);

    try {
      const acceptPublicAgreement = httpsCallable(functions, 'acceptPublicSalesServiceAgreement');
      const result = await acceptPublicAgreement({
        agreementId: agreement.id,
        email: emailParam || agreement.email || '',
        accessToken,
        acceptanceNote,
        acceptedTerms,
        acceptedPricing,
        acceptedAutopayNotice,
        signatureName: signatureName.trim(),
        selectedPlanId: selectedPlanOption?.planId || selectedPlanOption?.solutionId || selectedPlanOption?.id || selectedPlanId || '',
        selectedSolutionId: selectedPlanOption?.planId || selectedPlanOption?.solutionId || selectedPlanOption?.id || selectedPlanId || '',
      });

      toast.success(`${documentLabel} accepted.`);
      const billingSkipped = result.data?.billingSkipped === true;
      const billingSkippedReason = result.data?.billingSkippedReason || '';
      setAgreement((current) => ({
        ...(current || agreement),
        status: SalesAgreementStatus.accepted,
        acceptedAt: new Date().toISOString(),
        acceptedByEmail: emailParam || agreement.email || '',
        acceptedSource: 'emailLink',
        selectedPlanId: selectedPlanOption?.planId || selectedPlanOption?.solutionId || selectedPlanOption?.id || selectedPlanId || '',
        acceptedPlanId: selectedPlanOption?.planId || selectedPlanOption?.solutionId || selectedPlanOption?.id || selectedPlanId || '',
        acceptedSolutionId: selectedPlanOption?.planId || selectedPlanOption?.solutionId || selectedPlanOption?.id || selectedPlanId || '',
        totalAmountCents: displayTotalAmountCents,
        lineItems: displayLineItems,
        billingSubscriptionId: result.data?.billingSubscriptionId || current?.billingSubscriptionId || '',
        billingFlowStatus: billingSkipped
          ? billingSkippedReason === 'oneTimeAgreement'
            ? 'billingNotApplicable'
            : billingSkippedReason === 'acceptanceBillingSkipped'
              ? 'notStarted'
              : 'billingDisabled'
          : result.data?.nextAction
            ? 'pendingPaymentMethod'
            : current?.billingFlowStatus,
        billingFlowNextAction: result.data?.nextAction || current?.billingFlowNextAction,
        customerCanPayImmediately: result.data?.customerCanPayImmediately === true,
      }));
    } catch (acceptError) {
      console.error('Unable to accept public sales document', acceptError);
      toast.error(userFacingErrorMessage(acceptError, acceptError.message || `Failed to accept ${documentLabelLower}.`));
    } finally {
      setAccepting(false);
    }
  };

  const respondToAgreement = async (responseType) => {
    if (!agreement || responding || accepting || isAccepted || isClosed) return;

    if (responseType === 'changesRequested' && responseNote.trim().length < 3) {
      toast.error('Add a short note about what you would like changed.');
      return;
    }

    setResponding(responseType);

    try {
      const rejectPublicAgreement = httpsCallable(functions, 'rejectPublicSalesServiceAgreement');
      await rejectPublicAgreement({
        agreementId: agreement.id,
        email: emailParam || agreement.email || '',
        accessToken,
        responseType,
        rejectionNote: responseNote.trim(),
      });

      toast.success(responseType === 'changesRequested' ? 'Change request sent.' : `${documentLabel} declined.`);
      setAgreement((current) => ({
        ...(current || agreement),
        status: SalesAgreementStatus.rejected,
        rejectedAt: new Date().toISOString(),
        rejectedByEmail: emailParam || agreement.email || '',
        rejectedSource: 'emailLink',
        rejectedNote: responseNote.trim(),
        customerResponseType: responseType,
      }));
    } catch (responseError) {
      console.error('Unable to respond to public service agreement', responseError);
      toast.error(userFacingErrorMessage(responseError, responseError.message || 'Failed to send your response.'));
    } finally {
      setResponding('');
    }
  };

  if (openInProfile) return <Navigate to={`${profileAgreementPath}${paymentSetup ? '?paymentSetup=returned' : ''}`} replace />;

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 p-6">
        <div className="mx-auto max-w-3xl rounded-lg border border-slate-200 bg-white p-8 text-center text-sm text-slate-500 shadow-sm">
          Loading {documentLabelLower}...
        </div>
      </div>
    );
  }

  if (error || !agreement) {
    return (
      <div className="min-h-screen bg-slate-50 p-6">
        <div className="mx-auto max-w-xl rounded-lg border border-amber-200 bg-amber-50 p-8 text-center shadow-sm">
          <ExclamationTriangleIcon className="mx-auto h-10 w-10 text-amber-500" />
          <h1 className="mt-3 text-xl font-bold text-amber-950">We could not verify this review link</h1>
          <p className="mt-2 text-sm text-amber-800">
            {error || 'Open the latest estimate or service agreement email link, or sign in with the recipient account.'}
          </p>
          <div className="mt-5 flex flex-col justify-center gap-2 sm:flex-row">
            <Link
              to={signInPath}
              className="inline-flex justify-center rounded-md bg-amber-600 px-4 py-2 text-sm font-bold text-white hover:bg-amber-700"
            >
              Sign In
            </Link>
            <Link
              to="/"
              className="inline-flex justify-center rounded-md border border-amber-300 bg-white px-4 py-2 text-sm font-bold text-amber-800 hover:bg-amber-100"
            >
              Drip Drop
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const billedSeparately = customerChemicalSelection(agreement, 'separatelyBilled');
  const includedChemicals = customerChemicalSelection(agreement, 'included');
  const customerSupplied = customerChemicalSelection(agreement, 'customerPurchased');

  return (
    <div className="min-h-screen bg-slate-50 p-4 sm:p-6 lg:p-8">
      <div className="mx-auto max-w-6xl">
        <section className="mb-5 rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <p className="text-sm font-bold uppercase tracking-wide text-blue-700">Private {documentLabel} Link</p>
              <h1 className="mt-2 break-words text-2xl font-bold leading-tight text-slate-950">{agreement.title || documentLabel}</h1>
              <p className="mt-2 max-w-3xl text-sm text-slate-600">
                {agreement.companyName || 'Your pool company'} sent this {documentLabelLower} to {agreement.email || emailParam || 'this email address'}.
                This link is only intended for the recipient of the email.
              </p>
            </div>
            <StatusBadge status={agreement.status || SalesAgreementStatus.sent} />
          </div>
        </section>

        {isAccepted && agreement.onboardingWorkflowVersion === 1 && (
          <ServiceOnboardingPayment key={agreement.id} agreement={agreement} email={emailParam} accessToken={accessToken} paymentSetup={paymentSetup} />
        )}
        {!isAccepted && !isClosed && (
          <ServiceAgreementNextStep title={`Review and respond to this ${documentLabelLower}`} target="#agreement-response" action="Go to acceptance">
            {agreement.onboardingRequirePaymentBeforeRouting
              ? 'After you accept, your first payment is required before the company can assign your regular service route.'
              : 'Review and accept the terms directly from this email link, or ask the company for changes.'}
          </ServiceAgreementNextStep>
        )}

        {isAccepted && (
          <div className="mb-5 rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">
            <div className="flex items-start gap-3">
              <CheckCircleIcon className="mt-0.5 h-5 w-5 flex-none" />
              <div>
                <p className="font-bold">{documentLabel} accepted</p>
                <p className="mt-1">
                  Accepted {formatDate(agreement.acceptedAt)} by {agreement.acceptedByEmail || agreement.customerName || 'the email recipient'}.
                </p>
              </div>
            </div>
          </div>
        )}

        {isRejected && (
          <div className="mb-5 rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">
            <div className="flex items-start gap-3">
              <ExclamationTriangleIcon className="mt-0.5 h-5 w-5 flex-none" />
              <div>
                <p className="font-bold">
                  {customerRequestedChanges ? 'Change request sent' : `${documentLabel} declined`}
                </p>
                <p className="mt-1">
                  {customerRequestedChanges
                    ? `The company received your requested changes and can follow up with a revised ${documentLabelLower}.`
                    : 'The company received your response.'}
                </p>
                {agreement.rejectedNote && (
                  <p className="mt-2 whitespace-pre-wrap">{agreement.rejectedNote}</p>
                )}
              </div>
            </div>
          </div>
        )}

        <div className="mb-5 rounded-lg border border-blue-200 bg-blue-50 p-4 text-sm text-blue-800">
          <p className="font-bold">Reviewing from the email</p>
          <p className="mt-1">
            You can review and accept this {documentLabelLower} here without creating an account. {agreement.onboardingWorkflowVersion === 1 ? 'Continue to secure billing setup after acceptance. A homeowner account is optional for future portal access.' : 'Create or sign in to a homeowner account afterward for portal access and billing setup.'}
          </p>
        </div>

        <AgreementPlanPicker
          options={planOptions} selectedPlanId={selectedPlanId} onSelect={handlePlanSelection}
          isAccepted={isAccepted} isClosed={isClosed} busy={accepting || Boolean(responding)} recordLabel={documentLabel}
        />

        <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
          <div className="space-y-5">
            <section className="rounded-lg border border-slate-200 bg-white shadow-sm">
              <div className="border-b border-slate-200 p-5">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h2 className="text-lg font-bold text-slate-950">{documentLabel} Summary</h2>
                    <p className="mt-1 text-sm text-slate-500">{agreement.description || 'Review the service and billing terms below.'}</p>
                  </div>
                  <DocumentTextIcon className="h-6 w-6 text-slate-400" />
                </div>
              </div>

              <dl className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2 lg:grid-cols-5">
                <Field label="Total" value={formatCurrency(displayTotalAmountCents)} />
                {isJobEstimate ? (
                  <Field label="Plan Options" value={String(planOptions.length || 1)} />
                ) : (
                  <Field label="Service Frequency" value={formatServiceFrequency(agreement)} />
                )}
                <Field label={isJobEstimate ? 'Billing Type' : 'Billing Frequency'} value={isJobEstimate ? 'One Time' : formatBillingFrequency(agreement)} />
                <Field label="Payment Terms" value={labelize(agreement.paymentTerms)} />
                <Field label={isJobEstimate ? 'Review By' : 'Start Date'} value={formatDate(isJobEstimate ? agreement.expiresAt : agreement.startDate)} />
              </dl>
            </section>

            {inspectionReportIncluded && (
              <section className="rounded-lg border border-blue-200 bg-white p-5 shadow-sm">
                <h2 className="text-lg font-bold text-slate-950">Inspection Report</h2>
                <p className="mt-1 text-sm text-slate-600">
                  {hasInspectionReport
                    ? `The company included the site inspection report gathered before preparing this ${documentLabelLower}.`
                    : 'The company selected the inspection report option, but no linked report is available yet.'}
                </p>
                {hasInspectionReport && (
                  usePublicInspectionReportRoute ? (
                    <Link
                      to={publicInspectionReportPath}
                      className="mt-4 inline-flex rounded-md border border-blue-200 bg-blue-50 px-4 py-2 text-sm font-bold text-blue-700 hover:bg-blue-100"
                    >
                      View Inspection Report
                    </Link>
                  ) : (
                    <a
                      href={agreement.inspectionReportUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="mt-4 inline-flex rounded-md border border-blue-200 bg-blue-50 px-4 py-2 text-sm font-bold text-blue-700 hover:bg-blue-100"
                    >
                      View Inspection Report
                    </a>
                  )
                )}
              </section>
            )}

            <section className="rounded-lg border border-slate-200 bg-white shadow-sm">
              <div className="border-b border-slate-200 p-5">
                <h2 className="text-lg font-bold text-slate-950">Services & Products</h2>
              </div>

              <div className="p-5">
                <LineItemSectionTables mobileCards
                  lineItems={displayLineItems}
                  formatCurrency={formatCurrency}
                  emptyMessage="No services or products were included."
                />
                {displayDiscountAmountCents > 0 && <p className="mt-3 text-right text-sm font-semibold">Discount {formatCurrency(-displayDiscountAmountCents)}</p>}
              </div>
            </section>

            {!isJobEstimate && (
              <section className="rounded-lg border border-slate-200 bg-white shadow-sm">
                <div className="border-b border-slate-200 p-5">
                  <h2 className="text-lg font-bold text-slate-950">Chemical Billing</h2>
                </div>

                <dl className="grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
                  <Field label="Treatment" value={chemicalBillingLabel(agreement)} />
                  {agreement.chemicalBillingMode === 'mixed' && agreement.chemicalBillingMixedSelectionMode === 'included' && (
                    <Field label="Other Dosages" value="Billed separately when used" />
                  )}
                  {billedSeparately && (
                    <Field label="Billed Separately" value={billedSeparately} />
                  )}
                  {includedChemicals && (
                    <Field label="Included Chemicals" value={includedChemicals} />
                  )}
                  {customerSupplied && (
                    <Field label="Customer-Supplied Chemicals" value={customerSupplied} />
                  )}
                  {agreement.chemicalBillingNotes && (
                    <div className="sm:col-span-2">
                      <dt className="text-xs font-bold uppercase tracking-wide text-slate-500">Notes</dt>
                      <dd className="mt-1 whitespace-pre-wrap text-sm font-semibold text-slate-950">{agreement.chemicalBillingNotes}</dd>
                    </div>
                  )}
                </dl>
              </section>
            )}

            <section className="rounded-lg border border-slate-200 bg-white shadow-sm">
              <div className="border-b border-slate-200 p-5">
                <h2 className="text-lg font-bold text-slate-950">Terms</h2>
                {agreement.termsTemplateName && (
                  <p className="mt-1 text-sm text-slate-500">{agreement.termsTemplateName}</p>
                )}
              </div>

              <div className="space-y-4 p-5">
                {termsList.length > 0 && (
                  <div className="space-y-3">
                    {termsList.map((term, index) => {
                      const title = typeof term === 'string'
                        ? `Term ${index + 1}`
                        : term.title || term.label || `Term ${index + 1}`;
                      const description = typeof term === 'string'
                        ? term
                        : term.description || term.value || term.text || '';

                      return (
                        <div key={term.id || index} className="rounded-md border border-slate-200 bg-slate-50 p-3">
                          <p className="font-semibold text-slate-950">{title}</p>
                          <p className="mt-1 whitespace-pre-wrap text-sm text-slate-600">{description}</p>
                        </div>
                      );
                    })}
                  </div>
                )}

                {agreement.terms ? (
                  <p className="whitespace-pre-wrap text-sm leading-6 text-slate-700">{agreement.terms}</p>
                ) : termsList.length === 0 ? (
                  <p className="text-sm text-slate-500">No written terms were included.</p>
                ) : null}
              </div>
            </section>
          </div>

          <aside className="space-y-5">
            <ServiceAgreementAcceptanceCard
              recordLabel={documentLabel}
              isEstimate={isJobEstimate}
              fields={[
                ...(selectedPlanOption ? [
                  [isAccepted ? 'Accepted Plan' : 'Selected Plan', getJobPlanDisplayName(selectedPlanOption, 'Plan Option')],
                  ['Plan Total', formatCurrency(displayTotalAmountCents)],
                ] : []),
                ['Customer', agreement.customerName || agreement.email || emailParam],
                ['Sent', formatDate(agreement.sentAt || agreement.createdAt)],
                ['Expires', formatDate(agreement.expiresAt)],
                ['Billing Setup', labelize(agreement.billingFlowStatus || 'after acceptance')],
              ]}
              isAccepted={isAccepted}
              isClosed={isClosed}
              closedMessage={customerRequestedChanges ? 'Your change request has been sent to the company.' : ''}
              value={acceptance}
              onChange={updateAcceptance}
              onAccept={acceptAgreement}
              accepting={accepting}
              responseNote={responseNote}
              onResponseNoteChange={setResponseNote}
              onRespond={respondToAgreement}
              responding={responding}
            />

            <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
              <h2 className="flex items-center gap-2 text-lg font-bold text-slate-950">
                <CreditCardIcon className="h-5 w-5 text-slate-400" />
                Portal and Billing
              </h2>
              <p className="mt-1 text-sm text-slate-500">
                {agreement.onboardingWorkflowVersion === 1 ? 'Create an optional homeowner account for future service history and portal access.' : 'Sign in or create a homeowner account for portal access, payment setup, and future service history.'}
              </p>

              <div className="mt-5 flex flex-col gap-2">
                <Link
                  to={signInPath}
                  className="inline-flex justify-center rounded-md bg-blue-600 px-4 py-3 text-sm font-bold text-white hover:bg-blue-700"
                >
                  Sign In
                </Link>
                <Link
                  to={signUpPath}
                  className="inline-flex justify-center rounded-md border border-blue-200 bg-blue-50 px-4 py-3 text-sm font-bold text-blue-700 hover:bg-blue-100"
                >
                  Create Account
                </Link>
              </div>
            </section>
          </aside>
        </div>
      </div>
    </div>
  );
};

export default PublicServiceAgreementLanding;
