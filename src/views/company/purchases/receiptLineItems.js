import { purchaseInvoiceId } from "../../../utils/purchaseBillingStatus";
import { purchaseResolution } from "../../../utils/purchaseReconciliation";
import { normalizeShoppingListStatus } from "../../../utils/shoppingListStatus";

const invoiceStatuses = new Set([
    "draft", "open", "overdue", "partiallypaid", "paid", "uncollectible", "partiallyrefunded", "refunded", "issued", "invoiced", "external", "void", "voided",
]);

export function receiptLineSubtotalCents(price, quantity) {
    const extendedPrice = price * quantity;
    return Math.sign(extendedPrice) * Math.round(Math.abs(extendedPrice));
}

export function receiptLineValues(purchase) {
    const priceCents = Number(purchase.price ?? purchase.priceCents ?? purchase.unitCostCents ?? 0);
    const quantityString = String(purchase.quantityString || (purchase.quantity ?? ""));
    return {
        name: purchase.name || "",
        notes: purchase.notes || "",
        priceCents,
        quantityString,
        totalCents: Number.isSafeInteger(purchase.lineAmountCents)
            ? purchase.lineAmountCents : receiptLineSubtotalCents(priceCents, parseFloat(quantityString || 0)),
    };
}

export function receiptLineLockReason(purchase) {
    const status = normalizeShoppingListStatus(purchase.status);
    const resolution = purchaseResolution(purchase);
    if (purchase.invoiced || purchaseInvoiceId(purchase) || invoiceStatuses.has(normalizeShoppingListStatus(purchase.invoiceStatus)) ||
        ["invoiced", "invoicedraft", "paid"].includes(status) || purchase.recurringPartChargeId || purchase.billingAutomationStatus) {
        return "This line is linked to billing.";
    }
    if (resolution === "Returned" || purchase.originalPurchaseId || purchase.originalReceiptId || purchase.lastVendorReturnReceiptId ||
        Number(purchase.vendorReturnedQuantity) > 0) return "This line is part of a return.";
    if (purchase.splitFromPurchasedItemId || purchase.splitRootPurchasedItemId || purchase.splitChildPurchasedItemIds?.length) {
        return "This line is part of a split purchase.";
    }
    if (resolution || purchase.installedEquipmentId) return "This line has already been reconciled.";
    return "";
}

const subtotalFields = ["lineAmountCents", "subtotalAmountCents", "preTaxCents", "totalCents", "cost", "total"];
const taxInclusiveFields = ["receiptLineTotalCents", "totalAfterTaxCents", "totalAmountCents", "totalAfterTax", "costAfterTax"];

export function receiptLineEdit(purchase, before, { name, notes, quantityString, price }) {
    const current = receiptLineValues(purchase);
    if (Object.keys(current).some((field) => !Object.is(current[field], before[field]))) {
        // Retrying after a save whose response was lost should still succeed.
        if (current.name === name && current.notes === notes && Number(current.quantityString) === Number(quantityString) &&
            current.priceCents === price) return null;
        throw new Error("This line item changed while you were editing it. Refresh the receipt before editing it again.");
    }

    const patch = { name, notes, quantityString, price };
    if (purchase.quantity != null) patch.quantity = Number(quantityString);
    if (purchase.priceCents != null) patch.priceCents = price;
    if (purchase.unitCostCents != null) patch.unitCostCents = price;
    if (price === current.priceCents && Number(quantityString) === Number(current.quantityString)) return patch;

    const subtotal = receiptLineSubtotalCents(price, Number(quantityString));
    const previousSubtotal = Number(purchase.lineAmountCents ?? purchase.subtotalAmountCents ?? purchase.preTaxCents ??
        purchase.totalCents ?? purchase.cost ?? purchase.total ?? current.totalCents);
    for (const field of subtotalFields) {
        if (purchase[field] != null) patch[field] = subtotal;
    }
    for (const field of taxInclusiveFields) {
        if (purchase[field] == null) continue;
        const amount = Number(purchase[field]) + subtotal - previousSubtotal;
        if (Number.isSafeInteger(amount)) patch[field] = amount;
    }
    return patch;
}
