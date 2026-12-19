import React from "react";
import { render, screen } from "@testing-library/react";
import { onSnapshot } from "firebase/firestore";
import { Context } from "./AuthContext";
import { PurchaseActionCountsProvider, usePurchaseActionCounts } from "./PurchaseActionCounts";

jest.mock("./AuthContext", () => ({ Context: require("react").createContext() }));
jest.mock("../hooks/useCompanyPermissions", () => () => ({ can: () => true }));
jest.mock("../utils/config", () => ({ db: {} }));
jest.mock("../views/company/purchases/emailReceiptApi", () => ({}));
jest.mock("firebase/firestore", () => ({
  collection: (_, ...path) => path.join("/"),
  query: (ref) => ref,
  where: jest.fn(),
  getCountFromServer: jest.fn(),
  onSnapshot: jest.fn(),
}));

function InvoiceBadge() {
  const { standaloneInvoiceCount } = usePurchaseActionCounts();
  return <span>{standaloneInvoiceCount} awaiting invoice</span>;
}

const workspace = (defer, company = "co") => (
  <Context.Provider value={{ role: "Company", recentlySelectedCompany: company, user: { uid: "employee" } }}>
    <PurchaseActionCountsProvider loadCompanyOverview={!defer}>
      <InvoiceBadge />
    </PurchaseActionCountsProvider>
  </Context.Provider>
);

test("deferring company overview skips the invoice listener", () => {
  const unsubscribe = jest.fn();
  onSnapshot.mockImplementation((_, receive) => {
    receive({ docs: [{ data: () => ({ billable: true, invoiced: false }) }] });
    return unsubscribe;
  });
  const { rerender } = render(workspace(true));
  expect(onSnapshot).not.toHaveBeenCalled();

  rerender(workspace(false));
  expect(onSnapshot).toHaveBeenCalledTimes(1);
  expect(screen.getByText("1 awaiting invoice")).toBeInTheDocument();

  rerender(workspace(true, "other"));
  expect(unsubscribe).toHaveBeenCalledTimes(1);
  expect(onSnapshot).toHaveBeenCalledTimes(1);
  expect(screen.getByText("0 awaiting invoice")).toBeInTheDocument();
});
