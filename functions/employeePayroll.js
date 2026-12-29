const { key } = require('./companyActor');
const { addCalendarDays, calendarDate, date, dateKey } = require('./routeState');

const isEmployee = worker => {
  const type = worker?.workerType;
  return key(type?.rawValue ?? type?.value ?? type) === 'employee';
};
const configuredBases = ['legacy', 'hourly', 'pieceRate'];
const FLAG_ID = 'feature_flag_023';
const hourlyPayrollFlag = db => db.collection('featureFlags').doc(FLAG_ID);
const scheduleRef = company => company.collection('payrollSchedules').doc('main');
const isEmployeeClockEarning = line => line.employeePayBasis === 'hourly' && line.payrollSource === 'workLogs';
const overtimePolicies = ['external', 'federal', 'california'];
const HOUR = 3600000;

function workweekStart(day, weekday = 1) {
  const dayOfWeek = new Date(day + 'T12:00:00Z').getUTCDay();
  return addCalendarDays(day, -((dayOfWeek - weekday + 7) % 7));
}

function hourlyBreakdown(days, policy, startWeekday) {
  let regularWeekMs = 0;
  let daysWorked = 0;
  let previousWeek;
  for (const day of days) {
    const week = workweekStart(day.day, startWeekday);
    if (week !== previousWeek) {
      regularWeekMs = 0;
      daysWorked = 0;
      previousWeek = week;
    }
    const workedMs = day.hourlyTimeMs;
    if (!workedMs) continue;
    daysWorked++;
    const california = policy === 'california';
    const seventhDay = california && daysWorked === 7;
    const dayRegularLimit = california ? (seventhDay ? 0 : 8 * HOUR) : Infinity;
    const dayDoubleTimeLimit = california ? (seventhDay ? 8 : 12) * HOUR : Infinity;
    day.workweekStart = week;
    day.regularMs = Math.min(workedMs, dayRegularLimit, Math.max(0, 40 * HOUR - regularWeekMs));
    day.doubleTimeMs = Math.max(0, workedMs - dayDoubleTimeLimit);
    day.overtimeMs = workedMs - day.regularMs - day.doubleTimeMs;
    regularWeekMs += day.regularMs;
  }
}

function employeePayBasis(schedule, worker, when, workerId = worker?.userId || worker?.id, hourlyEnabled = true) {
  if (!isEmployee(worker)) return null;
  const at = date(when)?.getTime();
  if (!Number.isFinite(at)) return null;
  const effective = history => (history || []).findLast(entry => date(entry.effectiveAt)?.getTime() <= at)?.basis;
  const override = effective(schedule?.employeeOverrides?.[workerId]);
  const basis = override === 'companyDefault' || !override ? effective(schedule?.employeeHistory) : override;
  return (basis === 'hourly' && hourlyEnabled) || basis === 'pieceRate' ? basis : null;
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

module.exports = { clockIntervals, clockMinutesType, configuredBases, employeePayBasis, hourlyBreakdown, hourlyPayrollFlag,
  isEmployee, isEmployeeClockEarning, overtimePolicies, scheduleRef, splitClockInterval, workweekStart };
