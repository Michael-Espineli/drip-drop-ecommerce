import React, { useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { httpsCallable } from "firebase/functions";
import { getDoc, getDocs, getDocsFromServer, writeBatch } from "firebase/firestore";
import { Context } from "../../../context/AuthContext";
import useFeatureFlagDocument from "../../../hooks/useFeatureFlagDocument";
import CreateNewCompany from "../companySelection/CreateNewCompany";
import NoCompanySelected from "../NoCompanySelected";
import CustomerExportImport from "../migration/CustomerExportImport";
import CompanySetupGuide from "./CompanySetupGuide";

jest.mock("../../../context/AuthContext", () => ({ Context: require("react").createContext() }));
jest.mock("../../../hooks/useFeatureFlagDocument", () => ({ __esModule: true, default: jest.fn() }));
let mockFirebaseEnvironment = "production";
jest.mock("../../../utils/config", () => ({ db: {}, get firebaseEnvironment() { return mockFirebaseEnvironment; } }));
jest.mock("../../../utils/appDialog", () => ({ appConfirm: async () => true }));
jest.mock("../sales/components/BillingReadinessCard", () => () => null);
jest.mock("../../dashboard/components/RecentChatsWidget", () => () => null);
jest.mock("../../dashboard/components/InvitesWidget", () => () => null);
jest.mock("firebase/functions", () => ({ getFunctions: jest.fn(), httpsCallable: jest.fn() }));
jest.mock("firebase/firestore", () => ({
  collection: (_, ...parts) => parts.join("/"),
  doc: (parent, ...parts) => [...(typeof parent === "string" ? [parent] : []), ...parts].join("/"),
  query: (ref) => ref,
  orderBy: jest.fn(),
  where: jest.fn(),
  getDoc: jest.fn(),
  getDocs: jest.fn(),
  getDocsFromServer: jest.fn(),
  getCountFromServer: async () => ({ data: () => ({ count: 0 }) }),
  serverTimestamp: () => "server-time",
  Timestamp: { fromDate: (value) => value },
  writeBatch: jest.fn(),
  setDoc: jest.fn(),
}));

const companyPath = "companies/new-company";
const emptySnapshot = { docs: [], size: 0 };
const snapshot = (data) => ({ exists: () => Boolean(data), data: () => data });
const fireChange = (name, value) => fireEvent.change(screen.getByLabelText(name), { target: { value } });

function StartupRoutes({ initialCompany = null, sales = false }) {
  const [selectedCompany, setSelectedCompany] = useState(initialCompany);
  return (
    <Context.Provider value={{
      user: { uid: "owner", email: "owner@example.test" },
      dataBaseUser: { firstName: "Example", lastName: "Owner" },
      companyRoleLoaded: true,
      hasCompanyPermission: () => true,
      isFeatureEnabled: (id) => sales && id === "feature_flag_004",
      recentlySelectedCompany: selectedCompany,
      setRecentlySelectedCompany: setSelectedCompany,
      setRecentlySelectedCompanyName: jest.fn(),
    }}>
      <Routes>
        <Route path="/company/dashboard" element={<NoCompanySelected />} />
        <Route path="/company/create-new" element={<CreateNewCompany />} />
        <Route path="/company/setup-guide" element={<CompanySetupGuide />} />
        <Route path="/company/setup-guide/import-customers" element={<CustomerExportImport fromSetupGuide />} />
      </Routes>
    </Context.Provider>
  );
}

function renderStartup(path, props) {
  render(
    <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <StartupRoutes {...props} />
    </MemoryRouter>
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  mockFirebaseEnvironment = "production";
  useFeatureFlagDocument.mockReturnValue({ loaded: true, enabled: true });
  getDocs.mockResolvedValue(emptySnapshot);
  getDocsFromServer.mockResolvedValue(emptySnapshot);
  writeBatch.mockImplementation(() => ({ set: jest.fn(), commit: jest.fn().mockResolvedValue(undefined) }));
  getDoc.mockImplementation(async (ref) => snapshot(ref === companyPath ? {
    name: "Example Pool Care", email: "owner@example.test", stripeConnectedAccountId: "acct_fixture",
    stripeConnectedAccountStatus: "Not Started",
  } : null));
  Object.defineProperty(window, "crypto", {
    value: { randomUUID: () => "new-company-request-fixture" },
    configurable: true,
  });
});

test("the Tech Hub create link opens the same company form as signup", async () => {
  renderStartup("/company/dashboard");
  fireEvent.click(screen.getByRole("link", { name: "Create Company" }));
  expect(await screen.findByRole("heading", { name: "Create your company" })).toBeInTheDocument();
  expect(screen.queryByText("Development only")).not.toBeInTheDocument();
  expect(screen.getAllByRole("textbox", { name: "Company address" })).toHaveLength(1);
  expect(screen.getByLabelText("Website URL (optional)")).toBeVisible();
  expect(screen.getByLabelText("Yelp URL (optional)")).toBeVisible();
});

test("development signup can preload a chosen number of days", async () => {
  mockFirebaseEnvironment = "development";
  const create = jest.fn().mockResolvedValue({ data: { companyId: "new-company", devMockData: { days: 12 } } });
  httpsCallable.mockReturnValue(create);
  renderStartup("/company/create-new");
  expect(screen.getByText("Development only")).toBeVisible();
  expect(screen.queryByRole("spinbutton", { name: "Days of history to generate" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("checkbox", { name: "Preload this company with mock data" }));
  fireChange("Days of history to generate", "12");
  fireEvent.click(screen.getByRole("button", { name: "Enter address manually" }));
  fireChange(/Company name/, "Demo Pool Care");
  fireChange(/Street address/, "10 Example St");
  fireChange(/City/, "Example");
  fireChange(/State/, "CA");
  fireChange(/^ZIP code$/, "90001");
  fireChange(/Business phone/, "4155550101");
  fireEvent.click(screen.getByRole("button", { name: "Create company and open guide" }));
  await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ devMockData: { days: 12 } })));
});

test("all prebuilt options are preselected and the saved import choice drives the guide", async () => {
  const create = jest.fn().mockImplementation(async ({ startupOptions }) => {
    const read = getDoc.getMockImplementation();
    getDoc.mockImplementation(async (ref) => ref.endsWith("/settings/startupGuide")
      ? snapshot({ startupOptions, status: "active" })
      : read(ref));
    return { data: { companyId: "new-company" } };
  });
  httpsCallable.mockReturnValue(create);
  renderStartup("/company/create-new");

  expect(screen.getAllByRole("textbox", { name: "Company address" })).toHaveLength(1);
  expect(screen.getByLabelText("Website URL (optional)")).toBeVisible();
  expect(screen.getByLabelText("Yelp URL (optional)")).toBeVisible();
  expect(screen.getByRole("radio", { name: /Start with prebuilt options/ })).toBeChecked();
  expect(screen.getAllByRole("checkbox")).toHaveLength(4);
  expect(screen.getAllByRole("checkbox").every((option) => option.checked)).toBe(true);

  fireEvent.click(screen.getByRole("radio", { name: /Import existing data/ }));
  fireEvent.click(screen.getByRole("checkbox", { name: /Payroll and standard pay types/ }));
  fireEvent.click(screen.getByRole("button", { name: "Enter address manually" }));
  fireChange(/Company name/, "Example Pool Care");
  fireChange(/Street address/, "10 Example St");
  fireChange(/City/, "Example");
  fireChange(/State/, "CA");
  fireChange(/^ZIP code$/, "90001");
  fireChange(/Business phone/, "5550100");
  fireChange(/Website URL/, "https://example.test");
  fireChange(/Yelp URL/, "https://www.yelp.com/biz/example");
  fireEvent.click(screen.getByRole("button", { name: "Create company and open guide" }));

  expect(await screen.findByRole("heading", { name: "Start by importing customers" })).toBeInTheDocument();
  expect(create).toHaveBeenCalledWith(expect.objectContaining({
    companyName: "Example Pool Care",
    address: { streetAddress: "10 Example St", city: "Example", state: "CA", zipCode: "90001" },
    websiteURL: "https://example.test",
    yelpURL: "https://www.yelp.com/biz/example",
    startupOptions: {
      mode: "import",
      defaults: { userOnboarding: true, weeklyService: true, waterChemistry: true, payroll: false },
    },
  }));
  fireEvent.click(screen.getByRole("link", { name: "Import customers" }));
  expect(await screen.findByRole("heading", { name: "Import customers" })).toBeInTheDocument();
  expect(screen.getByLabelText("Customer file (CSV or Excel)")).toHaveAttribute("accept", ".csv,.xlsx,.xls");
  expect(screen.getByRole("link", { name: "Download CSV template" })).toHaveAttribute("download", "drip-drop-customers.csv");
});

test("the guide keeps Stripe verification open when a connected account was only provisioned", async () => {
  getDocs.mockImplementation(async (ref) => ref.endsWith("startupGuide/items")
    ? { docs: [{ id: "stripe_billing_readiness", data: () => ({ status: "complete" }) }] }
    : emptySnapshot);
  renderStartup("/company/setup-guide", { initialCompany: "new-company", sales: true });
  expect(await screen.findByText("Stripe verification needed")).toBeInTheDocument();
  await waitFor(() => expect(writeBatch.mock.results[0].value.set).toHaveBeenCalledWith(
    expect.stringContaining("startupGuide/items/stripe_billing_readiness"),
    expect.objectContaining({ status: "open" }),
    { merge: true },
  ));
});

test("a CSV preview adds only new customer and location records and preserves ZIP codes", async () => {
  renderStartup("/company/setup-guide/import-customers", { initialCompany: "new-company" });
  const csv = "First Name,Last Name,Email,Service Address,City,State,Postal Code\nElsa,Example,elsa@example.test,10 Main St,Newark,NJ,07102";
  const file = { name: "customers.csv", arrayBuffer: async () => Uint8Array.from(csv, (char) => char.charCodeAt(0)).buffer };
  fireEvent.change(screen.getByLabelText("Customer file (CSV or Excel)"), { target: { files: [file] } });

  const importButton = screen.getByRole("button", { name: "Import Selected Rows" });
  await waitFor(() => expect(importButton).toBeEnabled());
  expect(writeBatch).not.toHaveBeenCalled();
  fireEvent.click(importButton);

  expect(await screen.findByRole("link", { name: "Continue setup" })).toBeInTheDocument();
  const writes = writeBatch.mock.results[0].value.set.mock.calls;
  expect(writes).toHaveLength(2);
  expect(writes[0][0]).toMatch(/^companies\/new-company\/customers\//);
  expect(writes[1][0]).toMatch(/^companies\/new-company\/serviceLocations\//);
  expect(writes[1][1]).toMatchObject({ address: { zip: "07102" }, bodiesOfWaterId: [] });
});

test("matching rows stay out of startup import once company records are loaded", async () => {
  getDocsFromServer.mockImplementation(async (ref) => ref.endsWith("/customers") ? {
    docs: [{ id: "existing", data: () => ({ firstName: "Elsa", lastName: "Example", email: "elsa@example.test" }) }],
  } : {
    docs: [{ id: "location", data: () => ({ customerId: "existing", address: { streetAddress: "10 Main St", city: "Newark", state: "NJ", zip: "07102" } }) }],
  });
  renderStartup("/company/setup-guide/import-customers", { initialCompany: "new-company" });
  const csv = "Name,Email,Address,City,State,ZIP\nElsa Example,elsa@example.test,10 Main St,Newark,NJ,07102";
  const file = { name: "customers.csv", arrayBuffer: async () => Uint8Array.from(csv, (char) => char.charCodeAt(0)).buffer };
  fireEvent.change(screen.getByLabelText("Customer file (CSV or Excel)"), { target: { files: [file] } });

  expect(await screen.findByText("customers.csv")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Import Selected Rows" })).toBeDisabled();
  expect(writeBatch).not.toHaveBeenCalled();
});
