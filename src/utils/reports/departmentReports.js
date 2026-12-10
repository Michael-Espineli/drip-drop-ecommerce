import { getPlannedRouteRssIds } from '../plannedRouteOrder';
import { invoiceBalanceCents } from '../sales/financialMetrics';
import { isCanceledJob } from '../jobStatusFilters';
import { isOpenRepairRequestStatus } from '../models/RepairRequest';
import { todoDueState, todoIsOpen } from '../models/TodoItem';
import { companyUserDisplayName, dateFromValue, dateInputValue, isPayrollLineVoided, itemDate, payrollLineCents, reportStatusKey } from './reportEngine';
import { actualPurchaseCost, buildUnbilledWorkReport, currencyOf, invoiceIssued, isRemoved, pretaxInvoiceAmount } from './managementFinancialReports';
import { customerReference, jobReference, managementCustomerScope, recordId, reportCalendar } from './managementReportSources';
import { columnsFor, customerName, dateColumn, groupRecords, moneyColumn, moneyInCurrency, textDate } from './managementReportTable';
import { reportCatalog } from './reportCatalog';
import { salesAgreementRates } from './salesAgreementRates';

const unavailable = '—';
const column = (key, label) => [key, label];
const section = (title, fields, rows) => ({ title, columns: columnsFor(fields), rows });
const values = (title, fields, rows) => section(title, [['metric', 'Metric'], ...fields.map(([key, label]) => [key, label, (row) => row[key]])],
  rows.map(([metric, ...entries]) => Object.fromEntries([['metric', metric], ...fields.map(([key], i) => [key, entries[i] ?? unavailable])])));
const snapshots = (title, rows) => values(title, [['opening', 'Start of period'], ['closing', 'End of period'],
  ['change', 'Change'], ['current', 'Current']], rows.map(([label, current]) => [label, null, null, null, current]));
const activity = (title, rows) => values(title, [['month', 'Selected period'], ['ytd', 'YTD']], rows);
const coverage = (rows) => section('Data coverage', [['metric', 'Item'], ['source', 'Coverage']],
  rows.map(([metric, source]) => ({ metric, source })));
const countIfAvailable = (rows, predicate) => rows ? (predicate ? rows.filter(predicate).length : rows.length) : null;
const isCurrentWorker = (worker) => worker.active !== false && worker.isActive !== false
  && reportStatusKey(worker.status || worker.userStatus) === 'active';
const isCustomer = (customer) => !['prospect', 'readyforservice'].includes(reportStatusKey(customer.lifecycleStatus));
const isActiveCustomer = (row) => isCustomer(row) && row.active !== false && row.isActive !== false
  && !['past', 'inactive', 'archived', 'fired'].includes(reportStatusKey(row.status || row.lifecycleStatus));

const selection = (options) => {
  const base = reportCalendar(options);
  const reportingEnd = new Date(Math.min(base.end.getTime(), base.now.getTime()));
  const lastDay = new Date(base.end.getTime() - 1);
  const ytd = new Date(lastDay.getFullYear(), 0, 1);
  return {
    ...base,
    inPeriod: (date) => Boolean(date && date >= base.start && date < base.end && date <= base.now),
    inYtd: (date) => Boolean(date && date >= ytd && date <= reportingEnd && date < base.end),
  };
};

const currencyTotal = (rows, amount) => {
  if (!rows || rows.some((row) => amount(row) == null)) return null;
  if (!rows.length) return '$0.00';
  return [...groupRecords(rows, currencyOf)].sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, entries]) => moneyInCurrency(entries.reduce((total, row) => total + amount(row), 0), currency)).join(' / ');
};

const periodAmount = (rows, dateOf, amount, period) => [
  currencyTotal(rows?.filter((row) => period.inPeriod(dateOf(row))), amount),
  currencyTotal(rows?.filter((row) => period.inYtd(dateOf(row))), amount),
];

const scoped = (scope, source, fallback) => Array.isArray(source) ? scope.filter(source, fallback) : null;
const customerLabel = (row, scope) => customerName(row, scope.customersById);
const scopedCustomers = (scope) => scope.filter([...scope.customersById.values()].map((customer) => ({ ...customer, customerId: customer.id })));

const hr = (_options, sources, _period, detail) => {
  const active = sources.users?.filter(isCurrentWorker);
  const pending = sources.users?.filter((row) => reportStatusKey(row.status) === 'pending');
  const working = sources.onboardingTemplate && active && (active.length === 0
    || active.every((worker) => Array.isArray(sources.onboardingChecklists?.[worker.id])));
  const openSteps = working ? active.flatMap((worker) => {
    const items = new Map();
    (sources.onboardingChecklists?.[worker.id] || []).forEach((item) => {
      const key = item.templateItemId || item.id;
      if (!items.has(key) || item.isComplete === true) items.set(key, item);
    });
    (sources.onboardingTemplate || []).filter((item) => item.name && item.active !== false).forEach((item) => {
      if (!items.has(item.id)) items.set(item.id, { ...item, missing: true });
    });
    return [...items.values()].filter((item) => item.isComplete !== true).map((item) => ({
      employee: companyUserDisplayName(worker), workerId: worker.id, item: item.name || 'Onboarding step',
      status: item.missing ? 'Not started' : 'Open',
    }));
  }) : null;
  return [
    snapshots('Workforce', [
      ['Total workers', countIfAvailable(active)], ['Full-time workers'], ['Part-time workers'], ['Office workers'], ['Field workers'],
      ['New hires (YTD)'], ['Workers lost (YTD)'], ['Net workers gained (YTD)'], ['Open positions'],
      ['Incomplete employee files'], ['Incomplete onboarding', openSteps && new Set(openSteps.map((row) => row.workerId)).size],
      ['Outstanding training requirements'], ['Unresolved performance issues'], ['Potential workers interviewed'], ['Workers in training'],
    ]),
    ...(detail && pending ? [section('Pending company invitations', [column('employee', 'Name'), column('role', 'Role'), dateColumn('date', 'Profile created')],
      pending.map((row) => ({ employee: companyUserDisplayName(row), role: row.roleName || unavailable, date: itemDate(row, ['dateCreated']) })))] : []),
    ...(detail && working ? [section('Open onboarding checklist steps', [column('employee', 'Employee'), column('item', 'Requirement'),
      column('status', 'Status')], openSteps)] : []),
    coverage([
      ['Workforce', 'Current active company memberships. Company profiles record employee or contractor, not full-time, part-time, office, or field classification.'],
      ['Hiring and departures', 'Membership creation and status do not establish effective hire or departure dates. Positions and interviews require a recruiting register.'],
      ['Files, training and performance', 'Checklist progress is reportable. Complete employee files, company-wide training and unresolved performance issues require separate status records.'],
      ['Management follow-up', 'Recruitment decisions, corrective actions, due dates and ownership support require manager input.'],
    ]),
  ];
};

const openInvoiceRows = (scope, sources) => scoped(scope, sources.salesInvoices)?.filter((row) => invoiceIssued(row)
  && invoiceBalanceCents(row) > 0 && !['paid', 'uncollectible', 'writtenoff'].includes(reportStatusKey(row.status)));
const isOverdue = (invoice, today) => {
  const due = itemDate(invoice, ['dueDate']);
  return due ? new Date(due.getFullYear(), due.getMonth(), due.getDate()) < today
    : ['overdue', 'pastdue'].includes(reportStatusKey(invoice.status));
};
const invoiceDate = (row) => itemDate(row, ['invoiceDate', 'issuedAt', 'sentAt']);
const invoiceType = (row) => reportStatusKey(row.invoiceType || row.type);
const invoiceDetail = (title, invoices, scope) => section(title, [
  column('invoice', 'Invoice'), column('customer', 'Customer'), dateColumn('due', 'Due date'),
  column('status', 'Status'), moneyColumn('balance', 'Balance'),
], invoices.map((row) => ({
  invoice: row.invoiceNumber || row.internalId || 'Invoice', customer: customerLabel(row, scope),
  due: itemDate(row, ['dueDate']), status: row.status || unavailable, balance: invoiceBalanceCents(row), currency: currencyOf(row),
})));

const finance = (options, sources, period, detail) => {
  const scope = managementCustomerScope(options, sources);
  const jobCustomerById = new Map((sources.jobs || []).map((job) => [job.id, customerReference(job)]));
  const linkedJobCustomer = (row) => jobCustomerById.get(jobReference(row));
  const open = openInvoiceRows(scope, sources);
  const issued = scoped(scope, sources.salesInvoices, linkedJobCustomer)?.filter(invoiceIssued);
  const purchases = scoped(scope, sources.purchases, linkedJobCustomer)?.filter((row) => !isRemoved(row));
  const payroll = scoped(scope, sources.payrollLines, linkedJobCustomer)?.filter((row) => !isPayrollLineVoided(row));
  const revenue = (test) => periodAmount(test ? issued?.filter(test) : issued, invoiceDate, pretaxInvoiceAmount, period);
  const payrollAmounts = periodAmount(payroll, (row) => itemDate(row, ['completedDate', 'workDate', 'serviceDate']), payrollLineCents, period);
  const missingIssueDates = issued?.some((row) => !invoiceDate(row));
  return [
    snapshots('Balance sheet', [['Cash balance'], ['Accounts receivable', currencyTotal(open, invoiceBalanceCents)],
      ['Outstanding balances, all visible accounts', currencyTotal(open, invoiceBalanceCents)],
      ['Accounts payable'], ['Working capital'], ['Current ratio']]),
    values('Income statement and recorded costs', [column('month', 'Selected period'), column('ytd', 'YTD'), column('budget', 'Budget'), column('diff', '% Diff')], [
      ['Issued revenue before tax', ...revenue()],
      ['Recurring service invoices', ...revenue((row) => invoiceType(row) === 'subscription')],
      ['One-time sales invoices', ...revenue((row) => invoiceType(row) === 'onetime')],
      ['Miscellaneous revenue'], ['Cost of goods sold'], ['Recorded earned labor', ...payrollAmounts],
      ['Recorded purchases', ...periodAmount(purchases, (row) => itemDate(row, ['date', 'createdAt', 'dateCreated']), actualPurchaseCost, period)],
      ['Gross profit'], ['Gross profit margin'], ['Operating expenses'], ['Net income'], ['Payroll expenses'], ['Profit'],
    ]),
    ...(detail && open ? [invoiceDetail('Billing and collection exceptions', open.filter((row) => isOverdue(row, period.today)), scope)] : []),
    coverage([
      ['Receivables', 'Current open issued invoices, grouped by currency. Historical balances do not have month-end snapshots.'],
      ['Revenue', 'Uses invoice issue dates and issued amounts before tax, refunds and credits. Invoice types support recurring and one-time totals.' +
        (missingIssueDates ? ' Issued invoices with no saved date are excluded from period totals.' : '')],
      ['Labor and purchases', 'Recorded payroll and purchase amounts are operational data. Material consumption, payroll expense classification and COGS require the ledger.'],
      ['Balance sheet, P&L and budget', 'Cash, payables, working capital, current ratio, actual profit, operating expenses, miscellaneous posting categories, budgets and variances require reconciled accounting data.'],
      ['Management follow-up', 'Collection actions, corrective priorities and ownership decisions require manager input.'],
    ]),
  ];
};

const ongoingStop = (row, today) => {
  const starts = itemDate(row, ['startDate']);
  const ends = itemDate(row, ['endDate']);
  const day = dateInputValue(today);
  return row.active !== false && row.isActive !== false && !['inactive', 'archived', 'canceled', 'cancelled', 'ended'].includes(reportStatusKey(row.status))
    && Boolean(starts && dateInputValue(starts) <= day) && (row.noEndDate === true || !ends || dateInputValue(ends) >= day);
};
const openJob = (row) => !isCanceledJob(row)
  && ['estimatepending', 'unscheduled', 'scheduled', 'inprogress', 'waitingforparts'].includes(reportStatusKey(row.operationStatus || row.status))
  && !['rejected', 'expired', 'comped', 'customerresolved'].includes(reportStatusKey(row.billingStatus));
const splitJobs = (jobs, recurringStops) => {
  if (!jobs || !recurringStops) return [null, null];
  const recurringCustomers = new Set(recurringStops.map(customerReference).filter(Boolean));
  return [jobs.filter((job) => recurringCustomers.has(job.customerId)),
    jobs.filter((job) => job.customerId && !recurringCustomers.has(job.customerId))];
};

const operations = (options, sources, period, detail) => {
  const scope = managementCustomerScope(options, sources);
  const stops = scoped(scope, sources.recurringServiceStops)?.filter((row) => ongoingStop(row, period.today));
  const stopIds = new Set((stops || []).map((row) => row.id));
  const planned = stops && sources.plannedRoutes?.filter((route) => route.isValid !== false
    && getPlannedRouteRssIds(route).some((id) => stopIds.has(id)));
  const techId = (row) => recordId(row.techId || row.technicianId);
  const workers = stops && groupRecords(stops, (row) => techId(row) || 'unassigned');
  const routeDetail = workers && [...workers].map(([id, rows]) => {
    const named = rows.find((row) => row.tech || row.techName);
    return { technician: named?.tech || named?.techName || (id === 'unassigned' ? 'Unassigned' : 'Technician name unavailable'),
      stops: rows.length };
  });
  const jobs = scoped(scope, sources.jobs)?.filter(openJob);
  const [recurring, oneOff] = splitJobs(jobs, stops);
  const inQueue = (records) => scoped(scope, records, (row) => recordId(row.linkedCompanyCustomerId || row.companyCustomerId))
    ?.filter((row) => isOpenRepairRequestStatus(row.status));
  const internal = inQueue(sources.repairRequests);
  const homeowner = inQueue(sources.homeownerRepairRequests);
  const repairs = internal && homeowner ? [...internal, ...homeowner] : null;
  return [
    snapshots('Operations', [
      ['Active service routes', countIfAvailable(planned)], ['Active technicians', workers && [...workers.keys()].filter((id) => id !== 'unassigned').length],
      ['Available route capacity (accounts)'], ['Outstanding customer audits (YTD)'], ['Customer audit list count'],
      ['Outstanding salt checks'], ['Outstanding CYA checks'], ['Outstanding filter cleans'],
      ['Open jobs, recurring customers', countIfAvailable(recurring)], ['Open jobs, one-off customers', countIfAvailable(oneOff)],
      ['Open repair requests', countIfAvailable(repairs)], ['Unresolved customer complaints'],
      ['At-risk customer accounts'], ['Recurring field problems'],
    ]),
    ...(detail && routeDetail ? [section('Recurring route assignments', [column('technician', 'Technician'), column('stops', 'Active stop assignments')], routeDetail)] : []),
    ...(detail && repairs ? [section('Unresolved repair requests', [column('customer', 'Customer'), column('issue', 'Issue'),
      dateColumn('date', 'Received')], repairs.map((row) => ({ customer: customerLabel(row, scope), issue: row.description || row.title || 'Repair request',
      date: itemDate(row, ['createdAt', 'dateCreated', 'date']) })))] : []),
    coverage([
      ['Routes and technicians', 'Current valid route templates with visible active recurring stops. The technician count uses recurring assignments, and stop counts are assignment counts.'],
      ['Open jobs and repairs', 'Open work orders use current statuses. One-off customers are visible customers without an active recurring stop. Repair requests use the current unresolved queue.'],
      ['Limits and audits', 'Route capacity, full/partial route classifications and full customer audit completion require their own tracked limits or audit records.'],
      ['Service backlogs', 'Salt and CYA readings and filter-clean activity are recorded separately. A standard schedule with required due dates and coverage is needed for complete outstanding counts.'],
      ['Management and field notes', 'Complaints, discretionary at-risk accounts, repeated field issues, training, supplies and priorities require manager input or a dedicated register.'],
    ]),
  ];
};

const management = (_options, sources, period, detail) => {
  const actions = sources.actions?.filter((row) => ['team', 'specific'].includes(row.scope) && todoIsOpen(row));
  return [
    snapshots('Management', [
      ['Open management action items', countIfAvailable(actions)],
      ['Overdue action items', countIfAvailable(actions, (row) => todoDueState(row, period.today) === 'overdue')],
      ['Unresolved business risks'], ['Active improvement projects'], ['Outstanding ownership decisions'],
      ['Outstanding policy updates'], ['Incomplete SOPs'], ['Outstanding departmental reports'],
    ]),
    ...(detail && actions ? [section('Open team actions', [column('item', 'Issue or priority'), column('owner', 'Owner'),
      dateColumn('due', 'Due date'), column('status', 'Status')], actions.map((row) => ({
      item: row.title || 'Action item', owner: row.assignedToName || 'Unassigned', due: dateFromValue(row.dueAt), status: row.status || 'Open',
    })))] : []),
    coverage([
      ['Management action items', 'Current team and assigned to-do items are the available action list. Personal to-dos and historical open status are outside this report.'],
      ['Decisions, projects, risks, policies and SOPs', 'Dedicated registers or labeled workflows are needed for those counts and for departmental submission tracking.'],
      ['Department review', 'Key results, biggest win, root cause, next priorities and ownership support require manager input.'],
    ]),
  ];
};

const acquisitions = () => [
  snapshots('Acquisition pipeline and results', [
    ['Potential acquisition targets'], ['Targets contacted'], ['Active acquisition discussions'], ['Opportunities under evaluation'],
    ['Offers submitted'], ['Acquisitions in due diligence'], ['Customers acquired (YTD)'], ['Cost of acquisitions (YTD)'],
    ['Acquisition cost per service account (YTD)'], ['Acquired monthly recurring revenue (YTD)'],
    ['Acquired monthly recurring revenue per service account (YTD)'], ['Lost acquired accounts'], ['Pools to be acquired in the next 30 days'],
  ]),
  coverage([
    ['Acquisition pipeline and supporting detail', 'No acquisition register links targets, stage dates, offers, due diligence, expected pools, milestones, owners or next actions.'],
    ['Acquired accounts and economics', 'No deal-to-account link captures purchase price, opening accounts and rates, or tracks subsequent account losses. Cost per account and recurring revenue cannot be derived.'],
    ['Integration and decisions', 'Due diligence, corrective actions and ownership support require manual reporting.'],
  ]),
];

const sales = (options, sources, period) => {
  const scope = managementCustomerScope(options, sources);
  const agreements = scoped(scope, sources.serviceAgreements);
  const rates = agreements && salesAgreementRates(agreements, period.now);
  const changes = rates?.changes;
  const periodTotal = (predicate, amount) => periodAmount(changes?.filter(predicate), (row) => row.date, amount, period);
  return [
    values('Open recurring proposals', [['current', 'Current']], [
      ['Potential monthly revenue', currencyTotal(rates?.potential, (row) => row.cents)],
    ]),
    activity('Monthly rate movement', [
      ['Monthly rate gained', ...periodTotal((row) => row.cents > 0, (row) => row.cents)],
      ['Monthly rate lost', ...periodTotal((row) => row.cents < 0, (row) => -row.cents)],
      ['Net monthly rate', ...periodTotal(() => true, (row) => row.cents)],
    ]),
  ];
};

const billingReadyJobs = (options, sources, period) => {
  if (!sources.jobs || !sources.salesInvoices) return null;
  const jobs = sources.jobs.filter((job) => !['comped', 'customerresolved', 'expired', 'rejected', 'canceled', 'cancelled']
    .includes(reportStatusKey(job.billingStatus)));
  const jobsReport = buildUnbilledWorkReport({ ...options, mode: 'detail',
    dateRange: { start: '1900-01-01', end: dateInputValue(period.today) } }, { jobs, customers: sources.customers, salesInvoices: sources.salesInvoices });
  // The office amount uses completed jobs only. Parts can overlap those charges.
  return jobsReport.groups.find((group) => group.name === 'Completed jobs')?.rows.filter((row) => !row.date || row.date <= period.now) || [];
};

const office = (options, sources, period, detail) => {
  const scope = managementCustomerScope(options, sources);
  const open = openInvoiceRows(scope, sources);
  const overdue = open?.filter((row) => isOverdue(row, period.today));
  const openById = new Map((open || []).map((row) => [row.id, row]));
  const payments = scoped(scope, sources.payments, (row) => customerReference(openById.get(recordId(row.invoiceId)) || {}));
  const failed = payments && new Set(payments.filter((row) => reportStatusKey(row.status) === 'failed'
    && openById.has(recordId(row.invoiceId))).map((row) => recordId(row.invoiceId)));
  const jobs = billingReadyJobs(options, sources, period);
  return [
    snapshots('Office administration', [
      ['Outstanding balances, all visible accounts', currencyTotal(open, invoiceBalanceCents)],
      ['Overdue balances, all visible accounts', currencyTotal(overdue, invoiceBalanceCents)],
      ['Overdue balances, approved exclusions'],
      ['Completed jobs ready to bill but unbilled', currencyTotal(jobs, (row) => row.amountCents)],
      ['Open invoices with a failed payment', failed?.size],
      ['Audited in last 30 days / route sheet count'],
      ['Total active customers', sources.customers && scopedCustomers(scope).filter(isActiveCustomer).length],
      ['Full customer audits completed'],
    ]),
    ...(detail && overdue ? [invoiceDetail('Overdue invoices', overdue, scope)] : []),
    ...(detail && jobs ? [section('Completed jobs awaiting billing',
      [column('item', 'Job'), column('customer', 'Customer'), dateColumn('date', 'Ready since'), moneyColumn('amountCents', 'Amount')], jobs)] : []),
    coverage([
      ['Balances and failed payments', 'Current issued invoice balances separate currencies. Failed payment count means distinct invoices with an unpaid balance and a recorded failed attempt.'],
      ['Unbilled work', 'Current completed jobs still awaiting billing. Amounts are saved job/invoice values. Standalone parts are available separately in Unbilled Work & Parts.'],
      ['Approved exclusions and audits', 'A record of approved exclusions and a full audit completion date are required. Service visits and route assignments cannot certify an audit.'],
    ]),
  ];
};

const departments = {
  departmentHr: hr, departmentFinance: finance, departmentOperations: operations, departmentManagement: management,
  departmentAcquisitions: acquisitions, departmentSales: sales, departmentOffice: office,
};

export const buildDepartmentReport = (options, sources) => {
  const department = reportCatalog.find((entry) => entry.value === options.reportType);
  const period = selection(options);
  const summarySections = departments[department.value](options, sources, period, options.mode === 'detail');
  return {
    title: department.label, departmentNumber: department.departmentNumber,
    groups: [], columns: [], stats: [], summarySections,
    warnings: department.value === 'departmentSales' ? [
      `Open proposals as of ${textDate(period.today)} use recorded recurring prices. Rate movement uses dated, priced service agreements and linked renewal changes.`,
    ] : [
      'Current columns use records available on the report date. Opening and closing snapshots are unavailable where history is missing.',
      `Current figures as of ${textDate(period.today)}. A dash means information was unavailable or does not apply.`,
    ],
  };
};
