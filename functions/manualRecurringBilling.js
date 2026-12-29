const {onCall}=require('firebase-functions/v2/https');
const admin=require('firebase-admin');
const {billingActor}=require('./billingAccess');
const {documentId,fail}=require('./companyActor');
const {pricing,key,millis,hash,money}=require('./billingMath');
const {billingPeriod}=require('./billingCalendar');
const {createRecurringPartCharges}=require('./recurringPartCharges');
const {createRecurringChemicalCharges}=require('./recurringChemicalCharges');
const deliveries = require('./chemicalDeliveryBilling');
const {agreementTerms,readAgreement}=require('./billingAgreementTerms');
const {customerBillingResetActive}=require('./companyBillingResetState');
const { agreementServiceHeld, customerBillingEnabled } = require('./agreementServiceState');
const { linkedPlans } = require('./agreementServiceLifecycle');
const chemicalReview = require('./chemicalInvoiceReview');

function defaultInvoiceSettings(subscription) {
  const periodStart = subscription.manualBillingNextPeriodStart || subscription.currentPeriodStart;
  const nextInvoiceAt = subscription.manualBillingNextInvoiceAt || subscription.firstInvoiceSendAt || periodStart;
  const sendAt = millis(nextInvoiceAt);
  if (key(subscription.status) !== 'active' || !subscription.customerId || !(Number(subscription.amountCents) > 0) ||
      subscription.devMockData || subscription.devMockBillingScenario || subscription.customerDeactivatedAt ||
      subscription.onboardingWorkflowVersion === 1 || subscription.onboardingCollectionMethod === 'savedMethod' ||
      subscription.billingReviewRequired || agreementServiceHeld(subscription) ||
      subscription.autopayEnabled || ['active', 'checkoutstarted', 'pastdue'].includes(key(subscription.autopayStatus)) ||
      subscription.stripeSubscriptionId || subscription.stripeStatus || subscription.checkoutHold || subscription.checkoutCancellationRequested ||
      (subscription.checkoutSessionId && !['expired', 'canceled', 'failed'].includes(key(subscription.checkoutStatus))) ||
      !['', 'manualInvoices', 'manualUntilAutopay'].includes(subscription.billingCollectionMethod || '') ||
      !['email', 'customerPortal'].includes(subscription.invoiceDeliveryMethod || 'email') ||
      (subscription.manualBillingScheduleUpdatedAt && subscription.manualBillingAutoSendEnabled === false) ||
      !Number.isFinite(sendAt) || !sendAt || !millis(periodStart)) return null;

  if (subscription.manualBillingEnabled === true && subscription.manualBillingAutoSendEnabled === true &&
      subscription.billingCollectionMethod === 'manualInvoices') return null;

  return {
    billingCollectionMethod: 'manualInvoices',
    manualBillingEnabled: true,
    manualBillingAutoSendEnabled: true,
    manualBillingStatus: subscription.manualBillingLastInvoiceId ? 'invoiceCreated' : 'readyToInvoice',
    manualBillingNextInvoiceAt: nextInvoiceAt,
    nextAction: 'sendScheduledInvoice',
  };
}

function eligibility(subscription,now,scheduled=false){
  if (agreementServiceHeld(subscription)) return 'This service agreement is paused or ended.';
  if(subscription.manualBillingEnabled!==true||subscription.autopayEnabled===true||subscription.billingCollectionMethod==='automaticStripe'||subscription.stripeSubscriptionId||subscription.checkoutHold)
    return 'Collection is owned by Stripe or a pending autopay setup. Resolve that setup before manual billing.';
  if(!['active','notstarted','pastdue','pendingpaymentmethod','pendingstripe','pending','manual','draft',''].includes(key(subscription.status)))return 'This subscription is not billable.';
  const date=millis(subscription.manualBillingNextInvoiceAt||subscription.manualBillingNextPeriodStart||subscription.currentPeriodStart||subscription.createdAt);
  if(!date||!Number.isFinite(date))return 'Choose the first billing date before generating invoices.';
  if(scheduled&&date>now.getTime())return 'notDue';
  return '';
}
function createManualRecurringBilling(db,now=()=>new Date(),stripeProvider=()=>require('./stripe/stripeClient').getStripe()){
  async function generate({subscriptionId,companyId,expectedPeriodStartMillis,uid,scheduled=false,memo='',devMockScenario=false}){
    documentId(subscriptionId,'Billing subscription');
    const ref=db.collection('salesBillingSubscriptions').doc(subscriptionId);
    return db.runTransaction(async tx=>{
      const snap=await tx.get(ref);if(!snap.exists)fail('not-found','Billing subscription not found.');
      let subscription={...snap.data(),id:snap.id};
      if(companyId&&companyId!==subscription.companyId)fail('permission-denied','This subscription belongs to another company.');
      const actor=scheduled?null:await billingActor(db,tx,subscription.companyId,uid);
      const companySnap=await tx.get(db.collection('companies').doc(subscription.companyId));
      const company=companySnap.data()||{};
      if(!companySnap.exists)fail('failed-precondition','Company is unavailable.');
      if(await customerBillingResetActive(db,tx,subscription.companyId)){
        if(scheduled)return {skipped:'billingReset'};
        fail('failed-precondition','Customer billing is being reset. Try again after the reset completes.');
      }
      // An operator retries the exact displayed period; it must never advance another period.
      if(!scheduled&&!Number.isSafeInteger(expectedPeriodStartMillis))fail('invalid-argument','Refresh the billing period before generating an invoice.');
      const currentStart=millis(subscription.manualBillingNextPeriodStart||subscription.currentPeriodStart||subscription.agreementSnapshot?.acceptedAt||subscription.createdAt);
      const requestedStart=scheduled?currentStart:expectedPeriodStartMillis;
      const commandRef=ref.collection('manualInvoiceCommands').doc(hash(String(requestedStart)));
      const command=await tx.get(commandRef);
      if(command.exists)return {...command.data().result,created:false};
      if(requestedStart!==currentStart)fail('failed-precondition','The billing period changed. Refresh before generating the next invoice.');
      if(!subscription.customerId)fail('failed-precondition','Choose the customer before generating invoices.');
      // Demo plans stay disabled for scheduled runs and the public generation callable.
      const mockRun=devMockScenario&&!scheduled&&subscription.devMockData===true&&subscription.devMockBillingScenario===true;
      const defaults = scheduled && customerBillingEnabled(company) && defaultInvoiceSettings(subscription);
      const linkedAgreement = defaults ? await readAgreement(tx, db, subscription) : null;
      let applyDefaults = Boolean(defaults);
      if (defaults && subscription.agreementId) {
        const plans = key(linkedAgreement.status) === 'accepted'
          ? await linkedPlans(tx, db, { ...linkedAgreement, id: subscription.agreementId }) : [];
        applyDefaults = plans.length === 1 && plans[0].id === subscriptionId;
        if (!applyDefaults && subscription.manualBillingEnabled !== true) return { skipped: 'invoiceSetupNeedsReview' };
      }
      if (applyDefaults) subscription = { ...subscription, ...defaults };
      const reason=eligibility(mockRun?{...subscription,manualBillingEnabled:true}:subscription,now(),scheduled && !applyDefaults);
      if(reason){if(scheduled)return {skipped:reason};fail('failed-precondition',reason);}
      const agreement=linkedAgreement||await readAgreement(tx,db,subscription),terms=agreementTerms(subscription,agreement,company);
      if (agreementServiceHeld(agreement)) {
        if (scheduled) return {skipped:'agreementOnHold'};
        fail('failed-precondition','This service agreement is paused or ended.');
      }
      if(subscription.onboardingWorkflowVersion===1&&(key(agreement.status)!=='accepted'||subscription.onboardingAuthorizationHash!==require('./serviceOnboarding').authorizationHash({...agreement,id:subscription.agreementId}))){
        if(!scheduled)fail('failed-precondition','The current service agreement needs acceptance before billing.');
        return {skipped:'agreementNeedsAcceptance'};
      }
      const period=billingPeriod(subscription,company,now());
      const mirrorInvoiceDefaults = stamp => {
        if (applyDefaults && subscription.agreementId && agreement.billingSubscriptionId === subscriptionId) {
          const { billingCollectionMethod, manualBillingEnabled, manualBillingAutoSendEnabled, nextAction } = defaults;
          tx.set(db.collection('salesAgreements').doc(subscription.agreementId), {
            billingCollectionMethod, manualBillingEnabled, manualBillingAutoSendEnabled,
            billingFlowNextAction: nextAction, billingFlowUpdatedAt: stamp, updatedAt: stamp,
          }, { merge: true });
        }
      };
      if(terms.closed || terms.endAt && period.periodStart.getTime()>=terms.endAt){
        if(!scheduled)fail('failed-precondition','This service agreement has ended. No new billing period can be created.');
        tx.set(ref,{status:'expired',manualBillingEnabled:false,manualBillingAutoSendEnabled:false,manualBillingStatus:'agreementEnded',nextAction:'reviewEndedAgreement',updatedAt:now()},{merge:true});
        return {skipped:'agreementEnded'};
      }
      if(terms.endAt && period.periodEnd.getTime()>terms.endAt){
        if(!scheduled)fail('failed-precondition','This final billing period extends beyond the service agreement. Review its final invoice amount before billing.');
        tx.set(ref,{manualBillingStatus:'finalPeriodReview',billingReviewRequired:true,billingReviewReason:'finalPeriodExtendsBeyondAgreement',nextAction:'reviewFinalInvoice',updatedAt:now()},{merge:true});
        return {skipped:'finalPeriodReview'};
      }
      if (scheduled && period.invoiceSendAt > now()) {
        if (applyDefaults) {
          const stamp = now();
          tx.set(ref, { ...defaults, updatedAt: stamp }, { merge: true });
          mirrorInvoiceDefaults(stamp);
        }
        return { skipped: 'notDue' };
      }
      let price=pricing(subscription);
      const initialProration=subscription.onboardingWorkflowVersion===1&&subscription.onboardingProrationApplied===true&&
        millis(subscription.onboardingInitialPeriodStart)===period.periodStart.getTime()&&Array.isArray(subscription.onboardingInitialLineItems);
      if(initialProration){
        const lines=subscription.onboardingInitialLineItems,subtotalAmountCents=lines.reduce((sum,line)=>sum+Number(line.totalAmountCents||0),0);
        const taxAmountCents=Number(subscription.onboardingInitialTaxAmountCents||0),discountAmountCents=Number(subscription.onboardingInitialDiscountAmountCents||0);
        price={...price,lines,subtotalAmountCents,taxAmountCents,discountAmountCents,totalAmountCents:subtotalAmountCents-discountAmountCents+taxAmountCents};
      }
      const invoiceRef=db.collection('salesInvoices').doc(period.invoiceId),invoice=await tx.get(invoiceRef);
      if(invoice.exists&&(invoice.data().companyId!==subscription.companyId||invoice.data().billingSubscriptionId!==subscriptionId))fail('failed-precondition','An unrelated invoice uses this billing period identifier.');
      const partBilling=createRecurringPartCharges(db,null,now);
      const parts=invoice.exists?{eligible:[],invalid:[]}:await partBilling.readManual(tx,subscription);
      const partTotal=parts.eligible.reduce((sum,snap)=>sum+snap.data().amountCents,0);
      const timestamp=now();
      const chemicalBilling=createRecurringChemicalCharges(db);
      const chemicals=invoice.exists?{lines:[],issues:[]}:await chemicalBilling.readUsage(tx,subscription,agreement,company,timestamp.getTime());
      const chemicalTotal=chemicals.lines.reduce((sum,line)=>sum+line.totalAmountCents,0);
      const deliveryRows=invoice.exists?[]:await deliveries.readManualDeliveries(db,tx,{...subscription,id:subscriptionId},timestamp.getTime());
      const deliveryLines=deliveryRows.flatMap(row=>deliveries.linesFor(row.data()));
      const deliveryHolds=deliveryRows.filter(row=>deliveries.pendingCost(row.data())).map(row=>row.id);
      const deliveryTotal=deliveryLines.reduce((sum,line)=>sum+line.totalAmountCents,0);
      const subtotal=money(price.subtotalAmountCents+partTotal+chemicalTotal+deliveryTotal,'Invoice subtotal',true);
      const total=money(price.totalAmountCents+partTotal+chemicalTotal+deliveryTotal,'Invoice total');
      const reviewPolicy=!invoice.exists&&(chemicalTotal||deliveryTotal||chemicals.issues.length||subscription.variableAutopayAuthorization)
        ? (await tx.get(chemicalReview.policies(db).doc(subscription.companyId))).data() : null;
      const review=invoice.exists?null:chemicalReview.makeReview({policy:reviewPolicy,subscription,baseCents:price.totalAmountCents,
        extraCents:chemicalTotal+deliveryTotal,totalCents:total,issues:[...chemicals.issues,...deliveryHolds],otherVariable:partTotal>0});
      const customerPaymentRequired=review ? review.collection==='manual' : (chemicalTotal>0||deliveryTotal>0)&&subscription.onboardingCollectionMethod==='savedMethod';
      const send=!review&&!deliveryHolds.length&&scheduled&&(subscription.manualBillingAutoSendEnabled===true||customerPaymentRequired)&&['email','customerPortal'].includes(subscription.invoiceDeliveryMethod||'email');
      const fields={id:invoiceRef.id,companyId:subscription.companyId,companyName:subscription.companyName||company.name||'',customerId:subscription.customerId,
        customerUserId:subscription.customerUserId||null,customerName:subscription.customerName||'',email:subscription.email||'',
        relationshipId:subscription.relationshipId||subscription.customerCompanyRelationshipId||'',customerCompanyRelationshipId:subscription.customerCompanyRelationshipId||subscription.relationshipId||'',
        serviceLocationIds:subscription.serviceLocationIds||[],serviceLocationSnapshots:subscription.serviceLocationSnapshots||[],agreementId:subscription.agreementId||'',jobId:'',billingProfileId:subscription.billingProfileId||'',
        billingSubscriptionId:subscriptionId,stripeConnectedAccountId:company.stripeConnectedAccountId||subscription.stripeConnectedAccountId||'',invoiceNumber:period.invoiceNumber,type:'subscription',sourceType:'manualBillingSubscription',
        ...(mockRun?{devMockData:true,devMockBillingScenario:true}:{}),
        status:deliveryHolds.length||review?'draft':'open',deliveryMethod:subscription.invoiceDeliveryMethod||'email',billingCollectionMethod:customerPaymentRequired?'manualInvoices':subscription.billingCollectionMethod||'manualUntilAutopay',
        autopayStatus:subscription.autopayStatus||'unavailable',receiptDeliveryMethod:subscription.receiptDeliveryMethod||subscription.invoiceDeliveryMethod||'email',receiptsEnabled:subscription.receiptsEnabled!==false,
        currency:price.currency,lineItems:[...price.lines,...parts.eligible.map(partBilling.lineFor),...chemicals.lines,...deliveryLines],recurringPartChargeIds:parts.eligible.map(snap=>snap.id),
        ...(deliveryRows.length?deliveries.invoicePatch(deliveryRows.map(row=>row.id),deliveryHolds):{}),
        ...(chemicalTotal||chemicals.issues.length?{chemicalBillingIssues:chemicals.issues,chemicalCustomerPaymentRequired:customerPaymentRequired}:{}),
        ...(review?{chemicalInvoiceReview:review,chemicalCustomerPaymentRequired:customerPaymentRequired}:{}),
        subtotalAmountCents:subtotal,discountAmountCents:price.discountAmountCents,taxAmountCents:price.taxAmountCents,totalAmountCents:total,
        amountPaidCents:0,amountDueCents:total,writeOffAmountCents:0,scheduledSendAt:period.invoiceSendAt,billingPeriodStart:period.periodStart,billingPeriodEnd:period.periodEnd,dueDate:period.dueDate,
        memo:String(memo||subscription.manualInvoiceMemo||'').slice(0,5000),recurringManualInvoice:true,manualBilling:{generatedFromSubscriptionId:subscriptionId,periodStartKey:period.invoiceId,autoGenerated:scheduled},createdByUserId:actor?.uid||'scheduled-manual-invoice',createdAt:timestamp,updatedAt:timestamp};
      if(!invoice.exists){
        tx.set(invoiceRef,fields);
        chemicalReview.reviewAlert(db,tx,invoiceRef.id,subscription.companyId,review,timestamp);
        partBilling.claimManual(tx,parts,invoiceRef.id);
        chemicalBilling.claimUsage(tx,chemicals,invoiceRef.id,timestamp);
        deliveries.claimManualDeliveries(tx,deliveryRows,invoiceRef.id);
      }
      mirrorInvoiceDefaults(timestamp);
      tx.set(ref,{...(applyDefaults ? defaults : {}),
        billingTimeZone:period.timeZone,billingAnchorDay:period.anchorDay,billingSendAnchorDay:period.sendAnchorDay,
        manualBillingLastInvoiceId:period.invoiceId,manualBillingLastInvoiceNumber:period.invoiceNumber,manualBillingLastInvoiceAt:timestamp,
        manualBillingLastPeriodStart:period.periodStart,manualBillingLastPeriodEnd:period.periodEnd,manualBillingLastInvoiceDueDate:period.dueDate,
        manualBillingNextPeriodStart:period.nextPeriodStart,manualBillingNextPeriodEnd:period.nextPeriodEnd,manualBillingNextInvoiceAt:period.nextInvoiceAt,manualBillingNextDueDate:period.nextDueDate,
        manualBillingStatus:'invoiceCreated',manualBillingUpdatedAt:timestamp,updatedAt:timestamp},{merge:true});
      if(send&&!invoice.exists){
        if(deliveryRows.length) deliveries.queueDeliveryEmail(db,tx,fields,timestamp);
        else tx.set(db.collection('billingEmailQueue').doc(period.invoiceId),{companyId:subscription.companyId,invoiceId:period.invoiceId,status:'pending',createdAt:timestamp});
      }
      const result={invoiceId:period.invoiceId,invoiceNumber:period.invoiceNumber,created:!invoice.exists};
      tx.set(commandRef,{createdAt:timestamp,actorUserId:actor?.uid||'scheduler',result});
      return result;
    });
  }
  async function runScheduled(sendEmail){
    let scanned = 0, created = 0, failed = 0;
    async function processSubscriptions(field, value, shouldProcess) {
      let cursor = null;
      do {
        let query = db.collection('salesBillingSubscriptions').where(field, '==', value).orderBy('__name__').limit(200);
        if (cursor) query = query.startAfter(cursor.id);
        const page = await query.get();
        for (const doc of page.docs) {
          const subscription = doc.data();
          if (!shouldProcess(subscription)) continue;
          scanned++;
          try {
            if (subscription.checkoutHold && !subscription.stripeSubscriptionId) {
              await require('./subscriptionCheckout').createSubscriptionCheckout(db, stripeProvider(), now).releaseExpiredHold(doc.ref);
            }
            const result = await generate({ subscriptionId: doc.id, scheduled: true });
            if (result.created) created++;
            if (!agreementServiceHeld(subscription) && subscription.onboardingWorkflowVersion === 1 &&
                subscription.onboardingCollectionMethod === 'savedMethod') {
              const invoices = await db.collection('salesInvoices').where('billingSubscriptionId', '==', doc.id).get();
              const collector = require('./savedCustomerPayments').createSavedCustomerPayments(db, stripeProvider(), now);
              for (const invoice of invoices.docs) {
                const bill = invoice.data();
                if (!bill.chemicalCustomerPaymentRequired && ['open', 'overdue', 'partiallypaid'].includes(key(bill.status)) &&
                    Number(bill.amountDueCents || 0) >= 50) {
                  await collector.collectRecurringInvoice({ subscriptionId: doc.id, invoiceId: invoice.id });
                }
              }
            }
          } catch (error) {
            failed++;
            console.error('Manual billing generation failed', { subscriptionId: doc.id, error: error.message });
          }
        }
        cursor = page.size === 200 ? page.docs.at(-1) : null;
      } while (cursor);
    }
    await processSubscriptions('manualBillingEnabled', true, () => true);
    await processSubscriptions('status', 'active', subscription =>
      subscription.manualBillingEnabled !== true && Boolean(defaultInvoiceSettings(subscription)));
    // An interrupted sender may have delivered its email. Recover its state for
    // review instead of leaving it stuck forever or sending a second invoice.
    let deliveryCursor=null;
    do{
      let query=db.collection('billingEmailQueue').where('status','==','sending').orderBy('__name__').limit(200);
      if(deliveryCursor)query=query.startAfter(deliveryCursor);
      const page=await query.get();
      for(const item of page.docs)await db.runTransaction(async tx=>{const current=await tx.get(item.ref);if(current.data()?.status==='sending' && now().getTime()-millis(current.data()?.startedAt)>600000)tx.set(item.ref,{status:'reviewRequired',error:'Invoice email delivery was interrupted. Review before sending again.',updatedAt:now()},{merge:true});});
      deliveryCursor=page.size===200?page.docs.at(-1).id:null;
    }while(deliveryCursor);
    // Email retries never rewind service periods. Ambiguous send outcomes require review.
    const queue=await db.collection('billingEmailQueue').where('status','==','pending').limit(200).get();
    for(const item of queue.docs){
      if(['partApproval','chemicalDelivery'].includes(item.data().source))continue;
      const claimed = await db.runTransaction(async tx => {
        const current = await tx.get(item.ref);
        if (current.data()?.status !== 'pending') return false;
        const invoice = (await tx.get(db.collection('salesInvoices').doc(item.id))).data();
        const subId = invoice?.billingSubscriptionId;
        if (subId && invoice.recurringManualInvoice && invoice.companyId === current.data().companyId) {
          const subscription = (await tx.get(db.collection('salesBillingSubscriptions').doc(subId))).data();
          const agreement = invoice.agreementId ? (await tx.get(db.collection('salesAgreements').doc(invoice.agreementId))).data() : null;
          const deactivated = subscription?.customerDeactivatedAt && subscription.companyId === invoice.companyId && subscription.customerId === invoice.customerId;
          if (!subscription || deactivated || agreementServiceHeld(subscription) || agreementServiceHeld(agreement) || invoice.agreementId && !agreement) {
            tx.set(item.ref, { status: 'canceled', cancelReason: 'Recurring billing is paused or ended', updatedAt: now() }, { merge: true });
            return false;
          }
        }
        tx.set(item.ref, { status: 'sending', startedAt: now() }, { merge: true });
        return true;
      });
      if(!claimed)continue;
      try{const invoice=await db.collection('salesInvoices').doc(item.id).get();if(!invoice.data()?.sentAt)await sendEmail(item.data());await item.ref.set({status:'sent',completedAt:now()},{merge:true});}
      catch(error){failed++;await item.ref.set({status:'reviewRequired',error:String(error.message).slice(0,1000),updatedAt:now()},{merge:true});}
    }
    return {scanned,created,failed};
  }
  return {generate,runScheduled};
}
exports.createManualRecurringBilling=createManualRecurringBilling;
exports.eligibility=eligibility;
exports.createManualSalesSubscriptionInvoice=onCall({cors:true},request=>createManualRecurringBilling(admin.firestore()).generate({subscriptionId:request.data?.billingSubscriptionId,companyId:request.data?.companyId,expectedPeriodStartMillis:request.data?.expectedPeriodStartMillis,memo:request.data?.memo,uid:request.auth?.uid}));
