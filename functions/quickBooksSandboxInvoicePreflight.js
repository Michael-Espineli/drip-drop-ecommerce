const { key } = require('./companyActor');
const { millis } = require('./billingMath');
const { dateKey } = require('./billingCalendar');
const { invoiceFindings } = require('./billingReconciliation');
const { realmId } = require('./quickBooksSandboxClient');
const { canLookUpInvoiceNumber, findQuickBooksInvoices } = require('./quickBooksSandboxPreview');

const openStatuses = new Set(['open', 'overdue', 'issued', 'sent', 'unpaid']);
const checkStatuses = new Set(['paid', 'partiallypaid']);
const otherAdjustments = ['writeOffAmountCents', 'creditAmountCents', 'stripeCreditAmountCents', 'amountReversedCents', 'disputeCreditCents'];
const refundFields = ['amountRefundedCents', 'refundCreditCents'];

const changedAmount = (record, fields) => fields.some(field => record[field] != null && Number(record[field]) !== 0);
const calendarDate = (value, timeZone) => dateKey(value, timeZone).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');

function demoRefundAmount(invoice, status) {
  const refund = invoice.amountRefundedCents;
  return invoice.devMockData === true && (status === 'paid' || status === 'partiallyrefunded') &&
    Number.isSafeInteger(refund) && refund > 0 && refund < invoice.totalAmountCents && refund === invoice.refundCreditCents ? refund : 0;
}

function invoiceChecks(invoice, local, homeCurrency, status, refundCents) {
  const issues = [];
  const paidCents = invoice.amountPaidCents;
  const totalCents = invoice.totalAmountCents;
  const invoiceCreditCents = Number.isSafeInteger(paidCents) ? paidCents + refundCents : NaN;
  if (!refundCents && !checkStatuses.has(status) && !openStatuses.has(status)) issues.push('Export supports unpaid invoices and invoices with one posted manual check.');
  const validPayment = refundCents || status === 'paid' ? invoiceCreditCents === totalCents : status === 'partiallypaid'
    ? Number.isSafeInteger(paidCents) && paidCents > 0 && paidCents < totalCents : paidCents === 0;
  if (!validPayment || changedAmount(invoice, otherAdjustments) || (!refundCents && changedAmount(invoice, refundFields))) {
    issues.push('Verify that the recorded payment agrees with the invoice status and has no credits, refunds, reversals, or write-offs.');
  }
  if (!local.date || !millis(invoice.dueDate) || invoiceFindings(invoice).some(finding => finding.kind !== 'reminderDeliveryReview')) {
    issues.push('Resolve the invoice dates, balance, or billing issues before export.');
  }
  if (!homeCurrency || local.currency !== homeCurrency.toUpperCase()) issues.push('The invoice must use the QuickBooks home currency.');
  const lines = Array.isArray(invoice.lineItems) ? invoice.lineItems : [];
  if (invoice.taxAmountCents !== 0 || Number(invoice.discountAmountCents ?? 0) !== 0 || lines.some(line => line?.taxable === true)) {
    issues.push('Taxable lines, tax, and discounts need a separate reconciliation.');
  }
  if (!lines.length || lines.length > 20 || lines.some(line => !line || !Number.isFinite(line.quantity) || line.quantity <= 0 ||
    !Number.isSafeInteger(line.unitAmountCents) || line.unitAmountCents < 0 || !Number.isSafeInteger(line.totalAmountCents) ||
    line.totalAmountCents !== Math.round(line.quantity * line.unitAmountCents))) {
    issues.push('Review the invoice lines and amounts. The first export supports up to 20 priced lines.');
  } else if (!Number.isSafeInteger(totalCents) || totalCents <= 0 ||
    lines.reduce((total, line) => total + line.totalAmountCents, 0) !== totalCents || invoice.amountDueCents !== totalCents - invoiceCreditCents) {
    issues.push('The invoice total, recorded payment, and open balance must reconcile to its lines.');
  }
  return issues;
}

async function preparePayment({ invoice, local, payment, query, timeZone }) {
  if (!payment || payment.customerId !== invoice.customerId || key(payment.status) !== 'posted' || key(payment.source) !== 'manual' ||
    key(payment.method) !== 'check' || payment.grossPosted !== true || payment.amountCents !== local.paidCents || payment.netAmountCents !== local.paidCents ||
    String(payment.currency || '').toUpperCase() !== local.currency || changedAmount(payment, ['reversedAmountCents', 'refundedAmountCents', 'amountRefundedCents'])) {
    return { issue: 'Verify that one posted, unreversed manual check in the same currency matches the recorded payment amount.' };
  }
  const reference = payment.referenceNumber;
  const date = millis(payment.receivedAt) > 0 ? calendarDate(payment.receivedAt, timeZone) : '';
  if (!canLookUpInvoiceNumber(reference) || reference.length > 21 || !date || date < local.date) return { issue: 'Verify the check reference and received date before exporting the payment.' };
  const methods = await query('PaymentMethod', "SELECT * FROM PaymentMethod WHERE Name = 'Check' MAXRESULTS 2");
  const method = methods[0];
  if (methods.length !== 1 || !realmId(method?.Id) || method.Name !== 'Check' || method.Active === false || method.Type === 'CREDIT_CARD') {
    return { issue: 'Choose an active Check payment method in the QuickBooks sandbox.' };
  }
  return {
    summary: { amountCents: payment.amountCents, date, reference, method: 'Check' },
    payload: { TotalAmt: payment.amountCents / 100, TxnDate: date, PaymentRefNum: reference, PaymentMethodRef: { value: method.Id } },
  };
}

async function prepareDemoRefund({ invoice, local, id, refundCents, paymentSnapshot, query, adjustments, companyId, timeZone, getQuery }) {
  const payment = paymentSnapshot?.data();
  if (invoice.lineItems.length !== 1 || invoice.lineItems[0]?.type !== 'service' || !payment || payment.devMockData !== true ||
    payment.customerId !== invoice.customerId || key(payment.method) !== 'stripecard' || key(payment.status) !== 'partiallyrefunded' ||
    payment.grossPosted !== true || payment.amountCents !== local.totalCents || payment.netAmountCents !== local.paidCents ||
    payment.refundedAmountCents !== refundCents || changedAmount(payment, ['reversedAmountCents']) || String(payment.currency || '').toUpperCase() !== local.currency) {
    return { issue: 'Verify the demo card payment and its single refunded service before exporting.' };
  }
  const refunds = await getQuery(`refund-records/${id}`, adjustments.where('companyId', '==', companyId).where('invoiceId', '==', id).limit(2));
  const refund = refunds.docs[0]?.data();
  const movements = refund?.cashMovements;
  const movement = Array.isArray(movements) && movements.length === 1 ? movements[0] : null;
  if (refunds.size !== 1 || refund.devMockData !== true || refund.kind !== 'refund' || refund.status !== 'succeeded' ||
    refund.customerId !== invoice.customerId || refund.paymentId !== paymentSnapshot.id || refund.amountCents !== refundCents ||
    String(refund.currency || '').toUpperCase() !== local.currency || movement?.amountCents !== -refundCents ||
    String(movement.currency || '').toUpperCase() !== local.currency || !Number.isSafeInteger(movement.createdAtMillis)) {
    return { issue: 'Verify one completed demo refund and its outgoing cash movement before exporting.' };
  }
  const receivedAt = millis(payment.receivedAt);
  const reference = payment.referenceNumber;
  if (!canLookUpInvoiceNumber(reference) || reference.length > 21 || !(receivedAt > 0) || movement.createdAtMillis < receivedAt ||
    calendarDate(receivedAt, timeZone) < local.date) return { issue: 'Verify the original payment reference and the payment and refund dates.' };

  const accounts = await query('Account', "SELECT * FROM Account WHERE AccountType = 'Other Current Asset' AND Active = true MAXRESULTS 100");
  const clearingAccounts = accounts.filter(row => key(row.AccountSubType) === 'undepositedfunds' && row.Active !== false && realmId(row.Id));
  if (clearingAccounts.length !== 1) return { issue: 'Select a valid Undeposited Funds account for the sandbox demo payment and refund.' };
  const depositTo = { value: clearingAccounts[0].Id };
  const paymentDate = calendarDate(receivedAt, timeZone);
  const refundDate = calendarDate(movement.createdAtMillis, timeZone);
  return {
    payment: { summary: { amountCents: local.totalCents, date: paymentDate, reference, method: 'External card' },
      payload: { TotalAmt: local.totalCents / 100, TxnDate: paymentDate, PaymentRefNum: reference, DepositToAccountRef: depositTo } },
    refund: { summary: { amountCents: refundCents, date: refundDate }, payload: { TxnDate: refundDate, DepositToAccountRef: depositTo } },
  };
}

async function preflightInvoiceBatch({ ids, query, collection, payments, adjustments, companyId, homeCurrency, timeZone, readLocal, readReview, readRemoteInvoice, verifyMapping,
  fingerprint, resolveInvoiceLines, get = ref => ref.get(), getQuery = (_key, ref) => ref.get(), includePayload = false }) {
  const snapshots = await Promise.all(ids.map(id => get(collection.doc(id))));
  const rows = [];
  for (const snapshot of snapshots) {
    const local = readLocal(snapshot);
    if (!local) {
      rows.push({ id: snapshot.id, number: '', status: 'blocked', issues: ['This DripDrop invoice is unavailable to the selected company.'] });
      continue;
    }
    const report = { id: snapshot.id, number: local.number, status: 'blocked', issues: [] };
    rows.push(report);
    const invoice = snapshot.data();
    const status = key(invoice.status);
    const refundCents = demoRefundAmount(invoice, status);
    const review = await readReview('invoices', snapshot.id);
    if (!canLookUpInvoiceNumber(local.number) || local.number.length > 21) {
      report.issues.push('An invoice number suitable for lookup is required.');
      continue;
    }
    const matches = await findQuickBooksInvoices(query, local.number);
    const sameNumber = matches[0];
    if (matches.length > 1 || (sameNumber && sameNumber.DocNumber !== local.number) ||
      (sameNumber && review?.quickBooksId && sameNumber.Id !== review.quickBooksId)) {
      report.issues.push('Conflicting or duplicate QuickBooks invoices need review.');
      continue;
    }
    const existing = sameNumber || (review?.quickBooksId && await readRemoteInvoice(review.quickBooksId));
    if (existing) {
      report.status = 'existing';
      report.issues.push('A QuickBooks invoice already exists. Verify it before making any changes.');
      continue;
    }
    if (review?.quickBooksId) report.issues.push('The saved QuickBooks invoice link is unavailable. Review the link before continuing.');
    else if (review?.decision !== 'dripDrop') report.issues.push('Save a Keep DripDrop record decision to approve the source invoice.');
    else if (review.fingerprint !== fingerprint(local)) report.issues.push('The DripDrop invoice changed since review. Review it again.');

    report.issues.push(...invoiceChecks(invoice, local, homeCurrency, status, refundCents));
    if (report.issues.length) continue;

    const localDuplicates = await getQuery(`invoice-number/${snapshot.id}`, collection.where('companyId', '==', companyId).where('invoiceNumber', '==', local.number).limit(2));
    if (localDuplicates.size !== 1 || localDuplicates.docs[0].id !== snapshot.id) report.issues.push('The DripDrop invoice number is ambiguous.');
    const customer = await verifyMapping('customers', invoice.customerId);
    if (!customer) report.issues.push('Review and match the customer to an active QuickBooks customer.');
    const candidates = await resolveInvoiceLines(snapshot, local);
    if (candidates.some(item => !item)) report.issues.push('Match every line to a reviewed, active, non-taxable QuickBooks item.');
    let payment = null, refund = null;
    if (refundCents || checkStatuses.has(status)) {
      const matching = await getQuery(`payment-records/${snapshot.id}`, payments.where('companyId', '==', companyId).where('invoiceId', '==', snapshot.id).limit(2));
      const paymentSnapshot = matching.size === 1 ? matching.docs[0] : null;
      if (refundCents) {
        const prepared = await prepareDemoRefund({ invoice, local, id: snapshot.id, refundCents, paymentSnapshot, query, adjustments, companyId, timeZone, getQuery });
        if (prepared.issue) report.issues.push(prepared.issue);
        else ({ payment, refund } = prepared);
      } else payment = await preparePayment({ invoice, local, payment: paymentSnapshot?.data(), query, timeZone });
    }
    if (payment?.issue) report.issues.push(payment.issue);
    if (report.issues.length) continue;
    report.status = 'eligible';
    if (includePayload) {
      const dueDate = calendarDate(invoice.dueDate, timeZone);
      report.summary = { totalCents: local.totalCents, currency: local.currency, customer: customer.name, lines: candidates.map(item => item.name) };
      if (payment) {
        report.summary.payment = payment.summary;
        report.summary.balanceCents = local.balanceCents;
        report.payment = payment.payload;
      }
      report.payload = {
        DocNumber: local.number, TxnDate: local.date, DueDate: dueDate, CustomerRef: { value: customer.id },
        CurrencyRef: { value: local.currency }, EmailStatus: 'NotSet', AllowOnlineCreditCardPayment: false, AllowOnlineACHPayment: false,
        Line: invoice.lineItems.map((line, index) => ({
          DetailType: 'SalesItemLineDetail', Description: String(line.description || line.name || '').slice(0, 4000), Amount: line.totalAmountCents / 100,
          SalesItemLineDetail: { ItemRef: { value: candidates[index].id }, Qty: line.quantity, UnitPrice: line.unitAmountCents / 100, TaxCodeRef: { value: 'NON' } },
        })),
      };
      if (refund) {
        report.summary.refund = refund.summary;
        report.refund = { ...refund.payload, CustomerRef: report.payload.CustomerRef, CurrencyRef: report.payload.CurrencyRef,
          Line: [{ DetailType: 'SalesItemLineDetail', Amount: refundCents / 100, SalesItemLineDetail: {
            ItemRef: report.payload.Line[0].SalesItemLineDetail.ItemRef, Qty: 1, UnitPrice: refundCents / 100, TaxCodeRef: { value: 'NON' },
          } }] };
      }
    }
  }
  return { rows };
}

module.exports = { preflightInvoiceBatch };
