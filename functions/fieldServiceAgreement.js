const { companyBillingMembership } = require('./billingAccess');
const { documentId, fail, key } = require('./companyActor');
const { chemicalTerms } = require('./recurringChemicalCharges');

const clean = value => typeof value === 'string' ? value.trim() : '';
const estimateTypes = new Set(['serviceagreementestimate', 'serviceestimate', 'startup', 'systemserviceagreementestimateservicestop']);
const templateUseCase = template => template.useCase || template.templateUseCase || template.category;
const matchesRate = (template, oneTime) => !['parts', 'labor', oneTime ? 'recurringService' : 'oneOffJob'].includes(templateUseCase(template));
const isSurvey = stop => [stop.serviceStopTypeUseCaseRawValue, stop.category, stop.typeId, stop.type]
  .some(value => estimateTypes.has(key(value)) || /serviceagreementestimate|serviceestimate|startup|survey/.test(key(value)));

const createFieldServiceAgreement = (db, now = () => new Date()) => async ({ auth, data = {} }) => {
  if (!auth?.uid) fail('unauthenticated', 'Sign in to open the field agreement.');
  const companyId = documentId(data.companyId, 'Company');
  const stopId = documentId(data.serviceStopId, 'Service stop');
  const creating = data.action === 'create';
  if (!creating && data.action !== 'load') fail('invalid-argument', 'Unknown field agreement action.');

  const agreements = db.collection('salesAgreements');
  const company = db.collection('companies').doc(companyId);
  const stopRef = company.collection('serviceStops').doc(stopId);
  const read = async tx => {
    const actor = await companyBillingMembership(db, tx, companyId, auth.uid);
    const has = (...permissions) => actor.administrator || permissions.some(id => actor.permissions.includes(id));
    const office = has('400');
    const field = has('628');
    const canCreate = office || field || has('432');
    const canSend = office || field || has('438');
    if (creating ? !canCreate : !(canCreate || canSend || has('430'))) {
      fail('permission-denied', 'Your role does not allow this service agreement action.');
    }

    const stopDoc = await tx.get(stopRef);
    const stop = stopDoc.data() || {};
    if (!stopDoc.exists || !isSurvey(stop)) fail('not-found', 'This service agreement survey could not be found.');
    if (stop.techId !== auth.uid && !office && !has('244')) {
      fail('permission-denied', 'This survey is assigned to another technician.');
    }

    const response = { canCreate, canSend, templates: [], agreementId: '' };
    const belongsToSurveyCustomer = doc => doc.exists && doc.data().companyId === companyId && doc.data().customerId === stop.customerId;
    for (const id of new Set([stop.serviceAgreementId, stop.salesAgreementId, stop.agreementId].map(clean).filter(id => id && !id.includes('/')))) {
      const linked = await tx.get(agreements.doc(id));
      if (belongsToSurveyCustomer(linked)) return { ...response, agreementId: linked.id };
    }

    const surveyLinks = await Promise.all([
      ...['serviceAgreementEstimateServiceStopId', 'inspectionServiceStopId', 'sourceId'].map(fieldName =>
        tx.get(agreements.where(fieldName, '==', stopId))),
      tx.get(agreements.where('serviceStopIds', 'array-contains', stopId)),
    ]);
    const linked = surveyLinks.flatMap(snapshot => snapshot.docs).filter(belongsToSurveyCustomer)
      .sort((left, right) => (right.data().updatedAt?.toMillis?.() || 0) - (left.data().updatedAt?.toMillis?.() || 0))[0];
    if (linked) {
      if (creating) tx.update(stopRef, { serviceAgreementId: linked.id, serviceAgreementTitle: linked.data().title || 'Service Agreement' });
      return { ...response, agreementId: linked.id };
    }

    const recommendation = stop.fieldEstimateWorkflow?.initialSurveyRecommendation || stop.fieldEstimateWorkflow?.serviceAgreementRecommendation || {};
    const price = Number(recommendation.recommendedPriceCents ?? stop.recommendedServiceAgreementPriceCents ?? stop.fieldRecommendedServiceAgreementPriceCents);
    const rate = recommendation.rateType || stop.recommendedServiceAgreementRateType || 'perMonth';
    const templates = company.collection('termsTemplates');
    if (!creating) {
      if (canCreate && Number.isSafeInteger(price) && price > 0) {
        const snapshot = await tx.get(templates.orderBy('name'));
        response.templates = snapshot.docs
          .filter(doc => matchesRate(doc.data(), rate === 'oneTime'))
          .map(doc => ({ id: doc.id, name: doc.data().name }));
      }
      return { ...response, hasPrice: Number.isSafeInteger(price) && price > 0, oneTime: rate === 'oneTime' };
    }
    if (!Number.isSafeInteger(price) || price <= 0) fail('failed-precondition', 'Save a recommended price on the survey before creating the agreement.');
    if (!['perMonth', 'perVisit', 'oneTime'].includes(rate)) fail('failed-precondition', 'Select a supported price rate on the survey.');
    const oneTime = rate === 'oneTime';
    const cadence = oneTime ? 'oneTime' : data.serviceCadence;
    if (!['weekly', 'twiceWeekly', 'threeTimesWeekly', 'biweekly', 'monthly', 'daily', 'oneTime'].includes(cadence) || (!oneTime && cadence === 'oneTime')) {
      fail('invalid-argument', 'Choose a service frequency.');
    }

    const customerId = documentId(stop.customerId, 'Survey customer');
    const locationId = documentId(stop.serviceLocationId, 'Survey location');
    const templateId = documentId(data.templateId, 'Terms template');
    const templateRef = templates.doc(templateId);
    const [customerDoc, locationDoc, templateDoc, clauses] = await Promise.all([
      tx.get(company.collection('customers').doc(customerId)),
      tx.get(company.collection('serviceLocations').doc(locationId)),
      tx.get(templateRef),
      tx.get(templateRef.collection('terms')),
    ]);
    const location = locationDoc.data() || {};
    if (!customerDoc.exists || !locationDoc.exists || location.customerId !== customerId) {
      fail('failed-precondition', 'The survey needs a service location linked to its customer.');
    }

    const template = templateDoc.data() || {};
    if (!templateDoc.exists || !matchesRate(template, oneTime)) {
      fail('failed-precondition', 'Choose a terms template for this type of service.');
    }
    const termsList = clauses.docs.map(doc => clean(doc.data().description || doc.data().text)).filter(Boolean);
    const terms = [clean(template.content), termsList.map((term, index) => `${index + 1}. ${term}`).join('\n')].filter(Boolean).join('\n\n');
    if (!terms) fail('failed-precondition', 'The selected template needs agreement terms.');

    const customer = customerDoc.data();
    const customerName = [customer.firstName, customer.lastName].filter(Boolean).join(' ') || customer.displayName || stop.customerName || '';
    const title = customerName ? `${customerName} Service Agreement` : 'Service Agreement';
    const description = clean(recommendation.notes || stop.recommendedServiceAgreementNotes);
    const address = location.address || stop.address || {};
    const billingFrequency = oneTime ? 'oneTime' : clean(template.billingFrequency || template.defaultBillingFrequency) || 'monthly';
    const billingFrequencyCount = oneTime ? 1 : Math.max(1, Math.trunc(Number(template.billingFrequencyCount || template.defaultBillingFrequencyCount) || 1));
    const relationshipId = customer.relationshipId || customer.customerCompanyRelationshipId || customer.linkedRelationshipId || '';
    const date = now();
    const draftRef = agreements.doc();
    const chemicalBillingMode = template.chemicalBillingMode || template.defaultChemicalBillingMode || 'includedAll';
    const mixedSelection = template.chemicalBillingMixedSelectionMode || template.defaultChemicalBillingMixedSelectionMode || 'separatelyBilled';
    const chemicals = chemicalTerms({
      chemicalBillingMode,
      chemicalBillingMixedSelectionMode: chemicalBillingMode === 'mixed' ? mixedSelection : '',
      includedChemicalIds: chemicalBillingMode === 'mixed' && mixedSelection === 'included'
        ? template.includedChemicalIds || template.defaultIncludedChemicalIds : [],
      separatelyBilledChemicalIds: chemicalBillingMode === 'mixed' && mixedSelection === 'separatelyBilled'
        ? template.separatelyBilledChemicalIds || template.defaultSeparatelyBilledChemicalIds : [],
    });

    tx.create(draftRef, {
      id: draftRef.id, companyId, companyName: actor.company.name || stop.companyName || '',
      customerId, customerName, email: customer.email || customer.billingEmail || '',
      customerUserId: customer.customerUserId || customer.userId || customer.linkedCustomerUserId ||
        customer.linkedHomeownerUserId || (Array.isArray(customer.linkedCustomerIds) && customer.linkedCustomerIds[0]) || null,
      relationshipId, customerCompanyRelationshipId: relationshipId,
      serviceLocationIds: [locationId],
      serviceLocationSnapshots: [{
        id: locationId, nickName: location.nickName || location.name || '',
        streetAddress: address.streetAddress || '', address02: address.address02 || '',
        city: address.city || '', state: address.state || '', zip: address.zip || address.zipCode || '',
      }],
      title, description, terms, termsList, termsTemplateId: templateId,
      termsTemplateName: template.name || '', termsTemplateDescription: template.description || '',
      sourceType: 'serviceAgreementSurvey', sourceId: stopId, leadId: stop.leadId || '',
      inspectionServiceStopId: stopId, serviceAgreementEstimateServiceStopId: stopId, serviceStopIds: [stopId],
      includeInspectionReport: true, status: 'draft',
      lineItems: [{
        id: 'field-recommendation', sourceType: 'fieldServiceStopRecommendation', sourceId: stopId,
        name: 'Recommended Service Plan', description: description || 'Field recommended service agreement price',
        type: 'service', quantity: 1, unitAmountCents: price, totalAmountCents: price, taxable: false,
      }],
      rateAmountCents: price, subtotalAmountCents: price, taxAmountCents: 0, totalAmountCents: price,
      rateType: rate, serviceCadence: cadence, serviceCadenceCount: 1, billingFrequency, billingFrequencyCount,
      paymentTerms: template.paymentTerms || template.defaultPaymentTerms || 'dueOnReceipt',
      invoiceDeliveryMethod: 'email', manualBillingAutoSendEnabled: false,
      onboardingWorkflowVersion: rate === 'perMonth' && billingFrequency === 'monthly' && billingFrequencyCount === 1 ? 1 : 0,
      ...chemicals,
      chemicalBillingNotes: clean(template.chemicalBillingNotes || template.defaultChemicalBillingNotes),
      billingProfileId: '', billingSubscriptionId: '', includedServices: [], excludedServices: [],
      startDate: date, atWill: true, createdByUserId: auth.uid, createdAt: date, updatedAt: date,
    });
    tx.update(stopRef, { serviceAgreementId: draftRef.id, serviceAgreementTitle: title, serviceAgreementStatus: 'draft' });
    return { ...response, agreementId: draftRef.id };
  };
  return creating ? db.runTransaction(read) : read({ get: ref => ref.get() });
};

module.exports = { createFieldServiceAgreement };
