import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { Context } from "../../../context/AuthContext";
import EmailReceiptReview from "./EmailReceiptReview";
import { emailReceiptRequest } from "./emailReceiptApi";

jest.mock("../../../context/AuthContext", () => ({ Context: require("react").createContext() }));
jest.mock("../../../hooks/useCompanyPermissions", () => () => ({ can: () => true, permissionsReady: true }));
jest.mock("../../../utils/config", () => ({ db: {}, functions: {} }));
jest.mock("react-hot-toast", () => ({ success: jest.fn() }));
jest.mock("./emailReceiptApi", () => ({ ...jest.requireActual("./emailReceiptApi"), emailReceiptRequest: jest.fn() }));
jest.mock("firebase/firestore", () => ({
  collection: (_, ...path) => path.join("/"),
  onSnapshot: (ref, next) => {
    const rows = ref.endsWith("/dataBase") ? [
      { id: "alpha-union", sku: "PVC-UNION-14", name: "Pool union", rate: 325, vendorId: "alpha", UOM: "Unit" },
      { id: "other-union", sku: "PVC-UNION-14", name: "Different vendor union", rate: 700, vendorId: "other" },
    ] : [];
    next({ docs: rows.map(({ id, ...data }) => ({ id, data: () => data })) });
    return () => {};
  },
}));
jest.mock("../databaseItems/CreateVendorItemModal", () => ({ initialItem, onCreated }) => (
  <button type="button" onClick={() => onCreated({
    id: "new-item", name: "New catalog brush", sku: "BRUSH-1", rate: 1000, vendorId: initialItem.vendor.id,
  })}>Save new catalog item for {initialItem.vendor.name}</button>
));

const detail = {
  number: "INV100", date: "2026-12-16", subtotal: "8.00", tax: "1.00", total: "9.00", vendorId: "alpha",
  vendors: [{ id: "alpha", name: "Alpha Water" }, { id: "other", name: "Other Vendor" }],
  technician: { id: "", suggestions: [] }, users: [], attachments: [],
  subject: "Alpha Water invoice INV100", from: "Alpha Water", body: "Invoice # INV100\nPool union · two units",
  reasons: [], maySave: true, mayManageAliases: true,
  lines: [{ sku: "", name: "Original invoice description", quantity: "2", price: "4.00", amount: "8.00" }],
};

function openDraft(saveResult = { receiptId: "saved-receipt" }) {
  emailReceiptRequest.mockImplementation(async (_, action) => ({
    detail,
    save: saveResult,
    list: { drafts: [], cursor: "" },
  }[action]));
  return render(
    <MemoryRouter initialEntries={["/company/receipts/review/draft-1"]}
      future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Context.Provider value={{ recentlySelectedCompany: "pool-co", emailWorkflowFlags: { alphaReceipts: true } }}>
        <Routes>
          <Route path="/company/receipts/review/:draftId?" element={<EmailReceiptReview />} />
          <Route path="/company/receipts/detail/:id" element={<p>Saved receipt details</p>} />
        </Routes>
      </Context.Provider>
    </MemoryRouter>,
  );
}

beforeEach(() => emailReceiptRequest.mockClear());

test("searches the invoice vendor's SKU, adds a catalog item, and returns to the review queue", async () => {
  openDraft();
  const search = await screen.findByRole("combobox", { name: "Search vendor items for line 1" });
  const fields = screen.getByRole("group", { name: "Receipt Fields" });
  const source = screen.getByRole("region", { name: "Source email" });
  const table = screen.getByRole("table", { name: "Emailed receipt line items" });
  expect(fields.compareDocumentPosition(source) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(source.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(source.querySelector("pre").textContent).toBe(detail.body);
  fireEvent.change(search, { target: { value: "UNION-14" } });
  fireEvent.click(await screen.findByRole("option", { name: /PVC-UNION-14.*Pool union/ }));
  expect(screen.queryByText("Different vendor union")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Description for line 1")).toHaveValue("Original invoice description");
  fireEvent.change(screen.getByLabelText("Quantity for line 1"), { target: { value: "3" } });
  expect(screen.getByLabelText("Line amount for line 1")).toHaveValue("12.00");

  fireEvent.click(screen.getByRole("button", { name: "Add Line Item" }));
  fireEvent.click(screen.getByRole("button", { name: "Create vendor item" }));
  fireEvent.click(screen.getByRole("button", { name: "Save new catalog item for Alpha Water" }));
  expect(screen.getByLabelText("SKU for line 2")).toHaveValue("BRUSH-1");
  expect(screen.getByLabelText("Line amount for line 2")).toHaveValue("10.00");
  fireEvent.click(screen.getByRole("button", { name: "Recalculate totals from lines" }));
  expect(screen.getByLabelText("Total")).toHaveValue("23.00");
  fireEvent.click(screen.getByRole("button", { name: "Save Receipt" }));

  await screen.findByText("No emailed receipts to review.");
  expect(emailReceiptRequest).toHaveBeenCalledWith("pool-co", "save", expect.objectContaining({
    id: "draft-1", vendorId: "alpha", draft: expect.objectContaining({
      lines: [
        expect.objectContaining({ vendorItemId: "alpha-union", price: "4.00", amount: "12.00" }),
        expect.objectContaining({ vendorItemId: "new-item", name: "New catalog brush", price: "10.00" }),
      ],
    }),
  }));
  expect(screen.queryByText("Saved receipt details")).not.toBeInTheDocument();
});

test("an already-saved invoice also returns to receipt reconciliation", async () => {
  openDraft({ receiptId: "previous-receipt", duplicate: true });
  fireEvent.click(await screen.findByRole("button", { name: "Save Receipt" }));
  await waitFor(() => expect(screen.getByText("No emailed receipts to review.")).toBeInTheDocument());
});
