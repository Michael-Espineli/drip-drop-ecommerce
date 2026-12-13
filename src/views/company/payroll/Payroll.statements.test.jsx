import React, { act } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { Toaster } from "react-hot-toast";
import { getDocs, getDoc, getCountFromServer, query, where, setDoc, runTransaction } from "firebase/firestore";
import { Context } from "../../../context/AuthContext";
import { technicianWorkflow } from "../../../utils/technicianWorkflow";
import { appConfirm } from "../../../utils/appDialog";
import { buildStatementCandidateGroups, statementPreviewSummary } from "../../../utils/payroll/statementCandidates";
import Payroll from "./Payroll";

jest.mock("../../../context/AuthContext", () => ({ Context: require("react").createContext({}) }));
jest.mock("../../../utils/config", () => ({ db: {} }));
jest.mock("../../../utils/technicianWorkflow", () => ({ technicianWorkflow: jest.fn() }));
jest.mock("../../../utils/appDialog", () => ({ appConfirm: jest.fn() }));
jest.mock("./PayRequestsPanel", () => () => null);
jest.mock("../../../components/FeatureInfoButton", () => () => null);
let mockManage;
jest.mock("../../../hooks/useCompanyPermissions", () => () => ({ can: () => mockManage, permissionsReady: true }));
jest.mock("firebase/firestore", () => ({
  collection: (_, ...parts) => parts.join("/"), doc: (_, ...parts) => parts.join("/"), query: jest.fn(),
  where: jest.fn(), orderBy: jest.fn(), startAfter: jest.fn(), limit: jest.fn(), documentId: jest.fn(),
  getDocs: jest.fn(), getDoc: jest.fn(), writeBatch: jest.fn(), updateDoc: jest.fn(), setDoc: jest.fn(), runTransaction: jest.fn(),
  getCountFromServer: jest.fn(),
}));

const generatedAt = new Date(2026, 9, 30, 12).getTime();
const line = (id, extra = {}) => ({ id, source: "serviceStop", technicianId: "tech", technicianName: "Alex",
  completedDate: new Date(2026, 9, 27, 10).getTime(), totalAmountCents: 5000, calculationStatus: "approved", taskName: id, ...extra });
const page = (items, extra = {}) => ({ lineItems: items, processedCount: items.length, skippedCount: 0, nextCursor: null, generatedAtMillis: generatedAt, ...extra });
const docs = items => ({ docs: items.map(item => ({ id: item.id, data: () => item })) });
const savedStatement = (id, status, startDate, endDate = startDate, extra = {}) => ({
  id, status, startDate, endDate, technicianId: "tech", technicianName: "Alex", statementReference: id,
  lineItemIds: [], totalCents: 5000, ...extra,
});
const statementQueries = () => query.mock.calls.filter(([ref]) => ref.endsWith("technicianPayStatements"))
  .map(([, ...constraints]) => constraints.filter(Boolean));
let mockStatements;
beforeAll(() => { window.matchMedia = jest.fn(() => ({ matches: false })); });
beforeEach(() => {
  jest.clearAllMocks();
  mockManage = true;
  mockStatements = [];
  query.mockImplementation(ref => ref);
  where.mockImplementation((...args) => args);
  getDoc.mockReset().mockImplementation(async ref => {
    const item = mockStatements.find(statement => ref.endsWith(`/technicianPayStatements/${statement.id}`));
    return { exists: () => Boolean(item), data: () => item };
  });
  getDocs.mockImplementation(async ref => {
    if (ref.endsWith("companyUsers")) return docs([{ id: "tech", userId: "tech", userName: "Alex" }]);
    if (!ref.endsWith("technicianPayStatements")) return docs([]);
    return docs(mockStatements.filter(statement => statementQueries().at(-1).every(([field, operator, value]) => {
      if (operator === "in") return value.includes(statement[field]);
      if (operator === "<") return statement[field] < value;
      if (operator === ">=") return statement[field] >= value;
      throw new Error(`Unexpected statement query operator ${operator}`);
    })));
  });
  appConfirm.mockResolvedValue(true);
  technicianWorkflow.mockResolvedValue(page([line("pay-one")]));
});

const renderPayroll = (url = "/company/payroll") => {
  render(<><MemoryRouter initialEntries={[url]}>
    <Context.Provider value={{ recentlySelectedCompany: "company", user: { uid: "owner" }, setPayrollEnabled: jest.fn() }}><Payroll /></Context.Provider>
  </MemoryRouter><Toaster /></>);
};
const openStatements = async () => {
  renderPayroll();
  await screen.findByRole("heading", { name: "Statement Previews" });
};
const generate = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Generate Previews" }));
  return screen.findByRole("button", { name: "Inspect" });
};

test("Needs Approval scopes the line items and count to pending and calculated statuses", async () => {
  const items = [
    line("Pending visit", { calculationStatus: "pending" }),
    line("Calculated visit", { calculationStatus: "calculated" }),
    line("Missing rate", { calculationStatus: "needsReview" }),
    line("Approved visit"),
    line("Paid visit", { calculationStatus: "paid" }),
    line("Voided visit", { calculationStatus: "voided" }),
  ];
  const matchingItems = () => {
    const [, ...constraints] = query.mock.calls.filter(([ref]) => ref.endsWith("technicianPayLineItems")).at(-1);
    const [, operator, status] = constraints.find(constraint => constraint?.[0] === "calculationStatus");
    return items.filter(item => operator === "in" ? status.includes(item.calculationStatus) : status === item.calculationStatus);
  };
  const initial = getDocs.getMockImplementation();
  getDocs.mockImplementation(async ref => ref.endsWith("technicianPayLineItems") ? docs(matchingItems()) : initial(ref));
  getCountFromServer.mockImplementation(async () => ({ data: () => ({ count: matchingItems().length }) }));
  renderPayroll("/company/payroll?tab=lineItems");
  expect(await screen.findByText("Missing rate")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Status"), { target: { value: "needsApproval" } });
  expect(await screen.findByText("Pending visit")).toBeInTheDocument();
  expect(screen.getByText("Calculated visit")).toBeInTheDocument();
  for (const label of ["Missing rate", "Approved visit", "Paid visit", "Voided visit"]) {
    expect(screen.queryByText(label)).not.toBeInTheDocument();
  }
  expect(where).toHaveBeenCalledWith("calculationStatus", "in", ["pending", "calculated"]);
  expect(screen.getByText("Page 1 of 1")).toBeInTheDocument();
});

test("entry and date/filter changes fetch no pay-item candidates or payroll catalogs until confirmation", async () => {
  await openStatements();
  expect(technicianWorkflow).not.toHaveBeenCalled();
  expect(getCountFromServer).not.toHaveBeenCalled();
  expect(getDocs.mock.calls.some(([ref]) => /technicianPayLineItems|technicianRates|companyPayTypes|companyStopPayBuckets/.test(ref))).toBe(false);
  expect(getDoc.mock.calls.filter(([ref]) => ref.endsWith("settings/payStatements"))).toHaveLength(1);
  fireEvent.change(screen.getByLabelText("Preview start date"), { target: { value: "2026-10-01" } });
  fireEvent.change(screen.getByLabelText("Preview end date"), { target: { value: "2026-10-31" } });
  await screen.findByRole("heading", { name: "Statement Previews" });
  fireEvent.change(screen.getByLabelText("Preview technician"), { target: { value: "tech" } });
  appConfirm.mockResolvedValueOnce(false);
  fireEvent.click(screen.getByRole("button", { name: "Generate Previews" }));
  await act(async () => { await appConfirm.mock.results.at(-1).value; });
  expect(appConfirm).toHaveBeenCalled();
  expect(technicianWorkflow).not.toHaveBeenCalled(); expect(setDoc).not.toHaveBeenCalled(); expect(runTransaction).not.toHaveBeenCalled();
  appConfirm.mockResolvedValueOnce(true);
  await generate();
  expect(technicianWorkflow).toHaveBeenCalledWith("previewPayrollStatements", {
    companyId: "company", startDateMillis: new Date(2026, 9, 1).getTime(), endDateExclusiveMillis: new Date(2026, 10, 1).getTime(), technicianId: "tech", cursor: null,
  });
  expect(appConfirm).toHaveBeenLastCalledWith(expect.objectContaining({ title: "Generate statement previews", message: expect.stringContaining("Review the previews before creating statements") }));
});

test("manual generation waits for every page, reports completion, and invalidates previews on scope changes", async () => {
  const requests = [];
  technicianWorkflow.mockImplementation(() => new Promise(resolve => requests.push(resolve)));
  await openStatements();
  fireEvent.click(screen.getByRole("button", { name: "Generate Previews" }));
  const progress = await screen.findByRole("dialog", { name: "Generating statement previews" });
  const cursor = { id: "page-one", seconds: 1790812800, nanoseconds: 0 };
  await act(async () => requests[0](page(Array.from({ length: 200 }, (_, i) => line(`line-${i}`, { serviceStopId: `stop-${Math.floor(i / 100)}` })), { nextCursor: cursor, generatedAtMillis: null })));
  expect(within(progress).getByText(/Checked 200/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Inspect" })).not.toBeInTheDocument();
  expect(technicianWorkflow).toHaveBeenNthCalledWith(2, "previewPayrollStatements", expect.objectContaining({ cursor,
    summaryBeforePage: { technicianIds: ["tech"], serviceStopIds: ["stop-0", "stop-1"], totalAmountCents: 1000000 } }));
  await act(async () => requests[1](page([line("last-line", { totalAmountCents: -500, serviceStopId: "stop-1" })])));
  const inspect = await screen.findByRole("button", { name: "Inspect" });
  expect(screen.getByText("201 approved unpaid line item(s)")).toBeInTheDocument();
  const generationSummary = within(screen.getByRole("group", { name: "Last previews generated" }));
  expect(generationSummary.getByText("$9,995.00")).toBeInTheDocument();
  expect(generationSummary.getByText("1")).toBeInTheDocument();
  expect(generationSummary.getByText("2")).toBeInTheDocument();
  fireEvent.click(inspect);
  const detail = await screen.findByRole("dialog", { name: "Alex Statement Preview" });
  expect(within(detail).getByText("last-line")).toBeInTheDocument();
  fireEvent.click(within(detail).getByRole("button", { name: "Close" }));
  fireEvent.change(screen.getByLabelText("Preview start date"), { target: { value: "2026-09-01" } });
  await screen.findByRole("heading", { name: "Statement Previews" });
  expect(screen.queryByRole("button", { name: "Inspect" })).not.toBeInTheDocument();
  expect(technicianWorkflow).toHaveBeenCalledTimes(2);
});

test("the saved generation summary appears after reload without fetching payroll rows", async () => {
  getDoc.mockResolvedValue({ exists: () => true, data: () => ({ lastPreviewGeneratedAt: generatedAt,
    lastPreviewSummary: { technicianCount: 3, totalAmountCents: 12500, stopCount: 7 } }) });
  await openStatements();
  const summary = within(screen.getByRole("group", { name: "Last previews generated" }));
  expect(summary.getByText("3")).toBeInTheDocument();
  expect(summary.getByText("$125.00")).toBeInTheDocument();
  expect(summary.getByText("7")).toBeInTheDocument();
  expect(technicianWorkflow).not.toHaveBeenCalled();
  expect(getDocs.mock.calls.some(([ref]) => ref.endsWith("technicianPayLineItems"))).toBe(false);
});

test("a failed later preview page exposes no partial groups and does not update the previous generation date", async () => {
  const error = jest.spyOn(console, "error").mockImplementation(() => {});
  getDoc.mockResolvedValue({ exists: () => true, data: () => ({ lastPreviewGeneratedAt: new Date(2026, 9, 20, 12) }) });
  technicianWorkflow.mockResolvedValueOnce(page([line("first")], { nextCursor: { id: "first", seconds: 1790812800, nanoseconds: 0 }, generatedAtMillis: null }))
    .mockRejectedValueOnce(new Error("Preview interrupted"));
  try {
    await openStatements();
    fireEvent.click(screen.getByRole("button", { name: "Generate Previews" }));
    await screen.findByText("Preview interrupted");
    expect(screen.queryByRole("button", { name: "Inspect" })).not.toBeInTheDocument();
    expect(screen.getByText(/Oct 20, 2026/)).toBeInTheDocument();
    expect(screen.queryByText(/Oct 30, 2026/)).not.toBeInTheDocument();
  } finally { error.mockRestore(); }
});

test("creation requires its own confirmation and retries the same request after a lost response", async () => {
  const error = jest.spyOn(console, "error").mockImplementation(() => {});
  await openStatements(); await generate();
  technicianWorkflow.mockRejectedValueOnce(new Error("Response lost"));
  appConfirm.mockResolvedValueOnce(false);
  fireEvent.click(screen.getByRole("button", { name: "Create" }));
  await act(async () => { await appConfirm.mock.results.at(-1).value; });
  expect(appConfirm).toHaveBeenCalledTimes(2);
  expect(technicianWorkflow).toHaveBeenCalledTimes(1);
  appConfirm.mockResolvedValueOnce(true);
  fireEvent.click(screen.getByRole("button", { name: "Create" }));
  try {
    await screen.findByText("Response lost");
    const firstPayload = technicianWorkflow.mock.calls[1][1];
    technicianWorkflow.mockResolvedValueOnce({ alreadyCreated: true, statement: { id: "saved", technicianId: "tech", technicianName: "Alex",
      statementReference: "PS-000001", createdAt: generatedAt, startDate: generatedAt, endDate: generatedAt, lineItemIds: ["pay-one"], status: "draft", totalCents: 5000 } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await screen.findByText(/Created pay statement PS-000001/);
    expect(technicianWorkflow.mock.calls[2]).toEqual(["createPayrollStatement", firstPayload]);
    expect(screen.queryByRole("button", { name: "Create" })).not.toBeInTheDocument();
    expect(screen.getByText("PS-000001")).toBeInTheDocument();
  } finally { error.mockRestore(); }
});

test("saved statements load their complete linked items on inspection and preserve legacy zero visibility", async () => {
  mockStatements = [{ id: "statement", technicianId: "tech", technicianName: "Alex", statementReference: "PS-000005", status: "draft",
    lineItemIds: ["positive", "zero"], subtotalCents: 5000, totalCents: 5000, startDate: new Date(2026, 9, 25), endDate: new Date(2026, 9, 31) }];
  const initial = getDocs.getMockImplementation();
  getDocs.mockImplementation(async ref => ref.endsWith("technicianPayLineItems") ? docs([line("positive"), line("zero", { totalAmountCents: 0 })]) : initial(ref));
  await openStatements();
  fireEvent.click(await screen.findByRole("button", { name: "Inspect" }));
  const detail = await screen.findByRole("dialog", { name: "PS-000005" });
  await within(detail).findByText("positive");
  expect(within(detail).queryByText("zero")).not.toBeInTheDocument();
  fireEvent.click(within(detail).getByRole("button", { name: "Show 0 Amount Line Items" }));
  expect(within(detail).getByText("zero")).toBeInTheDocument();
  expect(within(within(detail).getByRole("complementary", { name: "Pay by day" })).getAllByText("$50.00")).toHaveLength(4);
  expect(technicianWorkflow).not.toHaveBeenCalled();
});

test("statement detail totals pay types across rates, hours, and adjustments", async () => {
  const visit = { payTypeName: "Pool service", rateType: "flatPerStop", rateAmountCents: 2500, quantity: 1 };
  const items = [
    line("first visit", { ...visit, totalAmountCents: 2500 }),
    line("second visit", { ...visit, payTypeName: null, workTypeName: "Pool service", totalAmountCents: 2500 }),
    line("third visit", { ...visit, rateAmountCents: 3000, totalAmountCents: 3000 }),
    line("hourly work", { payTypeName: "Training", rateType: "hourly", rateAmountCents: 2000, quantity: 90, quantityUnit: "minutes", totalAmountCents: 3000 }),
    line("two bodies", { payTypeName: "Water tests", rateType: "perBodyOfWater", rateAmountCents: 1000, quantity: 2, quantityUnit: "bodyOfWater", totalAmountCents: 2000 }),
  ];
  const date = new Date(2026, 9, 27);
  mockStatements = [savedStatement("PS-BREAKDOWN", "draft", date, date, {
    lineItemIds: items.map(item => item.id), subtotalCents: 13000, adjustmentCents: -500, totalCents: 12500,
  })];
  const initial = getDocs.getMockImplementation();
  getDocs.mockImplementation(async ref => ref.endsWith("technicianPayLineItems") ? docs(items) : initial(ref));
  await openStatements();
  fireEvent.click(screen.getByRole("button", { name: "Inspect" }));
  const dialog = within(await screen.findByRole("dialog", { name: "PS-BREAKDOWN" }));
  const breakdown = within(await dialog.findByRole("table", { name: "Pay breakdown" }));
  const service = within(breakdown.getByRole("row", { name: /Pool service/ }));
  expect(service.getByText("3 items")).toBeInTheDocument();
  expect(service.getByText("2 × $25.00/stop")).toBeInTheDocument();
  expect(service.getByText("1 × $30.00/stop")).toBeInTheDocument();
  expect(service.getByText("$80.00")).toBeInTheDocument();
  expect(breakdown.getByRole("row", { name: /Training/ })).toHaveTextContent("1 hr 30 min × $20.00/hr");
  expect(breakdown.getByRole("row", { name: /Water tests/ })).toHaveTextContent("2 × $10.00/body");
  expect(breakdown.getByRole("row", { name: /Statement adjustments/ })).toHaveTextContent("-$5.00");
  expect(breakdown.getAllByRole("row").at(-1)).toHaveTextContent("Grand total$125.00");
});

test("bulk creation preserves completed statements and retries only the remaining previews after failure", async () => {
  const error = jest.spyOn(console, "error").mockImplementation(() => {});
  technicianWorkflow.mockResolvedValueOnce(page([line("alex-pay", { serviceStopId: "shared-stop" }), line("blair-pay", { technicianId: "other", technicianName: "Blair", serviceStopId: "shared-stop" })]));
  await openStatements();
  fireEvent.click(screen.getByRole("button", { name: "Generate Previews" }));
  await screen.findByText("Blair");
  const saved = (technicianId, name, ids) => ({ statement: { id: `saved-${technicianId}`, technicianId, technicianName: name,
    statementReference: `PS-${technicianId}`, createdAt: generatedAt, startDate: generatedAt, endDate: generatedAt,
    lineItemIds: ids, status: "draft", totalCents: 5000 } });
  technicianWorkflow.mockResolvedValueOnce(saved("tech", "Alex", ["alex-pay"])).mockRejectedValueOnce(new Error("Second statement interrupted"));
  try {
    fireEvent.click(screen.getByRole("button", { name: "Create Listed Statements" }));
    await screen.findByText(/Created 1 statement\(s\) before stopping/);
    expect(screen.getAllByRole("button", { name: "Create" })).toHaveLength(1);
    expect(screen.getByText("PS-tech")).toBeInTheDocument();
    const summary = within(screen.getByRole("group", { name: "Last previews generated" }));
    expect(summary.getByText("2")).toBeInTheDocument();
    expect(summary.getByText("$100.00")).toBeInTheDocument();
    expect(summary.getByText("1")).toBeInTheDocument();
    const failedRequest = technicianWorkflow.mock.calls[2][1];
    technicianWorkflow.mockResolvedValueOnce(saved("other", "Blair", ["blair-pay"]));
    fireEvent.click(screen.getByRole("button", { name: "Create Listed Statements" }));
    await screen.findByText("Created 1 pay statement(s).");
    expect(technicianWorkflow.mock.calls[3]).toEqual(["createPayrollStatement", failedRequest]);
    expect(screen.queryByRole("button", { name: "Create" })).not.toBeInTheDocument();
  } finally { error.mockRestore(); }
});

test("large technician groups split without losing any earnings or deductions", () => {
  const items = Array.from({ length: 805 }, (_, i) => line(String(i), { serviceStopId: "shared-stop", totalAmountCents: i === 804 ? -500 : 5000 }));
  const groups = buildStatementCandidateGroups(items);
  expect(groups.map(group => group.lineItems.length)).toEqual([400, 400, 5]);
  expect(groups.map(group => [group.part, group.partCount])).toEqual([[1, 3], [2, 3], [3, 3]]);
  expect(new Set(groups.flatMap(group => group.lineItems.map(item => item.id))).size).toBe(805);
  expect(groups.reduce((sum, group) => sum + group.subtotalCents, 0)).toBe(804 * 5000 - 500);
  expect(statementPreviewSummary(items)).toEqual({ technicianCount: 1, totalAmountCents: 804 * 5000 - 500, stopCount: 1 });
});

test("outstanding statements cover every date and preview dates do not reload the list", async () => {
  const oldDate = new Date(2024, 3, 8);
  mockStatements = [
    savedStatement("PS-OLD-DRAFT", "draft", oldDate),
    savedStatement("PS-OLD-APPROVED", "approved", oldDate),
    savedStatement("PS-OLD-EXPORTED", "exported", oldDate),
    savedStatement("PS-READY", "readyForReview", new Date()),
    savedStatement("PS-PAID", "paid", oldDate),
    savedStatement("PS-LEGACY-PAID", "approved", oldDate, oldDate, { paidAt: new Date() }),
    savedStatement("PS-VOIDED", "voided", oldDate),
  ];
  await openStatements();
  const outstanding = within(screen.getByRole("region", { name: "Outstanding Statements" }));
  expect(outstanding.getByText("Showing 4 of 4 statements.")).toBeInTheDocument();
  expect(outstanding.getByRole("link", { name: "See Statement History" })).toHaveAttribute("href", "/company/payroll?tab=statementHistory");
  fireEvent.change(screen.getByLabelText("Status"), { target: { value: "draft" } });
  expect(outstanding.getByText("Showing 1 of 4 statements.")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Clear Filters" }));
  for (const reference of ["PS-OLD-DRAFT", "PS-OLD-APPROVED", "PS-OLD-EXPORTED", "PS-READY"]) {
    expect(screen.getByText(reference)).toBeInTheDocument();
  }
  for (const reference of ["PS-PAID", "PS-LEGACY-PAID", "PS-VOIDED"]) {
    expect(screen.queryByText(reference)).not.toBeInTheDocument();
  }
  fireEvent.change(screen.getByLabelText("Preview start date"), { target: { value: "2025-10-01" } });
  fireEvent.change(screen.getByLabelText("Preview end date"), { target: { value: "2025-10-31" } });
  expect(screen.getByText("PS-OLD-DRAFT")).toBeInTheDocument();
  expect(statementQueries()).toEqual([[["status", "in", ["draft", "readyForReview", "approved", "exported"]]]]);
  expect(screen.queryByRole("option", { name: "Paid" })).not.toBeInTheDocument();
});

test("statement history opens directly and filters paid statements by the overlapping pay period", async () => {
  const october = new Date(2025, 9, 1);
  const octoberEnd = new Date(2025, 9, 31, 23, 59, 59);
  const november = new Date(2025, 10, 1);
  const septemberEnd = new Date(2025, 8, 30);
  mockStatements = [
    savedStatement("PS-SPANS-BOUNDARY", "paid", septemberEnd, october),
    savedStatement("PS-LEGACY-PAID", "approved", octoberEnd, octoberEnd, {
      paidAt: november, notes: "Reviewed with Alex", paidNotes: "Check collected",
    }),
    savedStatement("PS-NOVEMBER", "paid", november),
    savedStatement("PS-SEPTEMBER", "paid", septemberEnd),
    savedStatement("PS-OPEN", "approved", october),
  ];
  mockManage = false;
  renderPayroll("/company/payroll?tab=statementHistory");
  expect(screen.getByRole("heading", { name: "Statement History" })).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Pay period from"), { target: { value: "2025-10-01" } });
  fireEvent.change(screen.getByLabelText("Pay period through"), { target: { value: "2025-10-31" } });
  expect(await screen.findByText("PS-SPANS-BOUNDARY")).toBeInTheDocument();
  expect(screen.getByText("PS-LEGACY-PAID")).toBeInTheDocument();
  for (const reference of ["PS-NOVEMBER", "PS-SEPTEMBER", "PS-OPEN"]) {
    expect(screen.queryByText(reference)).not.toBeInTheDocument();
  }
  expect(statementQueries().at(-1)).toEqual([["startDate", "<", november], ["endDate", ">=", october]]);
  expect(screen.queryByRole("button", { name: /Generate Previews|Mark Paid|Approve/ })).not.toBeInTheDocument();
  fireEvent.click(within(screen.getByRole("row", { name: /PS-LEGACY-PAID/ })).getByRole("button", { name: "Inspect" }));
  const detail = await screen.findByRole("dialog", { name: "PS-LEGACY-PAID" });
  expect(within(detail).getByText("Paid")).toBeInTheDocument();
  expect(within(detail).queryByRole("button", { name: /Approve|Mark Paid/ })).not.toBeInTheDocument();
  const notes = within(await within(detail).findByRole("region", { name: "Statement Notes" }));
  expect(notes.getByText("Reviewed with Alex")).toBeInTheDocument();
  expect(notes.queryByRole("textbox")).not.toBeInTheDocument();
  expect(within(detail).getByText(/Check collected/)).toBeInTheDocument();
});

test("payroll managers can save and reopen notes on paid statements", async () => {
  const now = new Date();
  mockStatements = [savedStatement("PS-PAID-NOTES", "paid", now, now, { notes: "Original note", paidNotes: "Paid by check" })];
  const update = jest.fn((_ref, fields) => { mockStatements = [{ ...mockStatements[0], ...fields }]; });
  runTransaction.mockImplementationOnce(async (_db, callback) => callback({
    get: async () => ({ data: () => mockStatements[0] }), update,
  }));
  renderPayroll("/company/payroll?tab=statementHistory");
  fireEvent.click(await screen.findByRole("button", { name: "Inspect" }));
  const detail = within(await screen.findByRole("dialog", { name: "PS-PAID-NOTES" }));
  const field = await detail.findByRole("textbox", { name: "Statement Notes" });
  expect(field).toHaveValue("Original note");
  fireEvent.change(field, { target: { value: "Added filter cleaning.\nConfirmed with Alex." } });
  fireEvent.click(detail.getByRole("button", { name: "Save Notes" }));
  await screen.findByText("Statement notes saved.");
  expect(update).toHaveBeenCalledWith("companies/company/technicianPayStatements/PS-PAID-NOTES", { notes: "Added filter cleaning.\nConfirmed with Alex." });
  expect(detail.getByText(/Paid by check/)).toBeInTheDocument();
  fireEvent.click(detail.getByRole("button", { name: "Close" }));
  fireEvent.change(screen.getByRole("searchbox", { name: "Search" }), { target: { value: "Confirmed with Alex" } });
  fireEvent.click(screen.getByRole("button", { name: "Inspect" }));
  expect(await screen.findByRole("textbox", { name: "Statement Notes" })).toHaveValue("Added filter cleaning.\nConfirmed with Alex.");
});

test("a concurrent statement note edit is preserved and the local draft stays in the editor", async () => {
  const now = new Date();
  mockStatements = [savedStatement("PS-NOTES", "approved", now, now, { notes: "Original note" })];
  const update = jest.fn();
  runTransaction.mockImplementationOnce(async (_db, callback) => callback({
    get: async () => ({ data: () => ({ ...mockStatements[0], notes: "Newer note" }) }), update,
  }));
  await openStatements();
  fireEvent.click(screen.getByRole("button", { name: "Inspect" }));
  const detail = within(await screen.findByRole("dialog", { name: "PS-NOTES" }));
  const field = await detail.findByRole("textbox", { name: "Statement Notes" });
  fireEvent.change(field, { target: { value: "My draft" } });
  fireEvent.click(detail.getByRole("button", { name: "Save Notes" }));
  expect(await detail.findByRole("alert")).toHaveTextContent("These notes changed while you were editing.");
  expect(field).toHaveValue("My draft");
  expect(update).not.toHaveBeenCalled();
});

test("recording payment removes a statement from outstanding and makes it available in history", async () => {
  const now = new Date();
  mockStatements = [savedStatement("PS-TO-PAY", "approved", now)];
  technicianWorkflow.mockImplementationOnce(async (_name, { paidAtMillis }) => {
    mockStatements = [{ ...mockStatements[0], status: "paid", paidAt: paidAtMillis }];
    return { statement: mockStatements[0], lineItems: [] };
  });
  await openStatements();
  fireEvent.click(within(screen.getByRole("row", { name: /PS-TO-PAY/ })).getByRole("button", { name: "Mark Paid" }));
  fireEvent.click(within(screen.getByRole("form", { name: "Mark Paid" })).getByRole("button", { name: "Mark Paid" }));
  expect(await screen.findByText("No outstanding statements.")).toBeInTheDocument();
  expect(technicianWorkflow).toHaveBeenCalledWith("managePayrollStatement",
    expect.objectContaining({ statementId: "PS-TO-PAY", action: "markPaid", expectedRevision: 0 }));
  fireEvent.click(screen.getByRole("link", { name: "See Statement History" }));
  expect(await screen.findByText("PS-TO-PAY")).toBeInTheDocument();
});

test("statement detail edits a line, adds a custom deduction, and removes work with updated totals", async () => {
  const now = new Date();
  const existing = line("Visit pay", { payStatementId: "PS-EDIT" });
  mockStatements = [savedStatement("PS-EDIT", "approved", now, now, { lineItemIds: [existing.id], subtotalCents: 5000 })];
  const initial = getDocs.getMockImplementation();
  getDocs.mockImplementation(async ref => ref.endsWith("technicianPayLineItems") ? docs([existing]) : initial(ref));
  const edited = { ...existing, statementLineDescription: "Corrected visit", totalAmountCents: 6250 };
  const custom = line("custom", { statementLineDescription: "Equipment deduction", payrollSource: "statementCustom", totalAmountCents: -255 });
  const result = (revision, lineItems, changedLine, total) => ({ lineItems, changedLine, statement: {
    ...mockStatements[0], status: "draft", lineItemIds: lineItems.map(item => item.id), lineItemsRevision: revision, subtotalCents: total, totalCents: total,
  } });
  technicianWorkflow.mockResolvedValueOnce(result(1, [edited], edited, 6250))
    .mockResolvedValueOnce(result(2, [edited, custom], custom, 5995))
    .mockResolvedValueOnce(result(3, [custom], { ...edited, payStatementId: null }, -255));
  await openStatements();
  fireEvent.click(screen.getByRole("button", { name: "Inspect" }));
  const detail = within(await screen.findByRole("dialog", { name: "PS-EDIT" }));
  fireEvent.click(await detail.findByRole("button", { name: "Edit Visit pay" }));
  let form = within(detail.getByRole("form", { name: "Edit line item" }));
  fireEvent.change(form.getByLabelText("Description"), { target: { value: "Corrected visit" } });
  fireEvent.change(form.getByLabelText("Amount (USD)"), { target: { value: "62.50" } });
  fireEvent.click(form.getByRole("button", { name: "Save Item" }));
  expect(await detail.findByRole("button", { name: "Edit Corrected visit" })).toBeEnabled();
  expect(within(detail.getByRole("table", { name: "Pay breakdown" })).getByText("1 × $62.50/item")).toBeInTheDocument();
  expect(detail.getByRole("button", { name: "Approve Statement" })).toBeEnabled();
  expect(technicianWorkflow).toHaveBeenLastCalledWith("managePayrollStatement", expect.objectContaining({
    statementId: "PS-EDIT", action: "editLineItem", lineItemId: "Visit pay", description: "Corrected visit", amountCents: 6250, expectedRevision: 0,
  }));

  fireEvent.click(detail.getByRole("button", { name: "Add Custom Item" }));
  form = within(detail.getByRole("form", { name: "Add custom item" }));
  fireEvent.change(form.getByLabelText("Description"), { target: { value: "Equipment deduction" } });
  fireEvent.change(form.getByLabelText("Amount (USD)"), { target: { value: "-2.555" } });
  fireEvent.click(form.getByRole("button", { name: "Add Item" }));
  expect(form.getByRole("alert")).toHaveTextContent("up to two decimal places");
  fireEvent.change(form.getByLabelText("Amount (USD)"), { target: { value: "-2.55" } });
  fireEvent.click(form.getByRole("button", { name: "Add Item" }));
  expect(await detail.findByRole("button", { name: "Edit Equipment deduction" })).toBeEnabled();
  expect(within(detail.getByRole("table", { name: "Pay breakdown" })).getByRole("row", { name: /Grand total/ })).toHaveTextContent("$59.95");
  expect(technicianWorkflow).toHaveBeenLastCalledWith("managePayrollStatement", expect.objectContaining({
    action: "addLineItem", description: "Equipment deduction", amountCents: -255, expectedRevision: 1,
  }));

  fireEvent.click(detail.getByRole("button", { name: "Remove Corrected visit" }));
  form = within(detail.getByRole("form", { name: "Remove line item" }));
  expect(form.getByText(/return to the payroll line items list/)).toBeInTheDocument();
  fireEvent.click(form.getByRole("button", { name: "Remove Item" }));
  await act(async () => { await technicianWorkflow.mock.results.at(-1).value; });
  expect(detail.queryByRole("button", { name: "Remove Corrected visit" })).not.toBeInTheDocument();
  expect(technicianWorkflow).toHaveBeenLastCalledWith("managePayrollStatement", expect.objectContaining({
    action: "removeLineItem", lineItemId: "Visit pay", expectedRevision: 2,
  }));
});

test("payroll readers cannot generate previews", async () => {
  mockManage = false;
  await openStatements();
  expect(screen.getByRole("button", { name: "Generate Previews" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Generate Previews" })).toHaveAccessibleDescription("You need Manage Payroll access to generate statement previews.");
  expect(technicianWorkflow).not.toHaveBeenCalled();
});
