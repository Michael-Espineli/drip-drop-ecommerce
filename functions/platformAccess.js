const { getFirestore } = require('firebase-admin/firestore');

const PLATFORM_OWNER_UID = 'yRV5Ie18rrUSxT6UkWctPc99lMJ2';
const isPlatformAdmin = (uid, token) => uid === PLATFORM_OWNER_UID || token?.admin === true;
const platformAdminAccessRef = (db, uid) => db.collection('platformAdminAccessChanges').doc(uid);

async function hasPlatformAdminAccess(uid, token, db, reader) {
  if (!uid) return false;
  if (uid === PLATFORM_OWNER_UID) return true;
  if (token) {
    if (!isPlatformAdmin(uid, token)) return false;
  } else {
    // Some legacy callables only pass the caller UID.
    try {
      const user = await require('firebase-admin').auth().getUser(uid);
      if (user.disabled || user.customClaims?.admin !== true) return false;
    } catch (_) { return false; }
  }

  // Removal writes this record before changing Auth. Read it even if the caller has an unexpired admin token.
  const ref = platformAdminAccessRef(db || getFirestore(), uid);
  const change = reader ? await reader.get(ref) : await ref.get();
  return !change.data()?.revocation;
}
module.exports = { PLATFORM_OWNER_UID, isPlatformAdmin, hasPlatformAdminAccess, platformAdminAccessRef };
