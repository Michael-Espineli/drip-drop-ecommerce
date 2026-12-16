const { FieldPath, FieldValue } = require('firebase-admin/firestore');
const { active, can, documentId, fail } = require('./companyActor');
const {
  alphaInvoiceNumber, alphaNeedsCreditReview, cents, clean, dateString, hash, normalizeName, validInvoiceNumber,
} = require('./emailWorkflowParsing');

const aliases = (connection) => connection.collection('technicianAliases');
const aliasId = (name) => hash(normalizeName(name));
const MURDOCK_COMPANY_ID = 'com_b0a2fcda-6eb8-4024-8703-23aa6c53f78e';
const MANUAL_ALIAS_ACTIONS = new Set(['manualTechnicianMatch', 'rememberManualTechnician', 'aliases', 'setAlias', 'aliasUsage']);
const userDisplayName = (user) => clean(user.userName || user.name
  || [user.firstName, user.lastName].filter(Boolean).join(' ') || user.email, 160);
const dollars = (amount) => Number.isSafeInteger(amount) ? (amount / 100).toFixed(2) : '';

function roster(snapshot) {
  const users = new Map();
  for (const doc of snapshot.docs) {
    const user = doc.data();
    const name = userDisplayName(user);
    if (active(user) && name) users.set(user.userId || doc.id, { id: user.userId || doc.id, name });
  }
  return [...users.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function nameDistance(first, second) {
  let previous = Array.from({ length: second.length + 1 }, (_, index) => index);
  let beforePrevious = previous;
  for (let i = 0; i < first.length; i++) {
    const current = [i + 1];
    for (let j = 0; j < second.length; j++) {
      current[j + 1] = Math.min(previous[j + 1] + 1, current[j] + 1, previous[j] + Number(first[i] !== second[j]));
      if (i > 0 && j > 0 && first[i] === second[j - 1] && first[i - 1] === second[j]) {
        current[j + 1] = Math.min(current[j + 1], beforePrevious[j - 1] + 1);
      }
    }
    beforePrevious = previous;
    previous = current;
  }
  return previous[second.length];
}

function technicianMatch(value, users, rules) {
  const name = normalizeName(value);
  if (!name) return { id: '', reason: '', suggestions: [] };
  const rule = rules.get(aliasId(name));
  if (rule && rule.active !== false) {
    const match = users.find((user) => user.id === rule.userId);
    if (match) return { id: match.id, reason: 'Saved alias', suggestions: [] };
    return { id: '', reason: 'The saved alias points to an inactive technician', suggestions: [] };
  }

  const matches = users.filter((user) => {
    const full = normalizeName(user.name);
    const parts = full.split(' ');
    return full === name || parts[0] === name || parts.at(-1) === name;
  });
  if (matches.length === 1) return { id: matches[0].id, reason: 'Exact roster match', suggestions: [] };
  const suggestions = matches.length ? matches : users.map((user) => {
    const full = normalizeName(user.name);
    const distance = Math.min(nameDistance(name, full), ...full.split(' ').map((part) => nameDistance(name, part)));
    return { ...user, distance };
  }).filter((user) => user.distance <= (name.length >= 6 ? 2 : 1))
    .sort((a, b) => a.distance - b.distance || a.name.localeCompare(b.name));
  return { id: '', reason: matches.length ? 'Multiple technicians match this spelling' : '', suggestions: suggestions.slice(0, 4) };
}

async function selectors(tx, company) {
  const settings = company.collection('settings');
  const [users, canonical, legacy] = await Promise.all([
    tx.get(company.collection('companyUsers')),
    tx.get(settings.doc('vendors').collection('vendor')),
    tx.get(settings.doc('venders').collection('vender')),
  ]);
  const vendors = new Map();
  for (const doc of [...legacy.docs, ...canonical.docs]) {
    const value = doc.data();
    const name = clean(value.name, 160);
    if (name) vendors.set(value.id || doc.id, { id: value.id || doc.id, name });
  }
  const vendorList = [...vendors.values()].sort((a, b) => a.name.localeCompare(b.name));
  const alpha = vendorList.filter((vendor) => /^(alpha(?: water)?)(?: systems)?(?: inc)?$/.test(normalizeName(vendor.name)));
  return { users: roster(users), vendors: vendorList, vendorId: alpha.length === 1 ? alpha[0].id : '' };
}

async function vendorItems(tx, company, vendorId) {
  const bySku = new Map();
  const byId = new Map();
  if (!vendorId) return { bySku, byId };
  const records = company.collection('settings').doc('dataBase').collection('dataBase');
  const results = await Promise.all(['vendorId', 'venderId', 'storeId'].map((field) => tx.get(records.where(field, '==', vendorId))));
  for (const snapshot of results) {
    for (const doc of snapshot.docs) {
      const data = doc.data();
      if (byId.has(doc.id) || data.active === false || data.archived || data.mergedIntoProductId || data.mergedIntoVendorItemId
        || (data.vendorId || data.venderId || data.storeId) !== vendorId) continue;
      const item = { ...data, id: doc.id };
      byId.set(doc.id, item);
      const key = clean(data.sku, 100).toUpperCase();
      if (!key) continue;
      bySku.set(key, bySku.has(key) ? null : item);
    }
  }
  return { bySku, byId };
}

async function purchaseProducts(tx, company, vendorItemsForReceipt) {
  const items = new Map(vendorItemsForReceipt.filter(Boolean).map(item => [item.id, item]));
  if (!items.size) return new Map();
  const products = company.collection('settings').doc('genericItems').collection('genericItems');
  const explicitIds = [...new Set([...items.values()].map(item => item.productId || item.genericItemId)
    .filter(id => typeof id === 'string' && id && !id.includes('/') && id !== '.' && id !== '..'))];
  const legacy = [...items.values()].filter(item => !(item.productId || item.genericItemId)).map(item => item.id);
  const queries = [];
  for (let index = 0; index < legacy.length; index += 30) {
    const ids = legacy.slice(index, index + 30);
    queries.push(
      products.where('vendorItemIds', 'array-contains-any', ids),
      products.where('storeItemsIds', 'array-contains-any', ids),
      products.where('preferredVendorItemId', 'in', ids),
    );
  }
  const [direct, reverse] = await Promise.all([
    explicitIds.length ? tx.getAll(...explicitIds.map(id => products.doc(id))) : [],
    Promise.all(queries.map(query => tx.get(query))),
  ]);
  const usableProducts = [...direct, ...reverse.flatMap(result => result.docs)].filter(doc => doc.exists)
    .map(doc => ({ ...doc.data(), id: doc.id })).filter(product => !product.mergedIntoProductId && !product.mergedIntoVendorItemId);
  const byId = new Map(usableProducts.map(product => [product.id, product]));
  const owners = new Map();
  for (const product of byId.values()) {
    const vendorIds = new Set([
      ...(Array.isArray(product.vendorItemIds) ? product.vendorItemIds : []),
      ...(Array.isArray(product.storeItemsIds) ? product.storeItemsIds : []),
      product.preferredVendorItemId,
    ]);
    for (const id of vendorIds) owners.set(id, owners.has(id) ? null : product);
  }
  return new Map([...items].map(([id, item]) => {
    const explicit = item.productId || item.genericItemId;
    return [id, explicit ? byId.get(explicit) : owners.get(id)];
  }));
}

function summarize(data, users, rules, vendorId, catalog) {
  const draft = data.draft;
  const technician = technicianMatch(draft.poValue, users, rules);
  const reasons = [];
  if (alphaNeedsCreditReview(draft)) reasons.push('Return or vendor credit needs review');
  if ((!draft.creditDocument && !validInvoiceNumber(draft.number)) || !draft.date) reasons.push('Check the document number and date');
  if (!vendorId) reasons.push('Select the vendor');
  if (!technician.id) reasons.push(technician.reason || 'Confirm the technician');
  if (draft.truncated) reasons.push('The source contains more than 120 line items');
  if (!draft.lines.length || draft.lines.some((line) => !line.name || !Number(line.quantity)
    || line.priceCents === null || line.amountCents === null)) reasons.push('Check the line items');
  if (draft.lines.some((line) => catalog && !catalog.bySku.get(line.sku.toUpperCase()))) reasons.push('Review unmatched vendor items');
  const lineTotal = draft.lines.reduce((sum, line) => sum + (line.amountCents ?? 0), 0);
  if ([draft.subtotalCents, draft.taxCents, draft.totalCents].some((value) => value === null)
    || draft.subtotalCents !== lineTotal || draft.totalCents !== draft.subtotalCents + draft.taxCents
    || draft.lines.some((line) => Math.abs(Math.round(Number(line.quantity) * line.priceCents) - line.amountCents) > 1)) {
    reasons.push('Check the invoice totals');
  }
  return { technician, reasons };
}

function shapeDraft(data, users, rules, vendorId, catalog) {
  const { technician, reasons } = summarize(data, users, rules, vendorId, catalog);
  return {
    number: data.draft.number, date: data.draft.date, poValue: data.draft.poValue,
    creditReview: alphaNeedsCreditReview(data.draft),
    subtotal: dollars(data.draft.subtotalCents), tax: dollars(data.draft.taxCents), total: dollars(data.draft.totalCents),
    lines: data.draft.lines.map((line) => ({
      sku: line.sku, name: line.name, description: line.description ?? line.name,
      quantity: line.quantity, uom: line.uom, lotSerial: line.lotSerial,
      price: dollars(line.priceCents), amount: dollars(line.amountCents), taxable: line.taxable,
      catalogItem: catalog?.bySku.get(line.sku.toUpperCase())?.name || '',
      vendorItemId: catalog?.bySku.get(line.sku.toUpperCase())?.id || '',
    })),
    technician, reasons, vendorId,
  };
}

function validateDraft(input) {
  const number = alphaInvoiceNumber(input?.number);
  const date = dateString(input?.date);
  const subtotal = cents(input?.subtotal);
  const tax = cents(input?.tax);
  const total = cents(input?.total);
  if (!validInvoiceNumber(number) || !date || [subtotal, tax, total].some((amount) => amount === null)) {
    fail('invalid-argument', 'Enter a valid invoice number, date, subtotal, tax, and total.');
  }
  if (!Array.isArray(input.lines) || !input.lines.length || input.lines.length > 120) {
    fail('invalid-argument', 'Enter between 1 and 120 line items.');
  }
  const lines = input.lines.map((line) => {
    const name = clean(line?.name, 240);
    const description = clean(line?.description ?? line?.name, 500);
    const quantity = clean(line?.quantity, 30);
    const price = cents(line?.price);
    const amount = cents(line?.amount);
    if (!name || !/^-?\d{1,8}(?:\.\d{1,6})?$/.test(quantity) || Number(quantity) === 0 || price === null || amount === null) {
      fail('invalid-argument', 'Each line needs a name, quantity, unit price, and amount.');
    }
    return { name, description, quantity, price, amount, sku: clean(line.sku, 100), uom: clean(line.uom, 20),
      vendorItemId: line.vendorItemId ? documentId(line.vendorItemId, 'Vendor item') : '',
      lotSerial: clean(line.lotSerial, 90), taxable: line.taxable === true };
  });
  const lineTotal = lines.reduce((sum, line) => sum + line.amount, 0);
  const changedTotals = lines.some((line) => Math.abs(Math.round(Number(line.quantity) * line.price) - line.amount) > 1)
    || lineTotal !== subtotal || subtotal + tax !== total;
  if (changedTotals && input.confirmTotals !== true) fail('failed-precondition', 'Confirm the invoice totals before saving.');
  return { number, date: new Date(date + 'T12:00:00Z'), subtotal, tax, total, lines, notes: clean(input.notes, 2000) };
}

function createReceiptReview({ db, bucket, actorFor, companyRef, connectionRef, mailRef, isEnabled }) {
  return async (request) => {
    const input = request.data || {};
    const companyId = documentId(input.companyId, 'Company');
    const company = companyRef(companyId);
    const connection = connectionRef(companyId);
    const messages = connection.collection('messages');

    const result = await db.runTransaction(async (tx) => {
      const actor = await actorFor(tx, companyId, request.auth);
      const manualAction = companyId === MURDOCK_COMPANY_ID && MANUAL_ALIAS_ACTIONS.has(input.action);
      if ((!manualAction && !isEnabled(actor.company, 'alphaReceipts')) || !can(actor, '100')) {
        fail('permission-denied', 'Alpha receipt review is unavailable for this company.');
      }
      const mayManageAliases = can(actor, '104');
      if (input.action === 'manualTechnicianMatch' || input.action === 'rememberManualTechnician') {
        if (!manualAction) fail('permission-denied', 'The custom Alpha Water importer is unavailable for this company.');
        if (input.action === 'manualTechnicianMatch') {
          const spelling = normalizeName(input.spelling);
          if (!spelling) return { technician: technicianMatch('', [], new Map()), aliasKey: '', mayManageAliases };
          const key = aliasId(spelling);
          const [users, rule] = await Promise.all([
            tx.get(company.collection('companyUsers')),
            tx.get(aliases(connection).doc(key)),
          ]);
          const technician = technicianMatch(spelling, roster(users), new Map([[key, rule.data()]]));
          const usedAlias = rule.data()?.active !== false && technician.id && rule.data()?.userId === technician.id;
          return { technician, aliasKey: usedAlias ? key : '', mayManageAliases };
        }

        if (!mayManageAliases) fail('permission-denied', 'Receipt update permission is required to remember a technician spelling.');
        const receipt = await tx.get(company.collection('receipts').doc(documentId(input.receiptId, 'Receipt')));
        const data = receipt.data();
        const spelling = clean(data?.alphaTechnicianSpelling, 100);
        if (!data || data.source !== 'alphaWaterEmailImport' || data.emailReceiptSourceId || !normalizeName(spelling) || !data.techId) {
          fail('failed-precondition', 'Save a custom Alpha Water receipt with an assigned technician first.');
        }
        const key = aliasId(spelling);
        const ref = aliases(connection).doc(key);
        const [rule, users] = await Promise.all([tx.get(ref), tx.get(company.collection('companyUsers'))]);
        if (!roster(users).some((user) => user.id === data.techId)) fail('invalid-argument', 'Select an active company technician.');
        if (rule.exists && rule.data().active !== false && rule.data().userId !== data.techId) {
          fail('already-exists', 'This spelling is assigned to another technician. Edit it in Technician Aliases.');
        }
        tx.set(ref, { spelling, userId: data.techId, active: true, updatedBy: actor.name, updatedAt: FieldValue.serverTimestamp() });
        tx.update(receipt.ref, { emailTechnicianAliasKey: key });
        return { saved: true };
      }
      if (input.action === 'aliases' || input.action === 'setAlias') {
        if (!mayManageAliases) fail('permission-denied', 'Receipt update permission is required to manage technician aliases.');
        if (input.action === 'setAlias') {
          const spelling = clean(input.spelling, 100);
          if (!normalizeName(spelling)) fail('invalid-argument', 'Enter the vendor’s technician spelling.');
          const ref = aliases(connection).doc(aliasId(spelling));
          const saved = await tx.get(ref);
          if (input.create === true && saved.exists) fail('already-exists', 'This spelling already has a rule. Edit it in the list.');
          if (input.remove === true) {
            if (!saved.exists) fail('not-found', 'This technician alias could not be found.');
            tx.update(ref, { active: false, updatedBy: actor.name, updatedAt: FieldValue.serverTimestamp() });
            return { saved: true };
          }
          const users = roster(await tx.get(company.collection('companyUsers')));
          const person = users.find((user) => user.id === input.userId);
          if (!person) fail('invalid-argument', 'Select an active company technician.');
          tx.set(ref, { spelling, userId: person.id, active: true, updatedBy: actor.name, updatedAt: FieldValue.serverTimestamp() });
          return { saved: true };
        }
        const cursor = input.cursor ? documentId(input.cursor, 'Alias page') : '';
        let query = aliases(connection).orderBy(FieldPath.documentId()).limit(51);
        if (cursor) query = query.startAfter(cursor);
        const [records, users] = await Promise.all([tx.get(query), tx.get(company.collection('companyUsers'))]);
        return {
          aliases: records.docs.slice(0, 50).map((doc) => ({ id: doc.id, ...doc.data() })),
          cursor: records.size > 50 ? records.docs[49].id : '',
          users: roster(users),
        };
      }

      if (input.action === 'aliasUsage') {
        if (!mayManageAliases) fail('permission-denied', 'Receipt update permission is required to view alias usage.');
        const spelling = clean(input.spelling, 100);
        const cursor = input.cursor ? documentId(input.cursor, 'Receipt page') : '';
        if (!normalizeName(spelling)) fail('invalid-argument', 'Enter the vendor’s technician spelling.');
        let query = company.collection('receipts').where('emailTechnicianAliasKey', '==', aliasId(spelling))
          .orderBy(FieldPath.documentId()).limit(51);
        if (cursor) query = query.startAfter(cursor);
        const records = await tx.get(query);
        return {
          receipts: records.docs.slice(0, 50).map((doc) => ({
            id: doc.id, number: doc.data().invoiceNum, technician: doc.data().tech || '',
          })),
          cursor: records.size > 50 ? records.docs[49].id : '',
        };
      }

      if (input.action === 'count') {
        const pending = await tx.get(messages.where('reviewQueue', '==', true).count());
        return { count: pending.data().count };
      }

      if (input.action === 'list') {
        const cursor = input.cursor ? documentId(input.cursor, 'Receipt queue page') : '';
        const ignored = input.ignored === true;
        const filtered = ignored ? messages.where('status', '==', 'ignored') : messages.where('reviewQueue', '==', true);
        let query = filtered.orderBy(FieldPath.documentId()).limit(31);
        if (cursor) query = query.startAfter(cursor);
        const [queue, options] = await Promise.all([tx.get(query), selectors(tx, company)]);
        const catalog = await vendorItems(tx, company, options.vendorId);
        const docs = queue.docs.slice(0, 30);
        const names = [...new Set(docs.map((doc) => normalizeName(doc.data().draft.poValue)).filter(Boolean))];
        const rules = new Map(await Promise.all(names.map(async (name) => {
          const id = aliasId(name);
          return [id, (await tx.get(aliases(connection).doc(id))).data()];
        })));
        return {
          drafts: docs.map((doc) => {
            const data = doc.data();
            const { reasons, technician } = summarize(data, options.users, rules, options.vendorId, catalog);
            return {
              id: doc.id, date: data.draft.date, number: data.draft.number, subject: data.subject,
              receivedAt: data.receivedAt, total: dollars(data.draft.totalCents),
              poValue: data.draft.poValue, technician: options.users.find((user) => user.id === technician.id)?.name || '',
              reasons, ignoredAt: data.ignoredAt || null,
            };
          }),
          cursor: queue.size > 30 ? docs.at(-1).id : '',
          mayManageAliases,
        };
      }

      const id = documentId(input.id, 'Emailed receipt');
      const source = await tx.get(mailRef(companyId, id));
      const data = source.data();
      if (!data || data.type !== 'alphaReceipts') fail('not-found', 'Emailed receipt not found.');
      if (input.action === 'ignore' || input.action === 'restore') {
        if (!mayManageAliases) fail('permission-denied', 'Receipt update permission is required to ignore or restore this receipt.');
        const ignore = input.action === 'ignore';
        if (data.receiptId || (data.status !== 'ignored' && data.reviewQueue !== true)) {
          fail('failed-precondition', 'This receipt is no longer available for reconciliation.');
        }
        if ((data.status === 'ignored') !== ignore) {
          tx.update(source.ref, ignore ? {
            status: 'ignored', reviewQueue: false, ignoredBy: actor.uid, ignoredAt: FieldValue.serverTimestamp(),
          } : {
            status: 'pending', reviewQueue: true, ignoredBy: FieldValue.delete(), ignoredAt: FieldValue.delete(),
          });
        }
        return { ignored: ignore };
      }
      if (input.action === 'attachment') {
        const attachment = Number.isSafeInteger(input.index) ? data.attachments?.[input.index] : null;
        if (!attachment) fail('not-found', 'Receipt attachment not found.');
        return { attachment };
      }
      const key = normalizeName(data.draft.poValue) ? aliasId(data.draft.poValue) : null;
      const ruleRef = key ? aliases(connection).doc(key) : null;
      const [options, alias] = await Promise.all([selectors(tx, company), ruleRef ? tx.get(ruleRef) : null]);
      const rules = new Map(key ? [[key, alias?.data()]] : []);
      if (input.action === 'detail') {
        const draft = shapeDraft(data, options.users, rules, options.vendorId, await vendorItems(tx, company, options.vendorId));
        return {
          ...options, ...draft, from: data.from, subject: data.subject, body: data.body, receivedAt: data.receivedAt,
          status: data.status, receiptId: data.receiptId || '', attachments: data.attachments.map(({ name }) => name),
          maySave: data.status !== 'ignored' && can(actor, '102'),
          mayIgnore: mayManageAliases && !data.receiptId && (data.reviewQueue === true || data.status === 'ignored'),
          mayManageAliases,
        };
      }
      if (input.action !== 'save') fail('invalid-argument', 'Choose a valid receipt review action.');
      if (!can(actor, '102')) fail('permission-denied', 'Receipt creation permission is required to save this receipt.');
      if (data.receiptId) return { receiptId: data.receiptId };
      if (data.status === 'ignored') fail('failed-precondition', 'Restore this receipt to reconciliation before saving it.');
      if (alphaNeedsCreditReview(data.draft) || input.draft?.creditDocument === true) {
        fail('failed-precondition', 'This source includes a return or vendor credit. Keep it in Receipt Reconciliation for credit review.');
      }

      const draft = validateDraft(input.draft);
      if ([draft.subtotal, draft.tax, draft.total].some((amount) => amount < 0)
        || draft.lines.some((line) => Number(line.quantity) < 0 || line.price < 0 || line.amount < 0)) {
        fail('failed-precondition', 'Review the return or vendor credit before saving these amounts as purchases.');
      }
      const vendor = options.vendors.find((entry) => entry.id === input.vendorId);
      const technician = options.users.find((user) => user.id === input.techId);
      if (!vendor || (input.techId && !technician)) fail('invalid-argument', 'Select a company vendor and an active technician.');
      if (data.draft.poValue && !technician && input.confirmNoTechnician !== true) {
        fail('failed-precondition', 'Choose a technician or confirm that the receipt should be unassigned.');
      }
      if (input.remember === true && (!mayManageAliases || !technician || !ruleRef)) {
        fail('permission-denied', 'Select a technician and use a role with receipt update permission to remember this spelling.');
      }
      if (input.remember === true && alias?.exists && alias.data().active !== false && alias.data().userId !== technician.id) {
        fail('already-exists', 'This spelling is assigned to another technician. Edit the existing rule in Technician Aliases.');
      }
      const receiptCollection = company.collection('receipts');
      const invoiceKey = connection.collection('savedInvoices').doc(hash(JSON.stringify([vendor.id, draft.number])));
      const [lock, originals, catalog] = await Promise.all([
        tx.get(invoiceKey),
        tx.get(receiptCollection.where('invoiceNum', 'in', [draft.number, draft.number.toLowerCase()])),
        vendorItems(tx, company, vendor.id),
      ]);
      const existing = originals.docs.find((doc) => (doc.data().storeId || doc.data().vendorId || doc.data().venderId) === vendor.id);
      const lockedReceipt = lock.exists ? await tx.get(receiptCollection.doc(lock.data().receiptId)) : null;
      const duplicate = existing?.id || (lockedReceipt?.exists && lockedReceipt.data().storeId === vendor.id
        && alphaInvoiceNumber(lockedReceipt.data().invoiceNum) === draft.number ? lockedReceipt.id : '');
      if (duplicate) {
        tx.update(source.ref, { status: 'duplicate', receiptId: duplicate, reviewQueue: false });
        return { receiptId: duplicate, duplicate: true };
      }

      const matchedItems = draft.lines.map(line => {
        if (!line.vendorItemId) return catalog.bySku.get(line.sku.toUpperCase());
        const item = catalog.byId.get(line.vendorItemId);
        if (!item) fail('failed-precondition', 'Choose an available catalog item from the selected vendor for each linked line.');
        return item;
      });
      const products = await purchaseProducts(tx, company, matchedItems);
      const receiptId = 'com_rec_email_' + id;
      const techId = technician?.id || '';
      const techName = technician?.name || '';
      const aliasUsed = key && (input.remember === true || (alias?.data()?.active !== false && alias?.data()?.userId === techId)) ? key : '';
      if (input.remember === true) {
        tx.set(ruleRef, { spelling: data.draft.poValue, userId: techId, active: true, updatedBy: actor.name, updatedAt: FieldValue.serverTimestamp() });
      }
      const purchasedItemIds = [];
      draft.lines.forEach((line, index) => {
        const item = matchedItems[index];
        const purchaseId = 'comp_pi_email_' + id + '_' + (index + 1);
        const catalogId = item?.id || '';
        const product = products.get(catalogId);
        const productId = product?.id || item?.productId || item?.genericItemId || '';
        const productName = product?.name || product?.commonName || product?.specificName
          || item?.productName || item?.genericItemName || '';
        const billingRate = product?.sellPrice ?? product?.billingRate ?? product?.defaultSellPrice ?? item?.billingRate;
        const billable = Boolean(item?.billable);
        purchasedItemIds.push(purchaseId);
        tx.create(company.collection('purchasedItems').doc(purchaseId), {
          id: purchaseId, receiptId, invoiceNum: draft.number, date: draft.date, techId, techName,
          venderId: vendor.id, venderName: vendor.name, vendorId: vendor.id, vendorName: vendor.name,
          itemId: catalogId, dbItemId: catalogId, dataBaseItemId: catalogId, name: line.name, description: line.description,
          category: item?.category || 'Misc', subCategory: item?.subCategory || 'Misc',
          price: line.price, lineAmountCents: line.amount, quantity: Number(line.quantity), quantityString: line.quantity, uom: line.uom,
          productId, productName, genericItemId: productId, genericItemName: productName,
          billable, billingRate: Number.isSafeInteger(billingRate) ? billingRate : line.price,
          invoiced: false, returned: false, status: billable ? 'Needs invoice' : 'Non-billable',
          customerId: '', customerName: '', sku: line.sku, lotSerial: line.lotSerial, notes: draft.notes,
          jobId: '', workOrderId: '', assignedJobId: '', assignedToJob: false, assignmentStatus: 'unassigned',
          billingOwner: 'purchasedItem', jobBillingStatus: '', jobBillable: false, jobBillingRate: 0,
          source: 'alphaWaterEmailImport', taxable: line.taxable,
        });
      });

      tx.create(receiptCollection.doc(receiptId), {
        id: receiptId, date: draft.date, invoiceNum: draft.number, storeId: vendor.id, storeName: vendor.name,
        tech: techName, techId, purchasedItemIds, numberOfItems: purchasedItemIds.length,
        cost: draft.subtotal, tax: draft.tax, costAfterTax: draft.total, notes: draft.notes, pdfUrlList: [],
        source: 'alphaWaterEmailImport', rawVendorName: 'Alpha Water Systems, Inc.',
        emailReceiptSourceId: id, emailTechnicianAliasKey: aliasUsed,
      });
      tx.set(invoiceKey, { receiptId });
      tx.update(source.ref, { status: 'saved', reviewQueue: false, receiptId, savedBy: actor.uid, savedAt: FieldValue.serverTimestamp() });
      return { receiptId };
    });

    if (result.attachment) {
      const [buffer] = await bucket().file(result.attachment.path).download();
      return { name: result.attachment.name, base64: buffer.toString('base64') };
    }
    return result;
  };
}

module.exports = { createReceiptReview, technicianMatch, validateDraft };
