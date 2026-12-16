import React from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { getDocs, writeBatch } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { Context } from "../../../context/AuthContext";
import AlphaWaterReceiptImport from "./AlphaWaterReceiptImport";
import CreateNewPurchase from "./CreateNewPurchase";
import HeritageReceiptImport from "./HeritageReceiptImport";

jest.mock("../../../context/AuthContext", () => ({ Context: require("react").createContext({}) }));
jest.mock("../../../utils/config", () => ({ db: {}, storage: {} }));
jest.mock("../../../utils/vendors", () => ({
  fetchCompanyVendors: async () => [{ id: "vendor", name: "Supply Store", label: "Supply Store" }],
}));
jest.mock("pdfjs-dist/webpack", () => ({}));
jest.mock("react-hot-toast", () => ({ success: jest.fn(), error: jest.fn() }));
jest.mock("firebase/firestore", () => ({
  arrayUnion: (...values) => values,
  collection: (_, ...parts) => parts.join("/"),
  doc: (_, ...parts) => parts.join("/"),
  getDocs: jest.fn(),
  orderBy: jest.fn(),
  query: (path) => path,
  writeBatch: jest.fn(),
}));
jest.mock("firebase/functions", () => ({ httpsCallable: jest.fn() }));
jest.mock("react-select", () => ({ value, options, onChange, placeholder }) => (
  <select
    aria-label={placeholder}
    value={value?.value || value?.id || ""}
    onChange={(event) => onChange(options.find((option) => (option.value || option.id) === event.target.value) || null)}
  >
    <option value="">Choose</option>
    {options.map((option) => <option key={option.value || option.id} value={option.value || option.id}>{option.label || option.name}</option>)}
  </select>
));

const productPath = "/settings/genericItems/genericItems/";
const unavailable = {
  active: false,
  availableForJobs: false,
  availableForJob: false,
  jobProductAvailable: false,
  availableForPartApproval: false,
  partApprovalAvailable: false,
  availableForCustomerSale: false,
  availableForPartPurchase: false,
  partPurchaseAvailable: false,
};
let batch;

beforeEach(() => {
  jest.clearAllMocks();
  batch = { set: jest.fn(), update: jest.fn(), commit: jest.fn().mockResolvedValue(undefined) };
  writeBatch.mockReturnValue(batch);
  getDocs.mockImplementation(async (path) => ({
    docs: path.endsWith("/genericItems/genericItems") ? [{
      id: "existing", data: () => ({ id: "existing", commonName: "Existing seal", ...unavailable }),
    }] : [],
  }));
});

const open = (Screen) => render(
  <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <Context.Provider value={{ recentlySelectedCompany: "com_b0a2fcda-6eb8-4024-8703-23aa6c53f78e" }}>
      <Screen />
    </Context.Provider>
  </MemoryRouter>
);

const disableAvailability = (form) => {
  const checkboxes = within(form).getAllByRole("checkbox");
  expect(checkboxes.map((input) => input.getAttribute("aria-label"))).toEqual([
    "Active", "Jobs", "Part Approval Sales", "Part Purchase",
  ]);
  for (const checkbox of checkboxes) {
    expect(checkbox).toBeChecked();
    fireEvent.click(checkbox);
  }
};

const savedProduct = () => batch.set.mock.calls.find(([path]) => path.includes(productPath))?.[1];

test("manual receipt vendor item creation saves the selected product availability", async () => {
  open(CreateNewPurchase);
  fireEvent.click(await screen.findByRole("button", { name: "Create Item", exact: true }));
  fireEvent.change(screen.getByLabelText("Vendor Item Name"), { target: { value: "New seal" } });
  disableAvailability(screen.getByRole("group", { name: "Availability" }));
  fireEvent.click(screen.getByRole("button", { name: "Create Vendor Item", exact: true }));
  await waitFor(() => expect(batch.commit).toHaveBeenCalledTimes(1));
  expect(savedProduct()).toMatchObject({ name: "New seal", ...unavailable });
});

test.each([
  ["Alpha Water", AlphaWaterReceiptImport],
  ["Heritage", HeritageReceiptImport],
])("%s receipt lines persist availability in the receipt batch", async (_, Importer) => {
  open(Importer);
  await waitFor(() => expect(screen.getByLabelText("Vendor")).toHaveValue("vendor"));
  fireEvent.change(screen.getByLabelText("Invoice #"), { target: { value: "123" } });
  fireEvent.click(screen.getByRole("button", { name: "Add Line Item" }));
  fireEvent.click(screen.getByText("Product Availability"));
  disableAvailability(screen.getByRole("group", { name: "Availability" }));
  fireEvent.click(screen.getByRole("button", { name: "Save Confirmed Receipt" }));
  fireEvent.click(screen.getByRole("button", { name: "Create Receipt", exact: true }));
  await waitFor(() => expect(batch.commit).toHaveBeenCalledTimes(1));
  expect(savedProduct()).toMatchObject(unavailable);
  expect(batch.set).toHaveBeenCalledWith(expect.stringContaining("/receipts/"), expect.objectContaining({ invoiceNum: "123" }));
});

test("Alpha Water's inline creator carries over line settings and saves them on the new product", async () => {
  open(AlphaWaterReceiptImport);
  await waitFor(() => expect(screen.getByLabelText("Vendor")).toHaveValue("vendor"));
  fireEvent.click(screen.getByRole("button", { name: "Add Line Item" }));
  fireEvent.click(screen.getByText("Product Availability"));
  disableAvailability(screen.getByRole("group", { name: "Availability" }));
  fireEvent.click(screen.getByRole("button", { name: "Create Vendor Item" }));
  const dialog = within(screen.getByRole("dialog", { name: "Create Vendor Item" }));
  const jobs = dialog.getByRole("checkbox", { name: "Jobs" });
  fireEvent.change(dialog.getByLabelText("Cost"), { target: { value: "2.75" } });
  fireEvent.change(dialog.getByLabelText("Vendor Sell Price"), { target: { value: "4.00" } });
  expect(dialog.getByRole("checkbox", { name: "Billable" })).not.toBeChecked();
  fireEvent.click(dialog.getByLabelText("Use vendor sell price for the product"));
  fireEvent.change(dialog.getByLabelText("Product Sell Price"), { target: { value: "5.25" } });
  expect(dialog.getByRole("checkbox", { name: "Billable" })).not.toBeChecked();
  expect(jobs).not.toBeChecked();
  fireEvent.click(jobs);
  fireEvent.click(dialog.getByRole("button", { name: "Create Vendor Item" }));
  await waitFor(() => expect(batch.commit).toHaveBeenCalledTimes(1));
  expect(savedProduct()).toMatchObject({
    ...unavailable, availableForJobs: true, availableForJob: true, jobProductAvailable: true, sellPrice: 525,
  });
  expect(batch.set).toHaveBeenCalledWith(expect.stringContaining("/dataBase/dataBase/"),
    expect.objectContaining({ rate: 275, billingRate: 400, billable: false }));
  await waitFor(() => expect(screen.getByLabelText("Unit price for line 1")).toHaveValue("2.75"));
  expect(screen.getByLabelText("Line amount for line 1")).toHaveAttribute("readonly");
});

test("connecting to an existing product from Alpha Water preserves its availability", async () => {
  open(AlphaWaterReceiptImport);
  await waitFor(() => expect(screen.getByLabelText("Vendor")).toHaveValue("vendor"));
  fireEvent.click(screen.getByRole("button", { name: "Add Line Item" }));
  fireEvent.click(screen.getByRole("button", { name: "Create Vendor Item" }));
  const dialog = within(screen.getByRole("dialog", { name: "Create Vendor Item" }));
  fireEvent.change(dialog.getByLabelText("Connect to an existing product"), { target: { value: "existing" } });
  expect(dialog.queryByRole("group", { name: "Availability" })).not.toBeInTheDocument();
  fireEvent.click(dialog.getByRole("button", { name: "Create Vendor Item" }));
  await waitFor(() => expect(batch.commit).toHaveBeenCalledTimes(1));
  expect(savedProduct()).toBeUndefined();
  const connection = batch.update.mock.calls.find(([path]) => path.endsWith(`${productPath}existing`))?.[1];
  expect(connection).toBeDefined();
  for (const key of Object.keys(unavailable)) expect(connection).not.toHaveProperty(key);
});

const pasteAlphaText = (text) => {
  fireEvent.change(screen.getByRole("textbox", { name: "Source text" }), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Parse Invoice Text" }));
};

test("the Alpha importer shows readable email text beside its line item table", async () => {
  open(AlphaWaterReceiptImport);
  await waitFor(() => expect(screen.getByLabelText("Vendor")).toHaveValue("vendor"));
  pasteAlphaText([
    "MIME-Version: 1.0", "Content-Type: text/html", "",
    "<html><head><style>.invoice-highlight { color: red; }</style></head>",
    "<body><p>Invoice # INV100</p><p>Date: 12/16/2026</p>",
    "<p>Pool union &amp; adapter</p><p>Total $8.00</p></body></html>",
  ].join("\n"));
  await waitFor(() => expect(screen.getByLabelText("Invoice #")).toHaveValue("INV100"));
  const source = screen.getByRole("textbox", { name: "Source text" });
  expect(source.value).toContain("Pool union & adapter");
  expect(source.value).not.toMatch(/invoice-highlight|MIME-Version|<html>/);
  expect(source.compareDocumentPosition(screen.getByRole("table", { name: "Imported receipt line items" })) & Node.DOCUMENT_POSITION_FOLLOWING)
    .toBeTruthy();
});

test("a pasted Alpha invoice can remember a corrected technician after saving the receipt", async () => {
  getDocs.mockImplementation(async (path) => ({
    docs: path.endsWith("/companyUsers") ? [{ id: "gabe", data: () => ({ userId: "gabe", userName: "Gabe Martin" }) }] : [],
  }));
  const request = jest.fn(async ({ action }) => ({ data: action === "manualTechnicianMatch"
    ? { technician: { id: "", suggestions: [{ id: "gabe", name: "Gabe Martin" }], reason: "" }, mayManageAliases: true }
    : { saved: true } }));
  httpsCallable.mockReturnValue(request);
  open(AlphaWaterReceiptImport);
  await waitFor(() => expect(screen.getByLabelText("Vendor")).toHaveValue("vendor"));
  pasteAlphaText([
    "Invoice # INV123", "Date: 12/15/2026", "Customer Account # Sales Rep PO # Terms Due Date",
    "22813 La Mesa M Branch GBAE Due on receipt 12/15/2026", "Item Description Quantity UOM Lot/Serial Unit Price Amount Tax",
    "1 BLEACH Bleach 1 gal $4.96 $4.96 Yes", "Subtotal $4.96", "Tax Total $0.42", "Total $5.38",
  ].join("\n"));
  fireEvent.click(await screen.findByRole("button", { name: "Gabe Martin" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Remember this spelling for future Alpha receipts" }));
  fireEvent.click(screen.getByRole("button", { name: "Save Confirmed Receipt" }));
  fireEvent.click(screen.getByRole("button", { name: "Create Receipt", exact: true }));
  await waitFor(() => expect(request).toHaveBeenCalledWith(expect.objectContaining({
    action: "rememberManualTechnician", receiptId: expect.stringMatching(/^com_rec_/),
  })));
  expect(request).toHaveBeenCalledWith(expect.objectContaining({ action: "manualTechnicianMatch", spelling: "GBAE" }));
  expect(batch.set).toHaveBeenCalledWith(expect.stringContaining("/receipts/"), expect.objectContaining({
    techId: "gabe", alphaTechnicianSpelling: "GBAE",
  }));
  expect(batch.commit.mock.invocationCallOrder[0]).toBeLessThan(request.mock.invocationCallOrder[1]);
});

test("the custom Alpha importer keeps signed credit amounts out of ordinary purchase saves", async () => {
  open(AlphaWaterReceiptImport);
  await waitFor(() => expect(screen.getByLabelText("Vendor")).toHaveValue("vendor"));
  pasteAlphaText([
    "Credit Memo #CM101", "Date: 12/15/2026", "Item Description Quantity UOM Lot/Serial Unit Price Amount Tax",
    "1 BLEACH Bleach -1 gal $4.96 ($4.96) Yes", "Subtotal ($4.96)", "Tax Total $-0.42", "Total -$5.38",
  ].join("\n"));
  expect(await screen.findByText("Needs Credit Review")).toBeInTheDocument();
  expect(screen.getByLabelText("Invoice #")).toHaveValue("CM101");
  expect(screen.getByLabelText("Total")).toHaveValue("-5.38");
  expect(screen.getByRole("button", { name: "Save Confirmed Receipt" })).toBeDisabled();
  expect(batch.commit).not.toHaveBeenCalled();
});
