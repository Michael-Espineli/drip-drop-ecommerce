import { clientVerificationPath, safeClientReturnPath } from './clientNavigation';

export const EMAIL_VERIFICATION_PATH = '/verify-email';
export const VERIFICATION_REDIRECT_DELAY = 4000;

function localPath(path, fallback) {
  if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || /[\\\r\n\t]/.test(path)) return fallback;

  const url = new URL(path, 'https://local.invalid');
  if (url.pathname.startsWith('//') || url.pathname.replace(/\/+$/, '').toLowerCase() === EMAIL_VERIFICATION_PATH) return fallback;
  return `${url.pathname}${url.search}${url.hash}`;
}

export function companyVerificationReturnPath(path, fallback = '/company/selector') {
  const destination = localPath(path, fallback);
  return destination.startsWith('/company/') ? destination : fallback;
}

export function verificationReturnPaths(path) {
  const recovery = localPath(path, '/client/verify-email');
  if (recovery.startsWith('/company/')) return { recovery, destination: recovery };
  if (!recovery.startsWith('/client/')) return { recovery: '/client/verify-email', destination: '/client/dashboard' };

  const url = new URL(recovery, 'https://local.invalid');
  if (url.pathname.replace(/\/+$/, '').toLowerCase() !== '/client/verify-email') {
    return { recovery: clientVerificationPath(recovery), destination: recovery };
  }

  const requested = safeClientReturnPath(url.searchParams.get('redirect'));
  return { recovery, destination: localPath(requested, '/client/dashboard') };
}
