const {test}=require('node:test');
const assert=require('node:assert/strict');
const {MemoryFirestore}=require('./testSupport/memoryFirestore');
const {billingPeriod,addInterval}=require('./billingCalendar');
const {createManualRecurringBilling}=require('./manualRecurringBilling');
const now=new Date('2026-11-03T18:00:00Z'),start=new Date('2026-10-31T07:00:00Z');
const sub=()=>({companyId:'company',customerId:'customer',status:'active',manualBillingEnabled:true,billingTimeZone:'America/Los_Angeles',createdAt:start,manualBillingNextPeriodStart:start,manualBillingNextInvoiceAt:start,amountCents:8500,lineItems:[{name:'Service',quantity:1,unitAmountCents:10000,totalAmountCents:10000}],discountAmountCents:2000,taxAmountCents:500,interval:'month',intervalCount:1});
const setup=extra=>{const db=new MemoryFirestore({'companies/company':{ownerId:'owner'},'salesBillingSubscriptions/sub':{...sub(),...extra}});return {db,worker:createManualRecurringBilling(db,()=>now)};};
const args=()=>({subscriptionId:'sub',companyId:'company',uid:'owner',expectedPeriodStartMillis:start.getTime()});
test('month-end anchors recover after February, including leap years and company timezone',()=>{
 const jan=new Date('2028-01-31T18:15:00Z'),feb=addInterval(jan,'month',1,'America/Los_Angeles',31),mar=addInterval(feb,'month',1,'America/Los_Angeles',31);
 assert.equal(feb.toISOString(),'2028-02-29T18:15:00.000Z');assert.equal(mar.toISOString(),'2028-03-31T17:15:00.000Z');
 assert.equal(addInterval(new Date('2026-03-07T10:30:00Z'),'day',1,'America/Los_Angeles').toISOString(),'2026-03-08T10:30:00.000Z');
 const p=billingPeriod({...sub(),id:'sub'});assert.equal(p.invoiceId,'si_sub_20261031');assert.equal(p.periodEnd.toISOString(),'2026-11-30T08:00:00.000Z');assert.equal(p.nextPeriodEnd.toISOString(),'2026-12-31T08:00:00.000Z');
});
test('concurrent operator retries create exactly one period with accepted discounts and tax',async()=>{const {db,worker}=setup();const results=await Promise.all([worker.generate(args()),worker.generate(args())]);assert.equal(results[0].invoiceId,results[1].invoiceId);const invoice=(await db.doc('salesInvoices/si_sub_20261031').get()).data();assert.equal(invoice.totalAmountCents,8500);assert.equal(invoice.taxAmountCents,500);assert.equal((await db.doc('salesBillingSubscriptions/sub').get()).data().manualBillingNextPeriodStart.toISOString(),'2026-11-30T08:00:00.000Z');assert.equal((await db.collection('salesInvoices').get()).size,1);});
test('a stale snapshot cannot bill after autopay reserves collection or changes eligibility',async()=>{for(const patch of [{checkoutHold:true},{stripeSubscriptionId:'sub_incomplete',stripeStatus:'incomplete'},{status:'superseded'},{manualBillingEnabled:false}]){const {db,worker}=setup(patch);await assert.rejects(worker.generate(args()),{code:'failed-precondition'});assert.equal((await db.collection('salesInvoices').get()).size,0);}});
test('transaction retry rechecks current eligibility and pricing rather than writing a stale invoice',async()=>{const {db,worker}=setup();db.beforeCommit=()=>db.set('salesBillingSubscriptions/sub',{checkoutHold:true},{merge:true});await assert.rejects(worker.generate(args()),{code:'failed-precondition'});assert.equal((await db.collection('salesInvoices').get()).size,0);});
test('failed email preserves advanced dates and is marked for review without generating a second bill',async()=>{const {db,worker}=setup({manualBillingAutoSendEnabled:true});let sends=0;await worker.runScheduled(async()=>{sends++;throw Error('Provider response unknown');});await worker.runScheduled(async()=>{sends++;});assert.equal(sends,1);assert.equal((await db.collection('salesInvoices').get()).size,1);assert.equal((await db.doc('billingEmailQueue/si_sub_20261031').get()).data().status,'reviewRequired');});
test('scheduler pages past the old 1000-record cutoff and respects each future invoice time',async()=>{const seed={'companies/company':{ownerId:'owner'}};for(let i=0;i<1005;i++)seed[`salesBillingSubscriptions/sub_${String(i).padStart(4,'0')}`]={...sub(),manualBillingNextInvoiceAt:new Date('2026-12-01T00:00:00Z')};seed['salesBillingSubscriptions/zz_due']=sub();const db=new MemoryFirestore(seed);const result=await createManualRecurringBilling(db,()=>now).runScheduled(async()=>{});assert.equal(result.scanned,1006);assert.equal(result.created,1);});
test('read-only, revoked and other-company operators cannot generate invoices',async()=>{const {db,worker}=setup();db.set('users/reader/userAccess/company',{status:'active',roleId:'read'});db.set('companies/company/roles/read',{permissionIdList:['400']});await assert.rejects(worker.generate({...args(),uid:'reader'}),{code:'permission-denied'});await assert.rejects(worker.generate({...args(),companyId:'other'}),{code:'permission-denied'});});

test('the recurring scheduler leaves approved-part email work to its dedicated worker',async()=>{
 const {db,worker}=setup({manualBillingEnabled:false});db.set('billingEmailQueue/part_pending',{source:'partApproval',companyId:'company',invoiceId:'part-invoice',status:'pending'});
 let sent=0;await worker.runScheduled(async()=>{sent++;});assert.equal(sent,0);assert.equal(db.records.get('billingEmailQueue/part_pending').status,'pending');
});
test('an interrupted invoice sender is surfaced for review without emailing or advancing another period',async()=>{const {db,worker}=setup({manualBillingEnabled:false});db.set('billingEmailQueue/interrupted',{companyId:'company',invoiceId:'old',status:'sending',startedAt:new Date('2026-01-01')});let sends=0;await worker.runScheduled(async()=>{sends++;});assert.equal(db.records.get('billingEmailQueue/interrupted').status,'reviewRequired');assert.equal(sends,0);assert.equal((await db.collection('salesInvoices').get()).size,0);});

test('deactivation stops a queued recurring email and preserves the issued invoice', async () => {
 const {db,worker}=setup({manualBillingAutoSendEnabled:true});
 const {invoiceId}=await worker.generate({subscriptionId:'sub',scheduled:true});
 db.set('salesBillingSubscriptions/sub',{manualBillingEnabled:false,status:'canceled',customerDeactivatedAt:now},{merge:true});
 let sends=0;
 await worker.runScheduled(async()=>{sends++;});
 assert.equal(sends,0);
 assert.equal(db.records.get(`billingEmailQueue/${invoiceId}`).status,'canceled');
 assert.equal(db.records.get(`salesInvoices/${invoiceId}`).status,'open');
});

test('an agreement pause cancels queued invoice delivery and retains the issued balance', async () => {
 const {db,worker}=setup({agreementId:'agreement',manualBillingAutoSendEnabled:true});
 db.set('salesAgreements/agreement',{companyId:'company',customerId:'customer',status:'accepted'});
 const {invoiceId}=await worker.generate({subscriptionId:'sub',scheduled:true});
 db.set('salesAgreements/agreement',{serviceLifecycle:{status:'paused'}},{merge:true});
 let sends=0;
 await worker.runScheduled(async()=>{sends++;});
 assert.equal(sends,0);
 assert.equal(db.records.get(`billingEmailQueue/${invoiceId}`).status,'canceled');
 assert.equal(db.records.get(`salesInvoices/${invoiceId}`).amountDueCents,8500);
});

test('active legacy subscriptions default to automatic invoice delivery on their existing schedule', async () => {
  const sendAt = new Date('2026-11-05T18:00:00Z');
  const { db } = setup({
    agreementId: 'agreement', manualBillingEnabled: false, manualBillingAutoSendEnabled: false,
    billingCollectionMethod: 'manualUntilAutopay', manualBillingNextInvoiceAt: sendAt,
  });
  db.set('companies/company', { customerBillingEnabled: true }, { merge: true });
  db.set('salesAgreements/agreement', {
    companyId: 'company', customerId: 'customer', status: 'accepted', billingSubscriptionId: 'sub',
  });
  let currentTime = now;
  const worker = createManualRecurringBilling(db, () => currentTime);
  const sent = [];
  const deliver = async row => sent.push(row.invoiceId);

  await worker.runScheduled(deliver);
  const subscription = db.records.get('salesBillingSubscriptions/sub');
  assert.equal(subscription.status, 'active');
  assert.equal(subscription.billingCollectionMethod, 'manualInvoices');
  assert.equal(subscription.manualBillingEnabled, true);
  assert.equal(subscription.manualBillingAutoSendEnabled, true);
  assert.equal(subscription.manualBillingStatus, 'readyToInvoice');
  assert.deepEqual(subscription.manualBillingNextInvoiceAt, sendAt);
  assert.equal(db.records.get('salesAgreements/agreement').billingFlowNextAction, 'sendScheduledInvoice');
  assert.equal((await db.collection('salesInvoices').get()).size, 0);
  assert.deepEqual(sent, []);

  currentTime = sendAt;
  await worker.runScheduled(deliver);
  await worker.runScheduled(deliver);
  assert.deepEqual(sent, ['si_sub_20261031']);
  assert.equal((await db.collection('salesInvoices').get()).size, 1);
  assert.equal(db.records.get('salesInvoices/si_sub_20261031').billingCollectionMethod, 'manualInvoices');
});

test('invoice defaults respect collection ownership, holds, and explicit delivery settings', async () => {
  const { db, worker } = setup({ manualBillingEnabled: false, manualBillingAutoSendEnabled: false });
  db.set('companies/company', { customerBillingEnabled: true }, { merge: true });
  const subscription = db.records.get('salesBillingSubscriptions/sub');
  const exclusions = {
    stripe: { stripeSubscriptionId: 'sub_owned' },
    savedMethod: { billingCollectionMethod: 'authorizedSavedMethod', onboardingCollectionMethod: 'savedMethod' },
    checkout: { checkoutHold: true },
    paused: { serviceLifecycle: { status: 'paused' } },
    review: { billingReviewRequired: true },
    optOut: { manualBillingScheduleUpdatedAt: now },
    external: { billingCollectionMethod: 'externalBilling' },
    print: { invoiceDeliveryMethod: 'print' },
    demo: { devMockData: true },
    incomplete: { currentPeriodStart: null, manualBillingNextPeriodStart: null },
    disabledCompany: { companyId: 'disabledCompany' },
  };
  db.set('companies/disabledCompany', { ownerId: 'owner', customerBillingEnabled: false });
  for (const [id, patch] of Object.entries(exclusions)) {
    db.set(`salesBillingSubscriptions/${id}`, { ...subscription, ...patch });
  }
  await worker.runScheduled(async () => {});
  for (const id of Object.keys(exclusions)) {
    assert.equal(db.records.get(`salesBillingSubscriptions/${id}`).manualBillingAutoSendEnabled, false, id);
  }
  assert.equal(db.records.get('salesBillingSubscriptions/sub').manualBillingAutoSendEnabled, true);
  assert.equal((await db.collection('salesInvoices').get()).size, 1);
});
