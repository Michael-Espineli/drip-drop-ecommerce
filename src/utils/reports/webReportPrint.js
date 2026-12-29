import { customerPhotoPages, customerPhotoStyles, customerPrintBrand, customerPrintStyles } from '../customerPrint';
import { escapeHtml, printableReportHtml } from './reportExport';

const reportStyles = `
  ${customerPrintStyles}
  ${customerPhotoStyles}
  body { margin: 24px auto; padding: 0 16px; max-width: 8.5in; }
  .report-masthead h1 { border: 0; padding-bottom: 0; white-space: normal; }
  .report-masthead .metadata { display: flex; flex-wrap: wrap; gap: 4pt 12pt; margin: 0; }
  .report-masthead .metadata-item { margin: 0; }
  .report-note { color: #405563; line-height: 1.4; margin: 6pt 0; white-space: pre-wrap; overflow-wrap: anywhere; }
  .stats { gap: 7pt; margin: 12pt 0; }
  .stat {
    background: #f5f9fc; border: 1px solid #d0dee7; border-radius: 7pt;
    color: #1e394e; padding: 7pt 9pt; overflow-wrap: anywhere; break-inside: avoid;
  }
  .stat:nth-child(3n + 1) { background: #dceff9; }
  .stat:nth-child(3n + 2) { background: #edf5fb; }
  .stat strong { font-size: 13pt; }
  .stat small, .chart-card p { color: #405563; }
  .chart-card { background: #f5f9fc; border-color: #d0dee7; }
  .summary-section, .chart-section { margin-bottom: 13pt; }
  th, td { border-color: #d0dee7; }
  tbody tr:not([data-statement-role], .footer):nth-child(even) { background: #f5f9fc; }
  @media print { body { margin: 0; padding: 0; max-width: none; } }
`;

// Saved report attachments can open outside the app, so their artwork needs an absolute URL.
export const webReportPrintHtml = (report, origin = window.location.origin) => printableReportHtml(report, {
  styles: reportStyles,
  renderPhotos: customerPhotoPages,
  renderHeader: ({ company, label, title, metadata }) => `
    <header class="blue-tile-header blue-tile-feature-header report-masthead">
      ${customerPrintBrand(company, label, new URL(`${process.env.PUBLIC_URL || ''}/duck192.png`, origin).href)}
      <h1>${escapeHtml(title)}</h1>
      <div class="metadata document-meta">${metadata.map(([label, value]) =>
        `<span class="metadata-item"><strong>${escapeHtml(label)}</strong> ${escapeHtml(value)}</span>`).join('')}</div>
    </header>
  `,
});
