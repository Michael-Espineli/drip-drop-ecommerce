import { appAlert } from '../../../utils/appDialog';
import { userFacingErrorMessage } from '../../../utils/permissionErrors';
import { canDelegateCompanyRole, getEffectiveCompanyRolePermissionIds } from "../../../utils/companyPermissionAccess";
import React, { useState, useEffect, useContext } from "react";
import { Link, useParams } from "react-router-dom";
import { collection, deleteField, doc, getDoc, getDocs, updateDoc } from "firebase/firestore";
import {
  ArrowLeftIcon,
  CheckIcon,
  PencilSquareIcon,
  ShieldCheckIcon,
  Squares2X2Icon,
  XMarkIcon,
} from "@heroicons/react/24/outline";
import { db } from "../../../utils/config";
import { Context } from "../../../context/AuthContext";
import {
  MANAGER_DASHBOARD_PERMISSION_ID,
  TECHNICIAN_ROUTES_AND_DASHBOARD_CATEGORY,
  companyPermissionCategoryGroups,
  companyPermissions,
  getCategorySelectionState,
  normalizePermissionSelection,
  setPermissionCategorySelection,
  togglePermissionSelection,
} from "../../../utils/companyPermissions";
import { getCustomerTagOptions, normalizeCustomerTag, normalizeCustomerTags } from "../../../utils/customerTags";
import {
  DASHBOARD_SCOPE_ACCESS_OPTIONS,
  getDashboardScopeAccessList,
  normalizeDashboardScopeAccess,
} from "../../../utils/dashboardAccess";
import useCompanyPermissions from "../../../hooks/useCompanyPermissions";
import { refreshAlertInbox } from "../../../hooks/useAlertInbox";
import "./RoleDetails.css";

const safeColorValue = (value) =>
  /^#[0-9a-f]{6}$/i.test(value || "") ? value : "#0ea5e9";

const alertCategoryOptions = [
  ["repairRequests", "New repair requests"],
  ["salesAcceptances", "Estimate and agreement acceptances"],
  ["leads", "New leads from Murdock HQ"],
  ["receiptReview", "Receipt review"],
  ["quickBooksApprovals", "QuickBooks estimate approvals"],
  ["billingReview", "Monthly billing and chemical invoice review"],
  ["chemicalDeliveries", "Chemical delivery requests and cost changes"],
  ["equipmentMatches", "Equipment catalog matches"],
  ["workOffers", "Work offers and route coverage"],
  ["payrollRequests", "New payroll requests"],
  ["serviceSetupReview", "Completed stop service setup review"],
  ["companyMessages", "Company message alerts"],
  ["contracts", "Company and labor contracts"],
  ["other", "Other company workflow alerts"],
];

const categoryAnchorId = (category = "") =>
  `role-permissions-${category.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;

const isPermissionEnabled = (permission, selectedIds) =>
  permission.membershipAccess || selectedIds.includes(permission.id);

const getCategoryPermissionCount = (categoryGroup, selectedIds) =>
  categoryGroup.permissions.filter((permission) => isPermissionEnabled(permission, selectedIds)).length;

const getRoleScopeLabel = (tags = []) => {
  const normalizedTags = normalizeCustomerTags(tags);
  if (normalizedTags.length === 0) return "All customer tags";
  if (normalizedTags.length === 1) return "1 customer tag";
  return `${normalizedTags.length} customer tags`;
};

const getDashboardScopeLabel = (scopes) => {
  const normalizedScopes = normalizeDashboardScopeAccess(scopes);
  if (normalizedScopes.length === 1) return "1 dashboard view";
  return `${normalizedScopes.length} dashboard views`;
};

const RoleDetails = () => {
  const { recentlySelectedCompany, companyRole, setCompanyRole, companyOwnerId, user } = useContext(Context);
  const { can, requirePermission } = useCompanyPermissions();
  const { roleId } = useParams();

  const [role, setRole] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [formData, setFormData] = useState({});
  const [availableCustomerTags, setAvailableCustomerTags] = useState([]);
  const [newCustomerTag, setNewCustomerTag] = useState("");
  const editMode = editing === "role";
  const editingAlerts = editing === "alerts";
  const canDelegateRole = role && canDelegateCompanyRole({ currentRole: companyRole, targetRole: role, userId: user?.uid, companyOwnerId });
  const canEditRole = can("864") && canDelegateRole;

  useEffect(() => {
    if (!recentlySelectedCompany || !roleId) {
      setError("Company or Role ID is missing.");
      setLoading(false);
      return;
    }

    const fetchRole = async () => {
      setLoading(true);
      try {
        const docRef = doc(db, "companies", recentlySelectedCompany, "roles", roleId);
        const docSnap = await getDoc(docRef);
        if (docSnap.exists()) {
          const roleData = docSnap.data();
          const normalizedRole = {
            ...roleData,
            id: docSnap.id,
            permissionIdList: normalizePermissionSelection(getEffectiveCompanyRolePermissionIds(roleData)),
            customerTagAccess: normalizeCustomerTags(roleData.customerTagAccess || []),
            dashboardScopeAccess: getDashboardScopeAccessList(roleData),
          };
          setRole(normalizedRole);
          setFormData(normalizedRole);
        } else {
          setError("Role not found.");
        }
      } catch (err) {
        setError(userFacingErrorMessage(err, "Failed to fetch role data."));
        console.error("Error fetching role:", err);
      } finally {
        setLoading(false);
      }
    };

    fetchRole();
  }, [recentlySelectedCompany, roleId]);

  useEffect(() => {
    if (!recentlySelectedCompany) return;

    const fetchCustomerTags = async () => {
      try {
        const customerSnap = await getDocs(collection(db, "companies", recentlySelectedCompany, "customers"));
        const customers = customerSnap.docs.map((customerDoc) => ({
          id: customerDoc.id,
          ...customerDoc.data(),
        }));
        setAvailableCustomerTags(getCustomerTagOptions(customers));
      } catch (err) {
        console.error("Error fetching customer tags:", err);
      }
    };

    fetchCustomerTags();
  }, [recentlySelectedCompany]);

  const selectedPermissionIds = formData.permissionIdList || [];

  const handleInputChange = (e) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
  };

  const handlePermissionChange = (permissionId) => {
    setFormData((prev) => ({
      ...prev,
      permissionIdList: togglePermissionSelection(permissionId, prev.permissionIdList || []),
    }));
  };

  const handleCategoryChange = (category, enabled) => {
    setFormData((prev) => ({
      ...prev,
      permissionIdList: setPermissionCategorySelection(category, enabled, prev.permissionIdList || []),
    }));
  };

  const handleCustomerTagAccessToggle = (tag) => {
    setFormData((prev) => {
      const currentTags = normalizeCustomerTags(prev.customerTagAccess || []);
      const nextTags = currentTags.includes(tag)
        ? currentTags.filter((currentTag) => currentTag !== tag)
        : [...currentTags, tag];

      return {
        ...prev,
        customerTagAccess: normalizeCustomerTags(nextTags),
      };
    });
  };

  const handleAddCustomerTagAccess = () => {
    const tagToAdd = normalizeCustomerTag(newCustomerTag);
    if (!tagToAdd) return;

    setAvailableCustomerTags((currentTags) => normalizeCustomerTags([...currentTags, tagToAdd]).sort((a, b) => a.localeCompare(b)));
    setFormData((prev) => ({
      ...prev,
      customerTagAccess: normalizeCustomerTags([...(prev.customerTagAccess || []), tagToAdd]),
    }));
    setNewCustomerTag("");
  };

  const handleClearCustomerTagAccess = () => {
    setFormData((prev) => ({ ...prev, customerTagAccess: [] }));
  };

  const handleDashboardScopeAccessToggle = (scopeId) => {
    setFormData((prev) => {
      const currentScopes = normalizeDashboardScopeAccess(prev.dashboardScopeAccess);
      if (scopeId === "personal") return prev;
      const nextScopes = currentScopes.includes(scopeId)
        ? currentScopes.filter((currentScopeId) => currentScopeId !== scopeId)
        : [...currentScopes, scopeId];

      return {
        ...prev,
        dashboardScopeAccess: normalizeDashboardScopeAccess(nextScopes),
      };
    });
  };

  const handleAlertCategoryChange = (category, receivesAlerts) => {
    setFormData((prev) => ({
      ...prev,
      mutedAlertCategories: { ...prev.mutedAlertCategories, [category]: !receivesAlerts },
    }));
  };

  const startEditing = (section) => {
    setSaveError("");
    setEditing(section);
  };

  const handleSave = async () => {
    if (saving || !requirePermission("864", "update user roles") || !canDelegateRole) return;
    const { mutedAlertCategories = {}, ...roleFields } = formData;
    const roleUpdates = editMode ? {
      ...roleFields,
      workspacePermissionsConfigured: true,
      permissionIdList: normalizePermissionSelection(formData.permissionIdList || []),
      customerTagAccess: normalizeCustomerTags(formData.customerTagAccess || []),
      dashboardScopeAccess: normalizeDashboardScopeAccess(formData.dashboardScopeAccess),
    } : {};
    if (editMode && !canDelegateCompanyRole({ currentRole: companyRole, targetRole: roleUpdates, userId: user?.uid, companyOwnerId })) {
      appAlert({ title: "Permission required", message: "You can only assign permissions you have authority to delegate." });
      return;
    }

    const alertUpdates = {};
    const savedMutes = { ...role.mutedAlertCategories };
    for (const [category] of alertCategoryOptions) {
      const muted = mutedAlertCategories[category] === true;
      if (muted === (savedMutes[category] === true)) continue;
      alertUpdates[`mutedAlertCategories.${category}`] = muted ? true : deleteField();
      if (muted) savedMutes[category] = true;
      else delete savedMutes[category];
    }
    const alertsChanged = Object.keys(alertUpdates).length > 0;
    if (editingAlerts && !alertsChanged) {
      handleCancel();
      return;
    }

    const docRef = doc(db, "companies", recentlySelectedCompany, "roles", roleId);
    setSaving(true);
    setSaveError("");
    try {
      await updateDoc(docRef, { ...roleUpdates, ...alertUpdates });
      const savedRole = { ...role, ...roleUpdates, mutedAlertCategories: savedMutes };
      setRole(savedRole);
      setFormData(savedRole);
      if (editMode && companyRole?.id === roleId) {
        setCompanyRole({ ...savedRole, id: roleId });
      }
      if (alertsChanged) refreshAlertInbox();
      setEditing(null);
    } catch (err) {
      setSaveError(userFacingErrorMessage(err, editingAlerts ? "Failed to save alert settings." : "Failed to update role."));
      console.error("Error updating role:", err);
    } finally {
      setSaving(false);
    }
  };

  const handleCancel = () => {
    setFormData(role);
    setNewCustomerTag("");
    setSaveError("");
    setEditing(null);
  };

  if (loading) {
    return <CenteredState title="Loading role..." />;
  }

  if (error) {
    return <CenteredState title="Error" message={error} tone="error" />;
  }

  if (!role) {
    return <CenteredState title="No role data found." />;
  }

  return (
    <div className="min-h-screen w-full bg-slate-50 px-4 py-6 text-slate-950 sm:px-6 lg:px-8">
      <div className="role-details-content w-full space-y-6">
        <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <Link to="/company/roles" className="app-back-link">
                  <ArrowLeftIcon className="h-4 w-4" />
                  Back to Roles
                </Link>
                <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-600">
                  {selectedPermissionIds.length} permissions
                </span>
                <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-600">
                  {getDashboardScopeLabel(selectedPermissionIds.includes(MANAGER_DASHBOARD_PERMISSION_ID) ? formData.dashboardScopeAccess : ["personal"])}
                </span>
                <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-600">
                  {getRoleScopeLabel(formData.customerTagAccess)}
                </span>
              </div>

              <div className="mt-3 flex min-w-0 items-start gap-4">
                <div
                  className="mt-1 flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-white shadow-sm"
                  style={{ backgroundColor: safeColorValue(formData.color || role.color) }}
                >
                  <ShieldCheckIcon className="h-6 w-6" />
                </div>

                <div className="min-w-0">
                  {editMode ? (
                    <input
                      type="text"
                      name="name"
                      value={formData.name || ""}
                      onChange={handleInputChange}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-2xl font-semibold tracking-tight text-slate-950 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100 sm:w-[520px]"
                    />
                  ) : (
                    <h1 className="truncate text-3xl font-bold tracking-tight text-slate-950">
                      {role.name}
                    </h1>
                  )}
                  <p className="mt-2 max-w-3xl text-sm text-slate-600">
                    {editMode
                      ? "Update the role profile and adjust access by category, row, or workflow action."
                      : role.description || "Review this role's permission coverage, customer visibility, and dashboard access."}
                  </p>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 lg:justify-end">
              {!editMode ? (
                canEditRole && (
                  <button
                    onClick={() => startEditing("role")}
                    disabled={saving}
                    className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700 disabled:opacity-50"
                  >
                    <PencilSquareIcon className="h-4 w-4" />
                    Edit Role
                  </button>
                )
              ) : (
                <>
                  <button
                    onClick={handleSave}
                    disabled={saving}
                    className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-700 disabled:opacity-50"
                  >
                    <CheckIcon className="h-4 w-4" />
                    {saving ? "Saving…" : "Save Role"}
                  </button>
                  <button
                    onClick={handleCancel}
                    disabled={saving}
                    className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-100 disabled:opacity-50"
                  >
                    <XMarkIcon className="h-4 w-4" />
                    Cancel
                  </button>
                </>
              )}
            </div>
          </div>
          {editMode && saveError && <p role="alert" className="mt-3 text-sm text-rose-700">{saveError}</p>}
        </section>

        <div className="role-details-columns grid grid-cols-1 gap-4">
          <aside className="min-w-0 space-y-4">
            <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
              <SectionHeader title="Role Details" />

              {editMode ? (
                <div className="mt-4 space-y-4">
                  <label className="block">
                    <span className="text-sm font-semibold text-slate-700">Description</span>
                    <textarea
                      name="description"
                      value={formData.description || ""}
                      onChange={handleInputChange}
                      className="mt-2 min-h-[120px] w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                    />
                  </label>

                  <label className="block">
                    <span className="text-sm font-semibold text-slate-700">Color</span>
                    <div className="mt-2 flex items-center gap-3">
                      <input
                        type="color"
                        name="color"
                        value={safeColorValue(formData.color)}
                        onChange={handleInputChange}
                        className="h-11 w-14 rounded-lg border border-slate-200 bg-white"
                      />
                      <span className="font-mono text-sm text-slate-600">
                        {safeColorValue(formData.color)}
                      </span>
                    </div>
                  </label>
                </div>
              ) : (
                <dl className="mt-4 space-y-4 text-sm">
                  <div>
                    <dt className="font-semibold text-slate-500">Description</dt>
                    <dd className="mt-1 text-slate-800">{role.description || "No description"}</dd>
                  </div>
                  <div>
                    <dt className="font-semibold text-slate-500">Color</dt>
                    <dd className="mt-1 flex items-center gap-2 text-slate-800">
                      <span
                        className="h-4 w-4 rounded border border-slate-200"
                        style={{ backgroundColor: role.color || "#0ea5e9" }}
                      />
                      <span className="font-mono">{role.color || "Default"}</span>
                    </dd>
                  </div>
                </dl>
              )}
            </section>

            <PermissionCoverageSection selectedIds={selectedPermissionIds} />

            <CustomerTagAccessSection
              editMode={editMode}
              availableTags={availableCustomerTags}
              selectedTags={formData.customerTagAccess || []}
              newTag={newCustomerTag}
              onNewTagChange={setNewCustomerTag}
              onAddTag={handleAddCustomerTagAccess}
              onClearTags={handleClearCustomerTagAccess}
              onToggleTag={handleCustomerTagAccessToggle}
            />

            <DashboardScopeAccessSection
              editMode={editMode}
              selectedScopes={formData.dashboardScopeAccess}
              onToggleScope={handleDashboardScopeAccessToggle}
            />
          </aside>

          <div className="min-w-0 space-y-3">
            {["owner", "admin", "manager"].includes(String(role.name).toLowerCase()) && (
              <p className="rounded-lg border border-slate-200 bg-white px-4 py-3 text-sm text-slate-700">
                Company owners and members with a matching Owner, Admin, or Manager assignment have administrative access through their membership.
              </p>
            )}
            <AlertDeliverySection
              editMode={editMode || editingAlerts}
              mutedCategories={formData.mutedAlertCategories}
              onChange={handleAlertCategoryChange}
              saving={saving}
              headerAction={canEditRole && !editing && (
                <button type="button" onClick={() => startEditing("alerts")} className="rounded-md border border-slate-200 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100">
                  Edit alerts
                </button>
              )}
            >
              {editingAlerts && (
                <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-200 pt-4">
                  {saveError && <p role="alert" className="w-full text-sm text-rose-700">{saveError}</p>}
                  <button type="button" onClick={handleSave} disabled={saving} className="rounded-md bg-blue-600 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50">
                    {saving ? "Saving…" : "Save alerts"}
                  </button>
                  <button type="button" onClick={handleCancel} disabled={saving} className="rounded-md border border-slate-200 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50">
                    Cancel
                  </button>
                </div>
              )}
            </AlertDeliverySection>
            <PermissionChecklist
              editMode={editMode}
              selectedIds={selectedPermissionIds}
              onToggleCategory={handleCategoryChange}
              onTogglePermission={handlePermissionChange}
            />
          </div>
        </div>
      </div>
    </div>
  );
};

const CenteredState = ({ title, message, tone = "default" }) => (
  <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4">
    <div
      className={`w-full max-w-md rounded-lg border bg-white p-6 shadow-sm ${
        tone === "error" ? "border-red-200" : "border-slate-200"
      }`}
    >
      <div className={`text-sm font-semibold ${tone === "error" ? "text-red-700" : "text-slate-800"}`}>
        {title}
      </div>
      {message ? <div className="mt-1 text-sm text-slate-600">{message}</div> : null}
    </div>
  </div>
);

const Metric = ({ label, value }) => (
  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
    <div className="text-2xl font-semibold text-slate-950">{value}</div>
    <div className="text-xs font-semibold uppercase text-slate-500">{label}</div>
  </div>
);

const SectionHeader = ({ title, icon: Icon }) => (
  <div className="flex items-center gap-2 rounded-md bg-slate-800 px-3 py-2 text-white">
    {Icon ? <Icon className="h-4 w-4 shrink-0 text-slate-200" /> : null}
    <h2 className="text-sm font-semibold uppercase text-white">{title}</h2>
  </div>
);

const AlertDeliverySection = ({ children, editMode, headerAction, mutedCategories, onChange, saving }) => (
  <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
    <div className="flex flex-wrap items-start gap-2">
      <div className="min-w-[9rem] flex-1"><SectionHeader title="Company alerts" /></div>
      {headerAction}
    </div>
    <p className="mt-3 text-sm text-slate-600">
      Choose which workflow alerts this role receives in the Notification Center and by push.
      Delivery still requires the relevant permissions and customer-area access. Direct and manual alerts use their selected recipients.
    </p>
    <ul className="mt-4 grid gap-x-6 gap-y-2 sm:grid-cols-2">
      {alertCategoryOptions.map(([category, label]) => {
        const receivesAlerts = mutedCategories?.[category] !== true;
        return (
          <li key={category} className="text-sm text-slate-700">
            {editMode ? (
              <label className="flex min-h-9 items-center gap-2">
                <input
                  type="checkbox"
                  checked={receivesAlerts}
                  disabled={saving}
                  onChange={(event) => onChange(category, event.target.checked)}
                  className="h-4 w-4 shrink-0 rounded border-slate-300 text-blue-600"
                />
                {label}
              </label>
            ) : (
              <div className="flex min-h-9 items-center justify-between gap-2">
                <span>{label}</span>
                <span className="shrink-0 text-xs font-semibold text-slate-600">
                  {receivesAlerts ? "On if eligible" : "Muted"}
                </span>
              </div>
            )}
          </li>
        );
      })}
    </ul>
    {children}
  </section>
);

const PermissionCoverageSection = ({ selectedIds }) => {
  const totalPermissions = companyPermissions.length;

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
      <SectionHeader title="Permission Coverage" icon={Squares2X2Icon} />

      <div className="mt-4 grid grid-cols-2 gap-3">
        <Metric label="Selected" value={selectedIds.length} />
        <Metric label="Available" value={totalPermissions} />
      </div>

      <div className="mt-5 space-y-2">
        {companyPermissionCategoryGroups.map((categoryGroup) => {
          const selectedCount = getCategoryPermissionCount(categoryGroup, selectedIds);
          const percent = categoryGroup.permissions.length
            ? Math.round((selectedCount / categoryGroup.permissions.length) * 100)
            : 0;

          return (
            <a
              key={categoryGroup.category}
              href={`#${categoryAnchorId(categoryGroup.category)}`}
              className="group block rounded-lg border border-transparent px-2 py-2 transition hover:border-slate-200 hover:bg-slate-50"
            >
              <div className="flex items-center justify-between gap-3 text-sm">
                <span className="font-semibold text-slate-800">{categoryGroup.category}</span>
                <span className="shrink-0 text-xs font-semibold text-slate-500">
                  {selectedCount}/{categoryGroup.permissions.length}
                </span>
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-100">
                <div
                  className="h-full rounded-full bg-blue-600 transition-all"
                  style={{ width: `${percent}%` }}
                />
              </div>
            </a>
          );
        })}
      </div>
    </section>
  );
};

const CustomerTagAccessSection = ({
  editMode,
  availableTags,
  selectedTags,
  newTag,
  onNewTagChange,
  onAddTag,
  onClearTags,
  onToggleTag,
}) => {
  const normalizedSelectedTags = normalizeCustomerTags(selectedTags);
  const tagOptions = normalizeCustomerTags([...availableTags, ...normalizedSelectedTags]).sort((a, b) => a.localeCompare(b));

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <SectionHeader title="Customer Tag Visibility" />
          <p className="mt-3 text-sm text-slate-500">
            {normalizedSelectedTags.length
              ? "This role can only view customers with at least one selected tag."
              : "No tag restriction. This role can view all customers allowed by its customer permission."}
          </p>
        </div>
        {editMode && normalizedSelectedTags.length > 0 ? (
          <button
            type="button"
            onClick={onClearTags}
            className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-100"
          >
            Clear
          </button>
        ) : null}
      </div>

      {editMode ? (
        <div className="mt-4 space-y-4">
          <div className="flex gap-2">
            <input
              value={newTag}
              onChange={(event) => onNewTagChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  onAddTag();
                }
              }}
              placeholder="Add tag, e.g. R1"
              className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
            />
            <button
              type="button"
              onClick={onAddTag}
              className="rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white hover:bg-slate-800"
            >
              Add
            </button>
          </div>

          <div className="flex flex-wrap gap-2">
            {tagOptions.map((tag) => {
              const selected = normalizedSelectedTags.includes(tag);
              return (
                <button
                  key={tag}
                  type="button"
                  onClick={() => onToggleTag(tag)}
                  className={`rounded-full border px-3 py-1 text-xs font-semibold transition ${
                    selected
                      ? "border-blue-600 bg-blue-600 text-white"
                      : "border-slate-200 bg-slate-50 text-slate-700 hover:border-blue-200 hover:bg-blue-50"
                  }`}
                >
                  {tag}
                </button>
              );
            })}

            {tagOptions.length === 0 ? (
              <span className="text-sm text-slate-500">No customer tags found yet.</span>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="mt-4 flex flex-wrap gap-2">
          {normalizedSelectedTags.length > 0 ? (
            normalizedSelectedTags.map((tag) => (
              <span key={tag} className="rounded-full bg-blue-50 px-3 py-1 text-xs font-semibold text-blue-700">
                {tag}
              </span>
            ))
          ) : (
            <span className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700">
              All customer tags
            </span>
          )}
        </div>
      )}
    </section>
  );
};

const DashboardScopeAccessSection = ({
  editMode,
  selectedScopes,
  onToggleScope,
}) => {
  const normalizedScopes = normalizeDashboardScopeAccess(selectedScopes);
  const selectedSet = new Set(normalizedScopes);

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
      <div>
        <SectionHeader title="Dashboard Views" />
        <p className="mt-3 text-sm text-slate-500">
          Choose the scope of the Manager Dashboard for roles with that permission.
        </p>
      </div>

      <div className="mt-4 space-y-2">
        {DASHBOARD_SCOPE_ACCESS_OPTIONS.map((scope) => {
          const selected = selectedSet.has(scope.id);

          if (!editMode) {
            return (
              <div
                key={scope.id}
                className={`rounded-lg border px-3 py-2 ${selected ? "border-blue-200 bg-blue-50" : "border-slate-200 bg-slate-50 opacity-60"}`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className={`text-sm font-semibold ${selected ? "text-blue-800" : "text-slate-600"}`}>{scope.label}</p>
                    <p className="mt-1 text-xs leading-5 text-slate-500">{scope.description}</p>
                  </div>
                  <span className={`rounded-full px-2 py-1 text-xs font-semibold ${selected ? "bg-white text-blue-700" : "bg-white text-slate-500"}`}>
                    {selected ? "Allowed" : "Hidden"}
                  </span>
                </div>
              </div>
            );
          }

          return (
            <label
              key={scope.id}
              className={`block cursor-pointer rounded-lg border px-3 py-2 transition ${
                selected
                  ? "border-blue-600 bg-blue-50 text-blue-900"
                  : "border-slate-200 bg-slate-50 text-slate-700 hover:border-blue-200 hover:bg-blue-50"
              }`}
            >
              <div className="flex items-start gap-3">
                <input
                  type="checkbox"
                  checked={selected}
                  disabled={scope.id === "personal"}
                  onChange={() => onToggleScope(scope.id)}
                  className="mt-1 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                />
                <span>
                  <span className="block text-sm font-semibold">{scope.label}</span>
                  <span className="mt-1 block text-xs leading-5 text-slate-500">{scope.description}</span>
                </span>
              </div>
            </label>
          );
        })}
      </div>
    </section>
  );
};

const PermissionChecklist = ({ editMode, selectedIds, onToggleCategory, onTogglePermission }) => {
  const enabled = companyPermissions.filter(
    (permission) => isPermissionEnabled(permission, selectedIds)
  ).length;

  return (
    <section aria-labelledby="role-permissions-title" className="role-permissions rounded-lg border border-slate-200 bg-white shadow-sm">
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-slate-200 px-4 py-4 sm:px-5">
        <h2 id="role-permissions-title" className="text-lg font-semibold text-slate-950">Permissions</h2>
        <p className="text-sm text-slate-600">{enabled} of {companyPermissions.length} enabled</p>
      </header>
      <div className="role-permission-categories p-3 sm:p-4">
        {companyPermissionCategoryGroups.map((categoryGroup) => (
          <PermissionCategory
            key={categoryGroup.category}
            categoryGroup={categoryGroup}
            editMode={editMode}
            selectedIds={selectedIds}
            onToggleCategory={onToggleCategory}
            onTogglePermission={onTogglePermission}
          />
        ))}
      </div>
    </section>
  );
};

const PermissionCategory = ({ categoryGroup, editMode, selectedIds, onToggleCategory, onTogglePermission }) => {
  const { category, permissions, groups } = categoryGroup;
  const id = categoryAnchorId(category);
  const state = getCategorySelectionState(categoryGroup, selectedIds);

  return (
    <section id={id} aria-labelledby={`${id}-title`} className="role-permission-category scroll-mt-24 overflow-hidden rounded-lg border border-slate-200">
      <header className="space-y-2 border-b border-slate-200 bg-slate-50 px-3 py-3 sm:px-4">
        <h3 id={`${id}-title`} className="font-semibold text-slate-900">{category}</h3>
        <p className="text-xs text-slate-600">
          {getCategoryPermissionCount(categoryGroup, selectedIds)} of {permissions.length} enabled
        </p>
        {category === TECHNICIAN_ROUTES_AND_DASHBOARD_CATEGORY && (
          <p className="text-xs leading-5 text-slate-600">Personal Dashboard and assigned stops come with membership.</p>
        )}
        {editMode && (
          <div className="flex flex-wrap gap-2 pt-1">
            <button
              type="button"
              aria-label={`Allow all ${category} permissions`}
              disabled={state === "selected"}
              onClick={() => onToggleCategory(category, true)}
              className="rounded-md border border-blue-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-blue-700 enabled:hover:bg-blue-50 disabled:opacity-50"
            >
              Allow Category
            </button>
            <button
              type="button"
              aria-label={`Clear all ${category} permissions`}
              disabled={state === "empty"}
              onClick={() => onToggleCategory(category, false)}
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 enabled:hover:bg-slate-100 disabled:opacity-50"
            >
              Clear Category
            </button>
          </div>
        )}
      </header>
      <ul role="list" className="divide-y divide-slate-100 px-2 py-1 sm:px-3">
        {groups.map(({ parent, children }) => (
          <li key={parent.id} className="py-1">
            <PermissionCheck permission={parent} editMode={editMode} selectedIds={selectedIds} onTogglePermission={onTogglePermission} />
            {children.length > 0 && (
              <ul role="list" className="mb-1 ml-3 border-l border-slate-200 pl-3">
                {children.map((child) => (
                  <li key={child.id}>
                    <PermissionCheck permission={child} editMode={editMode} selectedIds={selectedIds} onTogglePermission={onTogglePermission} />
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
};

const PermissionCheck = ({ permission, editMode, selectedIds, onTogglePermission }) => {
  const id = `role-permission-${permission.id}`;
  const editable = editMode && !permission.membershipAccess;

  return (
    <label className={`flex min-h-9 items-start gap-2.5 rounded-md px-2 py-2 ${editable ? "cursor-pointer hover:bg-slate-50" : ""}`}>
      <input
        type="checkbox"
        checked={isPermissionEnabled(permission, selectedIds)}
        disabled={!editable}
        onChange={() => onTogglePermission(permission.id)}
        aria-labelledby={`${id}-name`}
        aria-describedby={permission.description ? `${id}-description` : undefined}
        className="mt-0.5 h-4 w-4 shrink-0 accent-blue-600"
      />
      <span className="min-w-0 break-words">
        <span id={`${id}-name`} className="block text-sm font-medium leading-5 text-slate-900">{permission.name}</span>
        {permission.description && (
          <span id={`${id}-description`} className="mt-0.5 block text-xs leading-5 text-slate-600">
            {permission.description}
          </span>
        )}
      </span>
    </label>
  );
};

export default RoleDetails;
