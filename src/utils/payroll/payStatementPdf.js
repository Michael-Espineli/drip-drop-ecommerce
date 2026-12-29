import { jsPDF } from 'jspdf';
import { registerNotoSansPdfFonts } from '../pdfFonts';

const navy = '#0e245c';
const ink = '#16243a';
const muted = '#475569';
const border = '#dbe3ed';
const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const money = cents => cents != null && cents !== '' && Number.isSafeInteger(Number(cents))
  ? currency.format(Number(cents) / 100) : 'Unavailable';

// Preserve line breaks from notes while keeping non-printing controls out of the PDF.
// eslint-disable-next-line no-control-regex
const text = value => String(value ?? '').replace(/\r\n?/g, '\n').replace(/\t/g, ' ').replace(/[\u0000-\u0008\u000b-\u001f]/g, '');

export function payStatementPdfFilename({ reference, technicianName, period, preview }) {
  const suffix = (reference || [technicianName, period].filter(Boolean).join(' ')).normalize('NFC')
    .replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/-{2,}/g, '-').replace(/^[.-]+|[.-]+$/g, '').slice(0, 100);
  return `${preview ? 'pay-statement-preview' : 'pay-statement'}${suffix ? `-${suffix}` : ''}.pdf`;
}

export async function createPayStatementPdf(statement) {
  const pdf = new jsPDF({ unit: 'pt', format: 'letter', compress: true, putOnlyUsedFonts: true });
  await registerNotoSansPdfFonts(pdf);
  const documentTitle = statement.preview ? 'Pay statement preview' : 'Pay statement';
  pdf.setProperties({ title: [documentTitle, text(statement.reference)].filter(Boolean).join(' - '), author: 'Drip Drop' });

  const margin = 42;
  const width = pdf.internal.pageSize.getWidth();
  const height = pdf.internal.pageSize.getHeight();
  const right = width - margin;
  const contentWidth = right - margin;
  const bottom = height - 53;
  const descriptionX = margin + 106;
  const descriptionWidth = right - descriptionX - 108;
  let y = margin;
  let writingItems = false;

  const font = (size = 10, bold = false, color = ink) => {
    pdf.setFont('NotoSans', bold ? 'bold' : 'normal');
    pdf.setFontSize(size);
    pdf.setTextColor(color);
  };
  const rule = (at = y) => {
    pdf.setDrawColor(border);
    pdf.line(margin, at, right, at);
  };
  const itemHeadings = () => {
    pdf.setFillColor('#edf2f9');
    pdf.rect(margin, y, contentWidth, 23, 'F');
    font(9, true, navy);
    pdf.text('Date', margin + 8, y + 15);
    pdf.text('Work', descriptionX, y + 15);
    pdf.text('Amount', right - 8, y + 15, { align: 'right' });
    y += 36;
  };
  const ensureSpace = needed => {
    if (y + needed <= bottom) return;
    pdf.addPage();
    y = margin;
    font(10, true, navy);
    pdf.text(pdf.splitTextToSize([documentTitle, text(statement.reference)].filter(Boolean).join(' - '), contentWidth)[0], margin, y);
    rule(y + 9);
    y += 22;
    if (writingItems) itemHeadings();
  };
  const paragraph = (value, { size = 10, bold = false, color = muted, after = 5 } = {}) => {
    font(size, bold, color);
    const lines = pdf.splitTextToSize(text(value), contentWidth);
    for (const line of lines) {
      ensureSpace(size * 1.5);
      font(size, bold, color);
      pdf.text(line, margin, y);
      y += size * 1.5;
    }
    y += after;
  };

  pdf.setFillColor(navy);
  pdf.roundedRect(margin, y, contentWidth, 61, 5, 5, 'F');
  font(9, true, '#dbeafe');
  pdf.text('DRIP DROP', margin + 16, y + 20);
  font(20, true, '#ffffff');
  pdf.text(documentTitle, margin + 16, y + 44);
  y += 84;
  if (statement.reference) paragraph(statement.reference, { size: 16, bold: true, color: ink, after: 4 });
  paragraph(statement.technicianName || 'Technician', { size: 12, bold: true, color: ink, after: 3 });
  if (statement.companyName) paragraph(statement.companyName, { after: 3 });
  paragraph(`Pay period  ${statement.period}`, { after: 3 });
  paragraph(`Status  ${statement.status}`, { after: 14 });

  ensureSpace(86);
  [
    ['Work earnings', statement.subtotalCents],
    ['Statement adjustments', statement.adjustmentCents ?? 0],
    ['Total pay', statement.totalCents],
  ].forEach(([label, amount], index) => {
    const total = index === 2;
    if (total) {
      pdf.setFillColor('#edf2f9');
      pdf.rect(margin, y - 12, contentWidth, 27, 'F');
    } else rule(y + 8);
    font(total ? 12 : 10, total, total ? navy : ink);
    pdf.text(label, margin + 8, y + 4);
    pdf.text(money(amount), right - 8, y + 4, { align: 'right' });
    y += total ? 35 : 23;
  });

  if (statement.paidDate) paragraph(`Recorded paid  ${statement.paidDate}`);
  if (statement.paymentReference) paragraph(`Payment reference  ${statement.paymentReference}`);
  const notes = [['Statement notes', statement.notes], ['Payment notes', statement.paidNotes]];
  for (const [label, note] of notes) {
    if (!note) continue;
    ensureSpace(34);
    paragraph(label, { bold: true, color: ink, after: 2 });
    paragraph(note);
  }
  if (statement.warning) paragraph(statement.warning, { bold: true, color: '#854d0e' });

  y += 10;
  ensureSpace(68);
  paragraph('Statement line items', { size: 12, bold: true, color: navy });
  if (!statement.lines.length) paragraph('No line items are available for this statement.');
  else {
    writingItems = true;
    itemHeadings();
    for (const item of statement.lines) {
      ensureSpace(32);
      font(10, true);
      const titleLines = pdf.splitTextToSize(text(item.title || 'Pay item'), descriptionWidth);
      font(9, false, muted);
      const context = [item.customer, item.status].filter(Boolean).join(' | ');
      const details = [context, item.detail].filter(Boolean).join('\n');
      const detailLines = details ? pdf.splitTextToSize(text(details), descriptionWidth) : [];
      pdf.text(text(item.date || '-'), margin + 8, y);
      font(10, true);
      pdf.text(money(item.amountCents), right - 8, y, { align: 'right' });
      for (const line of titleLines) {
        ensureSpace(15);
        font(10, true);
        pdf.text(line, descriptionX, y);
        y += 15;
      }
      for (const line of detailLines) {
        ensureSpace(13);
        font(9, false, muted);
        pdf.text(line, descriptionX, y);
        y += 13;
      }
      rule(y - 2);
      y += 12;
    }
  }

  const pages = pdf.getNumberOfPages();
  for (let page = 1; page <= pages; page += 1) {
    pdf.setPage(page);
    rule(height - 35);
    font(8, false, muted);
    pdf.text(`Drip Drop | ${documentTitle}`, margin, height - 20);
    pdf.text(`Page ${page} of ${pages}`, right, height - 20, { align: 'right' });
  }
  return pdf;
}
