import React from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { httpsCallable } from "firebase/functions";
import { getDocs } from "firebase/firestore";
import { Context } from "../../../context/AuthContext";
import ShoppingPurchaseReconciliation from "./ShoppingPurchaseReconciliation";

jest.mock("../../../context/AuthContext", () => ({ Context: require("react").createContext() }));
jest.mock("../../../utils/config", () => ({ db: {}, functions: {} }));
jest.mock("firebase/functions", () => ({ httpsCallable: jest.fn() }));
jest.mock("firebase/firestore", () => {
  const read = jest.fn();
  const constraint = (kind) => (...args) => ({ kind, args });
  return {
    collection: (_, ...path) => path.join("/"),
    getDocs: read, getDocsFromServer: read, documentId: () => "__name__",
    query: (ref, ...constraints) => ({ ref, constraints }),
    where: constraint("where"), and: constraint("and"), or: constraint("or"),
    orderBy: constraint("orderBy"), limit: constraint("limit"), startAfter: constraint("startAfter"),
  };
});

const recent = new Date();
const pending = { id: "seal", name: "Pump seal", itemId: "vendor-seal", quantityString: "1", billable: true, invoiced: false };
const seed = {
  shoppingList: [
    { id: "seal-list", name: "Seal request", dbItemId: "vendor-seal", customerName: "Vega", quantity: "1" },
    { id: "optional-list", name: "Nonbillable supplies", dbItemId: "vendor-supplies" },
    { id: "reverse-list", name: "Older shopping request", purchasedItemId: "reverse" },
  ],
  purchasedItems: [
    pending,
    { id: "missing", name: "Unplanned valve", customerId: "legacy-customer", quantityString: "2" },
    { id: "job", name: "Already on a job", assignedJobId: "job-direct" },
    { id: "reverse-job", name: "Older job link" },
    { id: "reverse", name: "Older shopping link" },
    { id: "shopping", name: "Already on a list", sourceShoppingListItemId: "old-shopping-line" },
    { id: "approval", name: "Already on an approval", approvalRequestId: "approval" },
    { id: "personal", name: "Personal item", personalPurchase: true },
    { id: "returned", name: "Returned item", status: "Returned" },
    { id: "nonbillable", name: "Shop supplies", billable: false },
  ],
  dataBase: [{ id: "vendor-supplies", name: "Supplies", billable: false }],
  workOrders: [{ id: "job-legacy", purchasedItemsIds: ["reverse-job"] }],
  customers: [{ id: "vega", name: "Vega" }],
};

const save = jest.fn();
let records;

beforeEach(() => {
  records = Object.fromEntries(Object.entries(seed).map(([key, rows]) => [key, rows.map((row) => ({ ...row }))]));
  save.mockReset();
  httpsCallable.mockReturnValue(save);
  records.purchasedItems.forEach((item) => { item.date = recent; });
  getDocs.mockClear();
  getDocs.mockImplementation(async (input) => {
    const { ref, constraints = [] } = typeof input === "string" ? { ref: input } : input;
    const valueFor = (item, field) => field === "__name__" ? item.id : item[field];
    const matches = (item, { kind, args }) => {
      if (kind === "and") return args.every((condition) => matches(item, condition));
      if (kind === "or") return args.some((condition) => matches(item, condition));
      if (kind !== "where") return true;
      const [field, operator, expected] = args;
      const value = valueFor(item, field);
      switch (operator) {
        case "in": return expected.includes(value);
        case "array-contains-any": return Array.isArray(value) && value.some((entry) => expected.includes(entry));
        case ">=": return value >= expected;
        case "<=": return value <= expected;
        case "<": return value < expected;
        default: throw new Error(`Unhandled filter ${operator}`);
      }
    };
    let rows = (records[ref.split("/").pop()] || []).filter((item) =>
      constraints.every((condition) => matches(item, condition)));
    const [sortField, direction] = constraints.find(({ kind }) => kind === "orderBy")?.args || [];
    if (sortField) {
      rows.sort((left, right) => {
        const a = valueFor(left, sortField), b = valueFor(right, sortField);
        return (a < b ? -1 : a > b ? 1 : left.id.localeCompare(right.id)) * (direction === "desc" ? -1 : 1);
      });
    }
    const cursor = constraints.find(({ kind }) => kind === "startAfter")?.args[0];
    if (cursor) rows = rows.slice(rows.findIndex((item) => item.id === cursor.id) + 1);
    const pageSize = constraints.find(({ kind }) => kind === "limit")?.args[0];
    if (pageSize !== undefined) rows = rows.slice(0, pageSize);
    return { docs: rows.map(({ id, ...data }) => ({ id, data: () => data })) };
  });
});

function openQueue(canViewPartApprovals = false) {
  return render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Context.Provider value={{ recentlySelectedCompany: "co", hasCompanyPermission: () => canViewPartApprovals }}>
        <ShoppingPurchaseReconciliation />
      </Context.Provider>
    </MemoryRouter>
  );
}

test("shows eligible purchases, prioritizes the shopping match, and removes the saved item", async () => {
  save.mockImplementation(async () => {
    records.purchasedItems[0].shoppingListItemId = "seal-list";
    records.shoppingList[0].purchasedItem = "seal";
    return { data: { id: "seal-list" } };
  });
  openQueue();
  const rows = await screen.findAllByRole("article");
  expect(rows).toHaveLength(2);
  expect(screen.getByText("Unplanned valve")).toBeInTheDocument();
  const purchase = screen.getByRole("article", { name: "Pump seal" });
  fireEvent.click(within(purchase).getByRole("button", { name: "Match shopping list" }));
  const picker = screen.getByRole("dialog", { name: "Select Shopping List Item" });
  expect(await within(picker).findByText("Suggested match")).toBeInTheDocument();
  getDocs.mockClear();
  fireEvent.click(within(picker).getByRole("button", { name: "Select Seal request" }));
  expect(await screen.findByRole("status")).toHaveTextContent("Shopping list item linked.");
  expect(await screen.findByText("1 purchase needs review on this page")).toBeInTheDocument();
  expect(getDocs).not.toHaveBeenCalled();
  expect(screen.queryByText("Pump seal")).not.toBeInTheDocument();
  expect(save).toHaveBeenCalledWith({ companyId: "co", purchasedItemId: "seal", action: "shopping", shoppingItemId: "seal-list" });
});

test("a failed shopping save leaves the picker open with actionable feedback", async () => {
  save.mockRejectedValue(new Error("Split the purchase line to match the quantity."));
  openQueue();
  const purchase = await screen.findByRole("article", { name: "Pump seal" });
  fireEvent.click(within(purchase).getByRole("button", { name: "Match shopping list" }));
  const picker = screen.getByRole("dialog", { name: "Select Shopping List Item" });
  expect(within(picker).queryByText("Nonbillable supplies")).not.toBeInTheDocument();
  fireEvent.click(await within(picker).findByRole("button", { name: "Select Seal request" }));
  expect(await within(picker).findByRole("alert")).toHaveTextContent("Split the purchase line");
  expect(screen.getAllByRole("article")).toHaveLength(2);
});

test.each([false, true])("More actions creates a linked part approval with view access %s", async (hasPartApprovalAccess) => {
  save.mockImplementation(async (request) => {
    records.purchasedItems.find((item) => item.id === "missing").partApprovalRequestId = "new-approval";
    return { data: { id: "new-shopping", approvalId: "new-approval", customerName: "Vega" } };
  });
  openQueue(hasPartApprovalAccess);
  const purchase = await screen.findByRole("article", { name: "Unplanned valve" });
  fireEvent.click(within(purchase).getByText("More actions"));
  fireEvent.click(within(purchase).getByRole("button", { name: "Create linked part approval" }));
  const dialog = screen.getByRole("dialog", { name: "Create linked part approval" });
  expect(within(purchase).getByRole("button", { name: "Create linked part approval" })).not.toBeVisible();
  expect(within(dialog).getByText(/linked to this purchase and stays pending/)).toBeInTheDocument();
  await within(dialog).findByRole("option", { name: "Vega" });
  fireEvent.change(within(dialog).getByLabelText("Customer", { exact: true }), { target: { value: "vega" } });
  expect(within(dialog).getByRole("button", { name: "Create linked part approval" })).toBeDisabled();
  fireEvent.change(within(dialog).getByLabelText("Customer unit price ($)"), { target: { value: "24.50" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Create linked part approval" }));
  expect(await screen.findByRole("status")).toHaveTextContent("Pending part approval created for Vega and linked to this purchase.");
  expect(screen.queryByRole("article", { name: "Unplanned valve" })).not.toBeInTheDocument();
  const link = screen.queryByRole("link", { name: "View approval" });
  expect(link?.getAttribute("href") || null).toBe(hasPartApprovalAccess ? "/company/part-approvals?approvalId=new-approval" : null);
  expect(save).toHaveBeenCalledWith(expect.objectContaining({
    companyId: "co", purchasedItemId: "missing", action: "approval", customerId: "vega", unitPriceCents: 2450,
  }));
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await screen.findByRole("article", { name: "Pump seal" });
  expect(screen.queryByRole("article", { name: "Unplanned valve" })).not.toBeInTheDocument();
});


test("opening the queue reads one capped 30-day purchase page and only looks up its existing links", async () => {
  const oldDate = new Date(recent);
  oldDate.setDate(oldDate.getDate() - 60);
  records.purchasedItems = [
    ...Array.from({ length: 32 }, (_, index) => ({
      ...pending, id: `receipt-${index.toString().padStart(2, "0")}`,
      name: `Purchase ${index}`, date: recent,
    })),
    { ...pending, id: "older", name: "Older purchase", date: oldDate },
  ];
  records.shoppingList = Array.from({ length: 1000 }, (_, index) => ({ id: `shop-${index}`, name: "Unused shopping item" }));
  records.workOrders = Array.from({ length: 1000 }, (_, index) => ({ id: `job-${index}`, name: "Unrelated job" }));

  openQueue();
  expect(await screen.findByText("20 purchases need review on this page")).toBeInTheDocument();
  expect(screen.getByRole("combobox", { name: "Purchase date range" })).toHaveValue("30");
  expect(screen.queryByText("Older purchase")).not.toBeInTheDocument();
  const requests = getDocs.mock.calls.map(([request]) => request);
  expect(requests).toHaveLength(6);
  expect(requests[0].ref).toBe("companies/co/purchasedItems");
  expect(requests[0].constraints).toEqual(expect.arrayContaining([
    { kind: "where", args: ["date", ">=", expect.any(Date)] },
    { kind: "orderBy", args: ["date", "desc"] },
    { kind: "limit", args: [21] },
  ]));
  expect(requests.slice(1).every(({ ref, constraints }) =>
    /\/(shoppingList|workOrders)$/.test(ref) &&
    constraints.some(({ kind }) => kind === "or") &&
    constraints.some(({ kind }) => kind === "limit"))).toBe(true);

  fireEvent.click(screen.getByRole("button", { name: "Next page" }));
  expect(await screen.findByText("12 purchases need review on this page")).toBeInTheDocument();
  expect(screen.getByText("Page 2")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Next page" })).toBeDisabled();
  fireEvent.change(screen.getByRole("combobox", { name: "Purchase date range" }), { target: { value: "90" } });
  expect(await screen.findByText("20 purchases need review on this page")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Next page" }));
  expect(await screen.findByText("Older purchase")).toBeInTheDocument();
});

test("a submitted shopping name search finds results outside the first picker page", async () => {
  records.shoppingList.push(...Array.from({ length: 45 }, (_, index) => ({ id: `entry-${index}`, name: `Part ${index}` })));
  records.shoppingList.push({ id: "zzz-outside-first-page", name: "Union Adapter" });
  openQueue();
  const purchase = await screen.findByRole("article", { name: "Pump seal" });
  fireEvent.click(within(purchase).getByRole("button", { name: "Match shopping list" }));
  const picker = screen.getByRole("dialog", { name: "Select Shopping List Item" });
  await within(picker).findByRole("button", { name: "Select Seal request" });
  expect(within(picker).queryByText("Union Adapter")).not.toBeInTheDocument();
  fireEvent.change(within(picker).getByRole("searchbox", { name: "Shopping item name" }), { target: { value: "union" } });
  fireEvent.click(within(picker).getByRole("button", { name: "Search" }));
  expect(await within(picker).findByRole("button", { name: "Select Union Adapter" })).toBeInTheDocument();
});
