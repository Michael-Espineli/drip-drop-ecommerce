import { useEffect, useMemo, useState } from 'react';
import { collection, getCountFromServer, limit, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { db, functions } from '../../utils/config';
import {
  COMPLAINTS_COLLECTION,
  CONTACT_MESSAGES_COLLECTION,
  PRODUCT_FEEDBACK_COLLECTION,
  UNRESOLVED_COMPLAINT_STATUSES,
} from '../../utils/adminInbox';
import { APP_ERRORS_COLLECTION } from '../../utils/errorReporting';
import { APP_LIVE_FEATURE_FLAG_ID, FeatureFlag } from '../../utils/models/FeatureFlag';

const COUNT_REFRESH_MS = 60_000;
const REVENUE_REFRESH_MS = 300_000;
const companiesRef = collection(db, 'companies');
const flagsRef = collection(db, 'featureFlags');
const contactsRef = collection(db, CONTACT_MESSAGES_COLLECTION);
const feedbackRef = collection(db, PRODUCT_FEEDBACK_COLLECTION);
const complaintsRef = collection(db, COMPLAINTS_COLLECTION);
const chatsRef = collection(db, 'chats');
const errorsRef = collection(db, APP_ERRORS_COLLECTION);

const latestThree = (ref, dateField = 'createdAt') => query(ref, orderBy(dateField, 'desc'), limit(3));
const recentContactsQuery = latestThree(contactsRef);
const recentComplaintsQuery = latestThree(complaintsRef);
const recentFeedbackQuery = latestThree(feedbackRef);

const newItems = (ref) => query(ref, where('status', '==', 'New'));
const countQueries = {
  plans: collection(db, 'subscriptions'),
  equipment: collection(db, 'universal', 'equipment', 'equipment'),
  equipmentTypes: collection(db, 'universal', 'equipment', 'equipmentTypes'),
  feedback: feedbackRef,
  newFeedback: newItems(feedbackRef),
  contacts: contactsRef,
  newContacts: newItems(contactsRef),
  errors: errorsRef,
  newErrors: newItems(errorsRef),
  complaints: query(complaintsRef, where('status', 'in', UNRESOLVED_COMPLAINT_STATUSES)),
};
const countReaders = Object.fromEntries(Object.entries(countQueries).map(([key, target]) => [
  key, async () => (await getCountFromServer(target)).data().count,
]));
const chatReaders = {
  chats: async () => (await getCountFromServer(chatsRef)).data().count,
  recentChats: async () => (await httpsCallable(functions, 'getAdminDashboardChatPreview')()).data,
};
const revenueReaders = {
  report: async () => (await httpsCallable(functions, 'getAdminDashboardRevenue')()).data,
};

// Firestore counts are server aggregations, so refresh them without downloading
// every inbox, error, or equipment record. Each metric can succeed on its own.
function usePolling(readers, interval, enabled = true) {
  const [results, setResults] = useState({});

  useEffect(() => {
    if (!enabled) return undefined;
    let active = true;
    const inFlight = new Set();
    let lastRefresh = -Infinity;

    const refresh = (scheduled = false) => {
      if (document.hidden || (!scheduled && Date.now() - lastRefresh < interval)) return;
      lastRefresh = Date.now();

      Object.entries(readers).forEach(async ([key, read]) => {
        if (inFlight.has(key)) return;
        inFlight.add(key);
        let result;
        try {
          result = { value: await read() };
        } catch (error) {
          console.error(`Admin dashboard: could not load ${key}`, error);
          result = { unavailable: true };
        }
        inFlight.delete(key);
        if (active) setResults((current) => ({ ...current, [key]: result }));
      });
    };

    refresh();
    const timer = window.setInterval(() => refresh(true), interval);
    const refreshIfDue = () => refresh();
    const refreshAfterReconnect = () => refresh(true);
    document.addEventListener('visibilitychange', refreshIfDue);
    window.addEventListener('online', refreshAfterReconnect);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshIfDue);
      window.removeEventListener('online', refreshAfterReconnect);
    };
  }, [enabled, interval, readers]);

  return enabled ? results : {};
}

export function useDashboardSnapshot(target) {
  const [result, setResult] = useState({});

  useEffect(() => {
    if (!target) return undefined;
    const timeout = window.setTimeout(() => setResult({ target, unavailable: true }), 10_000);
    const unsubscribe = onSnapshot(target, { includeMetadataChanges: true }, (snapshot) => {
      if (snapshot.metadata.fromCache) return;
      window.clearTimeout(timeout);
      const value = target.type === 'document'
        ? snapshot.data() ?? null
        : snapshot.docs.map((item) => ({ ...item.data(), id: item.id }));
      setResult({ target, value });
    }, (error) => {
      window.clearTimeout(timeout);
      console.error('Admin dashboard: could not load updates', error);
      setResult({ target, unavailable: true });
    });

    return () => {
      window.clearTimeout(timeout);
      unsubscribe();
    };
  }, [target]);

  return target && result.target === target ? result : {};
}

export default function useAdminDashboardData() {
  const companies = useDashboardSnapshot(companiesRef);
  const flags = useDashboardSnapshot(flagsRef);
  const recentContacts = useDashboardSnapshot(recentContactsQuery);
  const recentComplaints = useDashboardSnapshot(recentComplaintsQuery);
  const recentFeedback = useDashboardSnapshot(recentFeedbackQuery);
  const counts = usePolling(countReaders, COUNT_REFRESH_MS);
  const messagingEnabled = flags.value?.some((flag) => flag.id === FeatureFlag.documentId(1) && flag.enabled === true);
  const { chats, recentChats = {} } = usePolling(chatReaders, COUNT_REFRESH_MS, messagingEnabled === true);
  const { report } = usePolling(revenueReaders, REVENUE_REFRESH_MS);

  const companyStats = useMemo(() => companies.value?.reduce((stats, company) => {
    stats.total += 1;
    if (company.verified !== true) stats.unverified += 1;
    const status = String(company.stripeStatus || company.status || '').trim().toLowerCase();
    if (['active', 'trialing'].includes(status)) stats.active += 1;
    return stats;
  }, { total: 0, unverified: 0, active: 0 }), [companies.value]);

  return {
    companyStats,
    companyStatsUnavailable: companies.unavailable,
    flags,
    launch: flags.value?.find((flag) => flag.id === APP_LIVE_FEATURE_FLAG_ID),
    counts,
    messagingEnabled,
    chats,
    recentChats,
    recentContacts,
    recentComplaints,
    recentFeedback,
    revenue: report,
  };
}
