const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Timestamp}=require('firebase-admin/firestore');
const {MemoryFirestore}=require('./testSupport/MemoryFirestore');
const {createRouteWork}=require('./routeWork');
const {calendarDate,dateKey,newActiveRoute}=require('./routeState');
const p='companies/company/',zone='America/Los_Angeles',day=calendarDate('2026-10-27',zone,0),next=calendarDate('2026-10-28',zone,0);
function fixture(extra={}) {
  const stop={id:'stop',companyId:'company',techId:'source',tech:'Sam',serviceDate:Timestamp.fromDate(day),recurringServiceStopId:'rss',operationStatus:'Not Finished',manualPayOverrideCents:1200,jobId:'job'};
  const db=new MemoryFirestore({
    'companies/company':{ownerId:'owner',timeZone:zone},'users/operator/userAccess/company':{roleId:'ops',roleName:'Team Lead',status:'Active'},
    [p+'roles/ops']:{permissionIdList:['244']},[p+'companyUsers/source']:{userId:'source',userName:'Sam',status:'Active'},[p+'companyUsers/target']:{userId:'target',userName:'Taylor',workerType:'Employee',status:'Active'},
    [p+'serviceStops/stop']:stop,[p+'recurringServiceStop/rss']:{techId:'source',day:'Tuesday'},
    [p+'activeRoutes/source']:{id:'source',date:day,techId:'source',serviceStopsIds:['stop'],order:[{id:'old',serviceStopId:'stop',order:1}],status:'Traveling',startTime:day,startMilage:10,vehicalId:'truck',durationSeconds:500,distanceMiles:12,plannedRouteId:'planned'},
    [p+'serviceStops/stop/tasks/task']:{id:'task',workerId:'source',workerAssignmentMode:'stop',jobTaskId:'linked',status:'Scheduled',contractedRate:500},
    [p+'workOrders/job/tasks/linked']:{id:'linked',workerId:'source',workerAssignmentMode:'stop',status:'Scheduled',contractedRate:500},...extra,
  });
  const work=createRouteWork(db,()=>new Date('2026-10-27T19:00:00Z'));
  const payload={companyId:'company',action:'oneTime',requestId:'request',techId:'target',serviceDateKey:'2026-10-28',timeZone:zone,stops:[{id:'stop',techId:'source',serviceDateMillis:day.getTime(),assignmentRevision:0}]};
  return {db,payload,call:(data={},uid='operator')=>work.command({auth:uid?{uid}:null,data:{...payload,...data}}),read:path=>db.records.get(p+path)};
}
test('244 alone moves the stop, inherited job tasks, and both routes atomically without changing recurring ownership or pay',async()=>{
  const f=fixture(),rss=f.read('recurringServiceStop/rss'); const result=await f.call();
  const stop=f.read('serviceStops/stop'),source=f.read('activeRoutes/source'),dest=f.read('activeRoutes/com_ar_20261028_target');
  assert.deepEqual(result.movedStopIds,['stop']);assert.equal(stop.techId,'target');assert.equal(dateKey(stop.serviceDate,zone),'2026-10-28');assert.equal(stop.assignmentRevision,1);
  assert.equal(stop.manualPayOverrideCents,1200);assert.equal(stop.oneTimeRouteMove.originalTechId,'source');assert.deepEqual(f.read('recurringServiceStop/rss'),rss);
  assert.deepEqual(source.serviceStopsIds,[]);assert.equal(source.totalStops,0);assert.equal(source.vehicalId,'truck');assert.equal(source.startTime.getTime(),day.getTime());assert.equal(source.startMilage,10);assert.equal(source.status,'Traveling');
  assert.deepEqual(dest.serviceStopsIds,['stop']);assert.equal(dest.totalStops,1);assert.equal(dest.order[0].recurringServiceStopId,'rss');assert.equal(dest.vehicalId,'');assert.equal(dest.durationSeconds,0);assert.equal(dest.distanceMiles,0);assert.equal(dest.plannedRouteId,undefined);assert.equal(dest.startTime,null);
  assert.equal(f.read('serviceStops/stop/tasks/task').workerId,'target');assert.equal(f.read('workOrders/job/tasks/linked').workerId,'target');assert.equal(f.read('workOrders/job/tasks/linked').contractedRate,500);
  assert.equal(f.read('routeMoveRequests/request').actorId,'operator');
  assert.equal(f.read('routeMoveRequests/request').before[0].techId,'source');assert.equal(f.read('routeMoveRequests/request').after[0].techId,'target');
});
test('replay recovers a committed result after a lost response and rejects reuse with changed input or actor',async()=>{
  const f=fixture();await f.call();const version=f.db.version;
  assert.equal((await f.call()).alreadyApplied,true);assert.equal(f.db.version,version);
  await assert.rejects(f.call({serviceDateKey:'2026-10-29'}),/different move/);
  await assert.rejects(f.call({},'owner'),/different move/);
});

const completedVisitPath = 'serviceStops/stop';
const jobPath = 'workOrders/job';
const plannedPath = jobPath + '/plannedServiceStops/return';
const fieldFollowUp = { action: 'scheduleJobFollowUp', sourceServiceStopId: 'stop' };

function fieldFollowUpFixture() {
  const f = fixture({
    'users/source/userAccess/company': { roleId: 'tech', status: 'Active' },
    [p + 'roles/tech']: { permissionIdList: ['20', '240'] },
    [p + jobPath]: { id: 'job', customerId: 'customer', serviceLocationId: 'pool', serviceStopIds: ['stop'], operationStatus: 'In Progress', billingStatus: 'Accepted', sourceTemplateId: 'repair' },
    [p + plannedPath]: { name: 'Return to test pump', estimatedMinutes: 35, taskIds: ['test'], payrollMode: 'custom', manualPayOverrideCents: 0, sourceTemplatePlannedStopId: 'return' },
    [p + 'jobTemplates/repair/plannedServiceStops/return']: { payrollMode: 'custom', manualPayOverrideCents: 0 },
    [p + jobPath + '/tasks/test']: { name: 'Test pump', status: 'Unassigned' },
  });
  f.db.set(p + completedVisitPath, {
    ...f.read(completedVisitPath), recurringServiceStopId: '', operationStatus: 'Finished',
    endTime: day, duration: 25, customerId: 'customer', serviceLocationId: 'pool',
    customerName: 'Customer', address: {}, includeReadings: true, includeDosages: false,
  });
  return f;
}

test('the assigned technician can schedule a planned follow-up and recover the same booking on retry', async () => {
  const f = fieldFollowUpFixture();
  const original = f.read(completedVisitPath);
  const request = { ...fieldFollowUp, plannedServiceStopId: 'return' };
  const result = await f.call(request, 'source');
  const stop = f.read('serviceStops/' + result.serviceStopId);
  assert.equal(stop.techId, 'source');
  assert.equal(stop.followUpOfServiceStopId, 'stop');
  assert.equal(stop.plannedServiceStopId, 'return');
  assert.equal(stop.estimatedDuration, 35);
  assert.equal(stop.manualPayOverrideCents, 0);
  assert.deepEqual(f.read(completedVisitPath), original);
  assert.equal(f.read(jobPath).billingStatus, 'Accepted');
  assert.deepEqual(f.read(jobPath).serviceStopIds, ['stop', stop.id]);
  assert.equal(f.read(plannedPath).scheduledServiceStopId, stop.id);
  assert.equal(f.read(jobPath + '/tasks/test').serviceStopId.id, stop.id);
  assert.deepEqual(f.read('activeRoutes/com_ar_20261028_source').serviceStopsIds, [stop.id]);
  assert.deepEqual(await f.call(request, 'source'), { ...result, alreadyApplied: true });
  await assert.rejects(f.call({ ...request, requestId: 'other' }, 'source'), /no longer available/);
});

test('an additional stop is scoped to the technician and does not copy completed work or its pay override', async () => {
  const f = fieldFollowUpFixture();
  const request = { ...fieldFollowUp, description: 'Check pressure after repair', techId: 'target' };
  await assert.rejects(f.call(request, 'operator'), /your own completed job visits/);
  const result = await f.call(request, 'source');
  const stop = f.read('serviceStops/' + result.serviceStopId);
  assert.equal(stop.techId, 'source');
  assert.equal(stop.operationStatus, 'Not Finished');
  assert.equal(stop.description, request.description);
  assert.equal(stop.manualPayOverrideCents, undefined);
  assert.equal(f.read(plannedPath).scheduledServiceStopId, undefined);
  assert.equal(f.read(jobPath + '/tasks/test').status, 'Unassigned');
});

test('closing the job or changing the source visit blocks follow-up scheduling without partial writes', async () => {
  const f = fieldFollowUpFixture();
  f.db.set(p + jobPath, { ...f.read(jobPath), operationStatus: 'Finished' });
  const closed = new Map(f.db.records);
  await assert.rejects(f.call(fieldFollowUp, 'source'), /no longer open/);
  assert.deepEqual(f.db.records, closed);

  f.db.set(p + jobPath, { ...f.read(jobPath), operationStatus: 'In Progress' });
  f.db.set(p + completedVisitPath, { ...f.read(completedVisitPath), operationStatus: 'Not Finished' });
  await assert.rejects(f.call(fieldFollowUp, 'source'), /Ask the office/);
  assert.equal(f.read('routeMoveRequests/request'), undefined);
});

test('two attempts to schedule the same planned visit yield one actual visit', async () => {
  const f = fieldFollowUpFixture();
  const request = { ...fieldFollowUp, plannedServiceStopId: 'return' };
  const results = await Promise.allSettled([f.call(request, 'source'), f.call({ ...request, requestId: 'second' }, 'source')]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(f.read(jobPath).serviceStopIds.length, 2);
});

test('a technician cannot turn unverified planned pay into an assigned visit', async () => {
  const f = fieldFollowUpFixture();
  f.db.set(p + plannedPath, { ...f.read(plannedPath), manualPayOverrideCents: 1200 });
  const before = new Map(f.db.records);
  await assert.rejects(f.call({ ...fieldFollowUp, plannedServiceStopId: 'return' }, 'source'), /review this planned visit’s pay settings/);
  assert.deepEqual(f.db.records, before);
});
test('failed commit leaves stop, task, routes and request history unchanged',async()=>{
  const f=fixture(),before=new Map(f.db.records);f.db.commitError=new Error('offline');await assert.rejects(f.call(),/offline/);assert.deepEqual(f.db.records,before);
});
test('concurrent competing moves have one winner and cannot duplicate destination membership',async()=>{
  const f=fixture();const outcomes=await Promise.allSettled([f.call(),f.call({requestId:'competing',serviceDateKey:'2026-10-29'})]);
  assert.equal(outcomes.filter(v=>v.status==='fulfilled').length,1);
  assert.equal([...f.db.records].filter(([path,r])=>path.startsWith(p+'activeRoutes/') && r.serviceStopsIds?.includes('stop')).length,1);
});
test('same-day technician reassignment works and preserves existing destination order and vehicle',async()=>{
  const f=fixture({[p+'activeRoutes/target']:{id:'target',techId:'target',date:day,serviceStopsIds:['another'],order:[{serviceStopId:'another',order:1}],status:'Did Not Start',vehicalId:'other-truck'},[p+'serviceStops/another']:{id:'another',techId:'target',serviceDate:day}});
  await f.call({serviceDateKey:'2026-10-27'});assert.deepEqual(f.read('activeRoutes/target').serviceStopsIds,['another','stop']);assert.equal(f.read('activeRoutes/target').vehicalId,'other-truck');
});

test('reorder corrects a stale route day while rejecting a real assignment change', async () => {
  const f = fixture();
  const routePath = 'activeRoutes/source';
  f.db.set(p + routePath, { ...f.read(routePath), serviceDateKey: '2026-10-28' });
  const request = { action: 'saveDailyOrder', routeId: 'source', stopIds: ['stop'] };
  const reordered = await f.call(request, 'owner');
  assert.deepEqual(reordered.order.map(item => item.serviceStopId), ['stop']);
  assert.equal(f.read(routePath).serviceDateKey, '2026-10-27');
  assert.equal(f.read(routePath).startTime.getTime(), day.getTime());

  const originalStop = f.read('serviceStops/stop');
  for (const mismatch of [{ techId: 'target' }, { serviceDate: next }]) {
    f.db.set(p + 'serviceStops/stop', { ...originalStop, ...mismatch });
    const before = new Map(f.db.records);
    await assert.rejects(f.call(request, 'owner'), /date or assignment changed/);
    assert.deepEqual(f.db.records, before);
  }
});

test('a same-technician route under the next day’s ID keeps its history while the next day gets one route', async () => {
  const canonical = 'com_ar_20261028_source';
  const occupied = 'activeRoutes/' + canonical;
  const alternate = occupied + '_2';
  const f = fixture({
    [p + occupied]: { id: canonical, date: day, serviceDateKey: '2026-10-28', techId: 'source', serviceStopsIds: ['remaining'], startTime: day, startMilage: 12 },
    [p + 'serviceStops/remaining']: { techId: 'source', serviceDate: day },
    [p + 'serviceStops/scheduled']: { techId: 'source', serviceDate: next },
  });
  f.db.records.delete(p + 'activeRoutes/source');
  const selection = { ...f.payload, techId: 'source' };
  const secondSelection = { ...selection, requestId: 'second', stops: [{ id: 'remaining', techId: 'source', serviceDateMillis: day.getTime() }] };
  await Promise.all([f.call(selection), f.call(secondSelection)]);
  const preserved = f.read(occupied);
  assert.equal(preserved.serviceDateKey, '2026-10-27');
  assert.equal(preserved.startTime.getTime(), day.getTime());
  assert.equal(preserved.startMilage, 12);
  assert.deepEqual(preserved.serviceStopsIds, []);
  assert.deepEqual(new Set(f.read(alternate).serviceStopsIds), new Set(['scheduled', 'stop', 'remaining']));
  assert.equal(dateKey(f.read(alternate).date, zone), '2026-10-28');
  assert.equal((await f.call(selection)).alreadyApplied, true);
  assert.equal([...f.db.records.keys()].filter(path => path.startsWith(p + occupied)).length, 2);
});

test('move reuses a legacy destination stored at UTC midnight and retains its order', async () => {
  const id = 'com_ar_20261028_target';
  const routePath = 'activeRoutes/' + id;
  const f = fixture({
    [p + routePath]: { id, techId: 'target', date: new Date('2026-10-28T00:00:00Z'), serviceDateKey: '2026-10-28', serviceStopsIds: ['existing'], order: [{ id: 'saved', serviceStopId: 'existing', order: 1 }] },
    [p + 'serviceStops/existing']: { techId: 'target', serviceDate: next },
  });
  await f.call();
  assert.deepEqual(f.read(routePath).serviceStopsIds, ['existing', 'stop']);
  assert.equal(f.read(routePath).order[0].id, 'saved');
  assert.equal(dateKey(f.read(routePath).date, zone), '2026-10-28');
  assert.equal(f.read(routePath + '_2'), undefined);
});

test('a destination ID occupied by another technician still rejects the entire move', async () => {
  const id = 'com_ar_20261028_target';
  const f = fixture({ [p + 'activeRoutes/' + id]: { id, techId: 'third', date: next } });
  const before = new Map(f.db.records);
  await assert.rejects(f.call(), /destination route ID conflicts/);
  assert.deepEqual(f.db.records, before);
});

test('time-only same-technician/date changes fail as a no-op',async()=>{
  const f=fixture();await assert.rejects(f.call({techId:'source',serviceDateKey:'2026-10-27'}),/already have/);assert.equal(f.read('routeMoveRequests/request'),undefined);
});
test('individually assigned tasks keep their worker',async()=>{
  const f=fixture({[p+'serviceStops/stop/tasks/individual']:{workerId:'third',workerAssignmentMode:'task',status:'Scheduled'}});await f.call();assert.equal(f.read('serviceStops/stop/tasks/individual').workerId,'third');
});
for(const [name,patch] of Object.entries({started:{startTime:day},status:{operationStatus:'In Progress'},finished:{operationStatus:'Finished'},skipped:{operationStatus:'Skipped'},accepted:{workOfferId:'agreed'},pending:{pendingWorkOfferId:'pending'},pay:{payrollAgreement:{offerId:'agreed'}}})) {
  test(`rejects ${name} work before any writes`,async()=>{const f=fixture();f.db.set(p+'serviceStops/stop',{...f.read('serviceStops/stop'),...patch});const before=new Map(f.db.records);await assert.rejects(f.call(),error=>error.code==='failed-precondition');assert.deepEqual(f.db.records,before);});
}
test('started or agreed linked tasks protect the entire move',async()=>{
  for(const patch of [{status:'In Progress'},{status:'Finished'},{payrollAgreement:{offerId:'agreed'}}]) {const f=fixture();f.db.set(p+'workOrders/job/tasks/linked',{...f.read('workOrders/job/tasks/linked'),...patch});await assert.rejects(f.call(),error=>error.code==='failed-precondition');assert.equal(f.read('serviceStops/stop').techId,'source');}
});
test('changed assignment, date, revision or missing stop fails closed',async()=>{
  for(const patch of [{techId:'third'},{serviceDate:next},{assignmentRevision:1}]) {const f=fixture();f.db.set(p+'serviceStops/stop',{...f.read('serviceStops/stop'),...patch});await assert.rejects(f.call(),/changed/);}
  const f=fixture();f.db.records.delete(p+'serviceStops/stop');await assert.rejects(f.call(),error=>error.code==='not-found');
});
test('active access and operational permission are required, even for retry',async()=>{
  const f=fixture();await assert.rejects(f.call({},null),error=>error.code==='unauthenticated');await assert.rejects(f.call({},'outsider'),error=>error.code==='permission-denied');
  for(const value of [{status:'Revoked'},{active:false},{status:'Active',userStatus:'Inactive'}]){const denied=fixture({'users/operator/userAccess/company':{roleId:'ops',...value}});await assert.rejects(denied.call(),error=>error.code==='permission-denied');}
  const denied=fixture({[p+'roles/ops']:{permissionIdList:['424']}});await assert.rejects(denied.call(),error=>error.code==='permission-denied');
  await f.call();f.db.set('users/operator/userAccess/company',{roleId:'ops',status:'Revoked'});await assert.rejects(f.call(),error=>error.code==='permission-denied');
});
test('foreign or inactive destination workers cannot receive stops',async()=>{
  for(const data of [{status:'Inactive'},{companyId:'foreign',status:'Active'}]){const f=fixture({[p+'companyUsers/target']:{userId:'target',...data}});await assert.rejects(f.call(),/active technician/);}
});
test('closed destination rejects new work while closed source retains closeout evidence',async()=>{
  const f=fixture({[p+'activeRoutes/closed']:{id:'closed',techId:'target',date:next,endTime:next,status:'Finished',serviceStopsIds:[]}});await assert.rejects(f.call(),/closed/);assert.equal(f.read('serviceStops/stop').techId,'source');
  const source=fixture();source.db.set(p+'activeRoutes/source',{...source.read('activeRoutes/source'),status:'Finished',endTime:day,endMilage:20});await source.call();assert.equal(source.read('activeRoutes/source').status,'Finished');assert.equal(source.read('activeRoutes/source').endMilage,20);
});
test('duplicates and stale third-route membership are removed without losing route history',async()=>{
  const f=fixture({[p+'activeRoutes/duplicate']:{id:'duplicate',date:day,techId:'source',serviceStopsIds:['stop'],order:[],endTime:day,status:'Finished',vehicalId:'historic'},[p+'activeRoutes/stale']:{id:'stale',date:new Date('2025-01-01'),techId:'third',serviceStopsIds:['stop','keep'],order:[{serviceStopId:'stop',order:1},{serviceStopId:'keep',order:2}],status:'Finished',endTime:day}});
  await f.call();assert.deepEqual(f.read('activeRoutes/stale').serviceStopsIds,['keep']);assert.equal(f.read('activeRoutes/stale').order[0].order,1);assert.equal(f.read('activeRoutes/stale').endTime.getTime(),day.getTime());assert.deepEqual(f.read('activeRoutes/duplicate').serviceStopsIds,[]);assert.equal(f.read('activeRoutes/duplicate').vehicalId,'historic');
});
test('company calendar wins over caller timezone and handles DST boundaries',async()=>{
  const f=fixture();await f.call({serviceDateKey:'2026-11-01',timeZone:'Asia/Tokyo'});assert.equal(f.read('serviceStops/stop').serviceDate.getTime(),Date.parse('2026-11-01T07:00:00Z'));
  assert.equal(calendarDate('2026-11-02',zone,0)-calendarDate('2026-11-01',zone,0),25*3600000);
});
test('invalid dates and oversized atomic scopes fail without partial changes',async()=>{
  const f=fixture();await assert.rejects(f.call({serviceDateKey:'2026-02-30'}),error=>error.code==='invalid-argument');
  for(let n=0;n<441;n++)f.db.set(p+'serviceStops/stop/tasks/task'+n,{status:'Scheduled'});
  const before=new Map(f.db.records);await assert.rejects(f.call(),error=>error.code==='resource-exhausted');assert.deepEqual(f.db.records,before);
});
test('new route schema uses the same stable ID as web and native',()=>assert.equal(newActiveRoute({companyId:'company',workerId:'target',workerName:'Taylor',dayKey:'2026-10-28',zone}).id,'com_ar_20261028_target'));
test('unrelated technicians and historical routes do not limit a small move',async()=>{
  const f=fixture();
  for(let n=0;n<500;n++){
    f.db.set(p+'serviceStops/unrelated'+n,{id:'unrelated'+n,techId:'third',serviceDate:next});
    f.db.set(p+'activeRoutes/history'+n,{id:'history'+n,techId:'source',date:new Date('2025-01-01'),serviceStopsIds:[]});
  }
  await f.call();assert.equal(f.read('serviceStops/stop').techId,'target');
});

const startTime = new Date('2026-10-27T17:00:00Z');
const actualEnd = new Date('2026-10-27T17:30:00Z');
const visit = 'serviceStops/stop';
function startedJob(extra = {}) {
  const f = fixture({ [p+'workOrders/job']: { serviceStopIds: ['stop'] }, ...extra });
  f.db.set(p+visit, { recurringServiceStopId: '', startTime, estimatedDuration: 20, duration: 20 }, { merge: true });
  return f;
}

test('Reset and Move clears an accidental start, keeps the same visit and moves routes and inherited tasks atomically', async () => {
  const f = startedJob();
  const request = { action: 'resetAndMove', reason: 'Timer tapped by mistake' };
  const result = await f.call(request);
  assert.deepEqual(result.movedStopIds, ['stop']);
  const stop = f.read(visit);
  assert.equal(stop.startTime, null);
  assert.equal(stop.endTime, null);
  assert.equal(stop.duration, 0);
  assert.equal(stop.estimatedDuration, 20);
  assert.equal(stop.manualPayOverrideCents, 1200);
  assert.equal(stop.techId, 'target');
  assert.equal(f.read(visit+'/tasks/task').workerId, 'target');
  assert.deepEqual(f.read('activeRoutes/source').serviceStopsIds, []);
  const history = f.read('routeMoveRequests/request');
  assert.equal(history.reason, request.reason);
  assert.deepEqual(history.before[0].startTime, startTime);
  assert.equal((await f.call(request)).alreadyApplied, true);
});

test('Reset and Move rejects task, reading, clock and payroll evidence without changing the visit', async () => {
  const request = { action: 'resetAndMove', reason: 'Accidental start' };
  for (const record of [
    { [p+visit+'/tasks/finished']: { status: 'Finished' } },
    { [p+'stopData/readings']: { serviceStopId: 'stop', readings: [{ value: 7 }] } },
    { [p+'workLogs/log']: { serviceStopId: 'stop', startTime } },
    { [p+'technicianPayLineItems/paid']: { serviceStopId: 'stop', calculationStatus: 'paid' } },
  ]) {
    const f = startedJob(record);
    const before = new Map(f.db.records);
    await assert.rejects(f.call(request), error => error.code === 'failed-precondition');
    assert.deepEqual(f.db.records, before);
  }
  const concurrent = startedJob();
  concurrent.db.beforeCommit = () => concurrent.db.set(p+visit+'/tasks/done', { status: 'Finished' });
  await assert.rejects(concurrent.call(request), error => error.code === 'failed-precondition');
  assert.equal(concurrent.read(visit).techId, 'source');
});

test('Follow-up closes the original with actual time and transfers only the remaining tasks and their job links', async () => {
  const f = startedJob({
    [p+visit+'/tasks/done']: { status: 'Finished', workerId: 'source', completedAt: actualEnd },
    [p+visit+'/tasks/partial']: { status: 'In Progress', workerId: 'source', jobTaskId: 'partial', actualTime: 12, startTime, estimatedTime: 45 },
    [p+'workOrders/job/tasks/partial']: { status: 'In Progress', serviceStopId: { id: 'stop' }, workerId: 'source', actualTime: 12 },
  });
  const request = { action: 'followUp', endTimeMillis: actualEnd.getTime() };
  const { followUpStopId, movedTaskCount } = await f.call(request);
  assert.equal(movedTaskCount, 2);
  const original = f.read(visit), followUp = f.read('serviceStops/'+followUpStopId);
  assert.deepEqual(original.startTime, startTime);
  assert.deepEqual(original.endTime, actualEnd);
  assert.equal(original.operationStatus, 'Finished');
  assert.equal(original.duration, 30);
  assert.equal(original.techId, 'source');
  assert.equal(original.followUpServiceStopId, followUpStopId);
  assert.equal(followUp.followUpOfServiceStopId, 'stop');
  assert.equal(followUp.techId, 'target');
  assert.equal(followUp.startTime, null);
  assert.equal(followUp.duration, 0);
  assert.equal(followUp.manualPayOverrideCents, undefined);
  assert.equal(f.read(visit+'/tasks/done').status, 'Finished');
  assert.equal(f.read(visit+'/tasks/task'), undefined);
  assert.equal(f.read(visit+'/tasks/partial').actualTime, 12);
  assert.equal(f.read(visit+'/tasks/partial').movedToServiceStopId, followUpStopId);
  assert.equal(f.read('serviceStops/'+followUpStopId+'/tasks/partial').actualTime, undefined);
  assert.equal(f.read('workOrders/job/tasks/partial').serviceStopId.id, followUpStopId);
  assert.deepEqual(f.read('activeRoutes/source').serviceStopsIds, ['stop']);
  assert.deepEqual(f.read('activeRoutes/com_ar_20261028_target').serviceStopsIds, [followUpStopId]);
  assert.deepEqual(f.read('workOrders/job').serviceStopIds, ['stop', followUpStopId]);
  assert.equal((await f.call(request)).followUpStopId, followUpStopId);
});

test('Follow-up requires actual end for an open timer and keeps a recorded end and duration when already closed', async () => {
  const f = startedJob();
  await assert.rejects(f.call({ action: 'followUp' }), /actual time work ended/);
  await assert.rejects(f.call({ action: 'followUp', endTimeMillis: startTime.getTime() }), /actual time work ended/);
  f.db.set(p+visit, { operationStatus: 'Finished', endTime: actualEnd, duration: 28 }, { merge: true });
  await f.call({ action: 'followUp' });
  assert.deepEqual(f.read(visit).endTime, actualEnd);
  assert.equal(f.read(visit).duration, 28);
});

test('Reopen invalidates the prior completion and refinish uses the original payroll period and actual duration', async () => {
  const { createPayrollWorkflow } = require('./payrollWorkflow');
  const f = startedJob({
    [p+'paySettings/main']: { routePaySource: 'hourlyServiceStopDuration', payMode: 'hourlyOnly', hourlyPaySource: 'serviceStopDuration' },
    [p+'companyPayTypes/repair']: { name: 'Repair', defaultRateType: 'hourly', isActive: true },
    [p+'technicianRates/source']: { technicianId: 'source', payTypeId: 'repair', rateType: 'hourly', payBasis: 'technicianHourly', amountCents: 3000 },
  });
  f.db.set(p+visit, { operationStatus: 'Finished', startTime, endTime: actualEnd, completedAt: actualEnd, finishedAt: actualEnd,
    duration: 30, manualPayOverrideCents: null, typeId: 'repair', completionWorkRequestId: 'prior' }, { merge: true });
  const payroll = createPayrollWorkflow(f.db);
  const line = () => [...f.db.records].find(([path]) => path.startsWith(p+'technicianPayLineItems/'));
  await payroll.reconcileStop('company', 'stop');
  assert.equal(line()[1].totalAmountCents, 1500);
  await f.call({ action: 'reopenStop' });
  const opened = f.read(visit);
  assert.deepEqual(opened.reopenedVisit, { endTime: actualEnd, duration: 30 });
  for (const key of ['endTime', 'finishedAt', 'completedAt', 'completionWorkRequestId']) assert.equal(opened[key], null);
  assert.deepEqual(opened.startTime, startTime);
  await payroll.reconcileStop('company', 'stop');
  assert.equal(line()[1].calculationStatus, 'voided');
  f.db.set(p+visit, { operationStatus: 'Finished', ...opened.reopenedVisit }, { merge: true });
  await payroll.reconcileStop('company', 'stop');
  assert.equal(line()[1].calculationStatus, 'calculated');
  assert.equal(line()[1].totalAmountCents, 1500);
  assert.deepEqual(line()[1].completedDate, actualEnd);
  f.db.set(line()[0], { calculationStatus: 'approved', approvedAt: actualEnd }, { merge: true });
  f.db.set(p+visit, { reopenedVisit: null, endTime: next }, { merge: true });
  assert.deepEqual((await payroll.reconcileStop('company', 'stop')).conflictLineItemIds, [line()[1].id]);
  assert.deepEqual(line()[1].completedDate, actualEnd);
});

test('older clients can reopen and re-finish without changing the original payable time', async () => {
  const { createPayrollWorkflow } = require('./payrollWorkflow');
  const f = startedJob({
    [p+'paySettings/main']: { payMode: 'hourlyOnly', hourlyPaySource: 'serviceStopDuration' },
    [p+'companyPayTypes/repair']: { name: 'Repair', defaultRateType: 'hourly', isActive: true },
    [p+'technicianRates/source']: { technicianId: 'source', payTypeId: 'repair', rateType: 'hourly', payBasis: 'technicianHourly', amountCents: 3000 },
  });
  f.db.set(p+visit, { operationStatus: 'Finished', endTime: actualEnd, completedAt: actualEnd,
    duration: 30, manualPayOverrideCents: null, typeId: 'repair' }, { merge: true });
  const payroll = createPayrollWorkflow(f.db);
  const line = () => [...f.db.records].find(([key]) => key.startsWith(p+'technicianPayLineItems/'))?.[1];
  const apply = async patch => {
    const before = f.read(visit);
    f.db.set(p+visit, patch, { merge: true });
    await payroll.onStopWrite({ params: { companyId: 'company', serviceStopId: 'stop' }, data: {
      before: { exists: true, data: () => before }, after: f.db.read(f.db.doc(p+visit)),
    } });
  };
  await payroll.reconcileStop('company', 'stop');
  await apply({ operationStatus: 'Not Finished' });
  assert.equal(line().calculationStatus, 'voided');
  assert.equal(f.read(visit).endTime, null);
  await apply({ operationStatus: 'Finished', endTime: new Date(actualEnd.getTime() + 86400000), duration: 1470 });
  assert.equal(line().totalAmountCents, 1500);
  assert.deepEqual(line().completedDate, actualEnd);
  assert.equal(f.read(visit).duration, 30);
});
