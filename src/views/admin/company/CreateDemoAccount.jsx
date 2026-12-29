import React, { useState } from 'react';
import { Dialog, DialogPanel, DialogTitle } from '@headlessui/react';
import { httpsCallable } from 'firebase/functions';
import { Link } from 'react-router-dom';
import { functions } from '../../../utils/config';
import { userFacingErrorMessage } from '../../../utils/permissionErrors';

const primary = 'rounded-md bg-[#efb12f] px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-amber-300 disabled:opacity-60';
const secondary = 'rounded-md border border-slate-600 px-4 py-2 text-sm font-medium text-slate-200 hover:bg-slate-800';
const field = 'mt-1 block w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100';

function makeRequest(companyName, ownerName) {
  const bytes = window.crypto.getRandomValues(new Uint8Array(24));
  const password = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('') + '!aA1';
  return { requestId: window.crypto.randomUUID(), companyName, ownerName, password };
}

export default function CreateDemoAccount({ onCreated }) {
  const [open, setOpen] = useState(false);
  const [companyName, setCompanyName] = useState('');
  const [ownerName, setOwnerName] = useState('Demo Owner');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(null);
  const [credentials, setCredentials] = useState(null);
  const [copyStatus, setCopyStatus] = useState('');

  function close() {
    if (submitting) return;
    setOpen(false);
    if (credentials) {
      setCredentials(null);
      setAttempt(null);
      setCompanyName('');
      setOwnerName('Demo Owner');
      setCopyStatus('');
    }
  }

  function updateName(setName, value) {
    setName(value);
    setAttempt(null);
    setError('');
  }

  async function create(event) {
    event.preventDefault();
    if (submitting || !companyName.trim() || !ownerName.trim()) return;
    setSubmitting(true);
    setError('');
    try {
      const request = attempt || makeRequest(companyName.trim(), ownerName.trim());
      setAttempt(request);
      const { data } = await httpsCallable(functions, 'createAdminDemoAccount', { timeout: 120000 })(request);
      setCredentials({ ...data, password: request.password });
      onCreated?.();
    } catch (failure) {
      setError(userFacingErrorMessage(failure, failure.message || 'Could not create the demo account. Try again.'));
    } finally {
      setSubmitting(false);
    }
  }

  async function copyCredentials() {
    try {
      const signIn = new URL('/signIn', window.location.origin);
      await navigator.clipboard.writeText(`${signIn}\nEmail: ${credentials.email}\nPassword: ${credentials.password}`);
      setCopyStatus('Sign-in details copied.');
    } catch {
      setCopyStatus('Copy the email and password from the fields above.');
    }
  }

  return (
    <>
      <button type="button" className={primary} onClick={() => setOpen(true)}>Create demo account</button>
      <Dialog open={open} onClose={close} className="relative z-[70]">
        <div className="fixed inset-0 bg-slate-950/75" aria-hidden="true" />
        <div className="fixed inset-0 overflow-y-auto p-4">
          <div className="flex min-h-full items-center justify-center">
            <DialogPanel className="w-full max-w-lg space-y-4 rounded-xl border border-slate-700 bg-slate-950 p-5 text-slate-100 shadow-xl">
              <DialogTitle className="text-lg font-bold text-[#efb12f]">
                {credentials ? 'Demo account created' : 'Create demo account'}
              </DialogTitle>
              {credentials ? (
                <div className="space-y-4">
                  <p className="text-sm text-slate-300">Save these details before closing. Add demo data from the admin company page and open the demo login in a private window.</p>
                  <label className="block text-sm font-semibold">
                    Sign-in email
                    <input className={field} readOnly value={credentials.email} />
                  </label>
                  <label className="block text-sm font-semibold">
                    Password
                    <input className={`${field} font-mono`} readOnly value={credentials.password} />
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className={secondary} onClick={copyCredentials}>Copy sign-in details</button>
                    <Link className={primary} to={`/admin/company/detail/${credentials.companyId}`}>Open demo company</Link>
                    <button type="button" className={secondary} onClick={close}>Close</button>
                  </div>
                  {copyStatus && <p role="status" className="text-sm text-slate-300">{copyStatus}</p>}
                </div>
              ) : (
                <form onSubmit={create} className="space-y-4">
                  <p className="text-sm text-slate-300">Create a company owner login and a new company hidden from Browse.</p>
                  <label className="block text-sm font-semibold">
                    Company name
                    <input className={field} data-autofocus required maxLength={120} disabled={submitting}
                      value={companyName} onChange={event => updateName(setCompanyName, event.target.value)} />
                  </label>
                  <label className="block text-sm font-semibold">
                    Demo owner name
                    <input className={field} required maxLength={120} disabled={submitting}
                      value={ownerName} onChange={event => updateName(setOwnerName, event.target.value)} />
                  </label>
                  {error && <p role="alert" className="text-sm text-rose-200">{error}</p>}
                  <div className="flex flex-wrap gap-2">
                    <button type="submit" className={primary} disabled={submitting || !companyName.trim() || !ownerName.trim()}>
                      {submitting ? 'Creating demo account…' : attempt && error ? 'Retry creation' : 'Create account'}
                    </button>
                    <button type="button" className={secondary} disabled={submitting} onClick={close}>Cancel</button>
                  </div>
                </form>
              )}
            </DialogPanel>
          </div>
        </div>
      </Dialog>
    </>
  );
}
