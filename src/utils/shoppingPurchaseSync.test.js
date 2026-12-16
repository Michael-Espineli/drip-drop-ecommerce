import { runTransaction } from "firebase/firestore";
import { syncLinkedShoppingPurchase } from "./shoppingPurchaseSync";

jest.mock("firebase/firestore", () => ({
  doc: (_, ...parts) => parts.join("/"),
  runTransaction: jest.fn(),
  Timestamp: { now: () => "current-time" },
}));

const shoppingPath = "companies/company/shoppingList/shopping";
const purchasePath = "companies/company/purchasedItems/purchase";
const connect = () => syncLinkedShoppingPurchase({
  db: {}, companyId: "company", shoppingItemId: "shopping", purchasedItemId: "purchase",
  shoppingItemData: { status: "Purchased", invoiceStatus: "draft", invoiced: false },
  purchasedItemData: { name: "Filter basket" },
});

function storedRecords(shopping, purchase) {
  const records = { [shoppingPath]: shopping, [purchasePath]: purchase };
  const update = jest.fn();
  runTransaction.mockImplementation((_, callback) => callback({
    get: async (path) => ({ exists: () => Boolean(records[path]), data: () => records[path] }),
    update,
  }));
  return update;
}

test.each([
  ["draft", false, "Invoice Draft"],
  ["open", true, "Invoiced"],
])("matching reads the current %s invoice and updates both sides in one transaction", async (invoiceStatus, invoiced, status) => {
  const update = storedRecords({
    status: "Purchased", customerId: "customer", partApprovalRequestId: "approval",
    salesInvoiceId: "part-invoice", invoiceType: "salesInvoice", invoiceStatus, invoiced,
  }, { name: "Filter basket" });

  await connect();
  expect(update).toHaveBeenCalledWith(purchasePath, expect.objectContaining({
    shoppingListItemId: "shopping", salesInvoiceId: "part-invoice", invoiceStatus, status, invoiced,
  }));
  expect(update).toHaveBeenCalledWith(shoppingPath, expect.objectContaining({
    purchasedItem: "purchase", salesInvoiceId: "part-invoice", status: "Purchased", invoiced,
  }));
});

test("matching a purchase billed on another invoice leaves both records untouched", async () => {
  const update = storedRecords({ salesInvoiceId: "part-invoice", invoiceStatus: "open", invoiced: true }, {
    salesInvoiceId: "other-invoice", invoiced: true,
  });
  await expect(connect()).rejects.toThrow("Review the purchase and invoice");
  expect(update).not.toHaveBeenCalled();
});
