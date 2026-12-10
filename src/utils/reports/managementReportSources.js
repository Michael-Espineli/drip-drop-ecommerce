import { dateFromValue, itemDate, reportStatusKey } from './reportEngine';
import { filterCustomersByRegionalAccess, filterRecordsByCustomerTags, getEffectiveCustomerRegionAccess } from '../customerTags';
import { regionalManagerReportType } from './reportCatalog';

export const recordId = (value) => String(value?.id || (typeof value === 'string' ? value : ''));

export const jobReference = (row) => recordId(row.jobId) || recordId(row.workOrderId) || recordId(row.assignedJobId);

export const customerReference = (row) => recordId(row.customerId) || recordId(row.companyCustomerId)
  || recordId(row.internalCustomerId) || recordId(row.customer);

export const jobCompletionDate = (job) => itemDate(job, [
  'completedAt', 'finishedAt', 'dateCompleted', 'dateFinished', 'operationCompletedAt', 'endTime',
]);

export const jobIsFinished = (job) => ['finished', 'completed', 'complete'].includes(reportStatusKey(job.operationStatus));

export const reportCalendar = (options) => {
  const start = dateFromValue(options.dateRange.start);
  const end = dateFromValue(options.dateRange.end);
  end.setDate(end.getDate() + 1);
  const now = dateFromValue(options.asOf) || new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return { start, end, now, today, inPeriod: (date) => Boolean(date && date >= start && date < end) };
};

export const managementCustomerScope = (options, sources) => {
  const access = getEffectiveCustomerRegionAccess(options);
  const emptyGrant = options.regionalAccessEnabled !== false && !access.fullAccess && !access.tags.length;
  const customers = emptyGrant ? [] : filterCustomersByRegionalAccess(sources.customers || [], options);
  const customersById = new Map(customers.map((customer) => [customer.id, customer]));
  const filter = (records = [], relatedCustomer = () => '') => {
    if (emptyGrant) return [];
    const withCustomers = records.map((row) => ({
      ...row, customerId: customerReference(row) || relatedCustomer(row),
    }));
    return filterRecordsByCustomerTags({ ...options, records: withCustomers, customersById,
      selectedTags: options.selectedCustomerTags });
  };
  return { customersById, filter };
};

export const managementReportSourcePlan = (options) => {
  const { reportType: type, companyId } = options;
  const company = (key, name = key) => ({ key, path: `companies/${companyId}/${name}`, kind: 'collection' });
  const top = (key, path = key) => ({ key, path, kind: 'collection', companyFilter: true });
  const permissions = options.reportPermissions || [];
  const has = (...ids) => ids.some((id) => permissions.includes(id));
  const customers = company('customers');
  const jobs = company('jobs', 'workOrders');
  const stops = company('serviceStops');
  const invoices = top('salesInvoices');
  const shopping = company('shoppingItems', 'shoppingList');
  const legacyShopping = company('legacyShoppingItems', 'shoppingListItems');
  switch (type) {
    case 'departmentHr':
      return [company('users', 'companyUsers'), company('onboardingTemplate', 'settings/onboardingChecklist/items')];
    case 'departmentFinance':
      return [customers, invoices, ...(has('20') ? [jobs] : []), ...(has('100') ? [company('purchases', 'purchasedItems')] : []),
        ...(has('420') && options.canViewPayrollInformation ? [company('payrollLines', 'technicianPayLineItems')] : [])];
    case 'departmentOperations':
      return [customers, company('recurringServiceStops', 'recurringServiceStop'),
        ...(has('230') ? [company('plannedRoutes', 'recurringRoutes')] : []),
        ...(has('20') ? [jobs] : []),
        ...(has('30') ? [company('repairRequests'), top('homeownerRepairRequests')] : [])];
    case 'departmentManagement':
      return [company('actions', 'todoItems')];
    case 'departmentSales':
      return [customers, top('serviceAgreements', 'salesAgreements')];
    case 'departmentOffice':
      return [customers, invoices, top('payments', 'salesPayments'), ...(has('20') ? [jobs] : [])];
    case 'routeCompletion':
      return [customers, stops, ...(has('210') ? [company('activeRoutes')] : []),
        ...(has('230') ? [company('plannedRoutes', 'recurringRoutes')] : []),
        ...(has('260') ? [company('users', 'companyUsers')] : []),
        ...(has('324', '332') ? [company('workOffers')] : [])];
    case 'unbilledWork':
      return [customers, jobs, shopping, legacyShopping, invoices, top('partApprovals', 'customerPartApprovals'),
        top('recurringCharges', 'recurringPartCharges')];
    case 'jobBudget':
      return [customers, jobs, shopping, legacyShopping, invoices, company('purchases', 'purchasedItems'),
        company('payrollLines', 'technicianPayLineItems')];
    case regionalManagerReportType:
      return [customers, jobs, stops, invoices, company('purchases', 'purchasedItems'),
        company('payrollLines', 'technicianPayLineItems'), company('serviceLocations'), company('bodiesOfWater'),
        ...(has('60') ? [company('equipment')] : [])];
    case 'cashCollections':
      return [customers, invoices, top('payments', 'salesPayments'), top('paymentAdjustments', 'salesPaymentAdjustments')];
    case 'equipmentMaintenance':
      return [customers, company('equipment'), jobs, ...(has('240') ? [stops] : []),
        ...(has('40') ? [company('serviceLocations')] : [])];
    case 'leadConversion':
      return [customers, top('leads', 'homeownerServiceRequests'), top('agreements', 'salesAgreements'),
        ...(has('240') ? [stops] : [])];
    default:
      return [];
  }
};

export const jobPlanReference = (job) => recordId(job.acceptedPlanId) || recordId(job.acceptedSolutionId)
  || recordId(job.activePlanId) || recordId(job.activeSolutionId);

export const equipmentIsActive = (row) => !row.archived && row.active !== false && row.isActive !== false
  && !['removed', 'archived', 'inactive', 'replaced'].includes(reportStatusKey(row.status));

export const managementReportFollowUp = (options, sources) => {
  const { companyId, reportType } = options;
  const safeId = (id) => id && !id.includes('/');
  if (reportType === 'departmentHr') {
    return (sources.users || []).filter((row) => safeId(row.id) && row.active !== false && row.isActive !== false
      && reportStatusKey(row.status || row.userStatus) === 'active').map(({ id }) => ({
      key: 'onboardingChecklists', parentId: id,
      path: `companies/${companyId}/companyUsers/${id}/onboardingChecklist`, kind: 'collection',
    }));
  }
  if (reportType !== 'equipmentMaintenance' && reportType !== 'jobBudget') return [];
  const { filter } = managementCustomerScope(options, sources);
  if (reportType === 'equipmentMaintenance') {
    return filter(sources.equipment).filter((row) => equipmentIsActive(row) && safeId(row.id)).map((row) => ({
      key: 'equipmentHistory', parentId: row.id, path: `companies/${companyId}/equipment/${row.id}/serviceHistory`, kind: 'collection',
    }));
  }
  const { inPeriod } = reportCalendar(options);
  return filter(sources.jobs).filter((job) => jobIsFinished(job) && inPeriod(jobCompletionDate(job))
    && safeId(job.id) && safeId(jobPlanReference(job))).map((job) => ({
    key: 'jobPlans', parentId: job.id,
    path: `companies/${companyId}/workOrders/${job.id}/plans/${jobPlanReference(job)}`, kind: 'document',
  }));
};
