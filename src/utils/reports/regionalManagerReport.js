import { customerHasAnyTag } from '../customerTags';
import { getBodyOfWaterIsActive, normalizeAddress } from '../customerLocationData';
import {
  customerDisplayName, isPayrollLineVoided, itemDate, normalizeIdList, numberMetric, reportStatusKey,
} from './reportEngine';
import {
  customerReference, equipmentIsActive, jobCompletionDate, jobIsFinished, jobReference,
  managementCustomerScope, recordId, reportCalendar,
} from './managementReportSources';
import { columnsFor, groupRecords, moneyColumn, moneyInCurrency, recordLink, reportTable, sumOf } from './managementReportTable';
import { actualPurchaseCost, currencyOf, invoiceIssued, isRemoved, pretaxInvoiceAmount, savedAmount } from './managementFinancialReports';

const workLabels = {
  filter: 'Filter cleanings',
  saltCell: 'Salt-cell cleanings',
  heater: 'Heater cleanings',
  poolDrain: 'Pool drains',
  spaDrain: 'Spa drains',
  repair: 'Repairs',
};

const scoped = (rows = []) => new Map(rows.filter((row) => row.id).map((row) => [row.id, row]));
const stopped = new Set(['canceled', 'cancelled', 'skip', 'skipped', 'deleted', 'void']);
const finished = new Set(['finished', 'complete', 'completed']);
const scheduledDate = (row) => itemDate(row, ['serviceDate', 'scheduledDate', 'date']);
const completedDate = (row) => itemDate(row, ['completedAt', 'finishedAt', 'endTime']) || scheduledDate(row);
const completedVisit = (row) => !stopped.has(reportStatusKey(row.operationStatus || row.status)) && !row.skipped
  && (row.completed === true || row.isFinished === true || finished.has(reportStatusKey(row.operationStatus || row.status))
    || Boolean(itemDate(row, ['completedAt', 'finishedAt', 'endTime'])));

const current = (row) => getBodyOfWaterIsActive(row) && !row.archived
  && !['archived', 'inactive', 'cancelled', 'canceled', 'deleted', 'fired'].includes(reportStatusKey(row.status));
const visitReference = (row) => recordId(row.serviceStopId) || recordId(row.serviceStopID) || recordId(row.stopId);

const locateCustomer = (row, byLocation) => {
  const matches = new Set(normalizeIdList(row.serviceLocationId, row.serviceLocationIds, row.locationId,
    row.companyServiceLocationId).map((id) => customerReference(byLocation.get(id) || {})).filter(Boolean));
  return matches.size === 1 ? [...matches][0] : '';
};

const knownWork = (...names) => {
  for (const name of names) {
    const key = reportStatusKey(name);
    if (key.includes('filter') && key.includes('clean')) return 'filter';
    if (key.includes('saltcell') && key.includes('clean')) return 'saltCell';
    if (key.includes('heater') && key.includes('clean')) return 'heater';
    if (key.includes('spa') && key.includes('drain')) return 'spaDrain';
    if (key.includes('pool') && key.includes('drain')) return 'poolDrain';
    if (key.includes('repair')) return 'repair';
  }
  return '';
};

const workFor = (row) => knownWork(row.taskType, row.workTypeName, row.payTypeName, row.type,
  row.serviceStopTypeName, row.serviceName, row.name, row.title);
const isActiveLocation = (location, locationsById) => !location || current(locationsById.get(location) || {});
const asMoneyMetric = (label, amount, subtitle) => ({ label, value: moneyInCurrency(amount), subtitle });

const regionSources = (options, sources) => {
  const { filter, customersById: visibleCustomers } = managementCustomerScope(options, sources);
  const customers = [...visibleCustomers.values()].filter((row) => customerHasAnyTag(row, options.selectedCustomerTags));
  const locationsById = scoped(sources.serviceLocations);
  const locationCustomer = (row) => locateCustomer(row, locationsById);
  const jobsById = scoped((sources.jobs || []).map((row) => ({ ...row, customerId: customerReference(row) || locationCustomer(row) })));
  const jobsByInvoice = new Map();
  const jobsByPurchase = new Map();
  const addReference = (map, id, job) => {
    if (!id) return;
    if (map.has(id) && map.get(id)?.id !== job.id) map.set(id, null);
    else map.set(id, job);
  };
  for (const job of jobsById.values()) {
    addReference(jobsByInvoice, recordId(job.salesInvoiceId || job.invoiceId), job);
    for (const id of normalizeIdList(job.purchasedItemsIds)) addReference(jobsByPurchase, id, job);
  }
  const stopsById = scoped((sources.serviceStops || []).map((row) => ({
    ...row, customerId: customerReference(row) || jobsById.get(jobReference(row))?.customerId || locationCustomer(row),
  })));
  const linkedCustomer = (row) => stopsById.get(visitReference(row))?.customerId
    || jobsById.get(jobReference(row))?.customerId || locationCustomer(row);
  const invoiceJob = (row) => jobsById.get(jobReference(row)) || jobsByInvoice.get(row.id);
  const purchaseJob = (row) => jobsById.get(jobReference(row)) || jobsByPurchase.get(row.id);
  return {
    customers, locationsById,
    locations: filter(sources.serviceLocations),
    bodies: filter(sources.bodiesOfWater, locationCustomer),
    jobs: filter([...jobsById.values()]),
    stops: filter([...stopsById.values()]),
    equipment: filter(sources.equipment, locationCustomer),
    invoices: filter(sources.salesInvoices, (row) => invoiceJob(row)?.customerId || linkedCustomer(row)),
    payroll: filter(sources.payrollLines, linkedCustomer),
    purchases: filter(sources.purchases, (row) => purchaseJob(row)?.customerId || linkedCustomer(row)),
    invoiceJob, purchaseJob, jobsById, stopsById,
  };
};

export const regionalReportFollowUp = (options, sources) => {
  const { inPeriod } = reportCalendar(options);
  const { stops, jobs } = regionSources(options, sources);
  const tasks = (records, key, parent) => records.filter((row) => row.id && !row.id.includes('/')).map((row) => ({
    key, parentId: row.id, path: 'companies/' + options.companyId + '/' + parent + '/' + row.id + '/tasks', kind: 'collection',
  }));
  return [
    ...tasks(stops.filter((row) => completedVisit(row) && inPeriod(completedDate(row))), 'regionalStopTasks', 'serviceStops'),
    ...tasks(jobs.filter((row) => jobIsFinished(row) && inPeriod(jobCompletionDate(row))), 'regionalJobTasks', 'workOrders'),
  ];
};

const workCounts = (stops, jobs, sources, inPeriod) => {
  const counts = new Map();
  const seen = new Set();
  const jobWork = new Map();
  const add = (type, key, jobId) => {
    if (!type || seen.has(key)) return;
    seen.add(key);
    counts.set(type, (counts.get(type) || 0) + 1);
    if (jobId) {
      if (!jobWork.has(jobId)) jobWork.set(jobId, new Set());
      jobWork.get(jobId).add(type);
    }
  };
  const tasksFor = (parent, tasks, parentDate, parentJobId) => {
    const types = new Set();
    for (const task of tasks || []) {
      const type = workFor(task);
      if (!type || !finished.has(reportStatusKey(task.operationStatus || task.status))
        || !inPeriod(itemDate(task, ['completedAt', 'finishedAt', 'dateCompleted', 'endTime']) || parentDate)) continue;
      const jobId = jobReference(task) || parentJobId;
      const jobTaskId = recordId(task.jobTaskId) || recordId(task.workOrderTaskId) || (parentJobId === parent.id ? task.id : '');
      add(type, jobId && jobTaskId ? 'job:' + jobId + ':' + jobTaskId : 'visit:' + parent.id + ':' + task.id, jobId);
      types.add(type);
    }
    return types;
  };
  const visitsCoveredByTasks = new Map();
  for (const visit of stops) {
    const jobId = jobReference(visit);
    visitsCoveredByTasks.set(visit.id, tasksFor(visit, sources.regionalStopTasks?.[visit.id], completedDate(visit), jobId));
  }
  for (const job of jobs) {
    tasksFor(job, sources.regionalJobTasks?.[job.id], jobCompletionDate(job), job.id);
  }
  for (const visit of stops) {
    const type = workFor(visit);
    const jobId = jobReference(visit);
    if (!visitsCoveredByTasks.get(visit.id)?.has(type) && !jobWork.get(jobId)?.has(type)) add(type, 'visit:' + visit.id, jobId);
  }
  for (const job of jobs) {
    const type = workFor(job);
    if (!jobWork.get(job.id)?.has(type)) add(type, 'job:' + job.id, job.id);
  }
  return counts;
};

const currencyIsSupported = (row) => currencyOf(row) === 'USD';
const hasInvoiceAdjustment = (row) => ['creditAmountCents', 'stripeCreditAmountCents', 'refundCreditCents',
  'disputeCreditCents', 'writeOffAmountCents', 'amountRefundedCents', 'amountReversedCents'].some((key) => Number(row[key] || 0) !== 0)
  || ['refunded', 'partiallyrefunded', 'uncollectible', 'writtenoff'].includes(reportStatusKey(row.status));

const recurringInvoice = (row) => row.recurringManualInvoice === true
  || ['subscription', 'recurring', 'recurringservice'].includes(reportStatusKey(row.type || row.billingScope));
const invoiceCategory = (row, job) => {
  if (recurringInvoice(row)) return 'recurring';
  if (workFor(job || {}) === 'filter' || workFor(row) === 'filter'
    || (Array.isArray(row.lineItems) && row.lineItems.length && row.lineItems.every((line) => workFor(line) === 'filter'))) return 'filters';
  return 'other';
};

const costCategory = (row, job, visit = {}) => {
  if ([row, job, visit].some((record) => record && workFor(record) === 'filter')) return 'filters';
  if (job || jobReference(row) || jobReference(visit)) return 'other';
  if (recordId(visit.recurringServiceStopId || visit.recurringServiceStopID || row.recurringServiceStopId)
    || ['route', 'routine', 'recurring', 'recurringservice'].includes(reportStatusKey(row.serviceStopCategory || visit.category))) return 'recurring';
  return 'uncategorized';
};

export const regionalExpenseCents = (value) => {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const amount = Math.round(Number(raw) * 100);
  if (!/^\d+(?:\.\d{1,2})?$/.test(raw) || !Number.isSafeInteger(amount)) {
    throw new Error('Enter regional expenses as non-negative dollar amounts with up to two decimal places.');
  }
  return amount;
};

const section = (title, rows, fields) => ({ title, rows, columns: columnsFor(fields) });
const amountLines = (items) => items.map(([label, amountCents]) => ({ label, amountCents }));
const activityLines = (items) => items.map(([label, value]) => ({ label, value }));
const workerKey = (row) => recordId(row.payrollTechnicianId || row.technicianId || row.workerId || row.techId)
  || String(row.technicianName || row.workerName || row.tech || '').trim().toLowerCase();

const accountCategory = (customer) => customer.customerType || customer.accountType || customer.type || 'Unspecified';

export const buildRegionalManagerReport = (options, sources) => {
  const { inPeriod } = reportCalendar(options);
  const data = regionSources(options, sources);
  const completedStops = data.stops.filter((row) => completedVisit(row) && inPeriod(completedDate(row)));
  const completedJobs = data.jobs.filter((row) => jobIsFinished(row) && inPeriod(jobCompletionDate(row)));
  const work = workCounts(completedStops, completedJobs, sources, inPeriod);
  const locations = data.locations.filter(current);
  const bodies = data.bodies.filter((row) => current(row) && isActiveLocation(recordId(row.serviceLocationId), data.locationsById));
  const zipOf = (row) => normalizeAddress(row.address || row).zip;
  const zipCodes = [...new Set(locations.map(zipOf).filter(Boolean))].sort();
  const activeCustomers = data.customers.filter(current);
  const accountTypes = groupRecords(activeCustomers, accountCategory);
  const invoiceDate = (row) => itemDate(row, ['issuedAt', 'invoiceDate', 'sentAt', 'createdAt', 'date']);
  const payDate = (row) => itemDate(row, ['completedDate', 'workDate', 'serviceDate', 'createdAt']);
  const purchaseDate = (row) => itemDate(row, ['purchaseDate', 'date', 'dateCreated', 'createdAt']);
  const categoryOfCost = (row, job) => {
    const visit = data.stopsById.get(visitReference(row));
    return costCategory(row, job || data.jobsById.get(jobReference(row) || jobReference(visit || {})), visit);
  };

  const invoices = data.invoices.filter(invoiceIssued);
  const payable = data.payroll.filter((row) => !isPayrollLineVoided(row));
  const purchased = data.purchases.filter((row) => !isRemoved(row) && !['true', '1'].includes(String(row.returned).toLowerCase()));
  const workInPeriod = [
    ...invoices.filter((row) => inPeriod(invoiceDate(row))).map((row) => ({
      row, type: 'billing', category: invoiceCategory(row, data.invoiceJob(row)), amount: pretaxInvoiceAmount(row), adjustments: hasInvoiceAdjustment(row),
    })),
    ...payable.filter((row) => inPeriod(payDate(row))).map((row) => ({
      row, type: 'labor', category: categoryOfCost(row), amount: savedAmount(row.totalAmountCents, row.amountCents, row.payCents),
      needsReview: reportStatusKey(row.calculationStatus) === 'needsreview',
    })),
    ...purchased.filter((row) => inPeriod(purchaseDate(row))).map((row) => ({
      row, type: 'materials', category: categoryOfCost(row, data.purchaseJob(row)), amount: actualPurchaseCost(row),
    })),
  ];
  const finances = workInPeriod.filter(({ row }) => currencyIsSupported(row));
  const totals = new Map();
  for (const item of finances) totals.set(item.type, (totals.get(item.type) || 0) + (item.amount ?? 0));
  const labor = totals.get('labor') || 0;
  const materials = totals.get('materials') || 0;
  const billing = totals.get('billing') || 0;
  const operatingIncome = billing - labor - materials;
  const overhead = regionalExpenseCents(options.regionalExpenses?.overhead);
  const taxReserve = regionalExpenseCents(options.regionalExpenses?.taxReserve);
  const mixedCurrency = workInPeriod.length - finances.length;
  const missingAmounts = finances.filter((item) => item.amount == null).length;
  const unreviewed = finances.filter((item) => item.needsReview).length;
  const adjusted = finances.filter((item) => item.adjustments).length;
  const undated = invoices.filter((row) => !invoiceDate(row)).length + payable.filter((row) => !payDate(row)).length
    + purchased.filter((row) => !purchaseDate(row)).length;
  const paidVisits = new Set(payable.map(visitReference).filter(Boolean));
  const paidJobs = new Set(payable.map(jobReference).filter(Boolean));
  const uncosted = completedStops.filter((row) => !paidVisits.has(row.id) && !paidJobs.has(jobReference(row))).length;
  const hasRecords = Boolean(data.customers.length);
  const profit = hasRecords && overhead != null && taxReserve != null
    && !mixedCurrency && !missingAmounts && !unreviewed && !adjusted && !undated && !uncosted
    ? operatingIncome - overhead - taxReserve : null;

  const equipmentDue = data.equipment.filter((row) => equipmentIsActive(row) &&
    inPeriod(itemDate(row, ['nextServiceDate'])) && isActiveLocation(recordId(row.serviceLocationId), data.locationsById));
  const equipmentTypes = new Map();
  for (const record of equipmentDue) {
    const type = reportStatusKey(record.equipmentType || record.type || record.category);
    const key = type.includes('filter') ? 'filter' : type.includes('saltcell') ? 'saltCell' : type.includes('heater') ? 'heater' : '';
    if (key) equipmentTypes.set(key, (equipmentTypes.get(key) || 0) + 1);
  }
  const technicians = new Set([...completedStops, ...workInPeriod.filter(({ type }) => type === 'labor').map(({ row }) => row)]
    .map(workerKey).filter(Boolean));

  const warnings = [
    'This report uses current customer tags and current account, location and equipment records. Billing uses issued invoices before sales tax and post-issue adjustments.',
    'Labor uses tagged earned payroll and materials use tagged purchases. Include off-platform or unassigned expenses in regional allocations only after reconciling them.',
  ];
  if (!hasRecords) warnings.push('No permitted customers match this region tag.');
  if (mixedCurrency) warnings.push(mixedCurrency + ' records use a currency other than USD and are excluded from the financial totals.');
  if (missingAmounts) warnings.push(missingAmounts + ' financial records are missing amounts. The totals use known amounts.');
  if (unreviewed) warnings.push(unreviewed + ' payroll records need review.');
  if (adjusted) warnings.push(adjusted + ' issued invoices have credits, refunds, reversals or write-offs. Reconcile those adjustments before using the operating income.');
  if (undated) warnings.push(undated + ' tagged financial records are missing dates and are excluded.');
  if (uncosted) warnings.push(uncosted + ' completed visits have no linked earned payroll in the available records.');
  if (!sources.equipment) warnings.push('Equipment due counts require equipment information access.');
  if (overhead == null || taxReserve == null) warnings.push('Enter allocated overhead and the tax reserve to calculate regional profit. Enter 0 for an allocation that does not apply.');

  const costsAndBilling = groupRecords(finances, ({ category }) => category);
  const breakdown = [
    ['recurring', 'Recurring service'], ['filters', 'Filter cleaning'], ['other', 'Other one-time work'],
    ...(costsAndBilling.has('uncategorized') ? [['uncategorized', 'Costs without a work category']] : []),
  ].map(([key, label]) => {
    const entries = groupRecords(costsAndBilling.get(key) || [], ({ type }) => type);
    const billing = sumOf(entries.get('billing') || [], 'amount');
    const labor = sumOf(entries.get('labor') || [], 'amount');
    const materials = sumOf(entries.get('materials') || [], 'amount');
    return { label, billing, labor, materials, operatingIncome: billing - labor - materials };
  });

  const summarySections = [
    section('Regional Overview', activityLines([
      ['Tagged accounts', data.customers.length], ['Active accounts', activeCustomers.length],
      ...[...accountTypes].sort(([a], [b]) => a.localeCompare(b)).map(([label, rows]) => [label, rows.length]),
      ['Active service locations', locations.length], ['Active bodies of water', bodies.length],
      ['Technicians with recorded work', technicians.size], ['Service ZIP codes', zipCodes.join(', ') || '—'],
    ]), [['label', 'Metric'], ['value', 'Value']]),
    section('Operational Updates', activityLines([
      ['Completed visits', completedStops.length], ['Completed jobs', completedJobs.length],
      ...Object.entries(workLabels).map(([type, label]) => [label + ' recorded', work.get(type) || 0]),
      ...['filter', 'saltCell', 'heater'].map((type) => [workLabels[type] + ' due (current schedule)',
        sources.equipment ? equipmentTypes.get(type) || 0 : 'Unavailable']),
    ]), [['label', 'Metric'], ['value', 'Value']]),
    section('Financial Summary', amountLines([
      ['Total billing', billing], ['Labor', labor], ['Materials', materials], ['Total direct expenses', labor + materials],
      ['Operating income before allocations', operatingIncome], ['Allocated overhead', overhead],
      ['Tax reserve', taxReserve], ['Regional profit', profit],
    ]), [['label', 'Line item'], moneyColumn('amountCents', 'USD')]),
    section('Financial Breakdown', breakdown, [['label', 'Work category'], moneyColumn('billing', 'Billing'),
      moneyColumn('labor', 'Labor'), moneyColumn('materials', 'Materials'), moneyColumn('operatingIncome', 'Operating income')]),
  ];

  const byCustomer = groupRecords(finances, ({ row }) => row.customerId);
  const locationsByCustomer = groupRecords(locations, customerReference);
  const details = options.mode === 'detail' ? data.customers.map((customer) => {
    const entries = byCustomer.get(customer.id) || [];
    const revenue = sumOf(entries.filter(({ type }) => type === 'billing'), 'amount');
    const labor = sumOf(entries.filter(({ type }) => type === 'labor'), 'amount');
    const materials = sumOf(entries.filter(({ type }) => type === 'materials'), 'amount');
    return {
      id: customer.id, href: recordLink('customers/details', customer.id), linkColumn: 'customer',
      customer: customerDisplayName(customer) || 'Customer', category: accountCategory(customer),
      status: current(customer) ? 'Active' : 'Inactive',
      zip: [...new Set((locationsByCustomer.get(customer.id) || []).map(zipOf).filter(Boolean))].sort().join(', ') || '—',
      revenue, labor, materials, income: revenue - labor - materials,
    };
  }).sort((a, b) => a.customer.localeCompare(b.customer)) : [];

  return {
    title: 'Regional Manager Report', warnings, summarySections,
    stats: [numberMetric('Tagged accounts', data.customers.length), asMoneyMetric('Total billing', billing),
      asMoneyMetric('Operating income', operatingIncome, 'Before allocations'),
      asMoneyMetric('Regional profit', profit, profit == null ? 'Review required' : 'After allocations')],
    emptyMessage: options.mode === 'detail' ? 'No customer details match this region tag.' : 'Choose Detail to see the client list and account amounts.',
    ...reportTable(details, [['customer', 'Customer'], ['category', 'Account type'], ['status', 'Status'], ['zip', 'ZIP'],
      moneyColumn('revenue', 'Billing'), moneyColumn('labor', 'Labor'), moneyColumn('materials', 'Materials'),
      moneyColumn('income', 'Operating income')], () => 'Client List'),
  };
};
