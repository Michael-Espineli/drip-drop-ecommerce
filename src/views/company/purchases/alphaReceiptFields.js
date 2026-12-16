export const uomOptions = ["ea", "gal", "lb", "lbs", "oz", "ft", "unit", "tab", "quart"];
export const categoryOptions = ["PVC", "Galvanized", "Chemicals", "Useables", "Equipment", "Parts", "Electrical", "Tools", "Misc"];

export const normalizedDatabaseUom = (value) => {
  const normalized = String(value || "").trim().toLowerCase();
  const uomMap = {
    ea: "Unit",
    each: "Unit",
    unit: "Unit",
    gal: "Gallon",
    gallon: "Gallon",
    lb: "Pounds",
    lbs: "Pounds",
    pounds: "Pounds",
    oz: "Ounce",
    ounce: "Ounce",
    ft: "Feet",
    feet: "Feet",
    tab: "Tab",
    quart: "Quart",
  };

  return uomMap[normalized] || value || "Unit";
};

export const alphaWaterUomFromDatabaseUom = (value) => {
  const normalized = String(value || "").trim().toLowerCase();
  const uomMap = {
    ea: "ea",
    each: "ea",
    unit: "ea",
    gal: "gal",
    gallon: "gal",
    lb: "lbs",
    lbs: "lbs",
    pounds: "lbs",
    oz: "oz",
    ounce: "oz",
    ft: "ft",
    feet: "ft",
    tab: "tab",
    quart: "quart",
  };

  return uomMap[normalized] || (uomOptions.includes(normalized) ? normalized : "");
};

export const inferCategory = (name) => {
  const text = String(name || "").toLowerCase();
  if (/(^|[^a-z])pvc([^a-z]|$)|sch\s*40|schedule\s*40/.test(text)) return "PVC";
  if (/(acid|chlor|hypochlorite|sodium bromide|bleach|test strips|aquachek)/.test(text)) return "Chemicals";
  if (/(valve|oring|o-ring|gasket|union|fitting)/.test(text)) return "Parts";
  if (/(wire|breaker|gfci|light|relay)/.test(text)) return "Electrical";
  if (/(pump|filter|heater|chlorinator|cleaner)/.test(text)) return "Equipment";
  return "Misc";
};

export function receiptVendorValues(line, item, priceField) {
  const rate = item.rate ?? item.cost;
  const price = rate != null && Number.isFinite(Number(rate)) ? (Number(rate) / 100).toFixed(2) : line[priceField];
  return {
    uom: alphaWaterUomFromDatabaseUom(item.UOM || item.uom) || item.UOM || item.uom || line.uom || "ea",
    lotSerial: item.lotSerial || item.lotNumber || line.invoiceLotSerial || "",
    [priceField]: price,
  };
}
