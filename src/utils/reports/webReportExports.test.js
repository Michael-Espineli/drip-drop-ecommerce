import { TextDecoder, TextEncoder } from 'util';
import * as XLSX from 'xlsx';
import { reportRowsForExport, reportSummarySheetRows } from './reportExport';
import { webReportPrintHtml } from './webReportPrint';
import { webReportWorkbook } from './webReportWorkbook';
import { printEstimateSnapshot, printJobEstimateHeader } from '../jobEstimatePrint';

const browserEncoding = { TextDecoder: global.TextDecoder, TextEncoder: global.TextEncoder };
beforeAll(() => {
  global.TextDecoder = TextDecoder;
  global.TextEncoder = TextEncoder;
});
afterAll(() => Object.assign(global, browserEncoding));

const columns = [{ key: 'name', label: 'Route' }, { key: 'count', label: 'Visits', align: 'right' }];
const rows = [{ name: 'East & North', count: 12 }, { name: 'West', count: 0 }];
const report = {
  companyName: 'Murdock Pool Service',
  preparedBy: 'Alex Morgan',
  title: 'Route Completion & Coverage',
  description: 'Visits by route',
  warnings: ['Zero means no visits'],
  periodLabel: 'Dec 14–20, 2026',
  mode: 'detail',
  columns,
  groups: [{ name: 'December', rows, footerRow: { name: 'Total', count: 12 } }],
  stats: [{ label: 'Completed', value: 12 }, { label: 'Date Range', value: 'Dec 14–20, 2026' }],
  summarySections: [{ title: 'Completion by route', columns, rows }],
};

test('web report print applies the survey masthead and keeps report context, chart data, and numbered photo pages', () => {
  const photos = Array.from({ length: 5 }, (_, i) => ({ url: `https://example.test/${i}.jpg`, caption: `Site ${i + 1}` }));
  const chartSections = [{ title: 'Weekly trend', items: [{ name: 'Visits', chartPoints: [{ average: 12, date: '2026-12-16' }] }] }];
  const html = webReportPrintHtml({ ...report, photos, chartSections }, 'https://dripdrop-poolapp.com');
  expect(html).toContain('class="blue-tile-header blue-tile-feature-header report-masthead"');
  expect(html).toContain('<h1>Route Completion &amp; Coverage - Detail</h1>');
  expect(html).toContain('Reporting period');
  expect(html).toContain('Alex Morgan');
  expect(html).toContain('Zero means no visits');
  expect(html).toContain('East &amp; North');
  expect(html).toContain('Weekly trend');
  expect(html).toContain('https://dripdrop-poolapp.com/duck192.png');
  expect(html).toContain('Photos 1-4 of 5');
  expect(html).toContain('Photo 5 of 5');
  expect(html.match(/class="report-photo-card"/g)).toHaveLength(5);
});

test('Blue Tile worksheet colors round-trip while values and data sheet totals stay intact', () => {
  const book = XLSX.read(webReportWorkbook(report), { type: 'array', cellStyles: true });
  const summary = book.Sheets.Summary;
  const data = book.Sheets['Report Data'];
  expect(book.SheetNames).toEqual(['Summary', 'Report Data']);
  expect(XLSX.utils.sheet_to_json(summary, { header: 1, blankrows: true })).toEqual(reportSummarySheetRows(report));
  expect(XLSX.utils.sheet_to_json(data)).toEqual(reportRowsForExport(report));
  expect(summary.A1.s.fgColor.rgb).toBe('1E394E');
  expect(data.A1.s.fgColor.rgb).toBe('1E394E');
  expect(data.A4.s.fgColor.rgb).toBe('DCEFF9');
  expect(data.C3.v).toBe('0');
});

test('a summary-only report exports one worksheet', () => {
  const book = XLSX.read(webReportWorkbook({ ...report, columns: [], groups: [] }), { type: 'array' });
  expect(book.SheetNames).toEqual(['Summary']);
});

test('both estimate print components use the feature masthead and a single snapshot panel', () => {
  const header = printJobEstimateHeader('Murdock & Company', [['Prepared', 'Dec 22, 2026']]);
  const snapshot = printEstimateSnapshot([[['Customer', 'Jamie <Rivera>']], [['Default Option', 'Pool pump']]]);
  expect(header).toContain('blue-tile-feature-header');
  expect(header).toContain('Murdock &amp; Company');
  expect(header).toContain('<h1>Job Estimate</h1>');
  expect(snapshot.match(/class="estimate-snapshot"/g)).toHaveLength(1);
  expect(snapshot).toContain('Jamie &lt;Rivera&gt;');
  expect(snapshot).toContain('Pool pump');
});
