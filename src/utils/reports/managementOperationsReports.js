import { startOfWeek } from 'date-fns';
import { agreementServiceLocationIds, dateFromValue, itemDate, numberMetric, reportStatusKey, companyUserLookupValues, companyUserDisplayName } from './reportEngine';
import { customerReference, equipmentIsActive, jobReference, managementCustomerScope, recordId, reportCalendar } from './managementReportSources';
import { averageDays, customerName, dateColumn, elapsedDays, groupRecords, recordLink, reportTable, sumOf, textDate } from './managementReportTable';
import { equipmentLabelFromRecord, getRecordEquipmentIds } from '../jobEquipmentScope';
import { isOpenWorkOffer } from '../workOffers';

const completed = (row) => row.completed === true || row.isFinished === true
  || ['finished', 'completed', 'complete'].includes(reportStatusKey(row.operationStatus || row.status))
  || Boolean(itemDate(row, ['completedAt', 'finishedAt', 'endTime']));

const stopDate = (stop) => itemDate(stop, ['serviceDate', 'scheduledDate', 'date']);
const stopCompletion = (stop) => itemDate(stop, ['completedAt', 'finishedAt', 'endTime']);

const listIds = (values) => (Array.isArray(values) ? values : []).map(recordId).filter(Boolean);

const visitStatus = (stop, scheduled, today) => {
  const status = reportStatusKey(stop.operationStatus || stop.status);
  if (['canceled', 'cancelled'].includes(status)) return 'Canceled';
  if (['skipped', 'skip'].includes(status) || stop.skipped === true) return 'Skipped';
  if (completed(stop)) return 'Completed';
  if (scheduled < today) return 'Overdue';
  return stop.startTime || ['started', 'inprogress'].includes(status) ? 'In progress' : 'Scheduled';
};

export const buildRouteCompletionReport = (options, sources) => {
  const { today, inPeriod } = reportCalendar(options);
  const { filter, customersById } = managementCustomerScope(options, sources);
  const routeByStop = new Map();
  for (const route of sources.activeRoutes || []) {
    const stopIds = [...listIds(route.serviceStopIds || route.serviceStopsIds || route.serviceStops),
      ...(route.order || []).map((entry) => recordId(entry.serviceStopId || entry.id))];
    stopIds.forEach((id) => routeByStop.set(id, route));
  }
  const routeById = new Map((sources.activeRoutes || []).map((route) => [route.id, route]));
  const plannedRouteById = new Map((sources.plannedRoutes || []).map((route) => [route.id, route]));
  const technicianById = new Map();
  for (const user of sources.users || []) {
    companyUserLookupValues(user).forEach((id) => technicianById.set(id, companyUserDisplayName(user)));
  }
  const offersByStop = new Map();
  for (const offer of sources.workOffers || []) {
    const open = isOpenWorkOffer(offer) && reportStatusKey(offer.status) !== 'draft';
    if (!open || (!offer.routeId && !offer.routeSource && !listIds(offer.routeServiceStopIds).length)) continue;
    const claimed = new Set((offer.claims || []).filter((claim) => ['accepted', 'scheduled', 'completed', 'finished'].includes(reportStatusKey(claim.status)))
      .flatMap((claim) => listIds(claim.stopIds)));
    const ids = listIds(offer.routeServiceStopIds || offer.routeSummary?.stopIds);
    const stopIds = new Set([...ids, ...listIds(offer.serviceStopIds), recordId(offer.serviceStopId), ...(offer.scopeSnapshot?.stops || []).map(recordId)]);
    for (const id of stopIds) {
      if (!id || claimed.has(id)) continue;
      if (!offersByStop.has(id)) offersByStop.set(id, new Set());
      offersByStop.get(id).add(offer.id);
    }
  }
  const visits = filter(sources.serviceStops).flatMap((stop) => {
    const scheduled = stopDate(stop);
    if (!inPeriod(scheduled)) return [];
    const route = routeById.get(recordId(stop.activeRouteId || stop.routeId)) || routeByStop.get(stop.id);
    const plannedRouteId = recordId(route?.recurringRouteId || route?.plannedRouteId || route?.routeTemplateId
      || route?.recurringRouteDocId || stop.recurringRouteId || stop.plannedRouteId);
    const plannedRoute = plannedRouteById.get(plannedRouteId);
    const routeName = plannedRoute?.name || route?.routeName || route?.name || stop.routeName || 'Route unavailable';
    const techId = recordId(stop.techId || stop.technicianId || stop.workerId || route?.techId);
    const technician = stop.techName || stop.technicianName || stop.workerName || stop.tech
      || technicianById.get(techId) || route?.techName || (techId ? 'Unknown technician' : 'Unassigned');
    const status = visitStatus(stop, scheduled, today);
    const coverage = ['Completed', 'Canceled', 'Skipped'].includes(status) ? [] : [...(offersByStop.get(stop.id) || [])];
    return [{
      id: stop.id, href: recordLink('serviceStops/detail', stop.id), linkColumn: 'visit',
      visit: stop.internalId || stop.type || stop.serviceStopTypeName || 'Open visit',
      scheduled, week: textDate(startOfWeek(scheduled, { weekStartsOn: 1 })),
      routeName, routeId: plannedRoute?.id || route?.id, techId, technician, status, coverage, openCoverage: coverage.length,
      customer: customerName(stop, customersById),
    }];
  }).sort((a, b) => a.scheduled - b.scheduled);
  const buckets = groupRecords(visits, (row) => JSON.stringify([row.week, row.routeId || row.routeName, row.techId || row.technician]));
  const summary = [...buckets.values()].map((rows) => ({
    ...rows[0], id: undefined, href: undefined, scheduled: rows.length,
    completed: rows.filter((row) => row.status === 'Completed').length,
    skipped: rows.filter((row) => row.status === 'Skipped').length,
    overdue: rows.filter((row) => row.status === 'Overdue').length,
    canceled: rows.filter((row) => row.status === 'Canceled').length,
    openCoverage: new Set(rows.flatMap((row) => row.coverage)).size,
  }));
  const warnings = [];
  if (!sources.workOffers) warnings.push('Coverage offers require company-wide work offer access.');
  if (!sources.activeRoutes) warnings.push('Route names are limited to the labels saved on visits.');
  return {
    title: 'Route Completion & Coverage', warnings,
    stats: [
      numberMetric('Scheduled visits', visits.length),
      numberMetric('Completed', visits.filter((row) => row.status === 'Completed').length),
      numberMetric('Skipped', visits.filter((row) => row.status === 'Skipped').length),
      numberMetric('Overdue', visits.filter((row) => row.status === 'Overdue').length),
      ...(sources.workOffers ? [numberMetric('Open coverage offers', new Set(visits.flatMap((row) => row.coverage)).size)] : []),
    ],
    ...(options.mode === 'detail'
      ? reportTable(visits, [['visit', 'Visit'], dateColumn('scheduled', 'Scheduled'), ['customer', 'Customer'],
        ['routeName', 'Route'], ['technician', 'Technician'], ['status', 'Status'],
        ...(sources.workOffers ? [['openCoverage', 'Open offers']] : [])], (row) => `Week of ${row.week}`)
      : reportTable(summary, [['routeName', 'Route'], ['technician', 'Technician'], ['scheduled', 'Scheduled'],
        ['completed', 'Completed'], ['skipped', 'Skipped'], ['overdue', 'Overdue'], ['canceled', 'Canceled'],
        ...(sources.workOffers ? [['openCoverage', 'Open offers']] : [])], (row) => `Week of ${row.week}`)),
  };
};

export const buildEquipmentMaintenanceReport = (options, sources) => {
  const { today, inPeriod } = reportCalendar(options);
  const { filter, customersById } = managementCustomerScope(options, sources);
  const scheduledStops = filter(sources.serviceStops).filter((stop) => {
    const date = stopDate(stop);
    return date >= today && ['Scheduled', 'In progress'].includes(visitStatus(stop, date, today));
  });
  const scheduledStopsByJob = groupRecords(scheduledStops, jobReference);
  const locations = new Map(filter(sources.serviceLocations).map((location) => [location.id, location]));
  const jobByEquipment = new Map();
  for (const job of filter(sources.jobs)) {
    const status = reportStatusKey(job.operationStatus || job.status);
    const schedule = itemDate(job, ['scheduledDate', 'dateScheduled', 'startDate']);
    const scheduled = scheduledStopsByJob.get(job.id) || [];
    if (!['scheduled', 'inprogress', 'started'].includes(status) && !scheduled.length) continue;
    if (['finished', 'completed', 'canceled', 'cancelled'].includes(status) || (schedule && schedule < today && !scheduled.length)) continue;
    [...getRecordEquipmentIds(job), ...scheduled.flatMap(getRecordEquipmentIds)].forEach((id) => jobByEquipment.set(id, job));
  }
  const rows = filter(sources.equipment).filter(equipmentIsActive).flatMap((equipment) => {
    const due = dateFromValue(equipment.nextServiceDate);
    const needsService = equipment.needsService === true || ['needsservice', 'maintenance'].includes(reportStatusKey(equipment.status));
    const dueToday = elapsedDays(due, today) === 0;
    const overdue = needsService && due < today && due != null && !dueToday;
    const needsJob = needsService && (!due || overdue || dueToday) && !jobByEquipment.has(equipment.id);
    const history = (sources.equipmentHistory?.[equipment.id] || []).filter((entry) => (
      reportStatusKey(entry.type || entry.serviceType) === 'repair' && inPeriod(itemDate(entry, ['date', 'performedAt']))
    ));
    if (!needsService && !history.length) return [];
    const model = equipment.modelName || equipment.model || equipment.modelNumber || 'Unknown model';
    const scheduledJob = jobByEquipment.get(equipment.id);
    const location = locations.get(recordId(equipment.serviceLocationId));
    return [{
      id: equipment.id, href: recordLink('equipment/detail', equipment.id), linkColumn: 'equipment',
      equipment: equipmentLabelFromRecord(equipment),
      model, customer: customerName(equipment, customersById),
      location: equipment.serviceLocationName || equipment.locationName || location?.name || location?.nickName || '—',
      due, overdue: overdue ? 1 : 0, needsJob: needsJob ? 1 : 0,
      repairCount: history.length, repeat: history.length >= 2 ? 1 : 0,
      status: !needsService ? 'Repairs recorded' : overdue ? 'Overdue' : dueToday ? 'Due today' : due ? 'Upcoming' : 'Needs service',
      scheduledJob: scheduledJob ? scheduledJob.internalId || scheduledJob.name || 'Scheduled' : '—',
    }];
  });
  const byModel = [...groupRecords(rows, (row) => row.model)].map(([model, items]) => ({
    model, equipmentCount: items.length, overdue: sumOf(items, 'overdue'), needsJob: sumOf(items, 'needsJob'),
    repairCount: sumOf(items, 'repairCount'), repeat: sumOf(items, 'repeat'),
  }));
  return {
    title: 'Equipment Maintenance & Repeat Repairs',
    warnings: ['Maintenance and scheduled work reflect current records. Repair counts use the selected dates.'],
    stats: [numberMetric('Overdue maintenance', sumOf(rows, 'overdue')),
      numberMetric('Due or needs service without a job', sumOf(rows, 'needsJob')),
      numberMetric('Recorded repairs', sumOf(rows, 'repairCount')),
      numberMetric('Equipment with repeat repairs', sumOf(rows, 'repeat'))],
    ...(options.mode === 'detail'
      ? reportTable(rows, [['equipment', 'Equipment'], ['customer', 'Customer'], ['location', 'Location'], dateColumn('due', 'Next service'),
        ['status', 'Maintenance'], ['scheduledJob', 'Scheduled job'], ['repairCount', 'Repairs']], (row) => row.model)
      : reportTable(byModel, [['model', 'Model'], ['equipmentCount', 'Equipment'], ['overdue', 'Overdue'],
        ['needsJob', 'Needs job'], ['repairCount', 'Repairs'], ['repeat', 'Repeat repairs']], () => 'By model')),
  };
};

const firstRecordedDate = (dates) => dates.filter(Boolean).reduce((earliest, date) => (
  !earliest || date < earliest ? date : earliest
), null);

const recurringVisit = (stop) => Boolean(recordId(stop.recurringServiceStopId || stop.recurringServiceStopID))
  || ['routine', 'recurring', 'recurringservice', 'routinepoolservice'].includes(reportStatusKey(stop.serviceStopTypeUseCase || stop.useCase));

export const buildLeadConversionReport = (options, sources) => {
  const { now, inPeriod } = reportCalendar(options);
  const { filter, customersById } = managementCustomerScope(options, sources);
  const leadReference = (row) => recordId(row.leadId || row.sourceLeadId)
    || (reportStatusKey(row.sourceType) === 'lead' ? recordId(row.sourceId) : '');
  const leadById = new Map((sources.leads || []).map((row) => [row.id, row]));
  const agreements = filter(sources.agreements, (row) => customerReference(leadById.get(leadReference(row)) || {}));
  const agreementsByLead = groupRecords(agreements, leadReference);
  const agreementsById = new Map(agreements.map((row) => [row.id, row]));
  const serviceByCustomer = groupRecords((sources.serviceStops || []).filter((stop) => (
    recurringVisit(stop) && visitStatus(stop, stopDate(stop), now) === 'Completed' && stopCompletion(stop)
  )), customerReference);
  const blockers = (agreement) => {
    const readiness = agreement?.onboardingReadiness || {};
    if (readiness.ready === true || readiness.released === true || agreement?.onboardingReleasedAt) return 'Awaiting first service';
    if (readiness.surveyReady === false) return 'Survey incomplete';
    if (readiness.billingReady === false) return 'Billing setup incomplete';
    if (readiness.routeReady === false || readiness.routingReady === false) return 'Route assignment incomplete';
    if (readiness.locationReady === false) return 'Service location incomplete';
    return 'Onboarding pending';
  };
  const linkedAgreements = (lead) => [...(agreementsByLead.get(lead.id) || []),
    ...[lead.salesAgreementId, lead.agreementId].map((id) => agreementsById.get(recordId(id))).filter(Boolean)];
  const leads = filter(sources.leads, (lead) => linkedAgreements(lead).map(customerReference).find(Boolean));
  const rows = leads.flatMap((lead) => {
    const received = itemDate(lead, ['submittedAt', 'createdAt', 'dateCreated', 'requestDate', 'date']);
    if (!inPeriod(received)) return [];
    const signedAgreements = linkedAgreements(lead).filter((agreement) => (
      reportStatusKey(agreement.status) === 'accepted' || itemDate(agreement, ['acceptedAt', 'signedAt', 'dateAccepted'])
    ));
    const signed = firstRecordedDate(signedAgreements.map((agreement) => itemDate(agreement, ['acceptedAt', 'signedAt', 'dateAccepted']))
      .filter((date) => date >= received && date <= now));
    const agreement = signedAgreements.find((row) => reportStatusKey(row.status) === 'accepted') || signedAgreements[0];
    const customer = customersById.get(lead.customerId);
    const locations = agreement ? agreementServiceLocationIds(agreement) : [];
    const qualifyingStops = (serviceByCustomer.get(lead.customerId) || []).filter((stop) => (
      !locations.length || locations.includes(recordId(stop.serviceLocationId))
    ));
    const firstService = signed && firstRecordedDate([
      dateFromValue(customer?.firstServiceCompletedAt),
      ...qualifyingStops.map(stopCompletion),
    ].filter((date) => date && date >= signed && date <= now));
    const lost = ['canceled', 'cancelled', 'lost', 'rejected'].includes(reportStatusKey(lead.status))
      || ['canceled', 'cancelled'].includes(reportStatusKey(agreement?.status));
    const converted = Boolean(agreement);
    const pending = converted && !firstService && !lost;
    const status = firstService ? 'First service complete' : lost ? 'Closed' : pending ? blockers(agreement) : 'Awaiting signed agreement';
    return [{
      id: lead.id, href: recordLink('leads', lead.id), linkColumn: 'lead',
      lead: lead.name || lead.customerName || lead.fullName || [lead.firstName, lead.lastName].filter(Boolean).join(' ')
        || (customer ? customerName(lead, customersById) : 'Open lead'),
      source: lead.leadSource || lead.marketingSource || lead.sourceLabel || (lead.source === 'publicLeadForm' ? 'Public lead form' : 'Unknown source'),
      received, signed, firstService, converted: converted ? 1 : 0, pending: pending ? 1 : 0, status,
      daysToSign: elapsedDays(received, signed), daysToFirstService: elapsedDays(received, firstService),
      daysWaiting: pending ? elapsedDays(signed || received, now) : null,
    }];
  });
  const summarize = (items) => ({
    leads: items.length, converted: sumOf(items, 'converted'),
    conversion: items.length ? `${(sumOf(items, 'converted') / items.length * 100).toFixed(1)}%` : '—',
    pending: sumOf(items, 'pending'),
    daysToSign: averageDays(items, 'daysToSign'),
    daysToFirstService: averageDays(items, 'daysToFirstService'),
  });
  const summary = summarize(rows);
  const bySource = [...groupRecords(rows, (row) => row.source)].map(([source, items]) => ({ source, ...summarize(items) }));
  const warnings = ['The date range selects when leads arrived. Conversion and onboarding milestones are current through the report date.'];
  if (rows.some((row) => row.converted && !row.signed)) warnings.push('Some linked agreements are marked accepted without a recorded signing date.');
  if (!sources.serviceStops) warnings.push('First-service timing uses customer milestones. Service stop access is required to look up older visits.');
  return {
    title: 'Lead Conversion & Time to First Service', warnings,
    stats: [numberMetric('Leads', summary.leads), numberMetric('Signed agreements', summary.converted),
      { label: 'Conversion', value: summary.conversion }, numberMetric('Awaiting first service', summary.pending),
      { label: 'Avg. days to first service', value: summary.daysToFirstService }],
    ...(options.mode === 'detail'
      ? reportTable(rows, [['lead', 'Lead'], dateColumn('received', 'Received'), dateColumn('signed', 'Signed'), dateColumn('firstService', 'First service'),
        ['status', 'Current stage'], ['daysToSign', 'Days to sign'], ['daysToFirstService', 'Days to first service'],
        ['daysWaiting', 'Days waiting']], (row) => row.source)
      : reportTable(bySource, [['source', 'Lead source'], ['leads', 'Leads'], ['converted', 'Signed agreements'], ['conversion', 'Conversion'],
        ['pending', 'Awaiting service'], ['daysToSign', 'Avg. days to sign'], ['daysToFirstService', 'Avg. days to first service']], () => 'By lead source')),
  };
};
