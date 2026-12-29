const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');
const { FieldValue, Timestamp } = require('firebase-admin/firestore');
const { companyActor, documentId, fail } = require('./companyActor');
const { hasPlatformAdminAccess } = require('./platformAccess');
const {
  API_PATH, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE, REQUESTS_PER_MINUTE, MAX_KEYS, openapi, routes, scopes,
} = require('./developerApiContract');
const { date, id, readCompanyPage, text } = require('./developerApiResources');
const { USAGE_COLLECTION, usageForTime, validateReadLimits, meterRead } = require('./developerApiUsage');

const FLAG_ID = 'feature_flag_025';
const MANAGE_PERMISSION = '930';
const KEY_ID = /^[a-f0-9]{24}$/;
const BEARER = /^Bearer (ddk_([a-f0-9]{24})\.[A-Za-z0-9_-]{43})$/i;
const digest = key => createHash('sha256').update(key).digest('hex');

function publicKey(id, record) {
  return {
    id, name: record.name, scopes: record.scopes, lastFour: record.lastFour,
    createdAt: date(record.createdAt)?.toISOString() ?? null,
    rotatedAt: date(record.rotatedAt)?.toISOString() ?? null,
    lastUsedAt: date(record.lastUsedAt)?.toISOString() ?? null,
  };
}

function issueKey(keyId) {
  const secret = `ddk_${keyId}.${randomBytes(32).toString('base64url')}`;
  return { secret, verification: { digest: digest(secret), lastFour: secret.slice(-4) } };
}

const apiEnabled = (flag, company) => flag.data()?.enabled === true && company?.apiAccessEnabled === true;

const badQuery = message => Object.assign(new Error(message), { apiStatus: 400, apiCode: 'invalid_query' });

function pageOptions(query, path, companyId, route) {
  const allowed = route.collection ? ['limit', 'cursor', ...(route.incremental ? ['updatedSince'] : [])] : [];
  if (Object.keys(query).some(name => !allowed.includes(name))) throw badQuery('Unsupported query parameter.');
  const { limit, cursor, updatedSince } = query;
  const size = limit === undefined ? DEFAULT_PAGE_SIZE : Number(limit);
  if (limit !== undefined && (typeof limit !== 'string' || !/^\d{1,3}$/.test(limit) || size < 1 || size > MAX_PAGE_SIZE)) {
    throw badQuery(`Use a limit between 1 and ${MAX_PAGE_SIZE}.`);
  }
  const since = typeof updatedSince === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(updatedSince)
    ? date(updatedSince) : null;
  if (updatedSince !== undefined && (!since || since.toISOString().slice(0, 19) !== updatedSince.slice(0, 19))) {
    throw badQuery('Use a UTC date and time for updatedSince, such as 2026-01-01T00:00:00Z.');
  }

  const cursorScope = JSON.stringify([companyId, path, since?.toISOString() ?? null]);
  let after;
  if (cursor !== undefined) {
    if (typeof cursor !== 'string' || !/^[\w-]{1,4000}$/.test(cursor)) throw badQuery('Invalid cursor.');
    try {
      const [scope, value] = JSON.parse(Buffer.from(cursor, 'base64url').toString());
      if (scope !== cursorScope || !id(value) || Buffer.byteLength(value) > 1500 || value === '.' || value === '..') {
        throw badQuery('Invalid cursor.');
      }
      after = value;
    } catch {
      throw badQuery('Invalid cursor for this endpoint and filter.');
    }
  }
  return { size, since, after, cursorScope };
}

function createDeveloperApi(db, { now = Date.now } = {}) {
  const keys = db.collection('developerApiKeys');
  const companyUsage = db.collection(USAGE_COLLECTION);
  const flag = db.collection('featureFlags').doc(FLAG_ID);

  async function setCompanyAccess(request) {
    const caller = request.auth;
    if (!caller?.uid) fail('unauthenticated', 'Sign in first.');
    const companyId = documentId(request.data?.companyId, 'Company');
    const { action = 'setAccess', apiAccessEnabled } = request.data;
    if (!['setAccess', 'getUsage', 'setReadLimits'].includes(action)) fail('invalid-argument', 'Choose a company API administration action.');
    if (action === 'setAccess' && typeof apiAccessEnabled !== 'boolean') {
      fail('invalid-argument', 'Choose whether this company has API access.');
    }
    const company = db.collection('companies').doc(companyId);
    return db.runTransaction(async transaction => {
      if (!(await hasPlatformAdminAccess(caller.uid, caller.token ?? {}, db, transaction))) {
        fail('permission-denied', 'Only platform admins can manage company API access and usage.');
      }
      const target = await transaction.get(company);
      if (!target.exists) fail('not-found', 'Company not found.');
      if (action !== 'setAccess') {
        const ref = companyUsage.doc(companyId);
        const usage = (await transaction.get(ref)).data() || {};
        if (action === 'getUsage') return { usage: usageForTime(usage, now()) };
        const readLimits = validateReadLimits(request.data.readLimits);
        transaction.set(ref, { readLimits, limitsUpdatedAt: FieldValue.serverTimestamp(), limitsUpdatedBy: caller.uid }, { merge: true });
        return { usage: usageForTime({ ...usage, readLimits }, now()) };
      }
      const admin = await transaction.get(db.collection('users').doc(caller.uid));
      transaction.update(company, {
        apiAccessEnabled,
        updatedAt: FieldValue.serverTimestamp(),
        adminFlagsUpdatedAt: FieldValue.serverTimestamp(),
        adminFlagsUpdatedBy: caller.uid,
        adminFlagsUpdatedByName: admin.data()?.name || admin.data()?.displayName || '',
      });
      return { company: { apiAccessEnabled } };
    });
  }

  async function manage(request) {
    if (!request.auth?.uid) fail('unauthenticated', 'Sign in first.');
    const input = request.data || {};
    const { action } = input;
    if (!['list', 'create', 'rotate', 'revoke'].includes(action)) fail('invalid-argument', 'Choose an API key action.');
    const companyId = documentId(input.companyId, 'Company');
    const companyKeys = keys.where('companyId', '==', companyId);

    return db.runTransaction(async transaction => {
      const actor = await companyActor(db, transaction, companyId, request.auth.uid, request.auth.token, {
        allowPlatformAdmin: false,
      });
      if (actor.company.ownerId !== actor.uid && !actor.permissions.includes(MANAGE_PERMISSION)) {
        fail('permission-denied', 'Manage API Integrations permission is required.');
      }
      if (!apiEnabled(await transaction.get(flag), actor.company)) {
        fail('failed-precondition', 'Developer Mode is disabled for this company.');
      }

      if (action === 'list') {
        const { docs } = await transaction.get(companyKeys.limit(MAX_KEYS));
        return {
          keys: docs.map(doc => publicKey(doc.id, doc.data())).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')),
          openapi, scopes, maxKeys: MAX_KEYS,
        };
      }

      if (action === 'create') {
        const name = typeof input.name === 'string' ? input.name.trim() : '';
        if (!name || name.length > 80) fail('invalid-argument', 'Enter an integration name of up to 80 characters.');
        if (!Array.isArray(input.scopes) || !input.scopes.length || input.scopes.length > scopes.length ||
            input.scopes.some(scope => !scopes.includes(scope))) {
          fail('invalid-argument', 'Choose at least one read scope.');
        }
        const existing = await transaction.get(companyKeys.limit(MAX_KEYS));
        if (existing.size >= MAX_KEYS) fail('resource-exhausted', `Revoke an old key before creating more than ${MAX_KEYS} keys.`);
        const keyId = randomBytes(12).toString('hex');
        const { secret, verification } = issueKey(keyId);
        const record = {
          ...verification, companyId, name, scopes: [...new Set(input.scopes)],
          createdAt: Timestamp.fromMillis(now()), createdBy: actor.uid,
        };
        transaction.create(keys.doc(keyId), record);
        return { key: publicKey(keyId, record), secret };
      }

      if (typeof input.keyId !== 'string' || !KEY_ID.test(input.keyId)) fail('invalid-argument', 'Choose a valid API key.');
      const keyRef = keys.doc(input.keyId);
      const record = (await transaction.get(keyRef)).data();
      if (record?.companyId !== companyId) fail('not-found', 'API key not found.');
      if (action === 'revoke') {
        transaction.delete(keyRef);
        return { revoked: true };
      }
      const { secret, verification } = issueKey(input.keyId);
      const updates = {
        ...verification, rotatedAt: Timestamp.fromMillis(now()), rotatedBy: actor.uid,
        lastUsedAt: null, rateWindow: null, rateCount: 0,
      };
      transaction.update(keyRef, updates);
      return { key: publicKey(input.keyId, { ...record, ...updates }), secret };
    });
  }

  async function handle(req, res) {
    const error = (status, code, message) => res.status(status).json({ error: { code, message } });
    res.set('Cache-Control', 'private, no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    const path = req.path.startsWith(`${API_PATH}/`) ? req.path.slice(API_PATH.length) : '';
    const route = routes[path];
    if (!route) return error(404, 'not_found', 'API endpoint not found.');
    if (req.method !== 'GET') {
      res.set('Allow', 'GET');
      return error(405, 'method_not_allowed', 'This endpoint accepts GET requests.');
    }

    try {
      const token = BEARER.exec(req.get('authorization') ?? '');
      if (!token) {
        res.set('WWW-Authenticate', 'Bearer');
        return error(401, 'invalid_key', 'A valid API key is required.');
      }
      const keyRef = keys.doc(token[2]);
      const providedDigest = Buffer.from(digest(token[1]), 'hex');
      const access = await db.runTransaction(async transaction => {
        const key = (await transaction.get(keyRef)).data();
        if (!key?.companyId || !/^[a-f0-9]{64}$/.test(key.digest ?? '') ||
            !timingSafeEqual(providedDigest, Buffer.from(key.digest, 'hex'))) return { status: 401 };
        const company = db.collection('companies').doc(key.companyId);
        const [globalFlag, companySnapshot] = await Promise.all([transaction.get(flag), transaction.get(company)]);
        if (!apiEnabled(globalFlag, companySnapshot.data())) return { status: 403, code: 'api_disabled' };
        if (!Array.isArray(key.scopes) || !key.scopes.includes(route.scope)) return { status: 403, code: 'scope_required' };

        const options = pageOptions(req.query ?? {}, path, company.id, route);
        const currentTime = now();
        const rateWindow = Math.floor(currentTime / 60000);
        const used = key.rateWindow === rateWindow ? key.rateCount || 0 : 0;
        if (used >= REQUESTS_PER_MINUTE) {
          return { status: 429, code: 'rate_limit', retryAfter: 60 - Math.floor((currentTime % 60000) / 1000) };
        }
        const usageRef = companyUsage.doc(company.id);
        const meter = meterRead((await transaction.get(usageRef)).data(), currentTime);
        if (meter.retryAfter) return { status: 429, code: 'company_read_limit', retryAfter: meter.retryAfter };
        transaction.set(usageRef, { periods: meter.periods }, { merge: true });
        transaction.update(keyRef, { rateWindow, rateCount: used + 1, lastUsedAt: FieldValue.serverTimestamp() });
        return { company, options, record: companySnapshot.data() };
      });

      if (access.status === 401) {
        res.set('WWW-Authenticate', 'Bearer');
        return error(401, 'invalid_key', 'A valid API key is required.');
      }
      if (access.status === 403) return error(403, access.code,
        access.code === 'api_disabled' ? 'API access is disabled for this company.' : 'This API key lacks the required scope.');
      if (access.status === 429) {
        res.set('Retry-After', String(access.retryAfter));
        return error(429, access.code, access.code === 'company_read_limit'
          ? 'This company reached an API read limit. Try again after the Retry-After interval.'
          : 'Too many requests. Try again after the Retry-After interval.');
      }

      const response = route.collection ? await readCompanyPage(access.company, route.collection, access.options) : {
        id: access.company.id,
        name: text(access.record.name || access.record.companyName || access.record.displayName) || 'Drip Drop company',
      };
      return res.json(response);
    } catch (cause) {
      if (cause.apiStatus) return error(cause.apiStatus, cause.apiCode, cause.message);
      console.error('Developer API request failed', { path, code: cause.code || 'internal' });
      return error(500, 'internal', 'Could not complete the API request.');
    }
  }

  return { manage, handle, setCompanyAccess };
}

module.exports = { createDeveloperApi };
