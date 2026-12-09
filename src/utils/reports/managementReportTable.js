import { differenceInCalendarDays } from 'date-fns';
import { customerDisplayName, shortDate } from './reportEngine';

export const groupRecords = (records = [], keyOf) => {
  const groups = new Map();
  for (const row of records) {
    const key = keyOf(row);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return groups;
};

export const sumOf = (rows, key) => rows.reduce((total, row) => total + (row[key] ?? 0), 0);

export const elapsedDays = (start, end) => start && end && end >= start
  ? differenceInCalendarDays(end, start) : null;

export const textDate = (date) => date ? shortDate(date) : '—';

export const customerName = (row, customersById) => {
  const customer = customersById.get(row.customerId);
  return row.customerName || (customer && customerDisplayName(customer)) || 'Unknown customer';
};

export const recordLink = (prefix, id) => id ? `/company/${prefix}/${encodeURIComponent(id)}` : undefined;

export const columnsFor = (fields) => fields.map(([key, label, render]) => ({
  key, label, ...(render ? { render, align: 'right' } : {}),
}));

export const dateColumn = (key, label) => [key, label, (row) => textDate(row[key])];

export const moneyInCurrency = (amount, currency = 'USD') => {
  if (amount == null) return '—';
  const code = /^[A-Z]{3}$/.test(currency) ? currency : 'USD';
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: code }).format(amount / 100);
};

export const moneyColumn = (key, label) => [key, label, (row) => moneyInCurrency(row[key], row.currency)];

export const reportTable = (rows, fields, groupOf) => ({
  columns: columnsFor(fields),
  groups: [...groupRecords(rows, groupOf).entries()].map(([name, groupedRows]) => ({
    id: name, name, rows: groupedRows,
  })),
});

export const averageDays = (rows, key) => {
  const known = rows.filter((row) => row[key] != null);
  return known.length ? (sumOf(known, key) / known.length).toFixed(1) : '—';
};
