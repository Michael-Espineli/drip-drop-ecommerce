const { createCipheriv, createDecipheriv, createHash, randomBytes } = require('node:crypto');
const { clean, emailAddress, readMail, MAX_MAIL_BYTES, MAX_PDF_BYTES } = require('./emailWorkflowParsing');
const { MURDOCK_HQ_LEAD_SENDER } = require('./murdockHqLeadEmail');

const READ_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const API_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SEARCH = {
  quickBooksEstimates: 'from:quickbooks@notification.intuit.com subject:estimate subject:approved',
  alphaReceipts: 'from:awspoolsupply.com {subject:invoice subject:credit subject:return}',
  murdockHqLeads: `from:${MURDOCK_HQ_LEAD_SENDER} {subject:"New Lead" subject:"New Contact Inquiry"}`,
};

function normalizeMailboxPolicy(value) {
  const policy = clean(value, 500).toLowerCase();
  if (policy.startsWith('@')) return emailAddress('mailbox' + policy) ? policy : '';
  return emailAddress(policy);
}

function gmailMailboxAllowed(policy, mailbox) {
  const address = emailAddress(mailbox);
  if (!address || !policy) return false;
  return policy.startsWith('@') ? address.slice(address.lastIndexOf('@')) === policy : address === policy;
}

function gmailPilotConfig(env, projectId) {
  const origin = env.EMAIL_WORKFLOW_GMAIL_APP_ORIGIN?.trim();
  if (!/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(origin || '') || !/^[a-z0-9-]+$/.test(projectId || '')) {
    return { mailboxes: {} };
  }
  let mailboxes = {};
  try {
    mailboxes = Object.fromEntries(Object.entries(JSON.parse(env.EMAIL_WORKFLOW_GMAIL_MAILBOXES || '{}'))
      .map(([id, mailbox]) => [id, normalizeMailboxPolicy(mailbox)])
      .filter(([id, policy]) => /^[a-z0-9_-]{1,150}$/i.test(id) && policy));
  } catch {
    // A missing or invalid pilot configuration leaves Gmail unavailable.
  }
  return {
    mailboxes, origin,
    redirectUri: `https://us-central1-${projectId}.cloudfunctions.net/companyGmailOAuthCallback`,
  };
}

function gmailCredentials(secret) {
  const { clientId, clientSecret, encryptionKey } = JSON.parse(secret);
  const key = Buffer.from(encryptionKey || '', 'base64');
  if (!clientId?.endsWith('.apps.googleusercontent.com') || !clientSecret || key.length !== 32) {
    throw new Error('Invalid Gmail integration configuration');
  }
  return { clientId, clientSecret, key };
}

function sealRefreshToken(token, key, companyId) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(companyId));
  const encrypted = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
}

function openRefreshToken(sealed, key, companyId) {
  const bytes = Buffer.from(sealed, 'base64url');
  const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  cipher.setAAD(Buffer.from(companyId));
  cipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8');
}

function authorizationUrl({ clientId, redirectUri, state, verifier, mailboxPolicy }) {
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  const domainPolicy = mailboxPolicy.startsWith('@');
  url.search = new URLSearchParams({
    client_id: clientId, redirect_uri: redirectUri, state, response_type: 'code',
    scope: READ_SCOPE, access_type: 'offline', prompt: domainPolicy ? 'select_account consent' : 'consent',
    ...(domainPolicy ? {} : { login_hint: mailboxPolicy }),
    code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  });
  return url.toString();
}

function createGmailApi(fetcher = fetch) {
  async function json(url, options) {
    const response = await fetcher(url, { ...options, signal: AbortSignal.timeout(12_000) });
    const data = await response.json();
    if (!response.ok) {
      const error = new Error('Google request failed');
      error.status = response.status;
      error.reconnect = response.status === 401 || data.error === 'invalid_grant';
      throw error;
    }
    return data;
  }

  function token(credentials, fields) {
    return json(TOKEN_URL, {
      method: 'POST',
      body: new URLSearchParams({ client_id: credentials.clientId, client_secret: credentials.clientSecret, ...fields }),
    });
  }

  function gmail(path, accessToken) {
    return json(API_BASE + path, { headers: { Authorization: `Bearer ${accessToken}` } });
  }

  return {
    authorize: (credentials, code, verifier, redirectUri) => token(credentials, {
      grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri,
    }),
    refresh: (credentials, refreshToken) => token(credentials, {
      grant_type: 'refresh_token', refresh_token: refreshToken,
    }),
    async revoke(refreshToken) {
      const response = await fetcher('https://oauth2.googleapis.com/revoke', {
        method: 'POST', body: new URLSearchParams({ token: refreshToken }), signal: AbortSignal.timeout(12_000),
      });
      if (!response.ok && (response.status !== 400 || (await response.json()).error !== 'invalid_token')) {
        throw new Error('Google token revocation failed');
      }
    },
    profile: (accessToken) => gmail('/profile', accessToken),
    list: (accessToken, type, after, before, pageToken) => {
      const query = new URLSearchParams({
        q: `${SEARCH[type]} after:${Math.floor(after / 1000) - 1} before:${Math.ceil(before / 1000)}`,
        maxResults: '50',
      });
      if (pageToken) query.set('pageToken', pageToken);
      return gmail('/messages?' + query, accessToken);
    },
    message: (accessToken, id) => gmail(`/messages/${encodeURIComponent(id)}?format=full`, accessToken),
    attachment: (accessToken, messageId, attachmentId) => gmail(
      `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`, accessToken,
    ),
  };
}

function gmailDkim(headers) {
  const googleResults = headers.filter(({ name, value }) => name.toLowerCase() === 'authentication-results'
    && /^\s*mx\.google\.com\s*;/i.test(value));
  if (googleResults.length !== 1) return '';
  return googleResults[0].value.split(';').flatMap(result => {
    const match = result.match(/^\s*dkim\s*=\s*pass\s+(?:[^;]*?\s)?header\.(?:i|d)\s*=\s*(?:[^\s@;]*@)?([a-z0-9.-]+)(?=\s|$)/i);
    return match ? [`{@${match[1]} : pass}`] : [];
  }).join('');
}

function gmailMessageContent(message, api, token) {
  const { payload, labelIds = [] } = message;
  if (!payload || message.sizeEstimate > MAX_MAIL_BYTES
    || labelIds.some(label => ['SPAM', 'TRASH', 'DRAFT', 'SENT'].includes(label))) return null;
  const headers = payload.headers || [];
  const header = (name) => headers.find(item => item.name.toLowerCase() === name)?.value || '';
  const bodies = {};
  const files = [];
  const visit = (part) => {
    const body = part.body || {};
    if (part.filename || part.mimeType === 'application/pdf') {
      if (files.length < 2 && body.size <= MAX_PDF_BYTES
        && (part.mimeType === 'application/pdf' || /\.pdf$/i.test(part.filename))) {
        files.push({ name: clean(part.filename, 150) || 'invoice.pdf', body });
      }
      return;
    }
    if (!bodies[part.mimeType] && ['text/plain', 'text/html'].includes(part.mimeType) && body.size <= 500_000) {
      const contentType = part.headers?.find(({ name }) => name.toLowerCase() === 'content-type')?.value;
      const charset = contentType?.match(/\bcharset\s*=\s*["']?([\w.-]+)/i)?.[1] || 'utf-8';
      bodies[part.mimeType] = { body, charset };
    }
    if (part.mimeType?.startsWith('multipart/')) part.parts?.forEach(visit);
  };
  visit(payload);

  const readPart = async (body, maxBytes) => {
    if (!body) return Buffer.alloc(0);
    const data = (body.attachmentId ? await api.attachment(token, message.id, body.attachmentId) : body).data || '';
    if (data.length > Math.ceil(maxBytes * 4 / 3) + 4) return Buffer.alloc(0);
    return Buffer.from(data, 'base64url');
  };
  const readText = async (part) => {
    if (!part) return '';
    const bytes = await readPart(part.body, 500_000);
    try {
      return new TextDecoder(part.charset).decode(bytes);
    } catch {
      return bytes.toString('utf8');
    }
  };

  return {
    async readMail() {
      const [html, text] = await Promise.all([readText(bodies['text/html']), readText(bodies['text/plain'])]);
      return readMail({
        from: header('from'), subject: header('subject'), html, text,
        headers: `Message-ID: ${header('message-id')}`, dkim: gmailDkim(headers),
      });
    },
    async readAttachments() {
      const attachments = await Promise.all(files.map(async ({ name, body }) => ({ name, buffer: await readPart(body, MAX_PDF_BYTES) })));
      return attachments.filter(({ buffer }) => buffer.length <= MAX_PDF_BYTES && buffer.subarray(0, 5).toString() === '%PDF-');
    },
  };
}

module.exports = {
  READ_SCOPE, authorizationUrl, createGmailApi, gmailCredentials, gmailMailboxAllowed, gmailMessageContent, gmailPilotConfig,
  openRefreshToken, sealRefreshToken,
};
