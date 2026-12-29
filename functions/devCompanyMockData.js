const { createHash } = require('node:crypto');
const { documentId, fail } = require('./companyActor');
const { dateKey, parts, zonedDate } = require('./billingCalendar');
const { addMockCatalog, addMockCustomerSetup } = require('./devCompanyMockCatalog');
const { addMockWorkdayHistory } = require('./devCompanyMockHistory');
const { addMockOperations } = require('./devCompanyMockOperations');
const { withDevCompanyDataLock } = require('./devCompanyDataLock');
const { newActiveRoute, started } = require('./routeState');
const { WEEKDAYS, STOPS_PER_TECHNICIAN, LEGACY_ROUTE_COUNTS, technicians, customers, weekdayIndex } = require('./devMockRoster');

const DEV_PROJECT = 'the-pool-app-dev';
const MAX_HISTORY_DAYS = 90;
const leads = [
  ['Arwen', 'Undómiel', 'Weekly service quote'],
  ['Ahsoka', 'Tano', 'Pool inspection'],
  ['Miles', 'Morales', 'Filter service quote'],
];

function requireDevProject(projectId) {
  if (projectId !== DEV_PROJECT) fail('failed-precondition', 'Mock data is only available in the development app.');
}

function validateHistoryDays(value) {
  if (!Number.isInteger(value) || value < 1 || value > MAX_HISTORY_DAYS) {
    fail('invalid-argument', `Choose a whole number of days from 1 to ${MAX_HISTORY_DAYS}.`);
  }
  return value;
}

function mockCompanyKey(companyId) {
  return createHash('sha256').update(companyId).digest('hex').slice(0, 24);
}

function makeMockRecords(companyId, company, days, now, technicianRole, legacyRoutes) {
  const requestedZone = company.billingTimeZone || company.timeZone || 'America/Los_Angeles';
  let timeZone = requestedZone;
  let today;
  try {
    today = parts(now, timeZone);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    timeZone = 'America/Los_Angeles';
    today = parts(now, timeZone);
  }
  const day = (offset = 0, hour = 0) => zonedDate({
    ...today, day: today.day + offset, hour, minute: 0, second: 0,
  }, timeZone);
  const firstDay = day(-MAX_HISTORY_DAYS);
  const key = mockCompanyKey(companyId);
  const prefix = `dev_mock_${key}`;
  const companyPath = `companies/${companyId}`;
  const companyName = company.name || company.companyName || 'Demo pool company';
  const setup = [], history = [], schedule = [];
  let records = setup;
  const add = (collection, id, fields) => records.push({
    path: `${collection}/${id}`, data: { id, companyId, devMockData: true, ...fields },
  });
  const nested = (collection, id, fields) => add(`${companyPath}/${collection}`, id, fields);
  const template = (id, name, UOM, amount) => ({
    id, name, UOM, amount, chemType: name, editable: true, order: 0, createdAt: firstDay,
  });
  const chlorine = `${prefix}_chlorine`;
  const ph = `${prefix}_ph`;
  const staff = technicians.map(([firstName, lastName], index) => ({
    id: `${prefix}_technician${index ? `_${index + 1}` : ''}`,
    name: `${firstName} ${lastName} (Demo)`, firstName, lastName,
  }));
  for (const { id, name, firstName, lastName } of staff) {
    nested('companyUsers', id, { userId: id, userName: name, firstName, lastName,
      ...technicianRole, workerType: 'Employee', status: 'Active', dateCreated: firstDay });
  }
  const layout = legacyRoutes ? LEGACY_ROUTE_COUNTS : STOPS_PER_TECHNICIAN;
  const devMockRouteLayout = legacyRoutes ? 'legacy' : 'varied';
  const routes = WEEKDAYS.map((weekday, dayIndex) => layout[dayIndex].map((count, index) => ({
    id: `${prefix}_planned_${dayIndex}_${index}`, weekday, count, tech: staff[index], stops: [],
  })));
  const assignments = routes.flatMap(group => group.flatMap(route => Array(route.count).fill(route)));
  const { id: techId, name: techName } = staff[0];
  const catalog = addMockCatalog({ nested, prefix, date: firstDay });
  nested('settings/dosages/dosages', chlorine, {
    ...template(chlorine, 'Demo liquid chlorine', 'gal', ['0.5', '1', '1.5', '2']),
    dosageTemplateId: chlorine, strength: 0, cost: '2.00', rate: '2.00', costCents: 200, unitCostCents: 200,
    price: '6.00', priceCents: 600, unitPriceCents: 600,
  });
  nested('settings/readings/readings', ph, {
    ...template(ph, 'Demo pH', 'pH', ['7.2', '7.4', '7.6']),
    readingsTemplateId: ph, linkedDosage: '', lowWarning: 7.2, highWarning: 7.8,
  });

  const households = customers.map(([firstName, lastName, nickName = `${lastName} home`], index) => {
    const customerId = `${prefix}_customer_${index}`;
    const serviceLocationId = `${prefix}_location_${index}`;
    const bodyOfWaterId = `${prefix}_pool_${index}`;
    const agreementId = `${prefix}_agreement_${index}`;
    const recurringServiceStopId = `${prefix}_recurring_${index}`;
    const subscriptionId = `sbs_${agreementId}`;
    const customerName = `${firstName} ${lastName}`;
    const emailPart = value => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/ +/g, '-');
    const email = `${emailPart(firstName)}.${emailPart(lastName)}@${key}.example.test`;
    const phoneNumber = `(415) 555-01${String(index).padStart(2, '0')}`;
    const address = {
      streetAddress: `${100 + index} Example Pool Lane`, city: 'Example City', state: 'CA', zip: '90000', zipCode: '90000',
      latitude: Number((33.75 + Math.floor(index / 15) * .022 + index % 5 * .0027).toFixed(5)),
      longitude: Number((-118.21 + index % 15 * .0041).toFixed(5)),
    };
    const amount = 12500 + index % 12 * 500;
    const link = { companyName, customerId, customerName, customerUserId: null, email };
    const site = { customerId, customerName, serviceLocationId, bodyOfWaterId };
    const line = { id: 'service', name: 'Weekly pool care', type: 'service', quantity: 1, unitAmountCents: amount, totalAmountCents: amount, taxable: false };
    const chemicalTerms = index % 2 === 0
      ? { chemicalBillingMode: 'mixed', chemicalBillingMixedSelectionMode: 'separatelyBilled', separatelyBilledChemicalIds: [chlorine] }
      : { chemicalBillingMode: 'includedAll' };
    const hasPlan = index < 4;
    const accepted = index !== 5;

    nested('customers', customerId, {
      firstName, lastName, email, phoneNumber, billingAddress: address, active: true, isActive: true,
      hireDate: firstDay, tags: ['Demo'], billingNotes: 'Fictional customer for demonstration.',
    });
    nested('settings/emailConfiguration/customerConfiguration', customerId, { customerId, email, emailIsOn: false, createdAt: firstDay });
    nested('serviceLocations', serviceLocationId, { customerId, customerName, nickName, address, active: true, isActive: true, estimatedTime: 30, bodiesOfWaterId: [bodyOfWaterId] });
    nested('bodiesOfWater', bodyOfWaterId, { customerId, serviceLocationId, name: `${nickName} pool`, type: 'Pool', gallons: 12000 + index % 14 * 1000, isActive: true });
    addMockCustomerSetup({ nested, prefix, site, index, day, technician: staff[index % staff.length] });
    add('salesAgreements', agreementId, {
      ...link, ...chemicalTerms, sourceType: 'recurringService', title: 'Weekly pool care agreement',
      status: accepted ? 'accepted' : 'draft', createdAt: firstDay, startDate: firstDay, atWill: true,
      ...(accepted ? { acceptedAt: firstDay, acceptedSnapshot: { chemicalTerms }, recurringServiceStopId } : {}),
      ...(hasPlan ? { billingSubscriptionId: subscriptionId } : {}),
      serviceLocationIds: [serviceLocationId], serviceCadence: 'weekly', rateType: 'perMonth', billingFrequency: 'monthly',
      lineItems: [line], subtotalAmountCents: amount, totalAmountCents: amount, currency: 'usd',
      terms: 'Sample terms for weekly cleaning and water testing.', paymentTerms: 'net15', invoiceDeliveryMethod: 'none', receiptsEnabled: false,
    });
    if (hasPlan) add('salesBillingSubscriptions', subscriptionId, {
      ...link, ...chemicalTerms, agreementId, serviceLocationIds: [serviceLocationId], interval: 'month', intervalCount: 1,
      rateType: 'perMonth', billingFrequency: 'monthly', serviceCadence: 'weekly', status: 'active',
      amountCents: amount, currency: 'usd', lineItems: [line], paymentTerms: 'net15', billingTimeZone: timeZone,
      currentPeriodStart: day(), manualBillingNextPeriodStart: day(), manualBillingNextInvoiceAt: day(15),
      manualBillingEnabled: false, manualBillingAutoSendEnabled: false, billingCollectionMethod: 'manualInvoices',
      autopayEnabled: false, autopayStatus: 'unavailable', invoiceDeliveryMethod: 'none', receiptsEnabled: false, createdAt: firstDay,
    });
    const route = assignments[index];
    nested('recurringServiceStop', recurringServiceStopId, {
      ...site, address, salesAgreementId: agreementId, type: 'Recurring Service Stop', internalId: `DEMO-WEEKLY-${index + 1}`,
      frequency: 'Weekly', day: route.weekday, daysOfWeek: [route.weekday], techId: route.tech.id, tech: route.tech.name,
      recurringRouteId: route.id, routeScheduleTimeZone: timeZone, routeScheduleRevision: 0, devMockRouteLayout,
      startDate: day(), endDate: null, noEndDate: true, active: true, dateCreated: firstDay, estimatedTime: 30,
      includeReadings: true, includeDosages: true,
    });
    const household = { link, site, agreementId, subscriptionId: hasPlan ? subscriptionId : '', recurringServiceStopId, address, line, index };
    route.stops.push(household);
    return household;
  });

  for (const route of routes.flat()) {
    const order = route.stops.map(({ site, recurringServiceStopId, address }, index) => ({
      id: `${recurringServiceStopId}_order`, recurringServiceStopId, order: index + 1,
      customerId: site.customerId, customerName: site.customerName, locationId: site.serviceLocationId, address,
      type: 'Recurring Service Stop',
    }));
    nested('recurringRoutes', route.id, {
      day: route.weekday, description: `Demo ${route.weekday} route`, name: `Demo ${route.weekday} route`,
      tech: route.tech.name, techId: route.tech.id, order, recurringRouteOrder: order,
      rssIds: order.map(item => item.recurringServiceStopId), createdAt: firstDay, devMockRouteLayout,
    });
  }

  records = history;
  leads.forEach(([firstName, lastName, description], index) => add('homeownerServiceRequests', `${prefix}_lead_${index}`, {
    companyName, homeownerName: `${firstName} ${lastName}`, homeownerEmail: `lead${index + 1}@${key}.example.test`,
    homeownerPhone: `(415) 555-012${index}`, serviceName: description, serviceDescription: 'Synthetic inquiry for pool service.',
    status: index === 2 ? 'In Progress' : 'Pending',
    source: 'Manual', leadSource: 'Manual', createdAt: day(-1), creatorId: company.ownerId,
  }));

  function addInvoice(suffix, household, issuedAt, dueDate, status, withChemicals) {
    const id = `${prefix}_invoice_${suffix}`;
    const { link, site, agreementId, subscriptionId, line } = household;
    const chemical = { id: 'chemicals', name: 'Demo liquid chlorine (2 gal)', type: 'chemical',
      quantity: 2, unitAmountCents: 600, totalAmountCents: 1200, taxable: false };
    const lineItems = withChemicals ? [line, chemical] : [line];
    const total = lineItems.reduce((sum, item) => sum + item.totalAmountCents, 0);
    const paid = status === 'paid' ? total : status === 'partiallyPaid' ? 5000 : 0;
    const invoiceNumber = `DEMO-${suffix.toUpperCase()}`;
    add('salesInvoices', id, {
      ...link, agreementId, billingSubscriptionId: subscriptionId, serviceLocationIds: [site.serviceLocationId],
      invoiceNumber, type: 'subscription', status, currency: 'usd', deliveryMethod: 'none', receiptsEnabled: false,
      lineItems, subtotalAmountCents: total, taxAmountCents: 0, totalAmountCents: total, amountPaidCents: paid, amountDueCents: total - paid,
      dueDate, createdAt: issuedAt, updatedAt: issuedAt, ...(status === 'paid' ? { paidAt: issuedAt } : {}),
    });
    if (paid) add('salesPayments', `${prefix}_payment_${suffix}`, {
      ...link, agreementId, billingSubscriptionId: subscriptionId, invoiceId: id, currency: 'usd', amountCents: paid,
      netAmountCents: paid, status: 'posted', source: 'manual', method: 'check', grossPosted: true, referenceNumber: invoiceNumber,
      receiptsEnabled: false, createdAt: issuedAt, receivedAt: issuedAt,
      ...(suffix === 'paid' ? { receiptEmailStatus: 'sent', receiptEmailDeliveryId: 'demo', receiptEmailSentAt: issuedAt } : {}),
    });
  }

  for (const [index, status] of ['paid', 'overdue', 'open', 'partiallyPaid'].entries()) {
    addInvoice(status, households[index], day(-1, 9), status === 'overdue' ? day(-1) : day(14), status, index % 2 === 0);
  }

  nested('workOrders', `${prefix}_job_open`, {
    ...households[4].site, internalId: 'DEMO-JOB-OPEN', type: 'Equipment Repair', name: 'Diagnose pool pump',
    description: 'Diagnose pool pump after a report of unusual noise.', operationStatus: 'Unscheduled', billingStatus: 'Accepted',
    dateCreated: day(-1), createdAt: day(-1), adminId: company.ownerId, serviceStopIds: [], tasks: [], rate: 18500,
  });
  nested('todoItems', `${prefix}_todo`, {
    title: 'Review the demo chemical invoice', description: 'Compare the chlorine dosage with the invoice line.',
    status: 'open', scope: 'me', assignmentType: 'me', boardShared: false, priority: 'normal', createdAt: day(-1),
    assignedToUserId: company.ownerId, assignedByUserId: company.ownerId,
    createdByUserId: company.ownerId, updatedAt: day(-1), dueAt: day(), reminderEnabled: false,
  });

  const testStrips = catalog.products[0];
  nested('purchasedItems', `${prefix}_purchase_receipt`, {
    name: testStrips.name, sku: testStrips.sku, category: testStrips.category, price: testStrips.cost, quantityString: '2',
    date: day(-1, 9), techId, techName, billable: false, invoiced: false, returned: false,
    notes: 'Synthetic purchase for expense and inventory testing.', venderName: 'Example Pool Supply', venderId: `${prefix}_vendor_0`,
    itemId: testStrips.id, productId: testStrips.id, customerId: '', customerName: '', jobId: '',
    receiptId: `${prefix}_receipt`, invoiceNum: 'DEMO-RECEIPT-1',
  });
  let tripOffset = -1;
  while (!routes[weekdayIndex(dateKey(day(tripOffset), timeZone))]) tripOffset -= 1;
  const tripDay = Math.abs(tripOffset) <= days ? tripOffset : null;
  const tripStamp = tripDay == null ? '' : dateKey(day(tripDay), timeZone);
  const activeRouteId = (stamp, workerId) => `com_ar_${stamp}_${workerId}`;
  addMockOperations({ add, nested, company: { ...company, id: companyId }, companyName, households, prefix,
    techId, techName, day, tripRouteId: tripStamp ? activeRouteId(tripStamp, techId) : '', tripDay });

  const historicalDates = [];
  for (let offset = -days; offset <= 6; offset += 1) {
    const serviceDate = day(offset), stamp = dateKey(serviceDate, timeZone);
    const weekday = weekdayIndex(stamp);
    const weekdayRoutes = routes[weekday];
    if (!weekdayRoutes) continue;
    const dayKey = `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6)}`;
    const completed = offset < 0;
    records = [];
    if (completed) historicalDates.push(records);
    else schedule.push(records);

    for (const route of weekdayRoutes) {
      const routeId = activeRouteId(stamp, route.tech.id);
      const order = [];
      const routeStart = day(offset, 8);
      let routeEnd = routeStart;
      for (const [position, household] of route.stops.entries()) {
        const { site, agreementId, recurringServiceStopId, address, index } = household;
        // Match the scheduled worker's occurrence ID so it can reuse the same dated visit.
        const occurrenceKey = `${recurringServiceStopId}|${dayKey}`;
        const stopHash = createHash('sha256').update(`${companyId}|${occurrenceKey}`).digest('hex').slice(0, 32);
        const stopId = `com_ss_rss_${stopHash}`;
        const startTime = new Date(routeStart.getTime() + position * 45 * 60000);
        const completedAt = new Date(startTime.getTime() + 30 * 60000);
        routeEnd = completedAt;
        order.push({ id: `${stopId}_order`, serviceStopId: stopId, recurringServiceStopId, order: position + 1 });
        nested('serviceStops', stopId, {
          ...site, companyName, address, serviceDate: day(offset, 12), dateCreated: serviceDate,
          internalId: `DEMO-${stamp}-${index + 1}`, type: 'Recurring Service Stop', recurringServiceStopId,
          recurringServiceStopDateKey: dayKey, recurringServiceStopDedupKey: occurrenceKey,
          recurringRouteId: route.id, recurringRouteDocId: route.id, plannedRouteId: route.id, activeRouteId: routeId,
          tech: route.tech.name, techId: route.tech.id, estimatedDuration: 30, includeDosages: true, includeReadings: true,
          operationStatus: completed ? 'Finished' : 'Not Finished', billingStatus: 'Not Invoiced',
          devMockPhase: completed ? 'history' : 'scheduled',
          ...(completed ? { completedAt, startTime, endTime: completedAt, duration: 30 } : {}),
        });
        if (!completed) continue;
        nested('stopData', `com_sd_${stopId}_${site.bodyOfWaterId}`, {
          ...site, serviceStopId: stopId, userId: route.tech.id, date: completedAt, observation: ['Synthetic service visit.'],
          readings: [{ id: 'demo_ph', templateId: ph, bodyOfWaterId: site.bodyOfWaterId,
            name: 'Demo pH', amount: ['7.2', '7.4', '7.6'][(index - offset) % 3], UOM: 'pH' }],
          dosages: [{ id: 'demo_chlorine', templateId: chlorine, bodyOfWaterId: site.bodyOfWaterId,
            name: 'Demo liquid chlorine', amount: ['0.5', '1', '1.5', '2'][(index - offset) % 4], UOM: 'gal', costCents: 200 }],
        });
      }
      nested('activeRoutes', routeId, {
        ...newActiveRoute({ companyId, workerId: route.tech.id, workerName: route.tech.name, dayKey, zone: timeZone }),
        name: `Demo ${route.weekday} route`, serviceDate, recurringRouteId: route.id, plannedRouteId: route.id,
        serviceStopsIds: order.map(item => item.serviceStopId), order, totalStops: order.length,
        devMockPhase: completed ? 'history' : 'scheduled',
        ...(completed ? { finishedStops: order.length, status: 'Finished', startTime: routeStart, endTime: routeEnd,
          durationSeconds: (routeEnd - routeStart) / 1000 } : {}),
        ...(completed && routeId === activeRouteId(tripStamp, techId) ? {
          vehicleId: `${prefix}_van`, vehicalId: `${prefix}_van`, vehicleLabel: 'Demo service van', distanceMiles: 3.4,
        } : {}),
      });
    }

    if (completed) {
      addMockWorkdayHistory({ add, nested, prefix, company, households, staff, catalog, day, offset, stamp, weekday });
      if (weekday === 0) addInvoice(stamp, households[Number(stamp) % 4], serviceDate, serviceDate, 'paid', true);
    }
  }
  return { setup, history, historicalDates, schedule };
}

function isSameMockVisit(existing, next) {
  return Boolean(next.recurringServiceStopDedupKey) && existing.recurringServiceStopDedupKey === next.recurringServiceStopDedupKey &&
    existing.techId === next.techId && (existing.serviceDate?.toMillis?.() ?? existing.serviceDate?.getTime?.()) === next.serviceDate.getTime() &&
    !existing.routeScheduleException && !existing.oneTimeRouteMove;
}

async function saveMockRecords(db, records, companyId) {
  const refs = records.map(({ path }) => db.doc(path));
  return db.runTransaction(async tx => {
    const snapshots = await tx.getAll(...refs);
    const nonDemoStops = new Set();
    const eligibleStops = new Set();
    for (const [index, { path, data }] of records.entries()) {
      if (!path.includes('/serviceStops/')) continue;
      const existing = snapshots[index].data();
      if (!existing || existing.devMockPhase === 'history' || existing.companyId === companyId &&
        isSameMockVisit(existing, data) && !started(existing)) eligibleStops.add(data.id);
      if (existing && existing.devMockData !== true && existing.companyId === companyId &&
        isSameMockVisit(existing, data)) nonDemoStops.add(data.id);
    }
    let created = 0, updated = 0;
    for (const [index, { path, data }] of records.entries()) {
      const snapshot = snapshots[index], existing = snapshot.data();
      if (path.includes('/stopData/') && !eligibleStops.has(data.serviceStopId)) continue;
      if (!snapshot.exists) {
        tx.create(refs[index], data);
        created += 1;
        continue;
      }
      if (existing.devMockData !== true && !nonDemoStops.has(data.id)) {
        // A staff member can build the canonical daily route before this tool runs.
        if (path.includes('/activeRoutes/') && existing.companyId === companyId) continue;
        fail('already-exists', 'A record conflicts with the mock data. Review it before retrying.');
      }
      const repairs = {};
      if (path.includes('/companyUsers/') &&
        (typeof existing.roleId !== 'string' || (!existing.roleId && data.roleId))) {
        repairs.roleId = data.roleId;
        repairs.roleName = data.roleName;
      }
      if (path.includes('/settings/readings/readings/') && typeof existing.linkedDosage !== 'string') {
        repairs.linkedDosage = data.linkedDosage;
      }
      if (path.includes('/settings/dosages/dosages/') && typeof existing.strength !== 'number') {
        repairs.strength = data.strength;
      }
      if (path.includes('/equipment/') && data.type === 'Filter' && existing.status === 'Active' &&
        existing.isActive === true && existing.needsService === undefined && !existing.nextServiceDate && !existing.lastServiceDate) {
        const { status, needsService, lastServiceDate, nextServiceDate, serviceFrequency, serviceFrequencyEvery } = data;
        Object.assign(repairs, { status, needsService, lastServiceDate, nextServiceDate, serviceFrequency, serviceFrequencyEvery });
      }
      if (Object.keys(repairs).length) {
        tx.set(refs[index], repairs, { merge: true });
        updated += 1;
      }
      if (path.includes('/recurringServiceStop/') && !existing.recurringRouteId) {
        const { techId, tech, day, daysOfWeek, recurringRouteId, startDate, endDate, noEndDate, active, routeScheduleTimeZone } = data;
        tx.set(refs[index], { techId, tech, day, daysOfWeek, recurringRouteId, startDate, endDate, noEndDate, active, routeScheduleTimeZone }, { merge: true });
        updated += 1;
      }
      if (data.devMockPhase !== 'history') continue;
      if (path.includes('/serviceStops/') && eligibleStops.has(data.id) && !started(existing)) {
        const { operationStatus, completedAt, startTime, endTime, duration, devMockPhase } = data;
        tx.set(refs[index], { operationStatus, completedAt, startTime, endTime, duration, devMockPhase,
          devMockData: true, activeRouteId: data.activeRouteId }, { merge: true });
        updated += 1;
      }
      if (path.includes('/activeRoutes/') && existing.devMockPhase === 'scheduled' && !existing.startTime &&
        existing.serviceStopsIds?.join('|') === data.serviceStopsIds.join('|') &&
        data.serviceStopsIds.every(id => eligibleStops.has(id))) {
        const { status, finishedStops, startTime, endTime, durationSeconds, devMockPhase } = data;
        tx.set(refs[index], { status, finishedStops, startTime, endTime, durationSeconds, devMockPhase,
          ...(data.vehicleId ? { vehicleId: data.vehicleId, vehicalId: data.vehicalId, vehicleLabel: data.vehicleLabel, distanceMiles: data.distanceMiles } : {}) }, { merge: true });
        updated += 1;
      }
    }
    return { created, updated, existing: records.length - created - updated };
  });
}

async function seedMockCompany(db, companyId, company, days, now, mode) {
  const companyRef = db.collection('companies').doc(companyId);
  const prefix = `dev_mock_${mockCompanyKey(companyId)}`;
  const [roles, firstStop, firstRoute] = await Promise.all([
    companyRef.collection('roles').where('name', 'in', ['Tech', 'Technician']).get(),
    companyRef.collection('recurringServiceStop').doc(`${prefix}_recurring_0`).get(),
    companyRef.collection('recurringRoutes').doc(`${prefix}_planned_0_0`).get(),
  ]);
  // Keep an older demo's existing recurring assignments aligned with its dated visits.
  const legacyRoutes = [firstStop, firstRoute].some(snapshot =>
    snapshot.data()?.devMockData === true && snapshot.data().devMockRouteLayout !== 'varied');
  const technicianRole = roles.size === 1
    ? { roleId: roles.docs[0].id, roleName: roles.docs[0].data().name }
    : { roleId: '', roleName: 'Technician' };
  const { setup, history, historicalDates, schedule } = makeMockRecords(companyId, company, days, now, technicianRole, legacyRoutes);
  const totals = { created: 0, updated: 0, existing: 0 };
  const seed = async groups => {
    // Keep related visits together while limiting concurrent Firestore transactions.
    for (let i = 0; i < groups.length; i += 3) {
      const results = await Promise.allSettled(groups.slice(i, i + 3).map(rows => saveMockRecords(db, rows, companyId)));
      for (const result of results) {
        if (result.status === 'rejected') throw result.reason;
        for (const key of Object.keys(totals)) totals[key] += result.value[key];
      }
    }
  };
  const setupBatches = [];
  for (let index = 0; index < setup.length; index += 180) setupBatches.push(setup.slice(index, index + 180));
  await seed(setupBatches);
  await seed(schedule);
  if (mode !== 'setup') {
    await seed(historicalDates);
    await seed([history]);
  }
  return { ...totals, ...(mode === 'setup' ? {} : { days }), customers: customers.length,
    technicians: technicians.length, plannedRoutes: WEEKDAYS.length * technicians.length, historyWeekdays: mode === 'setup' ? 0 : historicalDates.length };
}

function createDevCompanyMockData(db, { projectId, now = () => new Date() }) {
  return async ({ auth, data = {} }) => {
    requireDevProject(projectId);
    if (!auth?.uid) fail('unauthenticated', 'Sign in to generate mock data.');
    const companyId = documentId(data.companyId, 'Company');
    const mode = data.action || 'all';
    if (!['all', 'setup', 'history'].includes(mode)) fail('invalid-argument', 'Choose mock setup or history.');
    const days = mode === 'setup' ? 0 : validateHistoryDays(data.days);
    return withDevCompanyDataLock(db, companyId, auth.uid, mode, company =>
      seedMockCompany(db, companyId, company, days, now(), mode));
  };
}

module.exports = { createDevCompanyMockData, seedMockCompany, mockCompanyKey, validateHistoryDays, requireDevProject, DEV_PROJECT };
