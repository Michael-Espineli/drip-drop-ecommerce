const {test}=require('node:test');const assert=require('node:assert/strict');
const {MemoryFirestore}=require('./testSupport/memoryFirestore');
const {createStripeLifecycle}=require('./stripeLifecycle');
const {createPayoutReconciliation}=require('./payoutReconciliation');
const now=new Date('2026-11-03T18:00:00Z');
function setup(){
 const db=new MemoryFirestore({'companies/company':{ownerId:'owner',stripeConnectedAccountId:'acct_pool'},'salesPayments/receipt':{companyId:'company',invoiceId:'invoice',stripeConnectedAccountId:'acct_pool',stripeChargeId:'ch_local',amountCents:10000,status:'posted'}});
 const state={payout:{id:'po_test',status:'paid',automatic:true,reconciliation_status:'completed',amount:9700,currency:'usd',arrival_date:1793728800,created:1793728800,method:'standard',type:'bank_account'},rows:[{id:'txn_charge',source:'ch_local',amount:10000,fee:300,net:9700,currency:'usd',type:'charge',created:1793728800}],pages:[]};
 const stripe={payouts:{retrieve:async()=>state.payout,list:async()=>({data:[state.payout],has_more:false})},balanceTransactions:{list:async args=>{state.pages.push(args);const offset=args.starting_after?state.rows.findIndex(row=>row.id===args.starting_after)+1:0;return {data:state.rows.slice(offset,offset+100),has_more:offset+100<state.rows.length};}}};
 const lifecycle=createStripeLifecycle(db,stripe,()=>now);return {db,state,stripe,lifecycle,worker:createPayoutReconciliation(db,stripe,lifecycle,()=>now)};
}
const event=(id='evt_payout')=>({id,type:'payout.paid',account:'acct_pool',data:{object:{id:'po_test'}}});
test('payout reconciles gross, fee and net to its receipt without changing collected money',async()=>{const f=setup();await f.lifecycle.handle(event());await f.lifecycle.handle(event());const payout=(await f.db.doc('companies/company/stripePayouts/po_test').get()).data(),receipt=(await f.db.doc('salesPayments/receipt').get()).data();assert.equal(payout.grossAmountCents,10000);assert.equal(payout.feeAmountCents,300);assert.equal(payout.netAmountCents,9700);assert.equal(payout.reconciliationStatus,'reconciled');assert.equal(receipt.amountCents,10000);assert.deepEqual(receipt.stripePayoutIds,['po_test']);assert.equal(f.state.pages.length,1);});
test('all transaction pages are included, and unmatched ledger entries require review',async()=>{const f=setup();f.state.rows=Array.from({length:205},(_,i)=>({id:`txn_${i}`,source:'ch_external',amount:100,fee:2,net:98,currency:'usd',type:'charge',created:1793728800}));f.state.payout.amount=205*98;await f.worker.sync(event(),'po_test');const payout=(await f.db.doc('companies/company/stripePayouts/po_test').get()).data();assert.equal(f.state.pages.length,3);assert.equal(payout.transactionCount,205);assert.equal(payout.unmatchedTransactionCount,205);assert.equal(payout.reconciliationDifferenceCents,0);assert.equal(payout.reconciliationStatus,'reviewRequired');});
test('delayed paid events preserve a current failed payout and original creation timestamp',async()=>{const f=setup();await f.worker.sync(event(),'po_test');const created=(await f.db.doc('companies/company/stripePayouts/po_test').get()).data().createdAt;f.state.payout.status='failed';f.state.payout.failure_code='account_closed';await f.worker.sync(event('evt_old_paid'),'po_test');const saved=(await f.db.doc('companies/company/stripePayouts/po_test').get()).data();assert.equal(saved.status,'failed');assert.equal(saved.failureCode,'account_closed');assert.deepEqual(saved.createdAt,created);});
test('manual payouts do not falsely claim allocation to particular customer receipts',async()=>{const f=setup();f.state.payout.automatic=false;await f.worker.sync(event(),'po_test');const saved=(await f.db.doc('companies/company/stripePayouts/po_test').get()).data();assert.equal(saved.reconciliationStatus,'manualPayoutReview');assert.equal(saved.netAmountCents,null);assert.equal(f.state.pages.length,0);});
test('only current billing managers can request payout resynchronization',async()=>{const f=setup();await assert.rejects(f.worker.refresh({auth:{uid:'stranger'},data:{companyId:'company'}}),{code:'permission-denied'});assert.equal((await f.worker.refresh({auth:{uid:'owner'},data:{companyId:'company'}})).count,1);});

test('a payout created before allocation is available reconciles both invoice payments after completion', async () => {
 const f = setup();
 const payoutRef = f.db.doc('companies/company/stripePayouts/po_test');
 f.state.payout = {...f.state.payout, amount:14505, status:'pending', reconciliation_status:'in_progress'};
 await f.lifecycle.handle({...event('evt_created'), type:'payout.created'});
 const pending = (await payoutRef.get()).data();
 assert.equal(pending.reconciliationStatus, 'pending');
 assert.equal(pending.amountCents, 14505);
 assert.deepEqual([pending.grossAmountCents, pending.feeAmountCents, pending.netAmountCents, pending.reconciliationDifferenceCents], [null, null, null, null]);
 assert.equal(f.state.pages.length, 0);

 f.db.set('salesPayments/receipt_b', {companyId:'company', invoiceId:'invoice_b', stripeConnectedAccountId:'acct_pool',
   stripeChargeId:'ch_other', amountCents:5000, status:'posted'});
 f.db.set('salesInvoices/invoice', {companyId:'company', invoiceNumber:'DEV-PAYOUT-QA-B'});
 f.db.set('salesInvoices/invoice_b', {companyId:'company', invoiceNumber:'DEV-PAYOUT-QA-A'});
 f.state.payout = {...f.state.payout, status:'paid', reconciliation_status:'completed'};
 f.state.rows = [
   {...f.state.rows[0], fee:320, net:9680, fee_details:[{amount:320, type:'stripe_fee'}]},
   {...f.state.rows[0], id:'txn_other', source:'ch_other', amount:5000, fee:175, net:4825, fee_details:[{amount:175, type:'stripe_fee'}]},
 ];
 const completed = {...event('evt_allocated'), type:'payout.reconciliation_completed'};
 await f.lifecycle.handle(completed);
 await f.lifecycle.handle(completed);
 const payout = (await payoutRef.get()).data();
 assert.deepEqual([payout.transactionCount, payout.grossAmountCents, payout.feeAmountCents, payout.netAmountCents,
   payout.amountCents, payout.reconciliationDifferenceCents, payout.reconciliationStatus], [2, 15000, 495, 14505, 14505, 0, 'reconciled']);
 const allocated = await f.db.collection('companies/company/stripeBalanceTransactions').where('stripePayoutId', '==', 'po_test').get();
 assert.deepEqual(allocated.docs.flatMap(doc => doc.data().matchedInvoices).sort((a,b)=>a.number.localeCompare(b.number)), [
   {id:'invoice_b', number:'DEV-PAYOUT-QA-A'}, {id:'invoice', number:'DEV-PAYOUT-QA-B'},
 ]);
 assert.equal(f.state.pages.length, 1);
});

test('keeps an automatic payout that Stripe marks as unavailable for allocation', async () => {
 const f = setup();
 f.state.payout.reconciliation_status = 'not_applicable';
 await f.lifecycle.handle(event());
 const saved = (await f.db.doc('companies/company/stripePayouts/po_test').get()).data();
 assert.equal(saved.automatic, true);
 assert.equal(saved.amountCents, 9700);
 assert.equal(saved.reconciliationStatus, 'allocationUnavailable');
 assert.equal(saved.netAmountCents, null);
 assert.equal(f.state.pages.length, 0);
});

test('retries an incomplete transaction page without publishing misleading payout totals', async () => {
 const f = setup();
 const list = f.stripe.balanceTransactions.list;
 f.stripe.balanceTransactions.list = async () => ({data:[], has_more:true});
 await assert.rejects(f.lifecycle.handle(event()), {code:'unavailable'});
 assert.equal((await f.db.doc('companies/company/stripePayouts/po_test').get()).exists, false);
 f.stripe.balanceTransactions.list = list;
 await f.lifecycle.handle(event());
 assert.equal((await f.db.doc('companies/company/stripePayouts/po_test').get()).data().reconciliationStatus, 'reconciled');
});
