import { customerHasAnyTag, normalizeCustomerTags } from './customerTags';

export const DASHBOARD_SCOPE_IDS = {
  personal: "personal",
  regional: "regional",
  company: "company",
};

export const DASHBOARD_SCOPE_ACCESS_OPTIONS = [
  {
    id: DASHBOARD_SCOPE_IDS.personal,
    label: "Personal",
    description: "Every active company member can see their own assigned work and activity.",
  },
  {
    id: DASHBOARD_SCOPE_IDS.regional,
    label: "Regional",
    description: "User can see work grouped by assigned customer tags.",
  },
  {
    id: DASHBOARD_SCOPE_IDS.company,
    label: "Whole Company",
    description: "User can see all loaded company dashboard data.",
  },
];

export const DEFAULT_DASHBOARD_SCOPE_ACCESS = DASHBOARD_SCOPE_ACCESS_OPTIONS.map((scope) => scope.id);

const dashboardScopeSet = new Set(DEFAULT_DASHBOARD_SCOPE_ACCESS);

export const normalizeDashboardScopeAccess = (scopeIds) => {
  if (!Array.isArray(scopeIds)) return [...DEFAULT_DASHBOARD_SCOPE_ACCESS];

  const normalized = scopeIds
    .map((scopeId) => String(scopeId || "").trim())
    .filter((scopeId) => dashboardScopeSet.has(scopeId));

  return [...new Set([DASHBOARD_SCOPE_IDS.personal, ...normalized])];
};

export const sourceHasDashboardScopeAccessFields = (source = {}) => Boolean(
  source &&
    (
      Array.isArray(source.dashboardScopeAccess) ||
      Array.isArray(source.allowedDashboardScopes) ||
      source.dashboardScopeAccessMode
    )
);

export const getDashboardScopeAccessList = (source = {}) => normalizeDashboardScopeAccess(
  source?.dashboardScopeAccess ||
    source?.allowedDashboardScopes ||
    DEFAULT_DASHBOARD_SCOPE_ACCESS
);

export const hasDashboardScopeOverride = (userAccess) => userAccess?.dashboardScopeAccessMode === "custom"
  || (userAccess?.dashboardScopeAccessMode !== "role" && Array.isArray(userAccess?.dashboardScopeAccess));

export const getEffectiveDashboardScopeAccess = ({ userAccess, role } = {}) => {
  if (hasDashboardScopeOverride(userAccess)) {
    return {
      scopes: getDashboardScopeAccessList(userAccess),
      source: "user",
    };
  }

  if (sourceHasDashboardScopeAccessFields(role)) {
    return {
      scopes: getDashboardScopeAccessList(role),
      source: "role",
    };
  }

  return {
    scopes: [...DEFAULT_DASHBOARD_SCOPE_ACCESS],
    source: "default",
  };
};
// Keep the stored permission scopes independent from the two dashboard views.
export const getDashboardViewIds = (scopes = []) => [
  ...(scopes.includes('personal') ? ['personal'] : []),
  ...(scopes.includes('regional') || scopes.includes('company') ? ['manager'] : []),
];

export const getManagerDashboardArea = ({ scopes = [], regionAccess, availableTags = [], selectedTag = '' }) => {
  const canViewManager = scopes.includes('regional') || scopes.includes('company');
  const canViewAllAreas = scopes.includes('company');
  const fullAccess = regionAccess.fullAccess;
  const grantedTags = normalizeCustomerTags(regionAccess.tags);
  const tags = normalizeCustomerTags(fullAccess ? availableTags : grantedTags).sort((a, b) => a.localeCompare(b));
  const matchingTag = tags.find((tag) => tag.toLowerCase() === String(selectedTag).trim().toLowerCase());
  const effectiveTag = matchingTag || (canViewAllAreas ? '' : tags[0] || '');

  return {
    tags,
    selectedTag: effectiveTag,
    canViewAllAreas,
    allAreasLabel: fullAccess ? 'Everything' : 'All permitted areas',
    hasAccess: canViewManager && (fullAccess || grantedTags.length > 0) && (canViewAllAreas || Boolean(effectiveTag)),
  };
};

export const getRecordCustomerId = (record = {}) => (
  record.customerId ||
  record.internalCustomerId ||
  record.customer?.id ||
  record.clientId ||
  record.homeownerCustomerId ||
  ''
);

const getRecordCustomer = (record, customersById) => {
  const customerId = getRecordCustomerId(record);
  if (customerId && customersById.has(customerId)) return customersById.get(customerId);

  const customerName = String(record.customerName || record.homeownerName || '').trim().toLowerCase();
  if (!customerName) return null;

  return [...customersById.values()].find((customer) => {
    const names = [
      customer.company,
      customer.companyName,
      customer.customerName,
      `${customer.firstName || ''} ${customer.lastName || ''}`,
    ].map((value) => String(value || '').trim().toLowerCase()).filter(Boolean);

    return names.includes(customerName);
  }) || null;
};

export const recordMatchesCustomerTags = (record, customersById, tags) => {
  const normalizedTags = normalizeCustomerTags(tags);
  if (normalizedTags.length === 0) return true;

  const customer = getRecordCustomer(record, customersById);
  if (customer) return customerHasAnyTag(customer, normalizedTags);

  return customerHasAnyTag({ tags: record.tags || record.customerTags || record.regionalTags }, normalizedTags);
};

export const recordMatchesManagerDashboardArea = (record, customersById, regionAccess, managerArea) => (
  managerArea.hasAccess &&
  (regionAccess.fullAccess || recordMatchesCustomerTags(record, customersById, regionAccess.tags)) &&
  (!managerArea.selectedTag || recordMatchesCustomerTags(record, customersById, [managerArea.selectedTag]))
);
