const {test}=require('node:test');const assert=require('node:assert/strict');
const {MemoryFirestore}=require('./testSupport/memoryFirestore');
const {createSubscriptionCheckout}=require('./subscriptionCheckout');
const now=new Date('2026-11-03T18:00:00Z');
const base=()=>({'companies/company':{ownerId:'owner',customerBillingEnabled:true,stripeConnectedAccountId:'acct_pool'},'salesBillingSubscriptions/sub':{companyId:'company',customerUserId:'homeowner',customerId:'customer',email:'homeowner@example.test',stripeConnectedAccountId:'acct_pool',amountCents:8000,currency:'usd',interval:'month',intervalCount:1,lineItems:[{name:'Service',quantity:1,unitAmountCents:10000,totalAmountCents:10000},{name:'Discount',type:'discount',quantity:1,unitAmountCents:-2000,totalAmountCents:-2000}]}});
const request=extra=>({auth:{uid:'homeowner',token:{email_verified:true,email:'homeowner@example.test'}},data:{companyId:'company',billingSubscriptionId:'sub',successUrl:'https://dripdrop-poolapp.com/client/finance',cancelUrl:'https://dripdrop-poolapp.com/client/finance',...extra}});
function fixture(seed=base()){
 const db=new MemoryFirestore(seed),sessions=new Map(),customers=new Map(),subscriptions=[],calls=[];
 const stripe={accounts:{retrieve:async()=>({charges_enabled:true})},customers:{create:async(params,options)=>{if(!customers.has(options.idempotencyKey))customers.set(options.idempotencyKey,{...params,id:`cus_${customers.size+1}`});return customers.get(options.idempotencyKey);},retrieve:async id=>[...customers.values()].find(c=>c.id===id)||{id,metadata:{companyId:'company'}}},subscriptions:{list:async()=>({data:subscriptions,has_more:false})},checkout:{sessions:{create:async(params,options)=>{calls.push({params,options});if(!sessions.has(options.idempotencyKey))sessions.set(options.idempotencyKey,{...params,id:`cs_${sessions.size+1}`,status:'open',url:'https://checkout.stripe.com/local'});return sessions.get(options.idempotencyKey);},retrieve:async id=>[...sessions.values()].find(s=>s.id===id),expire:async id=>{const session=[...sessions.values()].find(s=>s.id===id);if(session.status==='complete')throw Error('Already complete');session.status='expired';return session;}}}};
 return {db,stripe,sessions,subscriptions,customers,calls,worker:createSubscriptionCheckout(db,stripe,()=>now)};
}
test('two recurring setup tabs reuse one customer/session and exact discounted price',async()=>{const f=fixture();await Promise.all([f.worker.start(request()),f.worker.start(request())]);assert.equal(f.sessions.size,1);assert.equal(f.customers.size,1);assert.equal(f.calls[0].params.line_items[0].price_data.unit_amount,8000);assert.equal(f.calls[0].params.subscription_data.application_fee_percent,0);});
test('only a confirmed expired Checkout can release the manual-billing hold',async()=>{
 const f=fixture();await f.worker.start(request());const ref=f.db.doc('salesBillingSubscriptions/sub');
 assert.equal(await f.worker.releaseExpiredHold(ref),false);[...f.sessions.values()][0].status='expired';
 assert.equal(await f.worker.releaseExpiredHold(ref),true);assert.equal((await ref.get()).data().checkoutHold,false);
});
test('method/price changes expire the previous session and never create two payable sessions',async()=>{const f=fixture();await f.worker.start(request());await f.worker.start(request({paymentMethodType:'ach'}));assert.equal(f.sessions.size,2);assert.equal([...f.sessions.values()].filter(s=>s.status==='open').length,1);assert.deepEqual(f.calls.at(-1).params.payment_method_types,['us_bank_account']);assert.equal(f.calls.at(-1).params.subscription_data.application_fee_percent,0.19);});
test('reopening recurring Checkout replaces a payable session that used the previous fee',async()=>{
 const f=fixture();await f.worker.start(request());
 const record=f.db.records.get('salesBillingSubscriptions/sub');
 const attempt=f.db.records.get(`salesBillingSubscriptions/sub/checkoutAttempts/${record.checkoutAttemptId}`);
 attempt.params.subscription_data.application_fee_percent=0.08;
 await f.worker.start(request());
 assert.equal([...f.sessions.values()][0].status,'expired');
 assert.equal(f.sessions.size,2);
 assert.equal(f.calls.at(-1).params.subscription_data.application_fee_percent,0);
});
test('Stripe Billing card subscriptions leave the fee at zero on larger invoices',async()=>{
 const records=base();
 records['salesBillingSubscriptions/sub'].amountCents=50000;
 records['salesBillingSubscriptions/sub'].lineItems=[];
 const f=fixture(records);
 await f.worker.start(request());
 assert.equal(f.calls[0].params.subscription_data.application_fee_percent,0);
});
test('a completed session or unsynchronized Stripe subscription cannot be duplicated',async()=>{const f=fixture();await f.worker.start(request());[...f.sessions.values()][0].status='complete';const result=await f.worker.start(request({paymentMethodType:'ach'}));assert.equal(result.status,'processing');assert.equal(f.sessions.size,1);f.subscriptions.push({id:'sub_existing',status:'past_due',metadata:{salesBillingSubscriptionId:'sub'}});const recovered=await f.worker.start(request());assert.equal(recovered.status,'already_active');assert.equal(f.sessions.size,1);});
test('a saved unpaid/paused subscription must be managed, not replaced',async()=>{for(const stripeStatus of ['active','trialing','past_due','unpaid','paused','incomplete']){const seed=base();Object.assign(seed['salesBillingSubscriptions/sub'],{stripeSubscriptionId:'sub_existing',stripeStatus});const f=fixture(seed);assert.equal((await f.worker.start(request())).status,'already_active');assert.equal(f.calls.length,0);}});
test('unsettled manual debt blocks autopay; paid service period and future start defer collection',async()=>{const seed=base();seed['salesInvoices/manual']={companyId:'company',billingSubscriptionId:'sub',status:'open',totalAmountCents:8000,amountDueCents:8000};const f=fixture(seed);await assert.rejects(f.worker.start(request()),{code:'failed-precondition'});f.db.set('salesInvoices/manual',{...seed['salesInvoices/manual'],status:'paid',amountDueCents:0,amountPaidCents:8000,billingPeriodEnd:new Date('2026-12-01T08:00:00Z')});await f.worker.start(request());assert.equal(f.calls[0].params.subscription_data.trial_end,Math.floor(Date.parse('2026-12-01T08:00:00Z')/1000));});
test('fractional service quantities are retained in accepted totals; mismatches and unsafe return URLs fail',async()=>{const seed=base();Object.assign(seed['salesBillingSubscriptions/sub'],{amountCents:5000,lineItems:[{name:'Half service',quantity:0.5,unitAmountCents:10000,totalAmountCents:5000,stripePriceId:'price_stale'}]});const f=fixture(seed);await f.worker.start(request());assert.equal(f.calls[0].params.line_items[0].price_data.unit_amount,5000);assert.equal(f.calls[0].params.line_items[0].price,undefined);await assert.rejects(f.worker.start(request({successUrl:'https://attacker.test/'})),{code:'invalid-argument'});f.db.set('salesBillingSubscriptions/sub',{amountCents:4000},{merge:true});await assert.rejects(f.worker.start(request()),{code:'failed-precondition'});});
test('platform checkout is reserved as well and company subscriptions prevent a second setup',async()=>{const f=fixture(),req=request();req.auth.uid='owner';const config={platform:true,plan:{stripePriceId:'price_app'}};await Promise.all([f.worker.start(req,config),f.worker.start(req,config)]);assert.equal(f.sessions.size,1);f.db.set('companies/company/subscriptions/existing',{stripeSubscriptionId:'sub_app',status:'active'});assert.equal((await f.worker.start(req,config)).status,'already_active');assert.equal(f.sessions.size,1);});
test('other customer, non-finance staff, foreign account and revoked member cannot initiate setup',async()=>{for(const variant of ['other','foreign','revoked']){const seed=base(),req=request();if(variant==='foreign')seed['salesBillingSubscriptions/sub'].stripeConnectedAccountId='acct_foreign';else{req.auth.uid=variant;seed[`users/${variant}/userAccess/company`]={roleId:'role',status:variant==='revoked'?'revoked':'active'};seed['companies/company/roles/role']={permissionIdList:variant==='revoked'?['404']:[]};}await assert.rejects(fixture(seed).worker.start(req));}});
