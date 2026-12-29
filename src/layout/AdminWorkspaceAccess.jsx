import React, { useEffect, useState } from 'react';
import { signOut } from 'firebase/auth';
import { doc, onSnapshot } from 'firebase/firestore';
import { Navigate } from 'react-router-dom';
import { auth, db } from '../utils/config';

const PLATFORM_OWNER_UID = 'yRV5Ie18rrUSxT6UkWctPc99lMJ2';

export default function AdminWorkspaceAccess({ uid, children }) {
  const [access, setAccess] = useState('checking');

  useEffect(() => {
    if (!uid || uid === PLATFORM_OWNER_UID) return undefined;
    return onSnapshot(doc(db, 'platformAdminAccessChanges', uid), { includeMetadataChanges: true }, snapshot => {
      if (auth.currentUser?.uid !== uid) return;
      if (snapshot.data()?.revocation) {
        setAccess('revoked');
        signOut(auth).catch(() => {});
      } else {
        setAccess(snapshot.metadata.fromCache ? 'checking' : 'allowed');
      }
    }, () => setAccess('unavailable'));
  }, [uid]);

  if (uid === PLATFORM_OWNER_UID || access === 'allowed') return children;
  if (!uid || access === 'revoked') return <Navigate to="/adminSignIn" replace />;
  if (access === 'unavailable') return <p role="alert" className="p-6 text-sm">Could not verify admin access. Reload to try again.</p>;
  return <p role="status" className="p-6 text-sm">Checking admin access…</p>;
}
