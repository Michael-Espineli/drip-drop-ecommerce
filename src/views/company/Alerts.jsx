import NamedRecordPicker from '../../components/NamedRecordPicker';
import { displayReferenceValue } from '../../utils/displayReferences';
import { userFacingErrorMessage } from '../../utils/permissionErrors';
import React, { useContext, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  collection,
  onSnapshot,
} from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import toast from "react-hot-toast";
import { FaBell, FaCheckCircle, FaExclamationTriangle, FaRegBell } from "react-icons/fa";
import { MdNotificationsActive, MdNotificationsOff, MdOutlineSchedule } from "react-icons/md";
import { db, functions } from "../../utils/config";
import { Context } from "../../context/AuthContext";
import useAlertInbox, { alertInboxCommand, refreshAlertInbox } from '../../hooks/useAlertInbox';
import {
  getConversationLinkLabel,
  getConversationLinkRoute,
  normalizeConversationLink,
} from "../../utils/chatMessaging";
import { compareCompanyUsersByName, getCompanyUserDisplayName } from "../../utils/companyUsers";
import {
  ALERT_RELATED_ENTITY_TYPES,
  ALERT_SEVERITY,
  ALERT_STATUS,
  alertDisplayTime,
  alertIsArchived,
  alertIsScheduled,
  alertIsUnread,
  alertNeedsAttention,
  compareAlertsFresh,
} from "../../utils/models/AlertNotification";
import { formatShortDateTime } from "../../utils/models/TodoItem";

const filters = [
  { id: "all", label: "All" },
  { id: "active", label: "Active" },
  { id: "unread", label: "Unread" },
  { id: "scheduled", label: "Scheduled" },
];

const emptyAlertForm = () => ({
  title: "",
  message: "",
  severity: ALERT_SEVERITY.info,
  targetScope: "specific",
  recipientRoleId: "",
  assignedToUserId: "",
  scheduledFor: "",
  relatedEntityType: "",
  relatedEntityId: "",
  relatedEntityLabel: "",
  relatedEntityCollectionPath: "",
});

const severityTone = (severity) => {
  const tones = {
    critical: "border-rose-200 bg-rose-50 text-rose-700",
    warning: "border-amber-200 bg-amber-50 text-amber-700",
    success: "border-emerald-200 bg-emerald-50 text-emerald-700",
    info: "border-blue-200 bg-blue-50 text-blue-700",
  };

  return tones[severity] || tones.info;
};

const statusTone = (alert) => {
  if (alertIsArchived(alert)) return "border-slate-200 bg-slate-50 text-slate-500";
  if (alertIsScheduled(alert)) return "border-purple-200 bg-purple-50 text-purple-700";
  if (alertNeedsAttention(alert)) return "border-amber-200 bg-amber-50 text-amber-700";
  if (alertIsUnread(alert)) return "border-blue-200 bg-blue-50 text-blue-700";
  return "border-emerald-200 bg-emerald-50 text-emerald-700";
};

const statusLabel = (alert) => {
  if (alertIsArchived(alert)) return "Dismissed";
  if (alertIsScheduled(alert)) return "Scheduled";
  if (alertNeedsAttention(alert)) return "Active";
  if (alertIsUnread(alert)) return "Unread";
  return "Read";
};

const StatCard = ({ icon: Icon, label, value, helper, tone = "slate" }) => {
  const tones = {
    slate: "bg-slate-100 text-slate-600",
    blue: "bg-blue-50 text-blue-700",
    amber: "bg-amber-50 text-amber-700",
    rose: "bg-rose-50 text-rose-700",
    emerald: "bg-emerald-50 text-emerald-700",
  };

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</p>
          <p className="mt-2 text-2xl font-bold text-slate-950">{value}</p>
        </div>
        <span className={`rounded-md p-2 ${tones[tone] || tones.slate}`}>
          <Icon className="h-5 w-5" />
        </span>
      </div>
      {helper && <p className="mt-3 text-sm text-slate-500">{helper}</p>}
    </div>
  );
};

const Alerts = () => {
  const { hasCompanyPermission, recentlySelectedCompany, recentlySelectedCompanyName, user } = useContext(Context);
  const { alerts, sent, loading, error, canManage } = useAlertInbox({
    enabled: Boolean(recentlySelectedCompany), companyId: recentlySelectedCompany,
  });
  const [directory, setDirectory] = useState({ companyId: "", users: [], roles: [] });
  const [saving, setSaving] = useState(false);
  const [filter, setFilter] = useState("all");
  const [searchTerm, setSearchTerm] = useState("");
  const [form, setForm] = useState(emptyAlertForm);
  const [review, setReview] = useState(null);
  const roles = directory.companyId === recentlySelectedCompany && canManage ? directory.roles : [];

  useEffect(() => {
    setForm(emptyAlertForm());
    setFilter("all");
    setReview(null);
  }, [recentlySelectedCompany]);

  useEffect(() => {
    if (!recentlySelectedCompany || !canManage) return undefined;

    const watchDirectory = (collectionName, field) => onSnapshot(
      collection(db, "companies", recentlySelectedCompany, collectionName),
      (snapshot) => setDirectory(current => ({
        ...(current.companyId === recentlySelectedCompany ? current : { companyId: recentlySelectedCompany, users: [], roles: [] }),
        [field]: snapshot.docs.map(record => ({ ...record.data(), id: record.id })),
      })),
      (directoryError) => console.error("Could not load alert recipients:", directoryError),
    );
    const stopUsers = watchDirectory("companyUsers", "users");
    const stopRoles = watchDirectory("roles", "roles");
    return () => { stopUsers(); stopRoles(); };
  }, [canManage, recentlySelectedCompany]);

  const companyUserOptions = useMemo(() => (directory.companyId === recentlySelectedCompany && canManage ? directory.users : [])
    .map((companyUser) => ({
      id: companyUser.id,
      userId: companyUser.userId || companyUser.id,
      userName: getCompanyUserDisplayName(companyUser),
      roleName: companyUser.roleName || "",
    }))
    .sort(compareCompanyUsersByName), [canManage, directory, recentlySelectedCompany]);

  const stats = useMemo(() => ({
    active: alerts.filter((alert) => alertNeedsAttention(alert)).length,
    unread: alerts.filter(alertIsUnread).length,
    scheduled: alerts.filter((alert) => alertIsScheduled(alert)).length,
    critical: alerts.filter((alert) => !alertIsArchived(alert) && alert.severity === ALERT_SEVERITY.critical).length,
  }), [alerts]);

  const filteredAlerts = useMemo(() => {
    const search = searchTerm.trim().toLowerCase();

    return (filter === "sent" && canManage ? sent : alerts)
      .filter((alert) => {
        if (filter !== "sent" && alertIsArchived(alert)) return false;
        if (filter === "active" && !alertNeedsAttention(alert)) return false;
        if (filter === "unread" && !alertIsUnread(alert)) return false;
        if (filter === "scheduled" && !alertIsScheduled(alert)) return false;

        if (!search) return true;

        return [
          alert.title,
          alert.message,
          alert.assignedToName,
          alert.relatedEntity?.type,
          alert.relatedEntity?.id,
          alert.relatedEntity?.label,
        ].some((value) => String(value || "").toLowerCase().includes(search));
      })
      .sort(compareAlertsFresh);
  }, [alerts, canManage, filter, searchTerm, sent]);

  const updateForm = (field, value) => {
    setForm((current) => ({
      ...current,
      [field]: value,
      ...(field === "targetScope" ? { assignedToUserId: "", recipientRoleId: "" } : {}),
    }));
  };

  const createAlert = async (event) => {
    event.preventDefault();

    if (!recentlySelectedCompany || !user || !canManage) {
      toast.error("Select a company before creating an alert.");
      return;
    }

    const title = form.title.trim();
    if (!title) {
      toast.error("Alert title is required.");
      return;
    }

    const assignee = companyUserOptions.find((option) => option.userId === form.assignedToUserId);
    if (form.targetScope === "specific" && !assignee) {
      toast.error("Choose a team member for a specific notification.");
      return;
    }

    if (form.targetScope === "role" && !form.recipientRoleId) {
      toast.error("Choose a company role.");
      return;
    }
    if (form.relatedEntityType && !form.relatedEntityId) {
      toast.error("Choose a linked record or clear the record type.");
      return;
    }

    const relatedEntity = form.relatedEntityType && form.relatedEntityId.trim()
      ? {
        type: form.relatedEntityType,
        id: form.relatedEntityId.trim(),
        label: form.relatedEntityLabel.trim(),
        companyId: recentlySelectedCompany,
        collectionPath: form.relatedEntityCollectionPath,
      }
      : null;

    const message = form.message.trim();

    setSaving(true);

    try {
      const createCompanyAlertNotification = httpsCallable(functions, "createCompanyAlertNotification");
      const result = await createCompanyAlertNotification({
        companyId: recentlySelectedCompany,
        title,
        message,
        severity: form.severity,
        targetScope: form.targetScope,
        recipientUserIds: assignee?.userId ? [assignee.userId] : [],
        recipientRoleId: form.recipientRoleId,
        scheduledFor: form.scheduledFor ? new Date(form.scheduledFor).toISOString() : null,
        relatedEntity,
      });
      const response = result.data || {};
      if (response.status && response.status >= 400) {
        throw new Error(response.error || "Failed to create alert.");
      }

      setForm(emptyAlertForm());
      setFilter("sent");
      refreshAlertInbox();
      toast.success(response.recipientCount > 0
        ? `Alert created for ${response.recipientCount} recipient${response.recipientCount === 1 ? "" : "s"}.`
        : "Alert created.");
    } catch (error) {
      console.error("Failed to create alert:", error);
      toast.error(userFacingErrorMessage(error, "Failed to create alert."));
    } finally {
      setSaving(false);
    }
  };

  const updateAlertStatus = async (alert, status) => {
    if (!recentlySelectedCompany) return;

    try {
      const notificationSources = Array.isArray(alert.notificationSources) && alert.notificationSources.length > 0
        ? alert.notificationSources
        : [{ scope: "company", id: alert.id }];
      await Promise.all(notificationSources.map(source => alertInboxCommand({
        action: "updateStatus",
        companyId: recentlySelectedCompany,
        scope: source.scope,
        alertId: source.id,
        status,
      })));
      refreshAlertInbox();
    } catch (error) {
      console.error("Failed to update alert:", error);
      toast.error(userFacingErrorMessage(error, "Failed to update alert."));
    }
  };

  const reviewAudience = async (alert, source) => {
    const request = { companyId: recentlySelectedCompany, alertId: alert.id, loading: true };
    setReview(request);
    try {
      const { recipients } = await alertInboxCommand({
        action: "reviewAudience", companyId: request.companyId, scope: "company", alertId: source.id,
      });
      setReview(current => current === request ? { ...request, loading: false, recipients } : current);
    } catch (reviewError) {
      setReview(current => current === request ? { ...request, loading: false, error: reviewError } : current);
    }
  };

  const alertHref = (alert) => {
    if (alert.share || alert.relatedEntity?.type) {
      const link = normalizeConversationLink({
        ...(alert.share || {}),
        type: alert.share?.type || alert.relatedEntity?.type,
        recordId: alert.share?.recordId || alert.share?.id || alert.relatedEntity?.id,
        title: alert.share?.title || alert.relatedEntity?.label,
        companyId: alert.share?.companyId || alert.relatedEntity?.companyId || alert.companyId,
        webPath: alert.share?.webPath || alert.relatedEntity?.webPath || "",
      });
      const route = getConversationLinkRoute(link, "company");
      if (route) return route;
    }
    if (alert.route && alert.route.startsWith("/")) return alert.route;
    if (alert.source === "todoList" || alert.todoId) return "/company/todo-list";
    return "";
  };

  const alertRecordLabel = (alert) => {
    const type = alert.share?.type || alert.relatedEntity?.type;
    if (!type) return "";

    return getConversationLinkLabel(type);
  };

  if (loading) {
    return <div className="min-h-screen bg-slate-50 p-8 text-sm text-slate-500">Loading alerts...</div>;
  }

  return (
    <div className="min-h-screen bg-slate-50 px-3 py-5 text-slate-900 sm:px-4 lg:px-5">
      <div className="w-full space-y-6">
        <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-blue-700">{recentlySelectedCompanyName || "Selected company"}</p>
              <h1 className="mt-2 text-3xl font-bold text-slate-950">Notification Center</h1>
              <p className="mt-2 max-w-3xl text-sm text-slate-600">
                Alerts for your assignments and company permissions.
              </p>
            </div>
            {hasCompanyPermission?.("860") && (
              <Link to="/company/roles" className="app-back-link self-start">
                Alert settings by role
              </Link>
            )}
          </div>
        </section>

        {error && <p role="alert" className="text-sm text-rose-700">Could not load company notifications.</p>}
        <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard icon={MdNotificationsActive} label="Active" value={stats.active} helper="Ready for attention" tone={stats.active ? "amber" : "emerald"} />
          <StatCard icon={FaRegBell} label="Unread" value={stats.unread} helper="Not marked read" tone="blue" />
          <StatCard icon={MdOutlineSchedule} label="Scheduled" value={stats.scheduled} helper="Future delivery time" />
          <StatCard icon={FaExclamationTriangle} label="Critical" value={stats.critical} helper="High severity alerts" tone={stats.critical ? "rose" : "emerald"} />
        </section>

        <section className={`grid gap-6 ${canManage ? "xl:grid-cols-[minmax(0,1fr)_380px]" : ""}`}>
          {canManage && <form onSubmit={createAlert} className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm xl:order-2">
            <div className="mb-5">
              <h2 className="text-lg font-bold text-slate-950">Internal Notification</h2>
              <p className="mt-1 text-sm text-slate-500">Linked records also require the recipient to have access.</p>
            </div>

            <div className="space-y-4">
              <div>
                <label className="text-sm font-semibold text-slate-700" htmlFor="alert-title">Title</label>
                <input
                  id="alert-title"
                  value={form.title}
                  onChange={(event) => updateForm("title", event.target.value)}
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                  placeholder="Important team reminder"
                />
              </div>

              <div>
                <label className="text-sm font-semibold text-slate-700" htmlFor="alert-message">Message</label>
                <textarea
                  id="alert-message"
                  value={form.message}
                  onChange={(event) => updateForm("message", event.target.value)}
                  className="mt-1 min-h-[92px] w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                  placeholder="Add notification details."
                />
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="text-sm font-semibold text-slate-700" htmlFor="alert-severity">Severity</label>
                  <select
                    id="alert-severity"
                    value={form.severity}
                    onChange={(event) => updateForm("severity", event.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                  >
                    <option value={ALERT_SEVERITY.info}>Info</option>
                    <option value={ALERT_SEVERITY.success}>Success</option>
                    <option value={ALERT_SEVERITY.warning}>Warning</option>
                    <option value={ALERT_SEVERITY.critical}>Critical</option>
                  </select>
                </div>

                <div>
                  <label className="text-sm font-semibold text-slate-700" htmlFor="alert-scheduled">Scheduled for</label>
                  <input
                    id="alert-scheduled"
                    type="datetime-local"
                    value={form.scheduledFor}
                    onChange={(event) => updateForm("scheduledFor", event.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                  />
                </div>
              </div>

              <div>
                <label className="text-sm font-semibold text-slate-700" htmlFor="alert-audience">Audience</label>
                <select
                  id="alert-audience"
                  value={form.targetScope}
                  onChange={event => updateForm("targetScope", event.target.value)}
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="specific">Specific user</option>
                  <option value="role">Company role</option>
                  <option value="team">Entire company</option>
                </select>
              </div>

              {form.targetScope === "role" && (
                <div>
                  <label className="text-sm font-semibold text-slate-700" htmlFor="alert-role">Company role</label>
                  <select
                    id="alert-role"
                    value={form.recipientRoleId}
                    onChange={event => updateForm("recipientRoleId", event.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="">Choose company role</option>
                    {roles.filter(role => Array.isArray(role.permissionIdList)).map(role => (
                      <option key={role.id} value={role.id}>{role.name || "Unnamed role"}</option>
                    ))}
                  </select>
                </div>
              )}

              {form.targetScope === "specific" && (
                <div>
                  <label className="text-sm font-semibold text-slate-700" htmlFor="alert-assignee">Recipient</label>
                  <select
                    id="alert-assignee"
                    value={form.assignedToUserId}
                    onChange={(event) => updateForm("assignedToUserId", event.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                  >
                    <option value="">Choose team member</option>
                    {companyUserOptions.map((option) => (
                      <option key={option.id} value={option.userId}>
                        {option.userName}{option.roleName ? ` - ${option.roleName}` : ""}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid gap-4 sm:grid-cols-3">
                <div>
                  <label className="text-sm font-semibold text-slate-700" htmlFor="alert-entity-type">Record type</label>
                  <select
                    id="alert-entity-type"
                    value={form.relatedEntityType}
                    onChange={(event) => setForm((current) => ({ ...current, relatedEntityType: event.target.value, relatedEntityId: "", relatedEntityLabel: "", relatedEntityCollectionPath: "" }))}
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                  >
                    {ALERT_RELATED_ENTITY_TYPES.filter((type) => !["chat", "other"].includes(type.value)).map((type) => (
                      <option key={type.value || "none"} value={type.value}>{type.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <span className="text-sm font-semibold text-slate-700">Linked record</span>
                  <NamedRecordPicker companyId={recentlySelectedCompany} type={form.relatedEntityType} value={form.relatedEntityId} currentLabel={form.relatedEntityLabel} label="Linked record" onChange={(record) => setForm((current) => ({ ...current, relatedEntityId: record?.recordId || record?.id || "", relatedEntityLabel: record?.title || "", relatedEntityCollectionPath: record?.collectionPath || "" }))} />
                </div>
                <div>
                  <label className="text-sm font-semibold text-slate-700" htmlFor="alert-entity-label">Label</label>
                  <input
                    id="alert-entity-label"
                    value={form.relatedEntityLabel}
                    onChange={(event) => updateForm("relatedEntityLabel", event.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                    placeholder="optional"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={saving}
                className="w-full rounded-md bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {saving ? "Creating..." : "Create Alert"}
              </button>
            </div>
          </form>}

          <section className="rounded-lg border border-slate-200 bg-white shadow-sm xl:order-1">
            <div className="border-b border-slate-200 px-5 py-4">
              <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                <div>
                  <h2 className="text-lg font-bold text-slate-950">Notification Inbox</h2>
                </div>
                <input
                  value={searchTerm}
                  onChange={(event) => setSearchTerm(event.target.value)}
                  className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100 lg:w-64"
                  placeholder="Search alerts"
                />
              </div>

              <div className="mt-4 flex flex-wrap gap-2">
                {(canManage ? [...filters, { id: "sent", label: "Sent" }] : filters).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setFilter(item.id)}
                    className={`rounded-md px-3 py-2 text-sm font-semibold transition ${filter === item.id ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"}`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="divide-y divide-slate-100">
              {filteredAlerts.length === 0 ? (
                <div className="p-6 text-sm text-slate-500">No alerts match this view.</div>
              ) : filteredAlerts.map((alert) => {
                const href = alertHref(alert);
                const sharedSource = alert.notificationSources?.find(source => source.scope === "company");
                const selectedReview = canManage && review?.companyId === recentlySelectedCompany && review?.alertId === alert.id ? review : null;

                return (
                  <div key={alert.id} className="px-5 py-4 transition hover:bg-slate-50">
                    <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className={`inline-flex rounded-full border px-2.5 py-1 text-xs font-semibold ${severityTone(alert.severity)}`}>
                            {alert.severity || "info"}
                          </span>
                          <span className={`inline-flex rounded-full border px-2.5 py-1 text-xs font-semibold ${statusTone(alert)}`}>
                            {statusLabel(alert)}
                          </span>
                          <span className="inline-flex rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-600">
                            {formatShortDateTime(alertDisplayTime(alert))}
                          </span>
                        </div>

                        <h3 className="mt-3 break-words text-base font-bold text-slate-950">{alert.title}</h3>
                        {alert.message && <p className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-600">{alert.message}</p>}

                        <div className="mt-3 flex flex-wrap gap-2 text-xs font-semibold text-slate-500">
                          {alert.targetScope === "specific" && <span>{alert.assignedToName ? `Assigned to ${alert.assignedToName}` : "Direct alert"}</span>}
                          {alert.targetScope === "role" && <span>Role alert</span>}
                          {alert.relatedEntity?.type && alert.relatedEntity?.id && (
                            <span>{alertRecordLabel(alert)}: {displayReferenceValue(alert.relatedEntity.label || "Open record", "Open record")}</span>
                          )}
                          {Array.isArray(alert.deliveryTargets) && alert.deliveryTargets.length > 0 && (
                            <span>{alert.deliveryTargets.join(" + ")}</span>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 flex-wrap gap-2">
                        {canManage && sharedSource && (
                          <button
                            type="button"
                            onClick={() => selectedReview ? setReview(null) : reviewAudience(alert, sharedSource)}
                            aria-expanded={Boolean(selectedReview)}
                            className="rounded-md border border-slate-200 px-3 py-2 text-sm font-semibold text-slate-700"
                          >
                            {selectedReview ? "Hide recipients" : "Review recipients"}
                          </button>
                        )}
                        {href && (
                          <Link
                            to={href}
                            className="inline-flex items-center gap-2 rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-sm font-semibold text-blue-700 transition hover:bg-blue-100"
                          >
                            <FaBell className="h-3.5 w-3.5" />
                            {alert.type === "equipment_catalog_match" ? "Review match" : "Open"}
                          </Link>
                        )}
                        {filter !== "sent" && alert.status !== ALERT_STATUS.read && !alertIsArchived(alert) && (
                          <button
                            type="button"
                            onClick={() => updateAlertStatus(alert, ALERT_STATUS.read)}
                            className="inline-flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-700 transition hover:bg-emerald-100"
                          >
                            <FaCheckCircle className="h-3.5 w-3.5" />
                            Read
                          </button>
                        )}
                        {filter !== "sent" && !alertIsArchived(alert) && (
                          <button
                            type="button"
                            onClick={() => updateAlertStatus(alert, ALERT_STATUS.archived)}
                            className="inline-flex items-center gap-2 rounded-md border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-100"
                          >
                            <MdNotificationsOff className="h-4 w-4" />
                            Dismiss
                          </button>
                        )}
                      </div>
                    </div>
                    {selectedReview && (
                      <div className="mt-3 rounded-md border border-slate-200 p-3 text-sm text-slate-700" aria-live="polite">
                        {selectedReview.loading && "Checking current recipient access…"}
                        {selectedReview.error && "Could not load recipients."}
                        {selectedReview.recipients?.length === 0 && "No eligible recipients."}
                        {selectedReview.recipients?.length > 0 && (
                          <ul className="space-y-1">
                            {selectedReview.recipients.map(recipient => (
                              <li key={recipient.uid}>{recipient.name}{recipient.role && ` (${recipient.role})`}</li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        </section>
      </div>
    </div>
  );
};

export default Alerts;
