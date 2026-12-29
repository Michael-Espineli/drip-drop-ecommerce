import React, { useEffect, useState } from "react";
import { userFacingErrorMessage } from "../../../utils/permissionErrors";
import { technicianWorkflow } from "../../../utils/technicianWorkflow";

const fields = {
  grossCents: "Gross pay",
  withholdingCents: "Tax withheld",
  deductionsCents: "Other deductions",
  netCents: "Net pay",
  employerTaxesCents: "Employer taxes",
};
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const formatCents = value => usd.format(value / 100);
const fieldStyle = "block w-full rounded border border-slate-300 bg-white px-2 py-1";

export function EmployeePayrollResultForm({ result, disabled, onSave }) {
  const [amounts, setAmounts] = useState(() => Object.fromEntries(Object.keys(fields)
    .map(field => [field, result ? (result[field] / 100).toFixed(2) : ""])));
  return <form className="mt-3 space-y-2 border-t border-slate-200 pt-3" onSubmit={event => {
    event.preventDefault();
    onSave(Object.fromEntries(Object.entries(amounts).map(([field, value]) => [field, Math.round(Number(value) * 100)])));
  }}>
    <p className="font-semibold">{result ? "Confirmed payroll results" : "Enter the payroll provider’s confirmed amounts"}</p>
    <div className="grid gap-2 sm:grid-cols-3">
      {Object.entries(fields).map(([field, label]) => <label key={field}>{label}
        <input className={fieldStyle} required type="number" min="0" step="0.01" value={amounts[field]}
          disabled={disabled} onChange={event => setAmounts({ ...amounts, [field]: event.target.value })} />
      </label>)}
    </div>
    <button className="rounded border border-slate-300 px-3 py-1 font-medium disabled:opacity-50" disabled={disabled} type="submit">
      {result ? "Update confirmed results" : "Save confirmed results"}
    </button>
  </form>;
}

export function OwnEmployeePayrollResults({ companyId }) {
  const currentYear = new Date().getFullYear();
  const [year, setYear] = useState(currentYear);
  const [report, setReport] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let mounted = true;
    setError("");
    setReport(null);
    technicianWorkflow("manageCompanyPayroll", { companyId, action: "ownResults", year })
      .then(value => { if (mounted) setReport(value); })
      .catch(err => { if (mounted) setError(userFacingErrorMessage(err, "Could not load confirmed payroll.")); });
    return () => { mounted = false; };
  }, [companyId, year]);
  const employeeFields = Object.entries(fields).filter(([field]) => field !== "employerTaxesCents");
  return <details className="rounded-lg border border-slate-200 p-4">
    <summary className="cursor-pointer font-semibold">Confirmed employee payroll</summary>
    <label className="mt-3 block">Pay year<select className="ml-2 rounded border px-2 py-1" value={year}
      onChange={event => setYear(Number(event.target.value))}>
      {Array.from({ length: 8 }, (_, offset) => currentYear - offset).map(value => <option key={value}>{value}</option>)}
    </select></label>
    {error && <p role="alert">{error}</p>}
    {!report && !error && <p role="status">Loading payroll results…</p>}
    {report && (report.results.length ? <div className="mt-3 overflow-x-auto">
      <table className="w-full text-sm">
        <thead><tr><th scope="col" className="text-left">Payday</th><th scope="col">Hours</th>
          {employeeFields.map(([field, label]) => <th key={field} scope="col">{label}</th>)}
        </tr></thead>
        <tbody>{report.results.map(result => <tr key={result.id} className="border-t text-center">
          <th scope="row" className="text-left font-medium">{result.paidDay}</th>
          <td>{(result.timeMs / 3600000).toFixed(2)}</td>
          {employeeFields.map(([field]) => <td key={field}>{formatCents(result[field])}</td>)}
        </tr>)}</tbody>
        <tfoot><tr className="border-t text-center font-semibold">
          <th scope="row" className="text-left">Year to date</th><td>{(report.totals.timeMs / 3600000).toFixed(2)}</td>
          {employeeFields.map(([field]) => <td key={field}>{formatCents(report.totals[field])}</td>)}
        </tr></tfoot>
      </table>
    </div> : <p className="mt-3">No confirmed results for {year}.</p>)}
  </details>;
}
