const { createHash } = require('node:crypto');
const { documentId, fail } = require('./companyActor');
const { assertCustomerBillingResetIdle } = require('./companyBillingResetState');
const { dateKey, parts, zonedDate } = require('./billingCalendar');
const { addMockOperations } = require('./devCompanyMockOperations');

const DEV_PROJECT = 'the-pool-app-dev';
const MAX_HISTORY_DAYS = 90;
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const customers = [
  ['Frodo', 'Baggins', 'Bag End'],
  ['Samwise', 'Gamgee', 'Shire'],
  ['Leia', 'Organa', 'Alderaan'],
  ['Luke', 'Skywalker', 'Tatooine'],
  ['Peter', 'Parker', 'Queens'],
  ['Kamala', 'Khan', 'Jersey City'],
];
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

function makeMockRecords(companyId, company, days, now) {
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
  const firstDay = day(-days);
  const key = mockCompanyKey(companyId);
  const prefix = `dev_mock_${key}`;
  const companyPath = `companies/${companyId}`;
  const companyName = company.name || company.companyName || 'Demo pool company';
  const records = [];
  const add = (collection, id, fields) => records.push({
    path: `${collection}/${id}`, data: { id, companyId, devMockData: true, ...fields },
  });
  const nested = (collection, id, fields) => add(`${companyPath}/${collection}`, id, fields);
  const template = (id, name, UOM, amount) => ({
    id, name, UOM, amount, chemType: name, editable: true, order: 0, createdAt: firstDay,
  });
  const chlorine = `${prefix}_chlorine`;
  const ph = `${prefix}_ph`;
  const techId = `${prefix}_technician`;
  const techName = 'Maya Chen (Demo)';
  nested('companyUsers', techId, { userId: techId, userName: techName, firstName: 'Maya', lastName: 'Chen',
    roleName: 'Technician', workerType: 'Employee', status: 'Active', dateCreated: firstDay });
  nested('settings/dosages/dosages', chlorine, {
    ...template(chlorine, 'Demo liquid chlorine', 'gal', ['0.5', '1', '1.5', '2']),
    dosageTemplateId: chlorine, cost: '2.00', rate: '2.00', costCents: 200, unitCostCents: 200,
    price: '6.00', priceCents: 600, unitPriceCents: 600,
  });
  nested('settings/readings/readings', ph, {
    ...template(ph, 'Demo pH', 'pH', ['7.2', '7.4', '7.6']),
    readingsTemplateId: ph, lowWarning: 7.2, highWarning: 7.8,
  });

  const households = customers.map(([firstName, lastName, nickName], index) => {
    const customerId = `${prefix}_customer_${index}`;
    const serviceLocationId = `${prefix}_location_${index}`;
    const bodyOfWaterId = `${prefix}_pool_${index}`;
    const agreementId = `${prefix}_agreement_${index}`;
    const recurringServiceStopId = `${prefix}_recurring_${index}`;
    const subscriptionId = `sbs_${agreementId}`;
    const customerName = `${firstName} ${lastName}`;
    const email = `${firstName.toLowerCase()}.${lastName.toLowerCase()}@${key}.example.test`;
    const phoneNumber = `(415) 555-01${String(index).padStart(2, '0')}`;
    const address = { streetAddress: `${100 + index} Example Pool Lane`, city: 'Example City', state: 'CA', zip: '90000' };
    const amount = 12500 + index * 500;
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
      hireDate: firstDay, tags: ['Demo'], billingNotes: 'Synthetic customer for the development app.',
    });
    nested('settings/emailConfiguration/customerConfiguration', customerId, { customerId, email, emailIsOn: false, createdAt: firstDay });
    nested('serviceLocations', serviceLocationId, { customerId, customerName, nickName, address, active: true, isActive: true, estimatedTime: 30, bodiesOfWaterId: [bodyOfWaterId] });
    nested('bodiesOfWater', bodyOfWaterId, { customerId, serviceLocationId, name: `${nickName} pool`, type: 'Pool', gallons: 12000 + index * 1000, isActive: true });
    nested('equipment', `${prefix}_filter_${index}`, {
      ...site, name: 'Demo cartridge filter', type: 'Filter', make: 'Example Pool Equipment',
      model: 'Cartridge 100', status: 'Active', isActive: true, cleanFilterPressure: 12,
      currentPressure: 12 + index, dateInstalled: firstDay, photoUrls: [],
    });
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
    nested('recurringServiceStop', recurringServiceStopId, {
      ...site, address, salesAgreementId: agreementId, type: 'Recurring Service Stop', internalId: `DEMO-WEEKLY-${index + 1}`,
      frequency: 'Weekly', day: WEEKDAYS[index], daysOfWeek: [WEEKDAYS[index]], techId, tech: techName,
      startDate: firstDay, endDate: day(-1), noEndDate: false, active: false, dateCreated: firstDay, estimatedTime: 30,
    });
    return { link, site, agreementId, subscriptionId: hasPlan ? subscriptionId : '', recurringServiceStopId, address, line };
  });

  leads.forEach(([firstName, lastName, description], index) => add('homeownerServiceRequests', `${prefix}_lead_${index}`, {
    companyName, homeownerName: `${firstName} ${lastName}`, homeownerEmail: `lead${index + 1}@${key}.example.test`,
    homeownerPhone: `(415) 555-012${index}`, serviceName: description, serviceDescription: 'Synthetic inquiry for pool service.',
    status: index === 2 ? 'In Progress' : 'Pending',
    source: 'Manual', leadSource: 'Manual', createdAt: firstDay, creatorId: company.ownerId,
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
    dateCreated: firstDay, createdAt: firstDay, adminId: company.ownerId, serviceStopIds: [], tasks: [], rate: 18500,
  });
  nested('todoItems', `${prefix}_todo`, {
    title: 'Review the demo chemical invoice', description: 'Compare the chlorine dosage with the invoice line.',
    status: 'open', scope: 'team', assignmentType: 'team', priority: 'normal', createdAt: firstDay,
    createdByUserId: company.ownerId, updatedAt: firstDay, dueAt: day(), reminderEnabled: false,
  });

  function addPurchase(suffix, date) {
    nested('purchasedItems', `${prefix}_purchase_${suffix}`, {
      name: 'Demo pool test strips', category: 'Chemicals', price: 12, quantityString: '2', date, techId, techName,
      billable: false, invoiced: false, notes: 'Synthetic purchase for expense and inventory testing.',
      venderName: 'Example Pool Supply', returned: false,
      ...(suffix === 'receipt' ? { receiptId: `${prefix}_receipt`, invoiceNum: 'DEMO-RECEIPT-1' } : {}),
    });
  }
  addPurchase('receipt', day(-1, 9));
  const sampleTripDate = dateKey(day(-1), timeZone);
  addMockOperations({ add, nested, company: { ...company, id: companyId }, companyName, households, prefix,
    techId, techName, day, dateSuffix: sampleTripDate });

  for (let offset = -days; offset <= 0; offset += 1) {
    const serviceDate = day(offset);
    const stamp = dateKey(serviceDate, timeZone);
    const ordinal = Math.round(Date.UTC(Number(stamp.slice(0, 4)), Number(stamp.slice(4, 6)) - 1, Number(stamp.slice(6))) / 86400000);
    const household = households[ordinal % 5];
    const { site, agreementId, recurringServiceStopId, address } = household;
    const completed = offset < 0;
    const suffix = completed ? stamp : 'sample-scheduled';
    const stopId = `${prefix}_stop_${suffix}`;
    const startTime = day(offset, 10);
    const completedAt = new Date(startTime.getTime() + 1800000);
    const routeId = `${prefix}_route_${suffix}`;
    nested('serviceStops', stopId, {
      ...site, companyName, address, serviceDate, dateCreated: serviceDate, internalId: `DEMO-STOP-${stamp}`,
      type: 'Recurring Service Stop', recurringServiceStopId, salesAgreementId: agreementId, activeRouteId: routeId,
      tech: techName, techId, estimatedDuration: 30, includeDosages: true, includeReadings: true,
      operationStatus: completed ? 'Finished' : 'Not Finished', billingStatus: 'Not Invoiced',
      ...(completed ? { completedAt, startTime, endTime: completedAt, duration: 30 } : {}),
    });
    nested('activeRoutes', routeId, {
      techId, techName, name: 'Demo service route', date: serviceDate, serviceDate,
      serviceStopsIds: [stopId], order: [{ id: stopId, serviceStopId: stopId, order: 1 }],
      totalStops: 1, finishedStops: completed ? 1 : 0, status: completed ? 'Finished' : 'Not Started',
      ...(completed ? { startTime, endTime: completedAt, durationSeconds: 1800 } : {}),
    });
    if (!completed) continue;
    const stopDataId = `com_sd_${stopId}_${site.bodyOfWaterId}`;
    nested('stopData', stopDataId, {
      ...site, serviceStopId: stopId, userId: techId, date: completedAt, observation: ['Synthetic service visit.'],
      readings: [{ id: 'demo_ph', templateId: ph, bodyOfWaterId: site.bodyOfWaterId, name: 'Demo pH', amount: ['7.2', '7.4', '7.6'][ordinal % 3], UOM: 'pH' }],
      dosages: [{ id: 'demo_chlorine', templateId: chlorine, bodyOfWaterId: site.bodyOfWaterId, name: 'Demo liquid chlorine', amount: ['0.5', '1', '1.5', '2'][ordinal % 4], UOM: 'gal', costCents: 200 }],
    });
    if (ordinal % 7 !== 0) continue;
    addInvoice(stamp, households[ordinal % 4], serviceDate, serviceDate, 'paid', ordinal % 2 === 0);
    addPurchase(stamp, serviceDate);
  }
  return records;
}

function createDevCompanyMockData(db, { projectId, now = () => new Date() }) {
  return async ({ auth, data = {} }) => {
    requireDevProject(projectId);
    if (!auth?.uid) fail('unauthenticated', 'Sign in to generate mock data.');
    const companyId = documentId(data.companyId, 'Company');
    const days = validateHistoryDays(data.days);
    const stamp = now();
    return db.runTransaction(async tx => {
      const company = (await tx.get(db.collection('companies').doc(companyId))).data();
      if (!company || company.ownerId !== auth.uid) fail('permission-denied', 'Only the company owner can generate mock data.');
      await assertCustomerBillingResetIdle(db, tx, companyId);
      const records = makeMockRecords(companyId, company, days, stamp);
      const refs = records.map(({ path }) => db.doc(path));
      const snapshots = await tx.getAll(...refs);
      let created = 0;
      snapshots.forEach((snapshot, index) => {
        if (snapshot.exists) {
          if (snapshot.data().devMockData !== true) fail('already-exists', 'A record conflicts with the mock data. No data was added.');
          return;
        }
        tx.create(refs[index], records[index].data);
        created += 1;
      });
      return { days, created, existing: records.length - created };
    });
  };
}

module.exports = { createDevCompanyMockData, mockCompanyKey, validateHistoryDays, requireDevProject, DEV_PROJECT };
