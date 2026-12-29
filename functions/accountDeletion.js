const { FieldValue } = require('firebase-admin/firestore');
const { HttpsError } = require('./appErrors');

const REVIEW_DAYS = 30;

function createAccountDeletionRequest(db, accountAuth, now = () => Date.now()) {
  return async request => {
    const uid = request.auth?.uid;
    if (!uid) throw new HttpsError('unauthenticated', 'Sign in to request account deletion.');
    if (request.data?.confirm !== true) {
      throw new HttpsError('invalid-argument', 'Confirm that you want to delete your account.');
    }

    const account = await accountAuth.getUser(uid);
    if (account.disabled) throw new HttpsError('permission-denied', 'This account is disabled.');

    const requestRef = db.collection('accountDeletionRequests').doc(uid);
    const feedbackRef = db.collection('productFeedback').doc();

    return db.runTransaction(async transaction => {
      const existing = (await transaction.get(requestRef)).data();
      if (existing) {
        return { requestId: existing.feedbackId, reviewDays: REVIEW_DAYS, alreadyRequested: true };
      }

      const dueAt = new Date(now() + REVIEW_DAYS * 24 * 60 * 60 * 1000);
      const timestamp = FieldValue.serverTimestamp();
      transaction.create(feedbackRef, {
        type: 'accountDeletion',
        typeLabel: 'Account Deletion',
        title: 'Delete Drip Drop account',
        description: 'Review company ownership, subscriptions, and associated personal data. Confirm completion to the requester before resolving.',
        userId: uid,
        requesterEmail: account.email || '',
        emailVerified: account.emailVerified === true,
        priority: 'High',
        status: 'New',
        source: 'account-settings',
        createdAt: timestamp,
        updatedAt: timestamp,
        dueAt,
      });
      transaction.create(requestRef, { feedbackId: feedbackRef.id, requestedAt: timestamp });
      return { requestId: feedbackRef.id, reviewDays: REVIEW_DAYS, alreadyRequested: false };
    });
  };
}

module.exports = { createAccountDeletionRequest };
