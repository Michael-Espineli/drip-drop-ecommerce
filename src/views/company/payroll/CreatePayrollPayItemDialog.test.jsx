import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { getDocs } from "firebase/firestore";
import { technicianWorkflow } from "../../../utils/technicianWorkflow";
import CreatePayrollPayItemDialog from "./CreatePayrollPayItemDialog";

const mockRequirePermission = jest.fn();
jest.mock("../../../hooks/useCompanyPermissions", () => () => ({ requirePermission: mockRequirePermission }));
jest.mock("../../../utils/config", () => ({ db: {} }));
jest.mock("../../../utils/technicianWorkflow", () => ({ technicianWorkflow: jest.fn() }));
jest.mock("firebase/firestore", () => ({
  collection: (_, ...parts) => parts.join("/"),
  getDocs: jest.fn(),
}));

const row = (id, data) => ({ id, data: () => data });
const originalResizeObserver = global.ResizeObserver;
beforeAll(() => { global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }; });
afterAll(() => { global.ResizeObserver = originalResizeObserver; });

beforeEach(() => {
  jest.clearAllMocks();
  mockRequirePermission.mockReturnValue(true);
  getDocs.mockResolvedValue({ docs: [] });
  technicianWorkflow.mockResolvedValue({ payType: { id: "filter", name: "Filter cleaning" } });
});

const openDialog = async () => {
  const onCreated = jest.fn();
  const onClose = jest.fn();
  render(<CreatePayrollPayItemDialog companyId="company-1" initialName="Filter cleaning" selectOnCreate onCreated={onCreated} onClose={onClose} />);
  const submit = screen.getByRole("button", { name: "Create & select" });
  await waitFor(() => expect(screen.getByLabelText(/Pay amount/)).toBeEnabled());
  expect(submit).toBeDisabled();
  fireEvent.change(screen.getByLabelText(/Pay amount/), { target: { value: "48.50" } });
  await waitFor(() => expect(submit).toBeEnabled());
  return { submit, onCreated, onClose };
};

test("custom bucket defaults and the pay amount are submitted together and the created type is returned for selection", async () => {
  getDocs.mockResolvedValue({ docs: [row("custom", {
    label: "Special jobs", category: "Job", defaultWorkCategory: "repair", defaultRateType: "hourly", defaultIconName: "wrench",
  })] });
  const { submit, onCreated } = await openDialog();
  fireEvent.change(screen.getByLabelText("Stop bucket"), { target: { value: "custom" } });
  expect(screen.getByLabelText("Pay category")).toHaveValue("repair");
  expect(screen.getByLabelText("Rate type")).toHaveValue("hourly");
  fireEvent.click(submit);
  await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
  expect(onCreated).toHaveBeenCalledWith({ id: "filter", name: "Filter cleaning" });
  expect(technicianWorkflow).toHaveBeenCalledWith("manageTechnicianRates", expect.objectContaining({
    companyId: "company-1", requestId: expect.any(String), quickAdd: {
      name: "Filter cleaning", bucketId: "custom", category: "repair", rateType: "hourly", stackBehavior: "stackable", amountCents: 4850,
    },
  }));
});

test("duplicate active names are rejected without creating another pay item", async () => {
  technicianWorkflow.mockRejectedValueOnce(new Error("A pay type named Filter cleaning already exists."));
  const { submit, onCreated } = await openDialog();
  fireEvent.click(submit);
  expect(await screen.findByRole("alert")).toHaveTextContent("already exists");
  expect(onCreated).not.toHaveBeenCalled();
});

test("a failed save preserves the form for retry and prevents simultaneous writes", async () => {
  technicianWorkflow.mockRejectedValueOnce(new Error("Unavailable"));
  const { submit, onCreated } = await openDialog();
  fireEvent.click(submit);
  expect(await screen.findByRole("alert")).toHaveTextContent("Unavailable");
  expect(screen.getByLabelText("Name")).toHaveValue("Filter cleaning");
  expect(screen.getByLabelText(/Pay amount/)).toHaveValue(48.5);
  let finishSave;
  technicianWorkflow.mockImplementationOnce(() => new Promise((resolve) => { finishSave = resolve; }));
  fireEvent.click(submit);
  await waitFor(() => expect(technicianWorkflow).toHaveBeenCalledTimes(2));
  expect(technicianWorkflow.mock.calls[1][1].requestId).toBe(technicianWorkflow.mock.calls[0][1].requestId);
  fireEvent.submit(screen.getByRole("form", { name: "Quick Add Pay Type & Rates" }));
  expect(technicianWorkflow).toHaveBeenCalledTimes(2);
  finishSave({ payType: { id: "filter", name: "Filter cleaning" } });
  await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
});

test("pay item creation checks Manage Payroll permission before saving", async () => {
  mockRequirePermission.mockReturnValue(false);
  const { submit, onCreated } = await openDialog();
  fireEvent.click(submit);
  expect(mockRequirePermission).toHaveBeenCalledWith("424", "create pay types and rates");
  expect(technicianWorkflow).not.toHaveBeenCalled();
  expect(onCreated).not.toHaveBeenCalled();
});
