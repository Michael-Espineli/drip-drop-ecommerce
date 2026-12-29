import React from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { getDoc, getDocs, onSnapshot } from "firebase/firestore";
import { Context } from "../../../context/AuthContext";
import { syncLinkedShoppingPurchase } from "../../../utils/shoppingPurchaseSync";
import PurchaseDetailView from "./PurchaseDetailView";
import PurchaseListView from "./PurchaseListView";

jest.mock("../../../context/AuthContext", () => ({ Context: require("react").createContext({}) }));
jest.mock("../../../context/PurchaseActionCounts", () => ({
  usePurchaseActionCounts: () => ({ standaloneInvoiceCount: 0 }),
}), { virtual: true });
jest.mock("../../../utils/config", () => ({ db: {} }));
jest.mock("../../../utils/shoppingPurchaseSync", () => ({ syncLinkedShoppingPurchase: jest.fn() }));
jest.mock("../../components/share/ShareItemButton", () => () => null);
jest.mock("firebase/firestore", () => ({
  collection: (_, ...parts) => parts.join("/"),
  doc: (_, ...parts) => parts.join("/"),
  getDoc: jest.fn(),
  getDocs: jest.fn(),
  onSnapshot: jest.fn(() => () => {}),
  query: (path) => path,
  orderBy: jest.fn(),
  where: jest.fn(),
}));

const snapshot = (id, data) => ({ id, exists: () => Boolean(data), data: () => data });

const openPage = (path, route, element) => render(
  <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <Context.Provider value={{ recentlySelectedCompany: "company-1" }}>
      <Routes><Route path={route} element={element} /></Routes>
    </Context.Provider>
  </MemoryRouter>
);

test("the shopping item picker displays customer names and can match a purchase by customer", async () => {
  const shoppingItems = [
    snapshot("stored-name", { name: "Pump seal", category: "Customer", customerName: "Maya Chen", customerId: "maya" }),
    snapshot("legacy-customer", { name: "Filter basket", category: "Customer", customerName: "Customer", customerID: "club" }),
    snapshot("same-customer", { name: "Pipe union", category: "Customer", customerId: "club" }),
    snapshot("job-item", { name: "Valve lid", category: "Job", jobId: "job-1" }),
    snapshot("unavailable-customer", { name: "Gasket", category: "Customer", customerId: "unavailable" }),
    snapshot("personal-item", { name: "Shop gloves", category: "Personal" }),
  ];
  getDocs.mockImplementation(async (path) => ({
    docs: {
      "companies/company-1/purchasedItems": [snapshot("purchase-1", {
        name: "Replacement basket", quantityString: "1", date: { toDate: () => new Date() },
      })],
      "companies/company-1/shoppingList": shoppingItems,
    }[path] || [],
  }));
  getDoc.mockImplementation(async (path) => {
    if (path.endsWith("/unavailable")) throw new Error("permission-denied");
    const records = {
      "companies/company-1/customers/club": { displayAsCompany: true, company: "Harbor Swim Club" },
      "companies/company-1/workOrders/job-1": { customerName: "Jules Patel" },
    };
    return snapshot(path.split("/").pop(), records[path]);
  });
  syncLinkedShoppingPurchase.mockResolvedValue({ purchasePayload: {} });

  openPage("/company/purchased-items", "/company/purchased-items", <PurchaseListView />);

  fireEvent.click(await screen.findByRole("button", { name: "Open quick actions" }));
  fireEvent.click(screen.getByRole("button", { name: "Connect shopping item" }));

  expect(await screen.findByText("Maya Chen")).toBeInTheDocument();
  expect(screen.getAllByText("Harbor Swim Club")).toHaveLength(2);
  expect(screen.getByText("Jules Patel")).toBeInTheDocument();
  expect(screen.getByText("Customer name unavailable")).toBeInTheDocument();
  expect(screen.getByText("Personal")).toBeInTheDocument();
  expect(getDoc.mock.calls.filter(([path]) => path.endsWith("/customers/club"))).toHaveLength(1);
  expect(getDoc).not.toHaveBeenCalledWith("companies/company-1/customers/maya");

  const search = screen.getByPlaceholderText("Search shopping list items...");
  fireEvent.change(search, { target: { value: "harbor swim club" } });
  expect(screen.getByText("Filter basket")).toBeInTheDocument();
  expect(screen.getByText("Pipe union")).toBeInTheDocument();
  expect(screen.queryByText("Pump seal")).not.toBeInTheDocument();

  fireEvent.change(search, { target: { value: "Jules Patel" } });
  fireEvent.click(screen.getByRole("button", { name: "Select", exact: true }));
  await waitFor(() => expect(screen.queryByText("Connect Shopping List Item")).not.toBeInTheDocument());
  expect(syncLinkedShoppingPurchase).toHaveBeenCalledWith(expect.objectContaining({
    purchasedItemId: "purchase-1",
    shoppingItemId: "job-item",
  }));
});

test("purchase details also show and search customer names in the shopping item picker", async () => {
  getDocs.mockImplementation(async (path) => {
    const docs = path === "companies/company-1/shoppingList" ? [
      snapshot("filter", { name: "Filter basket", category: "Customer", customerName: "Maya Chen", status: "Purchased" }),
      snapshot("union", { name: "Pipe union", category: "Customer", customerName: "Jules Patel", status: "Purchased" }),
    ] : [];
    return { docs, forEach: (callback) => docs.forEach(callback) };
  });
  getDoc.mockResolvedValue(snapshot("purchase-1", { name: "Replacement basket", quantityString: "1" }));

  openPage("/company/purchased-items/detail/purchase-1", "/company/purchased-items/detail/:purchaseId", <PurchaseDetailView />);
  fireEvent.click(await screen.findByRole("button", { name: "Connect Shopping List Item" }));

  expect(await screen.findByText("Maya Chen")).toBeInTheDocument();
  expect(screen.getByText("Jules Patel")).toBeInTheDocument();
  fireEvent.change(screen.getByPlaceholderText("Search shopping list items..."), { target: { value: "maya chen" } });
  expect(screen.getByText("Filter basket")).toBeInTheDocument();
  expect(screen.queryByText("Pipe union")).not.toBeInTheDocument();
});

test("the purchases list distinguishes a linked invoice draft from an issued invoice", async () => {
  getDocs.mockImplementation(async (path) => ({
    docs: path === "companies/company-1/purchasedItems" ? [
      snapshot("draft", { name: "Replacement basket", billable: true, invoiced: true, salesInvoiceId: "draft-invoice", invoiceStatus: " Draft " }),
      snapshot("job-draft", { name: "Job fitting", jobId: "job-1", invoiced: true, salesInvoiceId: "job-invoice", invoiceStatus: "draft" }),
      snapshot("issued", { name: "Pump lid", billable: true, invoiced: false, invoiceId: "issued-invoice", invoiceStatus: "open" }),
      snapshot("legacy", { name: "Legacy purchase", billable: true, invoiced: true }),
      snapshot("void", { name: "Voided purchase", invoiced: true, invoiceId: "void-invoice", invoiceStatus: "void" }),
    ] : [],
  }));

  openPage("/company/purchased-items?filter=all", "/company/purchased-items", <PurchaseListView />);
  const draftRow = within(await screen.findByRole("row", { name: /Replacement basket/ }));
  expect(draftRow.getByText("Invoice Draft")).toBeInTheDocument();
    expect(within(screen.getByRole("row", { name: /Job fitting/ })).getByText("Invoice Draft")).toBeInTheDocument();
  expect(within(screen.getByRole("row", { name: /Pump lid/ })).getByText("Invoiced")).toBeInTheDocument();
    expect(within(screen.getByRole("row", { name: /Legacy purchase/ })).getByText("Invoiced")).toBeInTheDocument();
    expect(within(screen.getByRole("row", { name: /Voided purchase/ })).getByText("Invoice Linked")).toBeInTheDocument();
    expect(screen.getByText("2 invoiced, 2 non-billable")).toBeInTheDocument();

  fireEvent.click(draftRow.getByRole("button", { name: "Open quick actions" }));
  expect(screen.getByRole("link", { name: "Open invoice" })).toHaveAttribute("href", "/company/sales/invoices/draft-invoice");
  expect(screen.queryByRole("button", { name: "Mark as invoiced" })).not.toBeInTheDocument();
});

test.each([
  ["standalone", { billable: true }],
  ["job-linked", { billable: false, jobId: "job-1" }],
])("an open %s purchase detail reflects the invoice when it is issued", async (_, fields) => {
  const data = { name: "Replacement basket", quantityString: "1", salesInvoiceId: "part-invoice", invoiced: true, invoiceStatus: "draft", ...fields };
  getDoc.mockResolvedValue(snapshot("purchase-1", data));
  getDocs.mockResolvedValue({ docs: [], forEach: () => {} });
  let onPurchaseChange;
  onSnapshot.mockImplementationOnce((_, onChange) => {
    onPurchaseChange = onChange;
    return () => {};
  });

  openPage("/company/purchased-items/detail/purchase-1", "/company/purchased-items/detail/:purchaseId", <PurchaseDetailView />);
  expect(await screen.findByText("Invoice Draft", { exact: true })).toBeInTheDocument();
  expect(screen.queryByText("Invoiced", { exact: true })).not.toBeInTheDocument();
  act(() => onPurchaseChange(snapshot("purchase-1", { ...data, shoppingListItemId: "shopping-1", invoiced: false, invoiceStatus: "open" })));

  expect(screen.getByRole("link", { name: "Open Invoice" })).toHaveAttribute("href", "/company/sales/invoices/part-invoice");
  expect(screen.getByText("Invoice: open")).toBeInTheDocument();
  expect(screen.getByText("Invoiced", { exact: true })).toBeInTheDocument();
  expect(screen.queryByText("Invoice Draft", { exact: true })).not.toBeInTheDocument();
});

test("the name column takes the saved database column width and the database item opens from quick actions", async () => {
  const widthsKey = "dripDrop.purchaseList.columnWidths";
  window.localStorage.setItem(widthsKey, JSON.stringify({ name: 250, itemId: 170, category: 155 }));
  getDocs.mockImplementation(async (path) => ({
    docs: path === "companies/company-1/purchasedItems" ? [
      snapshot("purchase-1", { name: "Replacement basket", itemId: "item-1" }),
    ] : [],
  }));

  render(
    <MemoryRouter initialEntries={["/company/purchased-items"]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Context.Provider value={{ recentlySelectedCompany: "company-1" }}>
        <Routes>
          <Route path="/company/purchased-items" element={<PurchaseListView />} />
          <Route path="/company/items/detail/item-1" element={<h1>Database item detail</h1>} />
        </Routes>
      </Context.Provider>
    </MemoryRouter>
  );

  const row = within(await screen.findByRole("row", { name: /Replacement basket/ }));
  expect(screen.queryByRole("columnheader", { name: /database item/i })).not.toBeInTheDocument();
  expect(row.queryByRole("link", { name: "Open" })).not.toBeInTheDocument();
  expect(screen.getByRole("columnheader", { name: /^Name\b/ })).toHaveStyle({ width: "420px" });
  const savedWidths = JSON.parse(window.localStorage.getItem(widthsKey));
  expect(savedWidths).toMatchObject({ name: 420, category: 155 });
  expect(savedWidths).not.toHaveProperty("itemId");

  fireEvent.click(screen.getByRole("button", { name: "Reset widths" }));
  expect(screen.getByRole("columnheader", { name: /^Name\b/ })).toHaveStyle({ width: "380px" });

  fireEvent.click(row.getByRole("button", { name: "Open quick actions" }));
  fireEvent.click(screen.getByRole("button", { name: "Open database item" }));
  expect(screen.getByRole("heading", { name: "Database item detail" })).toBeInTheDocument();
});
