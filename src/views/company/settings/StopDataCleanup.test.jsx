import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { httpsCallable } from "firebase/functions";
import { Context } from "../../../context/AuthContext";
import StopDataCleanup from "./StopDataCleanup";
import { MURDOCK_STOP_DATA_COMPANY_ID, STOP_DATA_CLEANUP_PATH, STOP_DATA_PATH } from "./stopDataCleanupAccess";

jest.mock("../../../utils/config", () => ({ functions: {} }));
jest.mock("../../../context/AuthContext", () => ({ Context: require("react").createContext({}) }));
jest.mock("firebase/functions", () => ({ httpsCallable: jest.fn() }));
jest.mock("react-select", () => ({ inputId, options, value, onChange, isDisabled }) => (
  <select id={inputId} value={value?.value || ""} disabled={isDisabled} onChange={event => (
    onChange(options.find(option => option.value === event.target.value))
  )}>
    <option value="">Choose a location</option>
    {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
  </select>
));

const preview = {
  timeZone: "America/Los_Angeles",
  maxRemovals: 50,
  candidates: [{
    token: "reviewed-record",
    day: "2026-10-26",
    importedTime: "2026-10-26T20:15:00.000Z",
    bodyName: "Backyard pool",
    fileName: "October.xlsx",
    readings: [{ name: "pH", amount: "7.4", keptSource: "Drip Drop" }],
    dosages: [{ name: "Chlorine", amount: "1", unit: "gal", keptSource: "Skimmer" }],
  }],
};
const call = jest.fn();
const renderCleanup = (company = MURDOCK_STOP_DATA_COMPANY_ID, permissions = ["840", "10", "40", "50", "240", "244"]) => render(
  <Context.Provider value={{ recentlySelectedCompany: company, hasCompanyPermission: id => permissions.includes(id) }}>
    <MemoryRouter initialEntries={[STOP_DATA_CLEANUP_PATH]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Routes>
        <Route path={STOP_DATA_CLEANUP_PATH} element={<StopDataCleanup />} />
        <Route path={STOP_DATA_PATH} element={<h1>Stop Data</h1>} />
      </Routes>
    </MemoryRouter>
  </Context.Provider>
);

beforeEach(() => {
  call.mockReset().mockImplementation(async ({ action }) => ({
    data: action === "locations" ? { locations: [{ id: "site", label: "Pool Customer · 12 Oak Street" }] }
      : action === "preview" ? preview : { readings: 1, dosages: 1 },
  }));
  httpsCallable.mockClear().mockReturnValue(call);
});

test("a direct link redirects other companies before loading cleanup data", () => {
  renderCleanup("other-company");
  expect(screen.getByRole("heading", { name: "Stop Data" })).toBeInTheDocument();
  expect(call).not.toHaveBeenCalled();
});

test("previews duplicate entries, starts with no selection, and removes only after confirmation", async () => {
  renderCleanup();
  await screen.findByRole("option", { name: "Pool Customer · 12 Oak Street" });
  fireEvent.change(screen.getByLabelText("Service location"), { target: { value: "site" } });
  fireEvent.click(screen.getByRole("button", { name: "Preview duplicates" }));
  expect(await screen.findByText("pH 7.4")).toBeInTheDocument();
  expect(screen.getByText("Chlorine 1 gal")).toBeInTheDocument();
  expect(screen.getByText("Kept in Drip Drop")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Remove selected (0)" })).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox", { name: /Backyard pool/ }));
  fireEvent.click(screen.getByRole("button", { name: "Remove selected (1)" }));
  expect(screen.getByText("Permanently remove 1 reading and 1 dosage from the selected Skimmer records?")).toBeInTheDocument();
  expect(call.mock.calls.map(([request]) => request.action)).toEqual(["locations", "preview"]);
  fireEvent.click(screen.getByRole("button", { name: "Confirm removal" }));
  expect(await screen.findByRole("status")).toHaveTextContent("Removed 1 reading and 1 dosage from Skimmer history.");
  expect(call).toHaveBeenLastCalledWith({
    companyId: MURDOCK_STOP_DATA_COMPANY_ID, action: "remove", locationId: "site", tokens: ["reviewed-record"],
  });
});
