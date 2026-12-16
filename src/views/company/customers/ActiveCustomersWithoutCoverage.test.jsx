import React, { act } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { getDocs, onSnapshot, updateDoc, where } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import AppDialogProvider from "../../../components/AppDialogProvider";
import { Context } from "../../../context/AuthContext";
import { getCallableAuthPayload } from "../../../utils/callableAuth";
import ActiveCustomersWithoutCoverage from "./ActiveCustomersWithoutCoverage";

jest.mock("../../../context/AuthContext", () => ({ Context: require("react").createContext() }));
jest.mock("../../../utils/config", () => ({ db: {}, functions: {} }));
jest.mock("../../../utils/callableAuth", () => ({ getCallableAuthPayload: jest.fn() }));
jest.mock("../../../utils/customerPipeline", () => ({ endCustomerPipelineRowsForInactiveCustomer: jest.fn() }));
jest.mock("firebase/functions", () => ({ httpsCallable: jest.fn() }));
jest.mock("firebase/firestore", () => ({
  collection: (_, ...path) => path.join("/"),
  doc: (_, ...path) => path.join("/"),
  getDocs: jest.fn(),
  onSnapshot: jest.fn(),
  query: (ref) => ref,
  updateDoc: jest.fn(),
  where: jest.fn(),
}));

const snapshot = (records) => ({
  docs: records.map(({ id, ...data }) => ({ id, data: () => data })),
});

const recurringAgreement = {
  id: "monthly",
  companyId: "company",
  customerId: "amy",
  status: "accepted",
  title: "Monthly pool service",
  rateType: "perMonth",
};
const weeklyAgreement = { ...recurringAgreement, id: "weekly", status: "draft", title: "Weekly pool service" };
const expiredAgreement = { ...recurringAgreement, id: "expired", title: "Previous pool service", status: "expired" };
const originalResizeObserver = global.ResizeObserver;

beforeAll(() => {
  global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
});

afterAll(() => {
  global.ResizeObserver = originalResizeObserver;
});

beforeEach(() => {
  jest.clearAllMocks();
  getDocs.mockImplementation(async (path) => snapshot(path.endsWith("/customers")
    ? [{ id: "amy", firstName: "Amy", lastName: "Adams", active: true }]
    : []));
  onSnapshot.mockImplementation((ref, onNext) => {
    onNext(snapshot([
      recurringAgreement,
      weeklyAgreement,
      { ...recurringAgreement, id: "estimate", rateType: "oneTime" },
      expiredAgreement,
      { ...recurringAgreement, id: "other-customer", customerId: "ben" },
    ]));
    return jest.fn();
  });
  getCallableAuthPayload.mockResolvedValue({ idToken: "token" });
});

const renderPage = (permissionIds) => render(
  <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <Context.Provider value={{
      recentlySelectedCompany: "company",
      companyRoleLoaded: true,
      hasCompanyPermission: (permissionId) => permissionIds.includes(permissionId),
    }}>
      <AppDialogProvider>
        <ActiveCustomersWithoutCoverage mode="recurringServiceStops" />
      </AppDialogProvider>
    </Context.Provider>
  </MemoryRouter>
);

test("deletes the chosen service agreement after typed confirmation and keeps the customer on the page", async () => {
  const deleteAgreement = jest.fn().mockResolvedValue({ data: { deletedBillingSubscriptionIds: [] } });
  httpsCallable.mockReturnValue(deleteAgreement);
  renderPage(["430", "436"]);

  const actions = await screen.findByRole("button", { name: "Actions" });
  fireEvent.click(actions);
  expect(await screen.findAllByRole("menuitem", { name: /^Delete Service Agreement/ })).toHaveLength(1);
  expect(screen.getByRole("menuitem", { name: /^Manage Monthly pool service/ })).toHaveAttribute("href", "/company/sales/agreements/monthly");
  expect(where).toHaveBeenCalledWith("companyId", "==", "company");
  fireEvent.click(screen.getByRole("menuitem", { name: /Delete Service Agreement/ }));

  const confirm = await screen.findByRole("button", { name: "Delete Agreement" });
  expect(screen.getByText(/Permanently delete Weekly pool service.*for Amy Adams/)).toBeInTheDocument();
  expect(confirm).toBeDisabled();
  expect(deleteAgreement).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole("textbox", { name: "Type DELETE to confirm" }), { target: { value: "DELETE" } });
  fireEvent.click(confirm);

  await waitFor(() => expect(deleteAgreement).toHaveBeenCalledWith({
    agreementId: "weekly",
    companyId: "company",
    idToken: "token",
  }));
  expect(httpsCallable).toHaveBeenCalledWith(expect.anything(), "deleteSalesAgreement");
  const [, updateAgreements] = onSnapshot.mock.calls[0];
  await act(async () => updateAgreements(snapshot([recurringAgreement, expiredAgreement])));

  expect(screen.getByRole("row", { name: /Amy Adams/ })).toBeInTheDocument();
  fireEvent.click(actions);
  expect(await screen.findByRole("menuitem", { name: /^Manage Monthly pool service/ })).toBeInTheDocument();
  expect(screen.queryByRole("menuitem", { name: /^Delete Service Agreement/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("menuitem", { name: /Weekly pool service/ })).not.toBeInTheDocument();
});

test("keeps the delete action hidden for users with view-only access", async () => {
  renderPage(["430"]);

  fireEvent.click(await screen.findByRole("button", { name: "Actions" }));
  expect(await screen.findByRole("menuitem", { name: "New Recurring Stop" })).toBeInTheDocument();
  expect(screen.queryByRole("menuitem", { name: /Delete Service Agreement/ })).not.toBeInTheDocument();
  expect(onSnapshot).not.toHaveBeenCalled();
});

test("Make Inactive applies the selected customer-detail options before saving the inactive status", async () => {
  const deactivate = jest.fn()
    .mockRejectedValueOnce(new Error("Route update temporarily unavailable."))
    .mockResolvedValue({ data: { routes: 0, visits: 1 } });
  httpsCallable.mockReturnValue(deactivate);
  updateDoc.mockImplementation(async () => {
    getDocs.mockResolvedValue(snapshot([]));
  });
  renderPage(["14", "244", "404"]);

  fireEvent.click(await screen.findByRole("button", { name: "Actions" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Make Inactive" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Make customer inactive" }));
  expect(dialog.getAllByRole("checkbox")).toHaveLength(7);
  expect(dialog.getByRole("checkbox", { name: /end routes and service visits/i })).toBeChecked();
  expect(dialog.getByRole("checkbox", { name: /disable equipment/i })).toBeDisabled();
  fireEvent.click(dialog.getByRole("checkbox", { name: /stop recurring billing/i }));
  fireEvent.click(dialog.getByRole("checkbox", { name: /end service agreements/i }));
  fireEvent.click(dialog.getByRole("button", { name: "Make Inactive" }));

  expect(await dialog.findByRole("alert")).toHaveTextContent("Route update temporarily unavailable.");
  expect(updateDoc).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole("button", { name: "Retry" }));

  await waitFor(() => expect(updateDoc).toHaveBeenCalledWith("companies/company/customers/amy", {
    active: false,
    isActive: false,
  }));
  expect(httpsCallable).toHaveBeenCalledWith(expect.anything(), "deactivateCustomerServices", { timeout: 130000 });
  expect(deactivate.mock.calls.map(([request]) => request)).toEqual(Array(2).fill({
    companyId: "company",
    customerId: "amy",
    action: "routes",
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  }));
  expect(await screen.findByText("No active customers found")).toBeInTheDocument();
});
