const admin = require('firebase-admin');
const {onCall} = require('firebase-functions/v2/https');
const {billingActor} = require('./billingAccess');
const {documentId, fail, key} = require('./companyActor');
const {hash, invoiceDue} = require('./billingMath');
const {assertCustomerBillingResetIdle} = require('./companyBillingResetState');

function acknowledgedAchReturn(invoice, payment) {
  const confirmation = invoice.acknowledgedAchReturns?.[payment.id];
  return payment.method === 'stripeAch' && payment.status === 'reversed' &&
    confirmation?.chargeId === payment.stripeChargeId && confirmation?.amountCents === payment.reversedAmountCents;
}

function createAchReturnRecovery(db, now = () => new Date()) {
  return async request => {
    const companyId = documentId(request.data?.companyId, 'Company');
    const invoiceId = documentId(request.data?.invoiceId, 'Invoice');
    const invoiceRef = db.collection('salesInvoices').doc(invoiceId);
    return db.runTransaction(async tx => {
      const actor = await billingActor(db, tx, companyId, request.auth?.uid);
      const invoice = (await tx.get(invoiceRef)).data();
      if (!invoice || invoice.companyId !== companyId) fail('permission-denied', 'Select the company that owns the invoice.');
      const due = invoiceDue(invoice);
      if (due !== request.data.expectedBalanceCents || due !== invoice.amountDueCents || due < 50 ||
          invoice.stripeInvoiceId || invoice.stripeSubscriptionId || invoice.paymentProcessing || invoice.billingMutation) {
        fail('failed-precondition', 'Refresh the invoice. Its balance or processing status changed, or the invoice is managed in Stripe.');
      }
      if (!invoice.paymentReviewRequired && invoice.acknowledgedAchReturns) return {invoiceId, status:'confirmed'};
      if (invoice.paymentReviewReason !== 'stripeReversal' || key(invoice.status) !== 'paymentreview') {
        fail('failed-precondition', 'Only an invoice with a confirmed ACH return can be reopened here.');
      }
      await assertCustomerBillingResetIdle(db, tx, companyId);
      const receipts = await tx.get(db.collection('salesPayments').where('invoiceId', '==', invoiceId));
      const returned = receipts.docs.map(row => ({...row.data(), id: row.id})).filter(row => Number(row.reversedAmountCents) > 0);
      if (!returned.length || returned.reduce((sum, row) => sum + row.reversedAmountCents, 0) !== invoice.amountReversedCents) {
        fail('failed-precondition', 'Refresh the invoice payment history before confirming this return.');
      }
      const connectedAccount = actor.company.stripeConnectedAccountId || actor.company.stripeConnectAccountId;
      const adjustments = await Promise.all(returned.map(async payment => {
        if (payment.companyId !== companyId || payment.customerId !== invoice.customerId || payment.status !== 'reversed' ||
            payment.method !== 'stripeAch' || !payment.stripeChargeId || !connectedAccount || payment.stripeConnectedAccountId !== connectedAccount) {
          fail('failed-precondition', 'Review the unresolved Stripe payment or dispute before collecting again.');
        }
        const ref = db.collection('salesPaymentAdjustments').doc(`bankreturn_${payment.stripeChargeId}`);
        const adjustment = (await tx.get(ref)).data();
        if (adjustment?.companyId !== companyId || adjustment.kind !== 'bankReturn' || adjustment.paymentId !== payment.id ||
            adjustment.invoiceId !== invoiceId || adjustment.status !== 'reversed' || adjustment.stripeConnectedAccountId !== connectedAccount ||
            adjustment.amountCents !== payment.reversedAmountCents || !adjustment.movementDateConfirmed) {
          fail('failed-precondition', 'The ACH return is awaiting Stripe confirmation. Refresh the original payment before reopening the invoice.');
        }
        return [payment.id, {chargeId: payment.stripeChargeId, amountCents: payment.reversedAmountCents}];
      }));
      const portalAttemptId = invoice.portalPaymentAttemptId;
      const portalAttempt = portalAttemptId ? await tx.get(invoiceRef.collection('portalPaymentAttempts').doc(portalAttemptId)) : null;
      if (portalAttempt?.exists && !['failed', 'expired'].includes(portalAttempt.data().status)) {
        const matchesReturn = returned.some(payment => payment.stripeCheckoutSessionId && payment.stripeCheckoutSessionId === portalAttempt.data().sessionId);
        if (!matchesReturn) fail('failed-precondition', 'An unrelated Checkout attempt is still open. Review that payment first.');
        tx.set(portalAttempt.ref, {status:'failed', updatedAt:now()}, {merge:true});
      }
      const acknowledgedAchReturns = Object.fromEntries(adjustments);
      tx.set(invoiceRef, {acknowledgedAchReturns, paymentReviewRequired:false, paymentReviewReason:'',
        status: Number(invoice.amountPaidCents) > 0 ? 'partiallyPaid' : 'open', paymentFailureCode:'bank_return', updatedAt:now()}, {merge:true});
      const eventId = `ach_return_recovery_${hash([invoiceId, adjustments.sort(([left], [right]) => left.localeCompare(right))])}`;
      tx.set(db.collection('salesInvoiceEvents').doc(eventId), {companyId, invoiceId, action:'acknowledgeAchReturn',
        actorUserId:actor.uid, amountDueCents:due, acknowledgedAchReturns, createdAt:now()});
      return {invoiceId, status:'confirmed'};
    });
  };
}

exports.acknowledgedAchReturn = acknowledgedAchReturn;
exports.createAchReturnRecovery = createAchReturnRecovery;
exports.confirmAchReturnForRecovery = onCall(request => createAchReturnRecovery(admin.firestore())(request));
