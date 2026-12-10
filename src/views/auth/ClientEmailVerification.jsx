import { userFacingErrorMessage } from '../../utils/permissionErrors';
import React, { useContext, useEffect, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { getAuth, signOut } from 'firebase/auth';
import { EnvelopeIcon } from '@heroicons/react/24/outline';
import { sendClientEmailVerification } from '../../utils/accountEmails';
import { Context } from '../../context/AuthContext';
import { clientVerificationPath, safeClientReturnPath } from '../../utils/clientNavigation';
import EmailVerificationLayout, { verificationPrimaryAction, verificationSecondaryAction } from './EmailVerificationLayout';

export default function ClientEmailVerification() {
  const {
    user,
    refreshAccount
  } = useContext(Context);
  const [params] = useSearchParams();
  const destination = safeClientReturnPath(params.get('redirect'));
  const verificationPath = clientVerificationPath(destination);
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState(''),
    [error, setError] = useState('');
  const [sentAt, setSentAt] = useState(0),
    [verified, setVerified] = useState(false);
  useEffect(() => {
    if (!user?.uid || user.emailVerified) return undefined;
    let active = true;
    const refresh = async () => {
      try { if (await refreshAccount()) { if (active) setVerified(true); } } catch (_) { /* The check button offers an explicit retry. */ }
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => { active = false; window.removeEventListener('focus', refresh); };
  }, [user?.uid, user?.emailVerified, refreshAccount]);
  const check = async () => {
    setBusy(true);
    setError('');
    try {
      if (await refreshAccount()) setVerified(true);else setMessage('Open the verification link in your email, then check again.');
    } catch (_) {
      setError(userFacingErrorMessage(_, 'We could not check verification. Please try again.'));
    } finally {
      setBusy(false);
    }
  };
  const resend = async () => {
    if (Date.now() - sentAt < 60000) {
      setMessage('A verification email was just sent. Please check your inbox or wait a minute.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await sendClientEmailVerification(getAuth(), verificationPath);
      setSentAt(Date.now());
      setMessage('Verification email sent. Check your inbox and spam folder.');
    } catch (_) {
      setError(userFacingErrorMessage(_, 'We could not send the email. Please wait a minute and try again.'));
    } finally {
      setBusy(false);
    }
  };
  if (verified || user?.emailVerified) return <Navigate to={destination} replace />;

  return (
    <EmailVerificationLayout title="Verify your email" icon={EnvelopeIcon}>
      {user ? (
        <>
          <p className="text-sm text-gray-600">Open the verification link we sent to <strong className="break-all">{user.email}</strong> to continue.</p>
          <div className="space-y-3">
            <button type="button" disabled={busy} onClick={check} className={verificationPrimaryAction}>{busy ? 'Checking…' : 'I verified my email'}</button>
            <button type="button" disabled={busy} onClick={resend} className={verificationSecondaryAction}>Resend verification email</button>
            <button type="button" onClick={() => signOut(getAuth())} className="min-h-[44px] text-sm font-semibold text-blue-700 hover:underline">Use a different account</button>
          </div>
        </>
      ) : (
        <Link to={`/homeownerSignIn?redirect=${encodeURIComponent(verificationPath)}`} className={verificationPrimaryAction}>Sign in to continue</Link>
      )}
      {message && <p role="status" className="text-sm text-gray-600">{message}</p>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    </EmailVerificationLayout>
  );
}
