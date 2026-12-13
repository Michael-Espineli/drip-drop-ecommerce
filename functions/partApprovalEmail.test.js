const {test,after}=require('node:test');
const assert=require('node:assert/strict');
const admin=require('firebase-admin');
const {MemoryFirestore}=require('./testSupport/memoryFirestore');
admin.initializeApp({projectId:'demo-part-email'});
const db=new MemoryFirestore({});
admin.firestore().collection=(...args)=>db.collection(...args);
admin.firestore().runTransaction=(...args)=>db.runTransaction(...args);
process.env.SEND_GRID_API_KEY='SG.test.test';process.env.SALES_INVOICE_BASE_URL='https://example.test';
const messages=[];let failure=false;
require('@sendgrid/mail').send=async message=>{if(failure)throw Error('Provider rejected request');messages.push(message);return [{headers:{'x-message-id':'sample-message'}}];};
const {sendSalesInvoiceEmailForAutomation:send,sendSalesInvoiceEmail,getCustomerSalesInvoices,getPublicSalesInvoice}=require('./sendGrid/general');
const {createPartApprovalBilling}=require('./partApprovalBilling');
function fixture(extra={}){
 db.records.clear();messages.length=0;failure=false;
 const records={
  'companies/company':{customerBillingEnabled: true, ownerId:'owner',name:'Pool company'},
  'companies/company/settings/companyWide':{partApprovalAutoSendInvoices:true},
  'companies/company/settings/emailConfiguration':{emailIsOn:true,replyToEmail:'office@example.test',verifiedReplyToEmail:'office@example.test', sendGridVerifiedEmail: 'office@example.test'},
  'companies/company/customers/customer':{email:'customer@example.test',customerUserId:'homeowner'},
  'customerPartApprovals/approval':{companyId:'company',customerId:'customer',customerUserId:'homeowner',approvalStatus:'approved',status:'approved',shoppingListItemId:'shopping',itemName:'Seal kit',quantity:'2',plannedUnitPriceCents:2000,plannedTotalPriceCents:4000,paymentPreference:'payNow'},
  'companies/company/shoppingList/shopping':{customerId:'customer',partApprovalRequestId:'approval',status:'Need to Purchase'},
  'featureFlags/feature_flag_012':{enabled:false},...extra,
 };Object.entries(records).forEach(([path,row])=>db.set(path,row));
 return createPartApprovalBilling(db,{sendInvoice:send});
}
test('automatic approved-part email uses the real invoice builder and existing test-recipient routing',async()=>{
 const service=fixture(),r=await service.ensure({companyId:'company',approvalId:'approval'});await service.processEmail(r.queueId);
 assert.equal(messages.length,1);assert.equal(messages[0].to,'mespineli@dripdrop-poolapp.com');assert.equal(messages[0].replyTo,'office@example.test');
 const invoice=db.records.get(`salesInvoices/${r.invoiceId}`);assert.equal(invoice.status,'open');assert.equal(invoice.emailDelivery.testMode,true);assert.equal(invoice.emailDelivery.intendedTo,'customer@example.test');assert.ok(invoice.emailDelivery.reviewAccessToken);
 assert.equal(db.records.get('customerPartApprovals/approval').invoiced,true);
});
test('company email off leaves a draft and a visible recovery state with no outgoing email',async()=>{
 const service=fixture({'companies/company/settings/emailConfiguration':{emailIsOn:false}}),r=await service.ensure({companyId:'company',approvalId:'approval'});await service.processEmail(r.queueId);
 assert.equal(messages.length,0);assert.equal(db.records.get(`salesInvoices/${r.invoiceId}`).status,'draft');assert.equal(db.records.get('customerPartApprovals/approval').billingAutomationStatus,'emailNeedsReview');
});
test('an explicit Sales resend recovers failed email and syncs source state without another invoice',async()=>{
 const service=fixture(),r=await service.ensure({companyId:'company',approvalId:'approval'});failure=true;await service.processEmail(r.queueId);
 failure=false;await send({companyId:'company',invoiceId:r.invoiceId});await service.syncInvoice(r.invoiceId);
 assert.equal(messages.length,1);assert.equal(db.records.get('customerPartApprovals/approval').billingAutomationStatus,'invoiced');assert.equal(db.records.get(`salesInvoices/${r.invoiceId}`).automationEmailError,'');
});
test('manual send cannot race a fresh automatic claim or send a closed invoice',async()=>{
 const service=fixture(),r=await service.ensure({companyId:'company',approvalId:'approval'});
 db.set(`salesInvoices/${r.invoiceId}`,{automationEmailStatus:'sending',automationDeliveryKey:r.queueId,automationEmailStartedAt:new Date()},{merge:true});
 await assert.rejects(send({companyId:'company',invoiceId:r.invoiceId}),/being sent/);
 db.set(`salesInvoices/${r.invoiceId}`,{automationEmailStatus:'needsReview',status:'void'},{merge:true});
 await assert.rejects(send({companyId:'company',invoiceId:r.invoiceId}),/closed invoice/);assert.equal(messages.length,0);
});
after(()=>admin.app().delete());

test('concurrent manual and automatic sends share one invoice delivery claim',async()=>{
 const service=fixture(),r=await service.ensure({companyId:'company',approvalId:'approval'});
 await Promise.allSettled([send({companyId:'company',invoiceId:r.invoiceId}),service.processEmail(r.queueId)]);
 assert.equal(messages.length,1);
 assert.equal(db.records.get(`salesInvoices/${r.invoiceId}`).status,'open');
});

test('a Stripe-owned recurring draft cannot be emailed before finalization',async()=>{
 const service=fixture(),r=await service.ensure({companyId:'company',approvalId:'approval'});
 db.set(`salesInvoices/${r.invoiceId}`,{stripeInvoiceId:'in_recurring',status:'draft'},{merge:true});
 await assert.rejects(send({companyId:'company',invoiceId:r.invoiceId}),/still preparing/);assert.equal(messages.length,0);
});

const jobInvoice = {
  companyId: 'company', customerId: 'customer', customerUserId: 'homeowner',
  email: 'customer@example.test', invoiceNumber: 'JOB-100', status: 'open',
  lineItems: [{ name: 'Filter clean', description: 'Internal breakdown', quantity: 1, totalAmountCents: 10000 }],
  subtotalAmountCents: 10000, taxAmountCents: 1000, discountAmountCents: 500,
  totalAmountCents: 10500, amountDueCents: 10500, memo: 'Private invoice breakdown',
};
const owner = { auth: { uid: 'owner' } };
const homeowner = { uid: 'homeowner' };
const deliverJob = (customerPresentation) => sendSalesInvoiceEmail.run({
  companyId: 'company', invoiceId: 'job', customerPresentation,
}, owner);

test('total-only email and both customer links omit pricing details while the company keeps them', async () => {
  fixture({ 'salesInvoices/job': jobInvoice });
  const previousTemplate = process.env.SEND_GRID_SALES_INVOICE_TEMPLATE_ID;
  process.env.SEND_GRID_SALES_INVOICE_TEMPLATE_ID = 'd-itemized';
  try {
    await deliverJob('totalOnly');
  } finally {
    if (previousTemplate === undefined) delete process.env.SEND_GRID_SALES_INVOICE_TEMPLATE_ID;
    else process.env.SEND_GRID_SALES_INVOICE_TEMPLATE_ID = previousTemplate;
  }
  const saved = db.records.get('salesInvoices/job');
  assert.equal(saved.customerPresentation, 'totalOnly');
  assert.deepEqual(saved.lineItems, jobInvoice.lineItems);
  assert.equal(saved.taxAmountCents, 1000);
  assert.equal(saved.memo, jobInvoice.memo);
  assert.equal(messages[0].templateId, undefined);
  assert.match(messages[0].html, /\$105\.00/);
  assert.doesNotMatch(messages[0].html, /Filter clean|Internal breakdown|Private invoice breakdown|\$100\.00/);
  assert.doesNotMatch(messages[0].text, /Filter clean|Private invoice breakdown/);

  const signedIn = await getCustomerSalesInvoices.run({ auth: homeowner, data: { invoiceId: 'job' } });
  const emailLink = await getPublicSalesInvoice.run({ invoiceId: 'job', accessToken: saved.emailDelivery.reviewAccessToken });
  for (const { invoice } of [signedIn, emailLink]) {
    assert.equal(invoice.customerPresentation, 'totalOnly');
    assert.equal(invoice.totalAmountCents, 10500);
    assert.equal(invoice.amountDueCents, 10500);
    for (const field of ['lineItems', 'subtotalAmountCents', 'discountAmountCents', 'taxAmountCents', 'memo']) {
      assert.equal(Object.hasOwn(invoice, field), false, field);
    }
  }
});

test('the customer invoice list is summary-only and honors ownership before verified-email fallback', async () => {
  fixture({
    'salesInvoices/job': jobInvoice,
    'salesInvoices/unlinked': { ...jobInvoice, customerUserId: null },
    'salesInvoices/other': { ...jobInvoice, customerUserId: 'another-account' },
  });
  const auth = { ...homeowner, token: { email: jobInvoice.email, email_verified: true } };
  const { invoices } = await getCustomerSalesInvoices.run({ auth });
  assert.deepEqual(invoices.map(invoice => invoice.id).sort(), ['job', 'unlinked']);
  assert.ok(invoices.every(invoice => !Object.hasOwn(invoice, 'lineItems')));
  assert.deepEqual((await getCustomerSalesInvoices.run({ auth: homeowner })).invoices.map(invoice => invoice.id), ['job']);
  await assert.rejects(getCustomerSalesInvoices.run({ auth, data: { invoiceId: 'other' } }), { code: 'permission-denied' });
  await assert.rejects(getCustomerSalesInvoices.run({ auth: homeowner, data: { invoiceId: 'unlinked' } }), { code: 'permission-denied' });
  const { invoice } = await getCustomerSalesInvoices.run({ auth, data: { invoiceId: 'unlinked' } });
  assert.equal(invoice.customerPresentation, 'itemized');
  assert.deepEqual(invoice.lineItems, jobInvoice.lineItems);
});

test('invalid formats and Stripe-managed invoices cannot be sent as total-only', async () => {
  fixture({ 'salesInvoices/job': { ...jobInvoice, stripeInvoiceId: 'in_stripe' } });
  await assert.rejects(deliverJob('custom'), { code: 'invalid-argument' });
  await assert.rejects(deliverJob('totalOnly'), { code: 'failed-precondition' });
  assert.equal(messages.length, 0);
});

test('a failed send keeps the total-only customer view and retry preserves the chosen format', async () => {
  fixture({ 'salesInvoices/job': jobInvoice });
  failure = true;
  await assert.rejects(deliverJob('totalOnly'), /Provider rejected request/);
  failure = false;
  await deliverJob();
  const { invoice } = await getCustomerSalesInvoices.run({ auth: homeowner, data: { invoiceId: 'job' } });
  assert.equal(invoice.customerPresentation, 'totalOnly');
  assert.equal(messages.length, 1);
  assert.doesNotMatch(messages[0].html, /Filter clean/);
});

test('a deliberate itemized resend restores the customer breakdown and keeps the partial payment', async () => {
  fixture({ 'salesInvoices/job': { ...jobInvoice, customerPresentation: 'totalOnly',
    status: 'partiallyPaid', amountPaidCents: 2500, amountDueCents: 8000 } });
  await deliverJob('itemized');
  const { invoice } = await getCustomerSalesInvoices.run({ auth: homeowner, data: { invoiceId: 'job' } });
  assert.equal(invoice.customerPresentation, 'itemized');
  assert.deepEqual(invoice.lineItems, jobInvoice.lineItems);
  assert.equal(invoice.status, 'partiallyPaid');
  assert.equal(invoice.amountDueCents, 8000);
  assert.match(messages[0].html, /Filter clean/);
});
