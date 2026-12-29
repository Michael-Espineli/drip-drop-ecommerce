import React from "react";
import { format } from "date-fns";
import { escapeHtml } from "../escapeHtml";
import { dateFromValue, formatDecimal } from "./reportEngine";
const safeFilePart = (value) =>
  String(value || "report")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 90) || "report";

const reportModeLabel = (mode) => (mode === "detail" ? "Detail" : "Summary");

const reportExportTitle = (reportData) =>
  [
    reportData?.title || "Report",
    reportData?.mode ? reportModeLabel(reportData.mode) : "",
  ].filter(Boolean).join(" - ");

const reportFileName = (reportData, extension) => {
  const fileParts = [
    safeFilePart(reportData?.title),
    reportData?.mode ? safeFilePart(reportModeLabel(reportData.mode)) : "",
    format(new Date(), "yyyy-MM-dd_HH-mm"),
  ].filter(Boolean);
  return `${fileParts.join("_")}.${extension}`;
};

const displayColumnValue = (column, row) => {
  const value = column.render ? column.render(row) : row[column.key];
  if (React.isValidElement(value)) return "";
  if (value === null || value === undefined) return "";
  return String(value);
};

const reportRowsForExport = (reportData) => {
  if (!reportData) return [];

  return (reportData.groups || []).flatMap((group) => {
    const dataRows = (group.rows || []).map((row) => {
      const exportRow = { Group: group.name };
      reportData.columns.forEach((column) => {
        exportRow[column.label] = displayColumnValue(column, row);
      });
      return exportRow;
    });

    if (!group.footerRow) return dataRows;

    const footerExportRow = { Group: `${group.name} Total` };
    reportData.columns.forEach((column) => {
      footerExportRow[column.label] = displayColumnValue(column, group.footerRow);
    });
    return [...dataRows, footerExportRow];
  });
};

const reportStatsForExport = (reportData) =>
  (reportData?.stats || []).map((stat) => ({
    Metric: stat.label,
    Value: stat.value,
    Subtitle: stat.subtitle || "",
  }));

const reportSummarySections = (reportData) =>
  Array.isArray(reportData?.summarySections) ? reportData.summarySections : [];

const reportSummarySheetLayout = (reportData) => {
  const rows = [
    [reportData.departmentNumber ? `${reportData.departmentNumber}  ${reportExportTitle(reportData)}` : reportExportTitle(reportData)],
    ...(reportData.companyName ? [["Company", reportData.companyName]] : []),
    ...(reportData.preparedBy ? [["Prepared by", reportData.preparedBy]] : []),
    [reportData.description || ""],
    ...(reportData.warnings || []).map((warning) => ["Review", warning]),
    [],
  ];
  const sectionRows = [];
  const headerRows = [rows.length];
  rows.push(["Metric", "Value", "Subtitle"]);
  rows.push(...reportStatsForExport(reportData).map((stat) => [stat.Metric, stat.Value, stat.Subtitle]));

  reportSummarySections(reportData).forEach((section) => {
    rows.push([], [section.title || "Summary"]);
    sectionRows.push(rows.length - 1);
    headerRows.push(rows.length);
    rows.push((section.columns || []).map((column) => column.label));
    (section.rows || []).forEach((row) => {
      rows.push((section.columns || []).map((column) => displayColumnValue(column, row)));
    });
  });

  return { rows, sectionRows, headerRows };
};

const reportSummarySheetRows = reportData => reportSummarySheetLayout(reportData).rows;

const csvCell = (value) => {
  const raw = String(value ?? "");
  const text = /^[=+@-]/.test(raw.trimStart()) ? `'${raw}` : raw;
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

const printableRow = (columns, row) => `
  <tr${row.statementRole ? ` data-statement-role="${escapeHtml(row.statementRole)}"` : ""}>
    ${columns.map((column) => `<td${column.align === "right" ? ' class="numeric"' : ""}>${escapeHtml(displayColumnValue(column, row))}</td>`).join("")}
  </tr>
`;

const printableAverageLineChartSvg = (item = {}, chartRange = {}) => {
  const points = Array.isArray(item.chartPoints) ? item.chartPoints : [];
  if (!points.length) return `<div class="empty-chart">No chart data</div>`;

  const width = 640;
  const height = 240;
  const margin = { top: 18, right: 18, bottom: 34, left: 48 };
  const plotWidth = width - margin.left - margin.right;
  const plotHeight = height - margin.top - margin.bottom;
  const values = points.map((point) => point.average).filter(Number.isFinite);
  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const padding = rawMin === rawMax ? Math.max(Math.abs(rawMax) * 0.1, 1) : (rawMax - rawMin) * 0.12;
  const yMin = rawMin - padding;
  const yMax = rawMax + padding;
  const yRange = yMax - yMin || 1;
  const start = dateFromValue(chartRange.start) || dateFromValue(points[0]?.date);
  const end = dateFromValue(chartRange.end) || dateFromValue(points[points.length - 1]?.date);
  const startTime = start?.getTime() || 0;
  const endTime = end?.getTime() || startTime;
  const timeRange = endTime - startTime;
  const lineColor = item.type === "Dosage" ? "#0f766e" : "#2563eb";
  const xForPoint = (point, index) => {
    if (timeRange <= 0) {
      return points.length === 1
        ? margin.left + plotWidth / 2
        : margin.left + (index / (points.length - 1)) * plotWidth;
    }

    const pointDate = dateFromValue(point.date);
    const ratio = pointDate ? (pointDate.getTime() - startTime) / timeRange : index / Math.max(points.length - 1, 1);
    return margin.left + Math.min(Math.max(ratio, 0), 1) * plotWidth;
  };
  const yForValue = (value) => margin.top + (1 - ((value - yMin) / yRange)) * plotHeight;
  const ticks = Array.from({ length: 4 }, (_, index) => yMin + (yRange / 3) * index).reverse();
  const linePath = points
    .map((point, index) => `${index === 0 ? "M" : "L"} ${xForPoint(point, index)} ${yForValue(point.average)}`)
    .join(" ");
  const xLabels = [
    start ? format(start, "M/d") : points[0]?.dateLabel,
    end ? format(end, "M/d") : points[points.length - 1]?.dateLabel,
  ].filter(Boolean);

  const tickHtml = ticks.map((tick) => {
    const y = yForValue(tick);
    return `
      <g>
        <line x1="${margin.left}" x2="${width - margin.right}" y1="${y}" y2="${y}" stroke="#e2e8f0" stroke-width="1" />
        <text x="${margin.left - 8}" y="${y + 4}" text-anchor="end" font-size="11" fill="#64748b">${escapeHtml(formatDecimal(tick))}</text>
      </g>
    `;
  }).join("");
  const pointHtml = points.map((point, index) => {
    const x = xForPoint(point, index);
    const y = yForValue(point.average);
    return `<circle cx="${x}" cy="${y}" r="4.5" fill="#ffffff" stroke="${lineColor}" stroke-width="2.5" />`;
  }).join("");
  const labelHtml = xLabels.map((label, index) => `
    <text
      x="${index === 0 ? margin.left : width - margin.right}"
      y="${height - 10}"
      text-anchor="${index === 0 ? "start" : "end"}"
      font-size="11"
      fill="#64748b"
    >${escapeHtml(label)}</text>
  `).join("");

  return `
    <svg viewBox="0 0 ${width} ${height}" class="print-chart-svg" role="img" aria-label="${escapeHtml(item.name || "Average chart")}">
      <rect x="0" y="0" width="${width}" height="${height}" rx="8" fill="#f8fafc" />
      ${tickHtml}
      <line x1="${margin.left}" x2="${margin.left}" y1="${margin.top}" y2="${height - margin.bottom}" stroke="#cbd5e1" />
      <line x1="${margin.left}" x2="${width - margin.right}" y1="${height - margin.bottom}" y2="${height - margin.bottom}" stroke="#cbd5e1" />
      ${points.length > 1 ? `<path d="${linePath}" fill="none" stroke="${lineColor}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />` : ""}
      ${pointHtml}
      ${labelHtml}
    </svg>
  `;
};

const printableReportHtml = (reportData, { renderHeader, renderPhotos, styles = "" } = {}) => {
  const exportTitle = reportExportTitle(reportData);
  const title = [reportData.departmentNumber, reportData.title || "Report"].filter(Boolean).join("  ");
  const period = reportData.periodLabel || reportData.stats?.find((stat) => stat.label === "Date Range")?.value;
  const generatedAt = dateFromValue(reportData.generatedAt) || new Date();
  const metadata = [
    period && ["Reporting period", period],
    reportData.preparedBy && ["Prepared by", reportData.preparedBy],
    ["Date", format(generatedAt, "MM/dd/yyyy")],
  ].filter(Boolean);
  const statsHtml = reportStatsForExport(reportData).filter((stat) => stat.Metric !== "Date Range")
    .map((stat) => `
      <div class="stat">
        <span>${escapeHtml(stat.Metric)}</span>
        <strong>${escapeHtml(stat.Value)}</strong>
        ${stat.Subtitle ? `<small>${escapeHtml(stat.Subtitle)}</small>` : ""}
      </div>
    `)
    .join("");

  const summarySectionsHtml = reportSummarySections(reportData)
    .map((section) => {
      const columns = section.columns || [];
      const isDepartmentTable = reportData.departmentNumber && columns[0]?.key === "metric";
      const firstWidth = columns.length === 2 ? 28 : columns.length === 3 ? 52 : 44;
      const columnWidth = (index) => index ? (100 - firstWidth) / (columns.length - 1) : firstWidth;
      return `
      <section class="summary-section">
        <h2>${escapeHtml(section.title || "Summary")}</h2>
        <table${isDepartmentTable ? ' class="department-table"' : ""}>
          <thead>
            <tr>${columns.map((column, index) => `<th scope="col"${isDepartmentTable ? ` width="${columnWidth(index)}%"` : ""}
              ${column.align === "right" ? ' class="numeric"' : ""}${isDepartmentTable && !column.label.includes(" ") ? ' nowrap' : ""}>${escapeHtml(column.label)}</th>`).join("")}</tr>
          </thead>
          <tbody>
            ${(section.rows || []).map((row) => printableRow(columns, row)).join("") || `<tr><td colspan="${section.columns?.length || 1}">No summary rows.</td></tr>`}
          </tbody>
        </table>
      </section>`;
    })
    .join("");

  const chartSectionsHtml = (reportData.chartSections || [])
    .map((section) => {
      const items = (section.items || []).filter((item) => item.chartPoints?.length);
      if (!items.length) return "";

      return `
        <section class="chart-section">
          <h2>${escapeHtml(section.title || "Charts")}</h2>
          <div class="chart-grid">
            ${items.map((item) => `
              <article class="chart-card">
                <h3>${escapeHtml(item.name || "Chart")}</h3>
                <p>Avg ${escapeHtml(formatDecimal(item.average))}${item.unit ? ` ${escapeHtml(item.unit)}` : ""} | Low ${escapeHtml(formatDecimal(item.low))} | High ${escapeHtml(formatDecimal(item.high))}</p>
                ${printableAverageLineChartSvg(item, reportData.chartRange || {})}
              </article>
            `).join("")}
          </div>
        </section>
      `;
    })
    .join("");

  const groupsHtml = (reportData.groups || [])
    .map((group) => {
      const tableRows = (group.rows || []).map((row) => printableRow(reportData.columns, row)).join("");
      const footerRow = group.footerRow ? `
        <tr class="footer">
          ${reportData.columns.map((column) => `<td>${escapeHtml(displayColumnValue(column, group.footerRow))}</td>`).join("")}
        </tr>
      ` : "";

      return `
        <section>
          <h2>${escapeHtml(group.name)}</h2>
          <table>
            <thead>
              <tr>${reportData.columns.map((column) => `<th scope="col"${column.align === "right" ? ' class="numeric"' : ""}>${escapeHtml(column.label)}</th>`).join("")}</tr>
            </thead>
            <tbody>
              ${tableRows || `<tr><td colspan="${reportData.columns.length}">No rows in this group.</td></tr>`}
              ${footerRow}
            </tbody>
          </table>
        </section>
      `;
    })
    .join("");

  const photos = (reportData.photos || []).filter((photo) => /^https?:\/\//i.test(photo.url));
  const defaultPhotosHtml = photos.length && !renderPhotos ? `
    <section>
      <h2>Site Photos</h2>
      <div class="report-photos">${photos.map(({ url, caption }) => `
        <figure><img src="${escapeHtml(url)}" alt="${escapeHtml(caption)}" referrerpolicy="no-referrer" />
        <figcaption>${escapeHtml(caption)}</figcaption></figure>`).join("")}</div>
    </section>` : "";

  const company = reportData.companyName || "Drip Drop";
  const label = reportData.departmentNumber ? "End-of-month" : "Reports";
  const displayTitle = reportData.departmentNumber ? title : exportTitle;
  const defaultHeader = `
    <header>
      <div class="masthead">${escapeHtml(company)} / ${label}</div>
      <h1>${escapeHtml(displayTitle)}</h1>
      <p class="metadata">${metadata.map(([key, value]) =>
        `<span class="metadata-item"><strong>${escapeHtml(key)}</strong> ${escapeHtml(value)}</span>`).join(" &ensp; ")}</p>
    </header>`;

  return `
    <!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8">
        <title>${escapeHtml(exportTitle)}</title>
        <style>
          @page { size: letter; margin: 0.65in; }
          * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
          body { color: #151d23; font-family: "Maven Pro", "Avenir Next", Arial, sans-serif; font-size: 11pt; margin: 28px; }
          header { break-inside: avoid; }
          .masthead { font-size: 10pt; text-transform: uppercase; }
          h1 { color: #1e394e; border-bottom: 1px solid #3c78b4; font-size: 29pt; font-weight: 500; margin: 7pt 0 11pt; padding-bottom: 5pt; white-space: pre-wrap; }
          .metadata { font-size: 9pt; margin: 0 0 12pt; }
          .metadata-item { display: inline-block; margin: 0 14pt 3pt 0; }
          .metadata-item strong { margin-right: 4pt; }
          .stats { display: grid; gap: 5pt 12pt; grid-template-columns: repeat(3, minmax(0, 1fr)); margin-bottom: 11pt; }
          .stat { border-top: 1px solid #b9c8d2; padding: 4pt 0; }
          .stat span { color: #405563; display: block; font-size: 8pt; font-weight: 700; }
          .stat strong { display: block; font-size: 12pt; margin-top: 2pt; }
          .stat small { color: #64748b; display: block; margin-top: 2px; }
          .summary-section { margin-bottom: 20px; }
          .chart-section { margin-bottom: 20px; }
          .chart-grid { display: grid; gap: 12px; grid-template-columns: repeat(2, minmax(0, 1fr)); }
          .chart-card { border: 1px solid #cbd5e1; border-radius: 6px; padding: 10px; break-inside: avoid; }
          .chart-card h3 { font-size: 13px; margin: 0; }
          .chart-card p { color: #64748b; font-size: 10px; margin: 3px 0 8px; }
          .print-chart-svg { display: block; width: 100%; }
          .empty-chart { border: 1px dashed #cbd5e1; border-radius: 6px; color: #64748b; font-size: 11px; padding: 24px; text-align: center; }
          section { margin-top: 11pt; }
          h2 { color: #1e394e; font-size: 14pt; margin: 0 0 4pt; break-after: avoid; }
          table { border-collapse: collapse; font-size: 9pt; width: 100%; }
          .department-table { table-layout: fixed; }
          thead { display: table-header-group; break-after: avoid; }
          tr { break-inside: avoid; }
          th { background: #1e394e; color: #fff; text-align: left; }
          th, td { border: 0.5pt solid #8999a4; padding: 3pt 5pt; vertical-align: top; overflow-wrap: anywhere; }
          th { overflow-wrap: normal; }
          .numeric { text-align: right; font-variant-numeric: tabular-nums; }
          [data-statement-role="section"] td { background: #dceff9; font-weight: 700; }
          [data-statement-role="line"] td:first-child { padding-left: 12pt; }
          [data-statement-role="line"]:nth-child(even) td { background: #f5f8fa; }
          [data-statement-role="subtotal"] td { border-top: 1pt solid #405563; font-weight: 700; }
          [data-statement-role="total"] td { background: #e9f4fa; border-block: 1pt solid #405563; font-weight: 700; }
          [data-statement-role] td.numeric { overflow-wrap: normal; }
          .footer td { background: #e8eff3; font-weight: 700; }
          .report-note { color: #405563; font-size: 9pt; margin: 5pt 0; }
          .summary-section td { white-space: pre-wrap; }
          .report-photos { display: grid; gap: 8pt; grid-template-columns: repeat(2, minmax(0, 1fr)); }
          .report-photos figure { margin: 0; break-inside: avoid; border: 0.5pt solid #8999a4; }
          .report-photos img { display: block; width: 100%; height: 124pt; object-fit: contain; }
          .report-photos figcaption { padding: 3pt 5pt; font-size: 9pt; }
          @media print { body { margin: 0; } .chart-grid { grid-template-columns: 1fr; } }
          ${styles}
        </style>
      </head>
      <body>
        ${renderHeader ? renderHeader({ company, label, title: displayTitle, metadata }) : defaultHeader}
        ${reportData.description ? `<p class="report-note">${escapeHtml(reportData.description)}</p>` : ""}
        ${(reportData.warnings || []).map((warning) => `<p class="report-note">${escapeHtml(warning)}</p>`).join("")}
        ${statsHtml ? `<div class="stats">${statsHtml}</div>` : ""}
        ${summarySectionsHtml}
        ${chartSectionsHtml}
        ${groupsHtml}
        ${renderPhotos ? renderPhotos(photos, { companyName: company, title: displayTitle }) : defaultPhotosHtml}
      </body>
    </html>
  `;
};


export { safeFilePart, reportModeLabel, reportExportTitle, reportFileName, displayColumnValue, reportRowsForExport, reportStatsForExport, reportSummarySections, reportSummarySheetLayout, reportSummarySheetRows, csvCell, escapeHtml, printableAverageLineChartSvg, printableReportHtml };
