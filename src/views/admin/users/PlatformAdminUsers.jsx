import React, { useEffect, useState } from 'react';
import { Dialog, DialogPanel, DialogTitle } from '@headlessui/react';
import { sendPasswordResetEmail } from 'firebase/auth';
import { httpsCallable } from 'firebase/functions';
import { auth, firebaseEnvironment, functions } from '../../../utils/config';

const initialForm = { firstName: '', lastName: '', email: '' };
const inputClass = 'block w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100';
const buttonClass = 'rounded-md bg-[#efb12f] px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-amber-300 disabled:opacity-60';
const secondaryClass = 'rounded-md border border-slate-700 px-3 py-2 text-sm font-semibold text-slate-100 hover:bg-slate-800 disabled:opacity-60';
const dangerClass = 'rounded-md border border-rose-800 px-3 py-2 text-sm font-semibold text-rose-200 hover:bg-rose-950 disabled:opacity-60';
const adminSignInUrl = firebaseEnvironment === 'development'
  ? 'https://the-pool-app-dev.web.app/adminSignIn'
  : 'https://dripdrop-poolapp.com/adminSignIn';

const callAccounts = request => httpsCallable(functions, 'managePlatformAdminAccounts')(request);
const sendSetupEmail = email => sendPasswordResetEmail(auth, email, { url: adminSignInUrl, handleCodeInApp: false });
const statuses = {
  owner: 'Platform owner', active: 'Active', disabled: 'Disabled', pending: 'Awaiting first sign-in', removing: 'Removal in progress',
};

function AccountList({ title, rows, pending = false, canInvite, busy, onResend, onRemove }) {
  return (
    <section aria-label={title} className="space-y-3 rounded-xl border border-slate-800/60 bg-slate-950 p-5 sm:p-6">
      <h2 className="text-lg font-bold text-slate-100">{title}</h2>
      {pending && <p className="text-sm text-slate-400">Invitations stay pending until the recipient first signs in.</p>}
      {rows.length ? (
        <ul className="divide-y divide-slate-800">
          {rows.map(account => (
            <li key={account.uid} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="min-w-0">
                <p className="break-words text-sm font-semibold">{account.name || account.email || 'Admin account'}</p>
                {account.name && account.email && <p className="break-all text-sm text-slate-400">{account.email}</p>}
                <p className="mt-1 text-xs font-semibold text-slate-300">{statuses[account.status]}</p>
              </div>
              {canInvite && account.status !== 'owner' && (
                <div className="flex flex-wrap gap-2">
                  {account.status === 'pending' && (
                    <button type="button" className={secondaryClass} disabled={busy}
                      aria-label={`Resend invite to ${account.email}`} onClick={() => onResend(account)}>Resend invite</button>
                  )}
                  <button type="button" className={dangerClass} disabled={busy} onClick={() => onRemove({ ...account, pending })}
                    aria-label={`${pending ? 'Cancel invitation for' : 'Remove admin access for'} ${account.email || account.name}`}>
                    {account.status === 'removing' ? 'Retry removal' : pending ? 'Cancel invite' : 'Remove access'}
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-slate-400">{pending ? 'No pending invitations.' : 'No current administrators.'}</p>}
    </section>
  );
}

export default function PlatformAdminUsers() {
  const [directory, setDirectory] = useState(null);
  const [directoryError, setDirectoryError] = useState('');
  const [directoryVersion, setDirectoryVersion] = useState(0);
  const [form, setForm] = useState(initialForm);
  const [submitting, setSubmitting] = useState(false);
  const [created, setCreated] = useState(null);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [accountBusy, setAccountBusy] = useState(false);
  const [confirming, setConfirming] = useState(null);
  const [removalError, setRemovalError] = useState('');
  const canInvite = directory?.canInvite === true;
  const busy = submitting || accountBusy;

  function refreshDirectory() {
    setDirectoryVersion(version => version + 1);
  }

  useEffect(() => {
    let active = true;
    callAccounts({ action: 'list' }).then(({ data }) => {
      if (active) {
        setDirectory(data);
        setDirectoryError('');
      }
    }).catch(() => {
      if (active) setDirectoryError('Could not load admin users. Try refreshing the list.');
    });
    return () => { active = false; };
  }, [directoryVersion]);

  async function submit(event) {
    event.preventDefault();
    if (!canInvite || busy) return;
    setSubmitting(true);
    setError('');
    setNotice('');
    let account = created;
    try {
      if (!account) {
        const { data } = await callAccounts({ ...form, action: 'create' });
        account = data;
        setCreated(account);
        refreshDirectory();
        await sendSetupEmail(account.email);
      } else {
        const { data } = await callAccounts({ action: 'resend', uid: account.uid });
        await sendSetupEmail(data.email);
      }
      setSent(true);
    } catch (failure) {
      setError(failure.code?.startsWith('functions/') ? failure.message : account
        ? 'The account is ready. The password setup email could not be sent. Try sending it again.'
        : 'Could not create the admin account. Try again.');
    } finally {
      setSubmitting(false);
    }
  }

  function startAnother() {
    setForm(initialForm);
    setCreated(null);
    setSent(false);
    setError('');
  }

  async function resend(account) {
    if (!canInvite || busy) return;
    setAccountBusy(true);
    setError('');
    setNotice('');
    try {
      const { data } = await callAccounts({ action: 'resend', uid: account.uid });
      await sendSetupEmail(data.email);
      if (created?.uid === account.uid) setSent(true);
      setNotice(`Password setup email resent to ${data.email}.`);
    } catch (failure) {
      setError(failure.code?.startsWith('functions/') ? failure.message : 'Could not resend the setup email. Try again.');
      refreshDirectory();
    } finally {
      setAccountBusy(false);
    }
  }

  function beginRemoval(account) {
    setConfirming(account);
    setRemovalError('');
  }

  async function remove(event) {
    event.preventDefault();
    if (!confirming || !canInvite || busy) return;
    setAccountBusy(true);
    setRemovalError('');
    setError('');
    setNotice('');
    try {
      await callAccounts({ action: confirming.pending ? 'cancel' : 'remove', uid: confirming.uid });
      if (created?.uid === confirming.uid) startAnother();
      setNotice(confirming.pending ? `Invitation cancelled for ${confirming.email}.` : `Admin access removed for ${confirming.email || confirming.name}.`);
      setConfirming(null);
    } catch (failure) {
      setRemovalError(failure.message || 'Could not complete the removal. Try again.');
    } finally {
      setAccountBusy(false);
      refreshDirectory();
    }
  }

  return (
    <div className="min-h-screen bg-slate-900 px-4 py-5 text-slate-100 sm:px-6">
      <div className="max-w-4xl space-y-4">
        <section className="space-y-5 rounded-xl border border-slate-800/60 bg-slate-950 p-5 sm:p-6">
          <h1 className="text-xl font-extrabold tracking-tight text-[#efb12f]">Admin Users</h1>
          {directoryError && <p role="alert" className="text-sm text-rose-200">{directoryError}</p>}
          {error && <p role="alert" className="text-sm text-rose-200">{error}</p>}
          {notice && <p role="status" className="text-sm text-emerald-200">{notice}</p>}
          {!directory && !directoryError && <p role="status" className="text-sm text-slate-400">Loading admin users…</p>}
          {directory && !canInvite && <p className="text-sm text-slate-300">The platform owner can invite additional administrators and remove admin access.</p>}
          {canInvite && (
            <form onSubmit={submit} className="space-y-4">
              {sent ? (
                <p role="status" className="text-sm text-emerald-200">Password setup email sent to {created.email}. They can sign in to Drip Drop Admin after setting their password.</p>
              ) : created ? (
                <p className="text-sm text-slate-300">Admin account for {created.email} is ready for password setup.</p>
              ) : (
                <>
                  <p className="text-sm text-slate-300">Invite someone with a dedicated @dripdrop-poolapp.com or @espinelicapital.com email. This gives them access to the Drip Drop admin workspace.</p>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <label className="space-y-1 text-sm font-semibold">
                      <span>First name</span>
                      <input className={inputClass} required maxLength={80} value={form.firstName} disabled={busy}
                        onChange={event => setForm(current => ({ ...current, firstName: event.target.value }))} />
                    </label>
                    <label className="space-y-1 text-sm font-semibold">
                      <span>Last name</span>
                      <input className={inputClass} required maxLength={80} value={form.lastName} disabled={busy}
                        onChange={event => setForm(current => ({ ...current, lastName: event.target.value }))} />
                    </label>
                  </div>
                  <label className="block space-y-1 text-sm font-semibold">
                    <span>Work email</span>
                    <input type="email" className={inputClass} required maxLength={254} value={form.email} disabled={busy}
                      onChange={event => setForm(current => ({ ...current, email: event.target.value }))} />
                  </label>
                </>
              )}
              {sent ? (
                <button type="button" className={buttonClass} disabled={busy} onClick={startAnother}>Invite another admin</button>
              ) : (
                <button type="submit" className={buttonClass} disabled={busy}>
                  {submitting ? 'Sending invitation…' : created ? 'Retry setup email' : 'Invite admin'}
                </button>
              )}
            </form>
          )}
        </section>
        <div className="flex justify-end">
          <button type="button" className={secondaryClass} disabled={busy} onClick={refreshDirectory}>Refresh admin list</button>
        </div>
        {directory && (
          <>
            <AccountList title="Current admins" rows={directory.admins} canInvite={canInvite} busy={busy} onRemove={beginRemoval} />
            <AccountList title="Pending invitations" rows={directory.pendingInvites} pending canInvite={canInvite} busy={busy}
              onResend={resend} onRemove={beginRemoval} />
          </>
        )}
      </div>
      <Dialog open={Boolean(confirming)} onClose={() => { if (!accountBusy) setConfirming(null); }} className="relative z-[70]">
        <div className="fixed inset-0 bg-slate-950/75" aria-hidden="true" />
        <div className="fixed inset-0 flex items-center justify-center overflow-y-auto p-4">
          <DialogPanel className="w-full max-w-lg space-y-4 rounded-xl border border-slate-700 bg-slate-950 p-5 text-slate-100 shadow-xl">
            <DialogTitle className="text-lg font-bold text-slate-100">
              {confirming?.pending ? 'Cancel invitation?' : 'Remove admin access?'}
            </DialogTitle>
            <p className="text-sm text-slate-300">
              {confirming?.pending ? <>Cancel the pending invitation for <strong>{confirming.email}</strong>.</>
                : <>Remove Drip Drop admin access for <strong>{confirming?.email || confirming?.name}</strong>. Open admin sessions will lose access immediately.</>}
            </p>
            {removalError && <p role="alert" className="text-sm text-rose-200">{removalError}</p>}
            <form onSubmit={remove} className="flex flex-wrap gap-2">
              <button type="button" className={secondaryClass} disabled={accountBusy} onClick={() => setConfirming(null)}>Go back</button>
              <button type="submit" className={dangerClass} disabled={accountBusy}>
                {accountBusy ? 'Removing…' : confirming?.pending ? 'Cancel invitation' : 'Remove admin access'}
              </button>
            </form>
          </DialogPanel>
        </div>
      </Dialog>
    </div>
  );
}
