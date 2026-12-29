import { escapeHtml } from './escapeHtml';

export const customerPrintStyles = `
  @page {
    size: Letter; margin: 0.48in;
    @bottom-right { content: counter(page) " / " counter(pages); color: #4f6575; font: 8pt Arial, sans-serif; }
  }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { color: #151d23; font-family: "Avenir Next", Arial, sans-serif; font-size: 10pt; line-height: 1.45; }
  .blue-tile-header {
    --blue-tile-ripple-center: 42pt;
    position: relative;
    background: #1e394e;
    border: 0;
    border-radius: 12px;
    color: #fff;
    display: block;
    margin: 0 0 18px;
    min-height: 82pt;
    padding: 12pt 90pt 12pt 14pt;
    isolation: isolate;
    overflow: hidden;
    text-align: left;
    break-inside: avoid;
  }
  .blue-tile-header::before {
    content: "";
    position: absolute;
    z-index: -1;
    inset: 0 0 0 auto;
    width: 64%;
    background: repeating-radial-gradient(
      ellipse 142pt 91pt at calc(100% - var(--blue-tile-ripple-center)) 51%,
      transparent 0 12pt, #365970 12.2pt 12.8pt, transparent 13pt 14pt
    );
    mask-image: radial-gradient(ellipse 179pt 111pt at calc(100% - var(--blue-tile-ripple-center)) 51%, #000 53%, transparent);
  }
  .blue-tile-header.blue-tile-feature-header {
    --blue-tile-ripple-center: 70pt;
    min-height: 128pt; padding-right: 112pt;
  }
  .blue-tile-header h1 {
    color: #fff; font-size: 25pt; font-weight: 700; line-height: 1.1;
    margin: 5px 0 8px; text-transform: none; overflow-wrap: anywhere;
  }
  .blue-tile-feature-header h1 { font-size: 32pt; line-height: 1.02; margin: 5pt 0 10pt; }
  .blue-tile-brand {
    font-size: 8pt; font-weight: 700; color: #dceff9; letter-spacing: 0.09em;
    line-height: 1.3; margin: 0; text-transform: uppercase; overflow-wrap: anywhere;
  }
  .blue-tile-mascot {
    position: absolute; top: 12pt; right: 17pt; width: 50pt;
    text-align: center; pointer-events: none;
  }
  .blue-tile-feature-header .blue-tile-mascot { width: 79pt; top: 17pt; right: 30pt; }
  .blue-tile-feature-header .blue-tile-mascot .blue-tile-waves { width: 36pt; height: 14pt; margin-top: 7pt; }
  .blue-tile-duck {
    display: block; width: 100%; aspect-ratio: 1; object-fit: contain;
    background: #e8f4fc; border-radius: 50%;
  }
  .blue-tile-duck[hidden] { display: none; }
  .blue-tile-mascot .blue-tile-waves {
    display: block; color: #81b3dd; width: 28pt; height: 12pt; margin: 3pt auto 0;
  }
  .blue-tile-header :is(.document-meta, .subtitle, .meta) {
    color: #dceff9; font-size: 9pt; text-transform: none; justify-content: flex-start;
  }
  .blue-tile-header .status {
    background: #dceff9; border: 0; color: #1e394e; border-radius: 12px; text-transform: none;
  }
  .blue-tile-invoice-header {
    display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px 24px;
  }
  .blue-tile-invoice-header > div:last-child { text-shadow: 0 1px #1e394e; }
  h2 { color: #1e394e; font-size: 12pt; line-height: 1.25; text-transform: none; break-after: avoid; }
  h3 { color: #1e394e; break-after: avoid; }
  :is(.summary-cell, .detail, .box, .summary-box, .info-card, .contract-box, .note) {
    background: #f5f9fc; border: 1px solid #d0dee7; border-radius: 8px;
  }
  :is(.summary-cell, .detail):nth-child(3n + 1), .totals-row.total {
    background: #dceff9;
  }
  .totals-row.total { border-radius: 6px; padding: 6px 8px; }
  :is(.line-items, .report-table) th, body > section table th {
    background: #1e394e; color: #fff; text-transform: none;
  }
  :is(.line-items, .report-table) :is(th,td) { border-color: #d0dee7; }
  :is(.line-items, .report-table) tbody tr:nth-child(even) { background: #f5f9fc; }
  table { overflow-wrap: anywhere; }
  thead { display: table-header-group; }
  tr { break-inside: avoid; }
  .totals { background: #edf5fb; border-radius: 8px; padding: 8px 14px; break-inside: avoid; }
  .totals-row.total { border-color: #3c78b4; color: #1e394e; }
  .option-header { border-color: #3c78b4; color: #1e394e; }
  .signature-grid, footer { break-inside: avoid; }
  footer { border-top: 1px solid #d0dee7; padding-top: 8px; }
  .report-print-controls { color: #4f6575; margin: 0 0 12px; }
  .report-print-controls button { font: inherit; margin-left: 8px; }
  @media print {
    .report-print-controls { display: none; }
    body { margin: 0; padding: 0; }
    .page { max-width: none; padding: 0; font-size: 9.3pt; line-height: 1.38; }
    section { break-inside: auto; }
    .page section { margin-top: 10px; }
    .page h2 { font-size: 11.3pt; }
    .blue-tile-header { margin-bottom: 15px; }
    .signature-grid { margin-top: 17px; row-gap: 11px; }
    .print-acceptance { break-inside: avoid; }
    footer { margin-top: 13px; }
  }
`;

export const customerPrintWaves = `<svg aria-hidden="true" class="blue-tile-waves" viewBox="0 0 36 14"
  fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round">
  <path d="M1 4c4-3 7-3 11 0s8 3 12 0 7-3 11 0M1 10c4-3 7-3 11 0s8 3 12 0 7-3 11 0"/>
</svg>`;

export const customerPrintBrand = (companyName, label, imageUrl = `${process.env.PUBLIC_URL || ''}/duck192.png`) => `
  <p class="blue-tile-brand">${escapeHtml(companyName || 'Drip Drop')}${label ? ` / ${escapeHtml(label)}` : ''}</p>
  <span class="blue-tile-mascot" aria-hidden="true">
    <img class="blue-tile-duck" src="${escapeHtml(imageUrl)}" alt="" />
    ${customerPrintWaves}
  </span>
`;

export const customerPhotoStyles = `
  .report-photo-summary { margin: 16px 0 0; color: #3c78b4; }
  .report-photo-sheet { margin: 26px 0 0; }
  .report-photo-masthead {
    background: #1e394e; border-radius: 8px; color: #fff;
    margin-bottom: 10px; padding: 8px 12px; overflow-wrap: anywhere;
  }
  .report-photo-masthead span { display: block; color: #dceff9; font-size: 8pt; font-weight: 700; }
  .report-photo-masthead strong { font-size: 12pt; }
  .report-photo-heading {
    display: flex; align-items: baseline; justify-content: space-between; gap: 12px;
    border-bottom: 1px solid #d0dee7; margin-bottom: 12px; padding-bottom: 6px;
  }
  .report-photo-heading h2 { margin: 0; }
  .report-photo-reference { color: #4f6575; font-size: 9pt; text-align: right; overflow-wrap: anywhere; }
  .report-photo-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
  .report-photo-card {
    break-inside: avoid; display: flex; flex-direction: column; min-width: 0;
    margin: 0; border: 1px solid #d0dee7; border-radius: 9px; overflow: hidden;
  }
  .report-photo-media {
    display: grid; place-items: center; width: 100%; height: 2.8in; background: #f5f9fc;
  }
  .report-photo-media img { display: block; width: 100%; height: 100%; object-fit: contain; }
  .report-photo-missing { display: none; color: #4f6575; padding: 10px; text-align: center; }
  .report-photo-media[data-unavailable] img { display: none; }
  .report-photo-media[data-unavailable] .report-photo-missing { display: block; }
  .report-photo-card figcaption {
    display: flex; align-items: baseline; gap: 8px; min-width: 0;
    border-top: 1px solid #d0dee7; color: #1e394e; font-size: 10pt; font-weight: 600;
    padding: 8px 10px; overflow-wrap: anywhere;
  }
  .report-photo-number {
    flex: none; background: #dceff9; color: #1e394e; border-radius: 12px;
    font-size: 8pt; padding: 2px 7px;
  }
  .report-photo-note { padding: 2px 10px 8px; margin: 0; overflow-wrap: anywhere; }
  @media print {
    .report-photo-sheet { break-before: page; margin: 0; }
  }
`;

export const customerPhotoPages = (photos, { companyName, title }) => {
  const entries = photos.filter(photo => photo?.url);
  const pageSize = 4;
  const sheets = [];
  for (let offset = 0; offset < entries.length; offset += pageSize) {
    const batch = entries.slice(offset, offset + pageSize);
    const first = offset + 1;
    const last = offset + batch.length;
    const range = first === last ? `Photo ${first}` : `Photos ${first}-${last}`;
    sheets.push(`
      <section class="report-photo-sheet"${offset === 0 ? ' id="site-photos"' : ''}>
        <div class="report-photo-masthead">
          <span>${escapeHtml(companyName || 'Drip Drop')}</span>
          <strong>${escapeHtml(title)}</strong>
        </div>
        <div class="report-photo-heading">
          <h2>Site Photos</h2>
          <div class="report-photo-reference"><strong>${range} of ${entries.length}</strong></div>
        </div>
        <div class="report-photo-grid">
          ${batch.map(({ url, caption }, index) => {
            const number = first + index;
            const label = caption || `Site Photo ${number}`;
            const isImage = /^https?:\/\//i.test(url);
            return `<figure class="report-photo-card">
              ${isImage ? `<div class="report-photo-media">
                <img src="${escapeHtml(url)}" alt="${escapeHtml(label)}" referrerpolicy="no-referrer" />
                <span class="report-photo-missing">Photo unavailable</span>
              </div>` : ""}
              <figcaption><span class="report-photo-number">${String(number).padStart(2, '0')}</span>${escapeHtml(label)}</figcaption>
              ${isImage ? "" : `<p class="report-photo-note">${escapeHtml(url)}</p>`}
            </figure>`;
          }).join('')}
        </div>
      </section>
    `);
  }
  return sheets.join('');
};

export const openCustomerPrint = (html) => {
  const preview = window.open('', '_blank');
  if (!preview) return false;
  preview.opener = null;
  preview.document.open();
  preview.document.write(html);
  preview.document.close();
  preview.focus();
  const controls = preview.document.createElement('div');
  controls.className = 'report-print-controls';
  const status = preview.document.createElement('span');
  status.setAttribute('role', 'status');
  status.textContent = 'Preparing your document…';
  const printButton = preview.document.createElement('button');
  printButton.type = 'button';
  printButton.textContent = 'Print / Save PDF';
  let requestedPrint = false;
  printButton.addEventListener('click', () => {
    requestedPrint = true;
    preview.print();
  });
  controls.append(status, printButton);
  preview.document.body.prepend(controls);

  Promise.allSettled(Array.from(preview.document.images, async (img) => {
    try {
      await img.decode?.();
    } catch {
      if (img.classList.contains('blue-tile-duck')) img.hidden = true;
      img.closest('.report-photo-media')?.setAttribute('data-unavailable', '');
    }
  })).then(() => {
    if (preview.closed) return;
    status.textContent = 'Ready to print.';
    if (!requestedPrint) preview.print();
  });
  return true;
};
