const { createHash } = require('node:crypto');
const { addInterval, parts } = require('./billingCalendar');
const { active, can, companyActor, documentId, fail } = require('./companyActor');
const { addCalendarDays, calendarDate, date, dateKey, timeZone } = require('./routeState');
const { clockIntervals, configuredBases, employeePayBasis, isEmployee, scheduleRef, splitClockInterval } = require('./employeePayroll');
const { isTaskPayLine } = require('./payrollCalculation');

const FLAG_ID = 'feature_flag_017';
const MODES = ['manual', 'scheduledReview', 'automatic'];
const FREQUENCIES = ['weekly', 'biweekly', 'monthly'];
const MAX_SOURCE_ROWS = 4000;
const MAX_WORKERS = 150;
const LEDGER_PAGE = 200;
const records = snap => snap.docs.map(doc => ({ ...doc.data(), id: doc.id }));
const ms = value => date(value)?.getTime() ?? 0;
const configView = (saved = {}, zone = 'UTC') => ({
  mode: saved.mode || 'manual', frequency: saved.frequency || 'biweekly', startDay: saved.startDay || '',
  timeZone: saved.timeZone || zone, nextRunAtMillis: ms(saved.nextRunAt) || null, revision: saved.revision || 0,
  employeeDefault: saved.employeeHistory?.at(-1)?.basis || 'legacy',
  employeeOverrides: Object.fromEntries(Object.entries(saved.employeeOverrides || {}).map(([uid, history]) => [uid, history.at(-1)?.basis || 'companyDefault'])),
});

function payrollPeriod(startDay, frequency, zone, anchorDay = Number(startDay.slice(-2))) {
  const start = calendarDate(startDay, zone, 0);
  const endDay = frequency === 'monthly'
    ? dateKey(addInterval(start, 'month', 1, zone, anchorDay), zone)
    : addCalendarDays(startDay, frequency === 'biweekly' ? 14 : 7);
  return { startDay, endDay, start, end: calendarDate(endDay, zone, 0), due: calendarDate(endDay, zone, 6) };
}

function validatePeriod(startDay, endDay, zone, now) {
  const start = calendarDate(startDay, zone, 0), end = calendarDate(endDay, zone, 0);
  if (start >= end || end > now || endDay > addCalendarDays(startDay, 62)) {
    fail('invalid-argument', 'Choose a closed payroll period of 62 days or fewer. The end date is exclusive.');
  }
  return { startDay, endDay, start, end };
}

function reportFor({ period, schedule, people, lines, logs, openLogs, zone }) {
  const workers = new Map(people.map(person => [person.userId || person.id, person]));
  const rows = new Map();
  const problems = new Set();
  const includedLines = [];
  const work = (uid, name, workerType, basis) => {
    if (!rows.has(uid)) rows.set(uid, {
      id: uid, name: workers.get(uid)?.userName || name || uid,
      workerType: workers.get(uid)?.workerType || workerType || 'Not Assigned',
      bases: new Set(), days: new Map(), excludedCents: 0, reviewCount: 0,
    });
    const row = rows.get(uid);
    if (basis) row.bases.add(basis);
    return row;
  };
  const getDay = (worker, day) => {
    if (!worker.days.has(day)) worker.days.set(day, { day, workedMs: 0, paidBreakMs: 0, unpaidBreakMs: 0,
      hourlyTimeMs: 0, accountedHourlyMs: 0, hourlyCents: 0, pieceCents: 0, otherCents: 0, excludedCents: 0 });
    return worker.days.get(day);
  };
  const tracked = new Map();
  for (const log of [...logs, ...openLogs]) {
    const uid = log.userId || log.techId;
    if (!uid || ms(log.startTime) >= period.end.getTime()) continue;
    const basis = log.employeePayBasis || employeePayBasis(schedule, workers.get(uid), log.startTime, uid);
    if (!basis) continue;
    const worker = work(uid, log.userName, 'Employee', basis);
    if (log.current === true || !log.endTime || ms(log.endTime) <= ms(log.startTime)) {
      worker.reviewCount++;
      problems.add('Employee time clock entries need review.');
      continue;
    }
    if (!tracked.has(uid)) tracked.set(uid, []);
    tracked.get(uid).push({ ...log, employeePayBasis: basis });
  }
  for (const [uid, intervals] of tracked) {
    const worker = rows.get(uid);
    let latestEnd = 0;
    for (const log of intervals.sort((a, b) => ms(a.startTime) - ms(b.startTime))) {
      if (ms(log.startTime) < latestEnd) {
        worker.reviewCount++;
        problems.add('Some employee time entries overlap.');
      }
      latestEnd = Math.max(latestEnd, ms(log.endTime));
    }
    for (const interval of clockIntervals(intervals, null, { start: period.start.getTime(), end: period.end.getTime() })) {
      for (const segment of splitClockInterval(interval, zone)) {
        const day = getDay(worker, segment.day);
        day[interval.type + 'Ms'] += segment.milliseconds;
        if (interval.log.employeePayBasis === 'hourly' && interval.type !== 'unpaidBreak') day.hourlyTimeMs += segment.milliseconds;
      }
    }
  }
  for (const line of lines) {
    const uid = line.technicianId;
    if (!uid || line.calculationStatus === 'voided' || line.voidedAt) continue;
    if (isTaskPayLine(line) && !line.approvedAt && !['approved', 'paid', 'adjusted'].includes(line.calculationStatus)) continue;
    const basis = line.employeePayBasis || employeePayBasis(schedule, workers.get(uid), line.completedDate, uid);
    const worker = work(uid, line.technicianName, line.workerType, basis);
    const cents = Number(line.totalAmountCents);
    if (!Number.isSafeInteger(cents) || !['calculated', 'approved', 'adjusted', 'paid'].includes(line.calculationStatus)) {
      worker.reviewCount++;
      problems.add('Some earnings need payroll review.');
      continue;
    }
    const day = getDay(worker, dateKey(line.completedDate, zone));
    const isHourly = basis === 'hourly' && line.payrollSource === 'workLogs';
    if (isHourly) day.accountedHourlyMs += Math.round(Number(line.quantity || 0) * (line.quantityUnit === 'hours' ? 3600000 : 60000));
    if (line.paidAt || line.calculationStatus === 'paid' || line.exportBatchId || line.payStatementId) {
      worker.excludedCents += cents;
      day.excludedCents += cents;
      continue;
    }
    const field = isHourly ? 'hourlyCents'
      : basis === 'pieceRate' && line.serviceStopId ? 'pieceCents' : 'otherCents';
    day[field] += cents;
    if (cents !== 0) includedLines.push({ id: line.id, cents });
  }
  const result = [...rows.values()].map(({ bases, days, ...worker }) => {
    const daily = [...days.values()].sort((a, b) => a.day.localeCompare(b.day));
    const totalCents = daily.reduce((sum, day) => sum + day.hourlyCents + day.pieceCents + day.otherCents, 0);
    const timeMs = daily.reduce((sum, day) => sum + day.workedMs + day.paidBreakMs, 0);
    if (isEmployee(worker) && bases.size && totalCents > 0 && timeMs === 0) {
      worker.reviewCount++;
      problems.add('Some employees have earnings without recorded time.');
    }
    if (bases.has('hourly') && daily.some(day => Math.abs(day.hourlyTimeMs - day.accountedHourlyMs) > 1000)) {
      worker.reviewCount++;
      problems.add('Some hourly employees have recorded time that does not match posted hourly earnings.');
    }
    if (totalCents < 0) {
      worker.reviewCount++;
      problems.add('Some workers have negative payroll totals.');
    }
    return { ...worker, bases: [...bases].sort(), timeMs, totalCents, daily };
  }).sort((a, b) => a.id.localeCompare(b.id));
  if (result.length > MAX_WORKERS || Buffer.byteLength(JSON.stringify([result, includedLines])) > 650000) {
    return { workers: [], problems: ['This payroll period exceeds the report size limit.'], totalCents: 0 };
  }
  return { workers: result, problems: [...problems].sort(), includedLines: includedLines.sort((a, b) => a.id.localeCompare(b.id)),
    totalCents: result.reduce((sum, row) => sum + row.totalCents, 0) };
}

function payrollCsv(run) {
  const cell = value => {
    if (typeof value === 'number') return String(value);
    const text = String(value ?? '');
    const safe = /^[\s]*[=+\-@]|^[\t\r\n]/.test(text) ? "'" + text : text;
    return '"' + safe.replace(/"/g, '""') + '"';
  };
  const minutes = value => Math.round(value / 60) / 1000;
  const columns = ['Worker ID', 'Worker', 'Worker type', 'Pay basis', 'Date', 'Worked minutes', 'Paid break minutes',
    'Unpaid break minutes', 'Hourly wages (cents)', 'Piece-rate wages (cents)', 'Other earnings (cents)', 'Already paid or allocated (cents)'];
  return [columns, ...run.workers.flatMap(row => row.daily.map(day => [
    row.id, row.name, row.workerType, row.bases.join(' / '), day.day, minutes(day.workedMs), minutes(day.paidBreakMs),
    minutes(day.unpaidBreakMs), day.hourlyCents, day.pieceCents, day.otherCents, day.excludedCents,
  ]))].map(row => row.map(cell).join(',')).join('\r\n') + '\r\n';
}

function createCompanyPayroll(db, now = () => new Date()) {
  const flagRef = db.collection('featureFlags').doc(FLAG_ID);
  const company = id => db.collection('companies').doc(id);
  const runs = c => c.collection('payrollRuns');
  const brief = run => {
    const { workers, includedLines, exportCursor, paymentCursor, exportReceipt, paymentReceivedAt, ...rest } = run;
    return { ...rest, workerCount: workers?.length || 0, createdAt: ms(run.createdAt), updatedAt: ms(run.updatedAt),
      reviewedAt: ms(run.reviewedAt) || null, paidAt: ms(run.paidAt) || null, exportedAt: ms(run.exportedAt) || null };
  };
  async function listPeriods(t, c, before) {
    let query = runs(c).orderBy('endDay', 'desc').orderBy('__name__', 'desc');
    if (before) {
      const cursor = await t.get(runs(c).doc(documentId(before, 'Payroll period')));
      if (!cursor.exists) fail('not-found', 'The payroll history cursor is unavailable.');
      query = query.startAfter(cursor.data().endDay, cursor.id);
    }
    const rows = records(await t.get(query.limit(31)));
    return { runs: rows.slice(0, 30).map(brief), nextPeriodCursor: rows.length > 30 ? rows[29].id : null };
  }

  async function report(t, c, period, schedule, zone) {
    const logs = c.collection('workLogs');
    const [people, earnings, closed, open] = await Promise.all([
      t.get(c.collection('companyUsers').limit(MAX_WORKERS + 1)),
      t.get(c.collection('technicianPayLineItems').where('completedDate', '>=', period.start).where('completedDate', '<', period.end).limit(MAX_SOURCE_ROWS + 1)),
      t.get(logs.where('endTime', '>', period.start).where('startTime', '<', period.end).orderBy('endTime').orderBy('startTime').limit(MAX_SOURCE_ROWS + 1)),
      t.get(logs.where('current', '==', true).limit(MAX_WORKERS + 1)),
    ]);
    if (people.size > MAX_WORKERS || open.size > MAX_WORKERS || Math.max(earnings.size, closed.size) > MAX_SOURCE_ROWS) {
      return { workers: [], problems: ['This payroll period exceeds the report size limit.'], totalCents: 0 };
    }
    return reportFor({ period, schedule, people: records(people), lines: records(earnings), logs: records(closed), openLogs: records(open), zone });
  }

  async function prepare(t, c, schedule, period, mode, actorId, existing = {}) {
    const zone = schedule.timeZone;
    const data = await report(t, c, period, schedule, zone);
    const fingerprint = createHash('sha256').update(JSON.stringify(data)).digest('hex');
    const status = data.problems.length ? 'needsReview' : mode === 'automatic' ? 'readyForExport' : 'reviewRequired';
    return { ...data, fingerprint, status, mode, timeZone: zone, startDay: period.startDay, endDay: period.endDay,
      createdAt: existing.createdAt || now(), createdByUserId: existing.createdByUserId || actorId, updatedAt: now(),
      reviewedAt: null, reviewedByUserId: null };
  }

  async function assertNoOverlap(t, c, period, ownId) {
    const others = await t.get(overlappingRuns(c, period).limit(2));
    if (others.docs.some(doc => doc.id !== ownId)) fail('already-exists', 'A payroll run already covers part of this date range.');
  }

  function overlappingRuns(c, period) {
    return runs(c).where('endDay', '>', period.startDay).where('startDay', '<', period.endDay).orderBy('endDay').orderBy('startDay');
  }

  function isPayable(line, cents) {
    return ['calculated', 'approved', 'adjusted'].includes(line?.calculationStatus) && Number(line.totalAmountCents) === cents &&
      !line.voidedAt && !line.paidAt && !line.payStatementId && !line.exportBatchId;
  }

  // A run can span thousands of visits. Cursor updates and their ledger writes
  // commit together so failed or concurrent downloads can resume the same run.
  async function advanceLedger(c, id, action) {
    const ref = runs(c).doc(id), ledger = c.collection('technicianPayLineItems'), batchId = 'payrollRun_' + id;
    for (let attempt = 0; attempt < 2 * Math.ceil(MAX_SOURCE_ROWS / LEDGER_PAGE) + 3; attempt++) {
      const step = await db.runTransaction(async t => {
        const run = (await t.get(ref)).data();
        if (!run) fail('not-found', 'Payroll period not found.');
        const lines = run.includedLines || [];
        if (action === 'export') {
          if (run.exportedAt) return { csv: payrollCsv(run), filename: 'payroll_' + id + '.csv' };
          const cursor = run.exportCursor || 0;
          if (run.exportState === 'releasing') {
            const start = Math.max(0, cursor - LEDGER_PAGE);
            const docs = await Promise.all(lines.slice(start, cursor).map(line => t.get(ledger.doc(line.id))));
            for (const doc of docs) {
              if (doc.data()?.exportBatchId === batchId) t.set(doc.ref, { exportBatchId: null }, { merge: true });
            }
            t.set(ref, start ? { exportCursor: start } : { exportCursor: 0, exportState: null, exportReceipt: null, status: 'needsReview',
              problems: ['Payroll earnings changed during export. Refresh and review the period.'] }, { merge: true });
            return start ? null : { blocked: true };
          }
          if (run.exportState !== 'reserving') return { blocked: true };
          const batch = lines.slice(cursor, cursor + LEDGER_PAGE);
          const docs = await Promise.all(batch.map(line => t.get(ledger.doc(line.id))));
          if (docs.some((doc, index) => !isPayable(doc.data(), batch[index].cents))) {
            t.set(ref, { exportState: 'releasing' }, { merge: true });
            return null;
          }
          for (const doc of docs) t.set(doc.ref, { exportBatchId: batchId }, { merge: true });
          const next = cursor + batch.length, finished = next === lines.length;
          t.set(ref, { exportCursor: next, ...(finished ? { exportState: 'ready', exportedAt: now(), exportedByUserId: run.exportReceipt.actorId, updatedAt: now() } : {}) }, { merge: true });
          return finished ? { csv: payrollCsv(run), filename: 'payroll_' + id + '.csv' } : null;
        }
        if (run.status === 'paidExternally') return { run: brief({ ...run, id }) };
        if (run.status !== 'recordingPayment') fail('failed-precondition', 'External payment has not been confirmed.');
        const cursor = run.paymentCursor || 0;
        const batch = lines.slice(cursor, cursor + LEDGER_PAGE);
        const docs = await Promise.all(batch.map(line => t.get(ledger.doc(line.id))));
        if (docs.some((doc, index) => doc.data()?.exportBatchId !== batchId || Number(doc.data()?.totalAmountCents) !== batch[index].cents)) {
          fail('failed-precondition', 'A reserved earning changed. Review the payroll records before retrying this confirmation.');
        }
        const payment = { paidAt: run.paymentReceivedAt, paidByUserId: run.paidByUserId, paymentReference: run.paymentReference };
        for (const doc of docs) t.set(doc.ref, { ...payment, calculationStatus: 'paid' }, { merge: true });
        const next = cursor + batch.length, finished = next === lines.length;
        const update = { paymentCursor: next, updatedAt: now(), ...(finished ? { status: 'paidExternally', paidAt: payment.paidAt } : {}) };
        t.set(ref, update, { merge: true });
        return finished ? { run: brief({ ...run, ...update, id }) } : null;
      });
      if (step?.blocked) fail('failed-precondition', 'Payroll sources changed. Refresh and review this period before exporting.');
      if (step) return step;
    }
    fail('unavailable', 'This payroll operation can be resumed by retrying it.');
  }

  async function command(request) {
    const input = request.data || {}, id = documentId(input.companyId, 'Company'), c = company(id);
    const response = await db.runTransaction(async t => {
      const actor = await companyActor(db, t, id, request.auth?.uid, request.auth?.token);
      if (!can(actor, '424')) fail('permission-denied', 'Manage Payroll permission is required.');
      const [flag, config] = await Promise.all([t.get(flagRef), t.get(scheduleRef(c))]);
      if (flag.data()?.enabled !== true) fail('failed-precondition', 'Employee payroll and automation are disabled.');
      const saved = config.data() || {};
      const zone = saved.timeZone || timeZone(actor.company);
      const dateNow = now(), today = dateKey(dateNow, zone);
      if (input.action === 'load') {
        const [staff, periods] = await Promise.all([t.get(c.collection('companyUsers')), listPeriods(t, c)]);
        const employees = [...new Map(records(staff).filter(person => isEmployee(person) && active(person))
          .map(person => [person.userId || person.id, { id: person.userId || person.id, name: person.userName || person.userId || person.id }])).values()];
        return { settings: configView(saved, zone), employees, ...periods, today };
      }
      if (input.action === 'olderPeriods') return listPeriods(t, c, input.before);
      if (input.action === 'save') {
        const { mode, frequency, employeeDefault } = input;
        if (!MODES.includes(mode) || !FREQUENCIES.includes(frequency) || !configuredBases.includes(employeeDefault)) {
          fail('invalid-argument', 'Choose a payroll mode, frequency, and employee pay basis.');
        }
        if (input.revision !== (saved.revision || 0)) fail('aborted', 'Payroll settings changed. Reload and try again.');
        const startDay = mode === 'manual' ? '' : String(input.startDay || '');
        if (startDay) calendarDate(startDay, zone);
        if (mode !== 'manual' && (!startDay || startDay < addCalendarDays(today, -62) || startDay < (saved.lastScheduledEndDay || ''))) {
          if (!startDay || startDay !== saved.startDay || saved.mode === 'manual' || frequency !== saved.frequency) {
            fail('invalid-argument', 'The first period must start after the last scheduled period and within the past 62 days or in the future.');
          }
        }
        const unchanged = saved.mode !== 'manual' && mode !== 'manual' && frequency === saved.frequency && startDay === saved.startDay;
        const nextStartDay = mode === 'manual' ? null : unchanged ? saved.nextStartDay || startDay : startDay;
        if (nextStartDay && !unchanged) {
          const latest = (await t.get(runs(c).orderBy('endDay', 'desc').limit(1))).docs[0]?.data();
          if (latest?.endDay > nextStartDay) fail('failed-precondition', 'Start the schedule on or after the end of the latest saved payroll period.');
        }
        const nextRunAt = nextStartDay ? payrollPeriod(nextStartDay, frequency, zone, Number(startDay.slice(-2))).due : null;
        const effectiveAt = calendarDate(addCalendarDays(today, 1), zone, 0);
        const withBasis = (history, basis, fallback) => (history?.at(-1)?.basis || fallback) === basis ? history || []
          : [...(history || []).filter(entry => ms(entry.effectiveAt) < effectiveAt.getTime()), { basis, effectiveAt }];
        const overrides = new Map(Object.entries(saved.employeeOverrides || {}));
        if (input.employeeOverrides && typeof input.employeeOverrides === 'object') {
          const staff = new Set(records(await t.get(c.collection('companyUsers'))).filter(person => isEmployee(person) && active(person)).map(person => person.userId || person.id));
          for (const [uid, basis] of Object.entries(input.employeeOverrides)) {
            if (!staff.has(uid) || !['companyDefault', 'hourly', 'pieceRate'].includes(basis)) fail('invalid-argument', 'Choose a current employee and a supported pay basis.');
            overrides.set(uid, withBasis(overrides.get(uid), basis, 'companyDefault'));
          }
        }
        const next = { ...saved, mode, frequency, startDay, nextStartDay, nextRunAt, timeZone: zone,
          employeeHistory: withBasis(saved.employeeHistory, employeeDefault, 'legacy'), employeeOverrides: Object.fromEntries(overrides),
          revision: (saved.revision || 0) + 1, updatedAt: dateNow, updatedByUserId: actor.uid, companyId: id };
        t.set(scheduleRef(c), next);
        return { settings: configView(next, zone), effectiveDay: addCalendarDays(today, 1) };
      }
      if (input.action === 'prepare') {
        if (saved.mode && saved.mode !== 'manual') fail('failed-precondition', 'Scheduled payroll prepares periods from the company’s saved calendar.');
        const period = validatePeriod(input.startDay, input.endDay, zone, dateNow);
        const runId = period.startDay + '_' + period.endDay, ref = runs(c).doc(runId);
        const previous = await t.get(ref);
        if (previous.exists) return { run: brief({ ...previous.data(), id: runId }) };
        await assertNoOverlap(t, c, period, runId);
        const run = await prepare(t, c, { ...saved, timeZone: zone }, period, 'manual', actor.uid);
        t.set(ref, run);
        return { run: brief({ ...run, id: runId }) };
      }
      const runId = documentId(input.runId, 'Payroll period'), ref = runs(c).doc(runId);
      const snapshot = await t.get(ref);
      if (!snapshot.exists) fail('not-found', 'Payroll period not found.');
      const run = snapshot.data();
      if (input.action === 'view') return { run: { ...brief({ ...run, id: runId }), workers: run.workers } };
      if (input.action === 'export') {
        if (run.exportedAt || run.exportState) return { advance: 'export', runId };
        if (run.status !== 'readyForExport') fail('failed-precondition', 'Review and approve this payroll period before exporting.');
        const period = validatePeriod(run.startDay, run.endDay, run.timeZone, dateNow);
        await assertNoOverlap(t, c, period, runId);
        const fresh = await prepare(t, c, { ...saved, timeZone: run.timeZone }, period, run.mode, actor.uid, run);
        if (run.fingerprint !== fresh.fingerprint) fail('failed-precondition', 'Payroll sources changed. Refresh and review this period before exporting.');
        t.set(ref, { exportState: 'reserving', exportReceipt: { actorId: actor.uid }, exportCursor: 0 }, { merge: true });
        return { advance: 'export', runId };
      }
      if (input.action === 'recordPayment') {
        const reference = String(input.reference || '').trim();
        if (['recordingPayment', 'paidExternally'].includes(run.status)) {
          if (reference !== run.paymentReference || input.paidDay && input.paidDay !== run.paidDay) {
            fail('already-exists', 'Different external payment details are already recorded.');
          }
          return { advance: 'recordPayment', runId };
        }
        if (run.status !== 'readyForExport' || !run.exportedAt || !reference || reference.length > 200) {
          fail('failed-precondition', 'Export the period and enter a reference for the confirmed external payment.');
        }
        const paidDay = input.paidDay || dateKey(dateNow, run.timeZone);
        const paymentReceivedAt = calendarDate(paidDay, run.timeZone, 0);
        if (paymentReceivedAt > dateNow) fail('invalid-argument', 'Choose the date the external payment was issued.');
        const next = { status: 'recordingPayment', paymentCursor: 0, paymentReference: reference, paidDay, paymentReceivedAt,
          paymentRecordedAt: dateNow.getTime(), paidByUserId: actor.uid, updatedAt: dateNow };
        t.set(ref, next, { merge: true });
        return { advance: 'recordPayment', runId };
      }
      if (!['refresh', 'approve'].includes(input.action)) fail('invalid-argument', 'Choose a payroll action.');
      if (run.exportedAt || run.exportState) fail('failed-precondition', 'This payroll export is recorded or in progress. Keep the original export for payment.');
      const period = validatePeriod(run.startDay, run.endDay, run.timeZone, dateNow);
      await assertNoOverlap(t, c, period, runId);
      const fresh = await prepare(t, c, { ...saved, timeZone: run.timeZone }, period, run.mode, actor.uid, run);
      if (input.action === 'approve') {
        if (fresh.problems.length || fresh.fingerprint !== input.fingerprint || fresh.fingerprint !== run.fingerprint) {
          fail('failed-precondition', 'Payroll sources changed or need review. Refresh and check this period again.');
        }
        Object.assign(fresh, { status: 'readyForExport', reviewedAt: dateNow, reviewedByUserId: actor.uid });
      }
      t.set(ref, fresh);
      return { run: brief({ ...fresh, id: runId }) };
    });
    return response.advance ? advanceLedger(c, response.runId, response.advance) : response;
  }

  async function runScheduled() {
    if ((await flagRef.get()).data()?.enabled !== true) return 0;
    const due = await db.collectionGroup('payrollSchedules').where('nextRunAt', '>', new Date(0))
      .where('nextRunAt', '<=', now()).orderBy('nextRunAt').limit(50).get();
    let prepared = 0;
    for (const doc of due.docs) {
      if (!/^companies\/[^/]+\/payrollSchedules\/main$/.test(doc.ref.path)) continue;
      const c = company(doc.ref.path.split('/')[1]);
      try {
        const done = await db.runTransaction(async t => {
          const [flag, config, companySnap, wide, paySettings] = await Promise.all([t.get(flagRef), t.get(scheduleRef(c)), t.get(c),
            t.get(c.collection('settings').doc('companyWide')), t.get(c.collection('paySettings').doc('main'))]);
          const saved = config.data() || {};
          const disabled = [wide.data(), paySettings.data()].some(settings =>
            settings?.payrollDisabled === true || settings?.payrollEnabled === false || settings?.companyPayrollEnabled === false);
          if (!companySnap.exists || disabled || flag.data()?.enabled !== true || !['scheduledReview', 'automatic'].includes(saved.mode)
            || !saved.nextStartDay || !ms(saved.nextRunAt) || ms(saved.nextRunAt) > ms(now())) return false;
          const period = payrollPeriod(saved.nextStartDay, saved.frequency, saved.timeZone, Number(saved.startDay.slice(-2)));
          const runId = period.startDay + '_' + period.endDay, ref = runs(c).doc(runId);
          const existing = await t.get(ref);
          if (!existing.exists) {
            const overlaps = await t.get(overlappingRuns(c, period).limit(1));
            const run = overlaps.empty ? await prepare(t, c, saved, period, saved.mode, 'payrollScheduler')
              : { startDay: period.startDay, endDay: period.endDay, timeZone: saved.timeZone, mode: saved.mode, status: 'needsReview',
                problems: ['Another payroll period overlaps this date range.'], workers: [], totalCents: 0, createdAt: now(), updatedAt: now(), overlap: true };
            t.set(ref, run);
          }
          const next = payrollPeriod(period.endDay, saved.frequency, saved.timeZone, Number(saved.startDay.slice(-2)));
          t.set(scheduleRef(c), { nextStartDay: period.endDay, nextRunAt: next.due, lastScheduledEndDay: period.endDay }, { merge: true });
          return true;
        });
        if (done) prepared++;
      } catch (error) {
        console.error('Could not prepare scheduled payroll', c.id, error);
      }
    }
    return prepared;
  }
  return { command, runScheduled };
}

module.exports = { createCompanyPayroll, payrollCsv, payrollPeriod, reportFor };
