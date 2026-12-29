import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { Context } from "../../../context/AuthContext";
import EmailReceiptReview from "./EmailReceiptReview";
import ReceiptReconciliationSettings from "./ReceiptReconciliationSettings";
import { emailReceiptRequest } from "./emailReceiptApi";

jest.mock("../../../context/AuthContext", () => ({ Context: require("react").createContext() }));
jest.mock("../../../context/PurchaseActionCounts", () => ({ usePurchaseActionCounts: () => ({ refreshReceiptReviewCount: mockRefreshCount }) }));
jest.mock("../../../hooks/useCompanyPermissions", () => () => ({ can: () => true, permissionsReady: true }));
jest.mock("../../../utils/config", () => ({ db: {}, functions: {} }));
jest.mock("react-hot-toast", () => ({ success: jest.fn() }));
jest.mock("./emailReceiptApi", () => ({ ...jest.requireActual("./emailReceiptApi"), emailReceiptRequest: jest.fn() }));
jest.mock("firebase/firestore", () => ({
  collection: (_, ...path) => path.join("/"),
  onSnapshot: (ref, next) => {
    const rows = ref.endsWith("/dataBase") ? [
      { id: "alpha-union", sku: "PVC-UNION-14", name: "Pool union", rate: 325, vendorId: "alpha", UOM: "Gallon", lotNumber: "CAT-25" },
      { id: "other-union", sku: "PVC-UNION-14", name: "Different vendor union", rate: 700, vendorId: "other" },
    ] : [];
    next({ docs: rows.map(({ id, ...data }) => ({ id, data: () => data })) });
    return () => {};
  },
}));
jest.mock("./AlphaReceiptVendorItemModal", () => ({ vendor, onCreated }) => (
  <button type="button" onClick={() => onCreated({
    id: "new-item", name: "New catalog brush", sku: "BRUSH-1", rate: 1000, vendorId: vendor.id,
  })}>Save new catalog item for {vendor.name}</button>
));

const mockRefreshCount = jest.fn();
const detail = {
  number: "INV100", date: "2026-12-16", subtotal: "8.00", tax: "1.00", total: "9.00", vendorId: "alpha",
  vendors: [{ id: "alpha", name: "Alpha Water" }, { id: "other", name: "Other Vendor" }],
  technician: { id: "", suggestions: [] }, users: [], attachments: [],
  subject: "Alpha Water invoice INV100", from: "Alpha Water", body: "Invoice # INV100\nPool union · two units",
  reasons: [], maySave: true, mayManageAliases: true, mayIgnore: true,
  lines: [{ sku: "", name: "Original invoice description", quantity: "2", price: "4.00", amount: "8.00" }],
};

function openDraft(saveResult = { receiptId: "saved-receipt" }) {
  emailReceiptRequest.mockImplementation(async (_, action) => ({
    detail,
    save: saveResult,
    list: { drafts: [], cursor: "" },
  }[action]));
  return openReview("/company/receipts/review/draft-1");
}

function openReview(path = "/company/receipts/review", alphaReceipts = true) {
  return render(
    <MemoryRouter initialEntries={[path]}
      future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Context.Provider value={{ recentlySelectedCompany: "pool-co", emailWorkflowFlags: { alphaReceipts } }}>
        <Routes>
          <Route path="/company/receipts/review/:draftId?" element={<EmailReceiptReview />} />
          <Route path="/company/receipts/review/ignored" element={<EmailReceiptReview ignored />} />
          <Route path="/company/settings/receipt-reconciliation" element={<ReceiptReconciliationSettings />} />
          <Route path="/company/receipts/detail/:id" element={<p>Saved receipt details</p>} />
        </Routes>
      </Context.Provider>
    </MemoryRouter>,
  );
}

beforeEach(() => jest.clearAllMocks());

test("opens reconciliation settings, keeps the aliases link, and saves the company's automatic mode", async () => {
  emailReceiptRequest.mockImplementation(async (_, action, input) => ({
    list: { drafts: [], cursor: "" },
    getReconciliationSettings: { mode: "reviewAll" },
    setReconciliationSettings: { mode: input?.mode },
  }[action]));
  openReview();
  await screen.findByText("No emailed receipts to review.");
  fireEvent.click(screen.getByRole("link", { name: "Receipt Reconciliation Settings" }));
  expect(await screen.findByRole("radio", { name: /Require verification/ })).toBeChecked();
  expect(screen.getByRole("link", { name: "Manage Technician Aliases" }))
    .toHaveAttribute("href", "/company/receipts/review/technician-aliases");
  const save = screen.getByRole("button", { name: "Save settings" });
  expect(save).toBeDisabled();
  const automatic = screen.getByRole("radio", { name: /Automatically save/ });
  fireEvent.click(automatic);
  fireEvent.click(save);
  await screen.findByText("Receipt reconciliation settings saved.");
  expect(emailReceiptRequest).toHaveBeenCalledWith("pool-co", "setReconciliationSettings", { mode: "autoSave" });
  expect(automatic).toBeChecked();
  expect(save).toBeDisabled();
});

test("blocks the direct reconciliation settings route while Email Alpha Receipts is off", () => {
  openReview("/company/settings/receipt-reconciliation", false);
  expect(screen.getByText(/Receipt Reconciliation Settings are unavailable/)).toBeInTheDocument();
  expect(emailReceiptRequest).not.toHaveBeenCalled();
});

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
  expect(screen.getByLabelText("Name for line 1")).toHaveValue("Pool union");
  fireEvent.change(screen.getByLabelText("Name for line 1"), { target: { value: "Pool union (corrected)" } });
  expect(screen.getByLabelText("Unit for line 1")).toHaveValue("gal");
  expect(screen.getByLabelText("Lot / serial for line 1")).toHaveValue("CAT-25");
  expect(screen.getByLabelText("Unit price for line 1")).toHaveValue("3.25");
  for (const label of ["Unit", "Lot / serial", "Unit price", "Line amount"]) {
    expect(screen.getByLabelText(`${label} for line 1`)).toHaveAttribute("readonly");
  }
  expect(screen.getByText(/Vendor cost \$3.25 · Invoice cost \$4.00/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Quantity for line 1"), { target: { value: "3" } });
  expect(screen.getByLabelText("Line amount for line 1")).toHaveValue("9.75");

  fireEvent.click(screen.getByRole("button", { name: "Add Line Item" }));
  fireEvent.click(screen.getByRole("button", { name: "Create vendor item" }));
  fireEvent.click(screen.getByRole("button", { name: "Save new catalog item for Alpha Water" }));
  expect(screen.getByLabelText("SKU for line 2")).toHaveValue("BRUSH-1");
  expect(screen.getByLabelText("Line amount for line 2")).toHaveValue("10.00");
  fireEvent.click(screen.getByRole("button", { name: "Recalculate totals from lines" }));
  expect(screen.getByLabelText("Total")).toHaveValue("20.75");
  fireEvent.click(screen.getByRole("button", { name: "Save Receipt" }));

  await screen.findByText("No emailed receipts to review.");
  expect(emailReceiptRequest).toHaveBeenCalledWith("pool-co", "save", expect.objectContaining({
    id: "draft-1", vendorId: "alpha", draft: expect.objectContaining({
      lines: [
        expect.objectContaining({ vendorItemId: "alpha-union", price: "3.25", amount: "9.75",
          name: "Pool union (corrected)", description: "Original invoice description" }),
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

test("explains a totals mismatch after removing a line and saves after recalculating", async () => {
  emailReceiptRequest.mockImplementation(async (_, action) => ({
    detail: { ...detail, lines: [...detail.lines, { name: "Extra part", quantity: "1", price: "2.00", amount: "2.00" }], subtotal: "10.00", total: "11.00" },
    save: { receiptId: "saved-receipt" },
    list: { drafts: [], cursor: "" },
  }[action]));
  openReview("/company/receipts/review/draft-1");
  const save = await screen.findByRole("button", { name: "Save Receipt" });
  fireEvent.click(screen.getByRole("button", { name: "Remove line 2" }));
  expect(save).toBeDisabled();
  expect(screen.getByText(/The line amounts and document totals differ/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Recalculate totals from lines" }));
  expect(save).toBeEnabled();
  fireEvent.click(save);
  await screen.findByText("No emailed receipts to review.");
  expect(emailReceiptRequest).toHaveBeenCalledWith("pool-co", "save", expect.objectContaining({ draft: expect.objectContaining({ subtotal: "8.00", total: "9.00" }) }));
});

test("shows a save rejection beside the receipt controls", async () => {
  emailReceiptRequest.mockImplementation(async (_, action) => {
    if (action === "save") throw Object.assign(new Error("The return quantity exceeds the quantity remaining on the original purchase."), { code: "functions/failed-precondition" });
    return detail;
  });
  openReview("/company/receipts/review/draft-1");
  fireEvent.click(await screen.findByRole("button", { name: "Save Receipt" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("The return quantity exceeds the quantity remaining on the original purchase.");
  expect(screen.getByRole("button", { name: "Save Receipt" })).toBeEnabled();
});

test("restores an ignored return or saves the remaining lines without creating that return", async () => {
  emailReceiptRequest.mockImplementation(async (_, action) => ({
    detail: { ...detail, creditReview: true, mayReturn: true, subtotal: "6.00", total: "7.00",
      lines: [...detail.lines, { name: "Returned part", sku: "PART-1", quantity: "-1", price: "2.00", amount: "-2.00" }] },
    save: { receiptId: "saved-receipt" }, list: { drafts: [], cursor: "" }, returnCandidates: { candidates: [] },
  }[action]));
  openReview("/company/receipts/review/draft-1");
  const save = await screen.findByRole("button", { name: "Save Receipt" });
  expect(screen.getByText("Select the original purchase for return line 2.")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Ignore line 2" }));
  expect(screen.getByLabelText("Name for line 2")).toBeDisabled();
  expect(screen.queryByText("Select the original purchase for return line 2.")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Restore line 2" }));
  expect(screen.getByLabelText("Name for line 2")).toBeEnabled();
  expect(save).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Ignore line 2" }));
  fireEvent.click(screen.getByRole("button", { name: "Recalculate totals from lines" }));
  expect(save).toBeEnabled();
  fireEvent.click(save);
  await screen.findByText("No emailed receipts to review.");
  expect(emailReceiptRequest).toHaveBeenCalledWith("pool-co", "save", expect.objectContaining({ draft: expect.objectContaining({
    total: "9.00", lines: [expect.objectContaining({ sourceLineIndex: 0 })],
    ignoredLines: [expect.objectContaining({ sourceLineIndex: 1, sku: "PART-1" })],
  }) }));
});

test("links a credit memo line to the original purchase and submits only the returned quantity", async () => {
  emailReceiptRequest.mockImplementation(async (_, action) => ({
    detail: { ...detail, number: "CM5768", creditReview: true, creditDocument: true, mayReturn: true,
      subtotal: "29.20", tax: "2.48", total: "31.68", lines: [
        { sku: "UNION-200", name: "Union", quantity: "2", price: "14.60", amount: "29.20" },
      ] },
    returnCandidates: { candidates: [{
      id: "original", sku: "UNION-200", invoice: "INV123", name: "Union", quantity: 5,
      date: "2026-12-15", technician: "Sample Tech",
    }] },
    save: { receiptId: "credit-receipt" },
    list: { drafts: [], cursor: "" },
  }[action]));
  openReview("/company/receipts/review/draft-1");
  const save = await screen.findByRole("button", { name: "Save Credit Memo" });
  expect(save).toBeDisabled();
  expect(screen.getByText("Select the original purchase for return line 1.")).toBeInTheDocument();
  expect(screen.getByLabelText("Quantity for line 1")).toHaveValue("2");
  expect(screen.queryByRole("combobox", { name: "Search vendor items for line 1" })).not.toBeInTheDocument();
  await screen.findByRole("option", { name: /INV123.*5 available/ });
  const invoicePicker = screen.getByRole("combobox", { name: "Original invoice for line 1" });
  const invoiceLabel = "INV123 · 2026-12-15 · Sample Tech";
  fireEvent.keyDown(invoicePicker, { key: "ArrowDown" });
  expect(await screen.findByRole("option", { name: invoiceLabel })).toBeInTheDocument();
  fireEvent.change(invoicePicker, { target: { value: "INV12" } });
  await waitFor(() => expect(emailReceiptRequest).toHaveBeenCalledWith("pool-co", "returnCandidates", expect.objectContaining({ invoicePrefix: "INV12" })));
  fireEvent.click(await screen.findByRole("option", { name: invoiceLabel }));
  expect(screen.getByText(invoiceLabel)).toBeInTheDocument();
  await waitFor(() => expect(emailReceiptRequest).toHaveBeenCalledWith("pool-co", "returnCandidates", expect.objectContaining({ invoice: "INV123" })));
  await screen.findByRole("option", { name: /INV123.*5 available/ });
  fireEvent.change(screen.getByRole("combobox", { name: "Original purchase for line 1" }), { target: { value: "original" } });
  fireEvent.click(save);
  await screen.findByText("No emailed receipts to review.");
  expect(emailReceiptRequest).toHaveBeenCalledWith("pool-co", "save", expect.objectContaining({ draft: expect.objectContaining({
    creditDocument: true, total: "-31.68", lines: [expect.objectContaining({ returnPurchaseId: "original", quantity: "-2", amount: "-29.20" })],
  }) }));
});

test("ignores a receipt from reconciliation, opens its source, and restores it", async () => {
  let ignored = false;
  emailReceiptRequest.mockImplementation(async (_, action, payload) => {
    if (action === "ignore" || action === "restore") {
      ignored = action === "ignore";
      return { ignored };
    }
    if (action === "detail") return { ...detail, status: ignored ? "ignored" : "pending", maySave: !ignored };
    return { drafts: Boolean(payload.ignored) === ignored ? [{ ...detail, id: "draft-1", technician: "" }] : [], cursor: "" };
  });
  openReview();
  fireEvent.click(await screen.findByRole("button", { name: "Ignore receipt INV100" }));
  await screen.findByText("No emailed receipts to review.");
  expect(mockRefreshCount).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("link", { name: "Ignored Receipts" }));
  fireEvent.click(await screen.findByRole("link", { name: "INV100" }));
  expect(await screen.findByText(/Pool union · two units/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Save Receipt" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Restore to Review" }));
  await screen.findByText("No ignored receipts.");
  expect(mockRefreshCount).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole("link", { name: "Receipt Reconciliation" }));
  expect(await screen.findByRole("link", { name: "INV100" })).toBeInTheDocument();
});
