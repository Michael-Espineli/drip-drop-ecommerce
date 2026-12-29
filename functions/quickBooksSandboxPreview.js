const { dateKey, zonedDate } = require('./billingCalendar');
const { invoiceFindings } = require('./billingReconciliation');
const { millis } = require('./billingMath');
const { documentId, fail, key } = require('./companyActor');

const PAGE_SIZE = 25;
const BACKFILL_SIZE = 10;
const DAY = 86400000;
const closedStatuses = new Set(['draft', 'void', 'voided', 'canceled', 'cancelled', 'uncollectible']);
const itemFilters = { products: "Type IN ('Inventory', 'NonInventory')", services: "Type = 'Service'" };
const text = value => typeof value === 'string' ? value : '';
const dateParts = value => ({ year: value.getUTCFullYear(), month: value.getUTCMonth() + 1, day: value.getUTCDate() });
const currency = value => /^[a-z]{3}$/i.test(value || '') ? value.toUpperCase() : '';
const savedCents = value => Number.isSafeInteger(value) ? value : null;
const qboCents = value => Number.isFinite(value) && Number.isSafeInteger(Math.round(value * 100)) ? Math.round(value * 100) : null;

function dateRange(from, through) {
  const parse = value => {
    const date = new Date(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00Z` : NaN);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) fail('invalid-argument', 'Choose valid start and end dates.');
    return date;
  };
  const start = parse(from);
  const end = parse(through);
  if (end < start || end - start >= 93 * DAY) fail('invalid-argument', 'Choose a date range of up to 93 days.');
  return { from, through, start, nextDay: new Date(end.getTime() + DAY) };
}

function customer(row) {
  return {
    id: text(row.Id), name: text(row.DisplayName), company: text(row.CompanyName),
    email: text(row.PrimaryEmailAddr?.Address), phone: text(row.PrimaryPhone?.FreeFormNumber),
    address: [row.BillAddr?.Line1, row.BillAddr?.Line2, row.BillAddr?.City, row.BillAddr?.CountrySubDivisionCode, row.BillAddr?.PostalCode].filter(Boolean).join(', '),
    parent: text(row.ParentRef?.name || row.ParentRef?.value), active: row.Active !== false,
  };
}

function item(row) {
  return { id: text(row.Id), name: text(row.FullyQualifiedName || row.Name), description: text(row.Description), sku: text(row.Sku), type: text(row.Type), unitPriceCents: qboCents(row.UnitPrice), taxable: row.Taxable === true, active: row.Active !== false };
}

function invoice(row, homeCurrency) {
  const linked = Array.isArray(row.LinkedTxn) ? row.LinkedTxn : [];
  const lines = Array.isArray(row.Line) ? row.Line : [];
  return {
    id: text(row.Id), number: text(row.DocNumber), date: text(row.TxnDate), dueDate: text(row.DueDate),
    customer: text(row.CustomerRef?.name || row.CustomerRef?.value), currency: currency(row.CurrencyRef?.value || homeCurrency),
    totalCents: qboCents(row.TotalAmt), taxCents: qboCents(row.TxnTaxDetail?.TotalTax ?? 0), balanceCents: qboCents(row.Balance),
    paymentIds: linked.filter(link => link.TxnType === 'Payment').map(link => text(link.TxnId)).filter(Boolean),
    lineCount: lines.length,
    lines: lines.slice(0, 20).map(line => ({
      label: text(line.SalesItemLineDetail?.ItemRef?.name || line.Description || line.DetailType),
      description: text(line.Description),
      quantity: line.SalesItemLineDetail?.Qty ?? null,
      amountCents: qboCents(line.Amount),
    })),
  };
}

async function browse(query, data, homeCurrency) {
  const start = data.start ?? 1;
  if (!Number.isSafeInteger(start) || start < 1 || start > 100001) fail('invalid-argument', 'Choose a valid preview page.');
  let entity, filter, order, project;
  if (data.kind === 'customers') {
    [entity, filter, order, project] = ['Customer', 'Active IN (true, false)', 'DisplayName ASC', customer];
  } else if (data.kind === 'products' || data.kind === 'services') {
    [entity, filter, order, project] = ['Item', `${itemFilters[data.kind]} AND Active IN (true, false)`, 'Name ASC', item];
  } else if (data.kind === 'invoices') {
    const range = dateRange(data.from, data.through);
    [entity, filter, order, project] = ['Invoice', `TxnDate >= '${range.from}' AND TxnDate <= '${range.through}'`, 'TxnDate DESC, DocNumber DESC', row => invoice(row, homeCurrency)];
  } else {
    fail('invalid-argument', 'Choose a QuickBooks preview tab.');
  }
  const rows = await query(entity, `SELECT * FROM ${entity} WHERE ${filter} ORDERBY ${order} STARTPOSITION ${start} MAXRESULTS ${PAGE_SIZE + 1}`);
  return { rows: rows.slice(0, PAGE_SIZE).map(project), nextStart: rows.length > PAGE_SIZE ? start + PAGE_SIZE : null };
}

function localInvoice(snapshot, timeZone) {
  const row = snapshot.data();
  const date = row.issuedAt || row.invoiceDate || row.createdAt;
  return {
    id: snapshot.id, number: text(row.invoiceNumber), customer: text(row.customerName),
    date: millis(date) ? dateKey(date, timeZone).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3') : '',
    status: text(row.status), currency: currency(row.currency), totalCents: savedCents(row.totalAmountCents),
    taxCents: savedCents(row.taxAmountCents), balanceCents: savedCents(row.amountDueCents),
    paidCents: savedCents(row.amountPaidCents),
  };
}

function canLookUpInvoiceNumber(number) {
  return typeof number === 'string' && Boolean(number.trim()) && number.length <= 100 && !/[\u0000-\u001f\u007f\\]/.test(number);
}

function findQuickBooksInvoices(query, number) {
  if (!canLookUpInvoiceNumber(number)) fail('invalid-argument', 'Enter a valid invoice number.');
  const literal = number.replace(/'/g, "\\'");
  return query('Invoice', `SELECT * FROM Invoice WHERE DocNumber = '${literal}' MAXRESULTS 2`);
}

async function compareOne(query, snapshot, timeZone, homeCurrency) {
  const local = localInvoice(snapshot, timeZone);
  const row = snapshot.data();
  const notes = [];
  if (closedStatuses.has(key(local.status))) notes.push('This invoice is draft or closed.');
  if (invoiceFindings(row).some(finding => finding.kind !== 'reminderDeliveryReview')) notes.push('DripDrop billing needs review.');
  if ([row.writeOffAmountCents, row.creditAmountCents, row.stripeCreditAmountCents, row.amountRefundedCents, row.amountReversedCents, row.refundCreditCents, row.disputeCreditCents].some(value => Number(value) !== 0 && value != null)) {
    notes.push('Review the credit, refund, reversal, or write-off.');
  }
  if (!canLookUpInvoiceNumber(local.number)) notes.push('An invoice number suitable for lookup is missing.');
  if ([local.totalCents, local.taxCents, local.balanceCents, local.paidCents].includes(null) || !local.currency || !local.date) notes.push('Invoice amounts, currency, or invoice date are incomplete.');
  if (notes.length) return { local, quickBooks: null, status: 'review', notes };

  const matches = await findQuickBooksInvoices(query, local.number);
  if (!matches.length) return { local, quickBooks: null, status: 'missing', notes: ['Verify customer, items, and payments before posting.'] };
  if (matches.length > 1 || matches[0].DocNumber !== local.number) return { local, quickBooks: null, status: 'review', notes: ['The QuickBooks invoice number is ambiguous.'] };
  const quickBooks = invoice(matches[0], homeCurrency);
  for (const [field, label] of [['date', 'Invoice date'], ['currency', 'Currency'], ['totalCents', 'Invoice total'], ['taxCents', 'Tax'], ['balanceCents', 'Open balance']]) {
    if (local[field] !== quickBooks[field]) notes.push(`${label} differs or is missing in QuickBooks.`);
  }
  if (local.paidCents > 0 && !quickBooks.paymentIds.length) notes.push('No linked QuickBooks payment is visible.');
  const status = notes.length ? 'review' : 'amountsMatch';
  notes.push('Confirm the customer, invoice lines, and any linked payments before treating this as reconciled.');
  return { local, quickBooks, status, notes };
}

async function selectBackfillInvoices(db, actor, data, pageSize = BACKFILL_SIZE) {
  const range = dateRange(data.from, data.through);
  const timeZone = actor.company.billingTimeZone || actor.company.timeZone || 'UTC';
  const start = zonedDate(dateParts(range.start), timeZone);
  const end = zonedDate(dateParts(range.nextDay), timeZone);
  const invoices = db.collection('salesInvoices');
  let selection = invoices.where('companyId', '==', actor.companyId)
    .where('createdAt', '>=', start).where('createdAt', '<', end).orderBy('createdAt', 'desc').limit(pageSize + 1);
  if (data.afterInvoiceId) {
    const anchor = await invoices.doc(documentId(data.afterInvoiceId, 'Invoice preview cursor')).get();
    const invoice = anchor.data();
    const createdAt = millis(invoice?.createdAt);
    if (invoice?.companyId !== actor.companyId || createdAt < start.getTime() || createdAt >= end.getTime()) fail('invalid-argument', 'This preview page is no longer available. Reload the first page.');
    selection = selection.startAfter(anchor);
  }
  const result = await selection.get();
  const selected = result.docs.slice(0, pageSize);
  return { selected, nextAfterInvoiceId: result.size > pageSize ? selected.at(-1).id : null, timeZone };
}

async function compareBackfill(db, actor, query, data, homeCurrency) {
  const { selected, nextAfterInvoiceId, timeZone } = await selectBackfillInvoices(db, actor, data);
  const rows = [];
  for (let offset = 0; offset < selected.length; offset += 3) {
    rows.push(...await Promise.all(selected.slice(offset, offset + 3).map(snapshot => compareOne(query, snapshot, timeZone, homeCurrency))));
  }
  return { rows, nextAfterInvoiceId, timeZone };
}

module.exports = { browse, compareBackfill, compareOne, dateRange, customer, item, invoice, itemFilters, localInvoice, selectBackfillInvoices, canLookUpInvoiceNumber, findQuickBooksInvoices };
