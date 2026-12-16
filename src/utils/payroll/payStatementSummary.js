const completedDate = (value) => {
  if (value === undefined || value === null || value === "") return null;
  let date;
  if (typeof value.toDate === "function") date = value.toDate();
  else if (typeof value === "object" && (value.seconds ?? value._seconds) !== undefined) {
    date = new Date((value.seconds ?? value._seconds) * 1000);
  } else if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year, month, day] = value.split("-").map(Number);
    date = new Date(year, month - 1, day);
  } else date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

export const statementLineDate = line => line.statementLineDateKey || line.completedDate;

export const statementLineCustomerLabel = line => line.statementLineCustomer === undefined
  ? line.customerName || line.serviceLocationAddress
  : line.statementLineCustomer?.name;

export const groupStatementLinesByDay = (lines = []) => {
  const days = new Map();
  lines.forEach((line) => {
    const date = completedDate(statementLineDate(line));
    const key = date
      ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`
      : "undated";
    const day = days.get(key) || {
      key,
      label: date ? date.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" }) : "Date unavailable",
      totalCents: 0,
      lineCount: 0,
    };
    day.totalCents += Number(line.totalAmountCents || 0);
    day.lineCount += 1;
    days.set(key, day);
  });
  return [...days.values()].sort((left, right) => left.key.localeCompare(right.key));
};

const statementPayTypeName = line => {
  const source = (line.source || "otherPay").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, letter => letter.toUpperCase());
  return line.payTypeName || line.payWorkTypeName || line.workTypeName || line.serviceStopTypeName ||
    (line.rateType === "hourly" ? "Hourly pay" : source);
};

const statementLineRate = (line, totalCents) => {
  const rateAmountCents = Number(line.rateAmountCents);
  const quantity = Number(line.quantity ?? 1);
  const hourly = line.rateType === "hourly";
  const percentage = line.rateType === "percentage";
  const minutes = line.quantityUnit === "hours" ? quantity * 60 : quantity;
  const expectedCents = Math.round(rateAmountCents * (hourly ? minutes / 60 : quantity));
  const hasRate = line.rateAmountCents != null && line.rateAmountCents !== "" && Number.isFinite(rateAmountCents);
  const hasEditedAmount = line.originalStatementLineAmountCents != null && Number(line.originalStatementLineAmountCents) !== totalCents;

  if (!hasRate || (percentage ? hasEditedAmount : expectedCents !== totalCents)) {
    return { rateType: "perItem", rateAmountCents: totalCents, quantity: 1 };
  }
  return { rateType: line.rateType, rateAmountCents, quantity: hourly ? minutes : percentage ? 1 : quantity };
};

export const groupStatementLinesByPayType = (lines) => {
  const payTypes = new Map();
  for (const line of lines) {
    const name = statementPayTypeName(line);
    const type = payTypes.get(name) || { name, totalCents: 0, lineCount: 0, rates: new Map() };
    const totalCents = Number(line.totalAmountCents || 0);
    const { rateType, rateAmountCents, quantity } = statementLineRate(line, totalCents);
    const key = JSON.stringify([rateType, rateAmountCents]);
    const rate = type.rates.get(key) || { key, rateType, rateAmountCents, quantity: 0 };

    rate.quantity += quantity;
    type.totalCents += totalCents;
    type.lineCount += 1;
    type.rates.set(key, rate);
    payTypes.set(name, type);
  }
  return [...payTypes.values()].sort((left, right) => left.name.localeCompare(right.name));
};
