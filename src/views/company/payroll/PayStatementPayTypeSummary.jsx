import React from "react";
import { formatPayRate } from "../../../utils/payroll/payEstimate";
import { groupStatementLinesByPayType } from "../../../utils/payroll/payStatementSummary";

const currency = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const number = new Intl.NumberFormat("en-US");
const money = cents => currency.format(Number(cents || 0) / 100);

const formatDuration = minutes => {
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return [hours && `${number.format(hours)} hr`, (remainingMinutes || !hours) && `${number.format(remainingMinutes)} min`]
    .filter(Boolean).join(" ");
};

const rateCalculation = rate => {
  if (rate.rateType === "percentage") {
    return `${number.format(rate.quantity)} at ${formatPayRate(rate)}`;
  }
  const quantity = rate.rateType === "hourly" ? formatDuration(rate.quantity) : number.format(rate.quantity);
  const price = rate.rateType === "perItem" ? `${money(rate.rateAmountCents)}/item` : formatPayRate(rate);
  return `${quantity} × ${price}`;
};

export default function PayStatementPayTypeSummary({ lines, adjustmentCents, totalCents }) {
  const payTypes = groupStatementLinesByPayType(lines);
  const adjustment = Number(adjustmentCents || 0);

  return (
    <section aria-label="Pay by type" className="mb-5 overflow-x-auto rounded-lg border border-slate-200 bg-white">
      <h3 className="bg-slate-50 px-4 py-3 font-bold text-slate-900">Pay by type</h3>
      <table aria-label="Pay breakdown" className="w-full border-t border-slate-200 text-left text-sm">
        <thead className="text-xs text-slate-600">
          <tr>
            <th scope="col" className="px-4 py-2">Pay type</th>
            <th scope="col" className="px-2 py-2">Quantity × rate</th>
            <th scope="col" className="px-4 py-2 text-right">Total</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 border-t border-slate-200">
          {payTypes.map(type => (
            <tr key={type.name}>
              <th scope="row" className="px-4 py-2 align-top font-semibold text-slate-900">
                {type.name}
                <span className="block text-xs font-normal text-slate-600">{type.lineCount} {type.lineCount === 1 ? "item" : "items"}</span>
              </th>
              <td className="px-2 py-2 align-top tabular-nums text-slate-700">
                {[...type.rates.values()].map(rate => <div key={rate.key}>{rateCalculation(rate)}</div>)}
              </td>
              <td className="whitespace-nowrap px-4 py-2 text-right align-top font-semibold tabular-nums text-slate-900">{money(type.totalCents)}</td>
            </tr>
          ))}
          {payTypes.length === 0 && <tr><td colSpan={3} className="px-4 py-3 text-slate-600">No pay items to summarize.</td></tr>}
          {adjustment !== 0 && <tr>
            <th scope="row" colSpan={2} className="px-4 py-2 font-medium text-slate-700">Statement adjustments</th>
            <td className="px-4 py-2 text-right tabular-nums text-slate-900">{money(adjustment)}</td>
          </tr>}
        </tbody>
        <tfoot className="border-t border-slate-200 bg-slate-50 font-bold text-slate-900">
          <tr>
            <th scope="row" colSpan={2} className="px-4 py-3">Grand total</th>
            <td className="px-4 py-3 text-right tabular-nums">{money(totalCents)}</td>
          </tr>
        </tfoot>
      </table>
    </section>
  );
}
