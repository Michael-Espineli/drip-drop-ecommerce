import { escapeHtml } from '../../utils/reports/reportExport';
import { customerPhotoPages, customerPhotoStyles, customerPrintBrand, customerPrintStyles, customerPrintWaves } from '../../utils/customerPrint';

const iconPaths = {
  pool: '<path d="M2 16c2-2 4-2 6 0s4 2 6 0 4-2 8 0M2 21c2-2 4-2 6 0s4 2 6 0 4-2 8 0M7 13V5a2 2 0 0 1 4 0m4 8V5a2 2 0 0 1 4 0M7 8h8m-8 4h8"/>',
  spa: '<path d="M3 13h18l-1 4a5 5 0 0 1-5 4H9a5 5 0 0 1-5-4l-1-4Zm4 8v2m10-2v2M7 10c3-3-2-4 0-7m5 7c3-3-2-4 0-7m5 7c3-3-2-4 0-7"/>',
  pump: '<circle cx="7" cy="12" r="5"/><circle cx="7" cy="12" r="1.5"/><path d="M11 8h10v8H11M15 10v4m3-4v4M7 7V3h6M3 21h18m-15-4v4m12-5v5"/>',
  filter: '<rect x="6" y="3" width="12" height="17" rx="5"/><path d="M6 10h12m-12 3h12M12 3V1M8 23h8m-6-3v3m4-3v3M6 15H3v-3m15 3h3v3"/>',
  rectangle: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M7 5v4h4"/>',
  round: '<circle cx="12" cy="12" r="9"/>',
  oval: '<ellipse cx="12" cy="12" rx="10" ry="7"/>',
  square: '<rect x="4" y="4" width="16" height="16" rx="2"/>',
  freeform: '<path d="M3 10c-1-5 4-8 8-5s4 0 7 1 5 5 3 9-6 5-9 3-7 2-9-2c-1-2 1-4 0-6Z"/>',
};

const icon = (name) => iconPaths[name] ? `<svg aria-hidden="true" class="survey-icon" viewBox="0 0 24 24"
  fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${iconPaths[name]}</svg>` : '';

const field = (section, label) => section.rows.find(row => row.field === label)?.value;
const sectionKind = section => {
  const water = field(section, 'Water Type') || section.title;
  if (field(section, 'Equipment Type')) return 'equipment';
  if (field(section, 'Water Type') || field(section, 'Gallons') || field(section, 'Shape') || /^(main pool|pool|spa|hot tub)$/i.test(water)) return 'water';
  return '';
};

const shapeIcon = value => {
  const shape = String(value).toLowerCase();
  if (shape.includes('rectang')) return 'rectangle';
  if (shape.includes('square')) return 'square';
  if (/round|circle|circular/.test(shape)) return 'round';
  if (shape.includes('oval')) return 'oval';
  if (/kidney|free.?form|lagoon/.test(shape)) return 'freeform';
  return '';
};

const details = rows => `<dl class="survey-details">${rows.map(({ field: label, value }) => `<div>
    <dt>${escapeHtml(label)}</dt><dd>${label === 'Shape' ? icon(shapeIcon(value)) : ''}${escapeHtml(value)}</dd>
  </div>`).join('')}</dl>`;

const statusPill = (value, label = 'Status') =>
  `<span class="survey-status" aria-label="${escapeHtml(label)}: ${escapeHtml(value)}">${escapeHtml(value)}</span>`;

const visitSummary = section => {
  const visitorFields = ['Customer', 'Property', 'Address'];
  const badgeFields = ['Survey Date', 'Visit Status'];
  const visitorRows = section.rows.filter(row => visitorFields.includes(row.field));
  const badges = section.rows.filter(row => badgeFields.includes(row.field));
  const extras = section.rows.filter(row => !visitorFields.includes(row.field) && !badgeFields.includes(row.field));

  return `<section class="survey-section">
    <h2>${escapeHtml(section.title)}</h2>
    <div class="survey-visit">
      <div class="survey-visit-top">
        ${visitorRows.length ? details(visitorRows) : ''}
        ${badges.map(({ field: label, value }) => `<div class="survey-visit-stat">
          <span>${escapeHtml(label)}</span>
          <strong>${label === 'Visit Status' ? statusPill(value, label) : escapeHtml(value)}</strong>
        </div>`).join('')}
      </div>
      ${extras.length ? `<div class="survey-visit-extras">${details(extras)}</div>` : ''}
    </div>
  </section>`;
};

const recommendations = section => `<section class="survey-section">
  <h2>${escapeHtml(section.title)}</h2>
  ${section.rows.map(row => `<article class="survey-recommendation">
    <span class="survey-recommendation-icon" aria-hidden="true">${customerPrintWaves}</span>
    <div>
      <h3>${escapeHtml(row.finding)}</h3>
      ${row.scope ? `<p>${escapeHtml(row.scope)}</p>` : ''}
      ${details(section.columns.filter(column => !['finding', 'scope'].includes(column.key) && row[column.key] !== '' && row[column.key] != null)
        .map(column => ({ field: column.label, value: row[column.key] })))}
    </div>
  </article>`).join('')}
</section>`;

const officeFollowUp = section => `<section class="survey-section survey-follow-up">
  <h2>${escapeHtml(section.title)}</h2>
  ${details(section.rows)}
</section>`;

const waterMetrics = ['Gallons', 'Material', 'Shape'];
const formatMetric = ({ field: label, value }) => (
  label === 'Gallons' && /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value))
    ? Number(value).toLocaleString('en-US')
    : value
);

const renderSection = (section, kind) => {
  if (section.title === 'Visit Summary') return visitSummary(section);
  if (section.title === 'Service Recommendations') return recommendations(section);
  if (section.title === 'Office Follow-up') return officeFollowUp(section);

  const equipment = String(field(section, 'Equipment Type') || '').toLowerCase();
  const water = String(field(section, 'Water Type') || section.title);
  const symbol = kind === 'water' ? (/spa|hot tub/i.test(water) ? 'spa' : 'pool')
    : kind === 'equipment' ? equipment.match(/pump|filter/)?.[0] : '';
  const hasFieldRows = section.columns.length === 2 && section.columns[0].key === 'field';
  const metrics = kind === 'water' ? section.rows.filter(row => waterMetrics.includes(row.field)) : [];
  const status = kind === 'equipment' ? field(section, 'Status') : '';
  const useStatusPill = status && status.length <= 25;
  const rows = section.rows.filter(row => !metrics.includes(row) && (!useStatusPill || row.field !== 'Status'));
  const heading = `<h2>${icon(symbol)}<span>${escapeHtml(section.title)}</span>
    ${useStatusPill ? statusPill(status) : ''}</h2>`;

  if (kind === 'water') {
    const split = Math.ceil(rows.length / 2);
    return `<section class="survey-section survey-water">${heading}
      ${metrics.length ? `<div class="survey-metrics">${metrics.map(row => `
        <div><span>${escapeHtml(row.field)}</span><strong>
          ${row.field === 'Shape' ? icon(shapeIcon(row.value)) : ''}<span class="survey-metric-value">${escapeHtml(formatMetric(row))}</span>
        </strong></div>`).join('')}</div>` : ''}
      ${rows.length ? `<div class="survey-water-details">
        ${details(rows.slice(0, split))}${rows.length > 1 ? details(rows.slice(split)) : ''}
      </div>` : ''}
    </section>`;
  }

  return `<section class="survey-section ${kind === 'equipment' ? 'survey-equipment' : ''}">
    ${heading}
    <div class="survey-card">
      ${hasFieldRows ? details(rows) : `<table class="report-table">
        <thead><tr>${section.columns.map(column => `<th scope="col">${escapeHtml(column.label)}</th>`).join('')}</tr></thead>
        <tbody>${rows.map(row => `<tr>${section.columns.map(column => `<td>${escapeHtml(row[column.key])}</td>`).join('')}</tr>`).join('')}</tbody>
      </table>`}
    </div>
  </section>`;
};

export const printableSurveyReportHtml = ({ title, companyName, preparedBy, summarySections, photos, generatedAt = new Date() }) => {
  const sections = [];
  for (let index = 0; index < summarySections.length; index += 1) {
    const section = summarySections[index];
    const kind = sectionKind(section);
    const next = summarySections[index + 1];
    if (kind === 'equipment' && next && sectionKind(next) === kind && section.rows.length <= 12 && next.rows.length <= 12) {
      sections.push(`<div class="survey-pair">${renderSection(section, kind)}${renderSection(next, kind)}</div>`);
      index += 1;
    } else {
      sections.push(renderSection(section, kind));
    }
  }

  return `<!doctype html>
  <html lang="en">
    <head>
      <meta charset="utf-8">
      <title>${escapeHtml(title)}</title>
      <style>
        ${customerPrintStyles}
        ${customerPhotoStyles}
        body { margin: 22px auto; max-width: 8in; padding: 0 16px; }
        .survey-hero .document-meta { white-space: normal; }
        .survey-section { min-width: 0; margin: 0 0 12pt; overflow-wrap: anywhere; }
        .survey-section h2 { display: flex; align-items: center; gap: 6pt; margin: 0 0 5pt; font-size: 14pt; }
        .survey-icon { width: 15pt; height: 15pt; flex: none; vertical-align: text-bottom; color: #3c78b4; }
        .survey-pair {
          display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10pt;
          break-inside: avoid;
        }
        .survey-card, .survey-visit, .survey-follow-up { background: #f5f9fc; border: 1px solid #d0dee7; border-radius: 8pt; }
        .survey-card { padding: 6pt 9pt; }
        .survey-details { margin: 0; font-size: 9.5pt; }
        .survey-details:empty { display: none; }
        .survey-details > div {
          display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 3fr); gap: 6pt;
          padding: 2.3pt 0; border-bottom: 1px solid #d0dee7; break-inside: avoid;
        }
        .survey-details > div:last-child { border-bottom: 0; }
        .survey-details dt { color: #4f6575; }
        .survey-details dd { margin: 0; color: #1e394e; font-weight: 600; white-space: pre-wrap; }
        .survey-details dd .survey-icon { margin-right: 4px; }
        .survey-visit { padding: 8pt 9pt; }
        .survey-visit-top { display: flex; align-items: stretch; }
        .survey-visit-top > .survey-details { flex: 1 1 55%; min-width: 0; padding-right: 10pt; }
        .survey-visit-top > .survey-details > div { grid-template-columns: minmax(48pt, 16%) minmax(0, 1fr); border: 0; }
        .survey-visit-stat {
          flex: 0 1 22%; min-width: 0; border-left: 1px solid #d0dee7;
          padding: 3pt 8pt 3pt 10pt; color: #1e394e;
        }
        .survey-visit-stat > span, .survey-metrics > div > span {
          display: block; color: #4f6575; font-size: 8pt; font-weight: 700;
          text-transform: uppercase; letter-spacing: 0.04em;
        }
        .survey-visit-stat > strong { display: block; margin-top: 5pt; font-size: 11.5pt; }
        .survey-visit-extras { border-top: 1px solid #d0dee7; margin-top: 6pt; padding-top: 3pt; }
        .survey-status {
          display: inline-block; border-radius: 20pt; padding: 2pt 8pt;
          font-size: 8.5pt; font-weight: 650; background: #dceff9; color: #1e394e;
        }
        .survey-recommendation {
          display: grid; grid-template-columns: 31pt minmax(0, 1fr); gap: 9pt;
          background: #edf5fb; border-radius: 8pt; padding: 8pt 10pt; margin-bottom: 5pt;
          break-inside: avoid;
        }
        .survey-recommendation-icon { background: #28649a; color: #fff; border-radius: 7pt; padding: 5pt; height: 31pt; display: grid; place-items: center; }
        .survey-recommendation-icon svg { width: 100%; height: auto; }
        .survey-recommendation h3 { margin: 0; font-size: 11.5pt; white-space: pre-wrap; }
        .survey-recommendation p { margin: 2pt 0 0; color: #4f6575; white-space: pre-wrap; }
        .survey-recommendation dl:not(:empty) { margin-top: 3pt; }
        .survey-metrics { display: flex; gap: 7pt; margin: 0 0 4pt; break-inside: avoid; }
        .survey-metrics > div {
          flex: 1; min-width: 0; border: 1px solid #d0dee7; border-radius: 8pt;
          padding: 7pt 9pt; background: #f5f9fc;
        }
        .survey-metrics > div:first-child { background: #dceff9; }
        .survey-metrics > div:nth-child(2) { background: #edf5fb; }
        .survey-metrics strong {
          display: flex; align-items: center; gap: 4pt; color: #1e394e;
          font-size: 18pt; line-height: 1.2; margin-top: 2pt;
        }
        .survey-metric-value { min-width: 0; }
        .survey-water-details { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9pt; }
        .survey-water-details .survey-details > div, .survey-equipment .survey-details > div {
          display: flex; justify-content: space-between; gap: 6pt;
        }
        .survey-water-details dd, .survey-equipment dd { text-align: right; }
        .survey-equipment { display: flex; flex-direction: column; }
        .survey-equipment h2 {
          background: #1e394e; color: #fff; border-radius: 7pt 7pt 0 0; margin: 0; padding: 5pt 9pt;
        }
        .survey-equipment .survey-icon { color: #dceff9; }
        .survey-equipment .survey-status { margin-left: auto; background: #35546b; color: #fff; }
        .survey-equipment .survey-card { flex: 1; min-height: 65pt; border-radius: 0 0 7pt 7pt; padding-top: 5pt; }
        .survey-equipment .survey-details > div { border: 0; }
        .survey-follow-up {
          display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 12pt;
          align-items: start; padding: 5pt 9pt; break-inside: avoid;
        }
        .survey-follow-up h2 { margin: 2pt 0 0; font-size: 11.5pt; }
        .survey-follow-up .survey-details > div { grid-template-columns: minmax(70pt, 1fr) minmax(0, 2fr); }
        .survey-follow-up .survey-details > div:only-child { display: flex; gap: 8pt; }
        .survey-photo-link {
          display: flex; justify-content: space-between; gap: 8pt; padding: 5pt 0; margin: 4pt 0 0;
          color: #1e394e; text-decoration: none; border-bottom: 1px solid #d0dee7;
        }
        .survey-photo-link span { color: #3c78b4; }
        .report-table { border-collapse: collapse; width: 100%; }
        .report-table :is(th,td) { padding: 4px 6px; border: 1px solid #d0dee7; text-align: left; vertical-align: top; white-space: pre-wrap; }
        @media print { body { max-width: none; margin: 0; padding: 0; } }
      </style>
    </head>
    <body>
      <header class="blue-tile-header blue-tile-feature-header survey-hero">
        ${customerPrintBrand(companyName, 'Reports')}
        <h1>${title === 'Service Agreement Survey Report' ? 'Service Agreement<br />Survey Report' : escapeHtml(title)}</h1>
        <div class="document-meta">
          ${preparedBy ? `<strong>Prepared by</strong> ${escapeHtml(preparedBy)}&nbsp;&nbsp;` : ''}
          <strong>Date</strong> ${escapeHtml(generatedAt.toLocaleDateString('en-US', { dateStyle: 'medium' }))}
        </div>
      </header>
      ${sections.join('')}
      ${photos.length ? `<a href="#site-photos" class="report-photo-summary survey-photo-link">
        <strong>Site Photos</strong><span>${photos.length} ${photos.length === 1 ? 'photo' : 'photos'}</span>
      </a>` : ''}
      ${customerPhotoPages(photos, { companyName, title })}
    </body>
  </html>`;
};
