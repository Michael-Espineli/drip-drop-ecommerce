const {test,after}=require('node:test');
const assert=require('node:assert/strict');
const admin=require('firebase-admin');
const {initializeApp,deleteApp}=require('firebase/app');
const {getFirestore,connectFirestoreEmulator,doc,getDoc,getDocs,setDoc,updateDoc,deleteDoc,deleteField,collection,query,where,terminate}=require('firebase/firestore');
if(!process.env.FIRESTORE_EMULATOR_HOST) throw Error('This test requires the local Firestore emulator.');
const projectId='demo-dripdrop-workflow';
admin.initializeApp({projectId});const db=admin.firestore(),clients=[];
function client(uid){const app=initializeApp({projectId,apiKey:'local-test'},uid);const firestore=getFirestore(app);const [host,port]=process.env.FIRESTORE_EMULATOR_HOST.split(':');connectFirestoreEmulator(firestore,host,Number(port),{mockUserToken:{sub:uid,user_id:uid}});clients.push({app,firestore});return firestore;}
const tech=client('tech'),manager=client('manager'),viewer=client('viewer'),outsider=client('outsider'),operator=client('operator'),owner=client('owner');
const p='companies/company/';
const seeded=(async()=>{const docs={
 'companies/company':{ownerId:'owner'},'users/tech/userAccess/company':{roleId:'tech',roleName:'Technician'},'users/manager/userAccess/company':{roleId:'manager',roleName:'Team Lead'},'users/viewer/userAccess/company':{roleId:'viewer',roleName:'Viewer'},
 'users/operator/userAccess/company':{roleId:'operator',roleName:'Team Lead'},[p+'roles/operator']:{permissionIdList:['244']},[p+'routeMoveRequests/move']:{actorId:'operator',result:{status:200}},
 [p+'roles/tech']:{permissionIdList:['20','72','240','322','334']},[p+'roles/manager']:{permissionIdList:['424']},[p+'roles/viewer']:{permissionIdList:['420']},
 [p+'technicianRates/own']:{technicianId:'tech',amountCents:5000},[p+'technicianRates/other']:{technicianId:'other',amountCents:8000},
 [p+'technicianPayLineItems/own']:{technicianId:'tech',totalAmountCents:5000},[p+'technicianPayLineItems/other']:{technicianId:'other',totalAmountCents:8000},
 [p+'workOffers/offer']:{postedToBoard:true,status:'Posted',createdByUserId:'tech',claims:[]},[p+'payChangeRequests/own']:{technicianId:'tech'},[p+'payChangeRequests/other']:{technicianId:'other'},
 [p+'workLogs/own']:{userId:'tech',current:true},[p+'workLogs/other']:{userId:'other',current:true},[p+'shifts/own']:{techId:'tech',isCurrent:true},[p+'settings/companyWide']:{routeCoverageMode:'review'},[p+'paySettings/main']:{payrollEnabled:true},
 [p+'workOrders/job/tasks/task']:{workerId:'tech',payTypeId:'repair',status:'Scheduled'},[p+'serviceStops/stop']:{techId:'tech',payTypeId:'repair',operationStatus:'Not Finished'},
 [p+'settings/payStatements']:{category:'payStatements',increment:4,lastPreviewSummary:{technicianCount:2,totalAmountCents:10000,stopCount:3}},
 [p+'settings/payStatements/history/previous']:{totalAmountCents:10000}
 };const batch=db.batch();Object.entries(docs).forEach(([path,value])=>batch.set(db.doc(path),value));await batch.commit();})();
const denied=fn=>assert.rejects(fn,error=>error.code==='permission-denied');
test('company owners cannot create, change, or remove the platform customer limit override', async () => {
 await seeded;
 const existing = doc(owner, 'companies/override-test');
 const newCompany = doc(owner, 'companies/override-new');
 await db.doc('featureFlags/feature_flag_000').set({ enabled: true });
 await db.doc(existing.path).set({ ownerId: 'owner', customerLimitOverride: { mode: 'on' } });
 await denied(() => setDoc(newCompany, { ownerId: 'owner', customerLimitOverride: { mode: 'on' } }));
 await setDoc(newCompany, { ownerId: 'owner' });
 await denied(() => updateDoc(existing, { 'customerLimitOverride.mode': 'off' }));
 await denied(() => updateDoc(existing, { customerLimitOverride: deleteField() }));
 await updateDoc(existing, { name: 'Pool Company' });
 assert.deepEqual((await getDoc(existing)).data().customerLimitOverride, { mode: 'on' });
});
test('technicians read their own pay and cannot list or read another technician pay',async()=>{await seeded;await getDoc(doc(tech,p+'technicianPayLineItems/own'));await getDocs(query(collection(tech,p+'technicianPayLineItems'),where('technicianId','==','tech')));await denied(()=>getDocs(collection(tech,p+'technicianPayLineItems')));await denied(()=>getDoc(doc(tech,p+'technicianPayLineItems/other')));await denied(()=>getDoc(doc(tech,p+'technicianRates/other')));});
test('clients cannot forge pay, rates, decisions, work claims, clock records, or company approval policy',async()=>{await seeded;for(const [path,value] of [['technicianPayLineItems/own',{totalAmountCents:999999}],['technicianRates/own',{amountCents:999999}],['payChangeRequests/own',{status:'Approved'}],['workOffers/offer',{acceptedByUserId:'tech',status:'Accepted'}],['workLogs/own',{current:false}],['shifts/own',{isCurrent:false}],['settings/companyWide',{routeCoverageMode:'automatic'}],['paySettings/main',{payrollEnabled:false}],['roles/tech',{permissionIdList:['424']}]] ) await denied(()=>updateDoc(doc(tech,p+path),value));});
test('clock and request history is private and offered-work snapshots use the server list',async()=>{await seeded;await getDoc(doc(tech,p+'workLogs/own'));await getDoc(doc(tech,p+'payChangeRequests/own'));await denied(()=>getDoc(doc(tech,p+'workLogs/other')));await denied(()=>getDoc(doc(tech,p+'payChangeRequests/other')));await denied(()=>getDoc(doc(tech,p+'workOffers/offer')));await denied(()=>getDoc(doc(outsider,p+'paySettings/main')));});
test('hourly clock earnings and payroll audit history are writable only through the server', async () => {
 await seeded;
 const path = p + 'technicianPayLineItems/clock-earning';
 const line = { technicianId: 'tech', employeePayBasis: 'hourly', payrollSource: 'workLogs', totalAmountCents: 3000 };
 const correction = p + 'workLogs/own/payrollTimeCorrections/request';
 const result = p + 'payrollRuns/run/employeeResultRevisions/result';
 await denied(() => setDoc(doc(manager, path), line));
 await db.doc(path).set(line);
 await db.doc(correction).set({ status: 'approved' });
 await db.doc(result).set({ grossCents: 3000 });
 await getDoc(doc(tech, path));
 await denied(() => updateDoc(doc(manager, path), { calculationStatus: 'paid' }));
 await denied(() => deleteDoc(doc(manager, path)));
 await denied(() => getDoc(doc(tech, correction)));
 await denied(() => getDoc(doc(manager, result)));
});
test('pay readers and pay managers have distinct financial capabilities',async()=>{await seeded;await getDocs(collection(viewer,p+'technicianPayLineItems'));await denied(()=>updateDoc(doc(viewer,p+'technicianRates/own'),{amountCents:6000}));await updateDoc(doc(manager,p+'technicianRates/own'),{amountCents:6000});await denied(()=>updateDoc(doc(manager,p+'workOffers/offer'),{status:'Accepted'}));});
test('technician rate plans can be listed by payroll readers and created by payroll managers', async () => {
 await seeded;
 const path = p + 'companyRatePlans';
 const plan = {
  id: 'default', companyId: 'company', name: 'Default Rate Plan', status: 'active',
  effectiveStartDate: new Date(), createdAt: new Date(), createdByUserId: 'manager',
 };

 await getDocs(collection(manager, path));
 await denied(() => setDoc(doc(viewer, path, plan.id), { ...plan, createdByUserId: 'viewer' }));
 await denied(() => setDoc(doc(manager, path, plan.id), { ...plan, companyId: 'other-company' }));
 await denied(() => setDoc(doc(manager, path, plan.id), { ...plan, createdByUserId: 'viewer' }));
 await denied(() => setDoc(doc(manager, path, 'mismatched-id'), plan));
 const managerPlan = doc(manager, path, plan.id);
 await setDoc(managerPlan, plan, { merge: true });

 assert.deepEqual((await getDocs(collection(viewer, path))).docs.map(snapshot => snapshot.id), [plan.id]);
 assert.equal((await getDoc(doc(owner, path, plan.id))).exists(), true);
 await denied(() => getDocs(collection(tech, path)));
 await denied(() => getDoc(doc(outsider, path, plan.id)));
 await denied(() => updateDoc(managerPlan, { name: 'Changed' }));
 await denied(() => deleteDoc(managerPlan));
});
test('company payroll generation summaries follow payroll reader and manager permissions',async()=>{
 await seeded;
 for(const path of ['settings/payStatements','settings/payStatements/history/previous']){
  await denied(()=>getDoc(doc(tech,p+path)));await denied(()=>getDoc(doc(outsider,p+path)));
  await denied(()=>updateDoc(doc(tech,p+path),{totalAmountCents:999999}));
  await getDoc(doc(viewer,p+path));await denied(()=>updateDoc(doc(viewer,p+path),{totalAmountCents:999999}));
  await getDoc(doc(manager,p+path));
 }
 await updateDoc(doc(manager,p+'settings/payStatements'),{increment:5});
});
test('normal task completion cannot smuggle a pay-term or assignment change',async()=>{await seeded;await updateDoc(doc(tech,p+'workOrders/job/tasks/task'),{status:'Finished'});await denied(()=>updateDoc(doc(tech,p+'workOrders/job/tasks/task'),{contractedRate:999999}));await denied(()=>updateDoc(doc(tech,p+'workOrders/job/tasks/task'),{workerId:'other'}));await denied(()=>updateDoc(doc(tech,p+'serviceStops/stop'),{manualPayOverrideCents:999999}));});
test('operational moves use the command and client writes cannot forge its journal or revision',async()=>{
 await seeded;await getDoc(doc(operator,p+'routeMoveRequests/move'));
 await denied(()=>updateDoc(doc(operator,p+'serviceStops/stop'),{techId:'other'}));
 await denied(()=>updateDoc(doc(operator,p+'routeMoveRequests/move'),{result:{status:200,movedStopIds:['forged']}}));
 await denied(()=>setDoc(doc(manager,p+'routeMoveRequests/forged'),{actorId:'manager'}));
 await denied(()=>getDoc(doc(tech,p+'routeMoveRequests/move')));
 await denied(()=>updateDoc(doc(tech,p+'serviceStops/stop'),{assignmentRevision:99}));
});
test('new tasks cannot smuggle a contracted payment, accepted terms, or self-assignment',async()=>{await seeded;
 for(const payload of [{contractedRate:999999},{payrollAgreement:{offerId:'fake'}},{workerId:'tech',status:'Finished'}])await denied(()=>setDoc(doc(tech,p+'workOrders/job/tasks/forged'),payload));
 await setDoc(doc(tech,p+'workOrders/job/tasks/draft'),{name:'Additional finding',status:'Draft',workerId:'',contractedRate:0,payTypeId:'repair'});
});
test('client edits cannot rewrite a reviewed occurrence or its generation revision', async()=> {
 await seeded;
 await db.doc(p+'recurringServiceStop/reviewed').set({ day:'Friday', techId:'tech', routeScheduleRevision:1 });
 await denied(()=>updateDoc(doc(operator,p+'recurringServiceStop/reviewed'),{routeScheduleRevision:2}));
 await denied(()=>updateDoc(doc(operator,p+'recurringServiceStop/reviewed'),{day:'Monday'}));
 await denied(()=>updateDoc(doc(operator,p+'serviceStops/stop'),{recurringServiceStopDedupKey:'other|2026-11-06'}));
 await denied(()=>updateDoc(doc(operator,p+'serviceStops/stop'),{routeScheduleException:{action:'keep'}}));
 await updateDoc(doc(operator,p+'recurringServiceStop/reviewed'),{description:'Allowed detail edit'});
});
test('recurring service can be standalone or linked to a matching agreement', async () => {
 await seeded;
 const path = p + 'recurringServiceStop/links';
 const stop = doc(owner, path);
 const agreement = { companyId: 'company', customerId: 'customer', status: 'accepted' };
 const documents = {
  'salesAgreements/match': agreement,
  'salesAgreements/other-customer': { ...agreement, customerId: 'other-customer' },
  'salesAgreements/other-company': { ...agreement, companyId: 'another-company' },
  'salesBillingSubscriptions/linked': { ...agreement, agreementId: 'match' },
  'salesBillingSubscriptions/broken': { ...agreement, agreementId: 'missing' },
  'salesBillingSubscriptions/standalone': agreement,
 };
 const setup = db.batch();
 for (const [name, record] of Object.entries(documents)) setup.set(db.doc(name), record);
 await setup.commit();

 await setDoc(stop, { customerId: 'customer' });
 for (const agreementId of ['missing', 'other-customer', 'other-company']) {
  await denied(() => updateDoc(stop, { salesAgreementId: agreementId }));
 }
 await denied(() => setDoc(doc(owner, path + '-new'), { customerId: 'customer', salesAgreementId: 'missing' }));
 await denied(() => updateDoc(stop, { salesBillingSubscriptionId: 'broken' }));
 await updateDoc(stop, { salesBillingSubscriptionId: 'standalone' });
 await updateDoc(stop, { salesBillingSubscriptionId: 'linked' });
 await updateDoc(stop, { salesAgreementId: 'match' });
 await denied(() => updateDoc(stop, { customerId: 'different-customer' }));
 await denied(() => updateDoc(stop, { serviceAgreementId: 'other-company' }));

 await db.doc(path).set({ customerId: 'customer', serviceAgreementId: 'missing' });
 await updateDoc(stop, { description: 'Allowed unrelated edit for a legacy record' });
 await updateDoc(stop, { serviceAgreementId: 'match' });
 await updateDoc(stop, { serviceAgreementId: deleteField() });
 const platformAdmin = client('yRV5Ie18rrUSxT6UkWctPc99lMJ2');
 await denied(() => updateDoc(doc(platformAdmin, path), { salesAgreementId: 'other-company' }));
});
test('pay managers can maintain visit pay but cannot create or approve new task earnings', async () => {
 await seeded;
 const base = { technicianId: 'tech', serviceStopId: 'stop', calculationStatus: 'calculated', totalAmountCents: 3500 };
 await setDoc(doc(manager, p + 'technicianPayLineItems/new-visit'), { ...base, source: 'serviceStop' });
 await denied(() => setDoc(doc(manager, p + 'technicianPayLineItems/forged-task'), { ...base, source: 'serviceStopTask' }));
 await denied(() => updateDoc(doc(manager, p + 'technicianPayLineItems/new-visit'), { jobTaskId: 'task' }));
 await db.doc(p + 'technicianPayLineItems/legacy-task').set({ ...base, source: 'serviceStopTask' });
 const oldTask = doc(manager, p + 'technicianPayLineItems/legacy-task');
 await denied(() => updateDoc(oldTask, { calculationStatus: 'approved' }));
 await updateDoc(oldTask, { calculationStatus: 'voided' });
});
test('pay managers can add visit rates while legacy task rates stay historical', async () => {
 await seeded;
 const base = { technicianId: 'tech', amountCents: 3500, payBasis: 'serviceStop', rateType: 'flatPerStop' };
 await setDoc(doc(manager, p + 'technicianRates/new-visit'), base);
 await denied(() => setDoc(doc(manager, p + 'technicianRates/new-task'), { ...base, payBasis: 'serviceStopTask' }));
 await denied(() => updateDoc(doc(manager, p + 'technicianRates/new-visit'), { rateType: 'flatPerTask' }));
 await db.doc(p + 'technicianRates/legacy-task').set({ ...base, payBasis: 'serviceStopTask' });
 await denied(() => updateDoc(doc(manager, p + 'technicianRates/legacy-task'), { amountCents: 6000 }));
 await updateDoc(doc(manager, p + 'technicianRates/legacy-task'), { status: 'archived' });
});
test('payroll run records and reserved earnings are controlled by server commands', async () => {
 await seeded;
 await db.doc(p + 'payrollSchedules/main').set({ mode: 'automatic' });
 await db.doc(p + 'payrollRuns/period').set({ status: 'readyForExport' });
 await denied(() => getDoc(doc(tech, p + 'payrollRuns/period')));
 await denied(() => updateDoc(doc(manager, p + 'payrollSchedules/main'), { mode: 'manual' }));
 await denied(() => updateDoc(doc(manager, p + 'payrollRuns/period'), { status: 'paidExternally' }));
 const path = p + 'technicianPayLineItems/reserved';
 await db.doc(path).set({ technicianId: 'tech', totalAmountCents: 3500, exportBatchId: 'payrollRun_period' });
 await getDoc(doc(tech, path));
 await denied(() => updateDoc(doc(manager, path), { totalAmountCents: 500, exportBatchId: null }));
 await denied(() => setDoc(doc(manager, p + 'technicianPayLineItems/forged-export'), { technicianId: 'tech', exportBatchId: 'payrollRun_period' }));
});
after(async()=>{for(const item of clients){await terminate(item.firestore);await deleteApp(item.app);}await admin.app().delete();});

test('an assigned technician can save a service agreement survey without broader stop edit rights', async () => {
  await seeded;
  const surveyPath = p + 'serviceStops/survey';
  const otherPath = p + 'serviceStops/other-survey';
  await Promise.all([
    db.doc(surveyPath).set({ techId: 'tech', serviceStopTypeUseCaseRawValue: 'serviceAgreementEstimate', operationStatus: 'Not Finished' }),
    db.doc(otherPath).set({ techId: 'other', type: 'Service Agreement Estimate', operationStatus: 'Not Finished' }),
  ]);
  const fieldSurvey = { photoChecklist: { Gate: 'Taken' }, waters: { spa: { condition: '4 – Good' } } };
  await denied(() => updateDoc(doc(tech, surveyPath), { fieldSurvey }));
  await denied(() => updateDoc(doc(operator, surveyPath), { fieldSurvey }));
  await updateDoc(doc(tech, surveyPath), { startTime: new Date() });
  await updateDoc(doc(tech, surveyPath), { fieldSurvey });
  assert.deepEqual((await getDoc(doc(tech, surveyPath))).data().fieldSurvey, fieldSurvey);
  await denied(() => updateDoc(doc(tech, otherPath), { fieldSurvey }));
  await denied(() => updateDoc(doc(tech, p + 'serviceStops/stop'), { fieldSurvey }));
  await denied(() => updateDoc(doc(tech, surveyPath), { fieldSurvey, techId: 'other' }));
  await db.doc(surveyPath).update({ operationStatus: 'Finished', endTime: new Date() });
  await denied(() => updateDoc(doc(tech, surveyPath), { 'fieldSurvey.photoNotes': 'After finish' }));
});

test('a field technician can save a recommendation, create one linked draft and send it after the survey', async t => {
  await seeded;
  const field = client('field-agreement-tech');
  const sendOnly = client('agreement-sender');
  const surveyPath = p + 'serviceStops/field-agreement-survey';
  const stopId = 'field-agreement-survey';
  const { createFieldServiceAgreement } = require('./fieldServiceAgreement');
  const manage = createFieldServiceAgreement(db);
  const fixture = {
    'users/field-agreement-tech/userAccess/company': { roleId: 'field-agreement' },
    'users/agreement-sender/userAccess/company': { roleId: 'agreement-send-only' },
    [p + 'roles/field-agreement']: { permissionIdList: ['628'] },
    [p + 'roles/agreement-send-only']: { permissionIdList: ['438'] },
    [surveyPath]: {
      techId: 'field-agreement-tech', type: 'Service Agreement Estimate', operationStatus: 'Finished',
      customerId: 'field-customer', serviceLocationId: 'field-property',
      fieldEstimateWorkflow: { existingData: true },
      fieldSurvey: { waters: { pool: { readings: { pH: { reading: '7.4' } } } } },
    },
    [p + 'settings/emailConfiguration']: { emailIsOn: true, replyToEmail: 'service@example.invalid', verifiedReplyToEmail: 'service@example.invalid', sendGridVerifiedEmail: 'service@example.invalid' },
    [p + 'customers/field-customer']: { firstName: 'Test', lastName: 'Customer', email: 'survey@example.invalid', customerUserId: 'test-customer-user' },
    [p + 'serviceLocations/field-property']: { customerId: 'field-customer', nickName: 'Main Pool' },
    [p + 'termsTemplates/field-template']: { name: 'Pool Service Terms', useCase: 'recurringService' },
    [p + 'termsTemplates/field-template/terms/weekly']: { description: 'Weekly pool service' },
    [p + 'termsTemplates/field-parts']: { name: 'Part Terms', useCase: 'parts' },
  };
  const batch = db.batch();
  Object.entries(fixture).forEach(([path, value]) => batch.set(db.doc(path), value));
  await batch.commit();

  const recommendedAt = new Date();
  const recommendation = {
    recommendedPriceCents: 12500, rateType: 'perMonth', notes: 'Weekly cleaning',
    recommendedByUserId: 'field-agreement-tech', recommendedByUserName: 'Test Technician', recommendedAt,
  };
  const update = {
    'fieldEstimateWorkflow.initialSurveyRecommendation': recommendation,
    recommendedServiceAgreementPriceCents: 12500, recommendedServiceAgreementRateType: 'perMonth',
    recommendedServiceAgreementNotes: recommendation.notes, recommendedServiceAgreementByUserId: recommendation.recommendedByUserId,
    recommendedServiceAgreementByUserName: recommendation.recommendedByUserName,
    recommendedServiceAgreementAt: recommendedAt, updatedAt: recommendedAt,
  };
  await denied(() => updateDoc(doc(field, surveyPath), { ...update, serviceAgreementId: 'forged' }));
  await denied(() => updateDoc(doc(tech, surveyPath), update));
  await updateDoc(doc(field, surveyPath), update);

  const request = (uid, action, extra = {}) => manage({
    auth: { uid }, data: { action, companyId: 'company', serviceStopId: stopId, ...extra },
  });
  const ready = await request('field-agreement-tech', 'load');
  assert.equal(ready.hasPrice, true);
  assert.equal(ready.canSend, true);
  assert.deepEqual(ready.templates.map(({ id }) => id), ['field-template']);
  await denied(() => request('tech', 'load'));
  const options = { templateId: 'field-template', serviceCadence: 'weekly' };
  await denied(() => request('agreement-sender', 'create', options));
  const [first, second] = await Promise.all([
    request('field-agreement-tech', 'create', options), request('field-agreement-tech', 'create', options),
  ]);
  assert.ok(first.agreementId);
  assert.equal(second.agreementId, first.agreementId);
  const draftPath = 'salesAgreements/' + first.agreementId;
  const draft = (await getDoc(doc(field, draftPath))).data();
  assert.equal(draft.status, 'draft');
  assert.equal(draft.inspectionServiceStopId, stopId);
  assert.equal(draft.onboardingWorkflowVersion, 1);
  assert.equal(draft.rateAmountCents, 12500);
  assert.deepEqual(draft.termsList, ['Weekly pool service']);
  const stopAfter = (await db.doc(surveyPath).get()).data();
  assert.equal(stopAfter.serviceAgreementId, first.agreementId);
  assert.equal(stopAfter.fieldEstimateWorkflow.existingData, true);
  assert.equal((await request('field-agreement-tech', 'load')).agreementId, first.agreementId);

  const sgMail = require('@sendgrid/mail');
  const sent = [];
  t.mock.method(sgMail, 'send', async message => { sent.push(message); return [{ headers: {} }]; });
  const originalApiKey = process.env.SEND_GRID_API_KEY;
  t.after(() => {
    if (originalApiKey === undefined) delete process.env.SEND_GRID_API_KEY;
    else process.env.SEND_GRID_API_KEY = originalApiKey;
  });
  process.env.SEND_GRID_API_KEY = 'SG.local-test.local-test';
  const mail = require('./sendGrid/general');
  const input = {
    companyId: 'company', agreementId: first.agreementId, includeInspectionReport: true,
    agreementBaseUrl: 'https://example.invalid',
  };
  await denied(() => mail.sendServiceAgreementEmail.run(input, { auth: { uid: 'tech' } }));
  const delivery = await mail.sendServiceAgreementEmail.run(input, { auth: { uid: 'field-agreement-tech' } });
  assert.equal(sent.length, 1);
  assert.equal(delivery.intendedTo, 'survey@example.invalid');
  assert.equal((await getDoc(doc(field, draftPath))).data().status, 'sent');
  const link = new URL(delivery.inspectionReportUrl);
  const { report } = await mail.getPublicServiceAgreementInspectionReport.run({
    agreementId: first.agreementId, accessToken: link.searchParams.get('accessToken'), email: delivery.intendedTo,
  }, {});
  assert.equal(report.serviceStop.fieldSurvey.waters.pool.readings.pH.reading, '7.4');

  await denied(() => getDoc(doc(sendOnly, draftPath)));
  await db.doc(surveyPath).update({ techId: 'agreement-sender' });
  const senderView = await request('agreement-sender', 'load');
  assert.equal(senderView.agreementId, first.agreementId);
  assert.equal(senderView.canSend, true);
  assert.equal(senderView.canCreate, false);
  assert.equal((await getDoc(doc(sendOnly, draftPath))).id, first.agreementId);
});
