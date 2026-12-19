import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { Context } from "../context/AuthContext";
import MainLayout from "./MainLayout";

jest.mock("../context/AuthContext", () => ({ Context: require("react").createContext() }));
jest.mock("../context/PurchaseActionCounts", () => ({
  PurchaseActionCountsProvider: ({ children, loadCompanyOverview }) => (
    <div data-testid="purchase-counts" data-load={String(loadCompanyOverview)}>{children}</div>
  ),
}));
jest.mock("./Sidebar", () => ({ loadCompanyOverview }) => <span data-testid="sidebar" data-load={String(loadCompanyOverview)} />);
jest.mock("./Header", () => ({ loadCompanyOverview }) => <span data-testid="header" data-load={String(loadCompanyOverview)} />);
jest.mock("./ClientSidebar", () => () => null);
jest.mock("./AdminSideBar", () => () => null);
jest.mock("../components/NoCompanySidebar", () => () => null);
jest.mock("./Footer", () => () => null);
jest.mock("./ClientLayout", () => () => null);

const reconcilePath = "/company/shopping-purchase-reconciliation";

function Links() {
  const navigate = useNavigate();
  return (
    <>
      <button onClick={() => navigate("/company/dashboard")}>Dashboard</button>
      <button onClick={() => navigate(reconcilePath)}>Reconcile</button>
    </>
  );
}

function shell(company) {
  return (
    <Context.Provider value={{ accountType: "Company", recentlySelectedCompany: company, user: { uid: "employee" } }}>
      <MemoryRouter initialEntries={[reconcilePath]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Routes><Route element={<MainLayout />}><Route path="*" element={<Links />} /></Route></Routes>
      </MemoryRouter>
    </Context.Provider>
  );
}

function expectOverviewLoads(enabled) {
  for (const id of ["header", "sidebar", "purchase-counts"]) {
    expect(screen.getByTestId(id)).toHaveAttribute("data-load", String(enabled));
  }
}

test("the reconciliation workspace defers overview reads on direct entry and keeps warm subscriptions", () => {
  const { rerender } = render(shell("co"));
  expectOverviewLoads(false);

  fireEvent.click(screen.getByRole("button", { name: "Dashboard" }));
  expectOverviewLoads(true);

  fireEvent.click(screen.getByRole("button", { name: "Reconcile" }));
  expectOverviewLoads(true);

  rerender(shell("another-company"));
  expectOverviewLoads(false);
});
