import { customerPrintBrand } from './customerPrint';
import { escapeHtml } from './escapeHtml';

export const printJobEstimateHeader = (companyName, metadata) => `
  <header class="blue-tile-header blue-tile-feature-header">
    ${customerPrintBrand(companyName)}
    <h1>Job Estimate</h1>
    <div class="document-meta">
      ${metadata.filter(([, value]) => value).map(([label, value]) => `
        <span>${label ? `<strong>${escapeHtml(label)}</strong> ` : ''}${escapeHtml(value)}</span>`
      ).join('')}
    </div>
  </header>
`;

export const printEstimateSnapshot = columns => `
  <div class="estimate-snapshot">
    ${columns.map(rows => `
      <dl>${rows.map(([label, value]) => `
        <div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>
      `).join('')}</dl>
    `).join('')}
  </div>
`;

export const jobEstimatePrintStyles = `
  .blue-tile-feature-header .document-meta {
    display: flex; flex-wrap: wrap; gap: 4pt 12pt; font-weight: 400;
    overflow-wrap: anywhere;
  }
  .estimate-snapshot {
    display: grid; grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0; padding: 8pt 10pt; background: #f5f9fc; border: 1px solid #d0dee7;
    border-radius: 8pt; break-inside: avoid;
  }
  .estimate-snapshot dl { min-width: 0; margin: 0; }
  .estimate-snapshot dl + dl { border-left: 1px solid #d0dee7; margin-left: 10pt; padding-left: 10pt; }
  .estimate-snapshot dl > div {
    display: grid; grid-template-columns: minmax(55pt, 36%) minmax(0, 1fr);
    align-items: baseline; gap: 6pt; padding: 3pt 0;
  }
  .estimate-snapshot dt { color: #4f6575; }
  .estimate-snapshot dd { color: #1e394e; margin: 0; font-weight: 600; overflow-wrap: anywhere; }
  .option-header { border-color: #d0dee7; gap: 10pt; margin-top: 2pt; padding-top: 6pt; }
  .option-header .price { color: #1e394e; font-size: 13pt; }
  .option-header .selected-pill {
    background: #e7f2fa; border: 0; border-radius: 10pt; color: #1e394e;
    font-size: 8pt; letter-spacing: normal; text-transform: none;
  }
  .line-items { table-layout: fixed; }
  .line-items th:first-child { width: 62%; }
  .line-items th:nth-child(2) { width: 12%; }
  .line-items :is(th, td) { border-width: 0 0 1px; }
  .line-items :is(th, td):nth-child(2) { text-align: center; }
  .line-items :is(th, td):last-child { text-align: right; }
  .line-items td[colspan="3"] { text-align: left; }
`;
