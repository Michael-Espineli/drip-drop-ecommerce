import React from 'react';
import { printableReportHtml } from '../../utils/reports/reportExport';

export function printSurveyReport(report) {
  const preview = window.open('', '_blank');
  if (!preview) return false;

  preview.opener = null;
  preview.document.open();
  preview.document.write(printableReportHtml(report));
  preview.document.close();
  preview.focus();
  const images = Array.from(preview.document.images);
  const loaded = Promise.allSettled(images.map(image => image.decode?.()));
  let fallback;
  Promise.race([loaded, new Promise(resolve => { fallback = setTimeout(resolve, 4000); })]).then(() => {
    clearTimeout(fallback);
    if (!preview.closed) preview.print();
  });
  return true;
}

export default function SurveyReport({ report }) {
  return (
    <article className="border border-slate-200 bg-white p-4 text-[#151d23] shadow-sm sm:p-8">
      <header>
        <p className="text-xs uppercase tracking-wide">{report.companyName || 'Drip Drop'} / Reports</p>
        <h1 className="mb-3 mt-2 border-b border-[#3c78b4] pb-2 text-3xl font-medium text-[#1e394e] sm:text-4xl">
          {report.title}
        </h1>
        {report.preparedBy && <p className="text-sm"><strong>Prepared by</strong> {report.preparedBy}</p>}
      </header>
      {report.summarySections.map(({ title, columns, rows }, index) => (
        <section className="mt-5" key={`${title}-${index}`}>
          <h2 className="mb-1 text-lg font-semibold text-[#1e394e]">{title}</h2>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead className="bg-[#1e394e] text-white">
                <tr>
                  {columns.map(column => (
                    <th key={column.key} scope="col" className="border border-[#8999a4] px-2 py-1.5">{column.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, rowIndex) => (
                  <tr key={rowIndex}>
                    {columns.map(column => (
                      <td key={column.key} className={`whitespace-pre-wrap break-words border border-[#8999a4] px-2 py-1.5 align-top ${column.align === 'right' ? 'text-right' : ''}`}>
                        {row[column.key]}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}
      {report.photos.length > 0 && (
        <section className="mt-5">
          <h2 className="mb-1 text-lg font-semibold text-[#1e394e]">Site Photos</h2>
          <div className="grid grid-cols-2 gap-3">
            {report.photos.map(photo => (
              <figure key={photo.url} className="border border-[#8999a4]">
                <a href={photo.url} target="_blank" rel="noreferrer">
                  <img src={photo.url} alt={photo.caption} className="h-40 w-full bg-slate-50 object-contain" loading="lazy" referrerPolicy="no-referrer" />
                </a>
                <figcaption className="px-2 py-1.5 text-sm">{photo.caption}</figcaption>
              </figure>
            ))}
          </div>
        </section>
      )}
    </article>
  );
}
