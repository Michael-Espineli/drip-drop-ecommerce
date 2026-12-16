import React, {useCallback, useContext, useEffect, useRef, useState} from 'react';
import {httpsCallable} from 'firebase/functions';
import {Context} from '../../context/AuthContext';
import {functions} from '../../utils/config';
import {getCallableAuthPayload} from '../../utils/callableAuth';

export function ServiceAgreementNextStep({title, children, target = '', action = ''}) {
  return <section aria-label="Next step" className="mb-5 rounded-lg border border-blue-200 bg-blue-50 p-4 text-sm text-blue-950">
    <h2 className="font-bold">{title}</h2>
    {children && <p className="mt-1">{children}</p>}
    {target && <a href={target} className="mt-2 inline-flex min-h-[44px] items-center font-semibold underline">{action}</a>}
  </section>;
}

function nextSignupStep(status, error, requiresPayment, paymentSetup) {
  if (!status) return error ? ['Check your signup status', 'Use Refresh signup status to try again.'] : ['Checking your signup status'];
  if (status.released) return ['Your first service is ready', 'Your service company has released your first visit.'];
  if (status.prorationReviewRequired) return ['Your service company needs to update billing', 'Contact the office to finish signing up.'];
  if (status.verificationUrl && !status.billingReady) return ['Verify your bank account', 'Finish bank verification to complete your payment setup.', '#onboarding-bank-verification', 'Go to bank verification'];
  if (status.variableAutopayLimitCents && requiresPayment && status.routingPaymentBlocked !== false) {
    return ['Waiting for your first payment', 'Your company can assign your route after the first scheduled payment is confirmed.', status.firstInvoicePath, 'View first invoice'];
  }
  if (requiresPayment && status.firstInvoicePath) return ['Pay your first service invoice', 'Your company can assign your regular service route once payment is confirmed.', status.firstInvoicePath, 'View and pay invoice'];
  if (status.config?.collectionMethod === 'invoice' && !status.billingReady) return ['Your company is setting up invoice billing', requiresPayment ? 'Pay your first invoice when it arrives so the company can assign your route.' : 'Your company will contact you if it needs billing details.'];
  if (!status.billingReady) {
    if (paymentSetup === 'returned') return ['Your payment setup is being confirmed', 'Refresh signup status in a moment to see whether payment setup completed.'];
    return ['Set up your service payment', requiresPayment ? 'Your company requires the first payment before assigning your regular service route.' : 'Add a card or bank account to start monthly service billing.', '#service-signup-payment', 'Go to payment setup'];
  }
  if (requiresPayment && status.routingPaymentBlocked !== false) {
    return status.config?.collectionMethod === 'invoice'
      ? ['Pay your first service invoice', 'Use the invoice your company sends you. Your regular service route can be assigned once the payment is confirmed.']
      : ['Waiting for your first payment', 'Your company can assign your regular service route once payment is confirmed. Contact the office if you need help with the payment.'];
  }
  return ['Your company is scheduling service', 'Your signup is complete. The company will confirm your first visit.'];
}

export default function ServiceOnboardingPayment({agreement, email = '', accessToken = '', paymentSetup = ''}) {
  const {user} = useContext(Context);
  const [status, setStatus] = useState(null), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const [method, setMethod] = useState('card'), [authorized, setAuthorized] = useState(false);
  const [variableOptIn, setVariableOptIn] = useState(false), [limit, setLimit] = useState('');
  const requestIds = useRef({});
  const generation = useRef(0);
  const payload = useCallback(async () => ({companyId: agreement.companyId, agreementId: agreement.id,
    email: email || agreement.email || '', accessToken, ...(user?.uid ? await getCallableAuthPayload() : {})}),
  [agreement.companyId, agreement.id, agreement.email, email, accessToken, user?.uid]);
  const refresh = useCallback(async () => {
    const current = ++generation.current;
    setBusy(true); setError('');
    try {
      const result = await httpsCallable(functions, 'manageServiceOnboarding')({...await payload(), action: 'status'});
      if (generation.current === current) setStatus(result.data);
    } catch (e) { if (generation.current === current) setError(e.message || 'Could not check billing setup.'); }
    finally { if (generation.current === current) setBusy(false); }
  }, [payload]);
  useEffect(() => { const requests = generation; refresh(); return () => { requests.current++; }; }, [refresh, agreement.onboardingReadiness, agreement.onboardingRequirePaymentBeforeRouting]);
  async function setup() {
    if (!authorized || busy || (variableOptIn && !validLimit)) return;
    const current = ++generation.current;
    setBusy(true); setError('');
    const choice = `${method}:${variableOptIn ? limitCents : 'fixed'}`;
    requestIds.current[choice] ||= `onboarding_${Date.now()}_${Math.random().toString(16).slice(2)}`;
    try {
      const result = await httpsCallable(functions, 'createServiceOnboardingCheckout')({...await payload(), requestId: requestIds.current[choice], paymentMethodType: method, returnUrl: window.location.href,
        ...(variableOptIn ? { variableAutopayOptIn: true, variableAutopayLimitCents: limitCents } : {})});
      if (generation.current !== current) return;
      if (result.data?.url) window.location.assign(result.data.url);
      else { requestIds.current[choice] = null; await refresh(); }
    } catch (e) {
      if (generation.current === current) {
        setError(['functions/internal', 'functions/unavailable'].includes(e.code)
          ? 'Secure payment setup is temporarily unavailable. Try again or contact your service company.'
          : e.message || 'Could not open secure payment setup.');
        setBusy(false);
      }
    }
  }
  const invoice = status?.config?.collectionMethod === 'invoice';
  const limitCents = /^\d+(\.\d{1,2})?$/.test(limit.trim()) ? Math.round(Number(limit) * 100) : 0;
  const minimum = Math.max(50, Number(agreement.totalAmountCents || agreement.rateAmountCents || 0));
  const validLimit = limitCents >= minimum && limitCents <= 100000000;
  const money = cents => new Intl.NumberFormat('en-US', { style: 'currency', currency: agreement.currency || 'USD' }).format(cents / 100);
  const requiresPayment = status?.paymentRequiredBeforeRouting ?? agreement.onboardingRequirePaymentBeforeRouting === true;
  const [title, message, target, action] = nextSignupStep(status, error, requiresPayment, paymentSetup);
  return <>
    <ServiceAgreementNextStep title={title} target={target} action={action}>{message}</ServiceAgreementNextStep>
    <section id="service-signup-payment" className="mb-5 scroll-mt-4 rounded-lg border border-slate-200 bg-white p-5 shadow-sm" aria-label="Service signup billing">
    <h2 className="text-lg font-bold text-slate-950">Complete service signup</h2>
    {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
    {status?.prorationReviewRequired && <p className="mt-3 text-sm text-amber-800">Your company needs to review the updated first billing period. Contact the office to finish signup.</p>}
    {status?.verificationUrl && !status.billingReady && <a id="onboarding-bank-verification" href={status.verificationUrl} className="mt-3 inline-flex min-h-[44px] items-center rounded-md bg-amber-100 px-3 py-2 text-sm font-semibold text-amber-900">Complete Bank Verification</a>}
    {invoice ? <p className="mt-3 text-sm text-slate-700">{status.billingReady ? 'The office approved invoice billing.' : 'The office is completing your invoice arrangement.'} Your invoice sends on day {status.config.invoiceSendDay}, using the last day in shorter months. Payment terms: {status.config.paymentTerms === 'dueOnReceipt' ? 'due on receipt' : status.config.paymentTerms.replace('net', 'Net ')}.</p>
      : status?.billingReady ? <p className="mt-3 text-sm font-semibold text-emerald-700">{status.variableAutopayLimitCents
        ? `Variable autopay is active up to ${money(status.variableAutopayLimitCents)} per invoice. We email your itemized bill and scheduled date at least 10 days before payment.`
        : 'Billing information and payment authorization are complete.'}</p>
      : <>
        <p className="mt-3 text-sm text-slate-700">Securely add a card or bank account. Monthly service bills follow your signup day, or the last day of a shorter month. Proration applies to office-approved arrangements.</p>
        <label className="mt-4 block text-sm font-semibold">Payment method<select aria-label="Signup payment method" value={method} onChange={e => { setMethod(e.target.value); setAuthorized(false); }} disabled={busy} className="mt-1 min-h-[44px] w-full rounded-md border border-slate-300 p-2 text-base lg:text-sm"><option value="card">Card</option><option value="ach">US bank account</option></select></label>
        {status?.variableAutopayAvailable && <fieldset className="mt-4 rounded-md border border-slate-200 p-3">
          <legend className="px-1 text-sm font-semibold">Automatic payments</legend>
          <label className="flex items-start gap-2 text-sm text-slate-700"><input type="checkbox" checked={variableOptIn} onChange={e => { setVariableOptIn(e.target.checked); setAuthorized(false); }} disabled={busy} className="mt-1" />Include separately billed chemicals in autopay</label>
          <p className="mt-2 text-sm text-slate-600">Choose variable autopay to include chemical usage in your monthly bill. You’ll get an itemized bill and payment date by email at least 10 days before each charge, including the first.</p>
          {variableOptIn && <label className="mt-3 block text-sm font-semibold">Maximum automatic payment per bill
            <input type="text" inputMode="decimal" value={limit} disabled={busy} onChange={e => { setLimit(e.target.value); setAuthorized(false); }}
              className="mt-1 min-h-[44px] w-full rounded-md border border-slate-300 p-2" placeholder={String(minimum / 100)} />
            <span className="mt-1 block text-xs font-normal text-slate-600">Enter at least {money(minimum)}. Bills over this limit go to the office for review and require a separate payment.</span>
          </label>}
        </fieldset>}
        <label className="mt-4 flex items-start gap-2 text-sm text-slate-700"><input type="checkbox" checked={authorized} onChange={e => setAuthorized(e.target.checked)} disabled={busy} className="mt-1" />{variableOptIn
          ? 'I authorize variable automatic payments up to my limit and agree to receive advance payment notices by email.'
          : 'I authorize the first service payment and recurring monthly payments under this agreement. I will review the amount and billing address in secure payment setup.'}</label>
        <button type="button" onClick={setup} disabled={busy || !authorized || !status || status.prorationReviewRequired || (variableOptIn && !validLimit)} className="mt-4 min-h-[44px] w-full rounded-md bg-blue-600 px-4 py-3 text-sm font-semibold text-white disabled:opacity-50">{busy ? 'Checking billing setup…' : 'Continue to Secure Payment Setup'}</button>
        {method === 'ach' && <p className="mt-2 text-sm text-slate-600">Bank verification must finish before billing setup is complete.</p>}
      </>}
    <button type="button" onClick={refresh} disabled={busy} className="mt-3 min-h-[44px] rounded-md border border-slate-300 px-3 py-2 text-sm font-semibold disabled:opacity-50">Refresh signup status</button>
    {status?.variableAutopayConsentText && <details className="mt-4 rounded-md border border-slate-200 p-3 text-sm text-slate-700">
      <summary className="cursor-pointer font-semibold">Variable autopay authorization</summary>
      <p className="mt-2">{status.variableAutopayConsentText}</p>
      <a href={`data:text/plain;charset=utf-8,${encodeURIComponent(status.variableAutopayConsentText)}`} download="drip-drop-autopay-authorization.txt" className="mt-2 inline-block font-semibold text-blue-700 underline">Download authorization</a>
    </details>}
  </section></>;
}
