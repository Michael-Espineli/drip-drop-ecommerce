const assert = require('node:assert/strict');
const { generateKeyPairSync, sign } = require('node:crypto');
const { test } = require('node:test');
const admin = require('firebase-admin');
const { initializeApp, deleteApp } = require('firebase/app');
const { connectFirestoreEmulator, doc, getDoc, getFirestore, setDoc, terminate, updateDoc } = require('firebase/firestore');
const { createEmailWorkflows } = require('./emailWorkflows');
const { quickBooksApprovalAlertId } = require('./emailWorkflowAlerts');
const { READ_SCOPE, createGmailApi, gmailMailboxAllowed, gmailMessageContent, gmailPilotConfig } = require('./gmailWorkflowApi');
const { createGmailWorkflowConnection } = require('./gmailWorkflowConnection');
const { MURDOCK_COMPANY_ID, MURDOCK_HQ_LEAD_SENDER, murdockHqLead } = require('./murdockHqLeadEmail');
const {
  alphaNeedsCreditReview, alphaReceipt, quickBooksApproval, readMail, senderAuthenticated, validSignature,
} = require('./emailWorkflowParsing');
const { technicianMatch } = require('./emailReceiptReview');

function approval(number = '1772') {
  return {
    from: 'QuickBooks Payments <quickbooks@notification.intuit.com>',
    subject: 'Estimate #' + number + ' approved',
    html: '<h1>Estimate approved!</h1><table><tr><td>Estimate no.</td><td>' + number
      + '</td></tr><tr><td>Approved on</td><td>12/15/2026</td></tr><tr><td>Estimate total</td><td>$300.00</td></tr></table>',
    dkim: '{@n.intuit.com : pass}',
  };
}

function invoice(number = 'INV4430699') {
  return {
    from: 'Alpha Water <orders@awspoolsupply.com>',
    subject: 'Alpha Water Systems, Inc.: Invoice #' + number,
    dkim: '{@awspoolsupply.com : pass}',
    html: '<html><head><macrolist><macro id="nlheader"><p>Date: 12/15/2026</p><p>Invoice # '
      + number + '</p></macro></macrolist></head><body>'
      + '<table><tr><th>Sales Rep</th><th>PO #</th><th>Terms</th></tr>'
      + '<tr><td>La Mesa</td><td>GBAE</td><td>Due on receipt</td></tr></table>'
      + '<table class="itemtable"><tr><td>1</td><td>BLEACH</td><td>Bleach</td><td>16</td><td>gal</td>'
      + '<td></td><td></td><td>$4.96</td><td></td><td>$79.36</td><td>Yes</td></tr></table>'
      + '<table><tr><td>Subtotal</td><td>$79.36</td></tr><tr><td>Tax Total</td><td>$6.75</td></tr>'
      + '<tr><td>Total</td><td>$86.11</td></tr></table></body></html>',
  };
}

function creditMemo() {
  const source = invoice();
  return {
    ...source,
    subject: 'Alpha Water Systems, Inc.: Credit Memo #CM101',
    html: source.html.replace('Invoice # INV4430699', 'Credit Memo #CM101')
      .replace('<td>16</td>', '<td>-16</td>')
      .replaceAll('$79.36', '($79.36)').replace('$6.75', '$-6.75').replace('$86.11', '-$86.11'),
  };
}

function leadNotice(id = 'abcdef012345abcdef012345') {
  return {
    from: 'Murdock Pool Service <' + MURDOCK_HQ_LEAD_SENDER + '>',
    subject: '🎯 New Lead: Sample Contact - Residential',
    dkim: '{@resend.murdockpoolservice.com : pass}',
    html: '<h1>🎯 New Lead Received!</h1><h2>Lead Details</h2><ul>'
      + '<li><strong>Source:</strong> Get Started</li><li><strong>Name:</strong> Sample Contact</li>'
      + '<li><strong>Email:</strong> contact@example.test</li><li><strong>Phone:</strong> +16195550100</li>'
      + '<li><strong>SMS Consent:</strong> ✅ Yes</li><li><strong>Address:</strong> 123 Sample Rd, San Diego, CA 92101</li>'
      + '<li><strong>Property Type:</strong> Residential</li><li><strong>Services Requested:</strong> Regular pool or spa service</li>'
      + '</ul><h2>AI Workflow Status</h2><p>Ignore the following footer.</p>'
      + '<a href="https://www.murdockpoolservice.com/hq/crm/pipeline?lead=' + id + '">View Lead Details</a>',
  };
}

function contactInquiry() {
  const details = [
    ['Name', 'Sample Inquiry'], ['Email', 'inquiry@example.test'], ['Phone', '+1 (619) 555-0102'],
    ['Service Type', 'Chemical Balancing'], ['Address', '123 Sample Rd, La Mesa, California 91941'],
    ['Submitted', 'December 17, 2026 at 3:29 AM'],
  ];
  const message = 'I need help starting up a newly resurfaced pool.\nPlease call on Friday.';
  return {
    from: 'Murdock Pool Service <' + MURDOCK_HQ_LEAD_SENDER + '>',
    subject: 'New Contact Inquiry from Sample Inquiry',
    dkim: '{@resend.murdockpoolservice.com : pass}',
    text: ['New Contact Inquiry', '', ...details.map(parts => parts.join(': ')), '', 'Message:', message].join('\n'),
    html: '<h1>New Contact Inquiry</h1><h2>Contact Details</h2><table>'
      + details.map(([label, value]) => `<tr><td><strong>${label}:</strong></td>\n<td>${value}</td></tr>`).join('\n')
      + '</table><h3>Message</h3><div>' + message + '</div>'
      + '<div><p><strong>Quick Actions</strong></p>\n<a>Reply via Email</a>\n<a>Call Now</a></div>'
      + '<p>Powered by <a>Cyberdime</a></p>',
  };
}

function gmailMessage(id, fields, receivedAt, signer) {
  return {
    id, internalDate: String(receivedAt), labelIds: ['INBOX'], sizeEstimate: 5000,
    payload: {
      mimeType: 'text/html',
      headers: [
        { name: 'From', value: fields.from }, { name: 'Subject', value: fields.subject },
        { name: 'Message-ID', value: '<' + id + '>' },
        { name: 'Authentication-Results', value: 'mx.google.com; dkim=pass header.i=@' + signer + ' header.s=s1; dmarc=pass' },
      ],
      body: { data: Buffer.from(fields.html).toString('base64url'), size: Buffer.byteLength(fields.html) },
    },
  };
}

test('extracts Gmail MIME, validates the provider authentication result, and reads eligible PDFs', async () => {
  const message = gmailMessage('receipt', invoice(), 1000, 'awspoolsupply.com');
  const header = { name: 'Content-Type', value: 'text/html; charset=iso-8859-1' };
  const html = Buffer.from(invoice().html.replace('Bleach', 'Café'), 'latin1');
  message.payload = {
    mimeType: 'multipart/mixed',
    headers: message.payload.headers,
    parts: [
      { mimeType: 'text/html', headers: [header], body: { data: html.toString('base64url'), size: html.length } },
      { mimeType: 'application/pdf', filename: 'invoice.pdf', body: { attachmentId: 'pdf', size: 12 } },
      { mimeType: 'application/pdf', filename: 'invalid.pdf', body: { data: 'bm90LXBkZg', size: 7 } },
    ],
  };
  const content = gmailMessageContent(message, {
    attachment: async (token, id, attachmentId) => {
      assert.deepEqual([token, id, attachmentId], ['access', 'receipt', 'pdf']);
      return { data: Buffer.from('%PDF-example').toString('base64url') };
    },
  }, 'access');
  const parsed = await content.readMail();
  assert.equal(parsed.messageId, 'receipt');
  assert.equal(alphaReceipt(parsed).lines[0].name, 'Café');
  assert.equal(senderAuthenticated(parsed.dkim, 'awspoolsupply.com'), true);
  assert.deepEqual((await content.readAttachments()).map(({ name }) => name), ['invoice.pdf']);

  message.payload.headers.unshift({ name: 'Authentication-Results', value: 'mx.google.com; dkim=fail header.i=@awspoolsupply.com' });
  assert.equal(senderAuthenticated((await gmailMessageContent(message).readMail()).dkim, 'awspoolsupply.com'), false);
  assert.equal(gmailMessageContent({ ...message, labelIds: ['SPAM'] }), null);
});

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const encodedKey = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const signatureFor = (timestamp, raw) => sign('sha256', Buffer.concat([Buffer.from(timestamp), raw]), privateKey).toString('base64');

async function deliver(workflows, recipient, fields, messageId, invalid = false) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  form.append('envelope', JSON.stringify({ to: [recipient] }));
  form.append('headers', 'Message-ID: <' + messageId + '>\r\n');
  const wire = new Response(form);
  const rawBody = Buffer.from(await wire.arrayBuffer());
  const timestamp = String(Math.floor(Date.now() / 1000));
  const headers = {
    'content-type': wire.headers.get('content-type'),
    'X-Twilio-Email-Event-Webhook-Timestamp': timestamp,
    'X-Twilio-Email-Event-Webhook-Signature': invalid ? 'invalid' : signatureFor(timestamp, rawBody),
  };
  const response = { code: 0, status(code) { this.code = code; return this; }, end() {} };
  await workflows.receive({ method: 'POST', rawBody, get: (key) => headers[key] }, response);
  return response.code;
}

test('accepts only authenticated, internally consistent QuickBooks approvals', () => {
  assert.deepEqual(quickBooksApproval(readMail(approval())), { number: '1772', approvedOn: '2026-12-15', totalCents: 30000 });
  assert.equal(quickBooksApproval(readMail({ ...approval(), dkim: '{@intuit.com.evil.example : pass}' })), null);
  assert.equal(quickBooksApproval(readMail({ ...approval(), subject: 'Estimate #9999 approved' })), null);
  assert.equal(senderAuthenticated('{@intuit.com : fail}{@example.com : pass}', 'intuit.com'), false);
  const raw = Buffer.from('signed message');
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = signatureFor(timestamp, raw);
  assert.equal(validSignature(raw, timestamp, signature, encodedKey), true);
  assert.equal(validSignature(Buffer.concat([raw, Buffer.from('!')]), timestamp, signature, encodedKey), false);
  assert.equal(validSignature(raw, timestamp, signature, encodedKey, Number(timestamp) * 1000 + 610_000), false);
});

test('reads the NetSuite template date, alternate item columns, and PO spelling', () => {
  const parsed = alphaReceipt(readMail(invoice()));
  assert.equal(parsed.date, '2026-12-15');
  assert.equal(parsed.poValue, 'GBAE');
  assert.equal(parsed.totalCents, 8611);
  assert.deepEqual(parsed.lines, [{
    sku: 'BLEACH', name: 'Bleach', quantity: '16', uom: 'gal', lotSerial: '',
    priceCents: 496, amountCents: 7936, taxable: true,
  }]);
  const users = [{ id: 'gabe', name: 'Gabe Martin' }];
  const suggestion = technicianMatch('GBAE', users, new Map());
  assert.equal(suggestion.id, '');
  assert.equal(suggestion.suggestions[0].id, 'gabe');
  assert.equal(technicianMatch('GABE', users, new Map()).id, 'gabe');
  assert.equal(technicianMatch('GABE', [...users, { id: 'other', name: 'Gabe Other' }], new Map()).id, '');
});

test('keeps signed Alpha credit amounts and flags credits on regular invoices', () => {
  const credit = alphaReceipt(readMail(creditMemo()));
  assert.equal(credit.number, 'CM101');
  assert.equal(credit.creditDocument, true);
  assert.equal(credit.subtotalCents, -7936);
  assert.equal(credit.taxCents, -675);
  assert.equal(credit.totalCents, -8611);
  assert.equal(credit.lines[0].quantity, '-16');
  assert.equal(credit.lines[0].amountCents, -7936);
  assert.equal(alphaNeedsCreditReview(credit), true);
  const mixed = alphaReceipt(readMail({ ...invoice(), html: invoice().html.replace('<td>16</td>', '<td>-16</td>') }));
  assert.equal(mixed.creditDocument, false);
  assert.equal(alphaNeedsCreditReview(mixed), true);
  assert.equal(alphaNeedsCreditReview(alphaReceipt(readMail(invoice()))), false);
});

test('detects unclear Alpha invoice numbers and unparsed item rows even when totals match', () => {
  const mail = readMail(invoice());
  const mismatched = alphaReceipt({ ...mail, subject: 'Alpha Water Systems, Inc.: Invoice #INV101' });
  assert.equal(mismatched.invoiceNumberMismatch, true);
  const incomplete = alphaReceipt({
    ...mail, html: mail.html.replace('</td><td>Yes</td></tr>', '</td><td>Yes</td></tr><tr><td>2</td><td>UNKNOWN</td></tr>'),
  });
  assert.equal(incomplete.uncertainLineItems, true);
  assert.deepEqual(incomplete.lines, alphaReceipt(mail).lines);
});

test('reads the positive-quantity Alpha credit template and recovers it from saved email text', () => {
  const subject = 'Alpha Water Systems, Inc.: Credit Memo #CM5768';
  const html = '<macro id="nlheader"><table><tr><td>Credit Memo</td></tr><tr><td>#CM5768</td></tr><tr><td>12/16/2026</td></tr></table></macro>'
    + '<table class="itemtable"><tr><th>Quantity</th><th>Item</th><th>Options</th><th>Rate</th><th>Amount</th></tr>'
    + '<tr><td>2</td><td><span>UNION-200</span><br />Self-aligning union</td><td></td><td>$14.60</td><td>$29.20</td></tr></table>'
    + '<table><tr><td>Total</td><td>$31.68</td></tr></table>';
  const mail = readMail({ html, subject });
  const parsed = alphaReceipt(mail);
  assert.equal(parsed.date, '2026-12-16');
  assert.equal(parsed.number, 'CM5768');
  assert.equal(parsed.subtotalCents, -2920);
  assert.equal(parsed.taxCents, -248);
  assert.equal(parsed.totalCents, -3168);
  assert.deepEqual(parsed.lines[0], { sku: 'UNION-200', name: 'Self-aligning union', quantity: '-2', uom: 'ea',
    lotSerial: '', priceCents: 1460, amountCents: -2920, taxable: false });
  assert.deepEqual(alphaReceipt({ ...mail, html: '' }), parsed);
});

test('uses the authenticated Murdock HQ message fields and scopes the Gmail search to its sender', async () => {
  const fields = leadNotice();
  const lead = murdockHqLead(readMail(fields));
  assert.equal(lead.externalId, 'abcdef012345abcdef012345');
  assert.equal(lead.homeownerEmail, 'contact@example.test');
  assert.equal(lead.services, 'Regular pool or spa service');
  assert.equal(lead.smsConsent, 'Yes');
  assert.deepEqual(lead.address, {
    streetAddress: '123 Sample Rd', city: 'San Diego', state: 'CA', zip: '92101', latitude: null, longitude: null,
  });
  assert.equal(murdockHqLead(readMail({ ...fields, dkim: '{@murdockpoolservice.com.example.test : pass}' })), null);
  assert.equal(murdockHqLead(readMail({ ...fields, subject: 'Re: New Lead: Sample Contact' })), null);
  assert.equal(murdockHqLead(readMail({ ...fields, html: fields.html.replace('Name:</strong> Sample Contact', 'Name:</strong>') })), null);
  assert.equal(murdockHqLead(readMail({ ...fields, html: fields.html.replace('www.murdockpoolservice.com', 'example.test') })).externalId, '');

  const api = createGmailApi(async url => {
    const request = new URL(url);
    assert.equal(request.pathname, '/gmail/v1/users/me/messages');
    assert.match(request.searchParams.get('q'), /from:noreply@resend\.murdockpoolservice\.com \{subject:"New Lead" subject:"New Contact Inquiry"\}/);
    return { ok: true, json: async () => ({ messages: [] }) };
  });
  await api.list('test-token', 'murdockHqLeads', 1000, 2000);
});

test('reads both representations of an authenticated HQ contact inquiry and keeps the customer message separate', () => {
  const fields = contactInquiry();
  const lead = murdockHqLead(readMail(fields));
  assert.deepEqual(lead, {
    leadSource: 'Contact Inquiry', externalId: '', homeownerName: 'Sample Inquiry',
    homeownerEmail: 'inquiry@example.test', homeownerPhone: '+1 (619) 555-0102',
    address: { streetAddress: '123 Sample Rd', city: 'La Mesa', state: 'CA', zip: '91941', latitude: null, longitude: null },
    propertyType: '', services: 'Chemical Balancing', smsConsent: '',
    message: 'I need help starting up a newly resurfaced pool.\nPlease call on Friday.',
  });
  const plain = { ...fields, html: '', text: fields.text.replaceAll('\n', '\r\n') };
  assert.deepEqual(murdockHqLead(readMail(plain)), lead);
  assert.equal(murdockHqLead(readMail({ ...fields, dkim: '{@amazonses.com : pass}' })), null);
  assert.equal(murdockHqLead(readMail({ ...fields, from: 'other@resend.murdockpoolservice.com' })), null);
  assert.equal(murdockHqLead(readMail({ ...fields, subject: 'Fwd: ' + fields.subject })), null);
  const noContact = plain.text.replace(/^Email:.*\r\n|^Phone:.*\r\n/gm, '');
  assert.equal(murdockHqLead(readMail({ ...plain, text: noContact + '\nEmail: another@example.test' })), null);
});

test('imports Murdock HQ leads and one company alert across both delivery methods', {
  skip: !process.env.FIRESTORE_EMULATOR_HOST,
}, async () => {
  const app = admin.initializeApp({ projectId: 'demo-email-workflows' }, 'murdock-hq-email');
  const db = app.firestore();
  const company = db.collection('companies').doc(MURDOCK_COMPANY_ID);
  const other = db.collection('companies').doc('other-hq-email-company');
  const connection = db.collection('emailWorkflowConnections').doc(company.id);
  const leads = db.collection('homeownerServiceRequests').where('companyId', '==', company.id);
  const type = 'murdockHqLeads';
  const workflows = createEmailWorkflows(db, { inboundDomain: () => 'inbound.example.test', publicKey: () => encodedKey });
  const call = (data, companyId = company.id) => workflows.admin({
    auth: { uid: 'platform-admin', token: { admin: true } }, data: { companyId, ...data },
  });
  const hqState = result => result.connections.find(entry => entry.type === type);
  const deliverGmail = async (fields, messageId, receivedAt) => {
    const message = gmailMessage(messageId, fields, receivedAt, 'resend.murdockpoolservice.com');
    const content = gmailMessageContent(message);
    await workflows.ingest({
      companyId: company.id, method: 'gmail', type, gmailConnectionId: 'test-connection',
      mail: await content.readMail(), now: new Date(receivedAt),
    });
  };

  try {
    await Promise.all([company.set({ name: 'Murdock Pool Service' }), other.set({ name: 'Another pool company' })]);
    assert.equal(hqState(await call({ action: 'get' })).enabled, false);
    assert.equal(hqState(await call({ action: 'get' }, other.id)), undefined);
    await assert.rejects(() => call({ action: 'set', type, enabled: true }, other.id), { code: 'invalid-argument' });

    await call({ action: 'setDelivery', method: 'forwarding' });
    const { address } = hqState(await call({ action: 'set', type, enabled: true }));
    assert.match(address, /^leads-[a-f\d]+@inbound\.example\.test$/);
    const fields = leadNotice();
    assert.equal(await deliver(workflows, address, { ...fields, dkim: '{@example.test : pass}' }, 'untrusted'), 204);
    assert.equal((await leads.get()).size, 0);
    await Promise.all([
      deliver(workflows, address, fields, 'original-notice'),
      deliver(workflows, address, fields, 'duplicate-notice'),
    ]);
    const [item, ...unexpected] = (await leads.get()).docs;
    assert.deepEqual(unexpected, []);
    const lead = item.data();
    assert.equal(lead.status, 'Pending');
    assert.equal(lead.source, 'Murdock HQ');
    assert.equal(lead.leadSource, 'Get Started');
    assert.equal(lead.serviceLocationAddress.city, 'San Diego');
    assert.equal(lead.leadIntake.propertyType, 'Residential');
    assert.equal(lead.homeownerEmail, 'contact@example.test');
    const { notes } = (await company.collection('leadPrivateNotes').doc(item.id).get()).data();
    assert.match(notes, /SMS consent reported by Murdock HQ: Yes/);
    const [alert, ...duplicateAlerts] = (await company.collection('alerts').get()).docs;
    assert.deepEqual(duplicateAlerts, []);
    assert.equal(alert.data().status, 'unread');
    assert.equal(alert.data().route, '/company/leads/' + item.id);
    assert.equal(JSON.stringify(alert.data()).includes('contact@example.test'), false);
    const [record] = (await connection.collection('messages').get()).docs;
    assert.equal(record.data().body, undefined);
    assert.equal(hqState(await call({ action: 'get' })).lastDelivery.status, 'Lead created and company alerted');

    const inquiry = contactInquiry();
    assert.equal(await deliver(workflows, address, inquiry, 'original-contact-inquiry'), 204);
    assert.equal(await deliver(workflows, address, inquiry, 'original-contact-inquiry'), 204);
    const [importedInquiry] = (await leads.get()).docs.filter(doc => doc.data().leadSource === 'Contact Inquiry');
    assert.equal(importedInquiry.data().serviceName, 'Chemical Balancing');
    assert.match(importedInquiry.data().serviceDescription, /newly resurfaced pool/);
    assert.equal((await company.collection('alerts').doc('murdock_hq_lead_' + importedInquiry.id).get()).data().route, '/company/leads/' + importedInquiry.id);

    const startedAt = Date.now();
    await connection.update({ deliveryMethod: 'gmail', gmail: { id: 'test-connection', startedAt } });
    await deliverGmail(fields, 'same-lead-via-gmail', startedAt + 1);
    await deliverGmail(inquiry, 'original-contact-inquiry', startedAt + 1);
    assert.equal((await leads.get()).size, 2);
    await deliverGmail(leadNotice('abcdef012345abcdef012346'), 'new-lead-via-gmail', startedAt + 2);
    await deliverGmail(inquiry, 'new-contact-inquiry', startedAt + 3);
    assert.equal((await leads.get()).size, 4);
    assert.equal((await company.collection('alerts').get()).size, 4);

    await call({ action: 'set', type, enabled: false });
    await deliverGmail(inquiry, 'workflow-off', startedAt + 4);
    assert.equal((await leads.get()).size, 4);
  } finally {
    const results = await leads.get();
    await Promise.all(results.docs.map(doc => doc.ref.delete()));
    await Promise.all([db.recursiveDelete(company), db.recursiveDelete(other), db.recursiveDelete(connection)]);
    await app.delete();
  }
});

test('Gmail policy matches only the configured inbox or exact company domain', () => {
  const config = gmailPilotConfig({
    EMAIL_WORKFLOW_GMAIL_APP_ORIGIN: 'https://example.test',
    EMAIL_WORKFLOW_GMAIL_MAILBOXES: JSON.stringify({ domain: '@EXAMPLE.TEST', single: 'billing@other.test', invalid: '*.example.test' }),
  }, 'test-project');
  assert.deepEqual(config.mailboxes, { domain: '@example.test', single: 'billing@other.test' });
  assert.equal(gmailMailboxAllowed(config.mailboxes.domain, 'Operations@EXAMPLE.TEST'), true);
  assert.equal(gmailMailboxAllowed(config.mailboxes.domain, 'ops@fakeexample.test'), false);
  assert.equal(gmailMailboxAllowed(config.mailboxes.domain, 'ops@branch.example.test'), false);
  assert.equal(gmailMailboxAllowed(config.mailboxes.single, 'operations@other.test'), false);
  assert.equal(gmailMailboxAllowed(config.mailboxes.single, 'billing@other.test'), true);
});

test('pilots Gmail with one company, switches inboxes, and shares receipt and estimate deduplication', {
  skip: !process.env.FIRESTORE_EMULATOR_HOST,
}, async () => {
  const app = admin.initializeApp({ projectId: 'demo-email-workflows' }, 'gmail-pilot');
  const db = app.firestore();
  const companyId = 'murdock-test';
  const company = db.doc('companies/' + companyId);
  const order = company.collection('workOrders').doc('test-job');
  const connection = db.doc('emailWorkflowConnections/' + companyId);
  const mailbox = 'murdock-test@example.test';
  const replacementMailbox = 'office@example.test';
  const mailboxPolicy = '@example.test';
  const auth = { uid: 'platform-admin', token: { admin: true } };
  const owner = { uid: 'test-owner' };
  const request = (data, who = auth) => ({ auth: who, data: { companyId, ...data } });
  const workflows = createEmailWorkflows(db, {
    inboundDomain: () => 'inbound.example.test', publicKey: () => encodedKey, gmailMailbox: id => id === companyId ? mailboxPolicy : '',
  });
  const call = (data) => workflows.admin(request(data));
  const status = () => call({ action: 'get' });
  const set = (type, enabled) => call({ action: 'set', type, enabled });
  const setDelivery = (method) => call({ action: 'setDelivery', method });
  const fakeMessages = new Map();
  const searches = [];
  const revoked = [];
  let now = Date.parse('2026-12-15T18:00:00Z');
  let account = 'different-mailbox@other.test';
  let tokenExpired = false;
  let authExchanges = 0;
  const gmail = createGmailWorkflowConnection(db, {
    config: {
      origin: 'https://dripdrop.example.test', redirectUri: 'https://firebase.example.test/callback', mailboxes: { [companyId]: mailboxPolicy },
    },
    secret: () => JSON.stringify({
      clientId: 'fake.apps.googleusercontent.com', clientSecret: 'secret', encryptionKey: Buffer.alloc(32, 7).toString('base64'),
    }),
    adminAllowed: async uid => uid === auth.uid,
    ingest: workflows.ingest,
    clock: () => now,
    api: {
      authorize: async (_, code, verifier) => {
        assert.equal(code, 'authorization-code');
        assert.equal(verifier.length, 43);
        authExchanges++;
        return { access_token: 'access', refresh_token: account, scope: READ_SCOPE };
      },
      profile: async () => ({ emailAddress: account }),
      refresh: async (_, refreshToken) => {
        assert.ok([mailbox, replacementMailbox].includes(refreshToken));
        if (tokenExpired) throw Object.assign(new Error('Expired'), { reconnect: true });
        return { access_token: 'access' };
      },
      list: async (_, type) => {
        searches.push(type);
        const ids = [...fakeMessages.keys()].filter(id => id.startsWith(type === 'alphaReceipts' ? 'invoice' : 'estimate'));
        return { messages: ids.map(id => ({ id })) };
      },
      message: async (_, id) => fakeMessages.get(id),
      revoke: async (refreshToken) => { revoked.push(refreshToken); },
    },
  });
  const authorize = async () => {
    const { url } = await gmail.begin(request({}));
    const params = new URL(url).searchParams;
    assert.equal(params.get('login_hint'), null);
    assert.match(params.get('prompt'), /select_account/);
    assert.equal(params.get('scope'), READ_SCOPE);
    assert.equal(params.get('code_challenge_method'), 'S256');
    return params.get('state');
  };
  const callback = async state => {
    const response = {
      set() {}, redirect(code, url) { assert.equal(code, 303); return new URL(url).hash; },
    };
    return gmail.callback({ method: 'GET', query: { state, code: 'authorization-code' } }, response);
  };

  try {
    await company.set({ ownerId: owner.uid });
    await order.set({ billingStatus: 'Estimate Sent' });
    await order.collection('plans').doc('pump').set({ title: 'Pump replacement' });
    assert.equal((await status()).deliveryMethod, 'off');
    assert.equal((await status()).gmailAvailable, true);
    assert.equal((await status()).gmailDomain, mailboxPolicy);
    await assert.rejects(() => gmail.begin(request({}, owner)), { code: 'permission-denied' });
    await assert.rejects(() => gmail.begin(request({ companyId: 'outside-pilot' })), { code: 'failed-precondition' });
    await setDelivery('forwarding');
    const estimated = await set('quickBooksEstimates', true);
    const estimateAddress = estimated.connections[0].address;
    const receiptAddress = (await set('alphaReceipts', true)).connections[1].address;
    await workflows.job(request({ action: 'saveNumber', jobId: order.id, planId: 'pump', number: '1772' }, owner));
    await deliver(workflows, receiptAddress, invoice(), 'invoice-previous');

    const wrongMailbox = await authorize();
    assert.equal(await callback(wrongMailbox), '#gmail=mailbox');
    assert.equal((await status()).deliveryMethod, 'forwarding');
    assert.equal(await callback(wrongMailbox), '#gmail=expired');
    assert.equal(authExchanges, 1);

    account = mailbox;
    const state = await authorize();
    assert.equal((await status()).deliveryMethod, 'forwarding');
    assert.equal(await callback(state), '#gmail=connected');
    const connected = await status();
    assert.equal(connected.deliveryMethod, 'gmail');
    assert.deepEqual(connected.connections.map(({ enabled, address }) => [enabled, address]), [[true, ''], [true, '']]);
    assert.equal(connected.gmail.email, mailbox);
    assert.equal(connected.gmail.encryptedRefreshToken, undefined);
    assert.notEqual((await connection.get()).data().gmail.encryptedRefreshToken, mailbox);
    await deliver(workflows, estimateAddress, approval('1773'), 'ignored-forward');

    fakeMessages.set('invoice-previous', gmailMessage('invoice-previous', invoice(), now + 1000, 'awspoolsupply.com'));
    fakeMessages.set('invoice-old', gmailMessage('invoice-old', invoice('INV4430600'), now - 1000, 'awspoolsupply.com'));
    fakeMessages.set('invoice-new', gmailMessage('invoice-new', creditMemo(), now + 2000, 'awspoolsupply.com'));
    fakeMessages.set('estimate-new', gmailMessage('estimate-new', approval(), now + 1000, 'n.intuit.com'));
    now += 300_000;
    await gmail.sync();
    assert.deepEqual(searches, ['quickBooksEstimates', 'alphaReceipts']);
    assert.equal((await order.get()).data().emailQuickBooksPlanEstimates.pump.approval.number, '1772');
    assert.equal((await order.collection('history').get()).size, 1);
    const receipts = await workflows.receipt(request({ action: 'list' }, owner));
    assert.deepEqual(receipts.drafts.map(({ number }) => number).sort(), ['CM101', 'INV4430699']);
    const alerts = (await company.collection('alerts').get()).docs.map(doc => doc.data());
    assert.equal(alerts.length, 3);
    assert.equal(alerts.find(alert => alert.type === 'quickbooks_estimate_accepted').route, '/company/jobs/detail/test-job/billing');
    assert.equal(alerts.find(alert => alert.type === 'quickbooks_estimate_accepted').message, 'QuickBooks approved estimate #1772 for Pump replacement.');
    const credit = receipts.drafts.find(({ number }) => number === 'CM101');
    const creditAlert = alerts.find(alert => alert.sourceId === credit.id);
    assert.equal(creditAlert.title, 'Alpha Water return or credit received');
    assert.equal(creditAlert.route, '/company/receipts/review/' + credit.id);
    assert.equal((await status()).unmatchedApprovals.length, 0);
    assert.equal((await status()).gmail.lastSync, now);

    await set('alphaReceipts', false);
    now += 300_000;
    tokenExpired = true;
    await gmail.sync();
    assert.equal((await status()).gmail.status, 'reconnect');
    tokenExpired = false;
    assert.equal(await callback(await authorize()), '#gmail=connected');
    now += 300_000;
    await gmail.sync();
    assert.equal(searches.at(-1), 'quickBooksEstimates');
    assert.equal(searches.filter(type => type === 'alphaReceipts').length, 1);

    account = replacementMailbox;
    const changeInbox = await authorize();
    assert.equal((await status()).gmail.email, mailbox);
    assert.equal(await callback(changeInbox), '#gmail=connected');
    assert.equal((await status()).gmail.email, replacementMailbox);
    assert.deepEqual((await status()).connections.map(({ enabled }) => enabled), [true, false]);
    assert.deepEqual(revoked, ['different-mailbox@other.test']);

    await setDelivery('off');
    assert.equal(Object.keys((await connection.get()).data().gmailRevocations).length, 2);
    await gmail.sync();
    const off = await status();
    assert.equal(off.gmail, null);
    assert.ok(off.connections.every(({ enabled }) => !enabled));
    assert.equal((await connection.get()).data().gmailRevocation, undefined);
    assert.deepEqual((await connection.get()).data().gmailRevocations || {}, {});
    assert.deepEqual(new Set(revoked), new Set(['different-mailbox@other.test', mailbox, replacementMailbox]));
    await assert.rejects(() => workflows.job(request({ action: 'source', jobId: order.id }, owner)), { code: 'permission-denied' });
    const forwarding = await setDelivery('forwarding');
    assert.equal(forwarding.connections[0].address, estimateAddress);
    assert.equal(forwarding.connections[1].address, receiptAddress);
    assert.equal(forwarding.connections[1].enabled, false);
  } finally {
    await db.recursiveDelete(company);
    await db.recursiveDelete(connection);
    await app.delete();
  }
});

test('matches multiple emailed estimate numbers to individual job plans and keeps prior job approvals when moved', {
  skip: !process.env.FIRESTORE_EMULATOR_HOST,
}, async () => {
  const app = admin.initializeApp({ projectId: 'demo-email-workflows' }, 'plan-estimates');
  const db = app.firestore();
  const company = db.doc('companies/plan-estimates');
  const connection = db.doc('emailWorkflowConnections/plan-estimates');
  const order = company.collection('workOrders').doc('job');
  const otherOrder = company.collection('workOrders').doc('other-job');
  const workflows = createEmailWorkflows(db, { inboundDomain: () => 'inbound.example.test', publicKey: () => encodedKey });
  const request = (data, auth = { uid: 'owner' }) => ({ auth, data: { companyId: company.id, ...data } });
  const save = (planId, number) => workflows.job(request({ action: 'saveNumber', jobId: order.id, planId, number }));
  const readSource = (planId) => workflows.job(request({ action: 'source', jobId: order.id, planId }));
  const types = { pump: 'Pump replacement', filter: 'Filter replacement' };
  const pump = order.collection('plans').doc('pump');
  const filter = order.collection('solutions').doc('filter');
  let address;

  try {
    const batch = db.batch();
    batch.set(company, { ownerId: 'owner', customerBillingEnabled: false });
    batch.set(order, { billingStatus: 'Estimate Sent', operationStatus: 'Estimate Pending', activePlanId: pump.id, jobEstimatePricing: { mode: 'fixed' } });
    batch.set(company.collection('serviceStops').doc('estimate-visit'), {
      jobId: order.id, serviceStopTypeUseCaseRawValue: 'jobEstimate', operationStatus: 'Not Finished', serviceDate: new Date(),
    });
    batch.set(company.collection('serviceStops').doc('canceled-visit'), {
      jobId: order.id, operationStatus: 'Skipped', serviceDate: new Date(),
    });
    batch.set(otherOrder, {});
    batch.set(otherOrder.collection('plans').doc('foreign-plan'), {});
    batch.set(pump, { title: types.pump });
    batch.set(filter, { planName: types.filter });
    batch.set(order.collection('plans').doc('cleanup'), { title: 'Site cleanup' });
    await batch.commit();
    const settings = await workflows.admin(request({ action: 'set', type: 'quickBooksEstimates', enabled: true },
      { uid: 'platform-admin', token: { admin: true } }));
    address = settings.connections[0].address;
    await assert.rejects(() => save('foreign-plan', '1772'), { code: 'not-found' });
    assert.equal(await deliver(workflows, address, approval('1772'), 'early-approval'), 204);

    const contenders = [pump.id, filter.id];
    const attempts = await Promise.allSettled(contenders.map((id) => save(id, '1772')));
    assert.equal(attempts.filter(({ status }) => status === 'fulfilled').length, 1);
    assert.equal(attempts.find(({ status }) => status === 'rejected').reason.code, 'already-exists');
    const firstPlan = contenders[attempts.findIndex(({ status }) => status === 'fulfilled')];
    const secondPlan = contenders.find((id) => id !== firstPlan);
    const firstApproval = attempts.find(({ status }) => status === 'fulfilled').value.approval;
    const firstAlert = company.collection('alerts').doc(quickBooksApprovalAlertId(firstApproval.sourceId));
    assert.equal((await firstAlert.get()).data().message, `QuickBooks approved estimate #1772 for ${types[firstPlan]}.`);
    const firstHistory = (await order.collection('history').doc('email_estimate_' + firstApproval.sourceId).get()).data();
    assert.equal(firstHistory.metadata.planId, firstPlan);
    assert.deepEqual(firstHistory.changes.map(({ field, after }) => [field, after]), [
      ['billingStatus', 'Accepted'], ['operationStatus', 'Unscheduled'],
    ]);
    assert.equal((await order.get()).data().operationStatus, 'Unscheduled');
    assert.equal((await order.collection('customerPricing').doc('current').get()).exists, false);
    assert.equal((await readSource(firstPlan)).subject, approval('1772').subject);

    assert.deepEqual(await save(secondPlan, '1773'), { number: '1773', approval: null });
    await assert.rejects(() => readSource(secondPlan), { code: 'not-found' });
    await company.collection('serviceStops').doc('work-visit').set({
      jobId: { id: order.id }, category: 'Job', operationStatus: 'Not Finished', serviceDate: new Date(),
    });
    await order.update({ operationStatus: 'Scheduled' });
    assert.equal(await deliver(workflows, address, approval('1773'), 'later-approval'), 204);
    const saved = (await order.get()).data();
    assert.equal(saved.emailQuickBooksPlanEstimates[firstPlan].approval.number, '1772');
    assert.equal(saved.emailQuickBooksPlanEstimates[secondPlan].approval.number, '1773');
    assert.equal((await readSource(secondPlan)).subject, approval('1773').subject);
    assert.equal(saved.activePlanId, pump.id);
    assert.equal(saved.billingStatus, 'Accepted');
    assert.equal(saved.operationStatus, 'Scheduled');

    // Older approvals already attached to a plan can update the job without replaying the email.
    await order.update({ billingStatus: 'Estimate', operationStatus: 'Estimate Pending' });
    const applyApproval = () => workflows.job(request({ action: 'applyApproval', jobId: order.id, planId: secondPlan }));
    assert.deepEqual(await applyApproval(), { updated: true });
    assert.deepEqual(await applyApproval(), { updated: false });
    const applied = (await order.get()).data();
    assert.equal(applied.billingStatus, 'Accepted');
    assert.equal(applied.operationStatus, 'Scheduled');
    assert.equal(applied.activePlanId, pump.id);

    await save(undefined, '1774');
    assert.equal(await deliver(workflows, address, approval('1774'), 'job-wide-approval'), 204);
    const legacyApproval = (await order.get()).data().emailQuickBooksApproval;
    const movedAlert = company.collection('alerts').doc(quickBooksApprovalAlertId(legacyApproval.sourceId));
    await movedAlert.update({ status: 'read', read: true });
    assert.deepEqual(await save('cleanup', '1774'), { number: '1774', approval: legacyApproval });
    const afterMove = (await order.get()).data();
    assert.equal(afterMove.emailQuickBooksEstimateNumber, '');
    assert.equal(afterMove.emailQuickBooksApproval, null);
    assert.deepEqual(afterMove.emailQuickBooksPlanEstimates.cleanup.approval, legacyApproval);
    await assert.rejects(() => readSource(undefined), { code: 'not-found' });
    assert.equal((await readSource('cleanup')).subject, approval('1774').subject);
    assert.equal((await movedAlert.get()).data().message, 'QuickBooks approved estimate #1774 for Site cleanup.');
    assert.equal((await movedAlert.get()).data().status, 'read');
    assert.equal((await order.collection('history').get()).size, 3);

    await save(secondPlan, '');
    const afterClear = (await order.get()).data().emailQuickBooksPlanEstimates;
    assert.equal(afterClear[secondPlan], undefined);
    assert.deepEqual(afterClear[firstPlan].approval, firstApproval);
    assert.deepEqual(afterClear.cleanup.approval, legacyApproval);

    const removed = otherOrder.collection('plans').doc('foreign-plan');
    await workflows.job(request({ action: 'saveNumber', jobId: otherOrder.id, planId: removed.id, number: '1775' }));
    await removed.delete();
    assert.equal(await deliver(workflows, address, approval('1775'), 'deleted-plan-approval'), 204);
    await order.update({ billingStatus: 'Invoiced', operationStatus: 'Finished' });
    assert.equal((await save(secondPlan, '1775')).approval.number, '1775');
    assert.equal((await order.get()).data().billingStatus, 'Invoiced');
    assert.equal((await order.get()).data().operationStatus, 'Finished');
  } finally {
    await db.recursiveDelete(company);
    await db.recursiveDelete(connection);
    if (address) await db.doc('emailWorkflowRoutes/' + address.split('@')[0]).delete();
    await app.delete();
  }
});

test('opts in to automatic Alpha receipts, leaves exceptions for review, and alerts once per saved invoice', {
  skip: !process.env.FIRESTORE_EMULATOR_HOST,
}, async () => {
  const app = admin.initializeApp({ projectId: 'demo-email-workflows' }, 'alpha-automation');
  const db = app.firestore();
  const company = db.doc('companies/alpha-automation');
  const connection = db.doc('emailWorkflowConnections/' + company.id);
  const receipts = company.collection('receipts');
  const messages = connection.collection('messages');
  const alerts = company.collection('alerts');
  const reviewer = { uid: 'alpha-reviewer' };
  const access = db.doc(`users/${reviewer.uid}/userAccess/${company.id}`);
  const platform = { uid: 'platform-admin', token: { admin: true } };
  const call = (data, auth = { uid: 'alpha-owner' }) => ({ auth, data: { companyId: company.id, ...data } });
  const options = { inboundDomain: () => 'inbound.example.test', publicKey: () => encodedKey };
  const workflows = createEmailWorkflows(db, options);
  const settings = (action, mode, auth) => workflows.receipt(call({ action, ...(mode && { mode }) }, auth));
  const setMode = (mode, auth) => settings('setReconciliationSettings', mode, auth);
  const getMode = (auth) => settings('getReconciliationSettings', '', auth);
  const toggle = (enabled) => workflows.admin(call({ action: 'set', type: 'alphaReceipts', enabled }, platform));
  const makeInvoice = (number, name = 'Gabe Martin') => {
    const sample = invoice(number);
    return { ...sample, html: sample.html.replace('GBAE', name) };
  };
  let address;
  try {
    const batch = db.batch();
    batch.set(company, { ownerId: 'alpha-owner' });
    batch.set(access, { roleId: 'receipt-reviewer', roleName: 'Receipt reviewer' });
    batch.set(company.collection('roles').doc('receipt-reviewer'), { name: 'Receipt reviewer', permissionIdList: ['100', '102', '104'] });
    batch.set(company.collection('companyUsers').doc('gabe'), { userId: 'gabe', userName: 'Gabe Martin' });
    batch.set(company.collection('settings').doc('vendors').collection('vendor').doc('alpha'), { name: 'Alpha Water Systems, Inc.' });
    const vendorItems = company.collection('settings').doc('dataBase').collection('dataBase');
    batch.set(vendorItems.doc('bleach'), { vendorId: 'alpha', sku: 'BLEACH', name: 'Bleach', billable: true, productId: 'bleach-product' });
    batch.set(company.collection('settings').doc('genericItems').collection('genericItems').doc('bleach-product'), { name: 'Catalog Bleach', sellPrice: 600 });
    await batch.commit();
    await assert.rejects(() => getMode(), { code: 'permission-denied' });
    address = (await toggle(true)).connections.find(entry => entry.type === 'alphaReceipts').address;
    assert.deepEqual(await getMode(), { mode: 'reviewAll' });
    await assert.rejects(() => setMode('autoSave', reviewer), { code: 'permission-denied' });
    await assert.rejects(() => setMode('unknown'), { code: 'invalid-argument' });

    const forward = async (fields, id = fields.subject) => assert.equal(await deliver(workflows, address, fields, id), 204);
    const queue = () => workflows.receipt(call({ action: 'list' }));
    await forward(makeInvoice('INV100'));
    assert.equal((await receipts.get()).size, 0);
    assert.deepEqual(await setMode('autoSave'), { mode: 'autoSave' });
    assert.deepEqual(await getMode(), { mode: 'autoSave' });
    assert.equal((await connection.get()).data().alphaReceipts.localPart, address.split('@')[0]);
    assert.equal((await queue()).drafts[0].number, 'INV100');

    const exact = makeInvoice('INV101');
    await Promise.all([forward(exact, 'exact-1'), forward(exact, 'exact-2')]);
    const [exactReceipt] = (await receipts.get()).docs;
    const saved = exactReceipt.data();
    assert.equal(saved.invoiceNum, 'INV101');
    assert.equal(saved.techId, 'gabe');
    assert.equal(saved.emailTechnicianAliasKey, '');
    assert.equal(saved.costAfterTax, 8611);
    const purchase = (await company.collection('purchasedItems').doc(saved.purchasedItemIds[0]).get()).data();
    assert.deepEqual([purchase.techName, purchase.itemId, purchase.productId, purchase.price, purchase.billingRate],
      ['Gabe Martin', 'bleach', 'bleach-product', 496, 600]);
    const delivery = (await messages.doc(saved.emailReceiptSourceId).get()).data();
    assert.deepEqual([delivery.status, delivery.reviewQueue, delivery.savedAutomatically], ['saved', false, true]);
    assert.equal((await messages.where('status', '==', 'duplicate').get()).size, 1);
    const alert = (await alerts.doc('email_alpha_receipt_' + saved.emailReceiptSourceId).get()).data();
    assert.equal(alert.route, '/company/receipts/detail/' + exactReceipt.id);
    assert.equal(alert.type, 'alpha_receipt_saved');
    assert.equal(alert.targetScope, 'team');
    assert.equal((await alerts.get()).size, 2);

    const fuzzy = makeInvoice('INV102', 'GBAE');
    await forward(fuzzy);
    await forward(makeInvoice('INV103', 'Gabe'));
    const math = makeInvoice('INV104');
    await forward({ ...math, html: math.html.replace('$86.11', '$86.12') });
    const unmatched = makeInvoice('INV105');
    await forward({ ...unmatched, html: unmatched.html.replace('BLEACH', 'NEW-ITEM') });
    const mixed = makeInvoice('INV106');
    await forward({ ...mixed, html: mixed.html.replace('<td>16</td>', '<td>-16</td>') });
    await forward(creditMemo());
    await vendorItems.doc('duplicate-bleach').set({ vendorId: 'alpha', sku: 'BLEACH', name: 'Duplicate bleach' });
    await forward(makeInvoice('INV107'));
    const reasons = new Map((await queue()).drafts.map(draft => [draft.number, draft.reasons.join(' ')]));
    assert.equal(reasons.size, 8);
    assert.match(reasons.get('INV102'), /technician/);
    assert.match(reasons.get('INV103'), /technician/);
    assert.match(reasons.get('INV104'), /totals/);
    assert.match(reasons.get('INV105'), /unmatched vendor items/);
    assert.match(reasons.get('INV106'), /Return or vendor credit/);
    assert.match(reasons.get('CM101'), /Return or vendor credit/);
    assert.match(reasons.get('INV107'), /unmatched vendor items/);
    assert.equal((await receipts.get()).size, 1);
    assert.equal((await alerts.where('type', '==', 'alpha_receipt_received').get()).size, 8);

    await vendorItems.doc('duplicate-bleach').delete();
    await workflows.receipt(call({ action: 'setAlias', spelling: 'GBAE', userId: 'gabe' }));
    await connection.set({ deliveryMethod: 'gmail', gmail: { id: 'test-gmail', startedAt: 0 } }, { merge: true });
    await workflows.ingest({ companyId: company.id, type: 'alphaReceipts', method: 'gmail',
      gmailConnectionId: 'test-gmail', mail: readMail(makeInvoice('INV108', 'GBAE')) });
    const [aliasReceipt] = (await receipts.where('invoiceNum', '==', 'INV108').get()).docs;
    assert.equal(aliasReceipt.data().techId, 'gabe');
    assert.ok(aliasReceipt.data().emailTechnicianAliasKey);
    assert.equal((await alerts.where('type', '==', 'alpha_receipt_saved').get()).size, 2);
    assert.equal((await queue()).drafts.length, 8);

    await setMode('reviewAll');
    await workflows.ingest({ companyId: company.id, type: 'alphaReceipts', method: 'gmail',
      gmailConnectionId: 'test-gmail', mail: readMail(makeInvoice('INV109')) });
    assert.equal((await receipts.get()).size, 2);
    assert.ok((await queue()).drafts.some(draft => draft.number === 'INV109'));
    await toggle(false);
    await assert.rejects(() => setMode('autoSave'), { code: 'permission-denied' });
  } finally {
    await Promise.all([db.recursiveDelete(company), db.recursiveDelete(connection), access.delete()]);
    if (address) await db.doc('emailWorkflowRoutes/' + address.split('@')[0]).delete();
    await app.delete();
  }
});

test('signed forwarding updates jobs and reconciles receipts behind independent company switches', {
  skip: !process.env.FIRESTORE_EMULATOR_HOST,
}, async () => {
  const app = admin.initializeApp({ projectId: 'demo-email-workflows' });
  const db = app.firestore();
  const auth = { uid: 'owner' };
  const platform = { uid: 'platform-admin', token: { admin: true } };
  const call = (data, who = auth) => ({ auth: who, data: { companyId: 'email-co', ...data } });
  const company = db.doc('companies/email-co');
  const order = company.collection('workOrders').doc('job-a');
  const secondOrder = company.collection('workOrders').doc('job-b');
  const workflows = createEmailWorkflows(db, { inboundDomain: () => 'inbound.example.test', publicKey: () => encodedKey });
  const clientApp = initializeApp({ projectId: 'demo-email-workflows', apiKey: 'local' }, 'email-workflows-owner');
  const clientDb = getFirestore(clientApp);
  const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
  connectFirestoreEmulator(clientDb, host, Number(port), { mockUserToken: { sub: 'owner', user_id: 'owner' } });
  const toggle = async (type, enabled) => {
    const result = await workflows.admin(call({ action: 'set', type, enabled }, platform));
    return result.connections.find((connection) => connection.type === type).address;
  };

  try {
    const batch = db.batch();
    batch.set(company, { ownerId: 'owner' });
    batch.set(order, { billingStatus: 'Estimate Sent' });
    batch.set(secondOrder, { billingStatus: 'Draft' });
    batch.set(company.collection('companyUsers').doc('gabe'), { userId: 'gabe', userName: 'Gabe Martin' });
    batch.set(company.collection('companyUsers').doc('other'), { userId: 'other', userName: 'Other User' });
    batch.set(company.collection('settings').doc('vendors').collection('vendor').doc('alpha'), { name: 'Alpha Water Systems, Inc.' });
    batch.set(company.collection('settings').doc('dataBase').collection('dataBase').doc('bleach'), { vendorId: 'alpha', sku: 'BLEACH', name: 'Bleach' });
    const vendorItems = company.collection('settings').doc('dataBase').collection('dataBase');
    const products = company.collection('settings').doc('genericItems').collection('genericItems');
    batch.set(vendorItems.doc('bleach-other'), { venderId: 'alpha', sku: 'BLEACH', name: 'Other Bleach' });
    batch.set(vendorItems.doc('from-other-vendor'), { vendorId: 'another-vendor', sku: 'BLEACH', name: 'Another Vendor Bleach' });
    batch.set(vendorItems.doc('fitting'), { storeId: 'alpha', sku: 'FITTING', name: 'Fitting', productId: 'fitting-product' });
    batch.set(products.doc('bleach-product'), { commonName: 'Catalog Bleach', sellPrice: 600, storeItemsIds: ['bleach'] });
    batch.set(products.doc('fitting-product'), { commonName: 'Catalog Fitting', sellPrice: 975 });
    await batch.commit();

    assert.ok((await workflows.admin(call({ action: 'get' }, platform))).connections.every((connection) => !connection.enabled));
    await assert.rejects(() => workflows.admin(call({ action: 'set', type: 'alphaReceipts', enabled: true })), { code: 'permission-denied' });
    await assert.rejects(() => workflows.receipt(call({ action: 'list' })), { code: 'permission-denied' });
    const receiptCount = () => workflows.receipt(call({ action: 'count' }));
    await assert.rejects(receiptCount, { code: 'permission-denied' });
    const estimates = await toggle('quickBooksEstimates', true);
    const receipts = await toggle('alphaReceipts', true);
    assert.deepEqual(await receiptCount(), { count: 0 });
    assert.notEqual(receipts, estimates);
    await assert.rejects(() => getDoc(doc(clientDb, 'emailWorkflowConnections/email-co')), { code: 'permission-denied' });
    await assert.rejects(() => setDoc(doc(clientDb, 'emailWorkflowRoutes/test'), { companyId: 'email-co' }), { code: 'permission-denied' });
    await assert.rejects(() => updateDoc(doc(clientDb, company.path), { emailWorkflowFlags: { alphaReceipts: false } }), { code: 'permission-denied' });
    await assert.rejects(() => updateDoc(doc(clientDb, order.path), { emailQuickBooksEstimateNumber: '1772' }), { code: 'permission-denied' });
    await assert.rejects(() => updateDoc(doc(clientDb, order.path), { 'emailQuickBooksPlanEstimates.plan-a': { number: '1772' } }), { code: 'permission-denied' });
    await updateDoc(doc(clientDb, order.path), { description: 'Ordinary job edit' });

    const verification = {
      from: 'forwarding-noreply@google.com', subject: 'Gmail Forwarding Confirmation',
      html: '<p>Confirmation code: 12345678</p><a href="https://mail.google.com/mail/vf-test">Confirm</a>',
      dkim: '{@google.com : pass}',
    };
    assert.equal(await deliver(workflows, receipts, verification, 'gmail'), 204);
    const config = (await workflows.admin(call({ action: 'get' }, platform))).connections.find(({ type }) => type === 'alphaReceipts');
    assert.equal(config.verification.code, '12345678');

    assert.equal(await deliver(workflows, estimates, approval(), 'unsigned', true), 401);
    const alerts = company.collection('alerts');
    assert.equal((await alerts.get()).size, 0);
    assert.equal(await deliver(workflows, estimates, approval(), 'accepted-before-link'), 204);
    const [waitingAlert] = (await alerts.get()).docs;
    assert.equal(waitingAlert.data().route, '/company/jobs/billing');
    assert.equal(waitingAlert.data().status, 'unread');
    await waitingAlert.ref.update({ status: 'read', read: true });
    const linked = await workflows.job(call({ jobId: order.id, action: 'saveNumber', number: '1772' }));
    assert.equal(linked.approval.approvedOn, '2026-12-15');
    assert.equal(waitingAlert.id, quickBooksApprovalAlertId(linked.approval.sourceId));
    const linkedAlert = (await waitingAlert.ref.get()).data();
    assert.equal(linkedAlert.route, '/company/jobs/detail/job-a/billing');
    assert.equal(linkedAlert.status, 'read');
    await assert.rejects(() => workflows.job(call({ jobId: secondOrder.id, action: 'saveNumber', number: '1772' })), { code: 'already-exists' });
    assert.equal(await deliver(workflows, estimates, approval(), 'duplicate-approval'), 204);
    assert.equal((await alerts.get()).size, 1);
    assert.equal((await order.collection('history').get()).size, 1);
    const approvedJob = (await order.get()).data();
    assert.equal(approvedJob.billingStatus, 'Accepted');
    assert.equal(approvedJob.operationStatus, 'Unscheduled');
    assert.equal((await workflows.job(call({ jobId: order.id, action: 'source' }))).subject, approval().subject);

    await toggle('quickBooksEstimates', false);
    assert.equal(await deliver(workflows, estimates, approval('1773'), 'disabled-approval'), 204);
    await assert.rejects(() => workflows.job(call({ jobId: order.id, action: 'source' })), { code: 'permission-denied' });

    assert.equal(await deliver(workflows, receipts, invoice(), 'alpha-receipt'), 204);
    const list = await workflows.receipt(call({ action: 'list' }));
    assert.equal(list.drafts.length, 1);
    assert.deepEqual(await receiptCount(), { count: 1 });
    const { id } = list.drafts[0];
    const receiptAlert = (await alerts.doc('email_alpha_receipt_' + id).get()).data();
    assert.equal(receiptAlert.title, 'Alpha Water invoice received');
    assert.equal(receiptAlert.route, '/company/receipts/review/' + id);
    assert.equal(receiptAlert.status, 'unread');
    assert.equal(await deliver(workflows, receipts, invoice(), 'alpha-receipt'), 204);
    assert.equal((await alerts.get()).size, 2);
    const draft = await workflows.receipt(call({ action: 'detail', id }));
    assert.equal(draft.technician.id, '');
    assert.equal(draft.lines[0].vendorItemId, '', 'A duplicate SKU must be selected explicitly');
    const save = call({ action: 'save', id, techId: 'gabe', vendorId: 'alpha', remember: true, draft: {
      ...draft, subtotal: '83.86', total: '90.61', confirmTotals: true,
      lines: [
        { ...draft.lines[0], name: 'Corrected item name', description: 'Corrected invoice description', vendorItemId: 'bleach' },
        { vendorItemId: 'fitting', sku: 'FITTING', name: 'Added fitting', quantity: '2', price: '2.50', amount: '4.50', uom: 'ea' },
      ],
    } });
    await assert.rejects(() => workflows.receipt(call({ ...save.data, draft: {
      ...save.data.draft, lines: [
        { ...save.data.draft.lines[0], vendorItemId: 'from-other-vendor' }, save.data.draft.lines[1],
      ],
    } })), { code: 'failed-precondition' });
    const concurrent = await Promise.all([workflows.receipt(save), workflows.receipt(save)]);
    assert.equal(concurrent[0].receiptId, concurrent[1].receiptId);
    assert.deepEqual(await receiptCount(), { count: 0 });
    assert.equal((await company.collection('receipts').get()).size, 1);
    const purchases = (await company.collection('purchasedItems').get()).docs.map(doc => doc.data());
    assert.deepEqual(purchases.map(({ itemId, productId, billingRate, name, description, price, lineAmountCents }) => (
      { itemId, productId, billingRate, name, description, price, lineAmountCents }
    )), [
      { itemId: 'bleach', productId: 'bleach-product', billingRate: 600, name: 'Corrected item name', description: 'Corrected invoice description', price: 496, lineAmountCents: 7936 },
      { itemId: 'fitting', productId: 'fitting-product', billingRate: 975, name: 'Added fitting', description: 'Added fitting', price: 250, lineAmountCents: 450 },
    ]);
    await assert.rejects(() => workflows.receipt(call({ action: 'ignore', id })), { code: 'failed-precondition' });

    const usage = await workflows.receipt(call({ action: 'aliasUsage', spelling: 'GBAE' }));
    assert.equal(usage.receipts[0].id, concurrent[0].receiptId);
    assert.equal(await deliver(workflows, receipts, invoice('INV4430700'), 'next-alpha'), 204);
    const next = (await workflows.receipt(call({ action: 'list' }))).drafts[0];
    assert.equal(next.technician, 'Gabe Martin');

    const queueAction = (action) => workflows.receipt(call({ action, id: next.id }));
    const ignoredReceipts = () => workflows.receipt(call({ action: 'list', ignored: true }));
    const pendingReceipt = await queueAction('detail');
    assert.deepEqual(await queueAction('ignore'), { ignored: true });
    assert.deepEqual(await queueAction('ignore'), { ignored: true });
    assert.deepEqual(await receiptCount(), { count: 0 });
    assert.equal((await workflows.receipt(call({ action: 'list' }))).drafts.length, 0);
    assert.deepEqual((await ignoredReceipts()).drafts.map(row => row.id), [next.id]);
    const ignoredReceipt = await queueAction('detail');
    assert.equal(ignoredReceipt.body, pendingReceipt.body);
    assert.equal(ignoredReceipt.maySave, false);
    await assert.rejects(() => workflows.receipt(call({ ...save.data, id: next.id })), { code: 'failed-precondition' });
    assert.equal(await deliver(workflows, receipts, invoice('INV4430700'), 'next-alpha'), 204);
    assert.deepEqual(await receiptCount(), { count: 0 });
    assert.deepEqual(await queueAction('restore'), { ignored: false });
    assert.deepEqual(await queueAction('restore'), { ignored: false });
    assert.deepEqual(await receiptCount(), { count: 1 });
    assert.equal((await ignoredReceipts()).drafts.length, 0);

    await workflows.receipt(call({ action: 'setAlias', spelling: 'GBAE', userId: 'other' }));
    assert.equal((await workflows.receipt(call({ action: 'list' }))).drafts[0].technician, 'Other User');
    await workflows.receipt(call({ action: 'setAlias', spelling: 'GBAE', remove: true }));
    assert.equal((await workflows.receipt(call({ action: 'list' }))).drafts[0].technician, '');
    assert.equal((await workflows.receipt(call({ action: 'aliasUsage', spelling: 'GBAE' }))).receipts.length, 1);

    assert.equal(await deliver(workflows, receipts, creditMemo(), 'credit-memo'), 204);
    const credit = (await workflows.receipt(call({ action: 'list' }))).drafts.find((row) => row.number === 'CM101');
    assert.deepEqual(await receiptCount(), { count: 2 });
    assert.ok(credit.reasons.includes('Return or vendor credit needs review'));
    await assert.rejects(() => workflows.receipt(call({ ...save.data, id: credit.id })), { code: 'failed-precondition' });
    assert.equal((await company.collection('receipts').get()).size, 1);
    const original = purchases.find(purchase => purchase.itemId === 'bleach');
    const findOriginal = await workflows.receipt(call({ action: 'returnCandidates', id: credit.id, vendorId: 'alpha', sku: 'BLEACH' }));
    assert.deepEqual(findOriginal.candidates.map(({ id, quantity }) => [id, quantity]), [[original.id, 16]]);
    const invoiceOptions = await workflows.receipt(call({ action: 'returnCandidates', id: credit.id,
      vendorId: 'alpha', sku: 'BLEACH', invoicePrefix: 'inv44306' }));
    assert.deepEqual(invoiceOptions.candidates.map(({ invoice }) => invoice), ['INV4430699']);
    const creditDraft = await workflows.receipt(call({ action: 'detail', id: credit.id }));
    const returnSave = call({ action: 'save', id: credit.id, vendorId: 'alpha', techId: 'gabe', draft: {
      ...creditDraft, subtotal: '-9.92', tax: '-0.84', total: '-10.76', lines: [{
        ...creditDraft.lines[0], quantity: '-2', amount: '-9.92', returnPurchaseId: original.id,
      }],
    } });
    const returned = await Promise.all([workflows.receipt(returnSave), workflows.receipt(returnSave)]);
    assert.equal(returned[0].receiptId, returned[1].receiptId);
    const itemRef = company.collection('purchasedItems').doc(original.id);
    assert.deepEqual((await itemRef.get()).data().quantity, 14);
    assert.deepEqual((await itemRef.get()).data().vendorReturnedQuantity, 2);
    const returnReceipt = (await company.collection('receipts').doc(returned[0].receiptId).get()).data();
    assert.equal(returnReceipt.costAfterTax, -1076);
    const returnLine = (await company.collection('purchasedItems').doc(returnReceipt.purchasedItemIds[0]).get()).data();
    assert.deepEqual([returnLine.originalPurchaseId, returnLine.quantity, returnLine.lineAmountCents, returnLine.billable, returnLine.returned], [original.id, -2, -992, false, true]);

    assert.equal(await deliver(workflows, receipts, invoice('INV4430777'), 'mixed-return'), 204);
    const mixed = (await workflows.receipt(call({ action: 'list' }))).drafts.find(row => row.number === 'INV4430777');
    const mixedDraft = await workflows.receipt(call({ action: 'detail', id: mixed.id }));
    const makeMixed = quantity => call({ action: 'save', id: mixed.id, vendorId: 'alpha', techId: 'gabe', draft: {
      ...mixedDraft, confirmTotals: true, lines: [mixedDraft.lines[0], {
        ...mixedDraft.lines[0], quantity: String(-quantity), amount: (-4.96 * quantity).toFixed(2), returnPurchaseId: original.id,
      }],
    } });
    await assert.rejects(() => workflows.receipt(makeMixed(15)), { code: 'failed-precondition' });
    await itemRef.update({ invoiced: true, salesInvoiceId: 'existing-customer-invoice' });
    const savedMixed = await workflows.receipt(makeMixed(1));
    const protectedPurchase = (await itemRef.get()).data();
    assert.deepEqual([protectedPurchase.quantity, protectedPurchase.vendorReturnedQuantity, protectedPurchase.salesInvoiceId], [14, 3, 'existing-customer-invoice']);
    const mixedReceipt = (await company.collection('receipts').doc(savedMixed.receiptId).get()).data();
    assert.equal(mixedReceipt.purchasedItemIds.length, 2);

    const ignoredReturnInvoice = invoice('INV4430778');
    ignoredReturnInvoice.html = ignoredReturnInvoice.html.replace('<td>Yes</td></tr></table>',
      '<td>Yes</td></tr><tr><td>2</td><td>BLEACH</td><td>Bleach returned</td><td>-1</td><td>gal</td>'
      + '<td></td><td>$4.96</td><td>-$4.96</td><td>Yes</td></tr></table>');
    assert.equal(await deliver(workflows, receipts, ignoredReturnInvoice, 'ignore-return-line'), 204);
    const queued = (await workflows.receipt(call({ action: 'list' }))).drafts.find(row => row.number === 'INV4430778');
    const draftWithIgnoredReturn = await workflows.receipt(call({ action: 'detail', id: queued.id }));
    assert.equal(draftWithIgnoredReturn.creditReview, true);
    assert.equal(draftWithIgnoredReturn.lines.length, 2);
    const saveWithIgnored = call({ action: 'save', id: queued.id, vendorId: 'alpha', techId: 'gabe', draft: {
      ...draftWithIgnoredReturn, lines: [{ ...draftWithIgnoredReturn.lines[0], sourceLineIndex: 0 }],
      ignoredLines: [{ sourceLineIndex: 1 }],
    } });
    await assert.rejects(() => workflows.receipt(call({
      ...saveWithIgnored.data, draft: { ...saveWithIgnored.data.draft, ignoredLines: [{ sourceLineIndex: 0 }] },
    })), { code: 'invalid-argument' });
    const savedIgnored = await workflows.receipt(saveWithIgnored);
    const receiptWithIgnored = (await company.collection('receipts').doc(savedIgnored.receiptId).get()).data();
    assert.equal(receiptWithIgnored.purchasedItemIds.length, 1);
    assert.deepEqual(receiptWithIgnored.ignoredEmailReceiptLines, [{
      sourceLineIndex: 1, sku: 'BLEACH', name: 'Bleach returned', quantity: '-1', amountCents: -496,
    }]);
    assert.equal((await itemRef.get()).data().vendorReturnedQuantity, 3);

    const manualCompanyId = 'com_b0a2fcda-6eb8-4024-8703-23aa6c53f78e';
    const manualCompany = db.collection('companies').doc(manualCompanyId);
    const manualCall = (input, who = auth) => call({ ...input, companyId: manualCompanyId }, who);
    const manualReceipt = manualCompany.collection('receipts').doc('manual-alpha');
    const manualBatch = db.batch();
    manualBatch.set(manualCompany, { ownerId: 'owner' });
    manualBatch.set(manualCompany.collection('companyUsers').doc('gabe'), { userId: 'gabe', userName: 'Gabe Martin' });
    manualBatch.set(manualReceipt, {
      invoiceNum: 'INV4430600', source: 'alphaWaterEmailImport', alphaTechnicianSpelling: 'GBAE', techId: 'gabe', tech: 'Gabe Martin',
    });
    await manualBatch.commit();
    await assert.rejects(() => workflows.receipt(manualCall({ action: 'list' })), { code: 'permission-denied' });
    await assert.rejects(() => workflows.receipt(call({ action: 'manualTechnicianMatch', spelling: 'GBAE' })), { code: 'permission-denied' });
    const manualMatch = () => workflows.receipt(manualCall({ action: 'manualTechnicianMatch', spelling: 'GBAE' }));
    assert.equal((await manualMatch()).technician.suggestions[0].id, 'gabe');
    await workflows.receipt(manualCall({ action: 'rememberManualTechnician', receiptId: manualReceipt.id }));
    const learned = await manualMatch();
    assert.equal(learned.technician.id, 'gabe');
    assert.equal((await manualReceipt.get()).data().emailTechnicianAliasKey, learned.aliasKey);
    const manualConfig = await workflows.admin(manualCall({ action: 'set', type: 'alphaReceipts', enabled: true }, platform));
    const manualAddress = manualConfig.connections.find(({ type }) => type === 'alphaReceipts').address;
    assert.equal(await deliver(workflows, manualAddress, invoice(), 'shared-alias'), 204);
    assert.equal((await workflows.receipt(manualCall({ action: 'list' }))).drafts[0].technician, 'Gabe Martin');
    await workflows.receipt(manualCall({ action: 'setAlias', spelling: 'GBAE', remove: true }));
    assert.equal((await manualMatch()).technician.id, '');
    assert.equal((await workflows.receipt(manualCall({ action: 'list' }))).drafts[0].technician, '');

    await toggle('alphaReceipts', false);
    assert.equal(await deliver(workflows, receipts, invoice('INV4430701'), 'disabled-alpha'), 204);
    await assert.rejects(() => workflows.receipt(call({ action: 'list' })), { code: 'permission-denied' });
  } finally {
    await terminate(clientDb);
    await deleteApp(clientApp);
    await db.terminate();
    await app.delete();
  }
});
