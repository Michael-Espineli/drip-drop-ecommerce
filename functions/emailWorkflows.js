const { randomBytes } = require('node:crypto');
const { FieldPath, FieldValue } = require('firebase-admin/firestore');
const { can, companyActor, documentId, fail, key } = require('./companyActor');
const { hasPlatformAdminAccess } = require('./platformAccess');
const {
  alphaNeedsCreditReview, alphaReceipt, clean, CREDIT_DOCUMENT, emailAddress, estimateKey, gmailVerification, hash, MAX_MAIL_BYTES,
  quickBooksApproval, readMail, readMultipart, senderAuthenticated, validEstimateNumber, validSignature,
} = require('./emailWorkflowParsing');
const { autoSaveReceipt, createReceiptReview, reconciliationMode } = require('./emailReceiptReview');
const { MURDOCK_COMPANY_ID, murdockHqLead, writeMurdockHqLead } = require('./murdockHqLeadEmail');
const { alphaReceiptAlert, quickBooksApprovalAlertId, writeQuickBooksApprovalAlert } = require('./emailWorkflowAlerts');

const forwardingPrefixes = { quickBooksEstimates: 'estimates', alphaReceipts: 'receipts', murdockHqLeads: 'leads' };
const TYPES = Object.keys(forwardingPrefixes);
const jobAccess = ['20', '24', '404'];
const supportsWorkflow = (companyId, type) => TYPES.includes(type)
  && (type !== 'murdockHqLeads' || companyId === MURDOCK_COMPANY_ID);

function deliveryMethod(settings, flags) {
  return settings.deliveryMethod || (TYPES.some(type => flags?.[type] === true) ? 'forwarding' : 'off');
}

function workflowFlags(settings, flags, companyId) {
  return Object.fromEntries(TYPES.filter(type => supportsWorkflow(companyId, type))
    .map(type => [type, (settings.workflows || flags)?.[type] === true]));
}

function approvalDetails(approval, sourceId) {
  return { ...approval, sourceId, status: 'accepted' };
}

function matchesEstimateTarget(record, jobId, planId) {
  return record?.jobId === jobId && (record.planId || '') === planId;
}

async function readEstimateTarget(tx, jobRef, planId, job = null) {
  if (!job) job = (await tx.get(jobRef)).data();
  if (!job) return null;
  if (!planId) {
    return { jobRef, job, planId, number: job.emailQuickBooksEstimateNumber || '', approval: job.emailQuickBooksApproval || null };
  }
  const savedPlan = await tx.get(jobRef.collection('plans').doc(planId));
  const plan = savedPlan.data() || (await tx.get(jobRef.collection('solutions').doc(planId))).data();
  if (!plan) return null;
  const planName = clean(plan.title) || clean(plan.planName) || clean(plan.name) || 'Untitled Plan';
  const estimates = job.emailQuickBooksPlanEstimates || {};
  const saved = Object.hasOwn(estimates, planId) ? estimates[planId] : null;
  return { jobRef, job, planId, planName, number: saved?.number || '', approval: saved?.approval || null };
}

function writeJobEstimate(tx, { jobRef, planId }, number, approval) {
  if (planId) {
    tx.update(jobRef, new FieldPath('emailQuickBooksPlanEstimates', planId),
      number ? { number, approval } : FieldValue.delete());
  } else {
    tx.update(jobRef, { emailQuickBooksEstimateNumber: number, emailQuickBooksApproval: approval });
  }
}

async function hasScheduledWork(tx, { jobRef, job }) {
  const stops = jobRef.parent.parent.collection('serviceStops');
  const stopIds = (Array.isArray(job.serviceStopIds) ? job.serviceStopIds : [job.serviceStopIds])
    .map(value => clean(typeof value === 'object' ? value?.id : value, 500))
    .filter(id => id && !id.includes('/') && !['.', '..'].includes(id));
  const [linked, ...matches] = await Promise.all([
    Promise.all([...new Set(stopIds)].map(id => tx.get(stops.doc(id)))),
    ...['jobId', 'jobId.id', 'workOrderId', 'assignedJobId'].map(field => tx.get(stops.where(field, '==', jobRef.id))),
  ]);
  const jobStops = [...linked, ...matches.flatMap(snapshot => snapshot.docs)].filter(doc => doc.exists).map(doc => doc.data())
    .filter(stop => {
      const linkedJobId = typeof stop.jobId === 'object' ? stop.jobId?.id : stop.jobId;
      return !linkedJobId || linkedJobId === jobRef.id;
    });
  if (!jobStops.length) return Boolean(job.scheduledAt || job.scheduledDate);
  return jobStops.some(stop => {
    const kind = key(stop.serviceStopTypeUseCaseRawValue || stop.category || stop.type);
    const status = key(stop.operationStatus || stop.status);
    return !kind.includes('estimate')
      && !['canceled', 'cancelled', 'skipped', 'deleted', 'finished', 'complete', 'completed', 'done'].includes(status)
      && !stop.finishedAt && !stop.completedAt
      && Boolean(stop.serviceDate || stop.scheduledAt || stop.scheduledDate || ['scheduled', 'inprogress'].includes(status));
  });
}

async function approvalStatusUpdates(tx, target) {
  const { job } = target;
  const billing = key(job.billingStatus);
  const operations = key(job.operationStatus);
  if (!['', 'draft', 'estimate', 'estimatesent', 'estimatepending', 'accepted'].includes(billing)
    || job.salesInvoiceId || job.invoiceDate || ['canceled', 'cancelled'].includes(operations)) return {};

  const updates = billing === 'accepted' ? {} : { billingStatus: 'Accepted' };
  if (['', 'draft', 'estimatepending', 'unscheduled'].includes(operations)) {
    const status = await hasScheduledWork(tx, target) ? 'Scheduled' : 'Unscheduled';
    if (operations !== key(status)) updates.operationStatus = status;
  }
  return updates;
}

function writeApprovalStatuses(tx, target, updates) {
  const changes = Object.entries(updates).map(([field, after]) => ({
    field, label: field === 'billingStatus' ? 'Billing Status' : 'Operation Status', before: target.job[field] || '—', after,
  }));
  if (changes.length) tx.update(target.jobRef, { ...updates, updatedAt: FieldValue.serverTimestamp() });
  return changes;
}

function applyRecordedApproval(tx, target, updates, sourceId) {
  const changes = writeApprovalStatuses(tx, target, updates);
  if (changes.length) tx.set(target.jobRef.collection('history').doc('email_estimate_' + sourceId), {
    changes: FieldValue.arrayUnion(...changes),
  }, { merge: true });
}

function writeApproval(transaction, target, approval, sourceId, statusUpdates) {
  const { jobRef, planId, planName } = target;
  const id = 'email_estimate_' + sourceId;
  const details = approvalDetails(approval, sourceId);
  writeJobEstimate(transaction, target, approval.number, details);
  const changes = writeApprovalStatuses(transaction, target, statusUpdates);
  transaction.set(jobRef.collection('history').doc(id), {
    id, eventType: 'Estimate Approved', title: 'QuickBooks estimate approved by email',
    description: `QuickBooks confirmed approval of estimate #${approval.number}${planId ? ' for ' + planName : ''}.`,
    date: FieldValue.serverTimestamp(), createdAt: FieldValue.serverTimestamp(),
    companyId: jobRef.parent.parent.id, jobId: jobRef.id, actorUserId: '',
    actorUserName: 'Email QuickBooks Estimates', severity: 'success', changes,
    metadata: { ...approval, sourceId, ...(planId && { planId, planName }) },
  });
  return details;
}

function createEmailWorkflows(db, { bucket, inboundDomain, publicKey, gmailMailbox = () => '' }) {
  const connectionRef = (id) => db.collection('emailWorkflowConnections').doc(id);
  const routeRef = (localPart) => db.collection('emailWorkflowRoutes').doc(localPart);
  const mailRef = (companyId, id) => connectionRef(companyId).collection('messages').doc(id);
  const companyRef = (id) => db.collection('companies').doc(id);
  const configValid = () => Boolean(emailAddress('setup@' + inboundDomain()) && publicKey().trim());
  const isEnabled = (company, type) => company?.emailWorkflowFlags?.[type] === true;

  function ensureForwardingAddresses(tx, companyId, settings, flags, uid) {
    for (const type of Object.keys(flags)) {
      if (!flags[type] || settings[type]?.localPart) continue;
      const localPart = forwardingPrefixes[type] + '-' + randomBytes(18).toString('hex');
      settings[type] = { ...settings[type], localPart, configuredAt: new Date(), configuredBy: uid };
      tx.create(routeRef(localPart), { companyId, type });
      tx.set(connectionRef(companyId), { [type]: settings[type] }, { merge: true });
    }
  }

  async function admin(request) {
    if (!request.auth?.uid) fail('unauthenticated', 'Sign in first.');
    if (!(await hasPlatformAdminAccess(request.auth.uid, request.auth.token || {}, db))) fail('permission-denied', 'Only platform admins can manage email connections.');
    const data = request.data || {};
    const companyId = documentId(data.companyId, 'Company');
    const company = companyRef(companyId);
    const connection = connectionRef(companyId);

    return db.runTransaction(async (tx) => {
      const [companySnap, connectionSnap] = await Promise.all([tx.get(company), tx.get(connection)]);
      if (!companySnap.exists) fail('not-found', 'Company not found.');
      const savedFlags = companySnap.data().emailWorkflowFlags;
      const settings = connectionSnap.data() || {};
      let method = deliveryMethod(settings, savedFlags);
      const flags = workflowFlags(settings, savedFlags, companyId);
      if (data.action === 'set') {
        const { type, enabled } = data;
        if (!supportsWorkflow(companyId, type) || typeof enabled !== 'boolean') fail('invalid-argument', 'Choose an available email connection and an on or off setting.');
        if (method === 'off') {
          if (settings.deliveryMethod) fail('failed-precondition', 'Choose an email delivery method first.');
          method = 'forwarding';
        }
        if (method === 'gmail' && settings.gmail && enabled && !flags[type]) {
          settings.gmail.enabledSince = { ...settings.gmail.enabledSince, [type]: Date.now() };
          tx.set(connection, { gmail: { enabledSince: settings.gmail.enabledSince } }, { merge: true });
        }
        flags[type] = enabled;
      } else if (data.action === 'setDelivery') {
        if (!['off', 'forwarding'].includes(data.method)) fail('invalid-argument', 'Choose Off or Email forwarding.');
        method = data.method;
        const revoke = settings.gmail?.encryptedRefreshToken
          ? { gmailRevocations: { [settings.gmail.id]: settings.gmail.encryptedRefreshToken } }
          : {};
        delete settings.gmail;
        tx.set(connection, { gmail: FieldValue.delete(), gmailAuthorization: FieldValue.delete(), ...revoke }, { merge: true });
      } else if (data.action !== 'get') {
        fail('invalid-argument', 'Choose a valid connection action.');
      }
      if (data.action !== 'get') {
        if (method === 'forwarding') ensureForwardingAddresses(tx, companyId, settings, flags, request.auth.uid);
        tx.set(connection, { deliveryMethod: method, workflows: flags }, { merge: true });
        tx.update(company, {
          emailWorkflowFlags: method === 'off' ? {} : flags,
          adminFlagsUpdatedAt: FieldValue.serverTimestamp(),
          adminFlagsUpdatedBy: request.auth.uid,
        });
      }
      const ready = configValid();
      const gmailMailboxPolicy = gmailMailbox(companyId) || '';
      const unmatched = data.action === 'get' && method !== 'off' && flags.quickBooksEstimates === true
        ? await tx.get(connection.collection('messages').where('status', '==', 'unmatched').limit(20)) : null;
      return {
        ready,
        deliveryMethod: method,
        gmailAvailable: Boolean(gmailMailboxPolicy),
        gmailDomain: gmailMailboxPolicy.startsWith('@') ? gmailMailboxPolicy : '',
        gmail: method === 'gmail' && settings.gmail ? {
          email: settings.gmail.email,
          lastSync: settings.gmail.lastSync?.toMillis() || null,
          status: settings.gmail.status || 'connected',
        } : null,
        unmatchedApprovals: unmatched?.docs.map((doc) => doc.data().approval) || [],
        connections: Object.keys(flags).map((type) => ({
          type,
          enabled: method !== 'off' && flags[type],
          address: method === 'forwarding' && ready && settings[type]?.localPart ? settings[type].localPart + '@' + inboundDomain() : '',
          verification: method === 'forwarding' ? settings[type]?.verification || null : null,
          lastDelivery: settings[type]?.lastDelivery || null,
        })),
      };
    });
  }

  const actorFor = (tx, companyId, auth) => companyActor(db, tx, companyId, auth?.uid, auth?.token, { allowPlatformAdmin: false });
  async function job(request) {
    const data = request.data || {};
    const companyId = documentId(data.companyId, 'Company');
    const jobId = documentId(data.jobId, 'Job');
    const planId = data.planId == null ? '' : documentId(data.planId, 'Job plan');
    const company = companyRef(companyId);
    const jobRef = company.collection('workOrders').doc(jobId);
    const numbers = connectionRef(companyId).collection('estimateNumbers');

    return db.runTransaction(async (tx) => {
      const actor = await actorFor(tx, companyId, request.auth);
      if (!isEnabled(actor.company, 'quickBooksEstimates') || !jobAccess.every((permission) => can(actor, permission))) {
        fail('permission-denied', 'Email QuickBooks Estimates is unavailable for this job.');
      }
      const snapshot = await tx.get(jobRef);
      if (!snapshot.exists) fail('not-found', 'Job not found.');
      const savedJob = snapshot.data();
      const target = await readEstimateTarget(tx, jobRef, planId, savedJob);
      if (!target) fail('not-found', 'Job plan not found.');
      const previous = target.number;

      if (data.action === 'source' || data.action === 'applyApproval') {
        if (!target.approval?.sourceId) fail('not-found', planId ? 'This plan has no approval email.' : 'This job has no approval email.');
        const source = await tx.get(mailRef(companyId, target.approval.sourceId));
        if (!matchesEstimateTarget(source.data(), jobId, planId)) fail('not-found', 'Approval email not found.');
        if (data.action === 'applyApproval') {
          const updates = await approvalStatusUpdates(tx, target);
          applyRecordedApproval(tx, target, updates, source.id);
          return { updated: Object.keys(updates).length > 0 };
        }
        const { from, subject, body, receivedAt } = source.data();
        return { from, subject, body, receivedAt };
      }

      if (data.action !== 'saveNumber' || typeof data.number !== 'string') fail('invalid-argument', 'Enter an estimate number.');
      const input = data.number.trim();
      const number = estimateKey(input);
      if (input && (input.length > 61 || !validEstimateNumber(number))) fail('invalid-argument', 'Enter a valid QuickBooks estimate number.');
      if (number === previous && (!number || target.approval)) {
        return { number, approval: target.approval };
      }

      const previousRef = previous ? numbers.doc(hash(previous)) : null;
      const nextRef = number ? numbers.doc(hash(number)) : null;
      const messages = connectionRef(companyId).collection('messages');
      const [oldLink, newLink, waiting] = await Promise.all([
        previousRef ? tx.get(previousRef) : null,
        nextRef ? tx.get(nextRef) : null,
        number ? tx.get(messages.where('waitingNumber', '==', number).limit(12)) : null,
      ]);
      const nextOwner = newLink?.data();
      // A number previously saved on the whole job can be assigned to one of its plans.
      const moveJobEstimate = Boolean(planId && number && savedJob.emailQuickBooksEstimateNumber === number);
      if (nextOwner && !matchesEstimateTarget(nextOwner, jobId, planId)) {
        const linkedRef = company.collection('workOrders').doc(nextOwner.jobId);
        const linked = await readEstimateTarget(tx, linkedRef, nextOwner.planId || '', nextOwner.jobId === jobId ? savedJob : null);
        if (linked?.number === number && !(moveJobEstimate && matchesEstimateTarget(nextOwner, jobId, ''))) {
          fail('already-exists', 'That email estimate number is already assigned to another job or plan.');
        }
      }
      const movedApproval = moveJobEstimate ? savedJob.emailQuickBooksApproval : null;
      const approvals = (waiting?.docs || []).filter((message) => message.data().status === 'unmatched');
      const priorSource = movedApproval?.sourceId ? await tx.get(messages.doc(movedApproval.sourceId)) : null;
      const found = movedApproval
        ? (matchesEstimateTarget(priorSource?.data(), jobId, '') ? priorSource : null)
        : (approvals.length === 1 ? approvals[0] : null);
      const source = found?.data();
      const alert = source ? await tx.get(company.collection('alerts').doc(quickBooksApprovalAlertId(found.id))) : null;
      const updates = source ? await approvalStatusUpdates(tx, target) : {};
      const destination = { jobId, ...(planId && { planId }) };
      if (previous !== number && matchesEstimateTarget(oldLink?.data(), jobId, planId)) tx.delete(previousRef);
      if (nextRef) tx.set(nextRef, { number, ...destination });
      if (moveJobEstimate) writeJobEstimate(tx, { jobRef }, '', null);
      if (source) {
        tx.update(found.ref, { status: 'accepted', ...destination, waitingNumber: FieldValue.delete() });
        writeQuickBooksApprovalAlert(tx, company, found.id, source.approval, jobId, alert.exists, target.planName);
        if (!movedApproval) return { number, approval: writeApproval(tx, target, source.approval, found.id, updates) };
        applyRecordedApproval(tx, target, updates, found.id);
      }
      const approval = movedApproval || null;
      writeJobEstimate(tx, target, number, approval);
      return { number, approval };
    });
  }

  function recordDelivery(tx, connection, type, status, subject, now) {
    tx.set(connection, { [type]: { lastDelivery: { status, subject, receivedAt: now } } }, { merge: true });
  }

  async function storeApproval(tx, companyId, message, source, approval, now) {
    const company = companyRef(companyId);
    const connection = connectionRef(companyId);
    if (!approval) {
      recordDelivery(tx, connection, 'quickBooksEstimates', 'Approval email could not be verified', source.subject, now);
      return;
    }
    const link = (await tx.get(connection.collection('estimateNumbers').doc(hash(approval.number)))).data();
    const { jobId, planId = '' } = link || {};
    const target = jobId ? await readEstimateTarget(tx, company.collection('workOrders').doc(jobId), planId) : null;
    if (target?.number !== approval.number) {
      tx.create(message, { ...source, type: 'quickBooksEstimates', status: 'unmatched', approval, waitingNumber: approval.number });
      writeQuickBooksApprovalAlert(tx, company, message.id, approval);
      recordDelivery(tx, connection, 'quickBooksEstimates', 'Waiting for a matching job', source.subject, now);
      return;
    }

    const existing = target.approval;
    const replace = !existing || existing.approvedOn < approval.approvedOn;
    const updates = replace ? await approvalStatusUpdates(tx, target) : {};
    tx.create(message, {
      ...source, type: 'quickBooksEstimates', status: replace ? 'accepted' : 'duplicate',
      approval, jobId, ...(planId && { planId }),
    });
    if (replace) {
      writeApproval(tx, target, approval, message.id, updates);
      writeQuickBooksApprovalAlert(tx, company, message.id, approval, jobId, false, target.planName);
    }
    const status = replace ? 'Approved estimate recorded on ' + (planId ? 'job plan' : 'job') : 'Approval already recorded';
    recordDelivery(tx, connection, 'quickBooksEstimates', status, source.subject, now);
  }

  async function ingest({ companyId, type, method, gmailConnectionId, mail, readAttachments, now = new Date() }) {
    const company = companyRef(companyId);
    const connection = connectionRef(companyId);
    if (!supportsWorkflow(companyId, type)) return;
    const accepts = (companyData, settings) => isEnabled(companyData, type)
      && deliveryMethod(settings, companyData?.emailWorkflowFlags) === method
      && (method !== 'gmail' || (settings.gmail?.id === gmailConnectionId
        && now.getTime() >= (settings.gmail.enabledSince?.[type] || settings.gmail.startedAt)));
    const [companySnap, connectionSnap] = await Promise.all([company.get(), connection.get()]);
    if (!accepts(companySnap.data(), connectionSnap.data() || {})) return;

    const verification = method === 'forwarding' && gmailVerification(mail);
    if (verification) {
      await db.runTransaction(async (tx) => {
        const [currentCompany, currentSettings] = await Promise.all([tx.get(company), tx.get(connection)]);
        if (!accepts(currentCompany.data(), currentSettings.data() || {})) return;
        tx.set(connection, { [type]: { verification: { ...verification, receivedAt: now } } }, { merge: true });
      });
      return;
    }

    const expectedReceipt = type === 'alphaReceipts'
      && /@awspoolsupply\.com$/i.test(mail.from) && senderAuthenticated(mail.dkim, 'awspoolsupply.com')
      && (/\bInvoice\s*#\s*:?\s*INV\d+\b/i.test(mail.subject) || CREDIT_DOCUMENT.test(mail.subject));
    const approval = type === 'quickBooksEstimates' ? quickBooksApproval(mail) : null;
    const lead = type === 'murdockHqLeads' ? murdockHqLead(mail) : null;
    const id = hash(JSON.stringify(approval
      ? [type, approval.number, approval.approvedOn, approval.totalCents]
      : [type, lead?.externalId || mail.messageId || hash(mail.subject + '\n' + mail.body)]));
    const message = mailRef(companyId, id);
    const draft = expectedReceipt ? alphaReceipt(mail) : null;
    const attachments = [];
    if (draft && readAttachments && !(await message.get()).exists) {
      for (const [index, file] of (await readAttachments()).entries()) {
        const path = `companies/${companyId}/emailReceiptSources/${id}/${index}-${hash(file.buffer)}.pdf`;
        await bucket().file(path).save(file.buffer, { resumable: false, contentType: 'application/pdf' });
        attachments.push({ name: file.name, path });
      }
    }

    await db.runTransaction(async (tx) => {
      const [currentCompany, currentSettings, existing] = await Promise.all([tx.get(company), tx.get(connection), tx.get(message)]);
      if (!accepts(currentCompany.data(), currentSettings.data() || {}) || existing.exists) return;
      const source = { from: mail.from, subject: mail.subject, body: mail.body, receivedAt: now };
      if (type === 'quickBooksEstimates') {
        await storeApproval(tx, companyId, message, source, approval, now);
      } else if (type === 'murdockHqLeads') {
        if (lead) writeMurdockHqLead(tx, { company, companyData: currentCompany.data(), message, lead, type, now });
        recordDelivery(tx, connection, type, lead ? 'Lead created and company alerted' : 'Murdock HQ lead could not be verified', '', now);
      } else if (draft) {
        const autoSaveAttempted = reconciliationMode(currentSettings.data()) === 'autoSave';
        const saved = autoSaveAttempted ? await autoSaveReceipt(tx, { company, connection, sourceId: id, draft }) : null;
        const record = { ...source, type, draft, attachments, autoSaveAttempted };
        if (saved?.duplicate) {
          tx.create(message, { ...record, status: 'duplicate', reviewQueue: false, receiptId: saved.receiptId });
          recordDelivery(tx, connection, type, 'Receipt already saved', source.subject, now);
          return;
        }
        tx.create(message, saved ? {
          ...record, status: 'saved', reviewQueue: false, receiptId: saved.receiptId,
          savedAutomatically: true, savedAt: FieldValue.serverTimestamp(),
        } : { ...record, status: 'pending', reviewQueue: true });
        const alert = alphaReceiptAlert(companyId, id, draft, saved?.receiptId);
        tx.create(company.collection('alerts').doc(alert.id), alert);
        const reviewStatus = alphaNeedsCreditReview(draft) ? 'Return or credit received for review' : 'Receipt received for review';
        recordDelivery(tx, connection, type, saved ? 'Receipt saved automatically' : reviewStatus, source.subject, now);
      } else {
        recordDelivery(tx, connection, type, 'Alpha Water invoice could not be verified', source.subject, now);
      }
    });
  }

  async function receive(request, response) {
    if (request.method !== 'POST') return response.status(405).end();
    if (!configValid()) return response.status(503).end();
    const body = request.rawBody;
    if (Buffer.isBuffer(body) && body.length > MAX_MAIL_BYTES) return response.status(413).end();
    if (!validSignature(body, request.get('X-Twilio-Email-Event-Webhook-Timestamp'),
      request.get('X-Twilio-Email-Event-Webhook-Signature'), publicKey())) return response.status(401).end();

    let payload;
    try {
      payload = await readMultipart(body, request.get('content-type'));
    } catch {
      return response.status(400).end();
    }
    const mail = readMail(payload.fields);
    const [localPart, domain] = mail.recipient.split('@');
    if (domain !== inboundDomain() || !/^(?:estimates|receipts|leads)-[a-f0-9]{36}$/.test(localPart || '')) return response.status(204).end();

    try {
      const route = (await routeRef(localPart).get()).data();
      if (!route || !TYPES.includes(route.type)) return response.status(204).end();
      await ingest({ ...route, method: 'forwarding', mail, readAttachments: () => payload.attachments });
      return response.status(204).end();
    } catch (error) {
      console.error('Email workflow delivery failed', { code: error?.code || 'internal' });
      return response.status(503).end();
    }
  }

  const receipt = createReceiptReview({ db, bucket, actorFor, companyRef, connectionRef, mailRef, isEnabled });
  return { admin, job, receipt, receive, ingest };
}

module.exports = { createEmailWorkflows, deliveryMethod, workflowFlags };
