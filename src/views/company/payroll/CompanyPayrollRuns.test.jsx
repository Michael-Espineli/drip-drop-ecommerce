import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { technicianWorkflow } from "../../../utils/technicianWorkflow";
import CompanyPayrollRuns from "./CompanyPayrollRuns";

jest.mock("../../../utils/technicianWorkflow", () => ({ technicianWorkflow: jest.fn() }));

const settings = {
  mode: "manual", frequency: "biweekly", startDay: "", revision: 3, employeeDefault: "hourly",
  employeeOverrides: {}, timeZone: "America/Los_Angeles",
};
const companyId = "pool";

beforeEach(() => jest.clearAllMocks());

test("company setup saves frequency and preserves a different pay basis for an employee", async () => {
  technicianWorkflow.mockImplementation((_, { action }) => Promise.resolve(action === "load"
    ? { settings, employees: [{ id: "alex", name: "Alex" }], runs: [], today: "2026-11-22" }
    : { settings: { ...settings, mode: "automatic" }, effectiveDay: "2026-11-23" }));
  render(<CompanyPayrollRuns companyId={companyId} setup />);
  fireEvent.change(await screen.findByLabelText("Payroll workflow"), { target: { value: "automatic" } });
  fireEvent.change(screen.getByLabelText("Overtime hours"), { target: { value: "california" } });
  fireEvent.change(screen.getByLabelText("Workweek starts at midnight on"), { target: { value: "0" } });
  fireEvent.change(screen.getByLabelText("Frequency"), { target: { value: "monthly" } });
  fireEvent.change(screen.getByLabelText("First period starts"), { target: { value: "2026-11-25" } });
  fireEvent.change(screen.getByLabelText("Alex"), { target: { value: "pieceRate" } });
  fireEvent.click(screen.getByRole("button", { name: "Save payroll workflow" }));
  await screen.findByRole("status");
  expect(technicianWorkflow).toHaveBeenLastCalledWith("manageCompanyPayroll", expect.objectContaining({
    companyId, action: "save", revision: 3, mode: "automatic", frequency: "monthly", startDay: "2026-11-25",
    employeeDefault: "hourly", employeeOverrides: { alex: "pieceRate" },
    overtimePolicy: "california", workweekStartDay: 0,
  }));
});

test("scheduled review opens a saved period and approves its current fingerprint for export", async () => {
  let state = { id: "run", startDay: "2026-11-09", endDay: "2026-11-16", status: "reviewRequired",
    totalCents: 5000, workerCount: 1, fingerprint: "reviewed-version", workers: [], problems: [] };
  technicianWorkflow.mockImplementation((_, { action }) => {
    if (action === "load") return Promise.resolve({ settings: { ...settings, mode: "scheduledReview" }, employees: [], runs: [state] });
    if (action === "approve") state = { ...state, status: "readyForExport" };
    return Promise.resolve({ run: state });
  });
  render(<CompanyPayrollRuns companyId={companyId} />);
  fireEvent.click(await screen.findByRole("button", { name: "View report" }));
  fireEvent.click(await screen.findByRole("button", { name: "Approve for export" }));
  await screen.findByRole("button", { name: "Download payroll CSV" });
  expect(screen.queryByRole("button", { name: "Record external payment" })).not.toBeInTheDocument();
  await waitFor(() => expect(technicianWorkflow).toHaveBeenCalledWith("manageCompanyPayroll", {
    companyId, action: "approve", runId: "run", fingerprint: "reviewed-version",
  }));
});
