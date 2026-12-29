const { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } = require('node:crypto');
const { fail } = require('./companyActor');

const DEV_PROJECT = 'the-pool-app-dev';
const FLAG_ID = 'feature_flag_020';
const WEB_ORIGIN = `https://${DEV_PROJECT}.web.app`;
const CALLBACK_URL = `https://us-central1-${DEV_PROJECT}.cloudfunctions.net/quickBooksSandboxCallback`;
const PREVIEW_PATH = '/company/accounting/quickbooks';
const AUTH_URL = 'https://appcenter.intuit.com/connect/oauth2';
const TOKEN_URL = 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer';
const SANDBOX_URL = 'https://sandbox-quickbooks.api.intuit.com/v3/company';
const hash = value => createHash('sha256').update(value).digest('hex');
const realmId = value => typeof value === 'string' && /^[0-9]{1,32}$/.test(value) ? value : '';

function previewOrigin(value, hostingPreviewOrigin) {
  if (value === hostingPreviewOrigin && /^https:\/\/the-pool-app-dev--[a-z0-9-]+\.web\.app$/.test(hostingPreviewOrigin || '')) return value;
  if (value === `https://${DEV_PROJECT}.firebaseapp.com` || /^http:\/\/(localhost|127\.0\.0\.1):[0-9]{1,5}$/.test(value || '')) return value;
  return WEB_ORIGIN;
}

function authorizationUrl(clientId, state) {
  const url = new URL(AUTH_URL);
  url.search = new URLSearchParams({ client_id: clientId, response_type: 'code', scope: 'com.intuit.quickbooks.accounting', redirect_uri: CALLBACK_URL, state });
  return url.href;
}

function tokenCipher(clientSecret) {
  const key = hkdfSync('sha256', clientSecret, DEV_PROJECT, 'QuickBooks sandbox token storage', 32);
  return {
    seal(value, companyId, realm) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(JSON.stringify([companyId, realm])));
      const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url');
    },
    open(value, companyId, realm) {
      try {
        const packed = Buffer.from(value, 'base64url');
        const decipher = createDecipheriv('aes-256-gcm', key, packed.subarray(0, 12));
        decipher.setAAD(Buffer.from(JSON.stringify([companyId, realm])));
        decipher.setAuthTag(packed.subarray(12, 28));
        return JSON.parse(Buffer.concat([decipher.update(packed.subarray(28)), decipher.final()]).toString());
      } catch {
        fail('failed-precondition', 'Reconnect QuickBooks Sandbox to refresh its authorization.');
      }
    },
  };
}

class QuickBooksResponseError extends Error {
  constructor(status, reconnect = false, faultCode = '') {
    super('QuickBooks Sandbox request failed.');
    this.status = status;
    this.reconnect = reconnect;
    this.faultCode = faultCode;
  }
}

function createSandboxClient(config, fetchRequest = fetch) {
  async function request(url, options) {
    let response;
    try {
      response = await fetchRequest(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(12000) });
    } catch {
      fail('unavailable', 'QuickBooks Sandbox did not respond. Try again.');
    }
    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload || payload.Fault) {
      const code = String(payload?.Fault?.Error?.[0]?.code ?? '');
      throw new QuickBooksResponseError(response.status, payload?.error === 'invalid_grant', /^\d{1,8}$/.test(code) ? code : '');
    }
    return payload;
  }

  async function tokens(body) {
    const response = await request(TOKEN_URL, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: new URLSearchParams(body),
    });
    if (typeof response.access_token !== 'string' || typeof response.refresh_token !== 'string' || !Number.isFinite(response.expires_in) || response.expires_in <= 0) {
      fail('unavailable', 'QuickBooks Sandbox returned an incomplete authorization. Reconnect and try again.');
    }
    return { access: response.access_token, refresh: response.refresh_token, expiresIn: response.expires_in };
  }

  async function read(token, realm, resource, statement) {
    if (!realmId(realm)) fail('failed-precondition', 'Reconnect a valid QuickBooks sandbox company.');
    const url = new URL(`${SANDBOX_URL}/${realm}/${resource}`);
    if (statement) url.searchParams.set('query', statement);
    return request(url, { method: 'GET', headers: { Accept: 'application/json', Authorization: `Bearer ${token}` } });
  }

  async function query(token, realm, entity, statement) {
    const response = await read(token, realm, 'query', statement);
    if (!response.QueryResponse || typeof response.QueryResponse !== 'object' || Array.isArray(response.QueryResponse) || response.QueryResponse.Fault) {
      fail('unavailable', 'QuickBooks Sandbox returned an incomplete preview. Try again.');
    }
    const rows = response.QueryResponse[entity] ?? [];
    if (!Array.isArray(rows)) fail('unavailable', 'QuickBooks Sandbox returned an incomplete preview. Try again.');
    return rows;
  }

  async function getEntity(token, realm, resource, entity) {
    const response = await read(token, realm, resource);
    if (!response[entity] || typeof response[entity] !== 'object') fail('unavailable', 'QuickBooks Sandbox returned incomplete company information.');
    return response[entity];
  }

  async function create(token, realm, entity, body, requestId) {
    if (!realmId(realm) || !['Invoice', 'Customer', 'Item', 'Payment', 'RefundReceipt'].includes(entity) || !/^[a-z0-9-]{1,50}$/.test(requestId)) {
      fail('invalid-argument', 'Choose a valid QuickBooks sandbox request.');
    }
    const url = new URL(`${SANDBOX_URL}/${realm}/${entity.toLowerCase()}`);
    url.searchParams.set('requestid', requestId);
    const response = await request(url, { method: 'POST', body: JSON.stringify(body), headers: {
      Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${token}`,
    } });
    if (!realmId(response[entity]?.Id)) fail('unavailable', 'QuickBooks Sandbox did not confirm the saved record.');
    return response[entity];
  }

  return {
    exchange: code => tokens({ grant_type: 'authorization_code', code, redirect_uri: CALLBACK_URL }),
    refresh: refreshToken => tokens({ grant_type: 'refresh_token', refresh_token: refreshToken }),
    company: (token, realm) => getEntity(token, realm, `companyinfo/${realm}`, 'CompanyInfo'),
    preferences: (token, realm) => getEntity(token, realm, 'preferences', 'Preferences'),
    query, create,
  };
}

module.exports = { DEV_PROJECT, FLAG_ID, WEB_ORIGIN, CALLBACK_URL, PREVIEW_PATH, hash, realmId, previewOrigin, authorizationUrl, tokenCipher, QuickBooksResponseError, createSandboxClient };
