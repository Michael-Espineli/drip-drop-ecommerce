const { randomBytes } = require('node:crypto');
const { FieldValue } = require('firebase-admin/firestore');
const { documentId, fail } = require('./companyActor');
const { hasPlatformAdminAccess } = require('./platformAccess');
const { emailAddress, hash } = require('./emailWorkflowParsing');
const { deliveryMethod, workflowFlags } = require('./emailWorkflows');
const {
  READ_SCOPE, authorizationUrl, createGmailApi, gmailCredentials, gmailMailboxAllowed, gmailMessageContent,
  openRefreshToken, sealRefreshToken,
} = require('./gmailWorkflowApi');

const AUTH_LIFETIME = 10 * 60_000;
const SEARCH_OVERLAP = 10 * 60_000;
const SEARCH_DELAY = 30_000;
const MAX_SYNC_WINDOW = 24 * 60 * 60_000;

function createGmailWorkflowConnection(db, { config, secret, ingest, adminAllowed, api = createGmailApi(), clock = Date.now }) {
  const companyRef = id => db.collection('companies').doc(id);
  const connectionRef = id => db.collection('emailWorkflowConnections').doc(id);
  const mailboxPolicyFor = id => Object.hasOwn(config.mailboxes, id) ? config.mailboxes[id] : '';

  async function begin(request) {
    const uid = request.auth?.uid;
    if (!uid) fail('unauthenticated', 'Sign in first.');
    if (!(await hasPlatformAdminAccess(uid, request.auth.token || {}, db))) fail('permission-denied', 'Only platform admins can connect Gmail.');
    const companyId = documentId(request.data?.companyId, 'Company');
    const mailboxPolicy = mailboxPolicyFor(companyId);
    if (!mailboxPolicy) fail('failed-precondition', 'Connect Gmail is unavailable for this company.');
    let credentials;
    try {
      credentials = gmailCredentials(secret());
    } catch {
      fail('failed-precondition', 'Gmail authorization setup is pending.');
    }
    const state = Buffer.from(companyId).toString('base64url') + '.' + randomBytes(32).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    await db.runTransaction(async tx => {
      const [company, settings] = await Promise.all([tx.get(companyRef(companyId)), tx.get(connectionRef(companyId))]);
      if (!company.exists) fail('not-found', 'Company not found.');
      const connection = settings.data();
      if (connection?.gmailRevocation || Object.keys(connection?.gmailRevocations || {}).length) {
        fail('failed-precondition', 'The previous Gmail connection is disconnecting. Try again in a few minutes.');
      }
      tx.set(connectionRef(companyId), {
        gmailAuthorization: { stateHash: hash(state), verifier, uid, expires: clock() + AUTH_LIFETIME, claimed: false },
      }, { merge: true });
    });
    return { url: authorizationUrl({ clientId: credentials.clientId, redirectUri: config.redirectUri, state, verifier, mailboxPolicy }) };
  }

  async function callback(request, response) {
    response.set('Cache-Control', 'no-store');
    response.set('Referrer-Policy', 'no-referrer');
    if (request.method !== 'GET') return response.status(405).end();
    const state = request.query?.state;
    const stateParts = typeof state === 'string' && /^([\w-]{1,200})\.([\w-]{43})$/.exec(state);
    const companyId = stateParts ? Buffer.from(stateParts[1], 'base64url').toString('utf8') : '';
    const mailboxPolicy = mailboxPolicyFor(companyId);
    if (!mailboxPolicy) return response.status(400).send('Start Gmail authorization from the Drip Drop company profile.');

    const redirect = status => {
      const url = new URL('/admin/company/detail/' + encodeURIComponent(companyId), config.origin);
      url.hash = 'gmail=' + status;
      return response.redirect(303, url.toString());
    };
    const connection = connectionRef(companyId);
    const stateHash = hash(state);
    try {
      const authorization = await db.runTransaction(async tx => {
        const pending = (await tx.get(connection)).data()?.gmailAuthorization;
        if (pending?.stateHash !== stateHash || pending.claimed || pending.expires <= clock()) return null;
        tx.update(connection, { 'gmailAuthorization.claimed': true, 'gmailAuthorization.verifier': FieldValue.delete() });
        return pending;
      });
      if (!authorization || !await adminAllowed(authorization.uid)) return redirect('expired');
      const code = request.query.code;
      if (typeof code !== 'string' || !code || code.length > 2000) return redirect('cancelled');

      const credentials = gmailCredentials(secret());
      const tokens = await api.authorize(credentials, code, authorization.verifier, config.redirectUri);
      if (!tokens.refresh_token || !tokens.access_token || !tokens.scope?.split(/\s+/).includes(READ_SCOPE)) {
        return redirect('permission');
      }
      const profile = await api.profile(tokens.access_token);
      const mailbox = emailAddress(profile.emailAddress);
      if (!gmailMailboxAllowed(mailboxPolicy, mailbox)) {
        await api.revoke(tokens.refresh_token).catch(() => console.error('Could not revoke a rejected Gmail connection'));
        return redirect('mailbox');
      }

      const now = clock();
      const encryptedRefreshToken = sealRefreshToken(tokens.refresh_token, credentials.key, companyId);
      const company = companyRef(companyId);
      const connected = await db.runTransaction(async tx => {
        const [companySnap, connectionSnap] = await Promise.all([tx.get(company), tx.get(connection)]);
        const settings = connectionSnap.data() || {};
        if (!companySnap.exists || settings.gmailAuthorization?.stateHash !== stateHash) return false;
        const savedFlags = companySnap.data().emailWorkflowFlags;
        const flags = workflowFlags(settings, savedFlags, companyId);
        const existing = deliveryMethod(settings, savedFlags) === 'gmail' ? settings.gmail : null;
        const previous = existing?.email === mailbox ? existing : null;
        const revoke = !previous && existing?.encryptedRefreshToken
          ? { ['gmailRevocations.' + existing.id]: existing.encryptedRefreshToken } : {};
        tx.update(connection, {
          deliveryMethod: 'gmail', workflows: flags, gmailAuthorization: FieldValue.delete(), ...revoke,
          gmail: {
            id: randomBytes(16).toString('hex'), email: mailbox, encryptedRefreshToken, status: 'connected',
            startedAt: previous?.startedAt || now, through: previous?.through || now,
            enabledSince: previous?.enabledSince || {}, lastSync: previous?.lastSync || null,
          },
        });
        tx.update(company, {
          emailWorkflowFlags: flags, adminFlagsUpdatedAt: FieldValue.serverTimestamp(), adminFlagsUpdatedBy: authorization.uid,
        });
        return true;
      });
      return redirect(connected ? 'connected' : 'expired');
    } catch {
      console.error('Gmail workflow authorization failed');
      return redirect('failed');
    }
  }

  async function updateSyncState(connection, connectionId, changes) {
    await db.runTransaction(async tx => {
      const current = (await tx.get(connection)).data();
      if (current?.deliveryMethod !== 'gmail' || current.gmail?.id !== connectionId) return;
      tx.update(connection, Object.fromEntries(Object.entries(changes).map(([key, value]) => ['gmail.' + key, value])));
    });
  }

  async function syncCompany(companyId, mailboxPolicy) {
    const connection = connectionRef(companyId);
    const [companySnap, connectionSnap] = await Promise.all([companyRef(companyId).get(), connection.get()]);
    const flags = companySnap.data()?.emailWorkflowFlags;
    const settings = connectionSnap.data();
    const revocations = Object.entries(settings?.gmailRevocations || {});
    if (settings?.gmailRevocation) revocations.push(['', settings.gmailRevocation.token]);
    for (const [id, token] of revocations) {
      try {
        const credentials = gmailCredentials(secret());
        await api.revoke(openRefreshToken(token, credentials.key, companyId));
        await db.runTransaction(async tx => {
          const latest = (await tx.get(connection)).data();
          const currentToken = id ? latest?.gmailRevocations?.[id] : latest?.gmailRevocation?.token;
          if (currentToken === token) tx.update(connection, { [id ? 'gmailRevocations.' + id : 'gmailRevocation']: FieldValue.delete() });
        });
      } catch {
        console.error('Gmail grant revocation will retry');
      }
    }
    const gmail = settings?.gmail;
    if (settings?.deliveryMethod !== 'gmail' || !gmailMailboxAllowed(mailboxPolicy, gmail?.email) || gmail.status === 'reconnect') return;

    const enabled = Object.entries(workflowFlags(settings, flags, companyId))
      .filter(([type, value]) => value && flags?.[type] === true);
    if (!enabled.length) return;
    const starts = Object.fromEntries(enabled.map(([type]) => [type, gmail.enabledSince?.[type] || gmail.startedAt]));
    const through = Math.max(gmail.through, Math.min(...Object.values(starts)));
    const until = Math.min(clock() - SEARCH_DELAY, through + MAX_SYNC_WINDOW);
    if (until <= through) return;

    try {
      const credentials = gmailCredentials(secret());
      const refreshToken = openRefreshToken(gmail.encryptedRefreshToken, credentials.key, companyId);
      const tokens = await api.refresh(credentials, refreshToken);
      for (const [type] of enabled) {
        const start = Math.max(starts[type], through - SEARCH_OVERLAP);
        if (start >= until) continue;
        let pageToken;
        do {
          const page = await api.list(tokens.access_token, type, start, until, pageToken);
          for (const { id } of page.messages || []) {
            const message = await api.message(tokens.access_token, id).catch(error => {
              if (error.status !== 404) throw error;
            });
            const receivedAt = Number(message?.internalDate);
            if (!Number.isFinite(receivedAt) || receivedAt < start || receivedAt >= until) continue;
            const content = gmailMessageContent(message, api, tokens.access_token);
            if (!content) continue;
            await ingest({
              companyId, type, method: 'gmail', gmailConnectionId: gmail.id, now: new Date(receivedAt),
              mail: await content.readMail(), readAttachments: content.readAttachments,
            });
          }
          pageToken = page.nextPageToken;
        } while (pageToken);
      }
      await updateSyncState(connection, gmail.id, { through: until, lastSync: new Date(clock()), status: 'connected' });
    } catch (error) {
      await updateSyncState(connection, gmail.id, { status: error.reconnect ? 'reconnect' : 'retrying' });
      if (!error.reconnect) console.error('Gmail workflow sync will retry', { status: error.status || 'internal' });
    }
  }

  async function sync() {
    const results = await Promise.allSettled(Object.entries(config.mailboxes).map(([id, policy]) => syncCompany(id, policy)));
    for (const result of results) {
      if (result.status === 'rejected') console.error('Gmail workflow could not update sync status');
    }
  }

  return { begin, callback, sync };
}

module.exports = { createGmailWorkflowConnection };
