const { randomUUID } = require('node:crypto');
const { documentId, fail } = require('./companyActor');
const { hash, realmId } = require('./quickBooksSandboxClient');
const { dateRange } = require('./quickBooksSandboxPreview');

const estimateStatuses = new Set(['Pending', 'Accepted', 'Closed', 'Rejected', 'Converted']);
const actions = new Set(['status', 'list', 'link', 'refresh', 'unlink']);
const directReader = { get: ref => ref.get() };
const pageSize = 15;
const pollPageSize = 20;
const lastPosition = 100001;
const statusOf = estimate => estimateStatuses.has(estimate.TxnStatus) ? estimate.TxnStatus : 'Unknown';
const text = (value, limit) => typeof value === 'string' ? value.slice(0, limit) : '';
const currencyOf = value => typeof value === 'string' && /^[a-z]{3}$/i.test(value) ? value.toUpperCase() : '';

function estimateRow(estimate, homeCurrency) {
  const cents = Number.isFinite(estimate.TotalAmt) ? Math.round(estimate.TotalAmt * 100) : null;
  return {
    estimateId: estimate.Id, number: text(estimate.DocNumber, 60), status: statusOf(estimate),
    customer: text(estimate.CustomerRef?.name, 160), date: text(estimate.TxnDate, 10),
    totalCents: Number.isSafeInteger(cents) ? cents : null,
    currency: currencyOf(estimate.CurrencyRef?.value || homeCurrency),
  };
}

async function listEstimates(query, homeCurrency, input) {
  const start = input.start ?? 1;
  if (!Number.isSafeInteger(start) || start < 1 || start > lastPosition) fail('invalid-argument', 'Choose a valid estimate page.');
  const number = typeof input.number === 'string' ? input.number.trim() : '';
  if ((input.number != null && typeof input.number !== 'string') || number.length > 21 || /[\u0000-\u001f\u007f\\]/.test(number)) {
    fail('invalid-argument', 'Enter a valid QuickBooks estimate number.');
  }
  const filters = input.filters ?? {};
  if (typeof filters !== 'object' || Array.isArray(filters)) fail('invalid-argument', 'Choose valid estimate filters.');
  const { status = '', from, through, minTotalCents, maxTotalCents } = filters;
  if (status !== '' && !estimateStatuses.has(status)) fail('invalid-argument', 'Choose a valid estimate status.');
  if ([minTotalCents, maxTotalCents].some(value => value != null && (!Number.isSafeInteger(value) || value < 0)) ||
    (minTotalCents != null && maxTotalCents != null && minTotalCents > maxTotalCents)) {
    fail('invalid-argument', 'Enter a valid estimate price range.');
  }
  const priceCurrency = currencyOf(homeCurrency);
  const hasPrice = minTotalCents != null || maxTotalCents != null;
  if (hasPrice && !priceCurrency) fail('failed-precondition', 'The QuickBooks company currency is unavailable for price filtering.');
  const conditions = [];
  if (number) conditions.push(`DocNumber = '${number.replace(/'/g, "\\'")}'`);
  if (from != null || through != null) {
    const range = dateRange(from, through);
    conditions.push(`TxnDate >= '${range.from}'`, `TxnDate <= '${range.through}'`);
  }
  const where = conditions.length ? ` WHERE ${conditions.join(' AND ')}` : '';
  const estimates = [];
  const batchSize = status || hasPrice ? 50 : pageSize + 1;
  const maxBatches = status || hasPrice ? 4 : 1;
  let position = start;

  // QuickBooks supports date and estimate number predicates. Check status and amount before building each results page.
  for (let batch = 0; batch < maxBatches && position <= lastPosition; batch += 1) {
    const limit = Math.min(batchSize, lastPosition - position + 1);
    const rows = await query('Estimate', `SELECT * FROM Estimate${where} ORDERBY TxnDate DESC STARTPOSITION ${position} MAXRESULTS ${limit}`);
    for (const estimate of rows) {
      if (realmId(estimate?.Id)) {
        const row = estimateRow(estimate, homeCurrency);
        const matchesStatus = !status || row.status === status;
        const matchesPrice = !hasPrice || row.currency === priceCurrency && row.totalCents !== null &&
          (minTotalCents == null || row.totalCents >= minTotalCents) && (maxTotalCents == null || row.totalCents <= maxTotalCents);
        if (matchesStatus && matchesPrice) {
          if (estimates.length === pageSize) return { estimates, nextStart: position, priceCurrency };
          estimates.push(row);
        }
      }
      position += 1;
    }
    if (rows.length < limit) return { estimates, nextStart: null, priceCurrency };
  }
  return { estimates, nextStart: position <= lastPosition ? position : null, priceCurrency };
}

function estimateSummary(link) {
  if (!link) return null;
  const { estimateId, number, status, acceptedDate, checkedAt, approvalAlertId } = link;
  return { estimateId, number, status, acceptedDate, checkedAt, approvalAlertId };
}

function approvalAlert({ alertId, companyId, jobId, estimate, now }) {
  const title = 'QuickBooks sandbox estimate accepted';
  const message = `QuickBooks marked estimate ${estimate.number || estimate.estimateId} as accepted.`;
  const route = `/company/jobs/detail/${encodeURIComponent(jobId)}/billing`;
  return {
    id: alertId, companyId, recipientCompanyId: companyId, title, name: title, message, description: message,
    status: 'unread', read: false, severity: 'success', type: 'quickbooks_estimate_accepted',
    source: 'quickBooksSandbox', sourceId: jobId, category: 'estimate', route, targetScope: 'team',
    hasItem: true, itemId: jobId, itemName: 'Linked job',
    relatedEntity: { type: 'job', id: jobId, label: 'Linked job', companyId, webPath: route },
    deliveryTargets: ['web'], channels: { dashboard: true, ios: false, push: false },
    date: new Date(now), createdAt: new Date(now), updatedAt: new Date(now),
  };
}

function createSandboxEstimateManager({ db, authorize, enabled, withSandboxQuery, connections, now }) {
  async function saveEstimate({ companyRef, jobId, link, realm, connectionId, estimate, authorizeChange, automatic = false }) {
    const connectionRef = db.collection(connections).doc(companyRef.id);
    const linkRef = connectionRef.collection('jobEstimates').doc(jobId);
    const estimateId = String(estimate.Id);
    const checkedAt = now();
    const providerUpdatedAt = Date.parse(estimate.MetaData?.LastUpdatedTime) || 0;
    const providerVersion = /^\d{1,15}$/.test(estimate.SyncToken) ? Number(estimate.SyncToken) : 0;
    const alertId = `quickbooks_estimate_accepted_${hash(JSON.stringify([jobId, realm, estimateId]))}`;
    const linkId = link?.linkId || randomUUID();

    return db.runTransaction(async tx => {
      if (!(await authorizeChange(tx))) return null;
      const [job, saved, connection] = await Promise.all([
        tx.get(companyRef.collection('workOrders').doc(jobId)), tx.get(linkRef), tx.get(connectionRef),
      ]);
      const current = saved.data();
      const activeConnection = connection.data();
      if (!job.exists) {
        if (automatic) return null;
        fail('not-found', 'Job not found in this company.');
      }
      if (activeConnection?.connectionId !== connectionId || activeConnection?.realm !== realm || activeConnection?.reconnectRequired) {
        if (automatic) return null;
        fail('aborted', 'The sandbox connection changed. Check the estimate again.');
      }
      if (current?.linkId !== link?.linkId || (current && (current.realm !== realm || current.estimateId !== estimateId))) {
        if (automatic) return null;
        fail('aborted', 'The linked estimate changed. Reload the job before trying again.');
      }

      // An older provider response must not overwrite a newer status saved by another refresh.
      if (current && (providerVersion < current.providerVersion ||
        providerVersion === current.providerVersion && providerUpdatedAt < current.providerUpdatedAt)) {
        return estimateSummary(current);
      }

      const next = {
        linkId, realm, estimateId, status: statusOf(estimate), providerVersion, providerUpdatedAt,
        number: text(estimate.DocNumber, 60),
        acceptedDate: /^\d{4}-\d{2}-\d{2}$/.test(estimate.AcceptedDate) ? estimate.AcceptedDate : '',
        approvalAlertId: current?.approvalAlertId || '',
      };
      if (next.status === 'Accepted' && !next.approvalAlertId) {
        const alertRef = companyRef.collection('alerts').doc(alertId);
        const existing = await tx.get(alertRef);
        if (!existing.exists) tx.set(alertRef, approvalAlert({ alertId, companyId: companyRef.id, jobId, estimate: next, now: checkedAt }));
        next.approvalAlertId = alertId;
      }
      // Keep automatic reads cheap when QuickBooks has nothing new for the job.
      if (automatic && current && Object.entries(next).every(([field, value]) => current[field] === value)) return estimateSummary(current);
      tx.set(linkRef, { ...next, checkedAt });
      return estimateSummary({ ...next, checkedAt });
    });
  }

  async function manageEstimate(request) {
    const input = request.data || {};
    const companyId = documentId(input.companyId, 'Company');
    const jobId = documentId(input.jobId, 'Job');
    const action = input.action;
    if (!actions.has(action)) fail('invalid-argument', 'Choose an estimate action.');
    const connectionRef = db.collection(connections).doc(companyId);
    const linkRef = connectionRef.collection('jobEstimates').doc(jobId);

    async function authorizeJob(reader) {
      const actor = await authorize(companyId, request.auth?.uid, reader);
      if (!actor.administrator && !actor.permissions.includes('24')) fail('permission-denied', 'Update Jobs permission is required.');
      return actor;
    }

    async function readLink(reader) {
      const actor = await authorizeJob(reader);
      const [job, saved] = await Promise.all([
        reader.get(actor.companyRef.collection('workOrders').doc(jobId)),
        reader.get(linkRef),
      ]);
      if (!job.exists) fail('not-found', 'Job not found in this company.');
      return { actor, link: saved.data() };
    }

    if (action === 'unlink') {
      return db.runTransaction(async tx => {
        const { link } = await readLink(tx);
        if (link) {
          if (link.estimateId !== input.estimateId) fail('aborted', 'The linked estimate changed. Reload the job before trying again.');
          tx.delete(linkRef);
        }
        return { estimate: null };
      });
    }

    const { actor, link } = await readLink(directReader);
    if (action === 'status') return { estimate: estimateSummary(link) };
    if (action === 'list') {
      const page = await withSandboxQuery(companyId, (query, { homeCurrency }) => listEstimates(query, homeCurrency, input));
      await readLink(directReader);
      return page;
    }
    if (action === 'refresh' && !link) fail('failed-precondition', 'Link a QuickBooks estimate before checking its status.');
    const providedId = typeof input.estimateId === 'string' ? realmId(input.estimateId.trim()) : '';
    const estimateId = action === 'link' ? providedId : link?.estimateId;
    if (!estimateId) fail('invalid-argument', 'Enter the numeric QuickBooks estimate ID.');
    if (link && link.estimateId !== estimateId) fail('failed-precondition', 'Unlink the current estimate before linking another one.');

    const { estimate, realm, connectionId } = await withSandboxQuery(companyId, async (query, connection) => {
      if (link && link.realm !== connection.realm) fail('failed-precondition', 'The linked estimate belongs to another QuickBooks sandbox company.');
      const rows = await query('Estimate', `SELECT * FROM Estimate WHERE Id = '${estimateId}' MAXRESULTS 1`);
      if (rows.length !== 1 || String(rows[0]?.Id) !== estimateId) fail('not-found', 'Estimate not found in the connected QuickBooks sandbox company.');
      return { estimate: rows[0], realm: connection.realm, connectionId: connection.connectionId };
    });
    const saved = await saveEstimate({
      companyRef: actor.companyRef, jobId, link, realm, connectionId, estimate, authorizeChange: authorizeJob,
    });
    return { estimate: saved };
  }

  async function pollCompanyEstimates(companyRef, connectionRef, realm) {
    const links = connectionRef.collection('jobEstimates').orderBy('__name__').limit(pollPageSize);
    const authorizeChange = async tx => await enabled(tx) && (await tx.get(companyRef)).exists;
    let cursor = '';
    let failures = 0;
    for (;;) {
      const { docs } = await (cursor ? links.startAfter(cursor) : links).get();
      const linked = docs.map(doc => ({ jobId: doc.id, link: doc.data() }))
        .filter(({ link }) => link.linkId && link.realm === realm && realmId(link.estimateId));
      if (linked.length) {
        const ids = [...new Set(linked.map(({ link }) => link.estimateId))];
        const { rows, connectionId } = await withSandboxQuery(companyRef.id, async (query, connection) => {
          if (connection.realm !== realm) return { rows: [] };
          const keys = ids.map(id => `'${id}'`).join(', ');
          const rows = await query('Estimate', `SELECT * FROM Estimate WHERE Id IN (${keys}) MAXRESULTS ${ids.length}`);
          return { rows, connectionId: connection.connectionId };
        });
        const byId = new Map(rows.map(row => [String(row.Id), row]));
        const results = await Promise.allSettled(linked.filter(({ link }) => byId.has(link.estimateId)).map(({ jobId, link }) => saveEstimate({
          companyRef, jobId, link, realm, connectionId, estimate: byId.get(link.estimateId), authorizeChange, automatic: true,
        })));
        failures += results.filter(result => result.status === 'rejected').length;
      }
      if (docs.length < pollPageSize) return failures;
      if (!(await enabled(directReader))) return failures;
      cursor = docs.at(-1).id;
    }
  }

  return { manageEstimate, pollCompanyEstimates };
}

module.exports = { createSandboxEstimateManager };
