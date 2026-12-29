import { httpsCallable } from "firebase/functions";
import { functions } from "../../../utils/config";

export const receiptReviewPath = "/company/receipts/review";
export const receiptReconciliationSettingsPath = "/company/settings/receipt-reconciliation";
export const ignoredReceiptReviewPath = receiptReviewPath + "/ignored";
export const customAlphaCompanyId = "com_b0a2fcda-6eb8-4024-8703-23aa6c53f78e";
export const technicianAliasesPath = receiptReviewPath + "/technician-aliases";
export const emailReceiptInput = "w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm";
export const emailReceiptButton = "inline-flex items-center rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50";
export const emailReceiptPrimary = "inline-flex items-center rounded-md bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50";

export const negativeAlphaAmount = value => Number(String(value ?? "").trim().replace(/^\((.*)\)$/, "-$1").replaceAll("−", "-").replace(/[$,\s]/g, "")) < 0;
export const hasAlphaReturnLine = line => line.isReturn === true || [line.quantity, line.unitPrice ?? line.price, line.amount].some(negativeAlphaAmount);

export function hasAlphaCreditAmounts(receipt, lines) {
  return receipt.creditDocument === true || [receipt.subtotal, receipt.tax, receipt.total].some(negativeAlphaAmount)
    || lines.some(hasAlphaReturnLine);
}

export async function emailReceiptRequest(companyId, action, payload = {}) {
  const { data } = await httpsCallable(functions, "manageEmailAlphaReceipt")({ companyId, action, ...payload });
  return data;
}

export function sourceTime(value) {
  const seconds = value?._seconds ?? value?.seconds;
  return typeof seconds === "number" ? seconds * 1000 : Date.parse(value) || 0;
}

export const sourceDate = (value) => sourceTime(value) ? new Date(sourceTime(value)).toLocaleString() : "";
