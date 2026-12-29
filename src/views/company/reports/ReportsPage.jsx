import React, { lazy, Suspense, useContext, useEffect, useState } from "react";
import { ChevronRightIcon } from "@heroicons/react/24/outline";
import { collection, doc, getDoc, getDocs } from "firebase/firestore";
import { Link, useSearchParams } from "react-router-dom";
import WorkspaceHeader from "../../../components/workspace/WorkspaceHeader";
import { Context } from "../../../context/AuthContext";
import useCompanyPermissions from "../../../hooks/useCompanyPermissions";
import { db } from "../../../utils/config";
import { canRunReport, reportCatalog, reportCategories } from "../../../utils/reports/reportCatalog";

const ReportDetail = lazy(() => import("./Reports"));
const reportsPath = "/company/reports";
const backLink = { to: reportsPath, label: "All Reports" };

const savedReportType = (report) => {
  const type = report.controls?.reportType || report.reportType;
  return reportCatalog.find((entry) => entry.value === type)?.value || "readings";
};

const ReportNotice = ({ children, showBackLink }) => (
  <div className="min-h-screen bg-slate-50 px-2 py-4 sm:px-3 lg:px-4">
    <WorkspaceHeader className="mb-3" title="Reports" backLink={showBackLink ? backLink : undefined} />
    <p role="status" className="rounded-lg border border-slate-200 bg-white p-4 text-sm text-slate-600">
      {children}
    </p>
  </div>
);

const ReportLinks = ({ title, reports }) => (
  <section>
    <h2 className="mb-2 text-sm font-semibold text-slate-600">{title}</h2>
    <ul className="divide-y divide-slate-100 overflow-hidden rounded-lg border border-slate-200 bg-white">
      {reports.map(({ label, href }) => (
        <li key={href}>
          <Link
            to={href}
            className="flex items-center justify-between gap-3 px-4 py-3 text-sm font-semibold text-slate-900 hover:bg-slate-50 hover:text-blue-700 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-600"
          >
            <span className="min-w-0 break-words">{label}</span>
            <ChevronRightIcon aria-hidden="true" className="h-4 w-4 shrink-0 text-slate-400" />
          </Link>
        </li>
      ))}
    </ul>
  </section>
);

const ReportList = ({ companyId, can }) => {
  const [search, setSearch] = useState("");
  const [savedReports, setSavedReports] = useState(null);
  const [savedReportsError, setSavedReportsError] = useState(false);

  useEffect(() => {
    if (!companyId) return;
    let active = true;
    const loadSavedReports = async () => {
      try {
        const snapshot = await getDocs(collection(db, "companies", companyId, "customReports"));
        if (active) setSavedReports(snapshot.docs.map((entry) => ({ ...entry.data(), id: entry.id })));
      } catch (error) {
        if (!active) return;
        console.error("Failed to load saved reports:", error);
        setSavedReportsError(true);
      }
    };
    loadSavedReports();
    return () => { active = false; };
  }, [companyId]);

  const term = search.trim().toLowerCase();
  const matches = (...values) => values.some((value) => value?.toLowerCase().includes(term));
  const groups = reportCategories.map((category) => ({
    ...category,
    reports: reportCatalog.filter((report) => report.category === category.value &&
      canRunReport(report.value, can) && matches(report.label, report.source, category.label)),
  })).filter((category) => category.reports.length);
  const savedLinks = (savedReports || [])
    .filter((report) => canRunReport(savedReportType(report), can) && matches(report.title || "Untitled Custom Report", "Saved Reports"))
    .map((report) => ({
      label: report.title || "Untitled Custom Report",
      href: `${reportsPath}?customReportId=${encodeURIComponent(report.id)}`,
    }));
  const hasReports = groups.length > 0 || savedLinks.length > 0;

  return (
    <div className="min-h-screen bg-slate-50 px-2 py-4 sm:px-3 lg:px-4">
      <WorkspaceHeader className="mb-3" title="Reports" actions={
        <Link
          to={`${reportsPath}/custom`}
          className="inline-flex items-center justify-center rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 shadow-sm transition hover:border-slate-500 hover:text-slate-950"
        >
          Manage Custom Reports
        </Link>
      } />

      <div className="space-y-5">
        <input
          aria-label="Search reports"
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search reports"
          className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm sm:max-w-xs"
        />

        {hasReports && (
          <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
            {groups.map((category) => (
              <ReportLinks key={category.value} title={category.label} reports={category.reports.map((report) => ({
                label: report.label,
                href: `${reportsPath}?report=${report.value}`,
              }))} />
            ))}
            {savedLinks.length > 0 && <ReportLinks title="Saved Reports" reports={savedLinks} />}
          </div>
        )}
        {savedReportsError && <p role="status" className="text-sm text-slate-600">Saved reports could not be loaded.</p>}
        {companyId && !savedReports && !savedReportsError && <p role="status" className="text-sm text-slate-600">Loading saved reports…</p>}
        {!hasReports && (savedReports || !companyId || savedReportsError) && (
          <p role="status" className="text-sm text-slate-600">No reports match your search.</p>
        )}
      </div>
    </div>
  );
};

const SavedReport = ({ companyId, reportId, can }) => {
  const [result, setResult] = useState(null);

  useEffect(() => {
    let active = true;
    const loadSavedReport = async () => {
      try {
        const snapshot = await getDoc(doc(db, "companies", companyId, "customReports", reportId));
        if (!active) return;
        setResult(snapshot.exists() ? { report: snapshot.data() } : { error: "Saved report not found." });
      } catch (error) {
        if (!active) return;
        console.error("Failed to load saved report:", error);
        setResult({ error: "Saved report could not be loaded." });
      }
    };
    loadSavedReport();
    return () => { active = false; };
  }, [companyId, reportId]);

  if (!result) return <ReportNotice showBackLink>Loading report…</ReportNotice>;
  if (result.error) return <ReportNotice showBackLink>{result.error}</ReportNotice>;
  const type = savedReportType(result.report);
  if (!canRunReport(type, can)) {
    return <ReportNotice showBackLink>Your role does not have access to this report.</ReportNotice>;
  }
  return <ReportDetail reportType={type} savedReport={result.report} />;
};

export default function ReportsPage() {
  const { recentlySelectedCompany: companyId } = useContext(Context);
  const { can, permissionsReady } = useCompanyPermissions();
  const [params] = useSearchParams();
  const reportType = params.get("report");
  const savedId = params.get("customReportId");
  const showDetail = Boolean(reportType || savedId);

  if (!permissionsReady) return <ReportNotice showBackLink={showDetail}>Loading reports…</ReportNotice>;
  if (!can("870")) return <ReportNotice showBackLink={showDetail}>Your role does not have access to reports.</ReportNotice>;
  if (!showDetail) return <ReportList key={companyId} companyId={companyId} can={can} />;
  if (!companyId) return <ReportNotice showBackLink>Select a company to open this report.</ReportNotice>;
  if (!savedId && !reportCatalog.some((report) => report.value === reportType)) {
    return <ReportNotice showBackLink>Report not found.</ReportNotice>;
  }
  if (!savedId && !canRunReport(reportType, can)) {
    return <ReportNotice showBackLink>Your role does not have access to this report.</ReportNotice>;
  }

  return (
    <Suspense fallback={<ReportNotice showBackLink>Loading report…</ReportNotice>}>
      {savedId
        ? <SavedReport key={`${companyId}/${savedId}`} companyId={companyId} reportId={savedId} can={can} />
        : <ReportDetail key={reportType} reportType={reportType} />}
    </Suspense>
  );
}
