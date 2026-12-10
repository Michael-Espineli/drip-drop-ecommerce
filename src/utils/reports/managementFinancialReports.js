import { cashActivity } from '../sales/cashActivity';
import { invoiceBalanceCents } from '../sales/financialMetrics';
import { cents, dateFromValue, itemDate, numberMetric, payrollLineCents, isPayrollLineVoided, reportStatusKey } from './reportEngine';
import { customerReference, jobCompletionDate, jobIsFinished, jobReference, managementCustomerScope, recordId, reportCalendar } from './managementReportSources';
import { customerName, dateColumn, elapsedDays, groupRecords, moneyColumn, moneyInCurrency, recordLink, reportTable, sumOf, textDate } from './managementReportTable';

export const invoiceIssued = (invoice) => Boolean(invoice && !['draft', 'void', 'voided', 'canceled', 'cancelled', 'deleted']
  .includes(reportStatusKey(invoice.status)) && (invoice.issuedAt || invoice.sentAt || [
    'open', 'issued', 'sent', 'paid', 'overdue', 'pastdue', 'partiallypaid', 'partiallyrefunded', 'refunded',
    'paymentreview', 'uncollectible', 'writtenoff',
  ].includes(reportStatusKey(invoice.status))));

export const currencyOf = (row) => String(row.currency || 'usd').trim().toUpperCase();
const namedJob = (job) => job.internalId || job.name || job.title || 'Open job';

export const savedAmount = (...values) => {
  const amount = values.find((value) => value != null && value !== '' && Number.isFinite(Number(value)));
  return amount == null ? null : cents(amount);
};

const itemAmount = (row) => {
  const price = row.approvedPricingSnapshot || row;
  const quantity = Number(price.quantity ?? price.quantityString ?? 1);
  const unit = savedAmount(price.plannedUnitPriceCents, price.unitPriceCents, price.customerUnitPriceCents,
    price.approvedUnitAmountCents, price.unitAmountCents, price.jobBillingRate, price.billingRate, price.customerPriceCents, price.price);
  return savedAmount(price.plannedTotalPriceCents, price.totalPriceCents, price.amountCents, price.approvedTotalCents, price.totalAmountCents,
    unit == null || !Number.isFinite(quantity) ? null : unit * quantity);
};

export const isRemoved = (row) => row.returned === true || row.personalPurchase === true || row.assignmentStatus === 'personal'
  || ['returned', 'personal', 'canceled', 'cancelled', 'rejected'].includes(reportStatusKey(row.status || row.assignmentStatus));

const partLinkId = (row) => recordId(row.shoppingListItemId || row.shoppingItemId || row.sourceShoppingListItemId
  || row.installedShoppingListItemId || row.metadata?.shoppingListItemId);
const partApprovalId = (row) => recordId(row.partApprovalRequestId || row.partApprovalId || row.customerPartApprovalId
  || row.approvalId || row.metadata?.partApprovalRequestId);

const externalBilling = (row) => Boolean(row.manuallyInvoiced || row.externalInvoiceId || row.externalInvoiceReference
  || row.externalBilling || row.offlineBilling || row.offlineBillingStatus || row.cashPaymentRecorded);

const installed = (row) => Boolean(row.installedAt) || reportStatusKey(row.fulfillmentStatus || row.status) === 'installed';
const jobBillable = (row) => Boolean(row.jobBillable ?? row.billable);
const invoiceIdOf = (row) => recordId(row.invoiceId || row.salesInvoiceId);
const shoppingRows = (sources) => [...new Map([...(sources.legacyShoppingItems || []), ...(sources.shoppingItems || [])]
  .map((row) => [row.id, row])).values()];

const issuedInvoicesByJob = (invoices) => groupRecords(invoices.filter((invoice) => (
  invoiceIssued(invoice) && reportStatusKey(invoice.billingScope) !== 'approvedpart'
)), jobReference);

export const buildUnbilledWorkReport = (options, sources) => {
  const { today, inPeriod } = reportCalendar(options);
  const { filter, customersById } = managementCustomerScope(options, sources);
  const jobs = filter(sources.jobs);
  const byJob = new Map(jobs.map((row) => [row.id, row]));
  const items = filter(shoppingRows(sources), (row) => byJob.get(jobReference(row))?.customerId);
  const byItem = new Map(items.map((row) => [row.id, row]));
  const approvals = filter(sources.partApprovals, (row) => byItem.get(partLinkId(row))?.customerId);
  const byApproval = new Map(approvals.map((row) => [row.id, row]));
  const charges = filter(sources.recurringCharges, (row) => byItem.get(partLinkId(row))?.customerId
    || byApproval.get(partApprovalId(row))?.customerId);
  const invoices = filter(sources.salesInvoices, (row) => byJob.get(jobReference(row))?.customerId);
  const byInvoice = new Map(invoices.map((invoice) => [invoice.id, invoice]));
  const jobInvoices = issuedInvoicesByJob(invoices);
  const issuedItems = new Set();
  const issuedApprovals = new Set();
  const issuedCharges = new Set();
  for (const invoice of invoices.filter(invoiceIssued)) {
    if (partLinkId(invoice)) issuedItems.add(partLinkId(invoice));
    if (partApprovalId(invoice)) issuedApprovals.add(partApprovalId(invoice));
    for (const line of invoice.lineItems || []) {
      if (partLinkId(line)) issuedItems.add(partLinkId(line));
      if (partApprovalId(line)) issuedApprovals.add(partApprovalId(line));
      const chargeId = recordId(line.recurringPartChargeId || line.metadata?.recurringPartChargeId);
      if (chargeId) issuedCharges.add(chargeId);
    }
  }
  const isBilled = (row) => externalBilling(row) || invoiceIssued(byInvoice.get(invoiceIdOf(row)))
    || (!invoiceIdOf(row) && (row.invoiced === true || ['invoiced', 'paid'].includes(reportStatusKey(row.billingStatus || row.jobBillingStatus))));
  const waitingJobs = jobs.filter((job) => jobIsFinished(job) && !isBilled(job) && !jobInvoices.has(job.id));
  const chargedItems = new Set(charges.map(partLinkId).filter(Boolean));
  const chargedApprovals = new Set(charges.map(partApprovalId).filter(Boolean));
  const approvalByItem = new Map(approvals.filter((row) => partLinkId(row)).map((row) => [partLinkId(row), row]));
  const rows = [];
  let missingDates = 0;
  const add = (source, type, date, item, amountCents, status, href) => {
    if (!date) missingDates += 1;
    if (date && !inPeriod(date)) return;
    rows.push({
      id: `${type}:${source.id}`, type, date, item, amountCents, status, href, linkColumn: 'item',
      customer: customerName(source, customersById), waiting: elapsedDays(date, today),
      currency: currencyOf(source),
    });
  };
  for (const job of waitingJobs) {
    const invoice = byInvoice.get(invoiceIdOf(job));
    add(job, 'Completed jobs', jobCompletionDate(job), namedJob(job),
      savedAmount(invoice?.totalAmountCents, job.acceptedEstimateTotalCents, job.estimateTotalCents, job.rate),
      reportStatusKey(invoice?.status) === 'draft' ? 'Draft invoice' : 'Awaiting invoice', recordLink('jobs/detail', job.id));
  }
  for (const item of items) {
    const approval = byApproval.get(partApprovalId(item)) || approvalByItem.get(item.id);
    const billable = approval && reportStatusKey(approval.status || approval.approvalStatus) === 'approved';
    if (isRemoved(item) || item.materialUsageOnly || (!installed(item) && !installed(approval || {}))
      || (!jobBillable(item) && !billable && item.autoInvoiceOnInstall !== true) || isBilled(item) || (approval && isBilled(approval))
      || chargedItems.has(item.id) || issuedItems.has(item.id)
      || (approval && (chargedApprovals.has(approval.id) || issuedApprovals.has(approval.id)))) continue;
    add(item, 'Installed billable parts', itemDate(item, ['installedAt']) || itemDate(approval || {}, ['installedAt']),
      item.name || item.itemName || approval?.itemName || 'Open part', (approval && itemAmount(approval)) ?? itemAmount(item),
      'Awaiting invoice', recordLink('shopping-list/detail', item.id));
  }
  for (const approval of approvals) {
    if (reportStatusKey(approval.status || approval.approvalStatus) !== 'approved' || !installed(approval)
      || isRemoved(approval) || isBilled(approval) || issuedApprovals.has(approval.id) || chargedApprovals.has(approval.id)
      || chargedItems.has(partLinkId(approval)) || issuedItems.has(partLinkId(approval)) || byItem.has(partLinkId(approval))) continue;
    add(approval, 'Installed billable parts', itemDate(approval, ['installedAt']), approval.itemName || approval.name || 'Approved part',
      itemAmount(approval), 'Awaiting invoice', '/company/part-approvals');
  }
  for (const charge of charges) {
    const status = reportStatusKey(charge.status);
    if (!['pending', 'attaching', 'attached', 'needsreview'].includes(status) || isBilled(charge) || issuedCharges.has(charge.id)) continue;
    const item = byItem.get(partLinkId(charge));
    const label = status === 'needsreview' ? 'Needs review' : status === 'pending' ? 'Waiting for next bill' : 'Invoice pending';
    add(charge, 'Recurring part charges', itemDate(charge, ['readyAt', 'createdAt']), charge.name || 'Approved part',
      savedAmount(charge.amountCents), label, item ? recordLink('shopping-list/detail', item.id) : '/company/part-approvals');
  }
  rows.sort((a, b) => (b.waiting ?? -1) - (a.waiting ?? -1));
  const summary = [...groupRecords(rows, (row) => JSON.stringify([row.type, row.currency])).values()].map((items) => ({
    type: items[0].type, currency: items[0].currency, count: items.length,
    amountCents: sumOf(items, 'amountCents'), unknown: items.filter((item) => item.amountCents == null).length,
  }));
  const warnings = ['Rows are currently unbilled. Job amounts and part amounts may cover the same scope, so they are totaled separately.'];
  if (missingDates) warnings.push(`${missingDates} unbilled records have no saved completion or installation date and appear regardless of the date range.`);
  return {
    title: 'Unbilled Work & Parts', warnings,
    stats: ['Completed jobs', 'Installed billable parts', 'Recurring part charges'].map((type) =>
      numberMetric(type, rows.filter((row) => row.type === type).length)),
    ...(options.mode === 'detail'
      ? reportTable(rows, [['item', 'Record'], ['customer', 'Customer'], dateColumn('date', 'Ready since'), ['waiting', 'Days waiting'],
        ['status', 'Status'], moneyColumn('amountCents', 'Amount')], (row) => row.type)
      : reportTable(summary, [['type', 'Type'], ['count', 'Records'], ['currency', 'Currency'],
        moneyColumn('amountCents', 'Known amount'), ['unknown', 'Unknown amount']], () => 'Unbilled totals')),
  };
};

export const actualPurchaseCost = (row) => {
  const quantity = Number(row.quantity ?? row.quantityString ?? 1);
  const unit = savedAmount(row.priceCents, row.price, row.unitCostCents);
  const subtotal = savedAmount(row.subtotalAmountCents, row.preTaxCents,
    unit == null || !Number.isFinite(quantity) ? null : unit * quantity);
  return savedAmount(row.totalAfterTaxCents, row.receiptLineTotalCents, row.totalAmountCents, row.totalAfterTax,
    row.costAfterTax, row.total, subtotal == null ? null : subtotal + (savedAmount(row.taxAmountCents, row.taxCents, row.tax) ?? 0));
};

export const pretaxInvoiceAmount = (invoice) => {
  const total = savedAmount(invoice.totalAmountCents, invoice.totalCents);
  return total == null ? savedAmount(invoice.subtotalAmountCents)
    : total - (savedAmount(invoice.taxAmountCents) ?? 0);
};

export const buildJobBudgetReport = (options, sources) => {
  const { inPeriod } = reportCalendar(options);
  const { filter, customersById } = managementCustomerScope(options, sources);
  const jobs = filter(sources.jobs);
  const byJob = new Map(jobs.map((row) => [row.id, row]));
  const jobCustomer = (row) => byJob.get(jobReference(row))?.customerId;
  const allShopping = filter(shoppingRows(sources), jobCustomer);
  const shopping = allShopping.filter((row) => installed(row) && !isRemoved(row));
  const shoppingJobById = new Map(allShopping.map((row) => [row.id, jobReference(row)]));
  const referencedPurchaseJobs = new Map(jobs.flatMap((job) => (job.purchasedItemsIds || []).map((id) => [recordId(id), job.id])));
  const purchases = filter((sources.purchases || []).map((row) => ({
    ...row, jobId: jobReference(row) || shoppingJobById.get(partLinkId(row)) || referencedPurchaseJobs.get(row.id),
  })), jobCustomer).filter((row) => !isRemoved(row));
  const payroll = filter(sources.payrollLines, jobCustomer).filter((row) => !isPayrollLineVoided(row));
  const byInvoice = new Map(filter(sources.salesInvoices, jobCustomer).map((invoice) => [invoice.id, invoice]));
  const invoiceByJob = issuedInvoicesByJob([...byInvoice.values()]);
  const purchasesByJob = groupRecords(purchases, jobReference);
  const payrollByJob = groupRecords(payroll, jobReference);
  const shoppingByJob = groupRecords(shopping, jobReference);
  const finishedJobs = jobs.filter(jobIsFinished);
  const rows = finishedJobs.flatMap((job) => {
    const completed = jobCompletionDate(job);
    if (!inPeriod(completed)) return [];
    const plan = sources.jobPlans?.[job.id];
    const jobPurchases = purchasesByJob.get(job.id) || [];
    const jobPayroll = payrollByJob.get(job.id) || [];
    const jobItems = shoppingByJob.get(job.id) || [];
    const actualLabor = jobPayroll.reduce((total, line) => total + payrollLineCents(line), 0);
    const actualMaterials = jobPurchases.reduce((total, row) => total + (actualPurchaseCost(row) ?? 0), 0);
    const budgetLabor = savedAmount(plan?.costSummary?.plannedLaborCostCents, plan?.plannedLaborCostCents, plan?.laborCostCents,
      job.plannedLaborCostCents, job.laborCostCents, job.laborCost);
    const budgetMaterials = savedAmount(plan?.costSummary?.plannedMaterialCostCents, plan?.materialCostCents,
      plan?.plannedMaterialCostCents, job.plannedMaterialCostCents);
    const matchedItems = new Set(jobPurchases.map(partLinkId).filter(Boolean));
    const matchedPurchases = new Set(jobPurchases.map((row) => row.id));
    const unmatched = jobItems.filter((row) => !matchedItems.has(row.id)
      && !matchedPurchases.has(recordId(row.purchasedItemId || row.purchasedItem || row.linkedPurchasedItemId))).length;
    const linkedInvoice = byInvoice.get(recordId(job.salesInvoiceId || job.invoiceId));
    const invoices = new Set(invoiceByJob.get(job.id) || []);
    if (invoiceIssued(linkedInvoice) && reportStatusKey(linkedInvoice.billingScope) !== 'approvedpart') invoices.add(linkedInvoice);
    const invoiceAmounts = [...invoices].map(pretaxInvoiceAmount);
    const currencies = new Set([...invoices].map(currencyOf));
    const budgetRevenue = savedAmount(plan?.subtotalAmountCents, job.acceptedEstimateSubtotalCents, job.estimateSubtotalCents,
      plan?.totalAmountCents, job.acceptedEstimateTotalCents, job.estimateTotalCents, job.rate);
    const actualRevenue = currencies.size === 1 && invoiceAmounts.every((amount) => amount != null)
      ? invoiceAmounts.reduce((total, amount) => total + amount, 0) : null;
    const notes = [];
    if (budgetLabor == null || budgetMaterials == null) notes.push('Missing budget');
    if (unmatched) notes.push(`${unmatched} ${unmatched === 1 ? 'material line needs' : 'material lines need'} receipt matching`);
    if (jobPurchases.some((row) => actualPurchaseCost(row) == null)) notes.push('Missing purchase amounts');
    if (jobPayroll.some((row) => reportStatusKey(row.calculationStatus) === 'needsreview')) notes.push('Payroll needs review');
    if (!jobPayroll.length && budgetLabor > 0) notes.push('No payroll recorded');
    if (!jobPurchases.length && budgetMaterials > 0) notes.push('No purchases recorded');
    if (currencies.size > 1) notes.push('Issued invoices use different currencies');
    else if (actualRevenue == null) notes.push('No issued invoice value');
    const budgetMargin = budgetRevenue == null || budgetLabor == null || budgetMaterials == null ? null : budgetRevenue - budgetLabor - budgetMaterials;
    const recordedMargin = actualRevenue == null ? null : actualRevenue - actualLabor - actualMaterials;
    return [{
      id: job.id, href: recordLink('jobs/detail', job.id), linkColumn: 'job', job: namedJob(job),
      customer: customerName(job, customersById), completed, currency: currencies.size === 1 ? [...currencies][0] : currencyOf(job),
      budgetLabor, budgetMaterials, actualLabor, actualMaterials, budgetMargin, recordedMargin,
      marginVariance: budgetMargin == null || recordedMargin == null ? null : recordedMargin - budgetMargin,
      review: notes.join(', ') || '—', needsReview: notes.length ? 1 : 0,
    }];
  }).sort((a, b) => b.completed - a.completed);
  const summary = [...groupRecords(rows, (row) => row.currency)].map(([currency, items]) => ({
    currency, jobs: items.length, needsReview: sumOf(items, 'needsReview'),
    budgetComparable: items.filter((row) => row.marginVariance != null).length,
    budgetLabor: items.some((row) => row.budgetLabor != null) ? sumOf(items, 'budgetLabor') : null,
    budgetMaterials: items.some((row) => row.budgetMaterials != null) ? sumOf(items, 'budgetMaterials') : null,
    actualLabor: sumOf(items, 'actualLabor'), actualMaterials: sumOf(items, 'actualMaterials'),
    marginVariance: items.some((row) => row.marginVariance != null) ? sumOf(items, 'marginVariance') : null,
  }));
  const warnings = ['Jobs are selected by completion date. Linked payroll and purchases include costs recorded after job completion. Margin uses issued invoice value before credits and refunds.'];
  const undated = finishedJobs.filter((job) => !jobCompletionDate(job)).length;
  if (undated) warnings.push(`${undated} finished jobs have no recorded completion date and are excluded.`);
  return {
    title: 'Job Budget vs. Actual', warnings,
    stats: [numberMetric('Completed jobs', rows.length), numberMetric('Jobs needing review', sumOf(rows, 'needsReview'))],
    ...(options.mode === 'detail'
      ? reportTable(rows, [['job', 'Job'], ['customer', 'Customer'], dateColumn('completed', 'Completed'),
        moneyColumn('budgetLabor', 'Planned labor'), moneyColumn('actualLabor', 'Earned payroll'),
        moneyColumn('budgetMaterials', 'Planned materials'), moneyColumn('actualMaterials', 'Recorded materials'),
        moneyColumn('budgetMargin', 'Planned margin'), moneyColumn('recordedMargin', 'Recorded margin'),
        moneyColumn('marginVariance', 'Margin variance'), ['review', 'Review']], () => 'Completed jobs')
      : reportTable(summary, [['currency', 'Currency'], ['jobs', 'Jobs'], ['needsReview', 'Needs review'],
        moneyColumn('budgetLabor', 'Known planned labor'), moneyColumn('actualLabor', 'Earned payroll'),
        moneyColumn('budgetMaterials', 'Known planned materials'), moneyColumn('actualMaterials', 'Recorded materials'),
        ['budgetComparable', 'Jobs with both margins'], moneyColumn('marginVariance', 'Margin variance')], () => 'Completed job totals')),
  };
};

const cashLabel = { receipt: 'Receipt', refund: 'Refund', dispute: 'Dispute', bankReturn: 'Bank return', reversePayment: 'Reversal' };
const pastDueBucket = (days) => days == null ? 'No due date' : days === 0 ? 'Current' : days <= 30 ? '1–30 days' : days <= 60 ? '31–60 days' : '61+ days';

export const buildCashCollectionsReport = (options, sources) => {
  const { start, end, now, today } = reportCalendar(options);
  const { filter, customersById } = managementCustomerScope(options, sources);
  const invoiceById = new Map((sources.salesInvoices || []).map((row) => [row.id, row]));
  const visibleInvoices = filter(sources.salesInvoices);
  const visibleInvoiceById = new Map(visibleInvoices.map((row) => [row.id, row]));
  const paymentById = new Map((sources.payments || []).map((row) => [row.id, row]));
  const invoiceCustomer = (id) => customerReference(invoiceById.get(id) || {});
  const payments = filter(sources.payments, (row) => invoiceCustomer(row.invoiceId)).map((row) => ({
    ...row, receivedAt: itemDate(row, ['receivedAt', 'createdAt']),
  }));
  const adjustments = filter(sources.paymentAdjustments, (row) => {
    const payment = paymentById.get(row.paymentId) || {};
    return customerReference(payment) || invoiceCustomer(row.invoiceId || payment.invoiceId);
  }).map((row) => ({
    ...row, invoiceId: row.invoiceId || paymentById.get(row.paymentId)?.invoiceId,
    createdAt: dateFromValue(row.createdAt),
  }));
  const cash = cashActivity(payments, adjustments, start.getTime(), end.getTime());
  const movements = cash.rows.map((row) => {
    const invoice = visibleInvoiceById.get(row.invoiceId);
    return {
      ...row, currency: currencyOf(row), date: dateFromValue(row.date), kind: cashLabel[row.kind] || 'Adjustment',
      customer: customerName(row, customersById), invoice: invoice?.invoiceNumber || invoice?.internalId || (invoice ? 'Open invoice' : '—'),
      href: recordLink('sales/invoices', invoice?.id), linkColumn: 'invoice',
    };
  }).sort((a, b) => b.date - a.date);
  const open = visibleInvoices.filter((invoice) => invoiceIssued(invoice) && invoiceBalanceCents(invoice) > 0
    && !['paid', 'uncollectible', 'writtenoff'].includes(reportStatusKey(invoice.status))).map((invoice) => {
    const due = dateFromValue(invoice.dueDate);
    const days = due ? elapsedDays(due, today) ?? 0 : null;
    return {
      id: invoice.id, invoice: invoice.invoiceNumber || invoice.internalId || 'Open invoice', due, days,
      href: recordLink('sales/invoices', invoice.id), linkColumn: 'invoice', age: pastDueBucket(days),
      customer: customerName(invoice, customersById), currency: currencyOf(invoice), balanceCents: invoiceBalanceCents(invoice),
    };
  }).sort((a, b) => (b.days ?? -1) - (a.days ?? -1));
  const aging = [...groupRecords(open, (row) => JSON.stringify([row.currency, row.age])).values()].map((rows) => ({
    currency: rows[0].currency, age: rows[0].age, count: rows.length, balanceCents: sumOf(rows, 'balanceCents'),
  }));
  const cashTotals = Object.entries(cash.byCurrency).map(([currency, row]) => ({ ...row, currency: currencyOf({ currency }) }));
  const details = options.mode === 'detail';
  const agingTable = reportTable(details ? open : aging, details
    ? [['invoice', 'Invoice'], ['customer', 'Customer'], dateColumn('due', 'Due date'), ['age', 'Age'], ['currency', 'Currency'], moneyColumn('balanceCents', 'Open balance')]
    : [['currency', 'Currency'], ['age', 'Age'], ['count', 'Invoices'], moneyColumn('balanceCents', 'Open balance')], () => 'Open balances');
  const warnings = [`Open balances are a current snapshot as of ${textDate(now)}. Cash activity uses the selected dates and excludes payout fees and transfers.`];
  if (cash.missing.length) warnings.push(`${cash.missing.length} payment or adjustment records are missing cash movement evidence.`);
  if (cash.estimatedDates) warnings.push(`${cash.estimatedDates} refunds use the adjustment record date because no processor movement date was saved.`);
  return {
    title: 'Cash Collected & Open Balances', warnings,
    emptyMessage: 'No cash activity in the selected dates.',
    stats: [numberMetric('Open invoices', open.length),
      ...cashTotals.map((row) => ({ label: `Net cash ${row.currency}`, value: moneyInCurrency(row.netCents, row.currency) }))],
    summarySections: [{ title: agingTable.groups[0]?.name || 'Open balances', columns: agingTable.columns, rows: details ? open : aging }],
    ...(details
      ? reportTable(movements, [dateColumn('date', 'Date'), ['customer', 'Customer'], ['invoice', 'Invoice'],
        ['kind', 'Cash movement'], ['currency', 'Currency'], moneyColumn('amountCents', 'Amount')], () => 'Cash activity')
      : reportTable(cashTotals, [['currency', 'Currency'], moneyColumn('receiptsCents', 'Posted receipts'),
        moneyColumn('refundsAndReversalsCents', 'Refunds and reversals'), moneyColumn('netCents', 'Net cash')], () => 'Cash totals')),
  };
};
