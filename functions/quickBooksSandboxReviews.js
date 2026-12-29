const { randomUUID } = require('node:crypto');
const { active, documentId, fail } = require('./companyActor');
const { hash, realmId } = require('./quickBooksSandboxClient');
const { customer, item, invoice, itemFilters, localInvoice, selectBackfillInvoices, canLookUpInvoiceNumber, findQuickBooksInvoices } = require('./quickBooksSandboxPreview');
const { dateKey } = require('./billingCalendar');
const { millis } = require('./billingMath');
const { preflightInvoiceBatch } = require('./quickBooksSandboxInvoicePreflight');
const { runInvoiceExport } = require('./quickBooksSandboxInvoiceExport');
const { canPrepareDemoMatches, prepareDemoMatches } = require('./quickBooksSandboxDemoMatches');

const pageSize = 25;
const kinds = new Set(['customers', 'products', 'services', 'invoices']);
const read = { get: ref => ref.get() };
const strings = (...values) => values.find(value => typeof value === 'string' && value.trim())?.trim().slice(0, 500) || '';
const cents = value => (typeof value === 'number' || typeof value === 'string' && /^-?\d+$/.test(value)) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
const currencyCode = value => typeof value === 'string' && /^[A-Z]{3}$/i.test(value) ? value.toUpperCase() : '';
const address = value => typeof value === 'string' ? strings(value) : [value?.streetAddress || value?.line1, value?.unit || value?.line2, value?.city, value?.state, value?.zip ?? value?.zipCode].filter(Boolean).join(', ');
const named = row => strings(row.name, row.displayName, row.commonName, row.specificName, row.description);
const reviewAnchor = (connectionRef, realm, kind, side, id) => connectionRef.collection('recordReviews').doc(hash(JSON.stringify([realm, kind, side, id])));
const invoiceAdjustments = {
  creditAmountCents: 'Credit', stripeCreditAmountCents: 'Stripe credit', amountRefundedCents: 'Refunded',
  amountReversedCents: 'Reversed', writeOffAmountCents: 'Written off', refundCreditCents: 'Refund credit', disputeCreditCents: 'Dispute credit',
};

function localCollection(db, actor, kind) {
  if (kind === 'invoices') return db.collection('salesInvoices');
  if (kind === 'products') return actor.companyRef.collection('settings').doc('genericItems').collection('genericItems');
  return actor.companyRef.collection(kind === 'customers' ? 'customers' : 'salesCatalogItems');
}

function localRecord(snapshot, actor, kind) {
  if (!snapshot.exists) return null;
  const row = snapshot.data();
  const id = snapshot.id;
  const sourceVersion = snapshot.updateTime && `${snapshot.updateTime.seconds}:${snapshot.updateTime.nanoseconds}`;
  if (kind === 'invoices') {
    if (row.companyId !== actor.companyId) return null;
    const timeZone = actor.company.billingTimeZone || actor.company.timeZone || 'UTC';
    const result = localInvoice(snapshot, timeZone);
    const dueDate = millis(row.dueDate) ? dateKey(row.dueDate, timeZone).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3') : '';
    const lines = Array.isArray(row.lineItems) ? row.lineItems : [];
    const adjustments = Object.entries(invoiceAdjustments).filter(([key]) => cents(row[key])).map(([key, label]) => ({ label, amountCents: cents(row[key]) }));
    return { ...result, dueDate, sourceVersion: sourceVersion || '', adjustments, lineCount: lines.length, lines: lines.slice(0, 20).map(line => ({
      label: strings(line?.name, line?.description), description: strings(line?.description),
      quantity: line?.quantity ?? null, amountCents: cents(line?.totalAmountCents ?? line?.amountCents),
    })) };
  }
  if (kind === 'customers') return {
    id, sourceVersion: sourceVersion || '', name: strings(row.name, row.displayName, [row.firstName, row.lastName].filter(Boolean).join(' '), row.company),
    company: strings(row.company, row.companyName), email: strings(row.email), phone: strings(row.phoneNumber, row.phone),
    address: strings(address(row.billingAddress)), active: active(row),
  };
  if (kind === 'services' && (row.type || 'service') !== 'service') return null;
  if (kind === 'products' && row.mergedIntoProductId) return null;
  return {
    id, sourceVersion: sourceVersion || '', name: named(row), description: strings(row.description), sku: strings(row.sku),
    unitPriceCents: cents(kind === 'services' ? row.unitAmountCents : row.sellPrice ?? row.billingRate ?? row.defaultSellPrice),
    currency: currencyCode(row.currency || actor.company.currency || 'USD'),
    taxable: typeof row.taxable === 'boolean' ? row.taxable : null, active: active(row) && !row.archived,
  };
}

const customerFields = { name: 'Name', company: 'Company name', email: 'Email', phone: 'Phone', address: 'Billing address', active: 'Active' };
const itemFields = { name: 'Name', description: 'Description', sku: 'SKU', unitPriceCents: 'Unit price', taxable: 'Taxable', active: 'Active' };
const invoiceFields = { number: 'Number', customer: 'Customer', date: 'Invoice date', dueDate: 'Due date', currency: 'Currency', totalCents: 'Total', taxCents: 'Tax', balanceCents: 'Open balance', lines: 'Line items' };

async function remoteRecord(query, kind, id, homeCurrency, allowMissing) {
  if (!id) return null;
  const entity = kind === 'customers' ? 'Customer' : kind === 'invoices' ? 'Invoice' : 'Item';
  const itemFilter = itemFilters[kind] ? ` AND ${itemFilters[kind]}` : '';
  const activeFilter = entity === 'Invoice' ? '' : ' AND Active IN (true, false)';
  const rows = await query(entity, `SELECT * FROM ${entity} WHERE Id = '${id}'${itemFilter}${activeFilter} MAXRESULTS 1`);
  const row = rows[0];
  if (!row && allowMissing) return null;
  if (rows.length !== 1 || row?.Id !== id) fail('not-found', 'This QuickBooks record is unavailable. Choose another record.');
  const sourceVersion = strings(row.SyncToken);
  if (kind === 'invoices') return { ...invoice(row, homeCurrency), sourceVersion };
  if (kind === 'customers') return { ...customer(row), sourceVersion };
  return { ...item(row), sourceVersion, currency: currencyCode(homeCurrency) };
}

function comparison(kind, local, quickBooks) {
  const schema = kind === 'customers' ? customerFields : kind === 'invoices' ? invoiceFields : itemFields;
  const fields = Object.entries(schema).map(([id, label]) => ({
    id, label, local: local?.[id] ?? null, quickBooks: quickBooks?.[id] ?? null,
    differs: JSON.stringify(local?.[id] ?? null) !== JSON.stringify(quickBooks?.[id] ?? null) ||
      (id.endsWith('Cents') && local?.currency !== quickBooks?.currency),
  }));
  const fingerprintLocal = local && { ...local };
  // The Firestore snapshot version already covers the due date. Preserve existing approvals when showing it in the review.
  if (kind === 'invoices' && fingerprintLocal) delete fingerprintLocal.dueDate;
  return { fields, fingerprint: hash(JSON.stringify([fingerprintLocal, quickBooks])) };
}

function validatedDecision(input, { kind, local, quickBooks, fields }) {
  const decision = input.decision;
  if (decision === 'defer') return { decision, choices: {} };
  if ((decision === 'dripDrop' && local) || (decision === 'quickBooks' && quickBooks)) {
    return { decision, choices: {} };
  }
  if (decision !== 'fields' || kind === 'invoices' || !local || !quickBooks) fail('invalid-argument', 'Choose which record to keep or review it later.');
  const choices = {};
  for (const field of fields.filter(field => field.differs)) {
    const choice = input.choices?.[field.id];
    if (choice !== 'dripDrop' && choice !== 'quickBooks') fail('invalid-argument', 'Choose a source for every difference.');
    choices[field.id] = choice;
  }
  return { decision, choices };
}

function exportRecord(connectionRef, collection, realm, id) {
  return connectionRef.collection(collection).doc(hash(JSON.stringify([realm, id])));
}

function validReference(id) {
  return typeof id === 'string' && id && id === id.trim() && id !== '.' && id !== '..' && !id.includes('/') && id.length <= 500;
}

function invoicePreflightOptions({ db, actor, query, realm, homeCurrency, connectionRef, get, getQuery }) {
  const fingerprint = local => comparison('invoices', local, null).fingerprint;
  const readReview = async (kind, id) => (await get(reviewAnchor(connectionRef, realm, kind, 'dripDrop', id))).data();
  const mappings = new Map();
  async function checkMapping(kind, id) {
    const review = await readReview(kind, id);
    if (!review || review.decision === 'defer' || !realmId(review.quickBooksId)) return null;
    const current = localRecord(await get(localCollection(db, actor, kind).doc(id)), actor, kind);
    if (!current?.active) return null;
    const remote = await remoteRecord(query, kind, review.quickBooksId, homeCurrency, true);
    return remote?.active && (kind === 'customers' || !remote.taxable) &&
      review.fingerprint === comparison(kind, current, remote).fingerprint ? remote : null;
  }
  async function verifyMapping(kind, id) {
    if (!validReference(id)) return null;
    const cacheKey = `${kind}/${id}`;
    if (!mappings.has(cacheKey)) mappings.set(cacheKey, checkMapping(kind, id));
    return mappings.get(cacheKey);
  }
  async function resolveInvoiceLines(snapshot, local) {
    const source = snapshot.data();
    const saved = (await get(exportRecord(connectionRef, 'invoiceExportMatches', realm, snapshot.id))).data();
    if (source.devMockData === true && saved?.fingerprint === fingerprint(local) && saved.items?.length === source.lineItems.length) {
      const items = [];
      for (const link of saved.items) {
        const kind = link.type === 'Service' ? 'services' : 'products';
        const item = realmId(link.id) ? await remoteRecord(query, kind, link.id, homeCurrency, true) : null;
        items.push(item?.active && !item.taxable && item.type === link.type ? item : null);
      }
      return items;
    }
    const items = [];
    for (const line of source.lineItems) items.push(!line.type || line.type === 'service' ? await verifyMapping('services', line.catalogItemId) : null);
    return items;
  }
  return { query, homeCurrency, get, getQuery, companyId: actor.companyId, collection: localCollection(db, actor, 'invoices'), payments: db.collection('salesPayments'),
    adjustments: db.collection('salesPaymentAdjustments'),
    timeZone: actor.company.billingTimeZone || actor.company.timeZone || 'UTC', readReview, verifyMapping, resolveInvoiceLines, fingerprint,
    readLocal: snapshot => localRecord(snapshot, actor, 'invoices'),
    readRemoteInvoice: id => realmId(id) ? remoteRecord(query, 'invoices', id, homeCurrency, true) : null };
}

function createSandboxRecordReview({ db, authorize, withSandboxQuery, connections, now }) {
  return async request => {
    const input = request.data || {};
    const companyId = documentId(input.companyId, 'Company');
    const uid = request.auth?.uid;
    const actor = await authorize(companyId, uid);
    const { kind, action, side } = input;
    if (!kinds.has(kind)) fail('invalid-argument', 'Choose a record type.');
    const collection = localCollection(db, actor, kind);
    const connectionRef = db.collection(connections).doc(companyId);

    if (['preflightInvoices', 'previewInvoiceExport', 'exportInvoice', 'prepareDemoMatches'].includes(action)) {
      if (kind !== 'invoices') fail('invalid-argument', 'Choose an invoice to export.');
      const batch = action === 'preflightInvoices';
      if (batch && (!Array.isArray(input.ids) || input.ids.length < 1 || input.ids.length > 10)) fail('invalid-argument', 'Choose an invoice batch of up to 10 records.');
      const ids = [...new Set((batch ? input.ids : [input.id]).map(id => documentId(id, 'Invoice')))];
      const result = await withSandboxQuery(companyId, async (query, { realm, homeCurrency, connectionId }, create) => {
        const options = (get, getQuery) => invoicePreflightOptions({ db, actor, query, realm, homeCurrency, connectionRef, get, getQuery });
        if (batch) return preflightInvoiceBatch({ ids, ...options(read.get) });
        const [id] = ids;
        const invoiceRef = collection.doc(id);
        const snapshot = await invoiceRef.get();
        const local = localRecord(snapshot, actor, kind);
        if (!local) fail('not-found', 'This DripDrop invoice is unavailable.');
        const source = snapshot.data();
        const approvedRef = exportRecord(connectionRef, 'invoiceExports', realm, id);
        const customerRef = validReference(source.customerId) ? localCollection(db, actor, 'customers').doc(source.customerId) : null;
        const customerSnapshot = await customerRef?.get();
        const demo = canPrepareDemoMatches(source, customerSnapshot?.data());
        async function checkAccess(reader = read) {
          await authorize(companyId, uid, reader);
          const connected = (await reader.get(connectionRef)).data();
          if (connected?.realm !== realm || connected?.connectionId !== connectionId || connected.reconnectRequired) {
            fail('aborted', 'The QuickBooks sandbox connection changed. Open the export again.');
          }
        }
        if (action === 'prepareDemoMatches') {
          if (!demo || input.approved !== true) fail('failed-precondition', 'Confirm preparation of the synthetic sandbox matches.');
          const localFingerprint = comparison(kind, local, null).fingerprint;
          const invoiceReviewRef = reviewAnchor(connectionRef, realm, kind, 'dripDrop', id);
          const invoiceReview = (await invoiceReviewRef.get()).data();
          if (invoiceReview?.decision !== 'dripDrop' || invoiceReview.quickBooksId || invoiceReview.fingerprint !== localFingerprint) fail('failed-precondition', 'Save a current Keep DripDrop review before preparing demo matches.');
          if ((await approvedRef.get()).exists || (await findQuickBooksInvoices(query, local.number)).length) fail('already-exists', 'This invoice already has an export or a QuickBooks match.');
          const primary = reviewAnchor(connectionRef, realm, 'customers', 'dripDrop', source.customerId);
          const prior = (await primary.get()).data();
          if (prior?.quickBooksId && !(await options(read.get).verifyMapping('customers', source.customerId))) fail('failed-precondition', 'Review the saved customer match before preparing this invoice.');
          const { quickBooksCustomerId: matchId, items } = await prepareDemoMatches({ invoice: source, customer: customerSnapshot.data(),
            companyId, query, create, checkAccess, matchedCustomerId: prior?.quickBooksId });
          const secondary = reviewAnchor(connectionRef, realm, 'customers', 'quickBooks', matchId);
          const syncedCustomer = await remoteRecord(query, 'customers', matchId, homeCurrency);
          await db.runTransaction(async tx => {
            await checkAccess(tx);
            const [currentInvoice, currentCustomer, currentReview, otherReview, currentApproval, currentInvoiceReview] = await Promise.all([
              tx.get(invoiceRef), tx.get(customerRef), tx.get(primary), tx.get(secondary), tx.get(approvedRef), tx.get(invoiceReviewRef),
            ]);
            const fresh = localRecord(currentInvoice, actor, kind);
            const localCustomer = localRecord(currentCustomer, actor, 'customers');
            if (!fresh || !localCustomer || currentApproval.exists || comparison(kind, fresh, null).fingerprint !== localFingerprint ||
              currentInvoiceReview.data()?.revision !== invoiceReview.revision || currentReview.data()?.revision !== prior?.revision ||
              (otherReview.exists && otherReview.data().revision !== prior?.revision)) fail('aborted', 'A record or match changed. Reopen the export.');
            if (!prior?.quickBooksId) {
              const saved = { kind: 'customers', realm, localId: source.customerId, quickBooksId: matchId, decision: 'dripDrop', choices: {},
                fingerprint: comparison('customers', localCustomer, syncedCustomer).fingerprint, revision: randomUUID(), reviewedBy: uid, reviewedAt: now() };
              tx.set(primary, saved);
              tx.set(secondary, saved);
            }
            tx.set(exportRecord(connectionRef, 'invoiceExportMatches', realm, id), { fingerprint: localFingerprint, items, reviewedBy: uid, reviewedAt: now() });
          });
          return { matched: true };
        }
        return runInvoiceExport({ action, input, db, now, uid, query, create, approvedRef, authorizeTransaction: checkAccess,
          canPrepareDemo: demo, prepare: async (get, getQuery) => (await preflightInvoiceBatch({ ids, ...options(get, getQuery), includePayload: true })).rows[0] });
      });
      await authorize(companyId, uid);
      return result;
    }

    if (action === 'listLocal') {
      if (kind === 'invoices') {
        const page = await selectBackfillInvoices(db, actor, { ...input, afterInvoiceId: input.cursor }, pageSize);
        await authorize(companyId, uid);
        return { rows: page.selected.map(snapshot => localRecord(snapshot, actor, kind)), next: page.nextAfterInvoiceId };
      }
      const ordered = collection.orderBy('__name__').limit(pageSize + 1);
      const cursor = input.cursor ? documentId(input.cursor, 'Page cursor') : '';
      const { docs } = await (cursor ? ordered.startAfter(cursor) : ordered).get();
      const selected = docs.slice(0, pageSize);
      await authorize(companyId, uid);
      return { rows: selected.map(snapshot => localRecord(snapshot, actor, kind)).filter(Boolean), next: docs.length > pageSize ? selected.at(-1).id : null };
    }

    if (!['read', 'save', 'clear', 'listDecisions'].includes(action) || !['dripDrop', 'quickBooks'].includes(side)) fail('invalid-argument', 'Choose a review action and record.');
    const checkedId = (value, source) => {
      if (source === 'dripDrop') return documentId(value, 'DripDrop record');
      if (!realmId(value)) fail('invalid-argument', 'Choose a valid QuickBooks record.');
      return value;
    };
    if (action === 'listDecisions') {
      if (!Array.isArray(input.ids) || input.ids.length > pageSize) fail('invalid-argument', 'Choose up to 25 records.');
      const ids = [...new Set(input.ids.map(value => checkedId(value, side)))];
      const connection = (await connectionRef.get()).data();
      if (!realmId(connection?.realm) || !connection.credentials || connection.reconnectRequired) return { decisions: [] };
      const decisions = await Promise.all(ids.map(async id => {
        const review = (await reviewAnchor(connectionRef, connection.realm, kind, side, id).get()).data();
        return review ? { id, decision: review.decision } : null;
      }));
      await authorize(companyId, uid);
      return { decisions: decisions.filter(Boolean) };
    }

    const id = checkedId(input.id, side);
    const opposite = side === 'dripDrop' ? 'quickBooks' : 'dripDrop';
    const idField = { dripDrop: 'localId', quickBooks: 'quickBooksId' };
    const result = await withSandboxQuery(companyId, async (query, { realm, connectionId, homeCurrency }) => {
      const anchor = (source, value) => reviewAnchor(connectionRef, realm, kind, source, value);
      const primary = anchor(side, id);
      const existing = (await primary.get()).data();
      const rawMatch = input.matchId ?? (existing?.[idField[opposite]] || input.suggestedMatchId);
      const matchId = rawMatch ? checkedId(rawMatch, opposite) : '';
      const findInvoiceMatch = kind === 'invoices' && side === 'dripDrop' && action === 'read' &&
        input.findInvoiceMatch === true && input.matchId == null && !matchId;
      const allowMissingMatch = action === 'read' && input.matchId == null;
      const localId = side === 'dripDrop' ? id : matchId;
      const quickBooksId = side === 'quickBooks' ? id : matchId;
      const secondary = matchId ? anchor(opposite, matchId) : null;
      const localRef = localId ? collection.doc(localId) : null;
      const readLocal = async reader => {
        if (!localRef) return null;
        const record = localRecord(await reader.get(localRef), actor, kind);
        if (!record && !(allowMissingMatch && side === 'quickBooks')) fail('not-found', 'This DripDrop record is unavailable. Choose another record.');
        return record;
      };
      if (findInvoiceMatch) {
        const local = await readLocal(read);
        let quickBooks = null;
        let invoiceMatch = 'numberUnavailable';
        if (canLookUpInvoiceNumber(local.number)) {
          const matches = await findQuickBooksInvoices(query, local.number);
          const match = matches[0];
          if (matches.length === 1 && match.DocNumber === local.number && realmId(match.Id)) {
            quickBooks = { ...invoice(match, homeCurrency), sourceVersion: strings(match.SyncToken) };
          }
          invoiceMatch = quickBooks ? 'found' : matches.length ? 'ambiguous' : 'missing';
        }
        return { kind, local, quickBooks, ...comparison(kind, local, quickBooks), review: existing || null, invoiceMatch };
      }
      const checkConnection = async tx => {
        await authorize(companyId, uid, tx);
        const saved = (await tx.get(connectionRef)).data();
        if (saved?.realm !== realm || saved?.connectionId !== connectionId || saved.reconnectRequired) fail('aborted', 'The QuickBooks connection changed. Reopen the review.');
      };
      if (action === 'clear') {
        await db.runTransaction(async tx => {
          await checkConnection(tx);
          const current = (await tx.get(primary)).data();
          if (!current || current.revision !== input.revision) fail('aborted', 'This review changed. Reopen it before clearing the decision.');
          const paired = current[idField[opposite]];
          const pairedRef = paired ? anchor(opposite, paired) : null;
          if (pairedRef && (await tx.get(pairedRef)).data()?.revision !== current.revision) {
            fail('aborted', 'The matching review changed. Reopen the review.');
          }
          tx.delete(primary);
          if (pairedRef) tx.delete(pairedRef);
        });
        return { review: null };
      }
      const quickBooks = await remoteRecord(query, kind, quickBooksId, homeCurrency, allowMissingMatch && side === 'dripDrop');
      const getComparison = async reader => {
        const local = await readLocal(reader);
        return { kind, local, quickBooks, ...comparison(kind, local, quickBooks) };
      };
      if (action === 'read') {
        const result = await getComparison(read);
        return { ...result, review: existing || null, matchUnavailable: Boolean(matchId && (!result.local || !result.quickBooks)) };
      }

      return db.runTransaction(async tx => {
        await checkConnection(tx);
        const [comparison, primarySnapshot, secondarySnapshot] = await Promise.all([
          getComparison(tx), tx.get(primary), secondary ? tx.get(secondary) : null,
        ]);
        const current = primarySnapshot.data();
        const other = secondarySnapshot?.data();
        if ((current?.revision || '') !== input.revision || comparison.fingerprint !== input.fingerprint) {
          fail('aborted', 'A record or decision changed. Reopen the review before saving.');
        }
        if ((current?.[idField[opposite]] && current[idField[opposite]] !== matchId) || (other && other.revision !== current?.revision)) {
          fail('already-exists', 'One of these records is already matched. Clear its saved review before choosing a different match.');
        }
        const review = {
          kind, realm, localId, quickBooksId, ...validatedDecision(input, comparison), fingerprint: comparison.fingerprint,
          revision: randomUUID(), reviewedBy: uid, reviewedAt: now(),
        };
        tx.set(primary, review);
        if (secondary) tx.set(secondary, review);
        return { review };
      });
    });
    await authorize(companyId, uid);
    return result;
  };
}

module.exports = { createSandboxRecordReview };
