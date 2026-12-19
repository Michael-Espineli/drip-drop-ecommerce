import { useContext, useEffect, useState } from "react";
import { doc, onSnapshot } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { Context } from "../context/AuthContext";
import { db, functions } from "../utils/config";
import { attachAlertNotificationSource, mergeAlertNotifications } from "../utils/models/AlertNotification";

export async function alertInboxCommand(data) {
  return (await httpsCallable(functions, "manageAlertInbox")(data)).data;
}

const requests = new Map();
const refreshEvent = "dripdrop:alerts-changed";
const emptyInbox = { alerts: [], sent: [], canManage: false, loading: false, error: null };

export function refreshAlertInbox() {
  window.dispatchEvent(new Event(refreshEvent));
}

export default function useAlertInbox({ enabled = true, companyId = "", platformPreview = false } = {}) {
  const { user, companyUserAccess, companyRole } = useContext(Context);
  const uid = user?.uid;
  const scope = enabled && uid ? JSON.stringify([uid, companyId, platformPreview]) : "";
  const [inbox, setInbox] = useState(emptyInbox);

  useEffect(() => {
    if (!scope) return undefined;
    let active = true;
    let generation = 0;

    const load = async (refresh = false) => {
      const currentGeneration = ++generation;
      let pending = requests.get(scope);
      if (!pending || refresh || pending.role !== companyRole || pending.access !== companyUserAccess) {
        const request = Promise.resolve().then(() => alertInboxCommand({ action: "list", companyId, platformPreview }));
        pending = { request, role: companyRole, access: companyUserAccess };
        const entry = pending;
        const clear = () => { if (requests.get(scope) === entry) requests.delete(scope); };
        request.then(clear, clear);
        requests.set(scope, entry);
      }
      try {
        const result = await pending.request;
        if (active && currentGeneration === generation) {
          setInbox({
            scope,
            access: companyUserAccess,
            role: companyRole,
            alerts: mergeAlertNotifications((result.alerts || [])
              .map(alert => attachAlertNotificationSource(alert, alert.notificationScope))),
            sent: (result.sent || []).map(alert => attachAlertNotificationSource(alert, "company")),
            canManage: result.canManage === true,
            loading: false,
            error: null,
          });
        }
      } catch (error) {
        if (active && currentGeneration === generation) {
          setInbox({ ...emptyInbox, scope, access: companyUserAccess, role: companyRole, error });
        }
      }
    };

    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") load();
    };
    const refreshNow = () => load(true);
    const signalPaths = platformPreview ? [] : [["users", uid, "alertInbox", "version"]];
    if (companyId && !platformPreview) signalPaths.push(["companies", companyId, "alertInbox", "version"]);
    const listeners = signalPaths.map(path => {
      let initial = true;
      return onSnapshot(doc(db, ...path), () => {
        if (initial) initial = false;
        else if (document.visibilityState === "visible") refreshNow();
      }, () => {});
    });
    load();
    const interval = window.setInterval(refreshWhenVisible, 300000);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    window.addEventListener(refreshEvent, refreshNow);
    return () => {
      active = false;
      window.clearInterval(interval);
      listeners.forEach(unsubscribe => unsubscribe());
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      window.removeEventListener(refreshEvent, refreshNow);
    };
  }, [companyId, companyRole, companyUserAccess, platformPreview, scope, uid]);

  if (!scope) return emptyInbox;
  if (inbox.scope !== scope || inbox.access !== companyUserAccess || inbox.role !== companyRole) {
    return { ...emptyInbox, loading: true };
  }
  return inbox;
}
