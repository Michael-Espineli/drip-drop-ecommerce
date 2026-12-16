const tags = (value) => (Array.isArray(value) ? value : String(value || '').split(','))
  .map((tag) => String(tag || '').trim().toLowerCase()).filter(Boolean);
const areaTags = (source = {}) => tags(source.customerRegionTags || source.regionalCustomerTags ||
  source.regionalTags || source.customerTagAccess || source.allowedCustomerTags || source.customerTags);

// The customer screen uses user-level regional settings first, then the company role.
function canAccessCustomerArea(customer, { access, role }) {
  const hasUserOverride = access.fullCustomerRegionAccess !== undefined || access.fullRegionalAccess !== undefined ||
    access.regionalAccessMode || access.customerRegionAccessMode || areaTags(access).length;
  const source = (hasUserOverride ? access : role) || {};
  const modes = [source.regionalAccessMode, source.customerRegionAccessMode];
  const full = [source.fullCustomerRegionAccess, source.fullRegionalAccess];
  if (full.includes(true) || modes.includes('all')) return true;
  const allowedTags = areaTags(source);
  if (!full.includes(false) && !modes.includes('limited') && !allowedTags.length) return true;
  return tags(customer.tags).some((tag) => allowedTags.includes(tag));
}

module.exports = { canAccessCustomerArea };
