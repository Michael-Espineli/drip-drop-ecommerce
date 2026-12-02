const { key } = require('./companyActor');
const { addCalendarDays, calendarDate, date, dateKey } = require('./routeState');

const isEmployee = worker => key(worker?.workerType) === 'employee';
const configuredBases = ['legacy', 'hourly', 'pieceRate'];
const scheduleRef = company => company.collection('payrollSchedules').doc('main');

function employeePayBasis(schedule, worker, when, workerId = worker?.userId || worker?.id) {
  if (!isEmployee(worker)) return null;
  const at = date(when)?.getTime();
  if (!Number.isFinite(at)) return null;
  const effective = history => (history || []).findLast(entry => date(entry.effectiveAt)?.getTime() <= at)?.basis;
  const override = effective(schedule?.employeeOverrides?.[workerId]);
  const basis = override === 'companyDefault' || !override ? effective(schedule?.employeeHistory) : override;
  return basis === 'hourly' || basis === 'pieceRate' ? basis : null;
}

function clockMinutesType(type, policy = {}) {
  const status = key(type);
  if (['working', 'inprogress', 'traveling'].includes(status)) return 'worked';
  if (['onbreak', 'break'].includes(status)) return policy.payBreaks ? 'paidBreak' : 'unpaidBreak';
  if (['onlunch', 'lunch'].includes(status)) return policy.payLunches ? 'paidBreak' : 'unpaidBreak';
  return null;
}

function clockIntervals(logs, policy, { start = -Infinity, end = Infinity } = {}) {
  const intervals = logs.map(log => ({
    log, start: Math.max(date(log.startTime)?.getTime() ?? NaN, start),
    end: Math.min(date(log.endTime)?.getTime() ?? NaN, end), type: clockMinutesType(log.type || log.status, policy || log.timePolicySnapshot),
  })).filter(log => log.type && log.end > log.start).sort((a, b) => a.start - b.start || a.end - b.end);
  let previousEnd = start;
  return intervals.flatMap(interval => {
    const from = Math.max(previousEnd, interval.start);
    previousEnd = Math.max(previousEnd, interval.end);
    return interval.end > from ? [{ ...interval, start: from }] : [];
  });
}

function splitClockInterval(interval, zone) {
  const segments = [];
  let start = interval.start;
  while (start < interval.end) {
    const day = dateKey(start, zone);
    const end = Math.min(interval.end, calendarDate(addCalendarDays(day, 1), zone, 0).getTime());
    segments.push({ day, start, end, milliseconds: end - start });
    start = end;
  }
  return segments;
}

module.exports = { clockIntervals, clockMinutesType, configuredBases, employeePayBasis, isEmployee, scheduleRef, splitClockInterval };
