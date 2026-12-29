const { fail } = require('./companyActor');

const USAGE_COLLECTION = 'developerApiUsage';
const PERIODS = ['day', 'month', 'year'];

function usageForTime(record = {}, now) {
  const date = new Date(now);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const day = date.getUTCDate();
  const utcDay = date.toISOString().slice(0, 10);
  const windows = [
    [utcDay, Date.UTC(year, month, day + 1)],
    [utcDay.slice(0, 7), Date.UTC(year, month + 1, 1)],
    [utcDay.slice(0, 4), Date.UTC(year + 1, 0, 1)],
  ];
  return Object.fromEntries(PERIODS.map((period, index) => {
    const [window, resetsAt] = windows[index];
    const previous = record.periods?.[period];
    const counts = previous?.window === window ? previous : {};
    return [period, {
      window,
      resetsAt,
      reads: counts.reads ?? 0,
      writes: counts.writes ?? 0,
      deletes: counts.deletes ?? 0,
      readLimit: record.readLimits?.[period] ?? null,
    }];
  }));
}

function validateReadLimits(limits) {
  if (!limits || typeof limits !== 'object' || Object.keys(limits).length !== PERIODS.length ||
      PERIODS.some(period => !Object.hasOwn(limits, period) ||
        (limits[period] !== null && (!Number.isSafeInteger(limits[period]) || limits[period] < 0)))) {
    fail('invalid-argument', 'Enter a whole number of reads or leave the limit blank for each period.');
  }
  return Object.fromEntries(PERIODS.map(period => [period, limits[period]]));
}

function meterRead(record, now) {
  const usage = usageForTime(record, now);
  const blocked = Object.values(usage).filter(period => period.readLimit !== null && period.reads >= period.readLimit);
  if (blocked.length) {
    const nextAvailability = Math.max(...blocked.map(period => period.resetsAt));
    return { retryAfter: Math.max(1, Math.ceil((nextAvailability - now) / 1000)) };
  }
  return { periods: Object.fromEntries(Object.entries(usage).map(([period, { window, reads, writes, deletes }]) =>
    [period, { window, reads: reads + 1, writes, deletes }])) };
}

module.exports = { USAGE_COLLECTION, usageForTime, validateReadLimits, meterRead };
