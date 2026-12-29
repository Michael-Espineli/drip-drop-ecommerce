import React, { act } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { Toaster } from "react-hot-toast";
import { getDocs, getDoc, getDocFromServer, getCountFromServer, onSnapshot, writeBatch, updateDoc, runTransaction } from "firebase/firestore";
import { Context } from "../../../context/AuthContext";
import { technicianWorkflow } from "../../../utils/technicianWorkflow";
import { appConfirm } from "../../../utils/appDialog";
import Payroll from "./Payroll";

jest.mock("../../../context/AuthContext", () => ({ Context: require("react").createContext({}) }));
jest.mock("../../../utils/config", () => ({ db: {}, functions: {} }));
jest.mock("../../../utils/technicianWorkflow", () => ({ technicianWorkflow: jest.fn() }));
jest.mock("../../../utils/appDialog", () => ({ appConfirm: jest.fn() }));
jest.mock("./PayRequestsPanel", () => () => null);
jest.mock("../../../components/FeatureInfoButton", () => () => null);
const mockCan = jest.fn();
let mockPermissionsReady;
jest.mock("../../../hooks/useCompanyPermissions", () => () => ({ can: mockCan, permissionsReady: mockPermissionsReady }));
jest.mock("firebase/firestore", () => ({
  collection: (_, ...parts) => parts.join("/"), doc: (_, ...parts) => parts.join("/"), query: ref => ref,
  where: jest.fn(), orderBy: jest.fn(), startAfter: jest.fn(), limit: jest.fn(), documentId: jest.fn(),
  getDocs: jest.fn(), getDoc: jest.fn(), getDocFromServer: jest.fn(), getCountFromServer: jest.fn(), writeBatch: jest.fn(),
  updateDoc: jest.fn(), setDoc: jest.fn(), runTransaction: jest.fn(), onSnapshot: jest.fn(() => () => {}),
}));

const line = (id, extra = {}) => ({ id, source: "serviceStopTask", totalAmountCents: 0, calculationStatus: "calculated",
  completedDate: new Date(), technicianId: "tech", technicianName: "Alex", taskName: id, ...extra });
const mockCommit = jest.fn();
const mockUpdate = jest.fn();
let mockLines;
beforeAll(() => { window.matchMedia = jest.fn(() => ({ matches: false })); });
beforeEach(() => {
  jest.clearAllMocks();
  mockCan.mockReturnValue(true);
  mockPermissionsReady = true;
  mockCommit.mockResolvedValue(undefined);
  writeBatch.mockReturnValue({ update: mockUpdate, commit: mockCommit });
  getDoc.mockResolvedValue({ exists: () => false });
  getDocFromServer.mockResolvedValue({ data: () => null });
  onSnapshot.mockImplementation(() => () => {});
  getCountFromServer.mockImplementation(async () => ({ data: () => ({ count: mockLines.length }) }));
  getDocs.mockImplementation(async ref => ({ docs: ref.endsWith("technicianPayLineItems") ? mockLines.map(data => ({ id: data.id, data: () => data })) : [] }));
  appConfirm.mockResolvedValue(true);
  technicianWorkflow.mockImplementation(async (name, { lineItemIds }) => {
    if (name === "approvePayrollDateRange") return { approvedLineItemIds: [], clearedLineItemIds: [], updates: [], processedCount: 0, needsReviewCount: 0, nextCursor: null };
    if (name === "previewPayrollStatements") return { lineItems: mockLines.filter(item => item.calculationStatus === "approved" && Number(item.totalAmountCents) !== 0), processedCount: mockLines.length, skippedCount: 0, nextCursor: null, generatedAtMillis: Date.now() };
    return { clearedLineItemIds: lineItemIds,
      updates: lineItemIds.map(id => ({ id, calculationStatus: "voided", voidedAtMillis: Date.now(), voidedByUserId: "owner", voidReason: "adminVoided" })) };
  });
  mockLines = [line("included-task"), line("missing-setup", { calculationStatus: "needsReview" }), line("payable", { totalAmountCents: 5000 }),
    line("statement-task", { payStatementId: "statement" }), line("service-pay", { source: "serviceStop", totalAmountCents: 8000 })];
});

const openPayroll = async (context = {}) => {
  render(<><MemoryRouter initialEntries={["/company/payroll?tab=lineItems"]}>
    <Context.Provider value={{ recentlySelectedCompany: "company", user: { uid: "owner" }, setPayrollEnabled: jest.fn(), ...context }}><Payroll /></Context.Provider>
  </MemoryRouter><Toaster /></>);
  await screen.findByText("included-task");
};

test("page totals cover the filtered range and navigation reuses the count", async () => {
  getCountFromServer.mockResolvedValue({ data: () => ({ count: 305 }) });
  mockLines = Array.from({ length: 101 }, (_, index) => line(index === 0 ? "included-task" : `review-${index}`, {
    calculationStatus: "needsReview", totalAmountCents: 1000,
  }));
  await openPayroll();
  expect(await screen.findByText("Page 1 of 4")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  expect(await screen.findByText("Page 2 of 4")).toBeInTheDocument();
  expect(getCountFromServer).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Previous" }));
  expect(await screen.findByText("Page 1 of 4")).toBeInTheDocument();
  expect(getCountFromServer).toHaveBeenCalledTimes(1);
  mockLines = [];
  getCountFromServer.mockResolvedValueOnce({ data: () => ({ count: 0 }) });
  fireEvent.change(screen.getByLabelText("Status"), { target: { value: "all" } });
  expect(await screen.findByText("Page 0 of 0")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
  expect(getCountFromServer).toHaveBeenCalledTimes(2);
});

test("explicit statement preview generation shows daily totals beside work", async () => {
  mockLines = [line("included-task"),
    line("Monday service", { source: "serviceStop", calculationStatus: "approved", completedDate: new Date(2026, 9, 26, 9), totalAmountCents: 5000, customerName: "Oak residence" }),
    line("Monday task", { calculationStatus: "approved", completedDate: new Date(2026, 9, 26, 10), totalAmountCents: 1500, customerName: "Oak residence" }),
    line("Tuesday service", { source: "serviceStop", calculationStatus: "approved", completedDate: new Date(2026, 9, 27, 9), totalAmountCents: 8000, customerName: "Pine residence" })];
  await openPayroll();
  fireEvent.click(screen.getByRole("button", { name: "Statements" }));
  fireEvent.click(await screen.findByRole("button", { name: "Generate Previews" }));
  fireEvent.click(await screen.findByRole("button", { name: "Inspect" }));
  const preview = await screen.findByRole("dialog", { name: "Alex Statement Preview" });
  const sidebar = within(preview).getByRole("complementary", { name: "Pay by day" });
  expect(within(sidebar).getByText("$65.00")).toBeInTheDocument();
  expect(within(sidebar).getByText("$80.00")).toBeInTheDocument();
  expect(within(sidebar).getAllByText("$145.00")).toHaveLength(3);
  fireEvent.click(within(preview).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
});

test("clear page reviews only eligible zero tasks and removes them after server success", async () => {
  await openPayroll();
  expect(screen.getByText("2 $0 task line(s) on this page")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Clear $0 tasks on page" }));
  await waitFor(() => expect(technicianWorkflow).toHaveBeenCalledWith("clearZeroDollarPayrollTasks", { companyId: "company", lineItemIds: ["included-task", "missing-setup"] }));
  await waitFor(() => expect(screen.queryByText("included-task")).not.toBeInTheDocument());
  expect(screen.getByText("payable")).toBeInTheDocument();
  expect(screen.getByText("statement-task")).toBeInTheDocument();
  expect(screen.getByText("service-pay")).toBeInTheDocument();
  expect(mockUpdate).not.toHaveBeenCalled(); expect(updateDoc).not.toHaveBeenCalled();
});

test("Approve All walks every server page, keeps progress open, and uses the selected dates and technician", async () => {
  const initial = getDocs.getMockImplementation();
  getDocs.mockImplementation(async ref => ref.endsWith("/companyUsers")
    ? { docs: [{ id: "tech", data: () => ({ userId: "tech", userName: "Alex" }) }] } : initial(ref));
  const responses = [];
  technicianWorkflow.mockImplementation((name) => {
    expect(name).toBe("approvePayrollDateRange");
    return new Promise(resolve => responses.push(resolve));
  });
  await openPayroll();
  fireEvent.change(screen.getByLabelText("Payroll start date"), { target: { value: "2026-10-01" } });
  fireEvent.change(screen.getByLabelText("Payroll end date"), { target: { value: "2026-10-31" } });
  await screen.findByText("included-task");
  fireEvent.change(screen.getByLabelText("Technician"), { target: { value: "tech" } });
  await screen.findByText("included-task");
  expect(screen.getByRole("button", { name: "Generate Previews" })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "Approve All" }));
  const progress = await screen.findByRole("dialog", { name: "Approving payroll" });
  expect(progress).toHaveAccessibleDescription("Checking all payroll line items in the selected date range.");
  const scope = { companyId: "company", startDateMillis: new Date("2026-10-01T00:00:00").getTime(),
    endDateExclusiveMillis: new Date("2026-11-01T00:00:00").getTime(), technicianId: "tech" };
  expect(technicianWorkflow).toHaveBeenNthCalledWith(1, "approvePayrollDateRange", { ...scope, cursor: null });
  fireEvent.keyDown(progress, { key: "Escape" });
  expect(screen.getByRole("dialog", { name: "Approving payroll" })).toBeInTheDocument();
  const firstUpdates = [{ id: "included-task", calculationStatus: "voided", voidedAtMillis: Date.now() },
    { id: "payable", calculationStatus: "approved", approvedAtMillis: Date.now() },
    { id: "service-pay", calculationStatus: "approved", approvedAtMillis: Date.now() }];
  const cursor = { id: "page-1", seconds: 1790812800, nanoseconds: 0 };
  await act(async () => {
    mockLines = mockLines.map(item => ({ ...item, ...firstUpdates.find(update => update.id === item.id) }));
    responses[0]({ approvedLineItemIds: ["payable", "service-pay"], clearedLineItemIds: ["included-task"], updates: firstUpdates,
      processedCount: 200, needsReviewCount: 1, nextCursor: cursor });
  });
  expect(technicianWorkflow).toHaveBeenNthCalledWith(2, "approvePayrollDateRange", { ...scope, cursor });
  expect(screen.getByRole("dialog", { name: "Approving payroll" })).toHaveAccessibleDescription(/Checked 200 line\(s\)\. Approved 2; cleared 1/);
  await act(async () => { responses[1]({ approvedLineItemIds: ["beyond-loaded-page"], clearedLineItemIds: [], updates: [], processedCount: 1, needsReviewCount: 0, nextCursor: null }); });
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Approving payroll" })).not.toBeInTheDocument());
  expect(mockUpdate).not.toHaveBeenCalled();
  expect(screen.getByText("missing-setup")).toBeInTheDocument();
  expect(await screen.findByText(/Approved 3 payroll line item\(s\) across the selected date range\. Cleared 1.*1 item\(s\) still need review/)).toBeInTheDocument();
  expect(within(screen.getByRole("row", { name: /payable/ })).getByRole("button", { name: "Approve" })).toHaveAccessibleDescription("This line item has already been approved.");
});

test("single clear, cancellation, permission denial, and stale server rejection preserve review state", async () => {
  mockLines.push(line("missing-service-rate", { source: "serviceStop", calculationStatus: "needsReview", notes: "No active technician rate matches this pay item." }));
  await openPayroll();
  const row = screen.getByRole("row", { name: /missing-setup/ });
  const markPaid = within(row).getByRole("button", { name: "Mark Paid" });
  expect(markPaid).toBeDisabled();
  const zeroReason = "$0 tasks do not require payment. Use Clear $0 to remove this task from the queue.";
  expect(markPaid).toHaveAccessibleDescription(zeroReason);
  expect(within(row).getByTitle(zeroReason)).toContainElement(markPaid);
  const reviewRow = screen.getByRole("row", { name: /missing-service-rate/ });
  expect(within(reviewRow).getByRole("button", { name: "Approve" })).toHaveAccessibleDescription("Resolve this line item's payroll review before approving it. No active technician rate matches this pay item.");
  appConfirm.mockResolvedValueOnce(false);
  fireEvent.click(within(row).getByRole("button", { name: "Clear $0" }));
  await waitFor(() => expect(appConfirm).toHaveBeenCalled());
  expect(technicianWorkflow).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  let failClear;
  technicianWorkflow.mockReturnValueOnce(new Promise((_, reject) => { failClear = reject; }));
  fireEvent.click(within(row).getByRole("button", { name: "Clear $0" }));
  expect(await screen.findByRole("dialog", { name: "Clearing $0 tasks" })).toHaveAccessibleDescription("Please wait while the $0 task pay lines are cleared.");
  await act(async () => { failClear(new Error("Amount changed; reload")); });
  expect(await screen.findByText("Amount changed; reload")).toBeInTheDocument();
  expect(screen.queryByRole("dialog", { name: "Clearing $0 tasks" })).not.toBeInTheDocument();
  expect(screen.getByText("missing-setup")).toBeInTheDocument();
});

test("payroll readers cannot invoke zero task cleanup", async () => {
  mockCan.mockReturnValue(false);
  await openPayroll();
  expect(screen.getByRole("button", { name: "Clear $0 tasks on page" })).toBeDisabled();
  const reason = "Your account cannot clear payroll tasks. Ask the company owner to enable Manage Payroll for your role.";
  expect(screen.getByRole("button", { name: "Clear $0 tasks on page" })).toHaveAccessibleDescription(reason);
  expect(screen.getByRole("status")).toHaveTextContent(reason);
  expect(screen.getByRole("button", { name: "Approve All" })).toBeDisabled();
  expect(technicianWorkflow).not.toHaveBeenCalled();
});

const inspectLine = async name => {
  const row = screen.getByRole("row", { name });
  fireEvent.click(within(row).getByRole("button", { name: "Inspect" }));
  return screen.findByRole("dialog", { name: "Payroll Line Detail" });
};

test("inspection can change the pay type and enter a fixed amount on an approved, unpaid service line", async () => {
  const item = line("water-service", { source: "serviceStop", serviceStopId: "stop", payTypeId: "regular",
    totalAmountCents: 1800, calculationStatus: "approved", approvedAt: new Date() });
  mockLines.push(item);
  const read = getDocs.getMockImplementation();
  getDocs.mockImplementation(ref => ref.endsWith("companyPayTypes")
    ? Promise.resolve({ docs: [{ id: "repair", data: () => ({ name: "Repair Visit" }) },
      { id: "inactive", data: () => ({ name: "Inactive Type", isActive: false }) }] }) : read(ref));
  const updated = { ...item, id: "replacement", source: "manualAdjustment", totalAmountCents: 4251,
    payTypeId: "repair", payTypeName: "Repair Visit", calculationStatus: "calculated", approvedAt: null };
  technicianWorkflow.mockResolvedValueOnce({ lineItemId: updated.id });
  getDocFromServer.mockResolvedValueOnce({ data: () => updated });

  await openPayroll();
  const dialog = within(await inspectLine(/water-service/));
  fireEvent.click(dialog.getByRole("button", { name: "Edit pay" }));
  expect(dialog.getByText(/back for approval/)).toBeVisible();
  await dialog.findByRole("option", { name: "Repair Visit" });
  expect(dialog.queryByRole("option", { name: "Inactive Type" })).not.toBeInTheDocument();
  fireEvent.change(dialog.getByLabelText("Pay type"), { target: { value: "repair" } });
  const amount = dialog.getByLabelText("Amount (USD)");
  fireEvent.change(amount, { target: { value: "42.511" } });
  fireEvent.click(dialog.getByRole("button", { name: "Save pay" }));
  expect(await dialog.findByRole("alert")).toHaveTextContent("up to two decimal places");
  expect(technicianWorkflow).not.toHaveBeenCalled();
  fireEvent.change(amount, { target: { value: "42.51" } });
  fireEvent.click(dialog.getByRole("button", { name: "Save pay" }));
  expect(await screen.findByText("$42.51")).toBeVisible();
  const refreshed = within(screen.getByRole("dialog", { name: "Payroll Line Detail" }));
  expect(refreshed.getByText("Calculated")).toBeVisible();
  expect(refreshed.getByText("Repair Visit")).toBeVisible();
  expect(technicianWorkflow).toHaveBeenCalledWith("updatePayrollLinePay", {
    companyId: "company", lineItemId: item.id, payTypeId: "repair", amountCents: 4251,
    expected: { payTypeId: "regular", technicianId: "tech", totalAmountCents: 1800, calculationStatus: "approved" },
  });
});

test("inspection shows the review reason and saves a note without exposing the stored record", async () => {
  const item = mockLines.find(line => line.id === "missing-setup");
  Object.assign(item, { serviceStopId: "internal-stop-id", customerName: "Oak residence",
    calculationNotes: "No active technician rate matches this pay item.", adminReviewNotes: "Original note",
    internalDebugField: "raw-value-that-should-stay-hidden" });
  const update = jest.fn();
  runTransaction.mockImplementationOnce((_, action) => action({
    get: async () => ({ data: () => ({ ...item, adminReviewNotes: "Original note\nAnother manager's note" }) }), update,
  }));

  await openPayroll();
  const dialog = within(await inspectLine(/missing-setup/));
  expect(dialog.getByText(item.calculationNotes)).toBeVisible();
  expect(dialog.getByText("Oak residence")).toBeVisible();
  expect(dialog.getByRole("link", { name: "Open service stop" })).toHaveAttribute("href", "/company/serviceStops/detail/internal-stop-id");
  expect(dialog.queryByText(/raw firestore data|copy json|raw-value-that-should-stay-hidden/i)).toBeNull();

  fireEvent.change(dialog.getByLabelText("Add a review note"), { target: { value: "  Checking the rate for this visit.  " } });
  fireEvent.click(dialog.getByRole("button", { name: "Save review note" }));
  expect(await dialog.findByRole("status")).toHaveTextContent("Review note saved.");
  expect(update).toHaveBeenCalledWith("companies/company/technicianPayLineItems/missing-setup", {
    adminReviewNotes: "Original note\nAnother manager's note\nChecking the rate for this visit.",
  });
  expect(dialog.getByText(/Checking the rate for this visit/)).toBeVisible();
});

test("inspection retains the draft when another reviewer has already resolved the line", async () => {
  const item = mockLines.find(line => line.id === "missing-setup");
  const update = jest.fn();
  runTransaction.mockImplementationOnce((_, action) => action({
    get: async () => ({ data: () => ({ ...item, calculationStatus: "voided" }) }), update,
  }));

  await openPayroll();
  const dialog = within(await inspectLine(/missing-setup/));
  const note = dialog.getByLabelText("Add a review note");
  fireEvent.change(note, { target: { value: "Check task pay." } });
  fireEvent.click(dialog.getByRole("button", { name: "Save review note" }));
  expect(await dialog.findByRole("alert")).toHaveTextContent("This line changed while you were reviewing it.");
  expect(note).toHaveValue("Check task pay.");
  expect(update).not.toHaveBeenCalled();
});

test("inspection recalculates stop pay and shows the confirmed amount when review resolves", async () => {
  const item = mockLines.find(line => line.id === "missing-setup");
  Object.assign(item, { source: "serviceStop", payrollSource: "serviceStop", serviceStopTaskId: null, jobTaskId: null, sourceTaskId: null });
  item.serviceStopId = "stop";
  const recalculated = { ...item, totalAmountCents: 4250, rateAmountCents: 4250, rateType: "flatPerTask", calculationStatus: "calculated" };
  getDocFromServer.mockResolvedValueOnce({ data: () => item }).mockResolvedValueOnce({ data: () => recalculated });
  technicianWorkflow.mockImplementationOnce(async () => {
    mockLines = mockLines.map(line => line.id === item.id ? recalculated : line);
    return { needsReviewCount: 0 };
  });

  await openPayroll();
  const dialog = within(await inspectLine(/missing-setup/));
  fireEvent.click(dialog.getByRole("button", { name: "Recalculate stop pay" }));
  expect(await dialog.findByRole("status")).toHaveTextContent("Payroll line updated.");
  expect(technicianWorkflow).toHaveBeenCalledWith("refreshServiceStopPayroll", { companyId: "company", serviceStopId: "stop" });
  expect(dialog.getByText("Calculated")).toBeVisible();
  expect(dialog.getAllByText("$42.50")).toHaveLength(2);
  expect(dialog.getByRole("button", { name: "Approve" })).toBeEnabled();
});

test("approval from inspection checks the current pay amount before writing", async () => {
  const item = mockLines.find(line => line.id === "payable");
  Object.assign(item, { source: "serviceStop", payrollSource: "serviceStop", serviceStopTaskId: null, jobTaskId: null, sourceTaskId: null });
  const update = jest.fn();
  runTransaction.mockImplementationOnce((_, action) => action({
    get: async () => ({ data: () => ({ ...item, totalAmountCents: 5500 }) }), update,
  }));
  const consoleError = jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    await openPayroll();
    const dialog = within(await inspectLine(/payable/));
    fireEvent.click(dialog.getByRole("button", { name: "Approve" }));
    expect(await screen.findByText(/This line changed while you were reviewing it/)).toBeInTheDocument();
    expect(update).not.toHaveBeenCalled();
    expect(dialog.getByText("Calculated")).toBeVisible();
  } finally {
    consoleError.mockRestore();
  }
});

test("inspection confirms zero task clearance in place and shows the voided status", async () => {
  await openPayroll();
  const dialog = within(await inspectLine(/missing-setup/));
  fireEvent.click(dialog.getByRole("button", { name: "Clear $0" }));
  expect(technicianWorkflow).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole("button", { name: "Confirm clear $0" }));
  expect(await dialog.findByRole("status")).toHaveTextContent("Task cleared.");
  expect(dialog.getByText("Voided")).toBeVisible();
  expect(technicianWorkflow).toHaveBeenCalledWith("clearZeroDollarPayrollTasks", { companyId: "company", lineItemIds: ["missing-setup"] });
});

test("inspection lets payroll readers review a line without changing it", async () => {
  mockCan.mockImplementation(permission => permission === "420");
  const item = mockLines.find(line => line.id === "missing-setup");
  item.serviceStopId = "stop";
  await openPayroll();
  const dialog = within(await inspectLine(/missing-setup/));
  expect(dialog.getByRole("button", { name: "Refresh line" })).toBeEnabled();
  expect(dialog.queryByLabelText("Add a review note")).toBeNull();
  expect(dialog.queryByRole("button", { name: /clear|approve|mark paid|recalculate/i })).toBeNull();
});

test.each([
  ["company owner", { companyOwnerId: "owner" }],
  ["owner role", { companyUserAccess: { roleName: "Owner" } }],
  ["admin role", { companyUserAccess: { roleName: "Admin" } }],
  ["manager role", { companyUserAccess: { roleName: "Manager" } }],
])("%s can clear zero tasks even when a legacy role lacks permission 424", async (_, context) => {
  mockCan.mockReturnValue(false);
  await openPayroll(context);
  const panel = screen.getByRole("region", { name: "Clear zero-dollar payroll tasks" });
  const clear = within(panel).getByRole("button", { name: "Clear $0 tasks on page" });
  expect(clear).toBeEnabled();
  fireEvent.click(clear);
  await waitFor(() => expect(technicianWorkflow).toHaveBeenCalledWith("clearZeroDollarPayrollTasks", { companyId: "company", lineItemIds: expect.arrayContaining(["included-task", "missing-setup"]) }));
  await waitFor(() => expect(screen.queryByText("included-task")).not.toBeInTheDocument());
});

test("cleanup waits for loaded permissions and shows the loading reason beside the button", async () => {
  mockPermissionsReady = false;
  await openPayroll({ companyOwnerId: "owner" });
  expect(screen.getByRole("button", { name: "Clear $0 tasks on page" })).toBeDisabled();
  expect(screen.getByRole("status")).toHaveTextContent("Payroll permissions are still loading. Please wait.");
  expect(technicianWorkflow).not.toHaveBeenCalled();
});

test("Approve All remains available when the displayed page contains only Needs Review items", async () => {
  mockLines = [line("included-task", { calculationStatus: "needsReview" })];
  await openPayroll();
  expect(screen.getByRole("button", { name: "Approve All" })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "Approve All" }));
  expect(await screen.findByText(/Approved 0 payroll line item\(s\) across the selected date range/)).toBeInTheDocument();
  expect(technicianWorkflow).toHaveBeenCalledWith("approvePayrollDateRange", expect.objectContaining({ cursor: null }));
});

test("interrupted range approval closes progress, retains completed updates, and allows a fresh retry", async () => {
  const consoleError = jest.spyOn(console, "error").mockImplementation(() => {});
  let call = 0;
  technicianWorkflow.mockImplementation(async () => {
    call += 1;
    if (call === 2) throw new Error("Connection interrupted");
    if (call === 1) {
      mockLines = mockLines.map(item => item.id === "payable" ? { ...item, calculationStatus: "approved", approvedAt: new Date() } : item);
      return { approvedLineItemIds: ["payable"], clearedLineItemIds: [], updates: [{ id: "payable", calculationStatus: "approved", approvedAtMillis: Date.now() }],
        processedCount: 200, needsReviewCount: 0, nextCursor: { id: "page-1", seconds: 1790812800, nanoseconds: 0 } };
    }
    return { approvedLineItemIds: [], clearedLineItemIds: [], updates: [], processedCount: 1, needsReviewCount: 0, nextCursor: null };
  });
  try {
    await openPayroll();
    fireEvent.click(screen.getByRole("button", { name: "Approve All" }));
    expect(await screen.findByText(/Could not finish all approvals\. Confirmed 1 approved line\(s\)/)).toHaveTextContent("Completed changes are kept");
    expect(screen.queryByRole("dialog", { name: "Approving payroll" })).not.toBeInTheDocument();
    await screen.findByText("payable");
    expect(within(screen.getByRole("row", { name: /payable/ })).getByRole("button", { name: "Approve" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Approve All" }));
    await screen.findByText(/Approved 0 payroll line item\(s\) across the selected date range/);
    expect(technicianWorkflow).toHaveBeenNthCalledWith(3, "approvePayrollDateRange", expect.objectContaining({ cursor: null }));
  } finally { consoleError.mockRestore(); }
});

const backfillCompany = "com_b0a2fcda-6eb8-4024-8703-23aa6c53f78e";
const backfillUser = { uid: "tFkiKf61vdgcUD3wR6CP6qf30od2", email: "michaelespineli@murdockpoolservice.com", emailVerified: false };
const openBackfillPayroll = () => openPayroll({ recentlySelectedCompany: backfillCompany, user: backfillUser });
const payableStop = {
  stopId: "one", title: "Pool visit", serviceDate: "2026-11-05", technicianName: "Alex", customerName: "Oak house",
  version: "preview-version", blockedReason: "", selectedTaskIds: [],
  tasks: [{ id: "clean", title: "Clean filter", reason: "" }, { id: "open", title: "Brush", reason: "" }],
  pay: { lineItems: [{ id: "visit-pay", totalAmountCents: 5000, title: "Visit pay" }], conflictLineItemIds: [] },
};
const recorded = { ...payableStop, finishedTaskCount: 1, status: "recorded", errorMessages: [],
  pay: { ...payableStop.pay, lineItems: [{ id: "recorded-pay", totalAmountCents: 6200, title: "Recorded payroll line" }] } };

test.each([
  ["another verified administrator", { uid: "manager", email: "manager@example.test", emailVerified: true }, backfillCompany],
  ["another account with a matching email", { ...backfillUser, uid: "another-account" }, backfillCompany],
  ["the designated account with a changed email", { ...backfillUser, email: "changed@example.test" }, backfillCompany],
  ["the designated account at another company", backfillUser, "other-company"],
])("stop payroll is hidden for %s", async (_description, user, recentlySelectedCompany) => {
  await openPayroll({ recentlySelectedCompany, user, companyOwnerId: user.uid });
  expect(screen.queryByRole("heading", { name: "Finish Unfinished Stops and Generate Payroll" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Preview Payroll" })).not.toBeInTheDocument();
  expect(technicianWorkflow).not.toHaveBeenCalled();
});

test("a saved run with an unreadable status does not disable payroll preview", async () => {
  sessionStorage.setItem(`payroll-stop-completion:${backfillCompany}`, JSON.stringify(["saved-run"]));
  try {
    technicianWorkflow.mockImplementation(async (_name, { action }) => {
      if (action === "preview") return { maxStops: 40, items: [payableStop] };
      throw Object.assign(new Error("Could not read the previous payroll run."), { code: "functions/permission-denied" });
    });
    await openBackfillPayroll();
    expect(await screen.findByText("Could not read the previous payroll run.")).toBeVisible();
    const previewButton = screen.getByRole("button", { name: "Preview Payroll" });
    expect(previewButton).toBeEnabled();
    fireEvent.click(previewButton);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Confirm stop Oak house" }));
    expect(screen.getByRole("button", { name: "Finish Confirmed Stops" })).toBeDisabled();
  } finally {
    sessionStorage.clear();
  }
});

test("stop payroll previews, confirms only selected work, then reloads actual payroll results", async () => {
  sessionStorage.clear();
  const serviceSetupWarning = "The linked service agreement could not be verified. Review the recurring service setup.";
  technicianWorkflow.mockImplementation(async (name, options) => {
    if (options.action === "preview") {
      const selection = options.stops.find(row => row.stopId === payableStop.stopId)?.taskIds || [];
      return { maxStops: 40, items: [{ ...payableStop, serviceSetupWarning, selectedTaskIds: selection },
        { ...payableStop, stopId: "blocked", customerName: "Pine yard", blockedReason: "A service photo is required." }] };
    }
    if (options.action === "finish") return { runId: options.runId, pending: true, items: [] };
    if (options.action === "status") return { runId: options.runId, pending: false, items: [{ ...recorded, serviceSetupWarning }] };
    throw new Error("Unexpected workflow call");
  });
  await openBackfillPayroll();
  const banner = screen.getByRole("region", { name: "Finish Unfinished Stops and Generate Payroll" });
  expect(banner).toHaveTextContent("Only the account michaelespineli@murdockpoolservice.com can see and use this tool.");
  fireEvent.click(screen.getByRole("button", { name: "Preview Payroll" }));
  await screen.findByText("A service photo is required.");
  expect(screen.getByText(/You can still confirm work that was performed/)).toHaveTextContent(serviceSetupWarning);
  expect(screen.getByRole("checkbox", { name: "Confirm stop Oak house" })).toBeEnabled();
  expect(screen.getByRole("checkbox", { name: "Confirm stop Pine yard" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Finish Confirmed Stops" })).toBeDisabled();
  expect(mockCommit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("checkbox", { name: "Confirm stop Oak house" }));
  fireEvent.click(screen.getAllByText("Confirm tasks performed on this stop")[0]);
  fireEvent.click(screen.getAllByLabelText("Clean filter")[0]);
  expect(screen.getByRole("button", { name: "Finish Confirmed Stops" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Update Preview" }));
  const finish = screen.getByRole("button", { name: "Finish Confirmed Stops" });
  await waitFor(() => expect(finish).toBeEnabled());
  const reads = getDocs.mock.calls.filter(([ref]) => ref.endsWith("technicianPayLineItems")).length;
  fireEvent.click(finish);
  await screen.findByText(/Recorded payroll line/);
  expect(screen.getByText(/Service setup warning/)).toHaveTextContent(serviceSetupWarning);
  expect(screen.getByText("$62.00 recorded across 1 confirmed stop(s)")).toBeInTheDocument();
  expect(technicianWorkflow).toHaveBeenCalledWith("managePayrollStopCompletion", expect.objectContaining({
    action: "finish", stops: [{ stopId: "one", version: "preview-version", taskIds: ["clean"] }],
  }));
  await waitFor(() => expect(getDocs.mock.calls.filter(([ref]) => ref.endsWith("technicianPayLineItems"))).toHaveLength(reads + 1));
  expect(mockCommit).not.toHaveBeenCalled();
  sessionStorage.clear();
});

test.each([false, true])("selecting all eligible stops submits bounded batches (interrupted: %s)", async interrupted => {
  sessionStorage.clear();
  const eligible = Array.from({ length: 42 }, (_, index) => ({
    ...payableStop, stopId: `stop-${index}`, customerName: `Customer ${index}`, tasks: [],
  }));
  const blocked = { ...payableStop, stopId: "blocked", blockedReason: "A service photo is required." };
  const runs = new Map();
  technicianWorkflow.mockImplementation(async (_name, { action, runId, stops }) => {
    if (action === "preview") return { maxStops: 40, items: [...eligible, blocked] };
    if (action === "finish") {
      if (interrupted && runs.size === 1) throw new Error("Connection interrupted");
      runs.set(runId, { runId, pending: false, items: stops.map(({ stopId }) => ({
        ...recorded, ...eligible.find(stop => stop.stopId === stopId), status: "recorded",
      })) });
      return { runId, pending: true, items: [] };
    }
    if (runs.has(runId)) return runs.get(runId);
    throw Object.assign(new Error("Run was not created"), { code: "functions/not-found" });
  });

  await openBackfillPayroll();
  fireEvent.click(screen.getByRole("button", { name: "Preview Payroll" }));
  fireEvent.click(await screen.findByRole("button", { name: "Select first 40 stops" }));
  expect(screen.getByText("40 of 42 eligible stops selected")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Select all eligible stops" }));
  expect(screen.getByText("42 of 42 eligible stops selected")).toBeInTheDocument();
  expect(screen.getByRole("checkbox", { name: "Confirm stop Oak house" })).not.toBeChecked();
  const last = screen.getByRole("checkbox", { name: "Confirm stop Customer 41" });
  expect(last).toBeChecked();
  fireEvent.click(last);
  expect(screen.getByText("41 of 42 eligible stops selected")).toBeInTheDocument();
  expect(technicianWorkflow.mock.calls.map(([, options]) => options.action)).toEqual(["preview"]);

  fireEvent.click(screen.getByRole("button", { name: "Finish Confirmed Stops" }));
  const confirmedCount = interrupted ? 40 : 41;
  await screen.findByText(new RegExp(`recorded across ${confirmedCount} confirmed stop`));
  expect(appConfirm).toHaveBeenCalledTimes(1);
  expect(appConfirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("41 selected stop(s) and 0 selected task(s)") }));
  const batches = technicianWorkflow.mock.calls.map(([, options]) => options).filter(options => options.action === "finish");
  expect(batches.map(({ stops }) => stops.length)).toEqual([40, 1]);
  expect(batches.flatMap(({ stops }) => stops)).toEqual(eligible.slice(0, 41).map(({ stopId, version }) => ({ stopId, version, taskIds: [] })));
  expect(JSON.parse(sessionStorage.getItem(`payroll-stop-completion:${backfillCompany}`))).toEqual([...runs.keys()]);
  if (interrupted) {
    expect(screen.getByText(/The server confirmed 40 of 41 stops.*Connection interrupted/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Preview Payroll" })).toBeEnabled();
  }
  sessionStorage.clear();
});

test("reviewing a saved no-pay result edits the finished stop and clears the issue when payroll records the correction", async () => {
  sessionStorage.setItem(`payroll-stop-completion:${backfillCompany}`, "saved-run");
  let stop = { operationStatus: "Finished", completionWorkRequestId: "saved-run", techId: "tech", tech: "Alex", duration: 25,
    serviceDate: new Date("2026-11-05T12:00:00Z"), payrollMode: "custom", manualPayOverrideCents: 0 };
  const emptyPay = { lineItems: [], conflictLineItemIds: [] };
  const listeners = new Map();
  const snapshot = docs => ({ metadata: { fromCache: false, hasPendingWrites: false }, docs });
  const record = (id, data) => ({ id, data: () => data });
  const update = jest.fn((_ref, patch) => { stop = { ...stop, ...patch }; });
  onSnapshot.mockImplementation((ref, options, receive) => {
    if (typeof options === "function") {
      if (ref.endsWith("/main") || ref.endsWith("/companyWide")) options({ exists: () => false });
      else options(snapshot([]));
    } else {
      listeners.set(ref.split("/").pop(), receive);
      receive(snapshot(ref.endsWith("/serviceStops") ? [record("one", stop)] : []));
    }
    return () => {};
  });
  getDocFromServer.mockImplementation(async () => record("one", stop));
  runTransaction.mockImplementation(async (_db, action) => action({ get: async () => record("one", stop), update }));
  technicianWorkflow.mockImplementation(async (name, { runId }) => {
    if (name === "refreshServiceStopPayroll") {
      listeners.get("serviceStops")(snapshot([record("one", stop)]));
      return {};
    }
    return { runId, pending: false, items: [{ ...recorded, status: "noPay", pay: emptyPay }] };
  });

  try {
    await openBackfillPayroll();
    const review = await screen.findByRole("button", { name: "Review payroll issues" });
    expect(screen.getByRole("button", { name: "Line Items" }).compareDocumentPosition(review) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(review);
    const dialog = within(await screen.findByRole("dialog", { name: "Payroll review" }));
    expect(await dialog.findByText("The fixed pay amount is $0.00.")).toBeInTheDocument();
    expect(dialog.getByRole("link", { name: "Open service stop" })).toHaveAttribute("href", "/company/serviceStops/detail/one");
    expect(dialog.getByRole("link", { name: "Open payroll rates" })).toHaveAttribute("href", "/company/settings/payroll-setup?tab=rates");
    expect(dialog.getByLabelText("Actual work minutes")).toHaveValue(25);
    fireEvent.change(dialog.getByLabelText("Fixed pay amount"), { target: { value: "62" } });
    fireEvent.click(dialog.getByRole("button", { name: "Save and recalculate" }));
    await dialog.findByText("Changes saved. Payroll recalculated. This item still needs review.");
    expect(update).toHaveBeenCalledWith(`companies/${backfillCompany}/serviceStops/one`, { manualPayOverrideCents: 6200, updatedAt: expect.any(Date) });
    expect(technicianWorkflow).toHaveBeenCalledWith("refreshServiceStopPayroll", { companyId: backfillCompany, serviceStopId: "one" });

    await act(async () => listeners.get("technicianPayLineItems")(snapshot([record("review", { serviceStopId: "one", calculationStatus: "needsReview", notes: "Assign a technician before calculating pay." })])));
    expect(dialog.getByText("Assign a technician before calculating pay.")).toBeInTheDocument();
    expect(dialog.queryByText("Payroll recorded")).not.toBeInTheDocument();
    await act(async () => listeners.get("technicianPayLineItems")(snapshot([record("pay", { serviceStopId: "one", title: "Corrected stop pay", totalAmountCents: 6200, calculationStatus: "calculated" })])));
    expect(dialog.getByText("Payroll recorded")).toBeInTheDocument();
    fireEvent.click(dialog.getByRole("button", { name: "Close" }));
    expect(screen.getByText("$62.00 recorded across 1 confirmed stop(s)")).toBeInTheDocument();
    expect(screen.getByText(/Corrected stop pay/)).toBeInTheDocument();
    expect(screen.queryByText("The current pay rules produced no payable lines for this stop.")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Review payroll issues" })).not.toBeInTheDocument();
  } finally {
    onSnapshot.mockImplementation(() => () => {});
    sessionStorage.clear();
  }
});

test.each([
  [false, [], "Loading service stop permissions…", true],
  [true, ["244", "420"], "You need View Payroll and View Service Stops access to preview payroll.", true],
  [true, ["240", "420"], "You need Edit Service Stops access to confirm stops or retry payroll.", false],
  [true, ["420", "424"], "You need View Payroll and View Service Stops access to preview payroll.", true],
])("stop payroll checks preview and edit permissions independently", async (ready, permissions, notice, disabled) => {
  mockPermissionsReady = ready;
  mockCan.mockImplementation(id => permissions.includes(id));
  await openBackfillPayroll();
  expect(screen.getByText(notice)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Preview Payroll" }).disabled).toBe(disabled);
});

test("a saved stop payroll run can recover and retry a failed payroll step", async () => {
  sessionStorage.setItem(`payroll-stop-completion:${backfillCompany}`, "saved-run");
  let retried = false;
  technicianWorkflow.mockImplementation(async (_name, { action }) => {
    if (action === "retry") {
      retried = true;
      return { runId: "saved-run", pending: true, items: [] };
    }
    return { runId: "saved-run", pending: false, items: [retried ? recorded : {
      ...recorded, pay: null, status: "failed", errorMessages: ["payroll: transient failure"],
    }] };
  });
  await openBackfillPayroll();
  fireEvent.click(await screen.findByRole("button", { name: "Review payroll issues" }));
  expect(await screen.findByText("payroll: transient failure")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Retry Payroll" }));
  expect(await screen.findByText(/Recorded payroll line/)).toBeInTheDocument();
  expect(technicianWorkflow).toHaveBeenCalledWith("managePayrollStopCompletion", {
    companyId: backfillCompany, action: "retry", runId: "saved-run", stopId: "one",
  });
  sessionStorage.clear();
});

test("an offer-controlled no-pay stop can be overridden without the rate catalog and advance to the next issue", async () => {
  sessionStorage.setItem(`payroll-stop-completion:${backfillCompany}`, "saved-run");
  const stop = { operationStatus: "Finished", completionWorkRequestId: "saved-run", techId: "tech", tech: "Alex",
    workOfferId: "accepted", payrollAgreement: { paySource: "Unpaid" } };
  const first = { ...recorded, status: "noPay", pay: { lineItems: [], conflictLineItemIds: [] } };
  const second = { ...first, stopId: "two", customerName: "Cedar yard" };
  const snapshot = (id, data) => ({ id, data: () => data });
  let ledgerListener;
  const payload = docs => ({ docs, metadata: { fromCache: false, hasPendingWrites: false } });
  onSnapshot.mockImplementation((ref, options, receive) => {
    if (typeof options === "function") receive(new Error("Catalog unavailable"));
    else if (ref.endsWith("/technicianPayLineItems")) { ledgerListener = receive; receive(payload([])); }
    else receive(payload([snapshot("one", stop), snapshot("two", stop)]));
    return () => {};
  });
  getDocFromServer.mockImplementation(async ref => snapshot(ref.split("/").pop(), stop));
  technicianWorkflow.mockImplementation(async (name, { action, runId }) => {
    if (name === "refreshServiceStopPayroll") return { generatedLineItemCount: 0, needsReviewCount: 0 };
    if (action === "overridePay") {
      ledgerListener(payload([snapshot("override", { serviceStopId: "one", title: "Approved stop override", totalAmountCents: 4200,
        calculationStatus: "approved", approvedAt: new Date(), payrollStopReviewOverride: true })]));
      return { lineId: "override" };
    }
    return { runId, pending: false, items: [first, second] };
  });
  try {
    await openBackfillPayroll();
    expect(await screen.findByText("2 items need review")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Review payroll issues" }));
    const dialog = () => within(screen.getByRole("dialog", { name: "Payroll review" }));
    expect(await dialog().findByText("The accepted work offer specifies unpaid work.")).toBeInTheDocument();
    fireEvent.click(dialog().getByRole("button", { name: "Recalculate & next" }));
    await dialog().findByText("Payroll recalculated. This item still needs review.");
    expect(dialog().getByRole("heading", { name: /Oak house/ })).toBeInTheDocument();
    fireEvent.change(dialog().getByLabelText("Override amount ($)"), { target: { value: "42" } });
    fireEvent.change(dialog().getByLabelText("Override reason"), { target: { value: "Verified stop earnings" } });
    fireEvent.click(dialog().getByRole("button", { name: "Override, approve & next" }));
    await waitFor(() => expect(dialog().getByRole("heading", { name: /Cedar yard/ })).toBeInTheDocument());
    expect(dialog().getByText("1 item remaining")).toBeInTheDocument();
    expect(technicianWorkflow).toHaveBeenCalledWith("managePayrollStopCompletion", { companyId: backfillCompany,
      action: "overridePay", runId: "saved-run", stopId: "one", amountCents: 4200, reason: "Verified stop earnings" });
  } finally {
    onSnapshot.mockImplementation(() => () => {});
    sessionStorage.clear();
  }
});

test("a history-reset receipt explains the cutoff after live pay data loads", async () => {
  sessionStorage.setItem(`payroll-stop-completion:${backfillCompany}`, "saved-run");
  const stop = { operationStatus: "Finished", completionWorkRequestId: "saved-run", techId: "tech", tech: "Alex",
    serviceDate: new Date("2026-11-05T12:00:00Z"), payTypeId: "visit", payTypeName: "Pool visit" };
  const record = (id, data) => ({ id, data: () => data });
  const snapshot = docs => ({ docs, metadata: { fromCache: false, hasPendingWrites: false } });
  onSnapshot.mockImplementation((ref, options, receive) => {
    if (typeof options === "function") {
      if (ref.endsWith("/main") || ref.endsWith("/companyWide")) options({ exists: () => false });
      else if (ref.endsWith("/companyPayTypes")) options(snapshot([record("visit", { name: "Pool visit" })]));
      else if (ref.endsWith("/technicianRates")) options(snapshot([record("rate", {
        technicianId: "tech", payTypeId: "visit", payBasis: "serviceStop", rateType: "flatPerStop", amountCents: 3750,
      })]));
      else options(snapshot([]));
    } else receive(snapshot(ref.endsWith("/serviceStops") ? [record("one", stop)] : []));
    return () => {};
  });
  getDocFromServer.mockResolvedValue(record("one", stop));
  const pay = { lineItems: [], conflictLineItemIds: [], skippedHistoricalWork: true, historyResetAtMillis: Date.parse("2026-11-27T19:14:42Z") };
  technicianWorkflow.mockImplementation(async (_name, { runId }) => ({ runId, pending: false, items: [{ ...recorded, status: "noPay", pay }] }));
  try {
    await openBackfillPayroll();
    fireEvent.click(await screen.findByRole("button", { name: "Review payroll issues" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Payroll review" }));
    expect(await dialog.findByText(/labor-history reset on Nov 27, 2026, 11:14 AM PST/)).toBeInTheDocument();
    expect(await dialog.findByText("$37.50/stop")).toBeInTheDocument();
    expect(dialog.queryByText(/current setup produced no payable amount/i)).not.toBeInTheDocument();
    expect(dialog.queryByRole("button", { name: "Recalculate" })).not.toBeInTheDocument();
    expect(dialog.queryByRole("button", { name: "Override & approve" })).not.toBeInTheDocument();
    expect(dialog.getByRole("button", { name: "Recalculate all" })).toBeDisabled();
    expect(dialog.getByText("All stops in this queue are in closed payroll history.")).toBeInTheDocument();
  } finally {
    sessionStorage.clear();
  }
});

test("closed-history reviews can be cleared individually or across runs and stay out of the count after reopening payroll", async () => {
  sessionStorage.setItem(`payroll-stop-completion:${backfillCompany}`, JSON.stringify(["run-one", "run-two"]));
  const emptyPay = { lineItems: [], conflictLineItemIds: [] };
  const closed = (stopId, customerName) => ({ ...recorded, stopId, customerName, status: "noPay", pay: { ...emptyPay, skippedHistoricalWork: true } });
  const runs = {
    "run-one": [closed("one", "Oak house"), closed("two", "Cedar yard")],
    "run-two": [closed("three", "Pine house"), { ...recorded, stopId: "four", customerName: "Elm villa", status: "noPay", pay: emptyPay }],
  };
  const cleared = new Set();
  getDocFromServer.mockResolvedValue({ data: () => ({ operationStatus: "Finished" }) });
  technicianWorkflow.mockImplementation(async (_name, { action, runId, stopIds }) => {
    if (action === "clearClosedHistory") {
      stopIds.forEach(id => cleared.add(id));
      return { clearedStopIds: stopIds };
    }
    return { runId, pending: false, items: runs[runId].map(item => ({ ...item, closedHistoryReviewCleared: cleared.has(item.stopId) })) };
  });
  try {
    await openBackfillPayroll();
    expect(await screen.findByText("4 items need review")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Review payroll issues" }));
    const dialog = () => within(screen.getByRole("dialog", { name: "Payroll review" }));
    fireEvent.click(await dialog().findByRole("button", { name: "Clear from review" }));
    expect(await dialog().findByText("3 items remaining")).toBeInTheDocument();
    expect(dialog().getByRole("heading", { name: /Cedar yard/ })).toBeInTheDocument();
    fireEvent.click(dialog().getByRole("button", { name: "Clear all closed-history stops" }));
    expect(await dialog().findByText("1 item remaining")).toBeInTheDocument();
    expect(dialog().getByRole("heading", { name: /Elm villa/ })).toBeInTheDocument();
    expect(dialog().queryByRole("button", { name: /Clear from review|Clear all closed-history stops/ })).not.toBeInTheDocument();
    expect(technicianWorkflow.mock.calls.filter(([, payload]) => payload.action === "clearClosedHistory").map(([, { runId, stopIds }]) => [runId, stopIds]))
      .toEqual([["run-one", ["one"]], ["run-one", ["two"]], ["run-two", ["three"]]]);
    fireEvent.click(dialog().getByRole("button", { name: "Close" }));
    expect(screen.getByText("1 item needs review")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Statements" }));
    fireEvent.click(screen.getByRole("button", { name: "Line Items" }));
    expect(await screen.findByText("1 item needs review")).toBeInTheDocument();
    expect(screen.getAllByText(/Closed history review cleared/)).toHaveLength(3);
  } finally {
    sessionStorage.clear();
  }
});

test("recalculate all checks the eligible queue and keeps the results visible when selecting another stop", async () => {
  sessionStorage.setItem(`payroll-stop-completion:${backfillCompany}`, "saved-run");
  const emptyPay = { lineItems: [], conflictLineItemIds: [] };
  const issue = (stopId, customerName, extra = {}) => ({ ...recorded, stopId, customerName, status: "noPay", pay: emptyPay, ...extra });
  const items = [issue("one", "Oak house"), issue("two", "Cedar yard"), issue("three", "Elm villa"), issue("four", "Pine home"),
    issue("closed", "Closed house", { pay: { ...emptyPay, skippedHistoricalWork: true } }),
    issue("failed", "Retry house", { status: "failed", pay: null })];
  const stop = { operationStatus: "Finished", completionWorkRequestId: "saved-run", techId: "tech", tech: "Alex" };
  const record = (id, data) => ({ id, data: () => data });
  const snapshot = docs => ({ docs, metadata: { fromCache: false, hasPendingWrites: false } });
  const ledger = [];
  let updateLedger;
  let finishFirst;
  const addPay = id => {
    ledger.push(record(`paid-${id}`, { serviceStopId: id, totalAmountCents: 4200, calculationStatus: "calculated", title: "Stop pay" }));
    updateLedger(snapshot(ledger));
  };
  onSnapshot.mockImplementation((ref, options, receive) => {
    if (typeof options === "function") options(snapshot([]));
    else if (ref.endsWith("/technicianPayLineItems")) { updateLedger = receive; receive(snapshot(ledger)); }
    else receive(snapshot(items.map(item => record(item.stopId, stop))));
    return () => {};
  });
  getDocFromServer.mockResolvedValue(record("one", stop));
  technicianWorkflow.mockImplementation(async (name, { runId, serviceStopId }) => {
    if (name !== "refreshServiceStopPayroll") return { runId, pending: false, items };
    if (serviceStopId === "one") return new Promise(resolve => { finishFirst = resolve; });
    if (serviceStopId === "two") throw new Error("Connection interrupted");
    if (serviceStopId === "three") return { skippedHistoricalWork: true };
    addPay(serviceStopId);
    return { generatedLineItemCount: 1 };
  });
  try {
    await openBackfillPayroll();
    fireEvent.click(await screen.findByRole("button", { name: "Review payroll issues" }));
    const panel = await screen.findByRole("dialog", { name: "Payroll review" });
    const dialog = within(panel);
    const queue = within(dialog.getByRole("list", { name: "Payroll issues" }));
    const details = within(dialog.getByRole("region", { name: "Selected payroll issue" }));
    expect(queue.getByRole("button", { name: /Oak house/ })).toHaveAttribute("aria-current", "true");
    expect(details.getByRole("heading", { name: /Oak house/ })).toBeInTheDocument();
    fireEvent.click(dialog.getByRole("button", { name: "Recalculate all" }));
    expect(await dialog.findByText("Checking 0 of 4 stops…")).toBeInTheDocument();
    expect(dialog.getByRole("button", { name: "Close" })).toBeDisabled();
    expect(technicianWorkflow.mock.calls.filter(([name]) => name === "refreshServiceStopPayroll")).toHaveLength(3);
    await act(async () => { addPay("one"); finishFirst({ generatedLineItemCount: 1 }); });
    const summary = "Recalculated 2 of 4 stops. 1 skipped by payroll settings or closed history. 1 failed. Connection interrupted";
    expect(await dialog.findByText(summary)).toBeInTheDocument();
    expect(technicianWorkflow.mock.calls.filter(([name]) => name === "refreshServiceStopPayroll").map(([, args]) => args.serviceStopId))
      .toEqual(["one", "two", "three", "four"]);
    expect(queue.queryByRole("button", { name: /Oak house|Pine home/ })).not.toBeInTheDocument();
    fireEvent.click(queue.getByRole("button", { name: /Cedar yard/ }));
    expect(await dialog.findByRole("heading", { name: /Cedar yard/ })).toBeInTheDocument();
    expect(dialog.getByText(summary)).toBeInTheDocument();
  } finally {
    sessionStorage.clear();
  }
});
