const { getFirestore } = require('firebase-admin/firestore');
const { onCall } = require('firebase-functions/v2/https');
const { HttpsError } = require('./appErrors');
const { hasPlatformAdminAccess } = require('./platformAccess');

const text = (value) => typeof value === 'string' ? value.trim() : '';

function createAdminDashboardChatPreview(getDb) {
  return async ({ auth }) => {
    if (!auth?.uid) throw new HttpsError('unauthenticated', 'Sign in to view the chat preview.');
    const db = getDb();
    if (!(await hasPlatformAdminAccess(auth.uid, auth.token || {}, db))) {
      throw new HttpsError('permission-denied', 'Only platform admins can view the chat preview.');
    }

    const flag = await db.doc('featureFlags/feature_flag_001').get();
    if (flag.data()?.enabled !== true) return [];

    // Chat documents retain one snippet each. Read messages to include multiple
    // recent messages from the same thread without opening the messages rules.
    const messages = await db.collection('messages').orderBy('dateSent', 'desc').limit(3)
      .select('message', 'text', 'senderName', 'senderCompanyName', 'conversationLink.title', 'dateSent').get();

    return messages.docs.map((message) => {
      const data = message.data();
      const messageText = text(data.message) || text(data.text);
      const sharedTitle = text(data.conversationLink?.title);
      return {
        id: message.id,
        title: (text(data.senderName) || text(data.senderCompanyName) || 'Chat message').slice(0, 160),
        body: (messageText || (sharedTitle ? `Shared ${sharedTitle}` : 'Message preview unavailable')).slice(0, 240),
        createdAt: typeof data.dateSent?.toMillis === 'function' ? data.dateSent.toMillis() : null,
      };
    });
  };
}

exports.createAdminDashboardChatPreview = createAdminDashboardChatPreview;
exports.getAdminDashboardChatPreview = onCall(createAdminDashboardChatPreview(getFirestore));
