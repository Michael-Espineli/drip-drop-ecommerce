import React, { useRef, useState } from 'react';
import { httpsCallable } from 'firebase/functions';
import { v4 as uuid } from 'uuid';
import { functions } from '../../utils/config';
import { getCallableAuthPayload } from '../../utils/callableAuth';
import { workspaceButtonClass } from '../workspace/workspaceStyles';

const fileTypes = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png' };
const field = 'mt-1 block w-full rounded-md border border-slate-300 p-2';
const emptyUpload = () => ({ id: uuid(), file: null, signedOn: '', last4: '', redactionConfirmed: false });
const readFile = file => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(',')[1]);
  reader.onerror = () => reject(new Error('The authorization file could not be read.'));
  reader.readAsDataURL(file);
});

export default function CustomerPaymentSetup({ companyId, customerId, agreementId }) {
  const [expanded, setExpanded] = useState(false);
  const [methodType, setMethodType] = useState('card');
  const [authorizationId, setAuthorizationId] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [setupId, setSetupId] = useState(uuid);
  const [url, setUrl] = useState('');
  const [documents, setDocuments] = useState([]);
  const [paymentMethods, setPaymentMethods] = useState(null);
  const [upload, setUpload] = useState(emptyUpload);
  const fileInput = useRef(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  async function call(name, data) {
    const response = await httpsCallable(functions, name)({ ...await getCallableAuthPayload(), companyId, customerId, ...data });
    return response.data;
  }

  async function run(action) {
    setBusy(true);
    setError('');
    setNotice('');
    try { await action(); }
    catch (problem) { setError(problem.message || 'Billing setup could not be completed.'); }
    finally { setBusy(false); }
  }

  function resetLink() {
    setSetupId(uuid());
    setUrl('');
  }

  async function startSetup(event) {
    event.preventDefault();
    await run(async () => {
      const result = await call('createSavedPaymentSetup', {
        ...(agreementId ? { agreementId } : {}), requestId: setupId, paymentMethodType: methodType,
        officeAssisted: true, authorizationConfirmed: confirmed, achAuthorizationId: authorizationId,
        returnUrl: window.location.href,
      });
      setUrl(result.url || '');
      if (!result.url) setNotice('This Stripe session has closed. Refresh saved methods or start a new setup.');
    });
  }

  function refreshDocuments() {
    return run(async () => {
      const result = await call('manageAchAuthorization', { action: 'list' });
      setDocuments(result.documents);
    });
  }

  async function uploadDocument(event) {
    event.preventDefault();
    await run(async () => {
      const { file, signedOn, last4, redactionConfirmed, id } = upload;
      if (!file || !fileTypes[file.type] || file.size > 5 * 1024 * 1024) throw new Error('Choose a PDF, JPEG, or PNG up to 5 MB.');
      const result = await call('manageAchAuthorization', {
        action: 'upload', authorizationId: id, signedOn, last4, redactionConfirmed,
        contentType: file.type, bytes: await readFile(file),
      });
      setDocuments(current => [result.document, ...current.filter(document => document.id !== id)]);
      setUpload(emptyUpload());
      if (fileInput.current) fileInput.current.value = '';
      setNotice('Signed ACH authorization saved.');
    });
  }

  async function downloadDocument(id) {
    await run(async () => {
      const result = await call('manageAchAuthorization', { action: 'download', authorizationId: id });
      const bytes = Uint8Array.from(atob(result.bytes), char => char.charCodeAt(0));
      const fileUrl = URL.createObjectURL(new Blob([bytes], { type: result.contentType }));
      const link = document.createElement('a');
      link.href = fileUrl;
      link.download = `ACH-authorization-${result.signedOn}-${result.last4}.${fileTypes[result.contentType]}`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(fileUrl), 1000);
    });
  }

  const updateUpload = (name, value) => setUpload(current => ({ ...current, [name]: value, id: uuid() }));
  const button = workspaceButtonClass({ tone: 'slate' });

  return <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-lg font-bold text-slate-950">{agreementId ? 'Office-assisted recurring billing' : 'Payment methods and ACH authorizations'}</h2>
      <button type="button" className={button} aria-expanded={expanded} onClick={() => {
        setExpanded(!expanded);
        if (!expanded) refreshDocuments();
      }}>{expanded ? 'Close' : 'Manage payment setup'}</button>
    </div>
    {expanded && <div className="mt-4 space-y-4 text-sm">
      <p className="text-slate-600">Open the Stripe form with the customer to help them enter a card or bank account, or share the link with them. The customer confirms the authorization in Stripe{methodType === 'ach' ? ' and completes bank verification' : ''}.</p>
      {agreementId && <p className="font-semibold text-slate-800">Completing setup starts recurring billing and can collect the first invoice immediately.</p>}
      <form onSubmit={startSetup} className="space-y-3">
        <fieldset disabled={busy} className="space-y-3">
          <label className="block font-semibold">Payment method<select className={field} value={methodType} onChange={event => { setMethodType(event.target.value); resetLink(); }}>
            <option value="card">Credit or debit card</option><option value="ach">US bank account (ACH)</option>
          </select></label>
          {methodType === 'ach' && <label className="block font-semibold">Signed ACH authorization<select required className={field} value={authorizationId} onChange={event => { setAuthorizationId(event.target.value); resetLink(); }}>
            <option value="">{documents.length ? 'Select the matching signed form' : 'Upload a signed form below'}</option>
            {documents.map(item => <option key={item.id} value={item.id}>Account ending {item.last4} · signed {item.signedOn}</option>)}
          </select></label>}
          <label className="flex items-start gap-2"><input type="checkbox" required checked={confirmed} onChange={event => { setConfirmed(event.target.checked); resetLink(); }} />
            {agreementId && methodType === 'ach'
              ? 'The customer asked the office to help with setup, and the signed form covers this agreement’s amount and schedule.'
              : 'The customer asked the office to help set up this payment method.'}
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={workspaceButtonClass()} disabled={!confirmed || (methodType === 'ach' && !authorizationId)}>Create Stripe setup link</button>
            {url && <button type="button" className={button} onClick={resetLink}>Start a new setup</button>}
          </div>
        </fieldset>
      </form>
      {url && <div className="space-y-2 rounded-md bg-slate-50 p-3">
        <a href={url} target="_blank" rel="noreferrer" className="font-semibold text-blue-700 underline">Open Stripe setup with customer</a>
        <label className="block">Link to share with the customer<input className={field} readOnly value={url} onFocus={event => event.target.select()} /></label>
      </div>}
      <div className="space-y-2 border-t border-slate-200 pt-4">
        <button type="button" disabled={busy} className={button} onClick={() => run(async () => setPaymentMethods(await call('listSavedPaymentMethods')))}>Refresh saved methods</button>
        {paymentMethods?.methods.length === 0 && <p className="text-slate-600">No verified payment methods saved yet.</p>}
        {paymentMethods?.methods.map(method => <p key={method.id}>{method.bankName || method.brand || 'Payment method'} ending {method.last4}
          {method.achAuthorizationId && <button type="button" disabled={busy} className="ml-2 text-blue-700 underline" onClick={() => downloadDocument(method.achAuthorizationId)}>Download signed form</button>}</p>)}
        {paymentMethods?.pending.map(attempt => <p key={attempt.id} className="text-amber-800">
          {attempt.status === 'authorizationMismatch' ? 'The bank account did not match the signed form. Choose the matching form and start a new setup.' : 'Bank verification is pending.'}
        </p>)}
      </div>
      <div className="space-y-3 border-t border-slate-200 pt-4">
        <h3 className="font-bold">Signed ACH authorization forms</h3>
        <p className="text-slate-600">Keep the signature and payment terms visible. Permanently redact the routing number and all but the last four digits of the account number before uploading.</p>
        {documents.map(item => <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-slate-50 p-2">
          <span>Account ending {item.last4} · signed {item.signedOn}</span>
          <button type="button" disabled={busy} className="font-semibold text-blue-700 underline" onClick={() => downloadDocument(item.id)}>Download authorization</button>
        </div>)}
        <form onSubmit={uploadDocument}>
          <fieldset disabled={busy} className="space-y-3">
            <label className="block font-semibold">Signed form (PDF, JPEG, or PNG)<input ref={fileInput} type="file" className={field} accept={Object.keys(fileTypes).join(',')} onChange={event => updateUpload('file', event.target.files[0])} /></label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="font-semibold">Date signed<input required type="date" className={field} value={upload.signedOn} onChange={event => updateUpload('signedOn', event.target.value)} /></label>
              <label className="font-semibold">Last four account digits<input required inputMode="numeric" pattern="[0-9]{4}" maxLength={4} className={field} value={upload.last4} onChange={event => updateUpload('last4', event.target.value)} /></label>
            </div>
            <label className="flex items-start gap-2"><input type="checkbox" required checked={upload.redactionConfirmed} onChange={event => updateUpload('redactionConfirmed', event.target.checked)} />I confirmed that the full bank details are redacted.</label>
            <button type="submit" className={button} disabled={!upload.file || !upload.redactionConfirmed}>Save signed authorization</button>
          </fieldset>
        </form>
      </div>
      {busy && <p role="status" className="text-slate-600">Updating billing setup…</p>}
      {error && <p role="alert" className="text-red-700">{error}</p>}
      {notice && <p role="status" className="text-emerald-700">{notice}</p>}
    </div>}
  </section>;
}
