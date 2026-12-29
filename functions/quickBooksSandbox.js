const { randomBytes, randomUUID } = require('node:crypto');
const { onCall, onRequest } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { defineJsonSecret } = require('firebase-functions/params');
const { warn } = require('firebase-functions/logger');
const { billingActor } = require('./billingAccess');
const { documentId, fail } = require('./companyActor');
const { HttpsError } = require('./appErrors');
const { millis } = require('./billingMath');
const {
  DEV_PROJECT, FLAG_ID, WEB_ORIGIN, PREVIEW_PATH, hash, realmId, previewOrigin, authorizationUrl, tokenCipher,
  QuickBooksResponseError, createSandboxClient,
} = require('./quickBooksSandboxClient');
const { browse, compareBackfill } = require('./quickBooksSandboxPreview');
const { createSandboxEstimateManager } = require('./quickBooksSandboxEstimates');
const { createSandboxRecordReview } = require('./quickBooksSandboxReviews');

const oauthSecret = defineJsonSecret('QUICKBOOKS_SANDBOX_OAUTH');
const connections = 'quickBooksSandboxConnections';
const states = 'quickBooksSandboxOAuthStates';
const directReader = { get: ref => ref.get() };

function createQuickBooksSandbox({ db, project, getConfig, hostingPreviewOrigin, provider = createSandboxClient, now = Date.now }) {
  function checkedConfig() {
    const config = getConfig();
    if (!config?.clientId || !config?.clientSecret) fail('failed-precondition', 'QuickBooks Sandbox OAuth is not configured in development Firebase.');
    return config;
  }

  async function enabled(reader) {
    if (project !== DEV_PROJECT) return false;
    const flag = await reader.get(db.collection('featureFlags').doc(FLAG_ID));
    return flag.data()?.enabled === true;
  }

  async function authorize(companyId, uid, reader = directReader) {
    if (project !== DEV_PROJECT) fail('failed-precondition', 'The QuickBooks Sandbox preview is available in development.');
    const actor = await billingActor(db, reader, companyId, uid);
    if (!(await enabled(reader))) fail('permission-denied', 'The QuickBooks Sandbox preview is disabled.');
    return actor;
  }

  async function status(request) {
    const companyId = documentId(request.data?.companyId, 'Company');
    await authorize(companyId, request.auth?.uid);
    const connection = (await db.collection(connections).doc(companyId).get()).data();
    return { connected: Boolean(connection?.credentials), reconnectRequired: connection?.reconnectRequired === true, companyName: connection?.companyName || '' };
  }

  async function start(request) {
    const companyId = documentId(request.data?.companyId, 'Company');
    const uid = request.auth?.uid;
    await authorize(companyId, uid);
    const config = checkedConfig();
    const state = randomBytes(32).toString('base64url');
    const stateId = hash(state);
    const connectionRef = db.collection(connections).doc(companyId);
    await db.runTransaction(async tx => {
      await authorize(companyId, uid, tx);
      const previous = (await tx.get(connectionRef)).data()?.pendingState;
      if (previous) tx.delete(db.collection(states).doc(previous));
      tx.set(connectionRef, { pendingState: stateId }, { merge: true });
      tx.create(db.collection(states).doc(stateId), { companyId, uid, origin: previewOrigin(request.data?.origin, hostingPreviewOrigin), expiresAt: new Date(now() + 600000) });
    });
    return { url: authorizationUrl(config.clientId, state) };
  }

  async function callback(params) {
    let origin = WEB_ORIGIN;
    let result = 'failed';
    try {
      if (project !== DEV_PROJECT || typeof params.state !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(params.state)) return callbackLocation(origin, result);
      const stateId = hash(params.state);
      const stateRef = db.collection(states).doc(stateId);
      const saved = await db.runTransaction(async tx => {
        const row = (await tx.get(stateRef)).data();
        if (!row) return null;
        tx.delete(stateRef);
        return row;
      });
      if (!saved) return callbackLocation(origin, result);
      origin = previewOrigin(saved.origin, hostingPreviewOrigin);
      if (millis(saved.expiresAt) <= now()) return callbackLocation(origin, result);
      await authorize(saved.companyId, saved.uid);
      const connectionRef = db.collection(connections).doc(saved.companyId);
      const existing = (await connectionRef.get()).data();
      if (existing?.pendingState !== stateId) return callbackLocation(origin, result);
      if (params.error === 'access_denied') return callbackLocation(origin, 'canceled');
      const realm = realmId(params.realmId);
      if (!realm || typeof params.code !== 'string' || !params.code || params.code.length > 4096) return callbackLocation(origin, result);
      if (existing.realm && existing.realm !== realm) return callbackLocation(origin, 'different-company');
      const config = checkedConfig();
      const client = provider(config);
      const tokens = await client.exchange(params.code);
      const [company, preferences] = await Promise.all([client.company(tokens.access, realm), client.preferences(tokens.access, realm)]);
      const credentials = tokenCipher(config.clientSecret).seal(tokens, saved.companyId, realm);
      await db.runTransaction(async tx => {
        await authorize(saved.companyId, saved.uid, tx);
        const connection = (await tx.get(connectionRef)).data();
        if (connection?.pendingState !== stateId) fail('aborted', 'Start QuickBooks Sandbox authorization again.');
        tx.set(connectionRef, {
          realm, credentials, companyName: company.CompanyName || company.LegalName || 'QuickBooks Sandbox',
          homeCurrency: preferences.CurrencyPrefs?.HomeCurrency?.value || '', pendingState: '', connectionId: randomUUID(),
          accessExpiresAt: now() + tokens.expiresIn * 1000, reconnectRequired: false, refreshId: '', refreshUntil: 0,
        });
      });
      result = 'connected';
    } catch (error) {
      if (error instanceof QuickBooksResponseError && error.status === 403) result = 'sandbox-required';
    }
    return callbackLocation(origin, result);
  }

  async function getSession(companyId, config, client) {
    const ref = db.collection(connections).doc(companyId);
    const cipher = tokenCipher(config.clientSecret);
    const refreshId = randomUUID();
    const session = await db.runTransaction(async tx => {
      const connection = (await tx.get(ref)).data();
      if (!connection?.credentials || connection.reconnectRequired) fail('failed-precondition', 'Connect or reconnect QuickBooks Sandbox before previewing records.');
      const tokens = cipher.open(connection.credentials, companyId, connection.realm);
      if (connection.accessExpiresAt > now() + 60000) return { connection, tokens, refresh: false };
      if (connection.refreshUntil > now()) fail('aborted', 'QuickBooks Sandbox authorization is refreshing. Try again shortly.');
      tx.update(ref, { refreshId, refreshUntil: now() + 45000 });
      return { connection, tokens, refresh: true };
    });
    const { connection, tokens } = session;
    if (!session.refresh) return { connection, token: tokens.access };

    let rotated;
    try {
      rotated = await client.refresh(tokens.refresh);
    } catch (error) {
      const reconnect = error instanceof QuickBooksResponseError && (error.reconnect || [401, 403].includes(error.status));
      await db.runTransaction(async tx => {
        const current = (await tx.get(ref)).data();
        if (current?.refreshId === refreshId) tx.update(ref, { refreshId: '', refreshUntil: 0, reconnectRequired: reconnect });
      });
      if (reconnect) fail('failed-precondition', 'QuickBooks Sandbox authorization expired. Reconnect to continue.');
      throw error;
    }
    await db.runTransaction(async tx => {
      const current = (await tx.get(ref)).data();
      if (current?.refreshId !== refreshId) fail('aborted', 'The sandbox connection changed. Reload the preview.');
      tx.update(ref, {
        credentials: cipher.seal(rotated, companyId, connection.realm), accessExpiresAt: now() + rotated.expiresIn * 1000,
        refreshId: '', refreshUntil: 0, reconnectRequired: false,
      });
    });
    return { connection, token: rotated.access };
  }

  async function withSandboxQuery(companyId, read) {
    if (project !== DEV_PROJECT) fail('failed-precondition', 'The QuickBooks Sandbox preview is available in development.');
    const config = checkedConfig();
    const client = provider(config);
    try {
      const { connection, token } = await getSession(companyId, config, client);
      const query = (entity, statement) => client.query(token, connection.realm, entity, statement);
      const create = async (entity, body, requestId) => {
        try {
          return await client.create(token, connection.realm, entity, body, requestId);
        } catch (error) {
          if (error instanceof QuickBooksResponseError) warn('QuickBooks Sandbox rejected a create request.', { entity, status: error.status, faultCode: error.faultCode });
          throw error;
        }
      };
      const result = await read(query, connection, create);
      const latest = await db.collection(connections).doc(companyId).get();
      if (latest.data()?.connectionId !== connection.connectionId) fail('aborted', 'The sandbox connection changed. Reload the preview.');
      return result;
    } catch (error) {
      if (error instanceof HttpsError) throw error;
      if (error instanceof QuickBooksResponseError) {
        if ([401, 403].includes(error.status)) fail('failed-precondition', 'Reconnect your QuickBooks sandbox company and try again.');
        if (error.status === 429) fail('resource-exhausted', 'QuickBooks Sandbox is busy. Try again shortly.');
      }
      fail('unavailable', 'Could not load the QuickBooks Sandbox preview. Try again.');
    }
  }

  async function preview(request) {
    const data = request.data || {};
    const companyId = documentId(data.companyId, 'Company');
    const uid = request.auth?.uid;
    const actor = await authorize(companyId, uid);
    const result = await withSandboxQuery(companyId, async (query, { homeCurrency }) => {
      const page = data.kind === 'backfill'
        ? await compareBackfill(db, actor, query, data, homeCurrency)
        : await browse(query, data, homeCurrency);
      return { ...page, currency: homeCurrency };
    });
    await authorize(companyId, uid);
    return result;
  }

  const { manageEstimate, pollCompanyEstimates } = createSandboxEstimateManager({ db, authorize, enabled, withSandboxQuery, connections, now });
  const reviewRecords = createSandboxRecordReview({ db, authorize, withSandboxQuery, connections, now });

  async function pollEstimates() {
    if (!(await enabled(directReader))) return { failures: 0 };
    const connected = await db.collection(connections).orderBy('realm').get();
    let failures = 0;
    for (const snapshot of connected.docs) {
      const connection = snapshot.data();
      if (!realmId(connection.realm) || !connection.credentials || connection.reconnectRequired) continue;
      if (!(await enabled(directReader))) break;
      try {
        const company = db.collection('companies').doc(snapshot.id);
        if ((await company.get()).exists) failures += await pollCompanyEstimates(company, snapshot.ref, connection.realm);
      } catch (error) {
        failures += 1;
        warn('A QuickBooks sandbox estimate check could not finish.', { code: error instanceof HttpsError ? error.code : 'internal' });
      }
    }
    return { failures };
  }

  return { start, callback, status, preview, manageEstimate, pollEstimates, reviewRecords };
}

function callbackLocation(origin, result) {
  return `${origin}${PREVIEW_PATH}?quickbooks=${result}`;
}

function createQuickBooksSandboxFunctions(db, project) {
  if (project !== DEV_PROJECT) return {};
  const integration = createQuickBooksSandbox({ db, project, getConfig: () => oauthSecret.value(), hostingPreviewOrigin: process.env.QUICKBOOKS_SANDBOX_PREVIEW_ORIGIN });
  const secretOptions = { secrets: [oauthSecret] };
  return {
    quickBooksSandboxStatus: onCall({ cors: true }, integration.status),
    startQuickBooksSandboxConnection: onCall({ ...secretOptions, cors: true }, integration.start),
    quickBooksSandboxPreview: onCall({ ...secretOptions, cors: true, timeoutSeconds: 120 }, integration.preview),
    reviewQuickBooksSandboxRecords: onCall({ ...secretOptions, cors: true, timeoutSeconds: 120 }, integration.reviewRecords),
    manageQuickBooksSandboxEstimate: onCall({ ...secretOptions, cors: true, timeoutSeconds: 120 }, integration.manageEstimate),
    pollQuickBooksSandboxEstimates: onSchedule({ ...secretOptions, schedule: '* * * * *', timeZone: 'UTC', timeoutSeconds: 120, maxInstances: 1, concurrency: 1 }, async () => {
      const result = await integration.pollEstimates();
      if (result.failures) warn('QuickBooks sandbox estimate checks will retry on the next scheduled run.', result);
    }),
    quickBooksSandboxCallback: onRequest({ ...secretOptions, invoker: 'public' }, async (request, response) => {
      response.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
      if (request.method !== 'GET') return response.status(405).end();
      const location = await integration.callback(request.query);
      return response.status(302).set('Location', location).end();
    }),
  };
}

module.exports = { createQuickBooksSandbox, createQuickBooksSandboxFunctions };
