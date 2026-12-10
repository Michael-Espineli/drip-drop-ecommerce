import React, { useContext, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ActionCodeOperation, applyActionCode, checkActionCode, getAuth } from 'firebase/auth';
import { ArrowRightIcon, CheckCircleIcon, EnvelopeIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import { Context } from '../../context/AuthContext';
import { VERIFICATION_REDIRECT_DELAY, verificationReturnPaths } from '../../utils/verificationNavigation';
import EmailVerificationLayout, { verificationPrimaryAction } from './EmailVerificationLayout';

export default function VerifyEmailLink() {
  const { hash } = useLocation();
  const navigate = useNavigate();
  const { refreshAccount } = useContext(Context);
  const params = new URLSearchParams(hash.slice(1));
  const code = params.get('code');
  const { recovery, destination } = verificationReturnPaths(params.get('returnTo'));
  const [status, setStatus] = useState('ready');
  const [error, setError] = useState('');

  useEffect(() => {
    if (status !== 'verified') return undefined;
    const timer = window.setTimeout(() => navigate(destination, { replace: true }), VERIFICATION_REDIRECT_DELAY);
    return () => window.clearTimeout(timer);
  }, [destination, navigate, status]);

  async function verifyEmail() {
    setStatus('verifying');
    setError('');
    try {
      const auth = getAuth();
      const action = await checkActionCode(auth, code);
      if (action.operation !== ActionCodeOperation.VERIFY_EMAIL) {
        setStatus('invalid');
        return;
      }
      await applyActionCode(auth, code);
    } catch (verificationError) {
      if (['auth/expired-action-code', 'auth/invalid-action-code', 'auth/user-disabled', 'auth/user-not-found'].includes(verificationError.code)) {
        setStatus('invalid');
      } else {
        setStatus('ready');
        setError('We couldn’t verify your email. Please try again.');
      }
      return;
    }

    try {
      await refreshAccount();
    } catch {
      // Firebase has applied the code even if refreshing this browser's session fails.
    }
    setStatus('verified');
  }

  if (!code || status === 'invalid') {
    return (
      <EmailVerificationLayout title="Verification link unavailable" icon={ExclamationTriangleIcon} tone="error">
        <p className="text-sm text-gray-600">This link may have expired or already been used. Return to verification to check your account or request a new link.</p>
        <Link to={recovery} replace className={verificationPrimaryAction}>Back to verification</Link>
      </EmailVerificationLayout>
    );
  }

  if (status === 'verified') {
    return (
      <EmailVerificationLayout title="Email verified" icon={CheckCircleIcon} tone="success">
        <p role="status" className="text-sm text-gray-600">You’ll return to the page you started from in a moment.</p>
        <Link to={destination} replace className={verificationPrimaryAction}>
          Return to the original page <ArrowRightIcon aria-hidden="true" className="h-4 w-4" />
        </Link>
      </EmailVerificationLayout>
    );
  }

  return (
    <EmailVerificationLayout title="Verify your email" icon={EnvelopeIcon}>
      <p className="text-sm text-gray-600">Confirm your email address to continue to Drip Drop.</p>
      <button type="button" className={verificationPrimaryAction} disabled={status === 'verifying'} onClick={verifyEmail}>
        {status === 'verifying' ? 'Verifying…' : 'Verify my email'}
      </button>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    </EmailVerificationLayout>
  );
}
