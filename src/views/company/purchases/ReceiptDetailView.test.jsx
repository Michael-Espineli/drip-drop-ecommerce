import React from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { doc, getDoc, getDocs, getDocsFromServer, runTransaction, where } from "firebase/firestore";
import { Context } from "../../../context/AuthContext";
import { appAlert, appConfirm } from "../../../utils/appDialog";
import ReceiptDetailView from "./ReceiptDetailView";

jest.mock("../../../context/AuthContext", () => ({ Context: require("react").createContext({}) }));
jest.mock("../../../utils/config", () => ({ db: {}, storage: {} }));
jest.mock("../../../utils/appDialog", () => ({ appAlert: jest.fn(), appConfirm: jest.fn() }));
jest.mock("../../components/share/ShareItemButton", () => () => null);
jest.mock("firebase/firestore", () => ({
    collection: (_, ...parts) => parts.join("/"),
    doc: jest.fn(),
    query: (path, ...constraints) => ({ path, constraints }),
    where: jest.fn(),
    limit: (count) => count,
    or: (...clauses) => clauses,
    getDoc: jest.fn(),
    getDocs: jest.fn(),
    getDocsFromServer: jest.fn(),
    runTransaction: jest.fn(),
    serverTimestamp: () => "server timestamp",
}));

const receiptPath = "companies/company/receipts/receipt";
const purchasesPath = "companies/company/purchasedItems";
const date = { toDate: () => new Date(2026, 11, 1) };
const seedPurchase = { id: "existing", receiptId: "receipt", name: "Seal", price: 1000, quantityString: "1", date };
const snapshot = (id, data, ref) => ({ id, exists: () => Boolean(data), data: () => data, ref });
let receipt;
let purchases;
let commit;
let shoppingLinks;

beforeEach(() => {
    jest.clearAllMocks();
    receipt = {
        id: "receipt", invoiceNum: "INV-12", storeId: "supply", storeName: "Supply Store", techId: "tech",
        tech: "Sam", date, purchasedItemIds: [seedPurchase.id], numberOfItems: 1, cost: 1000, tax: 150, costAfterTax: 1150,
    };
    purchases = [{ ...seedPurchase }];
    shoppingLinks = [];
    commit = jest.fn().mockResolvedValue(undefined);
    appConfirm.mockResolvedValue(true);
    doc.mockImplementation((_, ...parts) => parts.join("/"));
    where.mockImplementation((...clause) => clause);
    getDoc.mockImplementation(async (path) => {
        if (path === receiptPath) return snapshot("receipt", receipt);
        const id = path.split("/").pop();
        return snapshot(id, purchases.find((item) => item.id === id), path);
    });
    getDocs.mockImplementation(async ({ path, constraints }) => {
        if (path.endsWith("/shoppingList")) return { docs: shoppingLinks.map((item) => snapshot(item.id, item)) };
        if (path !== purchasesPath) return { docs: [] };
        const [field, operation, value] = constraints[0];
        return { docs: purchases.filter((item) => operation === "in" ? value.includes(item[field]) : item[field] === value)
            .map((item) => snapshot(item.id, item, `${purchasesPath}/${item.id}`)) };
    });
    getDocsFromServer.mockImplementation(getDocs);
    runTransaction.mockImplementation(async (_, callback) => {
        const transaction = { get: getDoc, set: jest.fn(), update: jest.fn(), delete: jest.fn() };
        await callback(transaction);
        await commit();
        for (const [path, item] of transaction.set.mock.calls) {
            expect(path).toBe(`${purchasesPath}/${item.id}`);
            purchases.push(item);
        }
        for (const [path, update] of transaction.update.mock.calls) {
            if (path === receiptPath) receipt = { ...receipt, ...update };
            else purchases = purchases.map((item) => `${purchasesPath}/${item.id}` === path ? { ...item, ...update } : item);
        }
        for (const [path] of transaction.delete.mock.calls) {
            if (path === receiptPath) receipt = undefined;
            else purchases = purchases.filter((item) => `${purchasesPath}/${item.id}` !== path);
        }
    });
});

const openReceipt = (permissions = ["100", "102", "104"]) => render(
    <MemoryRouter initialEntries={["/company/receipts/detail/receipt"]}
        future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Context.Provider value={{ recentlySelectedCompany: "company", companyRoleLoaded: true,
            hasCompanyPermission: (permission) => permissions.includes(permission) }}>
            <Routes>
                <Route path="/company/receipts/detail/:receiptId" element={<ReceiptDetailView />} />
                <Route path="/company/purchased-items" element={<h1>Purchased items</h1>} />
            </Routes>
        </Context.Provider>
    </MemoryRouter>
);

const openLineItemForm = async () => {
    fireEvent.click(await screen.findByRole("button", { name: "Add line item" }));
    return screen.findByRole("dialog", { name: "Add line item" });
};

test("a matching receipt can add another linked purchase without rewriting the recorded totals", async () => {
    openReceipt();
    const form = within(await openLineItemForm());
    expect(form.queryByRole("button", { name: /Use subtotal difference/ })).not.toBeInTheDocument();
    fireEvent.change(form.getByLabelText("Item name"), { target: { value: "  Shipping  " } });
    fireEvent.change(form.getByLabelText("Quantity"), { target: { value: "2.5" } });
    fireEvent.change(form.getByLabelText("Unit cost ($)"), { target: { value: "0.75" } });
    expect(form.getByText("$1.88")).toBeInTheDocument();
    fireEvent.click(form.getByRole("button", { name: "Add line item" }));

    const link = await screen.findByRole("link", { name: "Shipping" });
    const purchase = purchases[1];
    expect(link).toHaveAttribute("href", `/company/purchased-items/detail/${purchase.id}`);
    expect(purchase).toMatchObject({
        receiptId: "receipt", name: "Shipping", price: 75, quantityString: "2.5", invoiceNum: "INV-12",
        date, venderId: "supply", venderName: "Supply Store", techId: "tech", techName: "Sam", billable: false,
    });
    expect(receipt).toMatchObject({
        purchasedItemIds: ["existing", purchase.id], numberOfItems: 2, cost: 1000, tax: 150, costAfterTax: 1150,
    });
});

test.each([[1, "$0.01"], [-1, "-$0.01"]])("using a signed %i cent difference reconciles a legacy receipt", async (cents, display) => {
    delete receipt.purchasedItemIds;
    delete receipt.numberOfItems;
    receipt.cost += cents;
    openReceipt();
    const form = within(await openLineItemForm());
    fireEvent.click(form.getByRole("button", { name: `Use subtotal difference (${display})` }));
    fireEvent.change(form.getByLabelText("Item name"), { target: { value: "Receipt adjustment" } });
    fireEvent.click(form.getByRole("button", { name: "Add line item" }));

    await screen.findByRole("link", { name: "Receipt adjustment" });
    expect(purchases[1]).toMatchObject({ quantityString: "1", price: cents });
    expect(receipt.purchasedItemIds).toEqual(["existing", purchases[1].id]);
    expect(receipt.numberOfItems).toBe(2);
    expect(screen.queryByText(/Receipt subtotal differs/)).not.toBeInTheDocument();
});

test("a failed commit retains the form and retries with the same purchase ID", async () => {
    commit.mockRejectedValueOnce(new Error("Connection interrupted."));
    openReceipt();
    const form = within(await openLineItemForm());
    fireEvent.change(form.getByLabelText("Item name"), { target: { value: "Handling" } });
    fireEvent.change(form.getByLabelText("Unit cost ($)"), { target: { value: "1.25" } });
    fireEvent.click(form.getByRole("button", { name: "Add line item" }));

    expect(await form.findByRole("alert")).toHaveTextContent("Connection interrupted.");
    expect(purchases).toHaveLength(1);
    expect(receipt.purchasedItemIds).toEqual(["existing"]);
    expect(form.getByLabelText("Item name")).toHaveValue("Handling");
    fireEvent.click(form.getByRole("button", { name: "Add line item" }));

    await screen.findByRole("link", { name: "Handling" });
    const purchaseIds = doc.mock.calls.filter((call) => call[3] === "purchasedItems").map((call) => call[4]);
    expect(purchaseIds).toEqual([purchases[1].id, purchases[1].id]);
    expect(receipt.numberOfItems).toBe(2);
});

test.each([[["100", "102"]], [["100", "104"]]])("requires both create and update permissions", async (permissions) => {
    openReceipt(permissions);
    await screen.findByRole("link", { name: "Seal" });
    await waitFor(() => expect(screen.queryByText("Loading receipt...")).not.toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "Add line item" })).not.toBeInTheDocument();
});

const openStaleReceiptEdit = async () => {
    openReceipt();
    await screen.findByRole("link", { name: "Seal" });
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    purchases.push({ ...seedPurchase, id: "concurrent", name: "Handling" });
    receipt.purchasedItemIds = ["existing", "concurrent"];
    receipt.numberOfItems = 2;
};

test("receipt deletion includes purchases added after the page loaded", async () => {
    await openStaleReceiptEdit();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await screen.findByRole("heading", { name: "Purchased items" });

    expect(receipt).toBeUndefined();
    expect(purchases).toHaveLength(0);
});

test("receipt edits carry over to purchases added after the page loaded", async () => {
    await openStaleReceiptEdit();
    fireEvent.change(screen.getByDisplayValue("INV-12"), { target: { value: "INV-13" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByRole("button", { name: "Edit" });

    expect(receipt).toMatchObject({ numberOfItems: 2, invoiceNum: "INV-13" });
    expect(purchases.map((item) => item.invoiceNum)).toEqual(["INV-13", "INV-13"]);
});

const openEditLine = async () => {
    fireEvent.click(await screen.findByRole("button", { name: "Edit Seal" }));
    return screen.findByRole("dialog", { name: "Edit line item" });
};

test("editing an imported line updates the same purchase and its stored amount fields", async () => {
    purchases[0] = { ...seedPurchase, quantity: 1, priceCents: 1000, lineAmountCents: 900, totalAfterTax: 990, notes: "Import" };
    openReceipt();
    const form = within(await openEditLine());
    expect(form.getByText("$9.00")).toBeInTheDocument();
    fireEvent.change(form.getByLabelText("Item name"), { target: { value: "Seal kit" } });
    fireEvent.change(form.getByLabelText("Quantity"), { target: { value: "2.5" } });
    fireEvent.change(form.getByLabelText("Unit cost ($)"), { target: { value: "2.40" } });
    fireEvent.change(form.getByLabelText("Notes"), { target: { value: "Corrected" } });
    fireEvent.click(form.getByRole("button", { name: "Save changes" }));

    expect(await screen.findByRole("link", { name: "Seal kit" })).toHaveAttribute("href", "/company/purchased-items/detail/existing");
    expect(purchases).toHaveLength(1);
    expect(purchases[0]).toMatchObject({
        receiptId: "receipt", name: "Seal kit", quantityString: "2.5", quantity: 2.5, price: 240, priceCents: 240,
        lineAmountCents: 600, totalAfterTax: 690, notes: "Corrected",
    });
    expect(receipt).toMatchObject({ purchasedItemIds: ["existing"], numberOfItems: 1, cost: 1000, costAfterTax: 1150 });
});

test("description-only edits preserve the imported amount and a stale edit cannot replace a newer one", async () => {
    purchases[0].lineAmountCents = 900;
    openReceipt();
    const form = within(await openEditLine());
    purchases[0].notes = "Edited in another tab";
    fireEvent.change(form.getByLabelText("Item name"), { target: { value: "Seal kit" } });
    fireEvent.click(form.getByRole("button", { name: "Save changes" }));
    expect(await form.findByRole("alert")).toHaveTextContent("changed while you were editing");
    expect(purchases[0]).toMatchObject({ name: "Seal", notes: "Edited in another tab", lineAmountCents: 900 });
    purchases[0].notes = "";
    fireEvent.click(form.getByRole("button", { name: "Save changes" }));
    await screen.findByRole("link", { name: "Seal kit" });
    expect(purchases[0].lineAmountCents).toBe(900);
});

test("deleting the last line removes only its purchase and detaches it from the receipt", async () => {
    openReceipt(["100", "104", "106"]);
    fireEvent.click(await screen.findByRole("button", { name: "Delete Seal" }));
    await screen.findByText("No purchased items found for this receipt.");

    expect(appConfirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("delete its purchased item") }));
    expect(purchases).toHaveLength(0);
    expect(receipt).toMatchObject({ purchasedItemIds: [], numberOfItems: 0, cost: 1000, tax: 150, costAfterTax: 1150 });
});

test("a stale receipt cannot reattach a line that another tab deleted", async () => {
    openReceipt();
    const form = within(await openLineItemForm());
    purchases = [];
    receipt.purchasedItemIds = [];
    receipt.numberOfItems = 0;
    fireEvent.change(form.getByLabelText("Item name"), { target: { value: "Shipping" } });
    fireEvent.change(form.getByLabelText("Unit cost ($)"), { target: { value: "10" } });
    fireEvent.click(form.getByRole("button", { name: "Add line item" }));
    await screen.findByRole("link", { name: "Shipping" });

    expect(receipt.purchasedItemIds).toEqual([purchases[0].id]);
    expect(receipt.numberOfItems).toBe(1);
});

test("a reverse shopping link added before confirmation protects a legacy purchase from deletion", async () => {
    openReceipt(["100", "104", "106"]);
    const remove = await screen.findByRole("button", { name: "Delete Seal" });
    appConfirm.mockImplementation(async () => {
        shoppingLinks = [{ id: "shopping", purchasedItemId: "existing" }];
        return true;
    });
    fireEvent.click(remove);

    await waitFor(() => expect(appAlert).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("linked to") })));
    expect(purchases).toHaveLength(1);
    expect(receipt.purchasedItemIds).toEqual(["existing"]);
});

test("invoiced lines are protected even when a user can edit and delete purchases", async () => {
    purchases[0].invoiceId = "invoice";
    openReceipt(["100", "104", "106"]);
    expect(await screen.findByRole("button", { name: "Edit Seal" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Delete Seal" })).toBeDisabled();
    expect(screen.getByText("This line is linked to billing.")).toBeInTheDocument();
});
