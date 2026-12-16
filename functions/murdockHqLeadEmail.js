const { FieldValue } = require('firebase-admin/firestore');
const { clean, emailAddress, hash, senderAuthenticated } = require('./emailWorkflowParsing');

const MURDOCK_COMPANY_ID = 'com_b0a2fcda-6eb8-4024-8703-23aa6c53f78e';
const MURDOCK_HQ_LEAD_SENDER = 'noreply@resend.murdockpoolservice.com';
const DETAIL_FIELD = /^(?:[-•]\s*)?(Source|Name|Email|Phone|SMS Consent|Address|Property Type|Services Requested):\s*(.*)$/i;
const DETAIL_END = /^(?:AI Workflow Status|View Lead Details|Powered by)\b/i;
const SOURCE = 'Murdock HQ';

function linkedLeadId(markup) {
  const candidates = markup.matchAll(/https:\/\/(?:www\.)?murdockpoolservice\.com\/hq\/crm\/pipeline\?[^\s"'<>]+/gi);
  for (const [candidate] of candidates) {
    const url = new URL(candidate.replace(/&amp;/gi, '&'));
    const id = url.searchParams.get('lead');
    if (/^[a-z\d_-]{10,80}$/i.test(id || '')) return id;
  }
  return '';
}

function serviceAddress(value) {
  const address = clean(value, 500);
  const match = address.match(/^(.+),\s*([^,]+),\s*([a-z]{2})\s*,?\s*(\d{5}(?:-\d{4})?)$/i);
  return {
    streetAddress: match ? match[1].trim() : address,
    city: match ? match[2].trim() : '',
    state: match ? match[3].toUpperCase() : '',
    zip: match ? match[4] : '',
    latitude: null,
    longitude: null,
  };
}

function murdockHqLead(mail) {
  if (mail.from !== MURDOCK_HQ_LEAD_SENDER
    || !senderAuthenticated(mail.dkim, 'resend.murdockpoolservice.com')
    || !/^(?:🎯\s*)?New Lead:\s*\S/i.test(mail.subject)) return null;

  const details = /(?:^|\n)Lead Details\s*:?\s*\n([\s\S]*)/i.exec(mail.body)?.[1];
  if (!details) return null;
  const fields = new Map();
  let field;
  for (const line of details.split('\n').map(line => line.trim()).filter(Boolean)) {
    if (DETAIL_END.test(line)) break;
    const match = DETAIL_FIELD.exec(line);
    if (match) {
      field = match[1].toLowerCase();
      if (fields.has(field)) return null;
      fields.set(field, match[2]);
    } else if (field && !fields.get(field)) {
      fields.set(field, line);
    }
  }

  const homeownerName = clean(fields.get('name'), 160);
  const homeownerEmail = emailAddress(fields.get('email'));
  const phone = clean(fields.get('phone'), 40);
  const homeownerPhone = /^\+?[\d ().-]+$/.test(phone) && phone.replace(/\D/g, '').length >= 7 ? phone : '';
  if (!homeownerName || (!homeownerEmail && !homeownerPhone)) return null;

  const consent = clean(fields.get('sms consent'), 60);
  return {
    externalId: linkedLeadId(mail.html || '') || linkedLeadId(mail.body),
    leadSource: clean(fields.get('source'), 120) || SOURCE,
    homeownerName,
    homeownerEmail,
    homeownerPhone,
    address: serviceAddress(fields.get('address')),
    propertyType: clean(fields.get('property type'), 120),
    services: clean(fields.get('services requested'), 500),
    smsConsent: /^(?:✅\s*)?yes$/i.test(consent) ? 'Yes'
      : /^(?:❌\s*)?no$/i.test(consent) ? 'No' : '',
  };
}

function writeMurdockHqLead(tx, { company, companyData, message, lead, type, now }) {
  const leadId = 'hosr_murdock_hq_' + hash(company.id + ':' + message.id).slice(0, 40);
  const leadRef = company.firestore.collection('homeownerServiceRequests').doc(leadId);
  const alertId = 'murdock_hq_lead_' + leadId;
  const route = '/company/leads/' + leadId;
  const serviceName = clean(lead.services, 120) || 'Pool service inquiry';
  const notes = [
    'Imported from Murdock HQ.',
    lead.smsConsent && 'SMS consent reported by Murdock HQ: ' + lead.smsConsent,
  ].filter(Boolean).join('\n');
  const writtenAt = FieldValue.serverTimestamp();
  tx.create(leadRef, {
    id: leadId, companyId: company.id, companyName: clean(companyData.name || companyData.companyName, 160),
    status: 'Pending', source: SOURCE, leadSource: lead.leadSource, marketingSource: lead.leadSource,
    requestOrigin: 'murdockHqEmail', externalLeadId: lead.externalId,
    homeownerName: lead.homeownerName, homeownerEmail: lead.homeownerEmail, homeownerPhone: lead.homeownerPhone,
    serviceLocationAddress: lead.address,
    serviceName, serviceDescription: lead.services, serviceType: serviceName,
    leadIntake: { source: 'murdockHqEmail', propertyType: lead.propertyType, serviceType: serviceName },
    creatorId: '', creatorName: SOURCE, customerId: '', homeownerId: '',
    createdAt: writtenAt, updatedAt: writtenAt, dateCompleted: null,
  });
  tx.create(company.collection('leadPrivateNotes').doc(leadId), {
    id: leadId, leadId, companyId: company.id, visibility: 'companyOnly', notes,
    createdAt: writtenAt, updatedAt: writtenAt,
  });
  tx.create(company.collection('alerts').doc(alertId), {
    id: alertId, companyId: company.id, recipientCompanyId: company.id,
    title: 'New Murdock HQ lead', message: 'Open Leads to review the new inquiry.',
    status: 'unread', read: false, severity: 'info', type: 'lead_created',
    source: 'murdockHqEmail', sourceId: leadId, route, targetScope: 'team',
    deliveryTargets: ['web', 'ios'], channels: { dashboard: true, ios: true, push: true },
    hasItem: true, itemId: leadId,
    relatedEntity: {
      type: 'serviceRequest', id: leadId, label: 'Murdock HQ lead', companyId: company.id,
      collectionPath: 'homeownerServiceRequests', webPath: route, companyWebPath: route,
    },
    date: now, createdAt: writtenAt, updatedAt: writtenAt,
  });
  tx.create(message, { type, status: 'accepted', leadId, receivedAt: now });
}

module.exports = { MURDOCK_COMPANY_ID, MURDOCK_HQ_LEAD_SENDER, murdockHqLead, writeMurdockHqLead };
