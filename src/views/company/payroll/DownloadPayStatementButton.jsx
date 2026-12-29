import React, { useState } from 'react';
import { IoDownloadOutline } from 'react-icons/io5';
import { workspaceButtonClass } from '../../../components/workspace/workspaceStyles';

export default function DownloadPayStatementButton({ getStatement, disabled }) {
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState('');

  const download = async () => {
    setDownloading(true);
    setError('');
    try {
      const statement = getStatement();
      const { createPayStatementPdf, payStatementPdfFilename } = await import('../../../utils/payroll/payStatementPdf');
      const pdf = await createPayStatementPdf(statement);
      pdf.save(payStatementPdfFilename(statement));
    } catch {
      setError('Could not download the statement. Try again.');
    } finally {
      setDownloading(false);
    }
  };

  return <div className="grid justify-items-start gap-1">
    <button type="button" disabled={disabled || downloading} aria-busy={downloading}
      className={workspaceButtonClass()} onClick={download}>
      <IoDownloadOutline aria-hidden="true" />
      {downloading ? 'Preparing PDF…' : 'Download PDF'}
    </button>
    {error && <p role="alert" className="profile-error">{error}</p>}
  </div>;
}
