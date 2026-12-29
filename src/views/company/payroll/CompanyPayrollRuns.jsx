import React, { useEffect, useRef, useState } from "react";
import { technicianWorkflow } from "../../../utils/technicianWorkflow";
import { userFacingErrorMessage } from "../../../utils/permissionErrors";
import { EmployeePayrollResultForm } from "./EmployeePayrollResults";

const modes = { manual: "Manual", scheduledReview: "Scheduled review", automatic: "Automatic export" };
const bases = { legacy: "Existing pay rules", hourly: "Hourly employees", pieceRate: "Piece-rate employees" };
const overtimePolicies = { external: "Calculate with payroll provider", federal: "Standard U.S. weekly overtime", california: "Standard California overtime" };
const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const statusLabels = { reviewRequired: "Ready for review", needsReview: "Needs attention", readyForExport: "Ready for export", recordingPayment: "Recording external payment", paidExternally: "Paid externally" };
const control = "block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm";
const button = "rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-semibold disabled:opacity-50";
const primary = "rounded-md bg-blue-700 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50";
const panel = "space-y-4 rounded-lg border border-slate-200 bg-white p-5";
const money = cents => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
const hours = ms => (ms / 3600000).toFixed(2);

function saveCsv(csv, filename) {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function CompanyPayrollRuns({ companyId, setup }) {
  const [initial, setInitial] = useState(null);
  const [settings, setSettings] = useState(null);
  const [startDay, setStartDay] = useState("");
  const [endDay, setEndDay] = useState("");
  const [detail, setDetail] = useState(null);
  const [reference, setReference] = useState("");
  const [paidDay, setPaidDay] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const alive = useRef(false);
  const command = (action, data = {}) => technicianWorkflow("manageCompanyPayroll", { companyId, action, ...data });
  const apply = data => {
    setInitial(data);
    setSettings(data.settings);
    setEndDay(current => current || data.today);
  };

  useEffect(() => {
    alive.current = true;
    let current = true;
    technicianWorkflow("manageCompanyPayroll", { companyId, action: "load" }).then(data => {
      if (current) apply(data);
    }).catch(err => {
      if (current) setError(userFacingErrorMessage(err, "Could not load payroll periods."));
    });
    return () => { current = false; alive.current = false; };
  }, [companyId]);

  const run = async operation => {
    setBusy(true);
    setError("");
    setNotice("");
    try { await operation(); }
    catch (err) { if (alive.current) setError(userFacingErrorMessage(err, err.message || "Could not update payroll.")); }
    finally { if (alive.current) setBusy(false); }
  };
  const open = async id => {
    const { run: period } = await command("view", { runId: id });
    if (alive.current) { setDetail(period); setReference(period.paymentReference || ""); setPaidDay(period.paidDay || initial.today); }
  };
  const reload = async () => {
    const data = await command("load");
    if (alive.current) apply(data);
  };
  const update = (field, value) => setSettings(current => ({ ...current, [field]: value }));
  const save = event => {
    event.preventDefault();
    return run(async () => {
      const employeeOverrides = Object.fromEntries(initial.employees.map(({ id }) => [id, settings.employeeOverrides[id] || "companyDefault"]));
      const saved = await command("save", { ...settings, employeeOverrides });
      if (alive.current) {
        setSettings(saved.settings);
        setNotice(`Saved. Changes to the employee pay basis take effect on ${saved.effectiveDay}.`);
      }
    });
  };
  const updatePeriod = (action, data = {}) => run(async () => {
    await command(action, { runId: detail.id, ...data });
    await Promise.all([open(detail.id), reload()]);
  });
  const feedback = <>{error && <p role="alert" className="text-sm text-red-700">{error}</p>}{notice && <p role="status" className="text-sm text-green-800">{notice}</p>}</>;

  if (!initial) return <section className={panel}>{feedback}<button className={button} type="button" disabled={busy} onClick={() => run(reload)}>{error ? "Retry" : "Load payroll"}</button></section>;
  if (setup) return <form onSubmit={save} className={panel}>
    <h2 className="text-lg font-bold">Employee payroll and automation</h2>
    <fieldset disabled={busy} className="space-y-4">
      <div className="grid gap-4 md:grid-cols-2">
        <label>Default employee pay<select className={control} value={settings.employeeDefault} onChange={e => update("employeeDefault", e.target.value)}>
          {Object.entries(bases).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        <label>Payroll workflow<select className={control} value={settings.mode} onChange={e => update("mode", e.target.value)}>
          {Object.entries(modes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
      </div>
      <p className="text-sm text-slate-600">Hourly employees earn wages from the time clock. Piece-rate employees earn per completed visit and also clock their work time.</p>
      <div className="grid gap-4 md:grid-cols-2">
        <label>Overtime hours<select className={control} value={settings.overtimePolicy || "external"} onChange={e => update("overtimePolicy", e.target.value)}>
          {Object.entries(overtimePolicies).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        {settings.overtimePolicy && settings.overtimePolicy !== "external" && <label>Workweek starts at midnight on
          <select className={control} value={settings.workweekStartDay ?? 1} onChange={e => update("workweekStartDay", Number(e.target.value))}>
            {weekdays.map((day, index) => <option key={day} value={index}>{day}</option>)}
          </select>
        </label>}
      </div>
      <p className="text-sm text-slate-600">{{
        manual: "Choose a payroll period, prepare it and approve it before exporting.",
        scheduledReview: "Drip Drop prepares each period on schedule. A payroll manager reviews and approves it for export.",
        automatic: "Drip Drop prepares each period automatically. Periods with hourly employees require approval before export.",
      }[settings.mode]}</p>
      {settings.mode !== "manual" && <div className="grid gap-4 md:grid-cols-2">
        <label>Frequency<select className={control} value={settings.frequency} onChange={e => update("frequency", e.target.value)}>
          <option value="weekly">Weekly</option><option value="biweekly">Every two weeks</option><option value="monthly">Monthly</option>
        </select></label>
        <label>First period starts<input className={control} type="date" required value={settings.startDay} onChange={e => update("startDay", e.target.value)} /></label>
        <p className="text-sm text-slate-600">Preparation starts at 6 a.m. in {settings.timeZone} on the first day after each period ends.</p>
      </div>}
      {initial.employees.length > 0 && <details>
        <summary className="cursor-pointer font-semibold">Individual employee pay</summary>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">{initial.employees.map(employee => <label key={employee.id}>{employee.name}
          <select className={control} value={settings.employeeOverrides[employee.id] || "companyDefault"}
            onChange={e => update("employeeOverrides", { ...settings.employeeOverrides, [employee.id]: e.target.value })}>
            <option value="companyDefault">Use company default</option><option value="hourly">Hourly</option><option value="pieceRate">Piece rate</option>
          </select>
        </label>)}</div>
      </details>}
      <button className={primary} type="submit">Save payroll workflow</button>
    </fieldset>
    {feedback}
  </form>;

  return <div className="space-y-4">
    <section className={panel}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div><h2 className="text-lg font-bold">Payroll periods</h2><p className="text-sm text-slate-600">{modes[settings.mode]} · {settings.timeZone}</p></div>
        <button className={button} type="button" disabled={busy} onClick={() => run(reload)}>Reload periods</button>
      </div>
      {settings.mode === "manual" && <form className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_auto]" onSubmit={event => {
        event.preventDefault();
        run(async () => {
          const { run: period } = await command("prepare", { startDay, endDay });
          await Promise.all([open(period.id), reload()]);
        });
      }}>
        <label>Period starts<input className={control} type="date" required value={startDay} onChange={e => setStartDay(e.target.value)} /></label>
        <label>Next period starts<input className={control} type="date" required max={initial.today} value={endDay} onChange={e => setEndDay(e.target.value)} /></label>
        <button className={primary} disabled={busy} type="submit">Prepare payroll</button>
      </form>}
      {initial.runs.length ? <ul className="divide-y divide-slate-200">{initial.runs.map(period => <li key={period.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
        <div><p className="font-semibold">{period.startDay} to {period.endDay} (exclusive)</p><p className="text-sm text-slate-600">{statusLabels[period.status]} · {money(period.totalCents)} recorded earnings · {period.workerCount} workers</p></div>
        <button className={button} type="button" disabled={busy} onClick={() => run(() => open(period.id))}>View report</button>
      </li>)}</ul> : <p className="text-sm text-slate-600">No payroll periods yet.</p>}
      {initial.nextPeriodCursor && <button className={button} type="button" disabled={busy} onClick={() => run(async () => {
        const older = await command("olderPeriods", { before: initial.nextPeriodCursor });
        if (alive.current) setInitial(current => ({ ...current, runs: [...current.runs, ...older.runs], nextPeriodCursor: older.nextPeriodCursor }));
      })}>Load older periods</button>}
      {feedback}
    </section>
    {detail && <section className={panel}>
      <h2 className="text-lg font-bold">Payroll report</h2>
      <p className="text-sm text-slate-600">{detail.startDay} to {detail.endDay} (exclusive) · {statusLabels[detail.status]} · {money(detail.totalCents)} recorded earnings</p>
      <p className="text-sm text-slate-600">Use your payroll provider to confirm final wages, overtime premiums, and withholding.</p>
      {detail.problems.map(problem => <p key={problem} className="text-sm font-semibold text-amber-800">{problem}</p>)}
      <div className="space-y-2">{detail.workers.map(worker => <details key={worker.id} className="rounded-md border border-slate-200 px-3 py-2">
        <summary className="cursor-pointer font-medium">{worker.name} · {worker.workerType} · {hours(worker.timeMs)} tracked hours · {money(worker.totalCents)} recorded earnings{worker.reviewCount ? " · Review" : ""}</summary>
        <ul className="mt-2 space-y-1 text-sm text-slate-600">{worker.daily.map(day => <li key={day.day}>{day.day} · {hours(day.workedMs)} worked · {hours(day.paidBreakMs)} paid break · {hours(day.unpaidBreakMs)} unpaid break · {money(day.hourlyCents + day.pieceCents + day.otherCents)}
          {day.workweekStart && <div>{hours(day.regularMs)} regular · {hours(day.overtimeMs)} overtime · {hours(day.doubleTimeMs)} double time</div>}
        </li>)}</ul>
        {worker.excludedCents !== 0 && <p className="mt-2 text-sm text-slate-600">{money(worker.excludedCents)} already paid or assigned to a statement or export.</p>}
        {detail.status === "paidExternally" && worker.bases?.includes("hourly") && <EmployeePayrollResultForm
          key={detail.employeeResults?.[worker.id]?.revision || 0} result={detail.employeeResults?.[worker.id]} disabled={busy}
          onSave={amounts => updatePeriod("recordEmployeeResults", {
            workerId: worker.id, amounts, revision: detail.employeeResults?.[worker.id]?.revision || 0,
          })} />}
      </details>)}</div>
      <div className="flex flex-wrap gap-2">
        {!detail.exportedAt && !detail.exportState && detail.status !== "paidExternally" && <button type="button" className={button} disabled={busy} onClick={() => updatePeriod("refresh")}>Refresh from payroll records</button>}
        {detail.status === "reviewRequired" && <button type="button" className={primary} disabled={busy} onClick={() => updatePeriod("approve", { fingerprint: detail.fingerprint })}>Approve for export</button>}
        {["readyForExport", "paidExternally"].includes(detail.status) && <button type="button" className={primary} disabled={busy} onClick={() => run(async () => {
          const { csv, filename } = await command("export", { runId: detail.id });
          if (alive.current) saveCsv(csv, filename);
          await Promise.all([open(detail.id), reload()]);
        })}>Download payroll CSV</button>}
      </div>
      {((detail.status === "readyForExport" && detail.exportedAt) || detail.status === "recordingPayment") && <form className="flex flex-wrap items-end gap-3" onSubmit={event => {
        event.preventDefault();
        updatePeriod("recordPayment", { reference, paidDay });
      }}>
        <label>Confirmed external payment reference<input className={control} required maxLength={200} readOnly={detail.status === "recordingPayment"} value={reference} onChange={e => setReference(e.target.value)} /></label>
        <label>Payment date<input className={control} required type="date" max={initial.today} readOnly={detail.status === "recordingPayment"} value={paidDay} onChange={e => setPaidDay(e.target.value)} /></label>
        <button className={button} disabled={busy} type="submit">{detail.status === "recordingPayment" ? "Resume recording" : "Record external payment"}</button>
      </form>}
      {detail.paymentReference && <p className="text-sm text-slate-600">External payment reference {detail.paymentReference} · {detail.paidDay}</p>}
    </section>}
  </div>;
}
