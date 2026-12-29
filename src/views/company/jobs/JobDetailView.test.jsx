import React from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { deleteDoc, getDoc, getDocs, onSnapshot, setDoc, updateDoc } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import toast from "react-hot-toast";
import { Context } from "../../../context/AuthContext";
import { appConfirm, appPrompt } from "../../../utils/appDialog";
import JobDetailView from "./JobDetailView";
import CreateNewServiceStop from "../serviceStops/CreateNewServiceStop";
import { runWorkCompletionEffects } from "../../../utils/workCompletionEffects";

let mockJob;
let mockPermissions;
let mockBatchWrites;
let mockBatchError;
let mockBatchCommit;
const mockWorkspaceCall = jest.fn();
const mockSites = {
  "site-1": { customerId: "customer-1", nickName: "Pool", address: { streetAddress: "11 Old Street" } },
  "site-2": { customerId: "customer-1", nickName: "Spa", address: { streetAddress: "22 New Street" } },
};
const originalResizeObserver = global.ResizeObserver;
beforeAll(() => { global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }; });
afterAll(() => { global.ResizeObserver = originalResizeObserver; });

jest.mock("../../../context/AuthContext", () => ({ Context: require("react").createContext() }));
jest.mock("../../../utils/config", () => ({ db: {}, functions: {}, storage: {} }));
jest.mock("../../../utils/callableAuth", () => ({ getCallableAuthPayload: async () => ({ idToken: "test-token" }) }));
jest.mock("firebase/functions", () => ({ httpsCallable: jest.fn(() => (...args) => mockWorkspaceCall(...args)) }));
jest.mock("../../../hooks/useCompanyPermissions", () => () => ({
  can: (id) => mockPermissions.includes(String(id)),
  requirePermission: (id) => mockPermissions.includes(String(id)),
}));
jest.mock("../../../utils/appDialog", () => ({ appConfirm: jest.fn(), appPrompt: jest.fn() }));
jest.mock("react-hot-toast", () => ({ __esModule: true, default: { success: jest.fn(), error: jest.fn() } }));
jest.mock("../../components/share/ShareItemButton", () => () => null);
jest.mock("../../../utils/workCompletionEffects", () => ({ runWorkCompletionEffects: jest.fn(async () => ({})) }));
jest.mock("firebase/firestore", () => {
  const ref = (first, ...parts) => [typeof first === "string" ? first : "", ...parts].filter(Boolean).join("/");
  const makeWriter = () => ({
    update: (ref, data, value) => mockBatchWrites.push({
      type: "update", ref, data: data instanceof FieldPath ? { [data.parts.join(".")]: value } : data,
    }),
    set: (ref, data) => mockBatchWrites.push({ type: "set", ref, data }),
    delete: (ref) => mockBatchWrites.push({ type: "delete", ref }),
    commit: async () => {
      if (mockBatchError) throw mockBatchError;
      if (mockBatchCommit) await mockBatchCommit(mockBatchWrites);
      mockBatchWrites.filter((write) => write.ref.endsWith("workOrders/job-1")).forEach((write) => Object.assign(mockJob, write.data));
    },
  });
  const getDoc = jest.fn();
  class FieldPath {
    constructor(...parts) { this.parts = parts; }
  }
  return {
    collection: ref, doc: ref,
    query: (path, ...constraints) => ({ path: path.path || path, constraints: [...(path.constraints || []), ...constraints] }),
    where: (...args) => args, orderBy: jest.fn(),
    getDoc, getDocs: jest.fn(), updateDoc: jest.fn(), setDoc: jest.fn(), deleteDoc: jest.fn(), FieldPath,
    onSnapshot: jest.fn(),
    serverTimestamp: () => "server-time", Timestamp: { fromDate: (date) => date, now: () => new Date() },
    arrayUnion: jest.fn(), arrayRemove: jest.fn(),
    writeBatch: makeWriter,
    runTransaction: async (_db, callback) => {
      const writer = makeWriter();
      const result = await callback({ ...writer, get: getDoc });
      await writer.commit();
      return result;
    },
  };
});

const snapshot = (id, data) => ({ id, ref: id, exists: () => Boolean(data), data: () => data });
const openJob = async (initialEntry = "/company/jobs/detail/job-1/overview", context = {}) => {
  await act(async () => { render(
    <MemoryRouter initialEntries={[initialEntry]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Context.Provider value={{ recentlySelectedCompany: "company-1", user: { uid: "user-1" }, ...context }}>
        <Routes>
          <Route path="/company/jobs/detail/:jobId/:section?" element={<JobDetailView />} />
          <Route path="/company/serviceStops/createNew/:jobId" element={<CreateNewServiceStop />} />
        </Routes>
      </Context.Provider>
    </MemoryRouter>
  ); });
  const pathname = typeof initialEntry === "string" ? initialEntry.split("?")[0] : initialEntry.pathname;
  if (pathname.endsWith("/overview")) await screen.findByText("11 Old Street");
  else if (!pathname.startsWith("/company/serviceStops/createNew/")) await screen.findByRole("button", { name: "Actions", exact: true });
};
const openActions = () => fireEvent.click(screen.getByRole("button", { name: "Actions", exact: true }));
const openWorkOffer = async ({ canIncentivize = true, services = [] } = {}) => {
  if (canIncentivize) mockPermissions.push("328");
  mockJob.laborLineItems = services;
  const originalGetDocs = getDocs.getMockImplementation();
  getDocs.mockImplementation(async (ref) => {
    const path = ref.path || ref;
    const records = path.endsWith("companyUsers") ? [
      { id: "alex", userId: "alex", userName: "Alex Adams" },
      { id: "zoe", userId: "zoe", userName: "Zoe Baker" },
    ] : path.endsWith("workOrders/job-1/tasks") ? [
      { id: "repair-task", name: "Repair pump", payTypeId: "repair", payrollMode: "automatic", estimatedTime: 60 },
      { id: "custom-task", name: "Clean filter", payTypeId: "clean", payrollMode: "custom", manualPayOverrideCents: 2500, estimatedTime: 30 },
    ] : path.endsWith("companyPayTypes") ? [
      { id: "unrelated", name: "Unrelated first pay item" }, { id: "repair", name: "Pump repair" }, { id: "clean", name: "Filter cleaning" },
    ] : null;
    return records ? { docs: records.map((row) => snapshot(row.id, row)), empty: false, size: records.length } : originalGetDocs(ref);
  });
  const offerCall = jest.fn(async ({ action, offer, technicianId }) => {
    if (action !== "quote") return { data: { offers: [], status: "Sent" } };
    if (!technicianId && offer.paySource === "Technician Rate") return { data: { totalCents: null, needsReview: false } };
    const baseCents = offer.paySource === "Offered Amount" ? offer.offeredAmountCents : 7500;
    const incentiveCents = offer.incentive.type === "flat" ? offer.incentive.amountCents
      : offer.incentive.type === "percentage" ? Math.round(baseCents * offer.incentive.percentage / 100) : 0;
    return { data: { baseCents, incentiveCents, totalCents: baseCents + incentiveCents, needsReview: false } };
  });
  httpsCallable.mockImplementation((functions, name) => name === "manageTechnicianWork" ? offerCall : mockWorkspaceCall);
  await openJob({ pathname: "/company/jobs/detail/job-1/actual" });
  fireEvent.click(screen.getByRole("button", { name: "Create Work Offer", exact: true }));
  return { dialog: await screen.findByRole("dialog", { name: "Create Work Offer" }), offerCall };
};

test("work offers keep selected tasks as scope and preview technician pay by visit", async () => {
  const { dialog, offerCall } = await openWorkOffer();
  expect(within(dialog).getByRole("checkbox", { name: /Override pay for this offer/ })).not.toBeChecked();
  expect(within(dialog).queryByLabelText("Visit pay type override")).not.toBeInTheDocument();
  const pay = within(dialog).getByRole("region", { name: "Technician pay" });
  expect(pay).toHaveTextContent("Uses the job visit pay type.");
  expect(pay).not.toHaveTextContent("Custom pay: $25.00");
  expect(pay).not.toHaveTextContent("Unrelated first pay item");
  fireEvent.change(within(dialog).getByRole("combobox", { name: "Technician" }), { target: { value: "Zoe" } });
  expect(await screen.findByText("Zoe Baker")).toBeInTheDocument();
  fireEvent.click(screen.getByText("Zoe Baker"));
  await waitFor(() => expect(offerCall).toHaveBeenCalledWith(expect.objectContaining({ action: "quote", technicianId: "zoe", offer: expect.objectContaining({ serviceStopTypeId: "", paySource: "Technician Rate", jobTaskIds: ["repair-task", "custom-task"] }) })));
  fireEvent.click(within(dialog).getByRole("button", { name: "Create Offer" }));
  await waitFor(() => expect(offerCall).toHaveBeenCalledWith(expect.objectContaining({ action: "save", offer: expect.objectContaining({ offeredToUserId: "zoe", serviceStopTypeId: "", paySource: "Technician Rate", offeredAmountCents: 0, jobTaskIds: ["repair-task", "custom-task"], incentive: expect.objectContaining({ type: "none" }) }) })));
});

test("turning off optional pay overrides and incentives restores planned pay in the saved offer", async () => {
  const { dialog, offerCall } = await openWorkOffer();
  const override = within(dialog).getByRole("checkbox", { name: /Override pay for this offer/ });
  fireEvent.click(override);
  fireEvent.change(within(dialog).getByLabelText("Visit pay type override"), { target: { value: "unrelated" } });
  fireEvent.change(within(dialog).getByLabelText("Pay source override"), { target: { value: "Offered Amount" } });
  fireEvent.change(within(dialog).getByLabelText("Offered amount"), { target: { value: "120" } });
  await waitFor(() => expect(offerCall).toHaveBeenCalledWith(expect.objectContaining({ action: "quote", offer: expect.objectContaining({ serviceStopTypeId: "unrelated", paySource: "Offered Amount", offeredAmountCents: 12000 }) })));
  fireEvent.click(override);
  expect(within(dialog).queryByLabelText("Pay source override")).not.toBeInTheDocument();
  const incentive = within(dialog).getByRole("checkbox", { name: "Add incentive" });
  fireEvent.click(incentive);
  fireEvent.change(within(dialog).getByLabelText("Incentive amount"), { target: { value: "10" } });
  fireEvent.click(incentive);
  expect(within(dialog).queryByLabelText("Incentive amount")).not.toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole("button", { name: "Create Offer" }));
  await waitFor(() => expect(offerCall).toHaveBeenCalledWith(expect.objectContaining({ action: "save", offer: expect.objectContaining({ serviceStopTypeId: "", paySource: "Technician Rate", offeredAmountCents: 0, incentive: expect.objectContaining({ type: "none", amountCents: 0, percentage: 0 }) }) })));
});

test("the separate incentive section supports percentages and notes before a personal quote is available", async () => {
  const { dialog, offerCall } = await openWorkOffer();
  const incentive = within(dialog).getByRole("region", { name: "Offer incentive" });
  expect(within(incentive).queryByLabelText("Incentive type")).not.toBeInTheDocument();
  fireEvent.click(within(incentive).getByRole("checkbox", { name: "Add incentive" }));
  fireEvent.change(within(incentive).getByLabelText("Incentive type"), { target: { value: "percentage" } });
  fireEvent.change(within(incentive).getByLabelText("Incentive percent"), { target: { value: "10" } });
  fireEvent.change(within(incentive).getByLabelText("Incentive notes"), { target: { value: "Complete by Friday" } });
  await waitFor(() => expect(within(dialog).getByRole("status")).toHaveTextContent("$82.50"));
  fireEvent.click(within(dialog).getByRole("button", { name: "Create Offer" }));
  await waitFor(() => expect(offerCall).toHaveBeenCalledWith(expect.objectContaining({ action: "save", offer: expect.objectContaining({ incentive: expect.objectContaining({ type: "percentage", percentage: 10, notes: "Complete by Friday" }) }) })));
});

test("offer incentives stay hidden without permission and diagnostics use the estimate pay type", async () => {
  const { dialog, offerCall } = await openWorkOffer({ canIncentivize: false });
  expect(within(dialog).queryByRole("checkbox", { name: "Add incentive" })).not.toBeInTheDocument();
  fireEvent.change(within(dialog).getByRole("combobox", { name: "Requested work" }), { target: { value: "diagnostic" } });
  expect(within(dialog).queryByText("Work Scope")).not.toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole("button", { name: "Create Offer" }));
  await waitFor(() => expect(offerCall).toHaveBeenCalledWith(expect.objectContaining({ action: "save", offer: expect.objectContaining({ workPurpose: "diagnostic", serviceStopTypeId: "system_job_estimate_service_stop", jobTaskIds: [], incentive: expect.objectContaining({ type: "none" }) }) })));
});

test("board offers keep incentive notes available without a personal pay quote", async () => {
  const { dialog, offerCall } = await openWorkOffer();
  const offerType = within(dialog).getAllByRole("combobox").find((element) => element.value === "Direct User");
  fireEvent.change(offerType, { target: { value: "Internal Board" } });
  fireEvent.click(within(dialog).getByRole("checkbox", { name: "Add incentive" }));
  fireEvent.change(within(dialog).getByLabelText("Incentive amount"), { target: { value: "15" } });
  fireEvent.change(within(dialog).getByLabelText("Incentive notes"), { target: { value: "Board bonus" } });
  await waitFor(() => expect(offerCall).toHaveBeenCalledWith(expect.objectContaining({ action: "quote", technicianId: "", offer: expect.objectContaining({ incentive: expect.objectContaining({ amountCents: 1500, notes: "Board bonus" }) }) })));
  expect(within(dialog).getByLabelText("Incentive notes")).toHaveValue("Board bonus");
  expect(within(dialog).getByRole("status")).toHaveTextContent("Each technician reviews their personal pay before accepting.");
  fireEvent.click(within(dialog).getByRole("button", { name: "Create Offer" }));
  await waitFor(() => expect(offerCall).toHaveBeenCalledWith(expect.objectContaining({ action: "save", offer: expect.objectContaining({ offerType: "Internal Board", offeredToUserId: "", incentive: expect.objectContaining({ type: "flat", amountCents: 1500, notes: "Board bonus" }) }) })));
});

test("a planned service's visit pay item is inherited without selecting a pay override", async () => {
  const { dialog, offerCall } = await openWorkOffer({ services: [
    { id: "service", name: "Pump service", sourceType: "serviceStopType", sourceId: "repair", taskIds: ["repair-task", "custom-task"] },
  ] });
  const pay = within(dialog).getByRole("region", { name: "Technician pay" });
  expect(pay).toHaveTextContent("Pump service · visit pay item");
  expect(within(dialog).getByRole("checkbox", { name: /Override pay for this offer/ })).not.toBeChecked();
  await waitFor(() => expect(offerCall).toHaveBeenCalledWith(expect.objectContaining({ action: "quote", offer: expect.objectContaining({ serviceStopTypeId: "repair", paySource: "Technician Rate" }) })));
  fireEvent.click(within(dialog).getByRole("checkbox", { name: /Override pay for this offer/ }));
  expect(within(dialog).getByLabelText("Visit pay type override")).toHaveValue("repair");
  fireEvent.change(within(dialog).getByLabelText("Visit pay type override"), { target: { value: "unrelated" } });
  fireEvent.click(within(dialog).getByRole("checkbox", { name: /Override pay for this offer/ }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Create Offer" }));
  await waitFor(() => expect(offerCall).toHaveBeenCalledWith(expect.objectContaining({ action: "save", offer: expect.objectContaining({ serviceStopTypeId: "repair", paySource: "Technician Rate" }) })));
});

test("different service visit pay items require a clear choice and follow the selected work scope", async () => {
  const { dialog, offerCall } = await openWorkOffer({ services: [
    { id: "pump", name: "Pump service", sourceType: "serviceStopType", sourceId: "repair", taskIds: ["repair-task"] },
    { id: "filter", name: "Filter service", sourceType: "serviceStopType", sourceId: "clean", taskIds: ["custom-task"] },
  ] });
  expect(within(dialog).getByRole("status")).toHaveTextContent("Selected services use different visit pay items");
  expect(within(dialog).getByRole("button", { name: "Create Offer" })).toBeDisabled();
  fireEvent.click(within(dialog).getByRole("checkbox", { name: /Clean filter/ }));
  await waitFor(() => expect(offerCall).toHaveBeenCalledWith(expect.objectContaining({ action: "quote", offer: expect.objectContaining({ serviceStopTypeId: "repair", jobTaskIds: ["repair-task"] }) })));
  expect(within(dialog).getByRole("status")).not.toHaveTextContent("Selected services use different visit pay items");
  expect(within(dialog).getByRole("button", { name: "Create Offer" })).toBeEnabled();
});

const openServiceCatalog = async () => {
  await openJob();
  fireEvent.click(screen.getByRole("button", { name: /^Job Plan/ }));
  fireEvent.click((await screen.findAllByRole("button", { name: "Service", exact: true }))[0]);
  return screen.findByRole("button", { name: "Create Service", exact: true });
};
const openServiceCreator = async () => {
  fireEvent.click(await openServiceCatalog());
  return screen.findByRole("combobox", { name: "Default payroll pay item" });
};
const enterEdit = async () => {
  openActions();
  fireEvent.click(await screen.findByRole("menuitem", { name: "Edit", exact: true }));
  return screen.findByRole("combobox", { name: "Customer site" });
};
const chooseNewSite = async () => {
  const input = await screen.findByRole("combobox", { name: "Customer site" });
  await waitFor(() => expect(input).toBeEnabled());
  fireEvent.keyDown(input, { key: "ArrowDown", code: "ArrowDown" });
  fireEvent.click(await screen.findByText("Spa — 22 New Street"));
};

beforeEach(() => {
  jest.clearAllMocks();
  setDoc.mockResolvedValue(undefined);
  runWorkCompletionEffects.mockResolvedValue({});
  mockPermissions = ["24", "26"];
  mockBatchWrites = [];
  mockBatchError = null;
  mockBatchCommit = null;
  mockWorkspaceCall.mockReset();
  httpsCallable.mockImplementation((functions,name) => name === "manageTechnicianWork" ? async () => ({data:{offers:[]}}) : mockWorkspaceCall);
  onSnapshot.mockImplementation((ref, callback) => { callback(typeof ref === "string" && ref.split("/").length % 2 === 0 ? snapshot(ref.split("/").pop(), ref.endsWith("/workOrders/job-1") ? mockJob : null) : { docs: [], empty: true, size: 0 }); return () => {}; });
  mockJob = {
    id: "job-1", internalId: "JOB-1", customerId: "customer-1", customerName: "Test Customer",
    serviceLocationId: "site-1", bodyOfWaterId: "old-pool", equipmentId: "old-pump", equipmentIds: ["old-pump"],
    billingStatus: "Draft", operationStatus: "Estimate Pending", issuePriorityLevel: "2", rate: 0,
  };
  getDoc.mockImplementation(async (path) => snapshot(path.split("/").pop(),
    path.endsWith("workOrders/job-1") ? { ...mockJob }
      : path.includes("serviceLocations/") ? mockSites[path.split("/").pop()]
        : path.endsWith("customers/customer-1") ? { id: "customer-1", firstName: "Test", lastName: "Customer" } : null));
  getDocs.mockImplementation(async (ref) => {
    const path = ref.path || ref;
    const docs = path.endsWith("serviceLocations")
      ? Object.entries(mockSites).map(([id, data]) => snapshot(id, data)) : [];
    return { docs, empty: !docs.length, size: docs.length };
  });
  updateDoc.mockImplementation(async (path, updates) => {
    if (path.endsWith("workOrders/job-1")) Object.assign(mockJob, updates);
  });
  appConfirm.mockResolvedValue(false);
  appPrompt.mockResolvedValue(null);
});

test("the overview shows saved work while the catalog, payroll, and work offers are still loading", async () => {
  let releaseVisitQuery;
  let releaseSecondaryReads;
  const visitQuery = new Promise((resolve) => { releaseVisitQuery = resolve; });
  const secondaryReads = new Promise((resolve) => { releaseSecondaryReads = resolve; });
  const readDocs = getDocs.getMockImplementation();
  const visit = snapshot("visit-1", {
    operationStatus: "Finished", billingStatus: "Not Invoiced", serviceDate: new Date(2026, 11, 22),
    techId: "tech-1", tech: "Alex Rivera", type: "Job Visit",
  });
  getDocs.mockImplementation((ref) => {
    const path = ref.path || ref;
    if (path.endsWith("/serviceStops") && ref.constraints[0][0] === "jobId") return visitQuery;
    if (path.endsWith("/serviceStops") && ref.constraints[0][0] === "jobId.id") return Promise.resolve({ docs: [visit] });
    if (/technicianPayLineItems|genericItems\/genericItems|dataBase\/dataBase/.test(path)) return secondaryReads;
    return readDocs(ref);
  });
  httpsCallable.mockImplementation((_functions, name) => name === "manageTechnicianWork"
    ? async () => { await secondaryReads; return { data: { offers: [] } }; }
    : mockWorkspaceCall);

  try {
    await openJob();
    const assignment = within(screen.getByRole("region", { name: "Next work assignment" }));
    expect(assignment.getByRole("status")).toHaveTextContent("Loading next assignment");
    expect(getDocs.mock.calls.filter(([ref]) => ref.path?.endsWith("/serviceStops")).map(([ref]) => ref.constraints[0][0]))
      .toEqual(["jobId", "jobId.id", "workOrderId", "assignedJobId"]);
    await act(async () => { releaseVisitQuery({ docs: [] }); });
    expect(await assignment.findByText("Alex Rivera")).toBeInTheDocument();
    expect(assignment.getByText("Last completed visit:")).toBeInTheDocument();
    expect(assignment.getByRole("link", { name: "View visit" })).toHaveAttribute("href", "/company/serviceStops/detail/visit-1");
  } finally {
    await act(async () => { releaseVisitQuery({ docs: [] }); releaseSecondaryReads({ docs: [] }); });
  }
});

test("the job's common replacement parts show catalog status and can link an existing product", async () => {
  mockPermissions.push("60", "64", "850");
  const modelId = "pump-model";
  const equipment = {
    name: "Main pool pump", universalEquipmentId: modelId,
    replacementPartProductIds: { [modelId]: { housing: "old-housing-product" } },
  };
  const equipmentPath = "companies/company-1/equipment/old-pump";
  const partPath = `universal/equipment/equipment/${modelId}/parts`;
  const productPath = "companies/company-1/settings/genericItems/genericItems";
  const parts = {
    housing: { name: "Housing gasket", sku: "G-100" },
    seal: { name: "Shaft seal", sku: "S-100" },
    basket: { name: "Pump basket", sku: "B-100" },
  };
  const products = {
    "old-housing-product": { name: "Former gasket", mergedIntoProductId: "gasket" },
    gasket: { name: "Gasket product", sku: "G-100" },
    seal: { name: "Seal product", sku: " s-100 " },
    "other-basket": { name: "Pump basket", sku: "B-200" },
  };
  const previousGetDoc = getDoc.getMockImplementation();
  const previousGetDocs = getDocs.getMockImplementation();
  getDoc.mockImplementation(async (path) => {
    if (path === equipmentPath) return snapshot("old-pump", equipment);
    const id = path.split("/").pop();
    if (path.startsWith(`${partPath}/`)) return snapshot(id, parts[id]);
    if (path.startsWith(`${productPath}/`)) return snapshot(id, products[id]);
    return previousGetDoc(path);
  });
  getDocs.mockImplementation(async (ref) => {
    const path = ref.path || ref;
    const rows = path === partPath ? parts : path === productPath ? products : null;
    return rows ? { docs: Object.entries(rows).map(([id, record]) => snapshot(id, record)) } : previousGetDocs(ref);
  });
  mockBatchCommit = (writes) => {
    const link = writes.find(({ ref }) => ref === equipmentPath);
    if (link) equipment.replacementPartProductIds[modelId].seal = link.data[`replacementPartProductIds.${modelId}.seal`];
  };

  await openJob("/company/jobs/detail/job-1/create-plans");
  const section = await screen.findByRole("region", { name: "Common replacement parts" });
  const row = (name) => within(within(section).getByText(name).closest("li"));
  await within(section).findByText(equipment.name);
  expect(row("Housing gasket").getByText("Linked")).toBeInTheDocument();
  expect(row("Housing gasket").getByText("Gasket product")).toBeInTheDocument();
  expect(row("Shaft seal").getByText("Available to link")).toBeInTheDocument();
  expect(row("Pump basket").getByText("Needs a product")).toBeInTheDocument();
  expect(mockBatchWrites).toHaveLength(0);

  fireEvent.click(row("Shaft seal").getByRole("button", { name: "Link product for Shaft seal" }));
  await waitFor(() => expect(row("Shaft seal").getByText("Linked")).toBeInTheDocument());
  expect(mockBatchWrites).toEqual([{
    type: "update", ref: equipmentPath, data: { [`replacementPartProductIds.${modelId}.seal`]: "seal" },
  }]);
});

test("the billing dropdown saves editable managed pricing statuses and explains workflow-controlled statuses", async () => {
  mockJob.jobEstimatePricing = { mode: "fixed" };
  appConfirm.mockResolvedValue(true);
  const saveJob = updateDoc.getMockImplementation();
  let releaseSave;
  const pendingSave = new Promise((resolve) => { releaseSave = resolve; });
  updateDoc.mockImplementationOnce(async (path, updates) => {
    await pendingSave;
    await saveJob(path, updates);
  });
  await openJob();

  const billing = screen.getByRole("group", { name: "Billing", exact: true });
  const select = within(billing).getByRole("combobox", { name: "Billing Status" });
  expect(select).toBeEnabled();
  expect(billing).toHaveAccessibleDescription(/Accepted, Invoiced, and Paid/);
  fireEvent.keyDown(select, { key: "ArrowDown" });
  for (const status of ["Accepted", "Invoiced", "Paid"]) {
    const option = screen.getByRole("option", { name: status, exact: true });
    expect(option).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(option);
  }
  expect(appConfirm).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("option", { name: "Estimate", exact: true }));
  expect(await within(billing).findByRole("status")).toHaveTextContent("Saving billing status");
  expect(select).toBeDisabled();

  await act(async () => { releaseSave(); });
  expect(updateDoc).toHaveBeenCalledWith("companies/company-1/workOrders/job-1", { billingStatus: "Estimate" });
  expect(toast.success).toHaveBeenCalledWith("Billing status updated to Estimate.");
  expect(within(billing).getByText("Estimate")).toBeVisible();
  expect(select).toBeEnabled();
});

test("the billing dropdown explains when the user lacks edit permission", async () => {
  mockPermissions = ["20"];
  await openJob();

  const billing = screen.getByRole("group", { name: "Billing", exact: true });
  expect(within(billing).getByLabelText("Billing Status")).toBeDisabled();
  expect(billing).toHaveAccessibleDescription("You need permission to update this job.");
  expect(updateDoc).not.toHaveBeenCalled();
});

test("a failed manual billing status update keeps the saved status visible and can be retried", async () => {
  mockJob.billingStatus = "Invoiced";
  mockJob.operationStatus = "Finished";
  appConfirm.mockResolvedValue(true);
  updateDoc.mockRejectedValueOnce(new Error("Write failed"));
  await openJob();

  const billing = screen.getByRole("group", { name: "Billing", exact: true });
  const select = within(billing).getByRole("combobox", { name: "Billing Status" });
  const selectPaid = () => {
    fireEvent.keyDown(select, { key: "ArrowDown" });
    fireEvent.click(screen.getByRole("option", { name: "Paid", exact: true }));
  };
  selectPaid();
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Could not save billing status. Please try again."));
  expect(within(billing).getByText("Invoiced")).toBeVisible();
  expect(select).toBeEnabled();
  selectPaid();
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Billing status updated to Paid."));
  expect(await within(billing).findByText("Paid")).toBeVisible();
});

test("managed Billing keeps the saved estimate and QuickBooks field available when approval email fails", async () => {
  mockJob.jobEstimatePricing = { mode: "updating" };
  mockJob.estimateLineItems = [{ id: "seal", name: "Pump seal", quantity: 2, unitAmountCents: 5000 }];
  mockJob.estimateSubtotalCents = 10000;
  mockJob.estimateDiscountCents = 1000;
  mockJob.estimateTaxAmountCents = 900;
  mockJob.estimateTotalCents = 9900;
  let agreementId = "";
  mockWorkspaceCall.mockImplementation(async ({ action }) => {
    if (action === "prepare") {
      agreementId = "job-estimate";
      return { data: { agreementId } };
    }
    if (action === "summary") return { data: { mode: "updating", originalTotalCents: 9900,
      canManage: true, pendingAgreementId: agreementId, pendingStatus: agreementId ? "draft" : "" } };
    throw Object.assign(new Error("Verify your sender with SendGrid in Email Configuration before sending customer emails."),
      { code: "functions/failed-precondition" });
  });
  await openJob("/company/jobs/detail/job-1/billing", { customerBillingEnabled: true });
  const recap = screen.getByRole("region", { name: "Estimate recap" });
  expect(within(recap).getByText(/Pump seal/)).toBeVisible();
  expect(within(recap).getByText("-$10.00")).toBeVisible();
  expect(within(recap).getByText("$9.00")).toBeVisible();
  expect(within(recap).getByText("$99.00")).toBeVisible();

  fireEvent.click(await screen.findByRole("button", { name: "Send estimate for approval" }));
  const pricing = screen.getByRole("region", { name: "Job pricing" });
  const error = await within(pricing).findByRole("alert");
  expect(error).toHaveTextContent("Verify your sender with SendGrid");
  expect(within(error).getByRole("link", { name: "Verify company sender" })).toHaveAttribute("href", "/Company/EmailConfiguration");
  expect(within(recap).getByRole("link", { name: "Open DripDrop estimate" })).toHaveAttribute("href", "/company/sales/agreements/job-estimate");

  const quickBooks = screen.getByRole("region", { name: "QuickBooks estimate link" });
  fireEvent.click(within(quickBooks).getByRole("button", { name: "Add QuickBooks link" }));
  const input = within(quickBooks).getByLabelText("QuickBooks estimate URL");
  const save = within(quickBooks).getByRole("button", { name: "Save QuickBooks link" });
  fireEvent.change(input, { target: { value: "https://qbo.intuit.com.example.org/estimate" } });
  fireEvent.click(save);
  expect(within(quickBooks).getByRole("alert")).toHaveTextContent("Copy the full HTTPS estimate link");

  const url = "https://qbo.intuit.com/app/estimate?txnId=123";
  fireEvent.change(input, { target: { value: url } });
  fireEvent.click(save);
  expect(await within(quickBooks).findByRole("link", { name: "Open in QuickBooks" })).toHaveAttribute("href", url);
  expect(updateDoc).toHaveBeenCalledWith("companies/company-1/workOrders/job-1", { quickBooksEstimateUrl: url });
  expect(within(pricing).queryByRole("button", { name: "Resend approval email" })).not.toBeInTheDocument();
  expect(within(recap).getByRole("link", { name: "Open DripDrop estimate" })).toHaveAttribute("href", "/company/sales/agreements/job-estimate");
});

test.each(["fixed", "updating"])("Billing off allows a %s estimate preview and linking QuickBooks before approval", async (mode) => {
  mockJob.jobEstimatePricing = { mode };
  mockJob.description = "Repair the pool pump.";
  mockJob.estimateLineItems = [{ id: "seal", name: "Pump seal", quantity: 1, unitAmountCents: 5000 }];
  mockJob.estimateTotalCents = 5000;
  mockWorkspaceCall.mockResolvedValue({ data: { mode, canManage: true, originalTotalCents: 5000 } });
  await openJob("/company/jobs/detail/job-1/billing", { customerBillingEnabled: false });

  const pricing = screen.getByRole("region", { name: "Job pricing" });
  const quickBooks = screen.getByRole("region", { name: "QuickBooks estimate link" });
  expect(quickBooks.compareDocumentPosition(pricing) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Send estimate for approval" })).not.toBeInTheDocument();
  fireEvent.click(within(pricing).getByRole("button", { name: "Preview DripDrop estimate" }));
  const preview = await screen.findByRole("dialog", { name: "DripDrop estimate preview" });
  expect(within(preview).getByText("Repair the pool pump.")).toBeVisible();
  expect(within(preview).getByText(/Pump seal/)).toBeVisible();
  fireEvent.click(within(preview).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "DripDrop estimate preview" })).not.toBeInTheDocument());

  fireEvent.click(within(quickBooks).getByRole("button", { name: "Add QuickBooks link" }));
  const url = "https://qbo.intuit.com/app/estimate?txnId=123";
  fireEvent.change(within(quickBooks).getByLabelText("QuickBooks estimate URL"), { target: { value: url } });
  fireEvent.click(within(quickBooks).getByRole("button", { name: "Save QuickBooks link" }));
  expect(await within(quickBooks).findByRole("link", { name: "Open in QuickBooks" })).toHaveAttribute("href", url);
  expect(mockWorkspaceCall.mock.calls.map(([request]) => request.action)).toEqual(["summary"]);
  expect(mockJob.billingStatus).toBe("Draft");
});

test("a job linked to QuickBooks keeps legacy estimates available without offering a DripDrop invoice", async () => {
  mockJob.operationStatus = "Finished";
  mockJob.quickBooksEstimateUrl = "https://qbo.intuit.com/app/estimate?txnId=123";
  await openJob("/company/jobs/detail/job-1/billing", { customerBillingEnabled: true, isFeatureEnabled: () => true });
  expect(screen.getByRole("button", { name: "Download Estimate" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Open in QuickBooks" })).toHaveAttribute("href", mockJob.quickBooksEstimateUrl);
  openActions();
  expect(screen.queryByRole("menuitem", { name: "Email Invoice" })).not.toBeInTheDocument();
  expect(screen.queryByRole("menuitem", { name: "Convert to Invoice" })).not.toBeInTheDocument();
});

test("fixed-price Billing links an inbox number and reflects an incoming QuickBooks approval", async () => {
  mockPermissions.push("20", "404");
  mockJob.jobEstimatePricing = { mode: "fixed" };
  mockJob.estimateTotalCents = 12500;
  let jobSnapshot;
  const normalSnapshot = onSnapshot.getMockImplementation();
  onSnapshot.mockImplementation((ref, callback, ...rest) => {
    if (ref === "companies/company-1/workOrders/job-1") jobSnapshot = callback;
    return normalSnapshot(ref, callback, ...rest);
  });
  mockWorkspaceCall.mockImplementation(async ({ action, number }) => ({ data: action === "summary"
    ? { mode: "fixed", originalTotalCents: 12500, canManage: true }
    : action === "source" ? { subject: "Estimate #1850 approved" } : { number, approval: null } }));
  await openJob("/company/jobs/detail/job-1/billing", { customerBillingEnabled: false, emailWorkflowFlags: { quickBooksEstimates: true } });
  const estimate = await screen.findByRole("region", { name: "Job-wide estimate number" });
  fireEvent.change(within(estimate).getByRole("textbox"), { target: { value: "1850" } });
  fireEvent.click(within(estimate).getByRole("button", { name: "Save number" }));
  expect(await within(estimate).findByText("Waiting for the QuickBooks approval email.")).toBeVisible();
  expect(mockWorkspaceCall).toHaveBeenCalledWith(expect.objectContaining({ action: "saveNumber", jobId: "job-1", number: "1850" }));
  act(() => jobSnapshot(snapshot("job-1", { ...mockJob, billingStatus: "Accepted", operationStatus: "Unscheduled",
    emailQuickBooksEstimateNumber: "1850", emailQuickBooksApproval: { sourceId: "qa-approval", status: "accepted", approvedOn: "2026-12-18" } })));
  expect(await within(estimate).findByText(/Accepted via QuickBooks email/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Send estimate for approval" })).not.toBeInTheDocument();
  fireEvent.click(within(estimate).getByRole("button", { name: "View source email" }));
  expect(await within(estimate).findByText("Estimate #1850 approved")).toBeVisible();
});

test("Billing saves and opens emailed estimates for the selected plan rows", async () => {
  mockPermissions.push("20", "404");
  mockJob.emailQuickBooksPlanEstimates = {
    "filter-doc": { number: "1772", approval: { sourceId: "filter-mail", approvedOn: "2026-12-15" } },
  };
  let onJobSnapshot;
  const normalSnapshot = onSnapshot.getMockImplementation();
  onSnapshot.mockImplementation((ref, callback, ...rest) => {
    const path = ref.path || ref;
    if (path.endsWith("/workOrders/job-1")) onJobSnapshot = callback;
    const docs = path.endsWith("/plans") ? [snapshot("pump-doc", { title: "Pump replacement" })]
      : path.endsWith("/solutions") ? [snapshot("filter-doc", { id: "filter-plan", title: "Filter replacement" })] : null;
    if (!docs) return normalSnapshot(ref, callback, ...rest);
    callback({ docs, empty: false, size: docs.length });
    return () => {};
  });
  mockWorkspaceCall.mockImplementation(async ({ action, number }) => ({
    data: action === "source" ? { subject: "Estimate #1772 approved" }
      : action === "applyApproval" ? { updated: true } : { number, approval: null },
  }));
  await openJob("/company/jobs/detail/job-1/billing", { emailWorkflowFlags: { quickBooksEstimates: true } });

  const pump = await screen.findByRole("region", { name: "Estimate number for Pump replacement" });
  const filter = screen.getByRole("region", { name: "Estimate number for Filter replacement" });
  expect(pump.closest("section[aria-labelledby='email-quickbooks-estimates']")).toContainElement(filter);
  expect(screen.getByRole("heading", { name: "Refine Estimate" }).compareDocumentPosition(pump) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(within(filter).getByRole("textbox")).toHaveValue("1772");
  fireEvent.change(within(pump).getByRole("textbox"), { target: { value: "1773" } });
  fireEvent.click(within(pump).getByRole("button", { name: "Save number" }));
  expect(await within(pump).findByRole("status")).toHaveTextContent("Email estimate number saved.");
  expect(mockWorkspaceCall).toHaveBeenCalledWith(expect.objectContaining({ action: "saveNumber", planId: "pump-doc", number: "1773" }));

  fireEvent.click(within(filter).getByRole("button", { name: "View source email" }));
  expect(await within(filter).findByText("Estimate #1772 approved")).toBeInTheDocument();
  expect(mockWorkspaceCall).toHaveBeenCalledWith(expect.objectContaining({ action: "source", planId: "filter-doc" }));
  expect(within(pump).queryByText("Estimate #1772 approved")).not.toBeInTheDocument();

  fireEvent.click(within(filter).getByRole("button", { name: "Apply approval to job" }));
  expect(await within(filter).findByRole("status")).toHaveTextContent("Approval applied to the job.");
  expect(mockWorkspaceCall).toHaveBeenCalledWith(expect.objectContaining({ action: "applyApproval", planId: "filter-doc" }));
  act(() => onJobSnapshot(snapshot("job-1", { ...mockJob, billingStatus: "Accepted", operationStatus: "Unscheduled" })));
  expect(within(screen.getByRole("banner")).getByText("Accepted", { exact: true })).toBeInTheDocument();
  expect(within(screen.getByRole("banner")).getByText("Unscheduled", { exact: true })).toBeInTheDocument();
});

test.each([
  ["Draft", "Estimate"],
  ["Invoiced", "Invoiced"],
])("saving an estimate draft moves %s billing to %s", async (before, expected) => {
  installEditablePlan();
  Object.assign(mockJob, { billingStatus: before, customerEmail: "customer@example.test" });
  await openJob("/company/jobs/detail/job-1/billing", { isFeatureEnabled: flag => flag === "feature_flag_004" });

  const saveDraft = await screen.findByRole("button", { name: "Save Draft" });
  await waitFor(() => expect(saveDraft).toBeEnabled());
  fireEvent.click(saveDraft);

  await waitFor(() => expect(toast.success).toHaveBeenCalledWith(expect.stringMatching(/^Estimate details saved/)));
  expect(mockJob).toEqual(expect.objectContaining({ billingStatus: expected, operationStatus: "Estimate Pending" }));
  expect(mockBatchWrites).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: "set", ref: expect.stringMatching(/^salesAgreements\//),
      data: expect.objectContaining({ status: "draft", selectedPlanId: "plan-A" }) }),
  ]));
});

test("the job header shows record details above the billing, operations, and priority pickers", async () => {
  mockJob.dateCreated = { toDate: () => new Date(2026, 10, 18, 9) };
  mockJob.updatedAt = { toDate: () => new Date(2026, 10, 20, 10, 30) };
  await openJob();

  const header = within(screen.getByRole("banner"));
  const title = header.getByRole("heading", { level: 1 });
  expect(title).toHaveTextContent(/^Job: JOB-1, Test Customer, Created November 18, 2026$/);
  expect(within(title).getByRole("link", { name: "Test Customer" }))
    .toHaveAttribute("href", "/company/customers/details/customer-1");
  expect(header.getByText("Last updated Nov 20, 2026 • 10:30 AM")).toBeInTheDocument();

  const pickerSection = header.getByRole("group", { name: "Job status and priority" });
  expect(within(pickerSection).getAllByRole("combobox")).toHaveLength(3);
  expect(pickerSection).not.toHaveTextContent(/JOB-1|Test Customer|Created|Last updated/);

  fireEvent.click(header.getByRole("button", { name: "View job history" }));
  expect(screen.getByRole("dialog", { name: "Job History" })).toBeInTheDocument();
});

test("every job detail section can open and close the history pop-up", async () => {
  await openJob();
  expect(screen.queryByRole("button", { name: /^History\b/ })).not.toBeInTheDocument();

  for (const section of ["Overview", "Job Plan", "Schedule & Work", "Billing"]) {
    fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${section}\\b`) }));
    expect(screen.queryByRole("dialog", { name: "Job History" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("View job history", { selector: "button" }));
    const history = screen.getByRole("dialog", { name: "Job History" });
    expect(within(history).getByRole("heading", { name: "Timeline" })).toBeInTheDocument();
    expect(within(history).getByRole("button", { name: "New Change Order" })).toBeInTheDocument();
    fireEvent.click(within(history).getByRole("button", { name: "Close" }));
    expect(history).not.toBeInTheDocument();
  }
});

const mockPlannedVisit = ({ status, linkedStopId, includeFollowUp = false, estimatedMinutes = 45 } = {}) => {
  mockPermissions.push("242");
  const visit = {
    name: "Install", taskIds: ["install"], description: "Prime the pump", estimatedMinutes,
    includeReadings: false, payrollMode: "custom", manualPayOverrideCents: 3500,
    manualPayOverrideNotes: "Approved visit amount",
    ...(status ? { status } : {}),
    ...(linkedStopId ? { scheduledServiceStopId: linkedStopId } : {}),
  };
  const task = { name: "Install pump", status: "Draft", payrollMode: "included" };
  const previousGetDocs = getDocs.getMockImplementation();
  getDocs.mockImplementation(async (ref) => {
    const path = ref.path || ref;
    if (path.endsWith("/plannedServiceStops")) return { docs: [
      snapshot("planned-visit", visit),
      ...(includeFollowUp ? [snapshot("follow-up", { name: "Follow-up", taskIds: [], payrollMode: "custom", manualPayOverrideCents: 0 })] : []),
    ] };
    if (path.endsWith("/workOrders/job-1/tasks")) return { docs: [snapshot("install", task)] };
    if (path.endsWith("/companyUsers")) return { docs: [snapshot("tech", { userId: "tech", userName: "Alex Technician" })] };
    return previousGetDocs(ref);
  });
  const previousGetDoc = getDoc.getMockImplementation();
  getDoc.mockImplementation(async (path) => {
    if (path.endsWith("/plannedServiceStops/planned-visit")) return snapshot("planned-visit", visit);
    if (path.endsWith("/tasks/install")) return snapshot("install", task);
    return previousGetDoc(path);
  });
  return visit;
};

test("the Schedule & Work popup predicts labor cost using the selected pay item and saves the same estimate", async () => {
  mockPermissions.push("242", "424");
  const repair = snapshot("repair", { name: "Repair pump", status: "Draft" });
  const originalGetDoc = getDoc.getMockImplementation();
  getDoc.mockImplementation((path) => path.endsWith("/tasks/repair") ? Promise.resolve(repair) : originalGetDoc(path));
  const originalGetDocs = getDocs.getMockImplementation();
  getDocs.mockImplementation(async (ref) => {
    const path = ref.path || ref;
    if (path.endsWith("/companyUsers")) return { docs: [snapshot("tech", { userId: "tech", userName: "Alex Technician" })] };
    if (path.endsWith("/workOrders/job-1/tasks")) return { docs: [repair] };
    if (path.endsWith("/companyPayTypes")) return { docs: [
      snapshot("flat-visit", { name: "Flat visit", useCase: "jobVisit", defaultRateType: "flatPerStop" }),
      snapshot("hourly-visit", { name: "Hourly visit", useCase: "jobVisit", defaultRateType: "hourly" }),
    ] };
    if (path.endsWith("/technicianRates")) return { docs: [
      snapshot("flat-rate", { technicianId: "tech", payTypeId: "flat-visit", payBasis: "serviceStop", rateType: "flatPerStop", amountCents: 7500 }),
      snapshot("hourly-rate", { technicianId: "tech", payTypeId: "hourly-visit", payBasis: "technicianHourly", rateType: "hourly", amountCents: 4800, effectiveStartDate: "2026-11-01" }),
    ] };
    return originalGetDocs(ref);
  });

  await openJob("/company/jobs/detail/job-1/actual");
  fireEvent.click(await screen.findByRole("button", { name: "Schedule Service Stop" }));
  fireEvent.click(within(await screen.findByRole("dialog", { name: "Schedule Service Stop" })).getByRole("button", { name: /^Service Stop\b/ }));
  const dialog = await screen.findByRole("dialog", { name: "Schedule Service Stop" });
  const controls = within(dialog);
  const estimate = controls.getByRole("status", { name: "Predicted labor cost" });
  const date = controls.getByLabelText("Service Date");
  expect(estimate).toHaveTextContent("Select a technician to calculate pay.");

  fireEvent.change(date, { target: { value: "2026-11-20" } });
  fireEvent.keyDown(controls.getByRole("combobox", { name: "Assign Technician" }), { key: "ArrowDown" });
  fireEvent.click(await controls.findByText("Alex Technician"));
  expect(estimate).toHaveTextContent("$75.00");

  fireEvent.keyDown(controls.getByRole("combobox", { name: "Pay Type" }), { key: "ArrowDown" });
  fireEvent.click(await controls.findByText("Hourly visit"));
  expect(estimate).toHaveTextContent("$48.00/hr");
  fireEvent.change(controls.getByLabelText("Estimated Duration (Min)"), { target: { value: "90" } });
  expect(estimate).toHaveTextContent("$72.00");

  fireEvent.change(date, { target: { value: "2026-10-20" } });
  expect(estimate).toHaveTextContent("Unavailable");
  expect(estimate).toHaveTextContent("No active technician rate matches this pay item");
  expect(estimate).not.toHaveTextContent("$0.00");

  fireEvent.change(date, { target: { value: "2026-11-20" } });
  fireEvent.click(controls.getByRole("button", { name: "Schedule Service Stop" }));
  await waitFor(() => expect(dialog).not.toBeInTheDocument());
  const scheduled = mockBatchWrites.find(({ ref }) => /\/serviceStops\/[^/]+$/.test(ref));
  expect(scheduled.data).toMatchObject({ payTypeId: "hourly-visit", estimatedPayCents: 7200, estimatedDuration: 90 });
});

test.each([
  ["create-plans", "Add Actual Stop"],
  ["actual", "Schedule Service Stop"],
])("the %s scheduler suggests unscheduled visits and links a selected visit to the real stop", async (section, action) => {
  mockPlannedVisit();
  const previousGetDocs = getDocs.getMockImplementation();
  getDocs.mockImplementation(async (ref) => {
    if ((ref.path || ref).endsWith("/plannedServiceStops")) {
      const { docs } = await previousGetDocs(ref);
      return { docs: [...docs, snapshot("cancelled", { name: "Old visit", status: "Cancelled" })] };
    }
    return previousGetDocs(ref);
  });
  await openJob(`/company/jobs/detail/job-1/${section}`);
  if (section === "create-plans") expect(screen.getByRole("button", { name: "Add Planned Stop", exact: true })).toBeInTheDocument();
  fireEvent.click(await screen.findByRole("button", { name: action, exact: true }));
  const chooser = await screen.findByRole("dialog", { name: "Schedule Service Stop" });
  const suggested = within(chooser).getByRole("region", { name: "Suggested planned visits" });
  expect(within(suggested).queryByText(/Old visit/)).not.toBeInTheDocument();
  fireEvent.click(within(suggested).getByRole("button", { name: /Schedule Install/ }));
  const dialog = await screen.findByRole("dialog", { name: "Schedule Install" });
  const fields = within(dialog);
  expect(fields.getByLabelText("Estimated Duration (Min)")).toHaveValue(45);
  expect(fields.getByDisplayValue("Prime the pump")).toBeInTheDocument();
  fireEvent.keyDown(fields.getByRole("combobox", { name: "Assign Technician" }), { key: "ArrowDown" });
  fireEvent.click(await fields.findByText("Alex Technician"));
  fireEvent.click(fields.getByRole("button", { name: "Schedule Visit" }));
  await waitFor(() => expect(dialog).not.toBeInTheDocument());
  const scheduled = mockBatchWrites.find(({ ref }) => /\/serviceStops\/[^/]+$/.test(ref));
  expect(scheduled.data).toMatchObject({ plannedServiceStopId: "planned-visit", estimatedDuration: 45, techId: "tech" });
  expect(mockBatchWrites).toEqual(expect.arrayContaining([
    expect.objectContaining({ ref: expect.stringMatching(/plannedServiceStops\/planned-visit$/), data: expect.objectContaining({ scheduledServiceStopId: scheduled.data.id }) }),
  ]));
});

test("Add Actual Stop borrows a recent stop type and records a standalone appointment in Schedule & Work", async () => {
  mockPlannedVisit();
  const priorStop = (id, typeId, operationStatus, serviceDate) => snapshot(id, {
    typeId, type: typeId, operationStatus, billingStatus: "Not Invoiced", category: "Job", serviceDate,
    serviceStopTypeUseCaseRawValue: "jobVisit",
  });
  const originalGetDocs = getDocs.getMockImplementation();
  getDocs.mockImplementation((ref) => {
    const path = ref.path || ref;
    if (path.endsWith("/companyPayTypes")) return Promise.resolve({ docs: [
      snapshot("job-visit", { name: "Job Visit", useCase: "jobVisit" }),
      snapshot("pump-service", { name: "Pump Service", useCase: "jobVisit" }),
    ] });
    if (path.endsWith("/serviceStops") && ref.constraints?.some(([field]) => field === "jobId")) return Promise.resolve({ docs: [
      priorStop("cancelled-stop", "job-visit", "Skipped", new Date(2026, 10, 20)),
      priorStop("completed-stop", "pump-service", "Finished", new Date(2026, 10, 19)),
    ] });
    return originalGetDocs(ref);
  });

  await openJob("/company/jobs/detail/job-1/create-plans");
  fireEvent.click(await screen.findByRole("button", { name: "Add Actual Stop" }));
  const chooser = await screen.findByRole("dialog", { name: "Schedule Service Stop" });
  fireEvent.click(within(chooser).getByRole("button", { name: /^Service Stop\b/ }));
  const fields = within(chooser);
  expect(fields.getByText("Pump Service")).toBeInTheDocument();
  expect(fields.getByText("Suggested from a recent service stop on this job.")).toBeInTheDocument();
  expect(fields.getByLabelText("Planned Operations Stop")).toHaveValue("");
  fireEvent.keyDown(fields.getByRole("combobox", { name: "Assign Technician" }), { key: "ArrowDown" });
  fireEvent.click(await fields.findByText("Alex Technician"));
  fireEvent.click(fields.getByRole("button", { name: "Schedule Service Stop" }));

  await screen.findByRole("button", { name: "Schedule Additional Stop" });
  const scheduled = mockBatchWrites.find(({ ref }) => /\/serviceStops\/[^/]+$/.test(ref));
  expect(scheduled.data).toMatchObject({ plannedServiceStopId: "", typeId: "pump-service", jobId: "job-1", techId: "tech" });
  expect(mockBatchWrites.some(({ ref }) => ref.includes("/plannedServiceStops/"))).toBe(false);
});

test.each([
  { estimatedMinutes: 45, scheduledMinutes: 45 },
  { estimatedMinutes: 0, scheduledMinutes: 15 },
])("Operations Plan schedules a visit with a $estimatedMinutes-minute estimate and immediately shows the appointment", async ({ estimatedMinutes, scheduledMinutes }) => {
  mockPlannedVisit({ includeFollowUp: true, estimatedMinutes });
  const previousGetDocs = getDocs.getMockImplementation();
  let finishRouteRefresh;
  const routeRefresh = new Promise((resolve) => { finishRouteRefresh = resolve; });
  getDocs.mockImplementation((ref) => (ref.path || ref).endsWith("/activeRoutes") ? routeRefresh : previousGetDocs(ref));
  await openJob("/company/jobs/detail/job-1/create-plans");
  const card = await screen.findByRole("article", { name: "Install" });
  expect(within(card).getByText("Unscheduled")).toBeInTheDocument();
  expect(card).toHaveClass("bg-white");
  fireEvent.click(await within(card).findByRole("button", { name: "Schedule" }));
  const dialog = await screen.findByRole("dialog", { name: "Schedule Install" });
  const controls = within(dialog);
  expect(controls.getByText(/Fixed service stop pay of \$35\.00 from the plan/)).toBeInTheDocument();
  expect(controls.queryByLabelText("Planned Operations Stop")).not.toBeInTheDocument();
  const advanced = controls.getByText("Advanced").parentElement;
  expect(advanced).not.toHaveAttribute("open");
  const durationInput = controls.getByLabelText("Estimated Duration (Min)");
  expect(durationInput).toHaveValue(estimatedMinutes);
  expect(durationInput).toBeValid();
  expect(controls.getByLabelText("Readings")).not.toBeChecked();
  expect(controls.getByDisplayValue("Prime the pump")).toBeInTheDocument();
  fireEvent.keyDown(controls.getByRole("combobox", { name: "Assign Technician" }), { key: "ArrowDown" });
  fireEvent.click(await controls.findByText("Alex Technician"));
  expect(controls.getByRole("status", { name: "Predicted labor cost" })).toHaveTextContent("$35.00");
  fireEvent.change(controls.getByLabelText("Service Date"), { target: { value: "2026-11-23" } });
  fireEvent.click(controls.getByRole("button", { name: "Schedule Visit" }));
  await waitFor(() => expect(dialog).not.toBeInTheDocument());

  const scheduled = mockBatchWrites.find(({ ref }) => /\/serviceStops\/[^/]+$/.test(ref));
  expect(scheduled.data).toMatchObject({
    plannedServiceStopId: "planned-visit", payrollMode: "custom", manualPayOverrideCents: 3500,
    manualPayOverrideNotes: "Approved visit amount", estimatedPayCents: 3500, tech: "Alex Technician",
    estimatedDuration: scheduledMinutes, duration: scheduledMinutes, description: "Prime the pump", includeReadings: false,
  });
  expect(mockBatchWrites).toEqual(expect.arrayContaining([
    expect.objectContaining({ ref: expect.stringMatching(/plannedServiceStops\/planned-visit$/), data: expect.objectContaining({ scheduledServiceStopId: scheduled.data.id }) }),
  ]));
  expect(within(card).getByText("Scheduled")).toBeInTheDocument();
  expect(card).toHaveClass("bg-emerald-50");
  expect(within(card).getByText("Nov 23, 2026 · Alex Technician")).toBeInTheDocument();
  expect(within(card).getByRole("link", { name: /^Visit/ })).toHaveAttribute("href", `/company/serviceStops/detail/${scheduled.data.id}`);
  expect(within(card).queryByRole("button", { name: "Schedule" })).not.toBeInTheDocument();
  expect(screen.getByText("1 of 2 scheduled")).toBeInTheDocument();
  const nextSchedule = within(screen.getByRole("article", { name: "Follow-up" })).getByRole("button", { name: "Schedule" });
  expect(nextSchedule).toBeDisabled();
  await act(async () => finishRouteRefresh({ docs: [] }));
  await waitFor(() => expect(nextSchedule).toBeEnabled());
});

test("the old planned-stop scheduling link opens the same compact dialog on the job plan", async () => {
  mockPlannedVisit();
  await openJob("/company/serviceStops/createNew/job-1?plannedStopId=planned-visit&category=jobVisit");
  const dialog = await screen.findByRole("dialog", { name: "Schedule Install" });
  expect(within(dialog).getByText("Advanced").parentElement).not.toHaveAttribute("open");
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(await screen.findByRole("article", { name: "Install" })).toBeInTheDocument();
  expect(mockBatchWrites).toHaveLength(0);
});

test("a service stop scheduled elsewhere updates the current Operations Plan through the live visit listener", async () => {
  mockPlannedVisit();
  const previousSnapshot = onSnapshot.getMockImplementation();
  let publishStops;
  onSnapshot.mockImplementation((ref, callback, ...args) => {
    if (ref.path?.endsWith("/serviceStops") && ref.constraints?.some(([field]) => field === "jobId")) {
      publishStops = callback;
    }
    return previousSnapshot(ref, callback, ...args);
  });
  await openJob("/company/jobs/detail/job-1/create-plans");
  const card = await screen.findByRole("article", { name: "Install" });
  expect(within(card).getByText("Unscheduled")).toBeInTheDocument();
  const actual = { plannedServiceStopId: "planned-visit", operationStatus: "Not Finished", tech: "Remote technician", internalId: "SS42" };
  await act(async () => publishStops({ docChanges: () => [{ type: "added", doc: snapshot("remote-visit", actual) }] }));
  expect(within(card).getByText("Scheduled")).toBeInTheDocument();
  expect(within(card).getByText("Remote technician")).toBeInTheDocument();
  await act(async () => publishStops({ docChanges: () => [{ type: "modified", doc: snapshot("remote-visit", { ...actual, operationStatus: "Finished" }) }] }));
  expect(within(card).getByText("Completed")).toBeInTheDocument();
});

test("the planned visit transaction rejects an appointment saved by another scheduler", async () => {
  const visit = mockPlannedVisit();
  await openJob("/company/jobs/detail/job-1/create-plans");
  fireEvent.click(within(await screen.findByRole("article", { name: "Install" })).getByRole("button", { name: "Schedule" }));
  const dialog = await screen.findByRole("dialog", { name: "Schedule Install" });
  const controls = within(dialog);
  fireEvent.keyDown(controls.getByRole("combobox", { name: "Assign Technician" }), { key: "ArrowDown" });
  fireEvent.click(await controls.findByText("Alex Technician"));
  const previousGetDoc = getDoc.getMockImplementation();
  getDoc.mockImplementation(async (path) => path.endsWith("/serviceStops/remote-visit")
    ? snapshot("remote-visit", { operationStatus: "Not Finished" })
    : previousGetDoc(path));
  visit.scheduledServiceStopId = "remote-visit";
  fireEvent.click(controls.getByRole("button", { name: "Schedule Visit" }));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith("This planned visit already has a scheduled service stop."));
  expect(mockBatchWrites).toHaveLength(0);
});

test("old history links open the pop-up and change-order notes can take users to Billing", async () => {
  const readSnapshot = onSnapshot.getMockImplementation();
  onSnapshot.mockImplementation((ref, callback, ...args) => {
    const path = ref.path || ref;
    if (path.endsWith("/workOrders/job-1/history")) {
      callback({ docs: [snapshot("event-1", { title: "Scope reviewed" })] });
      return () => {};
    }
    if (path.endsWith("/workOrders/job-1/changeOrders")) {
      callback({ docs: [snapshot("order-1", {
        title: "Replace pump",
        customerMessage: "The new pump is included in this estimate.",
        laborCostImpactCents: 1500,
        materialCostImpactCents: 3500,
      })] });
      return () => {};
    }
    return readSnapshot(ref, callback, ...args);
  });

  await openJob("/company/jobs/detail/job-1/history");
  const history = screen.getByRole("dialog", { name: "Job History" });
  expect(within(history).getByText("Scope reviewed")).toBeInTheDocument();
  expect(within(history).getByText("Replace pump")).toBeInTheDocument();
  expect(within(history).getByText("Cost Impact").parentElement).toHaveTextContent("$50.00");
  fireEvent.click(within(history).getByRole("button", { name: "Use In Estimate" }));
  expect(history).not.toBeInTheDocument();
  expect(await screen.findByRole("heading", { name: "Billing", exact: true })).toBeInTheDocument();
});

const quickAddTitle = "Quick Add Pay Type & Rates";

test.each(["button", "search"])("quick adding a pay type and rates from the %s selects it without clearing the service draft", async (entry) => {
  mockPermissions.push("424");
  const payType = { id: "filter", companyId: "company-1", name: "Filter cleaning" };
  mockWorkspaceCall.mockResolvedValue({ data: { payType } });
  const picker = await openServiceCreator();
  fireEvent.change(screen.getByLabelText("Service Name"), { target: { value: "Service draft" } });
  fireEvent.change(screen.getByLabelText("Description"), { target: { value: "Keep this description" } });
  if (entry === "search") {
    fireEvent.change(picker, { target: { value: "Filter cleaning" } });
    fireEvent.click(await screen.findByText('Quick add pay type "Filter cleaning"'));
  } else {
    fireEvent.click(screen.getByRole("button", { name: quickAddTitle }));
  }
  const dialog = await screen.findByRole("dialog", { name: quickAddTitle });
  const name = within(dialog).getByLabelText("Name");
  expect(name).toHaveValue(entry === "button" ? "" : "Filter cleaning");
  if (entry === "button") fireEvent.change(name, { target: { value: "Filter cleaning" } });
  const amount = within(dialog).getByLabelText(/Pay amount/);
  await waitFor(() => expect(amount).toBeEnabled());
  fireEvent.change(amount, { target: { value: "45.25" } });
  const submit = within(dialog).getByRole("button", { name: "Create & select" });
  await waitFor(() => expect(submit).toBeEnabled());
  fireEvent.click(submit);
  await waitFor(() => expect(screen.queryByRole("dialog", { name: quickAddTitle })).not.toBeInTheDocument());
  expect(httpsCallable).toHaveBeenCalledWith(expect.anything(), "manageTechnicianRates");
  expect(mockWorkspaceCall).toHaveBeenCalledWith(expect.objectContaining({ companyId: "company-1", quickAdd: expect.objectContaining({
    name: payType.name, bucketId: "job", amountCents: 4525,
  }) }));
  expect(setDoc).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Service Name")).toHaveValue("Service draft");
  expect(screen.getByLabelText("Description")).toHaveValue("Keep this description");
  expect(screen.getByText("Filter cleaning", { exact: true })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Add Task", exact: true }));
  expect(screen.getByPlaceholderText("Clean filter")).toHaveValue("Filter cleaning");
});

test("the service catalog can quick add a pay type without opening a service draft", async () => {
  mockPermissions.push("424");
  mockWorkspaceCall.mockResolvedValue({ data: { payType: { id: "filter", companyId: "company-1", name: "Filter cleaning" } } });
  await openServiceCatalog();
  fireEvent.click(screen.getByRole("button", { name: quickAddTitle }));
  const dialog = within(await screen.findByRole("dialog", { name: quickAddTitle }));
  const amount = dialog.getByLabelText(/Pay amount/);
  await waitFor(() => expect(amount).toBeEnabled());
  fireEvent.change(dialog.getByLabelText("Name"), { target: { value: "Filter cleaning" } });
  fireEvent.change(amount, { target: { value: "0" } });
  fireEvent.click(dialog.getByRole("button", { name: "Create pay type and rates" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: quickAddTitle })).not.toBeInTheDocument());
  expect(mockWorkspaceCall).toHaveBeenCalledWith(expect.objectContaining({ quickAdd: expect.objectContaining({ amountCents: 0 }) }));
  expect(screen.getByRole("button", { name: "Create Service", exact: true })).toBeVisible();
  expect(screen.queryByLabelText("Service Name")).not.toBeInTheDocument();
});

test("canceling pay item creation keeps the service draft and does not create an item", async () => {
  mockPermissions.push("424");
  await openServiceCreator();
  fireEvent.change(screen.getByLabelText("Service Name"), { target: { value: "Service draft" } });
  fireEvent.click(screen.getByRole("button", { name: quickAddTitle }));
  const dialog = await screen.findByRole("dialog", { name: quickAddTitle });
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: quickAddTitle })).not.toBeInTheDocument());
  expect(screen.getByLabelText("Service Name")).toHaveValue("Service draft");
  expect(mockWorkspaceCall).not.toHaveBeenCalled();
});

test("service editors without Manage Payroll permission can search but cannot create pay items", async () => {
  const picker = await openServiceCreator();
  expect(screen.queryByRole("button", { name: quickAddTitle })).not.toBeInTheDocument();
  fireEvent.change(picker, { target: { value: "New payroll item" } });
  expect(await screen.findByText("No matching payroll pay items")).toBeInTheDocument();
  expect(screen.queryByText('Quick add pay type "New payroll item"')).not.toBeInTheDocument();
  expect(mockWorkspaceCall).not.toHaveBeenCalled();
});

test("site edits are customer-scoped, save with history, and refresh the displayed address", async () => {
  Object.assign(mockJob, { companyEquipmentIds: ["old-pump"], equipmentNames: ["Old pump"], bodyOfWaterIds: ["old-pool"], bodyOfWaterNames: ["Old pool"] });
  await openJob();
  await enterEdit();
  await chooseNewSite();
  expect(getDocs).toHaveBeenCalledWith(expect.objectContaining({
    path: "companies/company-1/serviceLocations", constraints: [["customerId", "==", "customer-1"]],
  }));
  const headerControls = screen.getByRole("button", { name: "Cancel", exact: true }).parentElement;
  fireEvent.click(within(headerControls).getByRole("button", { name: "Save", exact: true }));
  await screen.findByText("22 New Street");
  expect(mockJob).toEqual(expect.objectContaining({ serviceLocationId: "site-2", serviceLocationName: "Spa", equipmentId: "", bodyOfWaterId: "", equipmentIds: [], companyEquipmentIds: [], equipmentNames: [], bodyOfWaterIds: [], bodyOfWaterNames: [] }));
  await waitFor(() => expect(screen.getAllByText("None selected")).toHaveLength(2));
  expect(setDoc).toHaveBeenCalledWith(expect.stringContaining("/history/"), expect.objectContaining({
    changes: expect.arrayContaining([expect.objectContaining({ field: "serviceLocationId", before: "Pool — 11 Old Street", after: "Spa — 22 New Street" })]),
  }));
  expect(getDocs).toHaveBeenCalledWith(expect.objectContaining({
    path: "companies/company-1/equipment", constraints: [["serviceLocationId", "==", "site-2"]],
  }));
});

test("the overview shows every job selection and View site opens the complete location inventory without writes", async () => {
  mockPermissions = [];
  Object.assign(mockJob, { bodyOfWaterIds: ["old-pool", "spa"], companyEquipmentIds: ["old-pump", "filter"] });
  const originalGetDocs = getDocs.getMockImplementation();
  getDocs.mockImplementation(async (ref) => {
    const path = ref.path || ref;
    const records = path.endsWith("bodiesOfWater") ? [
      { id: "old-pool", name: "Main pool", gallons: 16000, material: "Plaster", waterType: "Salt Water" },
      { id: "spa", name: "Spa" },
    ] : path.endsWith("equipment") ? [
      { id: "old-pump", name: "Backwash valve", type: "Valve", make: "Pentair", model: "FullFlo", bodyOfWaterId: "old-pool", status: "Needs Repair", notes: "Leaking O-rings" },
      { id: "filter", name: "Main filter", type: "Filter" },
      { id: "heater", name: "Spa heater", type: "Heater" },
    ] : null;
    return records ? { docs: records.map((row) => snapshot(row.id, row)), empty: false } : originalGetDocs(ref);
  });
  await openJob();
  const bodies = screen.getByRole("list", { name: "Selected bodies of water" });
  expect(within(bodies).getAllByRole("link")).toHaveLength(2);
  expect(within(bodies).getByRole("link", { name: "Main pool" })).toHaveAttribute("href", "/company/bodiesOfWater/detail/old-pool");
  const equipment = screen.getByRole("list", { name: "Selected equipment" });
  expect(within(equipment).getAllByRole("link")).toHaveLength(2);
  expect(equipment).not.toHaveTextContent("Spa heater");

  fireEvent.click(screen.getByRole("button", { name: "View site" }));
  const dialog = await screen.findByRole("dialog", { name: "Site details" });
  expect(within(dialog).getByText("Bodies of water (2)")).toBeInTheDocument();
  expect(within(dialog).getByText("Equipment (3)")).toBeInTheDocument();
  expect(within(dialog).getByRole("link", { name: "Spa heater" })).toBeInTheDocument();
  expect(within(dialog).getByText("16,000 gallons · Salt Water · Plaster")).toBeInTheDocument();
  expect(within(dialog).getByText("Needs Repair")).toBeInTheDocument();
  expect(within(dialog).getByText("Leaking O-rings")).toBeInTheDocument();
  expect(within(dialog).getAllByText("Selected for this job")).toHaveLength(4);
  expect(within(dialog).getByRole("link", { name: "Open full site" })).toHaveAttribute("href", "/company/serviceLocations/detail/site-1");
  expect(getDocs).toHaveBeenCalledWith(expect.objectContaining({ path: "companies/company-1/equipment", constraints: [["serviceLocationId", "==", "site-1"]] }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Close site details" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Site details" })).not.toBeInTheDocument());
  expect(updateDoc).not.toHaveBeenCalled();
  expect(setDoc).not.toHaveBeenCalled();
});

test("missing site records retain the selected names and an empty site has clear messages", async () => {
  Object.assign(mockJob, { bodyOfWaterName: "Original pool", equipmentName: "Original pump" });
  await openJob();
  expect(screen.getByRole("list", { name: "Selected bodies of water" })).toHaveTextContent("Original pool");
  expect(screen.getByRole("list", { name: "Selected equipment" })).toHaveTextContent("Original pump");
  expect(screen.queryByText("old-pump")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "View site" }));
  const dialog = await screen.findByRole("dialog", { name: "Site details" });
  expect(within(dialog).getByText("No bodies of water at this site.")).toBeInTheDocument();
  expect(within(dialog).getByText("No equipment at this site.")).toBeInTheDocument();
});

test("a failed site inventory read can be retried from the popup", async () => {
  const originalGetDocs = getDocs.getMockImplementation();
  let failInventory = true;
  getDocs.mockImplementation(async (ref) => {
    if ((ref.path || ref).endsWith("equipment") && failInventory) throw new Error("Site inventory unavailable");
    return originalGetDocs(ref);
  });
  const consoleError = jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    await openJob();
    fireEvent.click(screen.getByRole("button", { name: "View site" }));
    const dialog = await screen.findByRole("dialog", { name: "Site details" });
    expect(within(dialog).getByRole("alert")).toBeInTheDocument();
    expect(within(dialog).queryByText("No equipment at this site.")).not.toBeInTheDocument();
    failInventory = false;
    fireEvent.click(within(dialog).getByRole("button", { name: "Try again" }));
    await within(dialog).findByText("No equipment at this site.");
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
  } finally {
    consoleError.mockRestore();
  }
});

test("canceling Edit discards a site selection", async () => {
  await openJob();
  await enterEdit();
  await chooseNewSite();
  fireEvent.click(screen.getByRole("button", { name: "Cancel", exact: true }));
  expect(screen.getByText("11 Old Street")).toBeInTheDocument();
  expect(updateDoc).not.toHaveBeenCalled();
  await enterEdit();
  expect(screen.getByText("Pool — 11 Old Street")).toBeInTheDocument();
});

test.each([
  ["Cancel to Potential Work", appConfirm, "Cancel to Potential Work"],
  ["Cancel Job Only", appPrompt, "Cancel Job Only"],
  ["Customer Took Care Of It", appPrompt, "Customer Took Care Of It"],
  ["Delete Job", appConfirm, "Delete Job"],
])("Actions opens %s without Edit and keeps its confirmation", async (label, confirm, title) => {
  await openJob();
  expect(screen.queryByRole("button", { name: /^Cancel to Potential Work/ })).not.toBeInTheDocument();
  openActions();
  fireEvent.click(await screen.findByRole("menuitem", { name: "Delete", exact: true }));
  const dialog = await screen.findByRole("dialog", { name: "Cancel or delete job" });
  expect(within(dialog).getByRole("button", { name: /^Cancel Job Only/ })).toBeEnabled();
  expect(within(dialog).getByRole("button", { name: /^Customer Took Care Of It/ })).toBeEnabled();
  expect(within(dialog).getByRole("button", { name: /^Delete Job/ })).toBeEnabled();
  fireEvent.click(within(dialog).getByRole("button", { name: new RegExp(`^${label}`) }));
  await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title })));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(updateDoc).not.toHaveBeenCalled();
});

test("delete-only roles can open the popup while finished jobs stay protected", async () => {
  mockPermissions = ["26"];
  mockJob.operationStatus = "Finished";
  await openJob();
  openActions();
  fireEvent.click(await screen.findByRole("menuitem", { name: "Delete", exact: true }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).queryByRole("button", { name: /^Cancel Job Only/ })).not.toBeInTheDocument();
  expect(within(dialog).getByRole("button", { name: /^Delete Job/ })).toBeDisabled();
});

const openFinishedJobForInvoicing = async (createInvoice, section = "overview") => {
  Object.assign(mockJob, { operationStatus: "Finished", billingStatus: "Accepted", rate: 10000 });
  const originalGetDoc = getDoc.getMockImplementation();
  getDoc.mockImplementation(async (path) => path === "salesInvoices/job-invoice"
    ? snapshot("job-invoice", { companyId: "company-1", jobId: "job-1", status: "open" })
    : originalGetDoc(path));
  const originalCallable = httpsCallable.getMockImplementation();
  httpsCallable.mockImplementation((target, name) => name === "createJobSalesInvoice"
    ? createInvoice
    : originalCallable(target, name));
  await openJob(`/company/jobs/detail/job-1/${section}`, { isFeatureEnabled: flag => flag === "feature_flag_004" });
};

test("finished job conversion omits the email format and shows progress until the job is saved", async () => {
  let completeInvoiceRequest;
  const createInvoice = jest.fn(() => new Promise(resolve => { completeInvoiceRequest = resolve; }));
  await openFinishedJobForInvoicing(createInvoice);
  let completeJobSave;
  const originalUpdateDoc = updateDoc.getMockImplementation();
  updateDoc.mockImplementation(async (path, data) => {
    if (path.endsWith("workOrders/job-1") && data.billingStatus === "Invoiced") {
      await new Promise(resolve => { completeJobSave = resolve; });
    }
    return originalUpdateDoc(path, data);
  });

  openActions();
  fireEvent.click(await screen.findByRole("menuitem", { name: "Convert to Invoice" }));
  const dialog = await screen.findByRole("dialog", { name: "Converting job to invoice…" });
  await waitFor(() => expect(createInvoice).toHaveBeenCalledTimes(1));
  const [request] = createInvoice.mock.calls[0];
  expect(request).toEqual(expect.objectContaining({ jobId: "job-1", requireEmail: false }));
  expect(request).not.toHaveProperty("customerPresentation");

  await act(async () => completeInvoiceRequest({ data: { id: "job-invoice" } }));
  expect(dialog).toBeInTheDocument();
  await waitFor(() => expect(updateDoc).toHaveBeenCalledWith("companies/company-1/workOrders/job-1",
    expect.objectContaining({ billingStatus: "Invoiced", salesInvoiceId: "job-invoice" })));
  await act(async () => completeJobSave());
  expect(dialog).not.toBeInTheDocument();
  expect(toast.success).toHaveBeenCalledWith("Job converted to invoice.");
});

test("failed invoice conversion closes the popup and lets the user retry", async () => {
  const createInvoice = jest.fn()
    .mockRejectedValueOnce(new Error("Invoice service unavailable."))
    .mockResolvedValueOnce({ data: { id: "job-invoice" } });
  const consoleError = jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    await openFinishedJobForInvoicing(createInvoice, "actual");
    const convert = await screen.findByRole("button", { name: "Convert to Invoice" });
    fireEvent.click(convert);
    expect(screen.getByRole("dialog", { name: "Converting job to invoice…" })).toBeInTheDocument();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Invoice service unavailable."));
    expect(screen.queryByRole("dialog", { name: "Converting job to invoice…" })).not.toBeInTheDocument();
    expect(mockJob.billingStatus).toBe("Accepted");
    expect(convert).toBeEnabled();
    fireEvent.click(convert);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Job converted to invoice."));
    expect(createInvoice).toHaveBeenCalledTimes(2);
  } finally {
    consoleError.mockRestore();
  }
});

test("Jobs emails a total-only invoice from its accepted estimate without rewriting the estimate", async () => {
  Object.assign(mockJob, { salesAgreementId: "accepted", customerEmail: "customer@example.test" });
  const lineItems = [{ id: "service", name: "Filter cleaning", quantity: 1, unitAmountCents: 10000, totalAmountCents: 10000 }];
  const savedInvoice = { companyId: "company-1", jobId: "job-1", status: "open", customerPresentation: "totalOnly", lineItems };
  const originalGetDoc = getDoc.getMockImplementation();
  getDoc.mockImplementation(async path => {
    if (path === "salesAgreements/accepted") return snapshot("accepted", {
      companyId: "company-1", jobId: "job-1", customerId: "customer-1", sourceType: "oneOffJob", status: "accepted", lineItems,
    });
    if (path === "salesInvoices/job-invoice") return snapshot("job-invoice", savedInvoice);
    return originalGetDoc(path);
  });
  const createInvoice = jest.fn().mockResolvedValue({ data: { id: "job-invoice" } });
  const sendInvoice = jest.fn().mockResolvedValue({ data: {} });
  const originalCallable = httpsCallable.getMockImplementation();
  httpsCallable.mockImplementation((target, name) => {
    if (name === "createJobSalesInvoice") return createInvoice;
    if (name === "sendSalesInvoiceEmail") return sendInvoice;
    return originalCallable(target, name);
  });
  await openJob(undefined, { isFeatureEnabled: flag => flag === "feature_flag_004" });
  openActions();
  fireEvent.click(await screen.findByRole("menuitem", { name: "Email Invoice" }));
  const dialog = await screen.findByRole("dialog", { name: "Email invoice" });
  fireEvent.click(within(dialog).getByRole("radio", { name: /Total only/ }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Send email" }));
  await waitFor(() => expect(sendInvoice).toHaveBeenCalledWith(expect.objectContaining({
    invoiceId: "job-invoice", customerPresentation: "totalOnly",
  })));
  expect(createInvoice).toHaveBeenCalledWith(expect.objectContaining({
    agreementId: "accepted", customerPresentation: "totalOnly",
  }));
  expect(setDoc.mock.calls.some(([path]) => path === "salesAgreements/accepted")).toBe(false);
});

test("a site that no longer belongs to the customer cannot be saved", async () => {
  await openJob();
  await enterEdit();
  await chooseNewSite();
  getDoc.mockResolvedValueOnce(snapshot("site-2", { ...mockSites["site-2"], customerId: "another-customer" }));
  const headerControls = screen.getByRole("button", { name: "Cancel", exact: true }).parentElement;
  fireEvent.click(within(headerControls).getByRole("button", { name: "Save", exact: true }));
  await act(async () => {});
  expect(updateDoc).not.toHaveBeenCalled();
  expect(mockJob.serviceLocationId).toBe("site-1");
});

const installTemplateFixtures = (discount) => {
  const previousGetDoc = getDoc.getMockImplementation();
  const previousGetDocs = getDocs.getMockImplementation();
  const template = { id: 'template-1', name: 'Pump repair', description: 'Repair using the standard kit', isActive: true, taskCount: 1, laborLineCount: 1, discount };
  const oldTask = { id: 'existing-task', name: 'Existing inspection', status: 'Draft', type: 'General' };
  mockJob.laborLineItems = [{ id: 'existing-line', name: 'Existing inspection service', quantity: 1, totalPriceCents: 5000, unitPriceCents: 5000, internalCostCents: 1000, taskIds: ['existing-task'] }];
  getDoc.mockImplementation(async (path) => path.endsWith('jobTemplates/template-1') ? snapshot('template-1', template) : previousGetDoc(path));
  getDocs.mockImplementation(async (ref) => {
    const path = ref.path || ref;
    let docs;
    if (path.endsWith('/jobTemplates')) docs = [snapshot('template-1', template), snapshot('inactive-template', { name: 'Archived template', isActive: false })];
    else if (path.endsWith('/jobTemplates/template-1/tasks')) docs = [snapshot('template-task', { name: 'Template repair task', type: 'Repair', contractedRate: 3000 })];
    else if (path.endsWith('/jobTemplates/template-1/plannedServiceStops')) docs = [snapshot('template-stop', { name: 'Repair visit', taskTemplateIds: ['template-task'] })];
    else if (path.endsWith('/jobTemplates/template-1/laborLineItems')) docs = [snapshot('template-line', { name: 'Template repair service', quantity: 1, totalPriceCents: 10000, internalCostCents: 3000, taskTemplateIds: ['template-task'], plannedServiceStopTemplateIds: ['template-stop'] })];
    else if (path.endsWith('/jobTemplates/template-1/shoppingItems')) docs = [snapshot('template-product', { name: 'Repair seal', quantity: '2', plannedUnitPriceCents: 500, plannedUnitCostCents: 200, linkedTaskId: 'template-task' })];
    else if (path.endsWith('/workOrders/job-1/tasks')) docs = [snapshot('existing-task', oldTask)];
    else return previousGetDocs(ref);
    return { docs, empty: !docs.length, size: docs.length };
  });
};

const chooseJobTemplate = async () => {
  fireEvent.click(screen.getByRole('button', { name: /^Job Plan/ }));
  const button = await screen.findByRole('button', { name: 'Use Template', exact: true });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  const dialog = await screen.findByRole('dialog', { name: 'Use Template' });
  const input = await within(dialog).findByRole('combobox', { name: 'Job template' });
  await waitFor(() => expect(input).toBeEnabled());
  fireEvent.keyDown(input, { key: 'ArrowDown', code: 'ArrowDown' });
  expect(screen.queryByText('Archived template')).not.toBeInTheDocument();
  fireEvent.click(await screen.findByText('Pump repair'));
  return dialog;
};

test.each([
  ['add', 2, 16000],
  ['overwrite', 1, 11000],
])('Use Template %s saves the scope and calculated plan together', async (mode, expectedTasks, expectedPrice) => {
  installTemplateFixtures();
  await openJob();
  const dialog = await chooseJobTemplate();
  if (mode === 'overwrite') fireEvent.click(within(dialog).getByRole('radio', { name: /^Overwrite Planned Scope/ }));
  fireEvent.click(within(dialog).getByRole('button', { name: mode === 'add' ? 'Add to Job' : 'Overwrite Planned Scope', exact: true }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  const plan = mockBatchWrites.find((write) => write.type === 'set' && write.ref.includes('/plans/')).data;
  expect(plan).toEqual(expect.objectContaining({ taskCount: expectedTasks, totalAmountCents: expectedPrice, isAccepted: false, sourceTemplateId: 'template-1' }));
  const task = plan.tasks.find((item) => item.sourceTemplateTaskId === 'template-task');
  const stop = plan.plannedServiceStops[0];
  expect(stop.taskIds).toEqual([task.id]);
  expect(plan.laborLineItems.find((line) => line.sourceTemplateLaborLineId)).toEqual(expect.objectContaining({ taskIds: [task.id], plannedServiceStopIds: [stop.id] }));
  expect(plan.shoppingItems[0]).toEqual(expect.objectContaining({ jobId: 'job-1', customerId: 'customer-1', serviceLocationId: 'site-1', linkedTaskId: task.id }));
  expect(mockBatchWrites.some((write) => write.type === 'delete' && write.ref === 'existing-task')).toBe(mode === 'overwrite');
  expect(mockJob).toEqual(expect.objectContaining({ customerId: 'customer-1', serviceLocationId: 'site-1', billingStatus: 'Draft', operationStatus: 'Estimate Pending' }));
  expect(screen.queryByText('Unsaved Changes')).not.toBeInTheDocument();
  expect(setDoc).toHaveBeenCalledWith(expect.stringContaining('/history/'), expect.objectContaining({ eventType: 'Template', metadata: expect.objectContaining({ mode, templateId: 'template-1' }) }));
});

test('adding a template discounts its combined services and products without discounting the existing work', async () => {
  installTemplateFixtures({ type: 'percentage', basisPoints: 1250 });
  await openJob();
  const dialog = await chooseJobTemplate();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Add to Job', exact: true }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  const plan = mockBatchWrites.find((write) => write.type === 'set' && write.ref.includes('/plans/')).data;
  expect(plan).toEqual(expect.objectContaining({ subtotalAmountCents: 16000, discountAmountCents: 1375, totalAmountCents: 14625 }));
  expect(mockJob).toEqual(expect.objectContaining({ estimateSubtotalCents: 16000, estimateDiscountCents: 1375, estimateTotalCents: 14625 }));
});

test('failed template writes leave the picker open and the original workspace displayed', async () => {
  installTemplateFixtures();
  mockBatchError = new Error('Unable to save template changes');
  const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await openJob();
    const dialog = await chooseJobTemplate();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add to Job', exact: true }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Unable to save template changes');
    expect(mockJob.activePlanId).toBeUndefined();
    expect(mockJob.laborLineItems).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel', exact: true }));
    expect(screen.queryByText('Template repair service')).not.toBeInTheDocument();
  } finally { consoleError.mockRestore(); }
});

test('applying a template to an accepted plan creates a draft and retains the accepted snapshot', async () => {
  installTemplateFixtures();
  mockJob.activePlanId = 'accepted-plan';
  mockJob.acceptedPlanId = 'accepted-plan';
  const acceptedPlan = { id: 'accepted-plan', title: 'Accepted repair', status: 'Accepted', isAccepted: true, isActivePlan: true, tasks: [], plannedServiceStops: [], shoppingItems: [], laborLineItems: mockJob.laborLineItems };
  onSnapshot.mockImplementation((ref, callback) => {
    const docs = (ref.path || ref).endsWith('/plans') ? [snapshot('accepted-plan', acceptedPlan)] : [];
    callback(typeof ref === "string" && ref.split("/").length % 2 === 0 ? snapshot(ref.split("/").pop(), ref.endsWith("/workOrders/job-1") ? mockJob : null) : { docs, empty: !docs.length, size: docs.length });
    return () => {};
  });
  await openJob();
  const dialog = await chooseJobTemplate();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Add to Job', exact: true }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  const savedPlan = mockBatchWrites.find((write) => write.type === 'set' && write.ref.includes('/plans/') && write.data.tasks).data;
  expect(savedPlan.id).not.toBe('accepted-plan');
  expect(savedPlan.status).toBe('Draft');
  expect(mockJob.acceptedPlanId).toBe('accepted-plan');
  expect(mockBatchWrites.find((write) => write.ref.endsWith('/accepted-plan')).data).toEqual(expect.objectContaining({ isActivePlan: false }));
  expect(acceptedPlan.isAccepted).toBe(true);
});

test('Use Template is hidden without permission to build job plans', async () => {
  mockPermissions = [];
  await openJob();
  fireEvent.click(screen.getByRole('button', { name: /^Job Plan/ }));
  expect(screen.queryByRole('button', { name: 'Use Template', exact: true })).not.toBeInTheDocument();
});

const installSavedPlanFixtures = () => {
  mockJob.activePlanId = 'plan-A';
  const plans = ['A', 'B'].map((name) => ({ id: `plan-${name}`, title: `Saved plan ${name}`, status: 'Draft',
    tasks: [], plannedServiceStops: [], shoppingItems: [], laborLineItems: [], totalAmountCents: 0 }));
  onSnapshot.mockImplementation((ref, callback) => {
    const docs = (ref.path || ref).endsWith('/plans') ? plans.map((plan) => snapshot(plan.id, plan)) : [];
    callback(typeof ref === "string" && ref.split("/").length % 2 === 0 ? snapshot(ref.split("/").pop(), ref.endsWith("/workOrders/job-1") ? mockJob : null) : { docs, empty: !docs.length, size: docs.length });
    return () => {};
  });
  appConfirm.mockResolvedValue(true);
  return plans;
};

test('loading a saved plan uses the protected server workflow and refreshes its committed selection', async () => {
  installSavedPlanFixtures();
  mockWorkspaceCall.mockImplementation(async () => {
    mockJob.activePlanId = 'plan-B';
    mockJob.laborLineItems = [{ id: 'server-line', name: 'Committed service', totalPriceCents: 20000 }];
    return { data: { planId: 'plan-B' } };
  });
  await openJob();
  fireEvent.click(screen.getByRole('button', { name: /^Job Plan/ }));
  const selector = await screen.findByRole('combobox', { name: 'Editing plan' });
  await waitFor(() => expect(selector).toBeEnabled());
  fireEvent.change(selector, { target: { value: 'plan-B' } });
  await waitFor(() => expect(selector).toHaveValue('plan-B'));
  expect(httpsCallable).toHaveBeenCalledWith(expect.anything(), 'applyJobPlanWorkspace');
  expect(mockWorkspaceCall).toHaveBeenCalledWith(expect.objectContaining({ jobId: 'job-1', planId: 'plan-B', mode: 'load', idToken: 'test-token' }));
  expect(deleteDoc).not.toHaveBeenCalled();
  expect(updateDoc).not.toHaveBeenCalled();
  expect(setDoc).not.toHaveBeenCalled();
  expect(mockJob.laborLineItems[0].id).toBe('server-line');
});

test('a scope conflict keeps the current plan and shows the server explanation without client writes', async () => {
  installSavedPlanFixtures();
  mockWorkspaceCall.mockRejectedValue(new Error('This plan would remove completed work.'));
  const errorToast = jest.spyOn(toast, 'error');
  const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await openJob();
    fireEvent.click(screen.getByRole('button', { name: /^Job Plan/ }));
    const selector = await screen.findByRole('combobox', { name: 'Editing plan' });
    await waitFor(() => expect(selector).toBeEnabled());
    fireEvent.change(selector, { target: { value: 'plan-B' } });
    await waitFor(() => expect(errorToast).toHaveBeenCalledWith('This plan would remove completed work.'));
    expect(selector).toHaveValue('plan-A');
    expect(mockJob.activePlanId).toBe('plan-A');
    expect(deleteDoc).not.toHaveBeenCalled();
    expect(updateDoc).not.toHaveBeenCalled();
    expect(setDoc).not.toHaveBeenCalled();
  } finally { errorToast.mockRestore(); consoleError.mockRestore(); }
});

test('staff plan acceptance sends the accept action through the same server workflow', async () => {
  installSavedPlanFixtures();
  mockWorkspaceCall.mockImplementation(async () => {
    Object.assign(mockJob, { activePlanId: 'plan-B', acceptedPlanId: 'plan-B', billingStatus: 'Accepted', operationStatus: 'Unscheduled' });
    return { data: { planId: 'plan-B' } };
  });
  await openJob();
  const buttons = await screen.findAllByRole('button', { name: 'Accept Plan', exact: true });
  fireEvent.click(buttons[1]);
  await waitFor(() => expect(mockWorkspaceCall).toHaveBeenCalledWith(expect.objectContaining({ planId: 'plan-B', mode: 'accept' })));
  await waitFor(() => expect(mockJob.acceptedPlanId).toBe('plan-B'));
  expect(deleteDoc).not.toHaveBeenCalled();
  expect(updateDoc).not.toHaveBeenCalled();
});

const openManualProductLine = async () => {
  await openJob();
  fireEvent.click(screen.getByRole('button', { name: /^Job Plan/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Add first product', exact: true }));
  const dialog = await screen.findByRole('dialog', { name: 'Add Product Line' });
  fireEvent.change(within(dialog).getByRole('combobox', { name: 'Type', exact: true }), { target: { value: 'Part' } });
  fireEvent.change(within(dialog).getByRole('textbox', { name: 'Name', exact: true }), { target: { value: 'Replacement seal' } });
  return dialog;
};

test('an inline product can be created with Jobs disabled without entering the job picker', async () => {
  mockPermissions.push('852');
  await openJob();
  fireEvent.click(screen.getByRole('button', { name: /^Job Plan/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Add first product', exact: true }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Add Product Line' }));
  fireEvent.click(dialog.getByRole('button', { name: 'New Item', exact: true }));
  fireEvent.change(dialog.getByLabelText('Item Name'), { target: { value: 'Warehouse seal' } });
  fireEvent.click(dialog.getByRole('checkbox', { name: 'Jobs', exact: true }));
  fireEvent.click(dialog.getByRole('button', { name: 'Create Database Item' }));
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Database item created'));

  expect(mockBatchWrites.find((write) => write.ref.includes('/genericItems/genericItems/'))?.data).toMatchObject({
    name: 'Warehouse seal', active: true, availableForJobs: false, availableForJob: false, jobProductAvailable: false,
  });
  expect(dialog.getByRole('button', { name: 'New Item', exact: true })).toBeEnabled();
  const chooser = dialog.getByRole('combobox', { name: 'Select purchase line item' });
  fireEvent.keyDown(chooser, { key: 'ArrowDown', code: 'ArrowDown' });
  expect(dialog.queryByText('Warehouse seal')).not.toBeInTheDocument();
});

test.each([
  ['Add Part', 'Adding Part...', false],
  ['Save & Add More Parts', 'Saving Part...', true],
])('%s shows progress, blocks repeat submissions, and finishes its expected workflow', async (label, pendingLabel, keepOpen) => {
  const dialog = await openManualProductLine();
  let finishWrite;
  const pendingWrite = new Promise((resolve) => { finishWrite = resolve; });
  mockBatchCommit = () => pendingWrite;
  const originalGetDocs = getDocs.getMockImplementation();
  let finishRefresh;
  const pendingRefresh = new Promise((resolve) => { finishRefresh = resolve; });
  getDocs.mockImplementation((ref) => (ref.path || ref).endsWith('/shoppingList') ? pendingRefresh : originalGetDocs(ref));

  fireEvent.click(within(dialog).getByRole('button', { name: label, exact: true }));
  const pendingButton = within(dialog).getByRole('button', { name: pendingLabel, exact: true });
  expect(pendingButton).toBeDisabled();
  expect(pendingButton).toHaveAttribute('aria-busy', 'true');
  expect(within(dialog).getByRole('status')).toHaveTextContent('Adding part to the plan');
  expect(within(dialog).getByRole('button', { name: keepOpen ? 'Add Part' : 'Save & Add More Parts', exact: true })).toBeDisabled();
  expect(within(dialog).getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
  expect(within(dialog).getByRole('button', { name: 'Close product line creator' })).toBeDisabled();
  expect(within(dialog).getByRole('textbox', { name: 'Name', exact: true })).toBeDisabled();

  // Enter or another submit event must not create a second part while the first is pending.
  fireEvent.submit(pendingButton.closest('form'));
  expect(mockBatchWrites.filter((write) => write.type === 'set' && write.ref.includes('/shoppingList/'))).toHaveLength(1);
  await act(async () => { finishWrite(); });
  expect(pendingButton).toBeDisabled();
  expect(dialog).toBeInTheDocument();
  await act(async () => { finishRefresh({ docs: [], empty: true, size: 0 }); });

  if (keepOpen) {
    expect(dialog).toBeInTheDocument();
    expect(within(dialog).getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('');
    expect(within(dialog).getByRole('textbox', { name: 'Name', exact: true })).toBeEnabled();
    expect(within(dialog).getByRole('combobox', { name: 'Type', exact: true })).toHaveValue('Part');
    expect(within(dialog).getByRole('spinbutton', { name: 'Quantity', exact: true })).toHaveValue(1);
    expect(within(dialog).getByRole('button', { name: 'Save & Add More Parts', exact: true })).toHaveAttribute('aria-busy', 'false');
    expect(within(dialog).getByRole('button', { name: 'Cancel', exact: true })).toBeEnabled();
  } else {
    expect(screen.queryByRole('dialog', { name: 'Add Product Line' })).not.toBeInTheDocument();
  }
});

test.each(['Add Part', 'Save & Add More Parts'])('%s restores the draft and controls after a failed save so it can be retried', async (label) => {
  const dialog = await openManualProductLine();
  mockBatchCommit = jest.fn().mockRejectedValueOnce(new Error('Connection interrupted')).mockResolvedValue(undefined);
  const errorToast = jest.spyOn(toast, 'error');
  const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    fireEvent.click(within(dialog).getByRole('button', { name: label, exact: true }));
    await waitFor(() => expect(errorToast).toHaveBeenCalledWith('Failed to add item'));
    expect(dialog).toBeInTheDocument();
    expect(within(dialog).getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Replacement seal');
    expect(within(dialog).getByRole('textbox', { name: 'Name', exact: true })).toBeEnabled();
    expect(within(dialog).getByRole('button', { name: 'Add Part', exact: true })).toBeEnabled();
    expect(within(dialog).getByRole('button', { name: 'Save & Add More Parts', exact: true })).toBeEnabled();
    expect(within(dialog).getByRole('button', { name: 'Close product line creator' })).toBeEnabled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add Part', exact: true }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add Product Line' })).not.toBeInTheDocument());
    expect(mockBatchWrites.filter((write) => write.type === 'set' && write.ref.includes('/shoppingList/'))).toHaveLength(2);
  } finally { errorToast.mockRestore(); consoleError.mockRestore(); }
});

test('overview includes the next-visit assignment snapshot inside the job summary', async () => {
  const originalGetDocs = getDocs.getMockImplementation();
  getDocs.mockImplementation(async ref => (ref.path || ref).endsWith('/serviceStops') ? {
    docs: [snapshot('next-visit', { id: 'next-visit', jobId: 'job-1', serviceDate: new Date('2030-04-12T09:00:00'), operationStatus: 'Not Finished', techId: 'tech-1', tech: 'Alex Rivera', type: 'Job Visit' })], empty: false,
  } : originalGetDocs(ref));
  await openJob();
  const assignment = await screen.findByRole('region', { name: 'Next work assignment' });
  await waitFor(() => expect(within(assignment).getByText('Alex Rivera')).toBeInTheDocument());
  expect(within(assignment).getByRole('link', { name: 'View visit' })).toHaveAttribute('href', '/company/serviceStops/detail/next-visit');
});

const installCloseoutFixtures = (materials = []) => {
  Object.assign(mockJob, { operationStatus: 'In Progress', equipmentId: '', equipmentIds: [], laborLineItems: [
    { id: 'service', name: 'Repair service', quantity: 1, unitPriceCents: 1000 },
  ] });
  Object.defineProperty(global, 'crypto', { configurable: true, value: { randomUUID: () => 'completion-request' } });
  mockWorkspaceCall.mockResolvedValue({ data: { jobId: 'job-1', finished: true, completedServiceStopIds: ['visit'] } });
  const originalGetDocs = getDocs.getMockImplementation();
  getDocs.mockImplementation(async (ref) => {
    const path = ref.path || ref;
    const data = path.endsWith('/workOrders/job-1/tasks') ? [snapshot('repair', { name: 'Repair pump', type: 'Basic', status: 'Scheduled', workerId: 'tech' })]
      : path.endsWith('/serviceStops') ? [snapshot('visit', { id: 'visit', internalId: 'Visit 42', jobId: 'job-1', operationStatus: 'Not Finished', techId: 'tech', tech: 'Alex' })]
        : path.endsWith('/serviceStops/visit/tasks') ? [
          snapshot('repair-copy', { jobTaskId: 'repair', name: 'Repair pump copy', type: 'Basic', status: 'Not Finished' }),
          snapshot('cleanup', { name: 'Clean up site', type: 'Basic', status: 'Not Finished' }),
        ] : path.endsWith('/shoppingList') ? materials : null;
    return data ? { docs: data, empty: !data.length, size: data.length } : originalGetDocs(ref);
  });
};

const openFinishJob = async () => {
  openActions();
  const finish = await screen.findByRole('menuitem', { name: 'Mark As Finished', exact: true });
  await waitFor(() => expect(finish).toBeEnabled());
  fireEvent.click(finish);
  return screen.findByRole('dialog', { name: 'Finish Job', exact: true });
};

test('the Finished operations dropdown opens work review instead of bypassing closeout', async () => {
  installCloseoutFixtures();
  await openJob();
  const operations = await screen.findByRole('combobox', { name: 'Job operations status' });
  fireEvent.keyDown(operations, { key: 'ArrowDown', code: 'ArrowDown' });
  fireEvent.click(await screen.findByRole('option', { name: 'Finished', exact: true }));
  expect(await screen.findByRole('dialog', { name: 'Finish Job', exact: true })).toBeInTheDocument();
  expect(updateDoc.mock.calls.some(([, data]) => data.operationStatus === 'Finished')).toBe(false);
  expect(mockWorkspaceCall).not.toHaveBeenCalled();
});

test('Quick Finish selects installable materials, stop tasks, and services for job closeout', async () => {
  installCloseoutFixtures([
    snapshot('seal', { id: 'legacy-seal-id', name: 'Pump seal', jobId: 'job-1', status: 'Purchased' }),
    snapshot('gasket', { name: 'Lid gasket', jobId: 'job-1', status: 'Delivered' }),
    snapshot('request', { name: 'Open purchase request', jobId: 'job-1', status: 'Need to Purchase' }),
    snapshot('draft', { name: 'Plan-only material', jobId: 'job-1', status: 'Purchased', planWorkspaceOnly: true }),
    snapshot('installed', { name: 'Existing installation', jobId: 'job-1', status: 'Installed' }),
  ]);
  await openJob({ pathname: '/company/jobs/detail/job-1/create-plans' });
  const dialog = await openFinishJob();
  expect(within(dialog).getByRole('checkbox', { name: 'Repair service', exact: true })).toBeChecked();
  expect(within(dialog).getByRole('checkbox', { name: /^Visit 42/ })).not.toBeChecked();
  expect(within(dialog).getByText('0 confirmed, 4 left open')).toBeInTheDocument();
  const quickFinishButtons = within(dialog).getAllByRole('button', { name: 'Quick Finish All Remaining Work' });
  expect(quickFinishButtons).toHaveLength(2);
  const footerQuickFinish = quickFinishButtons[1];
  expect(footerQuickFinish.previousElementSibling).toBe(within(dialog).getByRole('button', { name: 'Cancel', exact: true }));
  expect(footerQuickFinish.nextElementSibling).toBe(within(dialog).getByRole('button', { name: 'Finish Work and Job' }));
  fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Repair service', exact: true }));
  fireEvent.click(within(dialog).getByRole('checkbox', { name: /^Repair pump/ }));
  fireEvent.click(footerQuickFinish);
  expect(within(dialog).getByRole('checkbox', { name: 'Repair service', exact: true })).toBeChecked();
  expect(within(dialog).getByRole('checkbox', { name: /^Repair pump/ })).toBeChecked();
  expect(within(dialog).getByText('2 confirmed, 2 left open')).toBeInTheDocument();
  const selectedMaterials = within(dialog).getAllByRole('button', { name: 'Installed', pressed: true });
  expect(selectedMaterials).toHaveLength(2);
  fireEvent.click(within(selectedMaterials[0].parentElement).getByRole('button', { name: 'Leave open' }));
  expect(within(dialog).getByText('1 confirmed, 3 left open')).toBeInTheDocument();
  fireEvent.click(quickFinishButtons[0]);
  expect(within(dialog).getByText('2 confirmed, 2 left open')).toBeInTheDocument();
  expect(mockWorkspaceCall).not.toHaveBeenCalled();
  expect(within(dialog).getByRole('checkbox', { name: /^Visit 42/ })).toBeChecked();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Finish Work and Job' }));
  await waitFor(() => expect(mockWorkspaceCall).toHaveBeenCalledWith(expect.objectContaining({
    finishJob: true, serviceIds: ['service'], taskIds: ['repair'], serviceStopIds: ['visit'],
    productIds: ['seal', 'gasket'],
    serviceStopTaskIds: { visit: ['repair-copy', 'cleanup'] }, cancelRemainingVisits: true,
  })));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(runWorkCompletionEffects).toHaveBeenCalledWith(expect.objectContaining({
    task: expect.objectContaining({ id: 'cleanup', workerId: 'tech' }),
    serviceStop: expect.objectContaining({ id: 'visit' }),
  }));
  expect(runWorkCompletionEffects).not.toHaveBeenCalledWith(expect.objectContaining({ task: expect.objectContaining({ id: 'repair-copy' }) }));
});

test('selected stop work can finish while keeping the job open with accurate feedback', async () => {
  installCloseoutFixtures();
  await openJob();
  const dialog = await openFinishJob();
  fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Finish the entire job' }));
  fireEvent.click(within(dialog).getByRole('checkbox', { name: /^Visit 42/ }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Finish Selected Work' }));
  await waitFor(() => expect(mockWorkspaceCall).toHaveBeenCalledWith(expect.objectContaining({ finishJob: false, serviceStopIds: ['visit'] })));
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Selected work finished. Job kept open.'));
  expect(setDoc).not.toHaveBeenCalledWith(expect.stringContaining('/history/'), expect.objectContaining({ title: 'Job marked as finished' }));
});

test('whole-job completion requires a decision for unchecked visits before any task writes', async () => {
  installCloseoutFixtures();
  await openJob();
  const dialog = await openFinishJob();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Finish Work and Job' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('Finish the remaining service stops');
  expect(mockWorkspaceCall).not.toHaveBeenCalled();
  expect(updateDoc).not.toHaveBeenCalled();
});

test('failed finalization keeps selections, shows the server error, and reuses its request ID', async () => {
  installCloseoutFixtures();
  mockWorkspaceCall.mockRejectedValueOnce(new Error('Review the remaining scheduled visits before closing the job.'));
  await openJob();
  const dialog = await openFinishJob();
  fireEvent.click(within(dialog).getAllByRole('button', { name: 'Quick Finish All Remaining Work' })[0]);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Finish Work and Job' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('Review the remaining scheduled visits');
  expect(within(dialog).getByRole('checkbox', { name: /^Visit 42/ })).toBeChecked();
  expect(updateDoc.mock.calls.filter(([path, data]) => path.includes('/tasks/') && data.status === 'Finished')).toEqual([]);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Finish Work and Job' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(mockWorkspaceCall).toHaveBeenCalledTimes(2);
  expect(mockWorkspaceCall.mock.calls.map(([data]) => data.requestId)).toEqual(['completion-request', 'completion-request']);
});

test('service-stop finish handoff waits for task and visit loading before selecting remaining work', async () => {
  installCloseoutFixtures();
  const loadedGetDocs = getDocs.getMockImplementation();
  let finishTaskLoad;
  const pending = new Promise((resolve) => { finishTaskLoad = resolve; });
  let firstTaskRead = true;
  getDocs.mockImplementation(async (ref) => {
    if ((ref.path || ref).endsWith('/workOrders/job-1/tasks') && firstTaskRead) {
      firstTaskRead = false;
      return pending;
    }
    return loadedGetDocs(ref);
  });
  await openJob({ pathname: '/company/jobs/detail/job-1/Actual', state: { openFinishJobConfirm: true, fromServiceStopId: 'previous' } });
  expect(screen.queryByRole('dialog', { name: 'Finish Job', exact: true })).not.toBeInTheDocument();
  await act(async () => { finishTaskLoad(await loadedGetDocs('companies/company-1/workOrders/job-1/tasks')); });
  const dialog = await screen.findByRole('dialog', { name: 'Finish Job', exact: true });
  expect(within(dialog).getByRole('checkbox', { name: /^Repair pump/ })).toBeChecked();
  expect(within(dialog).getByRole('checkbox', { name: /^Visit 42/ })).toBeInTheDocument();
});

test('the only completed stop can close its job without completing the stop again', async () => {
  installCloseoutFixtures();
  const getRecords = getDocs.getMockImplementation();
  getDocs.mockImplementation(async (ref) => {
    const path = ref.path || ref;
    if (path.endsWith('/workOrders/job-1/tasks')) return { docs: [] };
    if (path.endsWith('/serviceStops')) return { docs: [snapshot('visit', {
      jobId: 'job-1', operationStatus: 'Finished', internalId: 'Visit 42',
    })] };
    return getRecords(ref);
  });
  await openJob('/company/jobs/detail/job-1/actual');
  const finish = await screen.findByRole('button', { name: 'Finish Job', exact: true });
  await waitFor(() => expect(finish).toBeEnabled());
  fireEvent.click(finish);
  const dialog = await screen.findByRole('dialog', { name: 'Finish Job', exact: true });
  expect(mockWorkspaceCall).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Finish Work and Job' }));
  await waitFor(() => expect(mockWorkspaceCall).toHaveBeenCalledWith(expect.objectContaining({
    finishJob: true, taskIds: [], serviceStopIds: [],
  })));
});

test('a capped follow-up displays the approved limit and opens pricing from the scheduler', async () => {
  mockPermissions.push('242', '404');
  Object.assign(mockJob, { operationStatus: 'In Progress', jobEstimatePricing: { mode: 'updating', capCents: 15000 } });
  mockWorkspaceCall.mockResolvedValue({ data: {
    mode: 'updating', accepted: true, canManage: true, capCents: 20000, totalCents: 20000, unconfirmed: 1,
  } });
  const getRecords = getDocs.getMockImplementation();
  getDocs.mockImplementation(async (ref) => (ref.path || ref).endsWith('/serviceStops')
    ? { docs: [snapshot('visit', { jobId: 'job-1', operationStatus: 'Finished' })] } : getRecords(ref));

  await openJob({ pathname: '/company/jobs/detail/job-1/actual', state: { openScheduleServiceStop: true } });
  const dialog = within(await screen.findByRole('dialog', { name: 'Schedule Service Stop' }));
  expect(await dialog.findByText('Approved limit $200.00')).toBeVisible();
  expect(dialog.getByText(/get customer approval/i)).toBeVisible();
  expect(dialog.getByText(/confirm billable time/i)).toBeVisible();
  fireEvent.click(dialog.getByRole('button', { name: 'Review job pricing' }));
  const pricing = within(await screen.findByRole('region', { name: 'Job pricing' }));
  expect(await pricing.findByRole('button', { name: 'Request higher limit' })).toBeVisible();
  expect(pricing.queryByRole('button', { name: 'Edit pricing' })).not.toBeInTheDocument();
});

test('Job Detail exposes pricing setup for a legacy draft and saves flexible and capped terms', async () => {
  mockPermissions.push('404');
  delete mockJob.id;
  let summary = { mode: 'fixed', canConfigure: true, canManage: true };
  mockWorkspaceCall.mockImplementation(async ({ action, pricing }) => {
    if (action === 'configure') summary = { ...summary, ...pricing };
    return { data: summary };
  });
  await openJob();
  fireEvent.click(screen.getByRole('button', { name: 'Job Pricing', exact: true }));
  const pricing = within(await screen.findByRole('region', { name: 'Job pricing' }));
  fireEvent.click(await pricing.findByRole('button', { name: 'Edit pricing' }));
  fireEvent.change(pricing.getByLabelText('Pricing'), { target: { value: 'updating' } });
  fireEvent.change(pricing.getByLabelText('Hourly customer rate'), { target: { value: '125' } });
  fireEvent.click(pricing.getByRole('button', { name: 'Save pricing' }));
  expect(await pricing.findByText('Flexible (no spending cap)')).toBeVisible();
  expect(mockWorkspaceCall).toHaveBeenCalledWith(expect.objectContaining({
    action: 'configure', pricing: { mode: 'updating', hourlyRateCents: 12500 },
  }));
  await waitFor(() => expect(pricing.getByRole('button', { name: 'Edit pricing' })).toBeEnabled());
  fireEvent.click(pricing.getByRole('button', { name: 'Edit pricing' }));
  fireEvent.change(pricing.getByLabelText('Not-to-exceed amount (optional)'), { target: { value: '400' } });
  fireEvent.click(pricing.getByRole('button', { name: 'Save pricing' }));
  expect(await pricing.findByText('Updating estimate with a spending cap')).toBeVisible();
  expect(mockWorkspaceCall).toHaveBeenCalledWith(expect.objectContaining({
    action: 'configure', pricing: { mode: 'updating', hourlyRateCents: 12500, capCents: 40000 },
  }));
});

const installProductLinkFixtures = ({ withProduct = true, withInstallTask = false } = {}) => {
  const previousGetDocs = getDocs.getMockImplementation();
  const supplier = { id: 'db-pump', name: 'Supplier pump', category: 'Equipment', rate: 80000, equipmentType: 'Pump', equipmentMake: 'Pentair', equipmentModel: 'VS' };
  const product = { id: 'sell-pump', name: 'Variable speed pump', preferredVendorItemId: 'db-pump', sellPrice: 150000, taxable: true };
  const service = { id: 'install-service', name: 'Install pump service', type: 'service', billingBehavior: 'oneTime', unitAmountCents: 30000,
    metadata: { taskTemplates: [{ id: 'install-template', name: 'Install the pump', type: 'Install', genericItemId: 'sell-pump', dataBaseItemId: 'db-pump', productQuantity: 1 }] } };
  const previousOnSnapshot = onSnapshot.getMockImplementation();
  onSnapshot.mockImplementation((ref, callback, ...rest) => {
    if ((ref.path || ref).endsWith('/salesCatalogItems')) { callback({ docs: [snapshot(service.id, service)] }); return () => {}; }
    return previousOnSnapshot(ref, callback, ...rest);
  });
  const materials = withProduct ? [{ id: 'quoted-pump', name: 'Quoted pump', quantity: '2', genericItemId: 'sell-pump', dbItemId: 'db-pump', plannedUnitPriceCents: 120000, plannedTotalPriceCents: 240000, plannedUnitCostCents: 70000, plannedTotalCostCents: 140000, status: 'Need to Purchase' }] : [];
  const tasks = withInstallTask ? [{ id: 'existing-install', name: 'Install the pump', type: 'Install', status: 'Unassigned', shoppingListItemIds: [], dataBaseItemId: '', genericItemId: '' }] : [];
  getDocs.mockImplementation(async (ref) => {
    const path = ref.path || ref;
    const records = path.endsWith('genericItems/genericItems') ? [product]
      : path.endsWith('dataBase/dataBase') ? [supplier]
        : path.endsWith('/salesCatalogItems') ? [service]
          : path.endsWith('/workOrders/job-1/tasks') ? tasks
            : path.endsWith('/shoppingList') ? materials : null;
    return records ? { docs: records.map((item) => snapshot(item.id, { ...item })), empty: !records.length, size: records.length } : previousGetDocs(ref);
  });
  mockBatchCommit = async (writes) => {
    writes.forEach((write) => {
      const records = write.ref.includes('/workOrders/job-1/tasks/') ? tasks : write.ref.includes('/shoppingList/') ? materials : null;
      if (!records) return;
      const id = write.ref.split('/').pop();
      const index = records.findIndex((item) => item.id === id);
      if (write.type === 'set' && index < 0) records.push({ ...write.data });
      else if (write.type === 'update' && index >= 0) Object.assign(records[index], write.data);
    });
  };
  return { materials, tasks };
};

test.each([true, false])('adding an install service links or creates its plan product without duplicate billing (existing product: %s)', async (withProduct) => {
  const { materials, tasks } = installProductLinkFixtures({ withProduct });
  await openJob();
  fireEvent.click(screen.getByRole('button', { name: /^Job Plan/ }));
  const productsHeading = await screen.findByRole('heading', { name: 'Products', exact: true });
  const servicesHeading = screen.getByRole('heading', { name: 'Services', exact: true });
  expect(productsHeading.compareDocumentPosition(servicesHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(screen.getAllByRole('button', { name: 'Service', exact: true })[0]);
  const name = await screen.findByText('Install pump service', { exact: true });
  await act(async () => { fireEvent.click(within(name.closest('tr')).getByRole('button', { name: 'Add', exact: true })); });
  await waitFor(() => expect(tasks).toHaveLength(1));
  expect(materials).toHaveLength(1);
  expect(tasks[0]).toEqual(expect.objectContaining({ genericItemId: 'sell-pump', dataBaseItemId: 'db-pump', shoppingListItemId: materials[0].id, shoppingListItemIds: [materials[0].id] }));
  expect(materials[0].linkedTaskIds).toContain(tasks[0].id);
  expect(mockBatchWrites.filter((write) => write.type === 'set' && write.ref.includes('/shoppingList/'))).toHaveLength(withProduct ? 0 : 1);
  expect(materials[0].plannedUnitPriceCents).toBe(withProduct ? 120000 : 150000);
  expect(materials[0].quantity).toBe(withProduct ? '2' : '1');
  expect(mockJob.laborLineItems[0].totalPriceCents).toBe(30000);
});

test('adding a product first connects an unambiguous install task and its database item', async () => {
  const { materials, tasks } = installProductLinkFixtures({ withProduct: false, withInstallTask: true });
  await openJob();
  fireEvent.click(screen.getByRole('button', { name: /^Job Plan/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Add first product', exact: true }));
  const dialog = await screen.findByRole('dialog', { name: 'Add Product Line' });
  const chooser = within(dialog).getByRole('combobox', { name: 'Select purchase line item' });
  fireEvent.keyDown(chooser, { key: 'ArrowDown', code: 'ArrowDown' });
  fireEvent.click(await screen.findByText('Variable speed pump', { exact: true }));
  expect(within(dialog).getByRole('combobox', { name: 'Linked Task' })).toHaveValue('existing-install');
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Add Part', exact: true })); });
  await waitFor(() => expect(materials).toHaveLength(1));
  expect(materials[0]).toEqual(expect.objectContaining({ genericItemId: 'sell-pump', dbItemId: 'db-pump', linkedTaskId: 'existing-install', linkedTaskIds: ['existing-install'] }));
  expect(tasks[0]).toEqual(expect.objectContaining({ genericItemId: 'sell-pump', dataBaseItemId: 'db-pump', shoppingListItemId: materials[0].id }));
});


const installEditablePlan = () => {
  const plans = installSavedPlanFixtures();
  const tasks = [{ id: 'task-1', name: 'Inspect pump', type: 'Basic', status: 'Unassigned', contractedRate: 1500, billingLaborPriceCents: 5000, estimatedTime: 30 }];
  const lines = [{ id: 'line-1', name: 'Inspection service', quantity: 1, unitPriceCents: 5000, totalPriceCents: 5000, internalCostCents: 1500, taskIds: ['task-1'] }];
  Object.assign(plans[0], { tasks: tasks.map((task) => ({ ...task })), laborLineItems: lines.map((line) => ({ ...line })), totalAmountCents: 5000 });
  Object.assign(mockJob, { laborLineItems: lines, rate: 5000, laborCost: 1500 });
  const originalGetDocs = getDocs.getMockImplementation();
  getDocs.mockImplementation(async (ref) => {
    const path = ref.path || ref;
    if (path.endsWith('/workOrders/job-1/tasks')) return { docs: tasks.map((task) => snapshot(task.id, task)) };
    return originalGetDocs(ref);
  });
  mockBatchCommit = async (writes) => {
    writes.filter((write) => write.ref.endsWith('/tasks/task-1') && ['set', 'update'].includes(write.type))
      .forEach((write) => Object.assign(tasks[0], write.data));
  };
  return { plans, tasks };
};
const openPlanEditor = async () => {
  await openJob();
  fireEvent.click(screen.getByRole('button', { name: /^Job Plan/ }));
  const name = await screen.findByRole('textbox', { name: 'Plan Name', exact: true });
  await waitFor(() => expect(name).toHaveValue('Saved plan A'));
  return name;
};
const savedPlanWrites = () => mockBatchWrites.filter((write) => write.type === 'set' && write.ref.endsWith('/plans/plan-A'));

test('plan metadata automatically saves with the selected job and removes the extra save button', async () => {
  installEditablePlan();
  const name = await openPlanEditor();
  expect(screen.queryByRole('button', { name: 'Save Changes', exact: true })).not.toBeInTheDocument();
  fireEvent.change(name, { target: { value: 'Updated inspection' } });
  fireEvent.change(screen.getByRole('textbox', { name: 'Plan Description' }), { target: { value: 'Updated scope' } });
  fireEvent.change(screen.getByRole('combobox', { name: 'Recommendation Rank' }), { target: { value: '3' } });
  await waitFor(() => expect(savedPlanWrites()).toHaveLength(1));
  expect(savedPlanWrites()[0].data).toEqual(expect.objectContaining({ title: 'Updated inspection', description: 'Updated scope', planTier: 3, totalAmountCents: 5000 }));
  expect(mockJob).toEqual(expect.objectContaining({ activePlanId: 'plan-A', activePlanTier: 3, rate: 5000, laborCost: 0,
    estimateTotalCents: 5000, billingStatus: 'Estimate', operationStatus: 'Estimate Pending' }));
  await screen.findByText('All changes saved');
  expect(savedPlanWrites()).toHaveLength(1);
  expect(mockBatchWrites.some((write) => write.ref.endsWith('/plans/plan-B'))).toBe(false);
});

test('task actions float outside the services table and saving a task updates the plan automatically', async () => {
  installEditablePlan();
  await openPlanEditor();
  fireEvent.click(screen.getByRole('button', { name: 'Task actions', exact: true }));
  const menu = await screen.findByRole('menu');
  expect(menu.closest('table')).toBeNull();
  fireEvent.click(within(menu).getByRole('menuitem', { name: 'Edit', exact: true }));
  const dialog = await screen.findByRole('dialog', { name: 'Edit Task' });
  fireEvent.change(within(dialog).getByRole('textbox', { name: 'Description', exact: true }), { target: { value: 'Inspect and test pump' } });
  expect(within(dialog).queryByRole('spinbutton', { name: 'Contracted task pay', exact: true })).not.toBeInTheDocument();
  expect(within(dialog).queryByRole('spinbutton', { name: 'Customer task price', exact: true })).not.toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save Task', exact: true }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit Task' })).not.toBeInTheDocument());
  await waitFor(() => expect(savedPlanWrites().some((write) => write.data.tasks[0]?.name === 'Inspect and test pump')).toBe(true));
  expect(mockJob.taskCount).toBe(1);
  expect(mockJob.laborCost).toBe(0);
  expect(savedPlanWrites().at(-1).data.laborCostCents).toBe(0);
});

test('switching plans flushes pending edits without a discard confirmation', async () => {
  installSavedPlanFixtures();
  const name = await openPlanEditor();
  fireEvent.change(name, { target: { value: 'Saved before switch' } });
  mockWorkspaceCall.mockImplementation(async () => {
    expect(savedPlanWrites().at(-1).data.title).toBe('Saved before switch');
    mockJob.activePlanId = 'plan-B';
    return { data: { planId: 'plan-B' } };
  });
  fireEvent.change(screen.getByRole('combobox', { name: 'Editing plan' }), { target: { value: 'plan-B' } });
  await waitFor(() => expect(name).toHaveValue('Saved plan B'));
  expect(appConfirm).not.toHaveBeenCalled();
  expect(mockJob.activePlanId).toBe('plan-B');
});

test.each([
  ['Draft', 'Estimate'],
  ['Accepted', 'Accepted'],
])('creating and editing a blank plan keeps its scope separate and moves %s billing to %s', async (before, expected) => {
  const { plans } = installEditablePlan();
  const originalPlan = plans[0];
  originalPlan.shoppingItems = [{ id: 'pump-seal', name: 'Pump seal', quantity: 1, plannedTotalPriceCents: 1200 }];
  originalPlan.isActivePlan = true;
  mockJob.billingStatus = before;
  if (before === 'Accepted') Object.assign(mockJob, { acceptedPlanId: originalPlan.id, acceptedEstimateTotalCents: 6200 });
  const recordsFor = getDocs.getMockImplementation();
  getDocs.mockImplementation(async (ref) => {
    const path = ref.path || ref;
    const isOriginal = mockJob.activePlanId === originalPlan.id;
    if (path.endsWith('/shoppingList')) {
      return { docs: isOriginal ? originalPlan.shoppingItems.map((item) => snapshot(item.id, item)) : [] };
    }
    if (path.endsWith('/workOrders/job-1/tasks') && !isOriginal) return { docs: [] };
    return recordsFor(ref);
  });
  mockWorkspaceCall.mockImplementation(async ({ planId }) => {
    const plan = planId === originalPlan.id ? originalPlan
      : mockBatchWrites.find((write) => write.ref.endsWith(`/plans/${planId}`)).data;
    Object.assign(mockJob, { activePlanId: planId, laborLineItems: plan.laborLineItems });
    return { data: { planId } };
  });

  await openJob();
  fireEvent.click(screen.getByRole('button', { name: 'Add New', exact: true }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Plan Name' }), { target: { value: 'Replace pump' } });
  const create = screen.getByRole('button', { name: 'Create Plan', exact: true });
  await waitFor(() => expect(create).toBeEnabled());
  fireEvent.click(create);

  const selector = await screen.findByRole('combobox', { name: 'Editing plan' });
  const name = screen.getByRole('textbox', { name: 'Plan Name' });
  await waitFor(() => expect(name).toHaveValue('Replace pump'));
  const newPlanId = mockJob.activePlanId;
  expect(newPlanId).not.toBe(originalPlan.id);
  expect(mockBatchWrites).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: 'set', ref: expect.stringMatching(`/plans/${newPlanId}$`), data: expect.objectContaining({
      isActivePlan: false, laborCostCents: 0, totalAmountCents: 0, tasks: [], laborLineItems: [], shoppingItems: [],
    }) }),
  ]));
  expect(mockJob.billingStatus).toBe(expected);
  expect(screen.queryByText('Inspection service')).not.toBeInTheDocument();
  expect(screen.queryByText('Pump seal')).not.toBeInTheDocument();
  expect(screen.getByText('No plan line items yet')).toBeInTheDocument();

  fireEvent.change(name, { target: { value: 'Replace pump and motor' } });
  await waitFor(() => expect(mockBatchWrites.find((write) => write.ref.endsWith(`/plans/${newPlanId}`) && write.data.title === 'Replace pump and motor'))
    .toEqual(expect.objectContaining({ data: expect.objectContaining({ laborCostCents: 0, totalAmountCents: 0 }) })));
  expect(mockJob.billingStatus).toBe(expected);
  if (before === 'Accepted') {
    expect(mockJob.acceptedEstimateTotalCents).toBe(6200);
    expect(mockJob.laborCost).toBe(1500);
  }

  await waitFor(() => expect(selector).toBeEnabled());
  fireEvent.change(selector, { target: { value: originalPlan.id } });
  await waitFor(() => expect(name).toHaveValue('Saved plan A'));
  expect(screen.getByText('Inspection service')).toBeInTheDocument();
  expect(screen.getByText('Pump seal')).toBeInTheDocument();
});

test('autosave failures keep the latest draft visible and expose a retry', async () => {
  installEditablePlan();
  const name = await openPlanEditor();
  mockBatchError = new Error('offline');
  fireEvent.change(name, { target: { value: 'Keep this draft' } });
  const retry = await screen.findByRole('button', { name: 'Retry save' });
  expect(name).toHaveValue('Keep this draft');
  expect(screen.queryByText('All changes saved')).not.toBeInTheDocument();
  mockBatchError = null;
  fireEvent.click(retry);
  await screen.findByText('All changes saved');
  expect(savedPlanWrites().at(-1).data.title).toBe('Keep this draft');
});


test('an autosave cannot replace the workspace after another editor switches to a different plan', async () => {
  installEditablePlan();
  const name = await openPlanEditor();
  mockJob.activePlanId = 'plan-B';
  fireEvent.change(name, { target: { value: 'Unsaved edits for plan A' } });
  await screen.findByRole('button', { name: 'Retry save' });
  expect(name).toHaveValue('Unsaved edits for plan A');
  expect(savedPlanWrites()).toHaveLength(0);
  expect(mockJob.activePlanId).toBe('plan-B');
});

test('an earlier autosave response cannot replace a newer plan name, including a reversion', async () => {
  installEditablePlan();
  const name = await openPlanEditor();
  let finishWrite;
  const pendingWrite = new Promise((resolve) => { finishWrite = resolve; });
  mockBatchCommit = jest.fn().mockReturnValueOnce(pendingWrite);
  fireEvent.change(name, { target: { value: 'First edit' } });
  await waitFor(() => expect(savedPlanWrites()).toHaveLength(1));
  expect(name).toBeEnabled();
  fireEvent.change(name, { target: { value: 'Newer edit' } });
  fireEvent.change(name, { target: { value: 'Saved plan A' } });
  await act(async () => { finishWrite(); });
  await screen.findByText('All changes saved');
  expect(name).toHaveValue('Saved plan A');
  expect(savedPlanWrites().at(-1).data.title).toBe('Saved plan A');
});

test("Attach Purchased Items keeps the dialog surface inside a transparent overlay", async () => {
  await openJob("/company/jobs/detail/job-1/actual");
  fireEvent.click(await screen.findByRole("button", { name: /Attach Purchased Item/ }));

  const dialog = await screen.findByRole("dialog", { name: "Attach Purchased Items" });
  expect(dialog).toHaveClass("bg-white");
  expect(dialog.parentElement).toHaveClass("fixed", "bg-transparent");
  expect(dialog.parentElement).not.toHaveAttribute("role");
  await within(dialog).findByText("No unassigned purchased items found.");

  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(dialog).not.toBeInTheDocument();
});

test("Actual job view lists linked offers and opens their shared editor with list refresh after saving", async () => {
  mockPermissions.push("324", "328");
  let offer = { id: "comp_work_offer_job", jobId: "job-1", title: "Existing pump offer", status: "Sent", offerType: "Direct User", offeredToUserId: "tech", offeredToUserName: "Alex", jobTaskIds: ["task"], estimatedMinutes: 60, paySource: "Offered Amount", offeredAmountCents: 10000, revision: 1 };
  const offerCall = jest.fn(async payload => {
    if (payload.action === "update") {
      offer = { ...offer, ...payload.changes, revision: 2 };
      return { data: { offerId: offer.id, revision: 2 } };
    }
    if (payload.action === "details") return { data: { offer, scope: { tasks: [], services: [], products: [], stops: [] }, management: { canEdit: true, canDelete: true, canIncentivize: true, termsLocked: false } } };
    return { data: { offers: [offer] } };
  });
  httpsCallable.mockImplementation((functions, name) => name === "manageTechnicianWork" ? offerCall : mockWorkspaceCall);
  await openJob({ pathname: "/company/jobs/detail/job-1/actual" });
  const card = await screen.findByRole("article", { name: "Work offer: Existing pump offer" });
  expect(within(card).getByRole("button", { name: "Open offer" })).toBeInTheDocument();
  expect(within(card).getByRole("button", { name: "Delete offer" })).toBeEnabled();
  fireEvent.click(within(card).getByRole("button", { name: "Edit offer" }));
  fireEvent.change(await screen.findByLabelText("Offer title"), { target: { value: "Revised pump offer" } });
  fireEvent.click(screen.getByRole("button", { name: "Save offer" }));
  expect(await screen.findByRole("article", { name: "Work offer: Revised pump offer" })).toBeInTheDocument();
  expect(offerCall).toHaveBeenCalledWith(expect.objectContaining({ action: "list", jobId: "job-1" }));
  expect(offerCall).toHaveBeenCalledWith(expect.objectContaining({ action: "update", offerId: "comp_work_offer_job", revision: 1 }));
});
