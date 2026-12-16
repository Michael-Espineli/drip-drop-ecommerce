import { jobLaborTotals } from "./jobScopePricing";

export function jobTemplateSubtotalCents(scope, fallbackCents = 0) {
  const productPriceCents = (scope.shoppingItems || []).reduce((sum, item) => sum + Math.round(Number(
    item.plannedTotalPriceCents ?? Number(item.plannedUnitPriceCents ?? item.price ?? 0) * Number(item.quantity ?? 1)
  ) || 0), 0);
  const subtotal = jobLaborTotals(scope).priceCents + productPriceCents;
  return scope.laborLineItems?.length || subtotal !== 0 ? subtotal : fallbackCents;
}

export function templateDiscountDraft(discount) {
  if (discount?.type === "percentage") return { type: discount.type, value: String(discount.basisPoints / 100) };
  if (discount?.type === "amount") return { type: discount.type, value: (discount.amountCents / 100).toFixed(2) };
  return { type: "", value: "" };
}

export function templateDiscountFromDraft({ type, value }, subtotalCents) {
  if (!type) return null;
  const units = Math.round(Number(value) * 100);
  if (!Number.isSafeInteger(units) || units <= 0) throw new Error("Enter a discount greater than zero.");
  if (type === "percentage" && units <= 10000) return { type, basisPoints: units };
  if (type === "amount" && units <= subtotalCents) return { type, amountCents: units };
  throw new Error(type === "percentage" ? "Enter a percentage of 100 or less." : "The discount cannot exceed the subtotal.");
}

export function capJobDiscountCents(discountCents, subtotalCents) {
  return Math.min(Math.max(0, Math.round(Number(discountCents) || 0)), Math.max(0, subtotalCents));
}

export function templateDiscountCents(discount, subtotalCents) {
  if (discount?.type === "percentage") {
    return capJobDiscountCents(Math.round(subtotalCents * discount.basisPoints / 10000), subtotalCents);
  }
  return discount?.type === "amount" ? capJobDiscountCents(discount.amountCents, subtotalCents) : 0;
}

export function templateDiscountPreviewCents(draft, subtotalCents) {
  try {
    return templateDiscountCents(templateDiscountFromDraft(draft, Infinity), subtotalCents);
  } catch {
    return 0;
  }
}
