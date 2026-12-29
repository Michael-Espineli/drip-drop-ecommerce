const { can, documentId, fail } = require('./companyActor');
const { addCalendarDays, date, dateKey, str, timeZone } = require('./routeState');
const { workweekStart } = require('./employeePayroll');

const correctionActions = ['requestTimeCorrection', 'getTimeCorrection', 'reviewTimeCorrection'];
const correctionTypes = ['Working', 'On Break', 'On Lunch'];
const MAX_SHIFT_MS = 7 * 86400000;
const epoch = value => date(value)?.getTime() ?? null;

function correctionView(id, correction) {
  const { requestedAt, decidedAt, ...details } = correction;
  return { ...details, id, requestedAtMillis: epoch(requestedAt), decidedAtMillis: epoch(decidedAt) };
}

function interval(log) {
  return { startMillis: epoch(log.startTime), endMillis: epoch(log.endTime), type: log.type || log.status || '', current: log.current === true };
}

async function assertEditable(transaction, company, shiftId, first, last, zone, workweekStartDay) {
  const startDay = workweekStart(dateKey(first, zone), workweekStartDay);
  const endDay = addCalendarDays(workweekStart(dateKey(last - 1, zone), workweekStartDay), 7);
  const [runs, lines] = await Promise.all([
    transaction.get(company.collection('payrollRuns').where('endDay', '>', startDay).where('startDay', '<', endDay)
      .orderBy('endDay').orderBy('startDay')),
    transaction.get(company.collection('technicianPayLineItems').where('shiftId', '==', shiftId)),
  ]);
  if (runs.docs.some(snapshot => {
    const run = snapshot.data();
    return run.exportState || run.exportedAt || run.paidAt;
  }) || lines.docs.some(snapshot => {
    const line = snapshot.data();
    return line.approvedAt || line.exportBatchId || line.payStatementId || line.paidAt
      || ['approved', 'adjusted', 'paid'].includes(line.calculationStatus);
  })) fail('failed-precondition', 'Time from this shift or workweek is already committed to payroll. Record an adjustment with your payroll provider.');
}

async function applyCorrection(transaction, company, logSnapshot, correction, schedule, actor, now) {
  const log = logSnapshot.data();
  const shiftRef = company.collection('shifts').doc(documentId(log.shiftId, 'Shift'));
  const [shiftSnapshot, logSnapshots] = await Promise.all([
    transaction.get(shiftRef),
    transaction.get(company.collection('workLogs').where('shiftId', '==', shiftRef.id).limit(201)),
  ]);
  const shift = shiftSnapshot.data();
  if (shift?.techId !== log.userId || shift.employeePayBasis !== 'hourly' || logSnapshots.size > 200) {
    fail('failed-precondition', 'This shift needs manual payroll review.');
  }
  const logs = logSnapshots.docs.map(snapshot => ({ ref: snapshot.ref, ...interval(snapshot.data()) }))
    .sort((a, b) => a.startMillis - b.startMillis);
  const index = logs.findIndex(entry => entry.ref.id === logSnapshot.id);
  const before = logs[index - 1], after = logs[index + 1], last = logs.at(-1);
  const { startMillis, endMillis, type } = correction.proposed;
  const original = correction.original;
  const closing = original.current;
  if (shift.isCurrent === true && (!closing || last?.ref.id !== logSnapshot.id)) {
    fail('failed-precondition', 'Close the shift before editing earlier punches.');
  }
  if (closing && (shift.isCurrent !== true || original.type !== type)) {
    fail('failed-precondition', 'A missed clock-out must close the current clock entry.');
  }

  const updates = new Map([[logSnapshot.ref.path, { ref: logSnapshot.ref, startMillis, endMillis, type }]]);
  if (before && before.endMillis === original.startMillis && before.endMillis !== startMillis) {
    updates.set(before.ref.path, { ...before, endMillis: startMillis });
  }
  if (after && after.startMillis === original.endMillis && after.startMillis !== endMillis) {
    updates.set(after.ref.path, { ...after, startMillis: endMillis });
  }
  const corrected = logs.map(entry => updates.get(entry.ref.path) || entry);
  if (index < 0 || corrected.some((entry, i) => !entry.startMillis || !entry.endMillis || entry.startMillis >= entry.endMillis
    || (i > 0 && corrected[i - 1].endMillis > entry.startMillis))) {
    fail('failed-precondition', 'The proposed punches overlap another entry or leave an invalid interval.');
  }
  const first = corrected[0].startMillis, end = corrected.at(-1).endMillis;
  if (end - first > MAX_SHIFT_MS) fail('failed-precondition', 'The corrected shift exceeds seven days.');
  const zone = schedule.timeZone || timeZone(actor.company);
  const originalStart = epoch(shift.startTime) ?? first;
  const originalEnd = epoch(shift.endTime) ?? end;

  const [otherShifts, staff] = await Promise.all([
    transaction.get(company.collection('shifts').where('techId', '==', log.userId)
      .where('startTime', '<', new Date(end)).orderBy('startTime', 'desc').limit(3)),
    closing ? transaction.get(company.collection('companyUsers').where('userId', '==', log.userId)) : null,
    assertEditable(transaction, company, shiftRef.id, Math.min(first, originalStart), Math.max(end, originalEnd),
      zone, schedule.workweekStartDay ?? 1),
  ]);
  if (otherShifts.docs.some(snapshot => snapshot.id !== shiftRef.id && (snapshot.data().isCurrent === true
    || epoch(snapshot.data().endTime) > first))) fail('failed-precondition', 'The corrected time overlaps another shift.');
  const locked = staff?.docs.filter(snapshot => snapshot.data().timeClock?.shiftId === shiftRef.id) || [];
  if (closing && (locked.length !== 1 || locked[0].data().timeClock?.logId !== logSnapshot.id)) {
    fail('failed-precondition', 'The time clock changed. Reload the shift and review the new punches.');
  }
  transaction.update(shiftRef, { startTime: new Date(first), endTime: new Date(end), isCurrent: false });
  if (closing) transaction.update(locked[0].ref, { timeClock: { ...locked[0].data().timeClock, shiftId: '', logId: '' } });
  for (const entry of updates.values()) {
    transaction.update(entry.ref, { startTime: new Date(entry.startMillis), endTime: new Date(entry.endMillis),
      type: entry.type, current: false, updatedAt: now });
  }
  return logs.filter(entry => updates.has(entry.ref.path)).map(({ ref, ...original }) => ({ logId: ref.id, ...original }));
}

async function manageTimeCorrection(transaction, company, actor, schedule, input, now) {
  const logRef = company.collection('workLogs').doc(documentId(input.logId, 'Clock entry'));
  const logSnapshot = await transaction.get(logRef);
  const log = logSnapshot.data();
  const manager = can(actor, '424');
  if (!log || (!manager && log.userId !== actor.uid)) fail('permission-denied', 'You cannot access this clock entry.');
  if (log.employeePayBasis !== 'hourly' || !log.shiftId) fail('failed-precondition', 'Choose an hourly employee clock entry.');
  const pendingId = log.pendingPayrollTimeCorrectionId;
  const requestId = input.action === 'getTimeCorrection'
    ? pendingId || log.lastPayrollTimeCorrectionId
    : documentId(input.requestId, 'Correction request');
  if (!requestId) return { correction: null };
  const requestRef = logRef.collection('payrollTimeCorrections').doc(requestId);
  const previous = (await transaction.get(requestRef)).data();
  if (input.action === 'getTimeCorrection') return { correction: previous ? correctionView(requestId, previous) : null };

  if (input.action === 'requestTimeCorrection') {
    if (previous) return { correction: correctionView(requestId, previous) };
    if (pendingId) fail('already-exists', 'This entry already has a correction awaiting review.');
    const proposed = { startMillis: input.startMillis, endMillis: input.endMillis, type: input.type };
    const reason = str(input.reason);
    const original = interval(log);
    if (![proposed.startMillis, proposed.endMillis].every(Number.isSafeInteger) || proposed.startMillis <= 0
      || proposed.endMillis <= proposed.startMillis || proposed.endMillis > now.getTime()
      || proposed.endMillis - proposed.startMillis > MAX_SHIFT_MS || !correctionTypes.includes(proposed.type)
      || !reason || reason.length > 500) fail('invalid-argument', 'Enter valid past punches and a reason of up to 500 characters.');
    const zone = schedule.timeZone || timeZone(actor.company);
    await assertEditable(transaction, company, log.shiftId, Math.min(original.startMillis, proposed.startMillis),
      Math.max(original.endMillis ?? proposed.endMillis, proposed.endMillis), zone, schedule.workweekStartDay ?? 1);
    const correction = { logId: logRef.id, original, proposed, reason, status: 'pending', requestedBy: actor.uid, requestedAt: now };
    transaction.set(requestRef, correction);
    transaction.update(logRef, { pendingPayrollTimeCorrectionId: requestId });
    return { correction: correctionView(requestId, correction) };
  }

  if (!manager) fail('permission-denied', 'Manage Payroll permission is required.');
  if (!previous) fail('not-found', 'This correction request is unavailable.');
  const status = input.decision;
  const decisionReason = str(input.reason);
  if (!['approved', 'rejected'].includes(status) || !decisionReason || decisionReason.length > 500) {
    fail('invalid-argument', 'Choose a decision and enter a reason of up to 500 characters.');
  }
  if (previous.status === status) return { correction: correctionView(requestId, previous) };
  if (previous.status !== 'pending' || pendingId !== requestId) fail('failed-precondition', 'This correction has already been reviewed.');
  const current = interval(log);
  if (status === 'approved' && Object.keys(current).some(key => previous.original[key] !== current[key])) {
    fail('failed-precondition', 'The punches changed after this request. Reject it and request a correction with the current punches.');
  }
  const affected = status === 'approved' ? await applyCorrection(transaction, company, logSnapshot, previous, schedule, actor, now) : [];
  const decision = { status, decisionReason, decidedBy: actor.uid, decidedAt: now, affected };
  transaction.update(requestRef, decision);
  transaction.update(logRef, { pendingPayrollTimeCorrectionId: null, lastPayrollTimeCorrectionId: requestId });
  return { correction: correctionView(requestId, { ...previous, ...decision }) };
}

module.exports = { correctionActions, manageTimeCorrection };
