const { addCalendarDays, calendarDate, date, dateKey, timeZone } = require('./routeState');
const { fail } = require('./companyActor');

const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
const companyTimeZone = company => timeZone(company, company.billingTimeZone || 'America/Los_Angeles');

function dateWindow(day, company, now) {
  const zone = companyTimeZone(company);
  if (typeof day !== 'string' || !dayPattern.test(day) || day > dateKey(now, zone)) {
    fail('invalid-argument', 'Choose a reset date on or before today in the company time zone.');
  }
  calendarDate(day, zone, 0);
  const until = calendarDate(addCalendarDays(day, 1), zone, 0);
  return { throughDate: day, until, timeZone: zone };
}

function recordDate(value, zone) {
  if (typeof value === 'string' && dayPattern.test(value)) {
    try { return calendarDate(value, zone, 0); } catch { return null; }
  }
  return date(value);
}

function datedRecord(stage, row, window) {
  const { timeZone: zone } = window;
  // Firestore's insertion time can be much later than an imported record's business date.
  const firstDate = fields => fields.map(field => recordDate(row[field], zone)).find(Boolean);
  if (stage.path === 'technicianPayLineItems') return firstDate(['completedDate', 'serviceDate', 'date', 'createdAt']);
  if (stage.path === 'technicianPayStatements') return firstDate(['startDate', 'createdAt', 'date']);
  if (stage.path === 'payrollRuns') return firstDate(['startDay', 'startDate', 'createdAt']);
  if (stage.path === 'salesPayments') return firstDate(['receivedAt', 'paidAt', 'date', 'createdAt']);
  if (stage.path === 'salesPaymentAdjustments') return firstDate(['createdAt', 'date']);
  return firstDate(['billingPeriodStart', 'invoiceDate', 'issuedAt', 'dateSent', 'sentAt', 'createdAt', 'dateCreated', 'date']);
}

function payrollPeriodEnd(stage, row, window) {
  if (stage.path === 'payrollRuns') return recordDate(row.endDay || row.endDate, window.timeZone);
  const inclusiveEnd = recordDate(row.endDate, window.timeZone);
  if (typeof row.endDate === 'string' && dayPattern.test(row.endDate) && inclusiveEnd) {
    return calendarDate(addCalendarDays(row.endDate, 1), window.timeZone, 0);
  }
  return inclusiveEnd && new Date(inclusiveEnd.getTime() + 1);
}

module.exports = { companyTimeZone, dateWindow, datedRecord, payrollPeriodEnd };
