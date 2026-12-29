import * as XLSX from 'xlsx';
import { reportRowsForExport, reportSummarySheetLayout } from './reportExport';

const rowStyles = {
  title: { fill: '1E394E', text: 'FFFFFF', size: 14, bold: true },
  header: { fill: '1E394E', text: 'FFFFFF', bold: true },
  section: { fill: 'DCEFF9', text: '1E394E', bold: true },
  total: { fill: 'DCEFF9', text: '1E394E', bold: true },
  band: { fill: 'F5F9FC', text: '1E394E' },
  body: { fill: 'FFFFFF', text: '1E394E' },
};

const fillXml = color => `<fill><patternFill patternType="solid"><fgColor rgb="FF${color}"/><bgColor indexed="64"/></patternFill></fill>`;
const fontXml = ({ text, size = 10, bold }) => `<font>${bold ? '<b/>' : ''}<sz val="${size}"/><color rgb="FF${text}"/><name val="Calibri"/><family val="2"/></font>`;

const appendStyleRecords = (xml, tag, records) => xml.replace(
  new RegExp(`<${tag} count="(\\d+)">([\\s\\S]*?)</${tag}>`),
  (_, count, existing) => `<${tag} count="${Number(count) + records.length}">${existing}${records.join('')}</${tag}>`,
);

const sheetDimensions = (sheet, rows, styleByRow, mergedRows = []) => {
  const columns = [];
  const spanningRows = new Set(mergedRows);
  for (const [rowIndex, row] of rows.entries()) {
    if (spanningRows.has(rowIndex)) continue;
    row.forEach((value, index) => {
      const width = String(value ?? '').split('\n').reduce((max, line) => Math.max(max, line.length), 0);
      columns[index] = Math.min(57, Math.max(columns[index] || 12, width + 3));
    });
  }
  sheet['!cols'] = columns.map(wch => ({ wch }));
  sheet['!rows'] = rows.map((row, index) => {
    if (styleByRow.get(index) === 'title') return { hpt: 24 };
    const lineCount = row.reduce((count, value, col) => {
      const width = Math.max(8, (columns[col] || 12) - 3);
      const lines = String(value ?? '').split('\n').reduce((total, line) => total + Math.max(1, Math.ceil(line.length / width)), 0);
      return Math.max(count, lines);
    }, 1);
    return { hpt: lineCount > 1 ? Math.min(180, lineCount * 14 + 2) : styleByRow.has(index) ? 19 : 14 };
  });
  if (columns.length > 1 && mergedRows.length) {
    sheet['!merges'] = mergedRows.map(row => ({ s: { r: row, c: 0 }, e: { r: row, c: columns.length - 1 } }));
  }
  return sheet;
};

const styleReportArchive = (book, stylesBySheet) => {
  // SheetJS writes the data and package relationships. Add the OOXML presentation
  // styles to that new package, retaining each cell's existing number format.
  const archive = XLSX.CFB.read(new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx' })), { type: 'array' });
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const part = path => {
    const entry = XLSX.CFB.find(archive, path);
    if (!entry) throw new Error('The report workbook package is incomplete.');
    return {
      xml: decoder.decode(entry.content),
      write: xml => {
        entry.content = encoder.encode(xml);
        entry.size = entry.content.length;
      },
    };
  };

  const stylesPart = part('/xl/styles.xml');
  const fontStart = Number(stylesPart.xml.match(/<fonts count="(\d+)">/)?.[1]);
  const fillStart = Number(stylesPart.xml.match(/<fills count="(\d+)">/)?.[1]);
  const cellFormats = stylesPart.xml.match(/<cellXfs count="(\d+)">([\s\S]*?)<\/cellXfs>/);
  if (!cellFormats || !Number.isFinite(fontStart) || !Number.isFinite(fillStart)) {
    throw new Error('The report workbook style definitions are incomplete.');
  }
  const baseFormats = [...cellFormats[2].matchAll(/<xf\b[^>]*numFmtId="(\d+)"/g)].map(match => match[1]);
  const baseCount = Number(cellFormats[1]);
  const newFormats = [];
  const styleIds = new Map();
  const keys = Object.keys(rowStyles);

  stylesBySheet.forEach((styles, index) => {
    const sheet = part(`/xl/worksheets/sheet${index + 1}.xml`);
    sheet.write(sheet.xml.replace(/<c\b([^>]*\br="[A-Z]+(\d+)"[^>]*)(\/?)>/g, (_, attrs, row, closing) => {
      const rowIndex = Number(row) - 1;
      const role = styles.get(rowIndex) || (rowIndex % 2 ? 'body' : 'band');
      const baseId = Number(attrs.match(/\bs="(\d+)"/)?.[1] || 0);
      const number = baseFormats[baseId] || '0';
      const id = `${role}:${number}`;
      if (!styleIds.has(id)) {
        const offset = keys.indexOf(role);
        styleIds.set(id, baseCount + newFormats.length);
        newFormats.push(`<xf numFmtId="${number}" fontId="${fontStart + offset}" fillId="${fillStart + offset}" borderId="0" xfId="0"
          applyFont="1" applyFill="1" applyAlignment="1"${number === '0' ? '' : ' applyNumberFormat="1"'}>
          <alignment vertical="center" wrapText="1"/></xf>`);
      }
      const updated = attrs.replace(/\s+s="\d+"/, '').replace(/\/$/, '');
      return `<c${updated} s="${styleIds.get(id)}"${closing || (attrs.endsWith('/') ? '/' : '')}>`;
    }));
  });

  let stylesXml = appendStyleRecords(stylesPart.xml, 'fonts', keys.map(key => fontXml(rowStyles[key])));
  stylesXml = appendStyleRecords(stylesXml, 'fills', keys.map(key => fillXml(rowStyles[key].fill)));
  stylesPart.write(appendStyleRecords(stylesXml, 'cellXfs', newFormats));
  return new Uint8Array(XLSX.CFB.write(archive, { fileType: 'zip', type: 'array', compression: true }));
};

export const webReportWorkbook = (reportData) => {
  const book = XLSX.utils.book_new();
  const summary = reportSummarySheetLayout(reportData);
  const summaryStyles = new Map([
    [0, 'title'],
    ...summary.headerRows.map(index => [index, 'header']),
    ...summary.sectionRows.map(index => [index, 'section']),
  ]);
  const summarySheet = sheetDimensions(XLSX.utils.aoa_to_sheet(summary.rows), summary.rows, summaryStyles, [0, ...summary.sectionRows]);
  XLSX.utils.book_append_sheet(book, summarySheet, 'Summary');
  const sheetStyles = [summaryStyles];

  if (reportData.columns.length) {
    const records = reportRowsForExport(reportData);
    const dataSheet = XLSX.utils.json_to_sheet(records.length ? records : [{ Message: 'No rows in this report.' }]);
    const dataRows = XLSX.utils.sheet_to_json(dataSheet, { header: 1, blankrows: true });
    const styles = new Map([[0, 'header']]);
    let rowIndex = 0;
    for (const group of reportData.groups || []) {
      rowIndex += (group.rows || []).length;
      if (group.footerRow) styles.set(++rowIndex, 'total');
    }
    XLSX.utils.book_append_sheet(book, sheetDimensions(dataSheet, dataRows, styles), 'Report Data');
    sheetStyles.push(styles);
  }
  return styleReportArchive(book, sheetStyles);
};
