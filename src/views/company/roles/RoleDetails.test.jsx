import React from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { getDoc, getDocs, updateDoc } from "firebase/firestore";
import { Context } from "../../../context/AuthContext";
import { companyPermissions } from "../../../utils/companyPermissions";
import RoleDetails from "./RoleDetails";

jest.mock("../../../context/AuthContext", () => ({ Context: require("react").createContext() }));
jest.mock("../../../utils/config", () => ({ db: {}, functions: {} }));
jest.mock("firebase/firestore", () => ({
  collection: (_, ...path) => path.join("/"),
  deleteField: () => "delete field",
  doc: (_, ...path) => path.join("/"),
  getDoc: jest.fn(),
  getDocs: jest.fn(),
  updateDoc: jest.fn(),
}));

beforeEach(() => {
  getDoc.mockResolvedValue({ id: "dispatch", exists: () => true, data: () => ({
    name: "Dispatch", permissionIdList: ["30"], workspacePermissionsConfigured: true,
    mutedAlertCategories: { companyMessages: true },
  }) });
  getDocs.mockResolvedValue({ docs: [] });
  updateDoc.mockReset().mockResolvedValue();
});

function renderRole(hasCompanyPermission = () => true) {
  render(
    <MemoryRouter initialEntries={["/company/roles/dispatch"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Context.Provider value={{
        user: { uid: "owner" }, companyOwnerId: "owner", recentlySelectedCompany: "pool",
        hasCompanyPermission, companyRoleLoaded: true,
      }}>
        <Routes><Route path="/company/roles/:roleId" element={<RoleDetails />} /></Routes>
      </Context.Provider>
    </MemoryRouter>,
  );
}

test("editing alert delivery keeps workflow grants and persists only the changed categories", async () => {
  renderRole();
  fireEvent.click(await screen.findByRole("button", { name: "Edit Role" }));
  const repairs = screen.getByRole("checkbox", { name: "New repair requests" });
  const messages = screen.getByRole("checkbox", { name: "Company message alerts" });
  expect(repairs).toBeChecked();
  expect(messages).not.toBeChecked();
  fireEvent.click(repairs);
  fireEvent.click(messages);
  fireEvent.click(screen.getByRole("button", { name: "Save Role" }));

  await waitFor(() => expect(updateDoc).toHaveBeenCalledWith("companies/pool/roles/dispatch", expect.objectContaining({
    permissionIdList: ["30"],
    "mutedAlertCategories.repairRequests": true,
    "mutedAlertCategories.companyMessages": "delete field",
  })));
  expect(updateDoc.mock.calls[0][1]).not.toHaveProperty("mutedAlertCategories");
  expect(await screen.findByText("Muted")).toBeInTheDocument();
});

test("the role detail page saves alert changes on their own and discards cancelled edits", async () => {
  renderRole();
  fireEvent.click(await screen.findByRole("button", { name: "Edit alerts" }));
  expect(screen.getByRole("heading", { name: "Dispatch" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Save Role" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("checkbox", { name: "New repair requests" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(updateDoc).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Edit alerts" }));
  const repairs = screen.getByRole("checkbox", { name: "New repair requests" });
  expect(repairs).toBeChecked();
  fireEvent.click(repairs);
  fireEvent.click(screen.getByRole("button", { name: "Save alerts" }));

  fireEvent.click(await screen.findByRole("button", { name: "Edit alerts" }));
  expect(updateDoc).toHaveBeenCalledTimes(1);
  expect(updateDoc).toHaveBeenCalledWith("companies/pool/roles/dispatch", { "mutedAlertCategories.repairRequests": true });
  expect(screen.getByRole("checkbox", { name: "New repair requests" })).not.toBeChecked();
});

test("viewing a role without edit permission only shows the current alert settings", async () => {
  renderRole(id => id === "860");
  expect(await screen.findByRole("heading", { name: "Company alerts" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Edit alerts" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Edit Role" })).not.toBeInTheDocument();
});

test("role details puts technician permissions first and clears only Office Operations", async () => {
  getDoc.mockResolvedValue({ id: "dispatch", exists: () => true, data: () => ({
    name: "Dispatch", permissionIdList: ["0", "10", "240", "320", "322", "934"], workspacePermissionsConfigured: true,
  }) });
  renderRole();
  fireEvent.click(await screen.findByRole("button", { name: "Edit Role" }));

  const categoryHeadings = screen.getAllByRole("heading", { level: 3 }).map(heading => heading.textContent);
  const technician = categoryHeadings.indexOf("Technician Routes & Dashboard");
  expect(technician).toBeGreaterThanOrEqual(0);
  expect(categoryHeadings[technician + 1]).toBe("Office Operations");
  expect(categoryHeadings.at(-1)).toBe("Settings");
  expect(screen.getByText("Personal Dashboard", { exact: true })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Clear all Office Operations permissions" }));
  fireEvent.click(screen.getByRole("button", { name: "Save Role" }));

  await waitFor(() => expect(updateDoc).toHaveBeenCalledWith("companies/pool/roles/dispatch", expect.objectContaining({
    permissionIdList: ["934", "320", "322"],
  })));
});

test("read-only permissions show each grant as a checked or unchecked checklist item", async () => {
  renderRole();
  const checklist = await screen.findByRole("region", { name: "Permissions", exact: true });
  const entries = within(checklist).getAllByRole("checkbox");
  expect(entries).toHaveLength(companyPermissions.length);
  expect(entries.every((entry) => entry.disabled)).toBe(true);
  expect(within(checklist).getByRole("checkbox", { name: "Repair Requests", exact: true })).toBeChecked();
  expect(within(checklist).getByRole("checkbox", { name: "Customer", exact: true })).not.toBeChecked();
  expect(within(checklist).queryByRole("table")).not.toBeInTheDocument();
});

test("indented permissions edit independently and both category controls work", async () => {
  renderRole();
  fireEvent.click(await screen.findByRole("button", { name: "Edit Role" }));
  const operations = within(screen.getByRole("region", { name: "Office Operations" }));
  const customers = operations.getByRole("checkbox", { name: "Customer", exact: true });
  const createCustomer = operations.getByRole("checkbox", { name: "Create Customer", exact: true });
  expect(createCustomer.closest("ul").parentElement).toBe(customers.closest("li"));
  fireEvent.click(createCustomer);
  expect(createCustomer).toBeChecked();
  expect(customers).not.toBeChecked();

  const finance = within(screen.getByRole("region", { name: "Finance", exact: true }));
  const allow = finance.getByRole("button", { name: "Allow all Finance permissions" });
  const clear = finance.getByRole("button", { name: "Clear all Finance permissions" });
  expect(clear).toBeDisabled();
  fireEvent.click(allow);
  expect(allow).toBeDisabled();
  expect(finance.getAllByRole("checkbox").every((entry) => entry.checked)).toBe(true);
  fireEvent.click(clear);
  expect(finance.getAllByRole("checkbox").every((entry) => !entry.checked)).toBe(true);
  expect(createCustomer).toBeChecked();

  const personalDashboard = screen.getByRole("checkbox", { name: "Personal Dashboard", exact: true });
  expect(personalDashboard).toBeChecked();
  expect(personalDashboard).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Save Role" }));
  await waitFor(() => expect(updateDoc).toHaveBeenCalledWith("companies/pool/roles/dispatch", expect.objectContaining({
    permissionIdList: ["12", "30"],
  })));
});
