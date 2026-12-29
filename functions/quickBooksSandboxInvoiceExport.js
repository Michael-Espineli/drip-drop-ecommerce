const { randomUUID } = require('node:crypto');
const { fail } = require('./companyActor');
const { hash, realmId } = require('./quickBooksSandboxClient');
const { findQuickBooksInvoices } = require('./quickBooksSandboxPreview');

const snapshotVersion = snapshot => snapshot.updateTime
  ? `${snapshot.updateTime.seconds}:${snapshot.updateTime.nanoseconds}`
  : hash(JSON.stringify(snapshot.data() ?? null));
const readVersion = snapshot => Array.isArray(snapshot.docs)
  ? hash(JSON.stringify(snapshot.docs.map(doc => [doc.ref.path, snapshotVersion(doc)])))
  : snapshotVersion(snapshot);

const cents = value => Number.isFinite(value) ? Math.round(value * 100) : null;

function matchesApprovedInvoice(remote, command) {
  const payload = command.payload;
  const lines = remote.Line?.filter(line => line.DetailType === 'SalesItemLineDetail') || [];
  return realmId(remote.Id) && remote.PrivateNote === payload.PrivateNote && remote.DocNumber === payload.DocNumber &&
    remote.CustomerRef?.value === payload.CustomerRef.value && remote.CurrencyRef?.value === command.summary.currency &&
    remote.TxnDate === payload.TxnDate && remote.DueDate === payload.DueDate &&
    cents(remote.TotalAmt) === command.summary.totalCents && (command.payment || cents(remote.Balance) === command.summary.totalCents) &&
    (remote.TxnTaxDetail?.TotalTax ?? 0) === 0 && lines.length === payload.Line.length &&
    lines.every((line, index) => {
      const approved = payload.Line[index];
      return line.SalesItemLineDetail?.ItemRef?.value === approved.SalesItemLineDetail.ItemRef.value &&
        line.SalesItemLineDetail?.Qty === approved.SalesItemLineDetail.Qty && cents(line.Amount) === cents(approved.Amount);
    });
}

async function findPayments(query, command) {
  if (!command.payment) return [];
  const reference = command.payment.PaymentRefNum.replace(/'/g, "\\'");
  const customerId = realmId(command.payload.CustomerRef.value);
  return query('Payment', `SELECT * FROM Payment WHERE CustomerRef = '${customerId}' AND PaymentRefNum = '${reference}' MAXRESULTS 2`);
}

function findRefundReceipts(query, command) {
  return command.refund ? query('RefundReceipt', `SELECT * FROM RefundReceipt WHERE DocNumber = '${command.refund.DocNumber}' MAXRESULTS 2`) : [];
}

function matchesApprovedPayment(remote, command, invoiceId) {
  const detail = command.payment;
  const lines = remote.Line || [];
  const links = lines[0]?.LinkedTxn || [];
  return Boolean(realmId(remote.Id) && remote.PrivateNote === detail.PrivateNote && remote.PaymentRefNum === detail.PaymentRefNum &&
    remote.CustomerRef?.value === command.payload.CustomerRef.value &&
    (!detail.PaymentMethodRef || remote.PaymentMethodRef?.value === detail.PaymentMethodRef.value) &&
    (!detail.DepositToAccountRef || remote.DepositToAccountRef?.value === detail.DepositToAccountRef.value) &&
    (remote.CurrencyRef?.value || command.summary.currency) === command.summary.currency && remote.TxnDate === detail.TxnDate &&
    remote.ProcessPayment !== true && cents(remote.TotalAmt) === command.summary.payment.amountCents && cents(remote.UnappliedAmt ?? 0) === 0 &&
    lines.length === 1 && cents(lines[0].Amount) === command.summary.payment.amountCents && links.length === 1 &&
    links[0].TxnType === 'Invoice' && links[0].TxnId === invoiceId);
}

function matchesApprovedRefund(remote, command) {
  const approved = command.refund;
  const lines = remote.Line?.filter(line => line.DetailType === 'SalesItemLineDetail') || [];
  return Boolean(realmId(remote.Id) && remote.DocNumber === approved.DocNumber && remote.PrivateNote === approved.PrivateNote &&
    remote.CustomerRef?.value === approved.CustomerRef.value && remote.DepositToAccountRef?.value === approved.DepositToAccountRef.value &&
    (remote.CurrencyRef?.value || command.summary.currency) === command.summary.currency && remote.TxnDate === approved.TxnDate &&
    cents(remote.TotalAmt) === command.summary.refund.amountCents && (remote.TxnTaxDetail?.TotalTax ?? 0) === 0 && lines.length === 1 &&
    cents(lines[0].Amount) === command.summary.refund.amountCents &&
    lines[0].SalesItemLineDetail?.ItemRef?.value === approved.Line[0].SalesItemLineDetail.ItemRef.value);
}

function hasApprovedPaymentLink(invoice, paymentId, command) {
  const links = invoice.LinkedTxn || [];
  const expectedBalance = command.summary.totalCents - command.summary.payment.amountCents;
  return Boolean(realmId(paymentId)) && cents(invoice.Balance) === expectedBalance &&
    links.length === 1 && links[0].TxnType === 'Payment' && links[0].TxnId === paymentId;
}

function publicCommand(command) {
  return { state: command.state, approval: command.approval, summary: command.summary,
    invoiceNumber: command.payload.DocNumber, quickBooksId: command.quickBooksId || '', paymentId: command.paymentId || '',
    refundId: command.refundId || '', verifiedBalanceCents: command.verifiedBalanceCents ?? null };
}

async function runInvoiceExport({ action, input, db, query, create, authorizeTransaction, approvedRef, prepare, canPrepareDemo, now, uid }) {
  const saved = (await approvedRef.get()).data();
  const guards = new Map();
  async function guardRead(name, ref) {
    const snapshot = await ref.get();
    guards.set(name, { ref, version: readVersion(snapshot) });
    return snapshot;
  }
  const prepared = saved ? null : await prepare(ref => guardRead(ref.path, ref), guardRead);
  const versions = [...guards].map(([path, { version }]) => [path, version]).sort(([left], [right]) => left.localeCompare(right));
  const approval = saved?.approval || (prepared?.payload && hash(JSON.stringify({ payload: prepared.payload, payment: prepared.payment, refund: prepared.refund, versions })));
  if (action === 'previewInvoiceExport') {
    if (saved) return { export: publicCommand(saved) };
    return { export: { state: prepared.status, invoiceNumber: prepared.number, summary: prepared.summary ?? null,
      issues: prepared.issues, approval: approval || '', canPrepareDemo } };
  }

  if (input.approved !== true || !approval || input.approval !== approval) fail('failed-precondition', 'Review and approve the current sandbox export before sending it.');
  const lease = randomUUID();
  const command = await db.runTransaction(async tx => {
    await authorizeTransaction(tx);
    const existing = (await tx.get(approvedRef)).data();
    if (existing?.state === 'complete') {
      if (existing.approval !== approval) fail('aborted', 'Reopen the export to verify the invoice already sent.');
      return existing;
    }
    if (existing?.state === 'needsReview') fail('failed-precondition', 'Verify the previously created invoice directly in QuickBooks before continuing.');
    if (existing && (existing.approval !== approval || existing.leaseUntil > now())) fail('aborted', 'This export is already being checked. Reopen it and try again shortly.');
    if (!existing) {
      for (const { ref, version } of guards.values()) {
        if (readVersion(await tx.get(ref)) !== version) fail('aborted', 'A source record or review changed. Reopen the export and review it again.');
      }
    }
    const identity = hash(approvedRef.path).slice(0, 40);
    const requestId = `dd-inv-${identity}`;
    const paymentRequestId = `dd-pay-${identity}`;
    const refundRequestId = `dd-rfd-${identity}`;
    const next = { ...(existing || { requestId, approval, approvedBy: uid, approvedAt: now(), summary: prepared.summary,
      payload: { ...prepared.payload, PrivateNote: `DripDrop sandbox export ${requestId}` },
      ...(prepared.payment ? { paymentRequestId, payment: { ...prepared.payment, PrivateNote: `DripDrop sandbox export ${paymentRequestId}` } } : {}),
      ...(prepared.refund ? { refundRequestId, refund: { ...prepared.refund, DocNumber: `DD-RF-${identity.slice(0, 14)}`,
        PrivateNote: `DripDrop sandbox export ${refundRequestId} for invoice ${prepared.payload.DocNumber}` } } : {}) }),
    state: 'pending', lease, leaseUntil: now() + 150000 };
    tx.set(approvedRef, next);
    return next;
  });

  const ids = { quickBooksId: command.quickBooksId || '', paymentId: command.paymentId || '', refundId: command.refundId || '' };
  let verifiedBalanceCents = command.verifiedBalanceCents ?? null;
  async function checkpoint(state, releaseLease = true) {
    await db.runTransaction(async tx => {
      await authorizeTransaction(tx);
      const record = (await tx.get(approvedRef)).data();
      if (record?.lease !== lease) fail('aborted', 'The export was updated. Reopen it to verify the result.');
      tx.set(approvedRef, { state, ...ids, verifiedBalanceCents, updatedAt: now(), ...(releaseLease ? { lease: '', leaseUntil: 0 } : {}) }, { merge: true });
    });
  }

  try {
    const matches = await findQuickBooksInvoices(query, command.payload.DocNumber);
    if (matches.length > 1 || (matches.length === 1 && (!matchesApprovedInvoice(matches[0], command) || (ids.quickBooksId && ids.quickBooksId !== matches[0].Id)))) {
      fail('already-exists', 'QuickBooks has a conflicting invoice with this number. Review it before continuing.');
    }
    if (!matches.length && ids.quickBooksId) fail('failed-precondition', 'The exported QuickBooks invoice could not be verified.');
    const [payments, refunds] = await Promise.all([findPayments(query, command), findRefundReceipts(query, command)]);
    if (payments.length > 1 || (payments.length === 1 && (!matches[0] || !matchesApprovedPayment(payments[0], command, matches[0].Id) ||
      (ids.paymentId && ids.paymentId !== payments[0].Id)))) fail('already-exists', 'QuickBooks has a conflicting payment with this check reference. Review it before continuing.');
    if (refunds.length > 1 || (refunds.length === 1 && (!payments[0] || !matchesApprovedRefund(refunds[0], command) ||
      (ids.refundId && ids.refundId !== refunds[0].Id)))) fail('already-exists', 'QuickBooks has a conflicting refund receipt. Review it before continuing.');
    if (command.state === 'complete') {
      if (matches.length !== 1 || matches[0].Id !== ids.quickBooksId || (command.payment && !hasApprovedPaymentLink(matches[0], payments[0]?.Id, command))) {
        fail('failed-precondition', 'The invoice and its recorded payment could not be verified in QuickBooks.');
      }
      if (command.refund && (refunds.length !== 1 || refunds[0].Id !== ids.refundId)) fail('failed-precondition', 'The exported refund receipt could not be verified in QuickBooks.');
      return { export: { ...publicCommand(command), verifiedBalanceCents: cents(matches[0].Balance), confirmedCount: 1,
        result: 'verified', ...(command.payment ? { confirmedPaymentCount: 1 } : {}), ...(command.refund ? { confirmedRefundCount: 1 } : {}) } };
    }
    const remote = matches[0] || await create('Invoice', command.payload, command.requestId);
    ids.quickBooksId = remote.Id;
    if (!matchesApprovedInvoice(remote, command)) {
      await checkpoint('needsReview');
      return { export: { ...publicCommand(command), ...ids, state: 'needsReview' } };
    }
    if (command.payment) {
      if (payments[0]) ids.paymentId = payments[0].Id;
      await checkpoint('pending', false);
      if (!payments[0]) {
        if (ids.paymentId || cents(remote.Balance) !== command.summary.totalCents || remote.LinkedTxn?.length) {
          fail('failed-precondition', 'Verify the invoice balance and linked payments in QuickBooks before retrying.');
        }
        const created = await create('Payment', { ...command.payment, CustomerRef: command.payload.CustomerRef, CurrencyRef: command.payload.CurrencyRef,
          Line: [{ Amount: command.payment.TotalAmt, LinkedTxn: [{ TxnId: remote.Id, TxnType: 'Invoice' }] }] }, command.paymentRequestId);
        ids.paymentId = created.Id;
        if (!matchesApprovedPayment(created, command, remote.Id)) {
          await checkpoint('needsReview');
          return { export: { ...publicCommand(command), ...ids, state: 'needsReview' } };
        }
        await checkpoint('pending', false);
      }
      const [verifiedInvoices, verifiedPayments] = await Promise.all([findQuickBooksInvoices(query, command.payload.DocNumber), findPayments(query, command)]);
      if (verifiedInvoices.length !== 1 || verifiedInvoices[0].Id !== ids.quickBooksId || !matchesApprovedInvoice(verifiedInvoices[0], command) ||
        verifiedPayments.length !== 1 || verifiedPayments[0].Id !== ids.paymentId || !matchesApprovedPayment(verifiedPayments[0], command, ids.quickBooksId) ||
        !hasApprovedPaymentLink(verifiedInvoices[0], ids.paymentId, command)) fail('unavailable', 'The sandbox may still be updating the invoice and payment. Retry to verify their link and balance.');
      verifiedBalanceCents = cents(verifiedInvoices[0].Balance);
    } else verifiedBalanceCents = cents(remote.Balance);
    if (command.refund) {
      if (!refunds[0] && ids.refundId) fail('failed-precondition', 'The exported refund receipt could not be verified in QuickBooks.');
      const receipt = refunds[0] || await create('RefundReceipt', command.refund, command.refundRequestId);
      ids.refundId = receipt.Id;
      if (!matchesApprovedRefund(receipt, command)) {
        await checkpoint('needsReview');
        return { export: { ...publicCommand(command), ...ids, state: 'needsReview' } };
      }
      await checkpoint('pending', false);
      const [verifiedInvoices, verifiedRefunds] = await Promise.all([findQuickBooksInvoices(query, command.payload.DocNumber), findRefundReceipts(query, command)]);
      if (verifiedInvoices.length !== 1 || verifiedInvoices[0].Id !== ids.quickBooksId || !matchesApprovedInvoice(verifiedInvoices[0], command) ||
        !hasApprovedPaymentLink(verifiedInvoices[0], ids.paymentId, command) || verifiedRefunds.length !== 1 || verifiedRefunds[0].Id !== ids.refundId ||
        !matchesApprovedRefund(verifiedRefunds[0], command)) fail('unavailable', 'The sandbox may still be updating the invoice and refund. Retry to verify both.');
      verifiedBalanceCents = cents(verifiedInvoices[0].Balance);
    }
    await checkpoint('complete');
    return { export: { ...publicCommand(command), ...ids, verifiedBalanceCents, state: 'complete', result: matches.length ? 'recovered' : 'created' } };
  } catch (error) {
    if (command.state !== 'complete') await checkpoint('pending');
    throw error;
  }
}

module.exports = { runInvoiceExport };
