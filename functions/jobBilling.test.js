const {test}=require('node:test');const assert=require('node:assert/strict');
const {MemoryFirestore}=require('./testSupport/memoryFirestore');const {createJobBilling}=require('./jobBilling');
const now=new Date('2026-11-03T18:00:00Z');
function setup(){const db=new MemoryFirestore({'companies/company':{ownerId:'owner',stripeConnectedAccountId:'acct_pool'},'companies/company/workOrders/job':{customerId:'customer',rate:10000},'companies/company/customers/customer':{customerUserId:'homeowner',email:'homeowner@example.test'},'salesAgreements/agreement':{companyId:'company',jobId:'job',customerId:'customer',status:'accepted',revisionNumber:1,totalAmountCents:10000,lineItems:[{name:'Job',quantity:1,unitAmountCents:10000,totalAmountCents:10000}]},'contracts/contract':{companyId:'company',jobId:'job',customerId:'customer'}});return {db,worker:createJobBilling(db,()=>now)};}
const request=extra=>({auth:{uid:'owner'},data:{companyId:'company',jobId:'job',agreementId:'agreement',contractId:'contract',...extra}});
test('concurrent creation commits one invoice with its job, contract and accepted price audit',async()=>{const f=setup(),[a,b]=await Promise.all([f.worker.create(request()),f.worker.create(request())]);assert.equal(a.id,b.id);assert.equal((await f.db.collection('salesInvoices').get()).size,1);assert.equal((await f.db.doc('companies/company/workOrders/job').get()).data().salesInvoiceId,a.id);assert.equal((await f.db.doc('contracts/contract').get()).data().salesInvoiceId,a.id);assert.equal(a.acceptedPricingSnapshot.totalAmountCents,10000);});
test('failed commit leaves no orphan bill; altered browser pricing cannot override acceptance',async()=>{const f=setup();f.db.commitError=Error('offline');await assert.rejects(f.worker.create(request()),/offline/);assert.equal((await f.db.collection('salesInvoices').get()).size,0);delete f.db.commitError;const result=await f.worker.create(request({invoiceDraft:{totalAmountCents:1,lineItems:[{name:'Forged',quantity:1,unitAmountCents:1}]}}));assert.equal(result.totalAmountCents,10000);});
test('resend preserves partial receipts, write-off, closed debt and accepted price',async()=>{const f=setup(),invoice=await f.worker.create(request());f.db.set(`salesInvoices/${invoice.id}`,{amountPaidCents:2500,writeOffAmountCents:5000,amountDueCents:2500,status:'partiallyPaid'},{merge:true});assert.equal((await f.worker.create(request())).amountDueCents,2500);f.db.set(`salesInvoices/${invoice.id}`,{status:'void',amountDueCents:0},{merge:true});await assert.rejects(f.worker.create(request()),{code:'failed-precondition'});});
test('only an explicitly different accepted revision can replace an unpaid void invoice, once',async()=>{const f=setup(),original=await f.worker.create(request());f.db.set(`salesInvoices/${original.id}`,{status:'void',amountDueCents:0},{merge:true});const req=request({replaceClosedInvoiceId:original.id,reason:'Customer accepted the revised service scope'});await assert.rejects(f.worker.create(req),{code:'failed-precondition'});f.db.set('salesAgreements/agreement',{revisionNumber:2,totalAmountCents:12000,lineItems:[{name:'Revised job',quantity:1,unitAmountCents:12000,totalAmountCents:12000}]},{merge:true});const [a,b]=await Promise.all([f.worker.create(req),f.worker.create(req)]);assert.equal(a.id,b.id);assert.equal(a.totalAmountCents,12000);assert.equal(a.replacesInvoiceId,original.id);assert.equal((await f.db.doc(`salesInvoices/${original.id}`).get()).data().status,'void');assert.equal((await f.db.collection('salesInvoices').get()).size,2);});
test('foreign pricing sources and unaccepted revisions cannot create a bill',async()=>{for(const patch of [{companyId:'foreign'},{customerId:'foreign'},{status:'draft'}]){const f=setup();f.db.set('salesAgreements/agreement',patch,{merge:true});await assert.rejects(f.worker.create(request()));assert.equal((await f.db.collection('salesInvoices').get()).size,0);}});
test('one job invoice retains both products and services from its accepted plan',async()=>{
 const f=setup(),lines=[{id:'labor',type:'service',name:'Filter clean',quantity:1,unitAmountCents:16000,totalAmountCents:16000},{id:'grids',type:'material',name:'Filter grids',quantity:8,unitAmountCents:1600,totalAmountCents:12800}];
 f.db.set('salesAgreements/agreement',{acceptedPlanId:'accepted',planOptions:[{id:'accepted',lineItems:lines,totalAmountCents:28800},{id:'other',lineItems:[],totalAmountCents:1}]},{merge:true});
 const result=await f.worker.create(request());assert.equal(result.billingScope,'job');assert.equal(result.totalAmountCents,28800);assert.deepEqual(result.lineItems.map(l=>l.type),['service','material']);assert.equal(result.lineItems[1].quantity,8);assert.equal((await f.db.collection('salesInvoices').get()).size,1);
});

test('creating a total-only job invoice preserves the accepted pricing and the invoice identity on retry', async () => {
  const { worker } = setup();
  const invoice = await worker.create(request({ customerPresentation: 'totalOnly' }));
  const retry = await worker.create(request());
  assert.equal(invoice.customerPresentation, 'totalOnly');
  assert.equal(retry.id, invoice.id);
  assert.equal(retry.customerPresentation, 'totalOnly');
  assert.equal(retry.lineItems[0].name, 'Job');
  assert.equal(retry.acceptedPricingSnapshot.totalAmountCents, 10000);
});

test('job conversion accepts a null format from an older web client and rejects invalid choices', async () => {
  const { worker } = setup();
  await assert.rejects(worker.create(request({ customerPresentation: 'summary' })), { code: 'invalid-argument' });
  const invoice = await worker.create(request({ requireEmail: false, customerPresentation: null }));
  assert.equal(invoice.status, 'open');
  assert.equal(invoice.customerPresentation, undefined);
});

test('job conversion preserves the selected plan discount and allows a fully discounted one-time invoice', async () => {
  const { db, worker } = setup();
  const lineItems = [{ id: 'service', name: 'Service', unitAmountCents: 7000 }, { id: 'product', name: 'Product', unitAmountCents: 3000 }];
  db.set('salesAgreements/agreement', {
    discountAmountCents: 1000, acceptedPlanId: 'free',
    planOptions: [{ planId: 'free', lineItems, discountAmountCents: 10000, totalAmountCents: 0 }],
  }, { merge: true });
  const invoice = await worker.create(request());
  assert.equal(invoice.subtotalAmountCents, 10000);
  assert.equal(invoice.discountAmountCents, 10000);
  assert.equal(invoice.totalAmountCents, 0);
  assert.equal(invoice.amountDueCents, 0);
  assert.equal(invoice.lineItems.length, 2);
});

test('job conversion preserves the saved discount when invoicing without a Sales agreement', async () => {
  const { db, worker } = setup();
  db.set('companies/company/workOrders/job', {
    estimateLineItems: [{ name: 'Service', unitAmountCents: 7000 }, { name: 'Product', unitAmountCents: 3000 }],
    estimateSubtotalCents: 10000, estimateDiscountCents: 1250, estimateTotalCents: 8750,
  }, { merge: true });
  const invoice = await worker.create(request({ agreementId: '', contractId: '' }));
  assert.equal(invoice.discountAmountCents, 1250);
  assert.equal(invoice.totalAmountCents, 8750);
});

test('a saved job estimate snapshot preserves combined scope without a Sales agreement',async()=>{
 const f=setup();f.db.set('companies/company/workOrders/job',{rate:10000,estimateLineItems:[{name:'Service',quantity:1,unitAmountCents:7000,totalAmountCents:7000,type:'service'},{name:'Part',quantity:3,unitAmountCents:1000,totalAmountCents:3000,type:'material'}]},{merge:true});
 const result=await f.worker.create(request({agreementId:'',contractId:'',invoiceDraft:{lineItems:[{name:'Wrong',quantity:1,unitAmountCents:10000,totalAmountCents:10000}]}}));assert.equal(result.lineItems.length,2);assert.equal(result.lineItems[1].name,'Part');
});
test('separate active parts block combined collection even if another job invoice exists',async()=>{
 const f=setup(),invoice=await f.worker.create(request());f.db.set('salesInvoices/part',{companyId:'company',customerId:'customer',jobId:'job',billingScope:'approvedPart',status:'open',amountPaidCents:0});await assert.rejects(f.worker.create(request()),{code:'failed-precondition'});
 f.db.set('salesInvoices/part',{status:'void'},{merge:true});assert.equal((await f.worker.create(request())).id,invoice.id);
});

test('a job draft bills services and products while dropping retired task charges', async () => {
  const f = setup();
  f.db.set('companies/company/workOrders/job', {
    estimateTotalCents: 15000,
    estimateLineItems: [
      { id: 'service', type: 'service', taskIds: ['inspect'], unitAmountCents: 7000, totalAmountCents: 7000 },
      { id: 'part', type: 'material', unitAmountCents: 3000, totalAmountCents: 3000 },
      { id: 'scope_task_inspect', unitAmountCents: 5000, totalAmountCents: 5000 },
    ],
  }, { merge: true });
  const payload = request({ agreementId: '', contractId: '' });
  const invoice = await f.worker.create(payload);
  assert.deepEqual(invoice.lineItems.map(line => line.id), ['service', 'part']);
  assert.equal(invoice.totalAmountCents, 10000);
  assert.equal((await f.worker.create(payload)).id, invoice.id);
});

test('job invoices require revised acceptance for saved task charges and reject task-only drafts', async () => {
  const task = { id: 'inspection', sourceType: 'task', unitAmountCents: 5000, totalAmountCents: 5000 };
  const f = setup();
  f.db.set('salesAgreements/agreement', { totalAmountCents: 5000, lineItems: [task] }, { merge: true });
  await assert.rejects(f.worker.create(request()), /accept a revised estimate/);
  f.db.set('companies/company/workOrders/job', { estimateLineItems: [task], estimateTotalCents: 5000 }, { merge: true });
  await assert.rejects(f.worker.create(request({ agreementId: '', contractId: '' })), /priced service, visit, or product/);
  assert.equal((await f.db.collection('salesInvoices').get()).size, 0);
});

test('conversion rejects an existing task-priced draft and preserves an issued invoice', async () => {
  const f = setup();
  const path = 'salesInvoices/legacy';
  f.db.set(path, { companyId: 'company', jobId: 'job', status: 'draft', totalAmountCents: 5000,
    lineItems: [{ id: 'task', type: 'Task', name: 'Legacy checklist work', totalAmountCents: 5000 }] });
  await assert.rejects(f.worker.create(request()), /Remove legacy task charges/);
  f.db.set(path, { status: 'open' }, { merge: true });
  const issued = await f.worker.create(request());
  assert.equal(issued.id, 'legacy');
  assert.equal(issued.totalAmountCents, 5000);
});

test('a legacy job total cannot carry forward task prices through a fallback invoice line', async () => {
  const f = setup();
  f.db.set('companies/company/workOrders/job', { rateAmountCents: 5000 }, { merge: true });
  f.db.set('companies/company/workOrders/job/tasks/inspection', { billableLaborCents: 5000 });
  const invoiceDraft = { lineItems: [{ id: 'legacy-total', unitAmountCents: 5000, totalAmountCents: 5000 }] };
  await assert.rejects(f.worker.create(request({ agreementId: '', contractId: '', invoiceDraft })), /Save a revised estimate/);
  assert.equal((await f.db.collection('salesInvoices').get()).size, 0);
});
