import React, { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { httpsCallable } from 'firebase/functions';
import { ArrowLeftIcon, ExclamationTriangleIcon, PrinterIcon } from '@heroicons/react/24/outline';
import toast from 'react-hot-toast';
import { functions } from '../../utils/config';
import { userFacingErrorMessage } from '../../utils/permissionErrors';
import SurveyReport, { printSurveyReport } from '../../components/fieldSurvey/SurveyReport';
import { surveyReportData } from '../../components/fieldSurvey/surveyReportData';

const PublicServiceAgreementInspectionReport = () => {
  const { agreementId } = useParams();
  const location = useLocation();
  const queryParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const emailParam = queryParams.get('email') || '';
  const accessToken = queryParams.get('accessToken') || queryParams.get('reviewToken') || '';
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!agreementId) {
      setError('Missing service agreement id.');
      setLoading(false);
      return undefined;
    }

    if (!accessToken) {
      setError('This private report link is missing its email access token.');
      setLoading(false);
      return undefined;
    }

    let isActive = true;

    const loadReport = async () => {
      setLoading(true);
      setError('');

      try {
        const getReport = httpsCallable(functions, 'getPublicServiceAgreementInspectionReport');
        const result = await getReport({
          agreementId,
          email: emailParam,
          accessToken,
        });

        if (!isActive) return;
        setReport(result.data?.report || null);
        if (!result.data?.report) setError('Inspection report not found.');
      } catch (loadError) {
        console.error('Unable to load public inspection report', loadError);
        if (isActive) {
          setReport(null);
          setError(userFacingErrorMessage(loadError, loadError.message || 'Unable to verify this inspection report link.'));
        }
      } finally {
        if (isActive) setLoading(false);
      }
    };

    loadReport();

    return () => {
      isActive = false;
    };
  }, [accessToken, agreementId, emailParam]);

  const document = useMemo(() => report && surveyReportData(report), [report]);
  const backPath = `/customer/service-agreements/${agreementId}${location.search || ''}`;

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 p-6">
        <div className="mx-auto max-w-3xl rounded-lg border border-slate-200 bg-white p-8 text-center text-sm text-slate-500 shadow-sm">
          Loading inspection report...
        </div>
      </div>
    );
  }

  if (error || !report) {
    return (
      <div className="min-h-screen bg-slate-50 p-6">
        <div className="mx-auto max-w-xl rounded-lg border border-amber-200 bg-amber-50 p-8 text-center shadow-sm">
          <ExclamationTriangleIcon className="mx-auto h-10 w-10 text-amber-500" />
          <h1 className="mt-3 text-xl font-bold text-amber-950">We could not verify this inspection report</h1>
          <p className="mt-2 text-sm text-amber-800">{error}</p>
          <Link
            to={backPath}
            className="mt-5 inline-flex justify-center rounded-md bg-amber-600 px-4 py-2 text-sm font-bold text-white hover:bg-amber-700"
          >
            Back to Agreement
          </Link>
        </div>
      </div>
    );
  }

  return (
    <main className="min-h-screen bg-slate-50 p-4 sm:p-6">
      <div className="mx-auto max-w-4xl">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <Link to={backPath} className="inline-flex items-center gap-2 text-sm font-semibold text-blue-700">
            <ArrowLeftIcon className="h-4 w-4" />
            Back to Service Agreement
          </Link>
          <button
            type="button"
            className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-800"
            onClick={() => { if (!printSurveyReport(document)) toast.error('Allow popups to print the survey report.'); }}
          >
            <PrinterIcon className="h-4 w-4" />
            Print / Save PDF
          </button>
        </div>
        <SurveyReport report={document} />
      </div>
    </main>
  );
};

export default PublicServiceAgreementInspectionReport;
