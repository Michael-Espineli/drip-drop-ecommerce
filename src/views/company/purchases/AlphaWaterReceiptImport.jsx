import { userFacingErrorMessage } from '../../../utils/permissionErrors';
import React, { useContext, useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import Select from "react-select";
import { arrayUnion, collection, doc, getDocs, orderBy, query, updateDoc } from "firebase/firestore";
import { getDownloadURL, ref, uploadBytes } from "firebase/storage";
import { v4 as uuidv4 } from "uuid";
import toast from "react-hot-toast";
import * as pdfjsLib from "pdfjs-dist/webpack";
import { FaCheckCircle, FaReceipt, FaSpinner, FaStepForward } from "react-icons/fa";
import ProductAvailabilityFields, { ProductAvailabilityDisclosure } from "../productCatalog/ProductAvailabilityFields";
import { Context } from "../../../context/AuthContext";
import { db, storage } from "../../../utils/config";
import { createReceiptBatch } from "../../../utils/receiptBatch";
import {
  buildProductFromVendorItem,
  buildVendorItemProductPatch,
  findLinkedProductForVendorItem,
  getProductDisplayName,
  getProductSellPriceCents,
  isMergedCatalogRecord,
  productCatalogCollectionRef,
  productCatalogDocRef,
  productOptionSearchText,
} from "../../../utils/productCatalog";
import { fetchCompanyVendors } from "../../../utils/vendors";
import { customAlphaCompanyId, emailReceiptRequest, hasAlphaCreditAmounts, technicianAliasesPath } from "./emailReceiptApi";
import AlphaReceiptWorkspace, {
  AlphaReceiptLineItemsHeader, alphaReceiptColumns, alphaReceiptFields, alphaReceiptPanel,
  alphaReceiptSourceText, alphaReceiptTable, alphaReceiptTableHeading, alphaReceiptTableRow,
} from "./AlphaReceiptWorkspace";

const DEFAULT_PURCHASE_TECH_NAME = "Michael Espineli";
const creditDocumentPattern = /\b(?:credit\s+(?:memo|note)(?=\s*(?:#|:|no\.?\s|[A-Z]*\d|$))|return\s+authorization(?=\s*(?:#|:|no\.?\s|RMA|\d|$)))/im;
const moneyPattern = /(?:\(\s*\$?\s*[\d,]+\.\d{2}\s*\)|[−-]?\s*\$?\s*[−-]?\s*[\d,]+\.\d{2})/;
const moneyCellPattern = new RegExp(`^${moneyPattern.source}$`);
const quantityPattern = /[−-]?\d+(?:\.\d+)?/;
const quantityCellPattern = new RegExp(`^${quantityPattern.source}$`);
const creditReviewMessage = "This document includes a return or vendor credit. Review it against the original invoice before posting.";

const uomOptions = ["ea", "gal", "lb", "lbs", "oz", "ft", "unit", "tab", "quart"];
const categoryOptions = ["PVC", "Galvanized", "Chemicals", "Useables", "Equipment", "Parts", "Electrical", "Tools", "Misc"];

const blankParsedReceipt = {
  invoiceNum: "",
  invoiceDate: "",
  vendorName: "Alpha Water Systems, Inc.",
  notes: "",
  subtotal: "",
  tax: "",
  total: "",
  rawText: "",
};

const blankDatabaseItemForm = {
  lineId: "",
  name: "",
  description: "",
  sku: "",
  uom: "ea",
  category: "Misc",
  subCategory: "Misc",
  size: "",
  color: "",
  rate: "",
  billable: false,
  billingRate: "",
  matchedProductId: "",
  createProduct: true,
  productName: "",
  productSellPrice: "",
  shareProductSellPrice: true,
};

const money = (value) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(Number(value || 0));

const centsFromDollars = (value) => {
  return Math.round(dollarsFromText(value) * 100);
};

const formatDollarsFromCents = (value) => {
  const cents = Number(value || 0);
  return cents ? (cents / 100).toFixed(2) : "";
};

const moneyFromCents = (value) => money(Number(value || 0) / 100);

const normalizedDatabaseUom = (value) => {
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

const alphaWaterUomFromDatabaseUom = (value) => {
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

const selectTheme = (theme) => ({
  ...theme,
  borderRadius: 6,
  colors: {
    ...theme.colors,
    primary25: "#E0F2FE",
    primary: "#1D4ED8",
    neutral20: "#CBD5E1",
    neutral30: "#94A3B8",
  },
});

const selectStyles = {
  control: (base, state) => ({
    ...base,
    minHeight: 36,
    borderColor: state.isFocused ? "#2563EB" : "#CBD5E1",
    boxShadow: state.isFocused ? "0 0 0 2px rgba(37, 99, 235, 0.15)" : "none",
    fontSize: "0.875rem",
    "&:hover": {
      borderColor: state.isFocused ? "#2563EB" : "#94A3B8",
    },
  }),
  menu: (base) => ({
    ...base,
    zIndex: 60,
  }),
  menuPortal: (base) => ({
    ...base,
    zIndex: 60,
  }),
  option: (base, state) => ({
    ...base,
    backgroundColor: state.isSelected ? "#1D4ED8" : state.isFocused ? "#E0F2FE" : "#FFFFFF",
    borderLeft: state.isSelected ? "4px solid #93C5FD" : "4px solid transparent",
    color: state.isSelected ? "#FFFFFF" : "#0F172A",
    cursor: "pointer",
    paddingLeft: state.isSelected ? 8 : 12,
    "&:active": {
      backgroundColor: state.isSelected ? "#1E40AF" : "#BAE6FD",
    },
  }),
};

const dollarsFromText = (value) => {
  const number = Number(String(value ?? "").trim().replace(/^\((.*)\)$/, "-$1").replaceAll("−", "-").replace(/[$,\s]/g, ""));
  return Number.isFinite(number) ? number : 0;
};

const decodeQuotedPrintable = (value) =>
  String(value || "")
    .replace(/=\r?\n/g, "")
    .replace(/=([0-9A-F]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));

const decodeHtmlEntities = (value) =>
  String(value || "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");

const htmlToText = (value) =>
  decodeHtmlEntities(
    String(value || "")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|tr|td|th|table|div)>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
  )
    .replace(/\\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

const plainInvoiceSource = (decoded) => {
  const html = decoded.match(/<html\b[^>]*>[\s\S]*?<\/html\s*>/i)?.[0];
  const headerBreak = decoded.match(/\r?\n\r?\n/);
  const headers = headerBreak ? decoded.slice(0, headerBreak.index) : "";
  const body = headerBreak && /^(?:Delivered-To|MIME-Version|Content-Type|Message-ID):/im.test(headers)
    ? decoded.slice(headerBreak.index + headerBreak[0].length)
    : decoded;
  return htmlToText((html || body).replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ""));
};

const findLastIndex = (items, predicate) => {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    if (predicate(items[index], index)) return index;
  }
  return -1;
};

const normalizeKey = (value) =>
  String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

const getCompanyUserDisplayName = (user) =>
  user?.userName || user?.name || [user?.firstName, user?.lastName].filter(Boolean).join(" ") || user?.email || "";

const findMatchingCompanyUser = (name, companyUsers) => {
  const nameKey = normalizeKey(name);
  if (!nameKey) return null;

  const fullMatches = companyUsers.filter((user) => normalizeKey(getCompanyUserDisplayName(user)) === nameKey
    || normalizeKey([user.firstName, user.lastName].filter(Boolean).join(" ")) === nameKey);
  if (fullMatches.length) return fullMatches.length === 1 ? fullMatches[0] : null;

  const nameMatches = companyUsers.filter((user) => normalizeKey(user.firstName) === nameKey || normalizeKey(user.lastName) === nameKey);
  return nameMatches.length === 1 ? nameMatches[0] : null;
};

const getCompanyUserId = (user) => user?.userId || user?.id || "";

const appendNote = (currentNotes, note) => {
  const cleanNote = String(note || "").trim();
  const cleanCurrent = String(currentNotes || "").trim();
  if (!cleanNote) return cleanCurrent;
  if (cleanCurrent.toLowerCase().includes(cleanNote.toLowerCase())) return cleanCurrent;
  return [cleanCurrent, cleanNote].filter(Boolean).join("\n");
};

const inferCategory = (name) => {
  const text = String(name || "").toLowerCase();
  if (/(^|[^a-z])pvc([^a-z]|$)|sch\s*40|schedule\s*40/.test(text)) return "PVC";
  if (/(acid|chlor|hypochlorite|sodium bromide|bleach|test strips|aquachek)/.test(text)) return "Chemicals";
  if (/(valve|oring|o-ring|gasket|union|fitting)/.test(text)) return "Parts";
  if (/(wire|breaker|gfci|light|relay)/.test(text)) return "Electrical";
  if (/(pump|filter|heater|chlorinator|cleaner)/.test(text)) return "Equipment";
  return "Misc";
};

const findMatchingItem = (line, databaseItems) => {
  const skuKey = normalizeKey(line.sku);
  const nameKey = normalizeKey(line.name);

  return (
    databaseItems.find((item) => normalizeKey(item.sku) === skuKey && skuKey) ||
    databaseItems.find((item) => normalizeKey(item.name) === nameKey && nameKey) ||
    null
  );
};

const billingRateFromDatabaseItem = (item) => {
  const billingRateCents = Number(item?.billingRate ?? item?.sellPrice ?? 0);
  return (billingRateCents / 100).toFixed(2);
};

const vendorItemProductLink = (vendorItem, products = []) => {
  if (!vendorItem) return { productId: "", productName: "" };

  const suggestedProduct = findLinkedProductForVendorItem(vendorItem, products);
  const productId = suggestedProduct?.id || "";
  const productName = suggestedProduct
    ? getProductDisplayName(suggestedProduct)
    : "";

  return { productId, productName };
};

const numericInputValue = (value) => {
  const number = Number(String(value || "").replace(/[$,]/g, ""));
  return Number.isFinite(number) ? number : 0;
};

const calculatedLineAmount = (quantity, unitPrice) => {
  if (!String(unitPrice || "").trim()) return "";
  return (numericInputValue(quantity) * numericInputValue(unitPrice)).toFixed(2);
};

const hydrateLineFromDatabaseItem = (line, item) => {
  if (!item) return line;

  const databaseUom = alphaWaterUomFromDatabaseUom(item.UOM || item.uom || "");
  const billingRate = billingRateFromDatabaseItem(item);
  const unitPrice = databaseItemRateCents(item) ? formatDollarsFromCents(databaseItemRateCents(item)) : line.unitPrice;

  return {
    ...line,
    matchedItemId: item.id,
    createDatabaseItem: false,
    sku: item.sku || line.sku,
    name: item.name || item.description || line.name,
    description: item.description || item.name || line.description,
    uom: databaseUom || line.uom,
    unitPrice,
    amount: calculatedLineAmount(line.quantity, unitPrice),
    category: item.category || line.category,
    billable: Boolean(item.billable),
    billingRate,
  };
};

const databaseItemRateCents = (item) => Number(item?.rate || 0);

const lineUnitPriceCents = (line) => centsFromDollars(line?.unitPrice);

const getLinePriceChange = (line, databaseItem) => {
  if (!line?.matchedItemId || !databaseItem) return null;

  const nextRateCents = lineUnitPriceCents(line);
  if (!nextRateCents) return null;

  const currentRateCents = databaseItemRateCents(databaseItem);
  if (currentRateCents === nextRateCents) return null;

  return {
    currentRateCents,
    nextRateCents,
  };
};

const isAlphaWaterRowStart = (line) => {
  const trimmed = String(line || "").trim();
  if (!trimmed) return false;

  const tabFields = trimmed.split("\t");
  if (/^\d+$/.test(tabFields[0] || "") && tabFields[1] && !/^\$/.test(tabFields[1])) {
    return true;
  }

  return /^\d+(?:\s+|(?=[A-Z0-9]))[A-Z0-9][A-Z0-9-]*/.test(trimmed);
};

const getAlphaWaterRowStartNumber = (line) => {
  const trimmed = String(line || "").trim();
  if (!trimmed) return null;

  if (/^\d+$/.test(trimmed)) return Number(trimmed);

  const tabFields = trimmed.split("\t");
  if (/^\d+$/.test(tabFields[0] || "") && tabFields[1] && !/^\$/.test(tabFields[1])) {
    return Number(tabFields[0]);
  }

  const match = trimmed.match(/^(\d+)(?:\s+|(?=[A-Z0-9]))[A-Z0-9][A-Z0-9-]*/);
  return match ? Number(match[1]) : null;
};

const isAlphaWaterSplitRowStart = (line) => /^\d+$/.test(String(line || "").trim());

const cleanAlphaDescription = (description, sku) => {
  const skuParts = String(sku || "").split("-");
  const skuTail = skuParts.length > 1 ? skuParts.slice(1).join("-") : "";
  const skuLastPart = skuParts.length > 1 ? skuParts[skuParts.length - 1] : "";
  let clean = String(description || "")
    .replace(/\s+/g, " ")
    .trim();

  [sku, skuTail, skuLastPart].filter(Boolean).forEach((token) => {
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    clean = clean.replace(new RegExp(`\\s+${escaped}$`, "i"), "").trim();
  });

  return clean;
};

const buildParsedLine = ({ rowNumber, sku, description, quantity, uom, lotSerial, unitPrice, amount, taxable }) => {
  let normalizedSku = String(sku || "").trim();
  let normalizedDescription = String(description || "").trim();

  if (normalizedSku.endsWith("-")) {
    const descriptionTokens = normalizedDescription.split(/\s+/).filter(Boolean);
    if (descriptionTokens[0]) {
      normalizedSku = `${normalizedSku}${descriptionTokens[0]}`;
      normalizedDescription = descriptionTokens.slice(1).join(" ");
    }
  }

  const name = cleanAlphaDescription(normalizedDescription, normalizedSku) || normalizedSku || "Alpha Water Item";

  return {
    id: `parsed_${rowNumber || "row"}_${uuidv4()}`,
    rowNumber: rowNumber || "",
    sku: normalizedSku,
    name,
    description: name,
    quantity: String(quantity || "1").trim().replaceAll("−", "-").replaceAll(",", ""),
    uom: String(uom || "ea").trim().toLowerCase() || "ea",
    lotSerial: String(lotSerial || "").trim(),
    unitPrice: dollarsFromText(unitPrice).toFixed(2),
    amount: dollarsFromText(amount).toFixed(2),
    taxable: String(taxable || "").toLowerCase().startsWith("yes"),
    billable: false,
    billingRate: "",
    category: inferCategory(`${sku} ${name}`),
    matchedItemId: "",
    createDatabaseItem: true,
    matchedProductId: "",
    createProduct: true,
    productName: name,
  };
};

const normalizeAlphaWaterPdfRowText = (rowText) =>
  String(rowText || "")
    .replace(/\u00a0/g, " ")
    .replace(/^(\d+)(?=[A-Z0-9])/, "$1 ")
    .replace(/(\$[0-9,]+\.\d{2})(?=\$)/g, "$1 ")
    .replace(/(\$[0-9,]+\.\d{2})(?=(Yes|No)\.?$)/gi, "$1 ");

const parseAlphaWaterCompactRows = (rawText) => {
  const compact = String(rawText || "")
    .replace(/\r/g, "\n")
    .replace(/\n+/g, " ")
    .replace(/[ \t]+/g, " ")
    .trim();
  const lineSection = compact.match(/Item\s+Description\s+Quantity\s+UOM\s+Lot\/Serial\s+Unit Price\s+Amount\s+Tax\s+(.+?)\s+Subtotal/i)?.[1];
  if (!lineSection) return [];

  const rows = [];
  const rowPattern = new RegExp(String.raw`(?:^|\s)(\d+)\s+([A-Z0-9][A-Z0-9-]*)\s+(.+?)\s+(${quantityPattern.source})\s+(ea|gal|lb|lbs|oz|ft|unit|tab|quart)\s+(${moneyPattern.source})\s+(${moneyPattern.source})\s+(Yes|No)\.?(?=\s+\d+\s+[A-Z0-9]|\s*$)`, "gi");

  let match;
  while ((match = rowPattern.exec(lineSection))) {
    const [, rowNumber, sku, description, quantity, uom, unitPrice, amount, taxable] = match;
    rows.push(buildParsedLine({ rowNumber, sku, description, quantity, uom, lotSerial: "", unitPrice, amount, taxable }));
  }

  return rows;
};

const extractNetSuiteTableRows = (rawText) => {
  const decoded = decodeQuotedPrintable(rawText);
  if (!/<table[^>]+class=["']?itemtable/i.test(decoded)) return [];

  const rows = [];
  const tableMatch = decoded.match(/<table[^>]+class=["']?itemtable[\s\S]*?<\/table>/i);
  const itemTable = tableMatch?.[0] || decoded;
  const rowMatches = itemTable.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi);

  Array.from(rowMatches).forEach((rowMatch) => {
    const rowHtml = rowMatch[1];
    if (/<th\b/i.test(rowHtml)) return;

    const cells = Array.from(rowHtml.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)).map((cellMatch) =>
      htmlToText(cellMatch[1]).replace(/\s+/g, " ").trim()
    );

    if (cells.length < 8 || !/^\d+$/.test(cells[0] || "")) return;
    const prices = cells.slice(6).filter((cell) => moneyCellPattern.test(cell));

    rows.push(
      buildParsedLine({
        rowNumber: cells[0],
        sku: cells[1],
        description: cells[2],
        quantity: cells[3],
        uom: cells[4] || "ea",
        lotSerial: cells[5],
        unitPrice: prices.at(-2),
        amount: prices.at(-1),
        taxable: cells.at(-1),
      })
    );
  });

  return rows;
};

const parseAlphaWaterLineRow = (rowText) => {
  const rawRow = normalizeAlphaWaterPdfRowText(rowText).trim();
  if (!rawRow) return null;

  const tabFields = rawRow.split("\t").map((field) => field.trim());
  if (tabFields.length >= 6 && /^\d+$/.test(tabFields[0] || "")) {
    const taxIndex = findLastIndex(tabFields, (field) => /^(yes|no)\.?$/i.test(field));
    const amountIndex =
      taxIndex > -1 ? findLastIndex(tabFields.slice(0, taxIndex), (field) => moneyCellPattern.test(field)) : -1;
    const unitPriceIndex =
      amountIndex > -1
        ? findLastIndex(tabFields.slice(0, amountIndex), (field) => moneyCellPattern.test(field))
        : -1;
    const quantityIndex =
      unitPriceIndex > -1
        ? findLastIndex(tabFields.slice(2, unitPriceIndex), (field) => quantityCellPattern.test(field))
        : -1;
    const absoluteQuantityIndex = quantityIndex > -1 ? quantityIndex + 2 : -1;

    if (taxIndex > -1 && amountIndex > -1 && unitPriceIndex > -1 && absoluteQuantityIndex > -1) {
      const uomCandidate = tabFields[absoluteQuantityIndex + 1] || "";
      const hasKnownUom = uomOptions.includes(uomCandidate.toLowerCase());
      const lotStartIndex = hasKnownUom ? absoluteQuantityIndex + 2 : absoluteQuantityIndex + 1;

      return buildParsedLine({
        rowNumber: tabFields[0],
        sku: tabFields[1],
        description: tabFields.slice(2, absoluteQuantityIndex).filter(Boolean).join(" "),
        quantity: tabFields[absoluteQuantityIndex],
        uom: hasKnownUom ? uomCandidate : "ea",
        lotSerial: tabFields.slice(lotStartIndex, unitPriceIndex).filter(Boolean).join(" "),
        unitPrice: tabFields[unitPriceIndex],
        amount: tabFields[amountIndex],
        taxable: tabFields[taxIndex],
      });
    }
  }

  const flattened = normalizeAlphaWaterPdfRowText(rawRow).replace(/\s+/g, " ").trim();
  const tailMatch = flattened.match(new RegExp(String.raw`^(.*?)\s+(${moneyPattern.source})\s+(${moneyPattern.source})\s+(Yes|No)\.?$`, "i"));
  if (!tailMatch) return null;

  const [, beforePrices, unitPrice, amount, taxable] = tailMatch;
  const headMatch = beforePrices.match(
    new RegExp(String.raw`^(\d+)\s+([A-Z0-9][A-Z0-9-]*)\s+(.+)\s+(${quantityPattern.source})(?:\s+(ea|gal|lb|lbs|oz|ft|unit|tab|quart))?(?:\s+(.+))?$`, "i")
  );

  if (!headMatch) return null;

  const [, rowNumber, sku, description, quantity, uom, lotSerial] = headMatch;
  return buildParsedLine({ rowNumber, sku, description, quantity, uom, lotSerial, unitPrice, amount, taxable });
};

const parseAlphaWaterLineRows = (rawText) => {
  const htmlRows = extractNetSuiteTableRows(rawText);
  if (htmlRows.length) return htmlRows;

  const text = String(rawText || "").replace(/\r/g, "\n");
  const rows = [];
  const flushRow = (rowText) => {
    const parsed = parseAlphaWaterLineRow(rowText);
    if (parsed) rows.push(parsed);
  };

  let inLineItems = false;
  let currentRow = "";
  let expectedRowNumber = 1;

  text.split("\n").forEach((rawLine) => {
    const line = rawLine.trimEnd();
    const trimmed = line.trim();
    if (!trimmed) return;

    if (/Item\s+Description\s+Quantity/i.test(trimmed) || /Quantity\s*UOM\s*Lot\/Serial\s*Unit/i.test(trimmed)) {
      inLineItems = true;
      return;
    }

    if (inLineItems && /^(Subtotal|Tax Total|Total)\b/i.test(trimmed)) {
      if (currentRow) flushRow(currentRow);
      currentRow = "";
      inLineItems = false;
      return;
    }

    const rowStartNumber = getAlphaWaterRowStartNumber(trimmed);
    const isExpectedRowStart = rowStartNumber === expectedRowNumber;

    if (!inLineItems && !isExpectedRowStart) return;

    if (isExpectedRowStart && (isAlphaWaterRowStart(trimmed) || isAlphaWaterSplitRowStart(trimmed))) {
      if (currentRow) flushRow(currentRow);
      currentRow = trimmed;
      inLineItems = true;
      expectedRowNumber = rowStartNumber + 1;
      return;
    }

    if (currentRow) {
      currentRow = `${currentRow}\n${trimmed}`;
    }
  });

  if (currentRow) flushRow(currentRow);

  return rows.length ? rows : parseAlphaWaterCompactRows(text);
};

const moneyAfterLabel = (normalizedLines, compact, labelPattern) => {
  const labelRegex = new RegExp(`^${labelPattern}\\b`, "i");
  const lineIndex = findLastIndex(normalizedLines, (line) => labelRegex.test(line));
  if (lineIndex > -1) {
    const sameLineMatch = normalizedLines[lineIndex].match(moneyPattern);
    if (sameLineMatch) return dollarsFromText(sameLineMatch[0]);

    const nextLineMatch = normalizedLines[lineIndex + 1]?.match(moneyPattern);
    if (nextLineMatch) return dollarsFromText(nextLineMatch[0]);
  }

  const compactMatch = compact.match(new RegExp(`(?:^|\\s)${labelPattern}\\s+(${moneyPattern.source})`, "i"));
  return dollarsFromText(compactMatch?.[1] || "");
};

export const parseAlphaWaterInvoiceText = (rawText) => {
  const decoded = decodeQuotedPrintable(rawText);
  const plainText = htmlToText(decoded);
  const searchableText = plainText || decoded;
  const normalized = String(searchableText || "")
    .replace(/\r/g, "\n")
    .replace(/[ \t]+/g, " ")
    .trim();
  const compact = normalized.replace(/\n+/g, " ");
  const normalizedLines = normalized
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  const creditDocument = creditDocumentPattern.test(normalized);
  const creditNumber = normalized.match(/\b(?:Credit\s+(?:Memo|Note)|Return\s+Authorization)\s*(?:#\s*|No\.?\s*)?:?\s*([A-Z]*[- ]?\d+[A-Z0-9-]*)\b/i)?.[1];
  const invoiceNum = (creditDocument && creditNumber) ||
    compact.match(/Invoice\s*#\s*:?\s*(INV[0-9]+)/i)?.[1] ||
    compact.match(/#(INV[0-9]+)/i)?.[1] ||
    "";
  const dateText = compact.match(/Date:\s*([0-9]{1,2}\/[0-9]{1,2}\/[0-9]{4})/i)?.[1] || "";
  const invoiceDate = dateText ? new Date(`${dateText} 12:00:00`) : new Date();

  const lines = parseAlphaWaterLineRows(decoded);

  const subtotal = moneyAfterLabel(normalizedLines, compact, "Subtotal");
  const tax = moneyAfterLabel(normalizedLines, compact, "Tax Total");
  const parsedTotal = moneyAfterLabel(normalizedLines, compact, "(?<!Tax )Total");
  const total = subtotal && tax && (!parsedTotal || Math.abs(parsedTotal - subtotal) < 0.01)
    ? subtotal + tax
    : parsedTotal;
  const headerIndex = normalizedLines.findIndex((line) => /Customer Account #\s+Sales Rep\s+PO #\s+Terms\s+Due Date/i.test(line));
  const headerValueLine = headerIndex > -1 ? normalizedLines[headerIndex + 1] || "" : "";
  const rows = [...decoded.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi)].map((row) =>
    [...row[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]\s*>/gi)].map((cell) => htmlToText(cell[1])));
  const poRow = rows.findIndex((row) => row.some((cell) => /^PO\s*#$/i.test(cell)));
  const poColumn = rows[poRow]?.findIndex((cell) => /^PO\s*#$/i.test(cell));
  const poValue = (poRow >= 0 && rows[poRow + 1]?.length === rows[poRow].length ? rows[poRow + 1][poColumn] : "")
    || headerValueLine.match(/\s([\p{L}\p{N}.'-]+)\s+(?:Due on receipt|Net\s+\d+|COD)\b/iu)?.[1] || "";
  const parsedTechnicianName = /^[\p{L}\p{M}.' -]+$/u.test(poValue) ? poValue : "";
  const poNumber = parsedTechnicianName ? "" : poValue;

  return {
    invoiceNum,
    creditDocument,
    invoiceDate: Number.isNaN(invoiceDate.getTime()) ? new Date() : invoiceDate,
    vendorName: compact.match(/Alpha Water Systems,\s*Inc\.?/i)?.[0] || "Alpha Water Systems, Inc.",
    poNumber,
    parsedTechnicianName,
    subtotal: subtotal ? subtotal.toFixed(2) : "",
    tax: tax ? tax.toFixed(2) : "",
    total: total ? total.toFixed(2) : "",
    rawText: plainInvoiceSource(decoded),
    lines,
  };
};

export const extractTextFromPdfFile = async (file) => {
  const data = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data, isEvalSupported: false });
  const pdf = await loadingTask.promise;
  const pageTexts = [];

  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
    const page = await pdf.getPage(pageNumber);
    const content = await page.getTextContent();
    let lastY = null;
    const tokens = [];

    content.items.forEach((item) => {
      const y = Math.round(item.transform?.[5] || 0);
      if (lastY !== null && Math.abs(y - lastY) > 4) {
        tokens.push("\n");
      }
      tokens.push(item.str);
      lastY = y;
    });

    pageTexts.push(tokens.join(" ").replace(/[ \t]+\n/g, "\n"));
  }

  return pageTexts.join("\n\n").trim();
};

const isPdfSourceFile = (file) =>
  Boolean(file) && (file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf"));

const getSourceLabelForFile = (file) => {
  if (isPdfSourceFile(file)) return "PDF";
  return file.name.toLowerCase().endsWith(".eml") ? "email" : "text file";
};

const readSourceFileText = async (file) => {
  if (isPdfSourceFile(file)) return extractTextFromPdfFile(file);
  return file.text();
};

const AlphaWaterReceiptImport = () => {
  const navigate = useNavigate();
  const { recentlySelectedCompany } = useContext(Context);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [vendors, setVendors] = useState([]);
  const [companyUsers, setCompanyUsers] = useState([]);
  const [databaseItems, setDatabaseItems] = useState([]);
  const [products, setProducts] = useState([]);
  const [selectedVendorId, setSelectedVendorId] = useState("");
  const [selectedTechId, setSelectedTechId] = useState("");
  const [technicianMatch, setTechnicianMatch] = useState(null);
  const [rememberTechnician, setRememberTechnician] = useState(false);
  const [sourceFile, setSourceFile] = useState(null);
  const [bulkQueue, setBulkQueue] = useState([]);
  const [bulkIndex, setBulkIndex] = useState(0);
  const [bulkSavedCount, setBulkSavedCount] = useState(0);
  const [bulkSkippedReceiptIds, setBulkSkippedReceiptIds] = useState({});
  const [bulkQueueExpanded, setBulkQueueExpanded] = useState(false);
  const [sourcePreviewUrl, setSourcePreviewUrl] = useState("");
  const [parsing, setParsing] = useState(false);
  const [skipping, setSkipping] = useState(false);
  const [receiptLoading, setReceiptLoading] = useState(null);
  const [parseFeedback, setParseFeedback] = useState({
    type: "idle",
    title: "Upload a PDF, email file, or paste invoice text.",
    details: [],
  });
  const [receipt, setReceipt] = useState(blankParsedReceipt);
  const [lines, setLines] = useState([]);
  const [createItemModalOpen, setCreateItemModalOpen] = useState(false);
  const [creatingDatabaseItem, setCreatingDatabaseItem] = useState(false);
  const [updatingDatabaseItemCostIds, setUpdatingDatabaseItemCostIds] = useState({});
  const [databaseItemForm, setDatabaseItemForm] = useState(blankDatabaseItemForm);
  const [sourceInputKey, setSourceInputKey] = useState(0);
  const [pendingSaveOptions, setPendingSaveOptions] = useState(null);

  const selectedVendor = vendors.find((vendor) => vendor.id === selectedVendorId) || null;
  const creditReview = hasAlphaCreditAmounts(receipt, lines);
  const technicianOptions = useMemo(
    () =>
      companyUsers
        .map((user) => {
          const userId = getCompanyUserId(user);
          const userName = getCompanyUserDisplayName(user) || user.email || "Technician";

          return {
            ...user,
            id: user.id || userId,
            userId,
            userName,
            value: userId,
            label: userName,
            searchText: [userName, user.email, user.phoneNumber, user.phone, userId].filter(Boolean).join(" "),
          };
        })
        .sort((firstUser, secondUser) => firstUser.label.localeCompare(secondUser.label)),
    [companyUsers]
  );
  const selectedTech =
    technicianOptions.find((user) => user.value === selectedTechId || user.userId === selectedTechId || user.id === selectedTechId) ||
    null;
  const sourceFileName = sourceFile?.name || "";
  const bulkSkippedCount = Object.values(bulkSkippedReceiptIds).filter(Boolean).length;
  const isBulkImport = bulkQueue.length > 1;
  const isFinalBulkReceipt = isBulkImport && bulkIndex >= bulkQueue.length - 1;
  const selectedSourceCount = isBulkImport ? bulkQueue.length : sourceFile ? 1 : 0;
  const hasReceiptToSkip = Boolean(
    sourceFile ||
    String(receipt.invoiceNum || "").trim() ||
    String(receipt.rawText || "").trim() ||
    lines.length
  );
  const canSkipReceipt = hasReceiptToSkip && !loading && !parsing && !saving && !skipping;
  const feedbackClass =
    parseFeedback.type === "success"
      ? "border-emerald-200 bg-emerald-50 text-emerald-900"
      : parseFeedback.type === "error"
        ? "border-red-200 bg-red-50 text-red-900"
        : parseFeedback.type === "warning"
          ? "border-amber-200 bg-amber-50 text-amber-900"
          : "border-blue-200 bg-blue-50 text-blue-900";

  useEffect(() => {
    const loadSelectors = async () => {
      if (!recentlySelectedCompany) return;

      setLoading(true);
      try {
        const [vendorList, usersSnap, databaseSnap, productSnap] = await Promise.all([
          fetchCompanyVendors(db, recentlySelectedCompany),
          getDocs(query(collection(db, "companies", recentlySelectedCompany, "companyUsers"))),
          getDocs(query(collection(db, "companies", recentlySelectedCompany, "settings", "dataBase", "dataBase"), orderBy("name"))),
          getDocs(query(productCatalogCollectionRef(db, recentlySelectedCompany), orderBy("commonName"))),
        ]);

        const users = usersSnap.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }));
        const items = databaseSnap.docs.map((docSnap) => ({ ...docSnap.data(), id: docSnap.id })).filter(row => !isMergedCatalogRecord(row));
        const productItems = productSnap.docs.map((docSnap) => ({ ...docSnap.data(), id: docSnap.id })).filter(row => !isMergedCatalogRecord(row));
        const alphaVendor =
          vendorList.find((vendor) => normalizeKey(vendor.name).includes("alphawatersystems")) ||
          vendorList.find((vendor) => normalizeKey(vendor.name).includes("alpha")) ||
          vendorList[0] ||
          null;
        const defaultTech = findMatchingCompanyUser(DEFAULT_PURCHASE_TECH_NAME, users);

        setVendors(vendorList);
        setCompanyUsers(users);
        setDatabaseItems(items.map((item) => {
          const product = findLinkedProductForVendorItem(item, productItems);
          return product ? { ...item, billingRate: getProductSellPriceCents(product), sellPrice: getProductSellPriceCents(product) } : item;
        }));
        setProducts(productItems);
        setSelectedVendorId(alphaVendor?.id || "");
        setSelectedTechId((currentTechId) => currentTechId || getCompanyUserId(defaultTech));
      } catch (error) {
        console.error("Error loading receipt import selectors:", error);
        toast.error(userFacingErrorMessage(error, "Could not load receipt selectors"));
      } finally {
        setLoading(false);
      }
    };

    loadSelectors();
  }, [recentlySelectedCompany]);

  useEffect(() => {
    if (!sourceFile) {
      setSourcePreviewUrl("");
      return undefined;
    }

    const nextPreviewUrl = URL.createObjectURL(sourceFile);
    setSourcePreviewUrl(nextPreviewUrl);

    return () => {
      URL.revokeObjectURL(nextPreviewUrl);
    };
  }, [sourceFile]);

  const lineTotals = useMemo(() => {
    const subtotal = lines.reduce((total, line) => total + dollarsFromText(line.amount), 0);
    const tax = dollarsFromText(receipt.tax);
    const enteredTotal = dollarsFromText(receipt.total);
    const total = subtotal && tax && (!enteredTotal || Math.abs(enteredTotal - subtotal) < 0.01)
      ? subtotal + tax
      : enteredTotal || subtotal + tax;

    return { subtotal, tax, total };
  }, [lines, receipt.tax, receipt.total]);
  const newDatabaseItemCount = useMemo(
    () => lines.filter((line) => !line.matchedItemId && line.createDatabaseItem).length,
    [lines]
  );
  const newProductCount = useMemo(
    () => lines.filter((line) => !line.matchedProductId && line.createProduct && (line.matchedItemId || line.createDatabaseItem)).length,
    [lines]
  );
  const databaseItemsById = useMemo(
    () => new Map(databaseItems.map((item) => [item.id, item])),
    [databaseItems]
  );
  const productsById = useMemo(
    () => new Map(products.map((product) => [product.id, product])),
    [products]
  );
  const databaseItemOptions = useMemo(
    () =>
      databaseItems.map((item) => {
        const name = item.name || item.description || item.sku || "Vendor Item";
        const sku = item.sku || "";
        const category = item.category || "";
        const subCategory = item.subCategory || "";
        const uom = item.UOM || item.uom || "";
        const description = item.description || "";
        const rateCents = databaseItemRateCents(item);

        return {
          value: item.id,
          label: [name, sku].filter(Boolean).join(" - "),
          name,
          sku,
          category,
          subCategory,
          uom,
          description,
          rateCents,
          searchText: [name, sku, category, subCategory, uom, description, item.id].filter(Boolean).join(" "),
        };
      }),
    [databaseItems]
  );
  const databaseItemOptionsById = useMemo(
    () => new Map(databaseItemOptions.map((option) => [option.value, option])),
    [databaseItemOptions]
  );
  const productOptions = useMemo(
    () =>
      products.map((product) => {
        const name = getProductDisplayName(product);
        const sellPriceCents = getProductSellPriceCents(product);

        return {
          value: product.id,
          label: name,
          name,
          category: product.category || "",
          uom: product.UOM || product.uom || "",
          sellPriceCents,
          searchText: productOptionSearchText(product),
        };
      }),
    [products]
  );
  const productOptionsById = useMemo(
    () => new Map(productOptions.map((option) => [option.value, option])),
    [productOptions]
  );
  const selectMenuPortalTarget = typeof document !== "undefined" ? document.body : null;

  const formatDatabaseItemOption = (option, meta) => {
    if (meta.context === "value") {
      return option.name;
    }

    const isSelected = meta.selectValue?.some((selected) => selected.value === option.value);

    return (
      <div>
        <p className={`font-semibold ${isSelected ? "text-white" : "text-slate-900"}`}>{option.name}</p>
        <p className={`text-xs ${isSelected ? "text-blue-100" : "text-slate-500"}`}>
          {[
            option.sku ? `SKU: ${option.sku}` : "",
            option.rateCents ? `Cost: ${moneyFromCents(option.rateCents)}` : "",
            option.category,
            option.uom ? `UOM: ${option.uom}` : "",
          ]
            .filter(Boolean)
            .join(" | ") || "No item details saved"}
        </p>
      </div>
    );
  };

  const formatProductOption = (option, meta) => {
    if (meta.context === "value") {
      return option.name;
    }

    const isSelected = meta.selectValue?.some((selected) => selected.value === option.value);

    return (
      <div>
        <p className={`font-semibold ${isSelected ? "text-white" : "text-slate-900"}`}>{option.name}</p>
        <p className={`text-xs ${isSelected ? "text-blue-100" : "text-slate-500"}`}>
          {[
            option.sellPriceCents ? `Sell: ${moneyFromCents(option.sellPriceCents)}` : "",
            option.category,
            option.uom ? `UOM: ${option.uom}` : "",
          ]
            .filter(Boolean)
            .join(" | ") || "No product details saved"}
        </p>
      </div>
    );
  };

  const buildParseFeedback = (parsed, sourceLabel, extractedText = "") => {
    const details = [];
    const lineCount = parsed.lines?.length || 0;

    details.push(parsed.invoiceNum ? `Invoice number: ${parsed.invoiceNum}` : "Invoice number was not found.");
    details.push(parsed.invoiceDate ? `Invoice date: ${parsed.invoiceDate.toLocaleDateString()}` : "Invoice date was not found.");
    details.push(`${lineCount} line item${lineCount === 1 ? "" : "s"} found.`);
    if (parsed.subtotal || parsed.tax || parsed.total) {
      details.push(
        `Totals: subtotal ${parsed.subtotal ? money(parsed.subtotal) : "missing"}, tax ${parsed.tax ? money(parsed.tax) : "missing"
        }, total ${parsed.total ? money(parsed.total) : "missing"}`
      );
    } else {
      details.push("Subtotal, tax, and total were not found.");
    }
    if (sourceLabel === "PDF" && !String(extractedText || "").trim()) {
      details.push("The PDF did not return selectable text. It may be image-only/scanned.");
    }

    return {
      type: lineCount && parsed.invoiceNum ? "success" : lineCount ? "warning" : "error",
      title: lineCount
        ? `Parsed ${sourceLabel} invoice. Review before saving.`
        : `Could not find line items in the ${sourceLabel}.`,
      details,
    };
  };

  const applyParsedReceipt = async (parsed, sourceLabel = "text", extractedText = "", parseContext = {}) => {
    const parsedTechName = String(parsed.parsedTechnicianName || "").trim();
    let match = null;
    if (parsedTechName) {
      try {
        match = await emailReceiptRequest(recentlySelectedCompany, "manualTechnicianMatch", { spelling: parsedTechName });
      } catch {
        match = { technician: { id: "", reason: "Saved aliases could not be checked. Select the technician for this receipt.", suggestions: [] } };
      }
    }
    setTechnicianMatch(match && { ...match, spelling: parsedTechName });
    setRememberTechnician(false);
    const itemsForMatching = parseContext.databaseItems || databaseItems;
    const productsForMatching = parseContext.products || products;
    let parsedNotes = "";
    parsedNotes = appendNote(parsedNotes, parsed.poNumber ? `Alpha Water PO #: ${parsed.poNumber}` : "");
    parsedNotes = appendNote(
      parsedNotes,
      parsedTechName && !match?.technician?.id ? `PO#: ${parsedTechName}` : ""
    );
    const hydratedLines = (parsed.lines || []).map((line) => {
      const match = findMatchingItem(line, itemsForMatching);
      const productLink = vendorItemProductLink(match || line, productsForMatching);
      return {
        ...line,
        matchedItemId: match?.id || "",
        createDatabaseItem: !match,
        matchedProductId: productLink.productId,
        createProduct: !productLink.productId,
        productName: productLink.productName || getProductDisplayName(line),
        billable: Boolean(match?.billable),
        billingRate: match?.billingRate != null ? String(Number(match.billingRate) / 100) : "",
        category: match?.category || line.category,
      };
    });

    setReceipt({
      invoiceNum: parsed.invoiceNum || "",
      creditDocument: hasAlphaCreditAmounts(parsed, parsed.lines || []),
      invoiceDate: parsed.invoiceDate ? parsed.invoiceDate.toISOString().slice(0, 10) : "",
      vendorName: parsed.vendorName || "Alpha Water Systems, Inc.",
      notes: parsedNotes,
      subtotal: parsed.subtotal || "",
      tax: parsed.tax || "",
      total: parsed.total || "",
      rawText: parsed.rawText || "",
    });
    const defaultTech = findMatchingCompanyUser(DEFAULT_PURCHASE_TECH_NAME, companyUsers);
    setSelectedTechId(parsedTechName ? match?.technician?.id || "" : getCompanyUserId(defaultTech));
    setLines(hydratedLines);
    const nextFeedback = buildParseFeedback({ ...parsed, lines: hydratedLines }, sourceLabel, extractedText);
    if (parseContext.total > 1) {
      nextFeedback.details = [
        `Bulk receipt ${parseContext.index + 1} of ${parseContext.total}: ${parseContext.fileName}`,
        ...nextFeedback.details,
      ];
    }
    setParseFeedback(nextFeedback);
  };

  const handleRawTextChange = (value) => {
    setReceipt((prev) => ({ ...prev, rawText: value }));
  };

  const handleParse = async () => {
    setParsing(true);
    try {
      const parsed = parseAlphaWaterInvoiceText(receipt.rawText);
      await applyParsedReceipt(parsed, "pasted text", receipt.rawText);
    } finally {
      setParsing(false);
    }
  };

  const parseSourceFile = async (file, parseContext = {}) => {
    if (!file) return;

    const total = parseContext.total || 1;
    const index = parseContext.index || 0;
    const bulkSuffix = total > 1 ? ` (${index + 1} of ${total})` : "";

    setSourceFile(file);
    setReceipt(blankParsedReceipt);
    setTechnicianMatch(null);
    setRememberTechnician(false);
    setLines([]);
    setCreateItemModalOpen(false);
    setDatabaseItemForm(blankDatabaseItemForm);
    setParsing(true);
    setReceiptLoading({
      fileName: file.name,
      index,
      total,
    });
    setParseFeedback({
      type: "info",
      title: `Reading ${file.name}${bulkSuffix}...`,
      details: ["Extracting invoice text and looking for Alpha Water line items."],
    });

    try {
      const sourceLabel = getSourceLabelForFile(file);
      const text = await readSourceFileText(file);
      const parsed = parseAlphaWaterInvoiceText(text);
      await applyParsedReceipt(parsed, sourceLabel, text, { ...parseContext, fileName: file.name });
      if (parsed.lines?.length) {
        toast.success(`Found ${parsed.lines.length} line item${parsed.lines.length === 1 ? "" : "s"}`);
      } else {
        toast.error("No line items found");
      }
    } catch (error) {
      console.error("Error parsing Alpha Water upload:", error);
      setParseFeedback({
        type: "error",
        title: "Could not read this upload.",
        details: [
          total > 1 ? `Bulk receipt ${index + 1} of ${total}: ${file.name}` : "",
          error?.message || "The file could not be parsed.",
          "Try the original Alpha Water email/PDF, or paste the invoice text below and parse again.",
        ].filter(Boolean),
      });
      toast.error(userFacingErrorMessage(error, "Could not parse upload"));
    } finally {
      setParsing(false);
      setReceiptLoading(null);
    }
  };

  const handleFileChange = async (event) => {
    const files = Array.from(event.target.files || []);
    if (!files.length) return;

    const nextQueue =
      files.length > 1
        ? files.map((file) => ({
          id: `${file.name}-${file.lastModified}-${uuidv4()}`,
          file,
        }))
        : [];

    setBulkQueue(nextQueue);
    setBulkIndex(0);
    setBulkSavedCount(0);
    setBulkSkippedReceiptIds({});
    setBulkQueueExpanded(false);
    await parseSourceFile(files[0], { index: 0, total: files.length });
  };

  const updateLine = (lineId, updates) => {
    setLines((prev) =>
      prev.map((line) => {
        if (line.id !== lineId) return line;
        const nextLine = { ...line, ...updates };
        if (updates.matchedItemId !== undefined) {
          const match = databaseItemsById.get(updates.matchedItemId);
          if (match) {
            const productLink = vendorItemProductLink(match, products);
            return {
              ...hydrateLineFromDatabaseItem(nextLine, match),
              matchedProductId: productLink.productId,
              createProduct: !productLink.productId,
              productName: productLink.productName || getProductDisplayName(match),
            };
          }

          nextLine.createDatabaseItem = updates.createDatabaseItem !== undefined ? updates.createDatabaseItem : true;
          nextLine.billable = updates.billable !== undefined ? updates.billable : false;
          nextLine.billingRate = updates.billingRate !== undefined ? updates.billingRate : "";
          nextLine.matchedProductId = "";
          nextLine.createProduct = true;
          nextLine.productName = nextLine.name || "";
        }
        if (updates.matchedProductId !== undefined) {
          const product = productsById.get(updates.matchedProductId);
          nextLine.createProduct = product ? false : updates.createProduct !== undefined ? updates.createProduct : true;
          nextLine.productName = product ? getProductDisplayName(product) : nextLine.productName || nextLine.name || "";
        }
        if (
          updates.amount === undefined &&
          (updates.quantity !== undefined || updates.unitPrice !== undefined)
        ) {
          nextLine.amount = calculatedLineAmount(nextLine.quantity, nextLine.unitPrice);
        }
        return nextLine;
      })
    );
  };

  const removeLine = (lineId) => {
    setLines((prev) => prev.filter((line) => line.id !== lineId));
  };

  const addLine = () => {
    setLines((prev) => [
      ...prev,
      {
        id: `manual_${uuidv4()}`,
        rowNumber: prev.length + 1,
        sku: "",
        name: "",
        description: "",
        quantity: "1",
        uom: "ea",
        lotSerial: "",
        unitPrice: "",
        amount: "",
        taxable: true,
        billable: false,
        billingRate: "",
        category: "Misc",
        matchedItemId: "",
        createDatabaseItem: true,
        matchedProductId: "",
        createProduct: true,
        productName: "",
      },
    ]);
  };

  const openCreateItemModal = (line) => {
    const selectedProduct = productsById.get(line.matchedProductId) || null;
    const defaultBillingRate = line.billingRate || line.unitPrice || "";
    setDatabaseItemForm({
      lineId: line.id,
      name: line.name || line.sku || "Alpha Water Item",
      description: line.description || line.name || "",
      sku: line.sku || "",
      uom: normalizedDatabaseUom(line.uom),
      category: line.category || inferCategory(`${line.sku} ${line.name}`),
      subCategory: "Misc",
      size: "",
      color: "",
      rate: line.unitPrice || "",
      billable: Boolean(line.billable),
      billingRate: defaultBillingRate,
      matchedProductId: selectedProduct?.id || "",
      createProduct: !selectedProduct && line.createProduct !== false,
      productName: getProductDisplayName(selectedProduct || line),
      productAvailability: line.productAvailability,
      productSellPrice: defaultBillingRate,
      shareProductSellPrice: true,
    });
    setCreateItemModalOpen(true);
  };

  const closeCreateItemModal = () => {
    if (creatingDatabaseItem) return;
    setCreateItemModalOpen(false);
    setDatabaseItemForm(blankDatabaseItemForm);
  };

  const resetCreateItemModal = () => {
    setCreateItemModalOpen(false);
    setDatabaseItemForm(blankDatabaseItemForm);
  };

  const updateDatabaseItemForm = (updates) => {
    setDatabaseItemForm((prev) => {
      const next = { ...prev, ...updates };
      const shareProductSellPrice = updates.shareProductSellPrice ?? prev.shareProductSellPrice;

      if (updates.billingRate !== undefined && shareProductSellPrice) {
        next.productSellPrice = updates.billingRate;
      }

      if (updates.billingRate !== undefined) {
        next.billable = true;
      }

      if (updates.shareProductSellPrice === true) {
        next.productSellPrice = next.billingRate;
      }

      return next;
    });
  };

  const createDatabaseItemFromModal = async () => {
    if (creditReview) return toast.error(creditReviewMessage);
    if (!databaseItemForm.name.trim()) {
      toast.error("Item name is required.");
      return;
    }
    if (!recentlySelectedCompany) {
      toast.error("Select a company before creating an item.");
      return;
    }

    setCreatingDatabaseItem(true);
    try {
      const catalogBatch = createReceiptBatch(db);
      const itemId = "com_sett_db_" + uuidv4();
      let linkedProduct = productsById.get(databaseItemForm.matchedProductId) || null;
      const now = new Date();
      let item = {
        UOM: normalizedDatabaseUom(databaseItemForm.uom),
        id: itemId,
        billable: Boolean(databaseItemForm.billable),
        category: databaseItemForm.category || "Misc",
        color: databaseItemForm.color || "",
        dateUpdated: now,
        description: databaseItemForm.description || databaseItemForm.name,
        name: databaseItemForm.name.trim(),
        rate: centsFromDollars(databaseItemForm.rate),
        size: databaseItemForm.size || "",
        sku: databaseItemForm.sku || "",
        storeName: selectedVendor?.name || "",
        subCategory: databaseItemForm.subCategory || "Misc",
        timesPurchased: 0,
        venderId: selectedVendor?.id || "",
        vendorId: selectedVendor?.id || "",
        billingRate: centsFromDollars(databaseItemForm.billingRate || databaseItemForm.rate),
        sellPrice: centsFromDollars(databaseItemForm.billingRate || databaseItemForm.rate),
        tracking: "",
      };

      const productSellPrice = databaseItemForm.shareProductSellPrice
        ? databaseItemForm.billingRate
        : databaseItemForm.productSellPrice;

      let createdProduct = false;
      if (!linkedProduct && databaseItemForm.createProduct) {
        const productId = "com_prod_" + uuidv4();
        linkedProduct = buildProductFromVendorItem({
          productId,
          vendorItem: item,
          overrides: {
            ...databaseItemForm.productAvailability,
            name: databaseItemForm.productName || databaseItemForm.name,
            sellPrice: centsFromDollars(productSellPrice || databaseItemForm.billingRate),
          },
          source: "alphaWaterReceiptModal",
          now,
        });
        catalogBatch.set(productCatalogDocRef(db, recentlySelectedCompany, productId), linkedProduct);
        createdProduct = true;
      } else if (linkedProduct) {
        catalogBatch.update(productCatalogDocRef(db, recentlySelectedCompany, linkedProduct.id), {
          storeItems: arrayUnion(item.name),
          storeItemsIds: arrayUnion(itemId),
          vendorItemIds: arrayUnion(itemId),
          dateUpdated: now,
          updatedAt: now,
        });
      }

      if (linkedProduct) {
        item = {
          ...item,
          ...buildVendorItemProductPatch(linkedProduct, now),
        };
      }

      catalogBatch.set(doc(db, "companies", recentlySelectedCompany, "settings", "dataBase", "dataBase", itemId), item);
      await catalogBatch.commit();
      if (createdProduct) setProducts((prev) => [...prev, linkedProduct].sort((a, b) => getProductDisplayName(a).localeCompare(getProductDisplayName(b))));

      setDatabaseItems((prev) => [...prev, item].sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""))));
      setLines((prev) =>
        prev.map((line) =>
          line.id === databaseItemForm.lineId
            ? {
              ...hydrateLineFromDatabaseItem(line, item),
              matchedProductId: linkedProduct?.id || "",
              createProduct: false,
              productName: linkedProduct ? getProductDisplayName(linkedProduct) : line.productName || item.name,
            }
            : line
        )
      );
      toast.success("Vendor item created and row updated");
      resetCreateItemModal();
    } catch (error) {
      console.error("Error creating vendor item from receipt import:", error);
      toast.error(userFacingErrorMessage(error, "Could not create vendor item"));
    } finally {
      setCreatingDatabaseItem(false);
    }
  };

  const setDatabaseItemCostUpdating = (lineId, isUpdating) => {
    setUpdatingDatabaseItemCostIds((current) => ({
      ...current,
      [lineId]: isUpdating,
    }));
  };

  const updateDatabaseItemCostFromLine = async (line) => {
    if (creditReview) return toast.error(creditReviewMessage);
    const databaseItem = databaseItemsById.get(line.matchedItemId);
    const priceChange = getLinePriceChange(line, databaseItem);

    if (!recentlySelectedCompany || !databaseItem || !priceChange) {
      toast.error("No vendor item price update is available for this line.");
      return;
    }

    setDatabaseItemCostUpdating(line.id, true);
    try {
      const updates = {
        rate: priceChange.nextRateCents,
        dateUpdated: new Date(),
      };

      await updateDoc(
        doc(db, "companies", recentlySelectedCompany, "settings", "dataBase", "dataBase", databaseItem.id),
        updates
      );

      setDatabaseItems((prev) =>
        prev.map((item) => (item.id === databaseItem.id ? { ...item, ...updates } : item))
      );
      toast.success("Vendor item cost updated");
    } catch (error) {
      console.error("Error updating vendor item cost from receipt import:", error);
      toast.error(userFacingErrorMessage(error, "Could not update vendor item cost"));
    } finally {
      setDatabaseItemCostUpdating(line.id, false);
    }
  };

  const resetImportForm = ({ clearBulkQueue = true } = {}) => {
    if (clearBulkQueue) {
      setBulkQueue([]);
      setBulkIndex(0);
      setBulkSavedCount(0);
      setBulkSkippedReceiptIds({});
    }
    setBulkQueueExpanded(false);
    setSourceFile(null);
    setSourceInputKey((current) => current + 1);
    setReceipt(blankParsedReceipt);
    setTechnicianMatch(null);
    setRememberTechnician(false);
    setLines([]);
    setParseFeedback({
      type: "idle",
      title: "Upload a PDF, email file, or paste invoice text.",
      details: [],
    });
    setCreateItemModalOpen(false);
    setDatabaseItemForm(blankDatabaseItemForm);
  };

  const parseQueuedSourceFile = async (
    nextIndex,
    queue = bulkQueue,
    nextDatabaseItems = databaseItems,
    nextProducts = products
  ) => {
    const nextQueueItem = queue[nextIndex];
    if (!nextQueueItem) return false;

    setBulkIndex(nextIndex);
    await parseSourceFile(nextQueueItem.file, {
      index: nextIndex,
      total: queue.length,
      databaseItems: nextDatabaseItems,
      products: nextProducts,
    });
    return true;
  };

  const clearBulkImport = () => {
    if (saving || parsing) return;
    resetImportForm();
  };

  const skipCurrentReceipt = async () => {
    if (!canSkipReceipt) return;

    setSkipping(true);
    setPendingSaveOptions(null);
    setCreateItemModalOpen(false);
    setDatabaseItemForm(blankDatabaseItemForm);

    try {
      if (isBulkImport) {
        const currentQueueItem = bulkQueue[bulkIndex];
        const currentAlreadySkipped = Boolean(currentQueueItem && bulkSkippedReceiptIds[currentQueueItem.id]);
        const nextSkippedCount = currentQueueItem && !currentAlreadySkipped
          ? bulkSkippedCount + 1
          : bulkSkippedCount;
        const nextIndex = bulkIndex + 1;

        if (currentQueueItem) {
          setBulkSkippedReceiptIds((current) => ({
            ...current,
            [currentQueueItem.id]: true,
          }));
        }

        if (nextIndex < bulkQueue.length) {
          toast.success(`Receipt skipped. Loading ${nextIndex + 1} of ${bulkQueue.length}.`);
          await parseQueuedSourceFile(nextIndex);
        } else {
          toast.success(
            `Bulk import complete. ${bulkSavedCount} receipt${bulkSavedCount === 1 ? "" : "s"} created, ${nextSkippedCount} skipped.`
          );
          resetImportForm();
        }
        return;
      }

      toast.success("Receipt skipped. Ready for another.");
      resetImportForm();
    } finally {
      setSkipping(false);
    }
  };

  const requestSaveReceipt = (options = {}) => {
    if (recentlySelectedCompany !== customAlphaCompanyId) {
      toast.error("This importer is only enabled for Murdock Pool Service.");
      return;
    }
    if (creditReview) return toast.error(creditReviewMessage);
    if (!receipt.invoiceNum.trim()) {
      toast.error("Invoice number is required.");
      return;
    }
    if (!selectedVendor) {
      toast.error("Select a vendor before saving.");
      return;
    }
    if (!lines.length) {
      toast.error("Add at least one line item.");
      return;
    }

    setPendingSaveOptions(options);
  };

  const closeSaveConfirmation = () => {
    if (saving) return;
    setPendingSaveOptions(null);
  };

  const confirmSaveReceipt = async () => {
    const options = pendingSaveOptions || {};
    setPendingSaveOptions(null);
    await saveReceipt(options);
  };

  const saveReceipt = async ({ addAnother = false } = {}) => {
    if (recentlySelectedCompany !== customAlphaCompanyId) {
      toast.error("This importer is only enabled for Murdock Pool Service.");
      return;
    }
    if (creditReview) return toast.error(creditReviewMessage);
    if (!receipt.invoiceNum.trim()) return toast.error("Invoice number is required.");
    if (!selectedVendor) return toast.error("Select a vendor before saving.");
    if (!lines.length) return toast.error("Add at least one line item.");

    setSaving(true);
    try {
      const batch = createReceiptBatch(db);
      const receiptId = "com_rec_" + uuidv4();
      const receiptDate = receipt.invoiceDate ? new Date(`${receipt.invoiceDate}T12:00:00`) : new Date();
      const purchasedItemIds = [];
      const pdfUrlList = [];
      const createdDatabaseItems = [];
      const createdProducts = [];
      let databaseItemsForNextReceipt = databaseItems;
      let productsForNextReceipt = products;
      const receiptNoteParts = String(receipt.notes || "")
        .split(/\r?\n/)
        .map((note) => note.trim())
        .filter(Boolean);
      const importedSourceNote = `Imported from ${sourceFileName || receipt.invoiceNum || "Alpha Water import"}`;

      if (sourceFile) {
        const fileRef = ref(
          storage,
          `companies/${recentlySelectedCompany}/receipts/${receiptId}/${Date.now()}-${sourceFile.name}`
        );
        await uploadBytes(fileRef, sourceFile);
        pdfUrlList.push(await getDownloadURL(fileRef));
      }

      for (const line of lines) {
        let databaseItem = databaseItems.find((item) => item.id === line.matchedItemId) || null;
        let itemId = databaseItem?.id || "";
        let databaseItemWasCreated = false;
        const now = new Date();

        if (!databaseItem && line.createDatabaseItem) {
          itemId = "com_sett_db_" + uuidv4();
          databaseItem = {
            UOM: normalizedDatabaseUom(line.uom),
            id: itemId,
            billable: Boolean(line.billable),
            category: line.category || inferCategory(line.name),
            color: "",
            dateUpdated: new Date(),
            description: line.description || line.name || "",
            name: line.name || line.sku || "Alpha Water Item",
            rate: centsFromDollars(line.unitPrice),
            size: "",
            sku: line.sku || "",
            storeName: selectedVendor.name || "",
            subCategory: "Misc",
            timesPurchased: 0,
            venderId: selectedVendor.id || "",
            vendorId: selectedVendor.id || "",
            billingRate: centsFromDollars(line.billingRate || line.unitPrice),
            sellPrice: centsFromDollars(line.billingRate || line.unitPrice),
            tracking: "",
          };
          databaseItemWasCreated = true;
        }

        const existingProductId = databaseItem?.productId || databaseItem?.genericItemId || line.matchedProductId || "";
        let linkedProduct = productsForNextReceipt.find((product) => product.id === existingProductId) || null;

        if (!linkedProduct && line.createProduct && databaseItem && itemId) {
          const productId = "com_prod_" + uuidv4();
          linkedProduct = buildProductFromVendorItem({
            productId,
            vendorItem: { ...databaseItem, id: itemId },
            overrides: {
              ...line.productAvailability,
              name: line.productName || databaseItem.name || line.name,
              sellPrice: centsFromDollars(line.billingRate || line.unitPrice || ""),
            },
            source: "alphaWaterEmailImport",
            now,
          });

          batch.set(
            productCatalogDocRef(db, recentlySelectedCompany, productId),
            linkedProduct
          );
          createdProducts.push(linkedProduct);
          productsForNextReceipt = [...productsForNextReceipt, linkedProduct];
        } else if (linkedProduct && itemId) {
          batch.update(productCatalogDocRef(db, recentlySelectedCompany, linkedProduct.id), {
            storeItems: arrayUnion(databaseItem?.name || line.name || itemId),
            storeItemsIds: arrayUnion(itemId),
            vendorItemIds: arrayUnion(itemId),
            dateUpdated: now,
            updatedAt: now,
          });
        }

        const vendorItemAlreadyLinkedToProduct =
          linkedProduct && (databaseItem?.productId === linkedProduct.id || databaseItem?.genericItemId === linkedProduct.id);

        if (linkedProduct && databaseItem) {
          databaseItem = {
            ...databaseItem,
            ...buildVendorItemProductPatch(linkedProduct, now),
          };
        }

        if (databaseItemWasCreated && databaseItem) {
          batch.set(
            doc(db, "companies", recentlySelectedCompany, "settings", "dataBase", "dataBase", itemId),
            databaseItem
          );
          createdDatabaseItems.push(databaseItem);
          databaseItemsForNextReceipt = [...databaseItemsForNextReceipt, databaseItem];
        } else if (linkedProduct && itemId && !vendorItemAlreadyLinkedToProduct) {
          batch.update(
            doc(db, "companies", recentlySelectedCompany, "settings", "dataBase", "dataBase", itemId),
            buildVendorItemProductPatch(linkedProduct, now)
          );
        }

        const purchaseId = "comp_pi_" + uuidv4();
        purchasedItemIds.push(purchaseId);

        batch.set(doc(db, "companies", recentlySelectedCompany, "purchasedItems", purchaseId), {
          id: purchaseId,
          receiptId,
          invoiceNum: receipt.invoiceNum.trim(),
          venderId: selectedVendor.id || "",
          venderName: selectedVendor.name || "",
          vendorId: selectedVendor.id || "",
          vendorName: selectedVendor.name || "",
          techId: selectedTech?.userId || selectedTech?.id || "",
          techName: getCompanyUserDisplayName(selectedTech),
          itemId,
          dbItemId: itemId,
          dataBaseItemId: itemId,
          name: databaseItem?.name || line.name || line.sku || "Purchased Item",
          category: databaseItem?.category || line.category || inferCategory(`${line.sku} ${line.name}`),
          subCategory: databaseItem?.subCategory || "Misc",
          price: centsFromDollars(line.unitPrice),
          quantityString: String(line.quantity || "1"),
          date: receiptDate,
          billable: Boolean(line.billable),
          productId: linkedProduct?.id || "",
          productName: linkedProduct ? getProductDisplayName(linkedProduct) : "",
          genericItemId: linkedProduct?.id || "",
          genericItemName: linkedProduct ? getProductDisplayName(linkedProduct) : "",
          invoiced: false,
          returned: false,
          status: line.billable ? "Needs invoice" : "Non-billable",
          customerId: "",
          customerName: "",
          sku: databaseItem?.sku || line.sku || "",
          lotSerial: line.lotSerial || "",
          notes: [
            ...receiptNoteParts,
            line.lotSerial ? `Lot/Serial: ${line.lotSerial}` : "",
            importedSourceNote,
          ]
            .filter(Boolean)
            .join(" | "),
          jobId: "",
          workOrderId: "",
          assignedJobId: "",
          assignedToJob: false,
          assignmentStatus: "unassigned",
          billingOwner: "purchasedItem",
          jobBillingStatus: "",
          jobBillable: false,
          jobBillingRate: 0,
          billingRate: centsFromDollars(line.billingRate || line.unitPrice),
          source: "alphaWaterEmailImport",
          taxable: Boolean(line.taxable),
        });
      }

      const saveSubtotal = dollarsFromText(receipt.subtotal) || lineTotals.subtotal;
      const saveTax = dollarsFromText(receipt.tax) || lineTotals.tax;
      const enteredTotal = dollarsFromText(receipt.total);
      const saveTotal = saveSubtotal && saveTax && (!enteredTotal || Math.abs(enteredTotal - saveSubtotal) < 0.01)
        ? saveSubtotal + saveTax
        : enteredTotal || lineTotals.total;

      batch.set(doc(db, "companies", recentlySelectedCompany, "receipts", receiptId), {
        id: receiptId,
        invoiceNum: receipt.invoiceNum.trim(),
        date: receiptDate,
        storeId: selectedVendor.id || "",
        storeName: selectedVendor.name || "",
        tech: getCompanyUserDisplayName(selectedTech),
        techId: selectedTech?.userId || selectedTech?.id || "",
        purchasedItemIds,
        numberOfItems: purchasedItemIds.length,
        cost: centsFromDollars(saveSubtotal),
        costAfterTax: centsFromDollars(saveTotal),
        tax: centsFromDollars(saveTax),
        notes: receipt.notes || "",
        pdfUrlList,
        source: "alphaWaterEmailImport",
        rawVendorName: receipt.vendorName || "",
        ...(technicianMatch?.spelling ? { alphaTechnicianSpelling: technicianMatch.spelling } : {}),
        ...(technicianMatch?.aliasKey && technicianMatch.technician.id === selectedTechId
          ? { emailTechnicianAliasKey: technicianMatch.aliasKey } : {}),
      });

      await batch.commit();
      if (rememberTechnician) {
        try {
          await emailReceiptRequest(recentlySelectedCompany, "rememberManualTechnician", { receiptId });
        } catch (error) {
          toast.error(`Receipt saved. ${userFacingErrorMessage(error, "Update the spelling in Technician Aliases.")}`);
        }
      }

      if (createdDatabaseItems.length) {
        setDatabaseItems((prev) => {
          const existingIds = new Set(prev.map((item) => item.id));
          const mergedItems = [
            ...prev,
            ...createdDatabaseItems.filter((item) => !existingIds.has(item.id)),
          ];
          return mergedItems.sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
        });
      }

      if (createdProducts.length) {
        setProducts((prev) => {
          const existingIds = new Set(prev.map((product) => product.id));
          const mergedProducts = [
            ...prev,
            ...createdProducts.filter((product) => !existingIds.has(product.id)),
          ];
          return mergedProducts.sort((a, b) => getProductDisplayName(a).localeCompare(getProductDisplayName(b)));
        });
      }

      if (isBulkImport) {
        const nextSavedCount = bulkSavedCount + 1;
        const nextIndex = bulkIndex + 1;
        setBulkSavedCount(nextSavedCount);

        if (nextIndex < bulkQueue.length) {
          toast.success(`Receipt saved. Loading ${nextIndex + 1} of ${bulkQueue.length}.`);
          await parseQueuedSourceFile(nextIndex, bulkQueue, databaseItemsForNextReceipt, productsForNextReceipt);
        } else {
          toast.success(
            `Bulk import complete. ${nextSavedCount} receipt${nextSavedCount === 1 ? "" : "s"} created${bulkSkippedCount ? `, ${bulkSkippedCount} skipped` : ""}.`
          );
          resetImportForm();
        }
      } else if (addAnother) {
        toast.success("Receipt created. Ready for the next one.");
        resetImportForm();
      } else {
        toast.success("Receipt created");
        navigate(`/company/receipts/detail/${receiptId}`);
      }
    } catch (error) {
      console.error("Error saving Alpha Water receipt:", error);
      toast.error(userFacingErrorMessage(error, "Failed to save receipt"));
    } finally {
      setSaving(false);
    }
  };

  if (recentlySelectedCompany !== customAlphaCompanyId) {
    return (
      <div className="min-h-screen bg-gray-50 p-6">
        <div className="mx-auto max-w-3xl rounded-lg border border-gray-200 bg-white p-6 shadow-sm">
          <h1 className="text-xl font-bold text-gray-900">Custom Receipt Import</h1>
          <p className="mt-2 text-gray-600">This page is not enabled for the selected company.</p>
        </div>
      </div>
    );
  }

  return (
    <AlphaReceiptWorkspace title="Alpha Water Receipt Import"
      description="Review parsed invoice fields before creating the receipt."
      backLink={{ to: "/company/purchased-items", label: "Purchases" }}>

        {creditReview && <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
          <p className="font-semibold">Needs Credit Review</p>
          <p>{creditReviewMessage}</p>
        </div>}
        <section className={alphaReceiptPanel} aria-label="Receipt fields">
          <h2 className="text-lg font-bold text-gray-900">Receipt Fields</h2>
          <div className={`mt-4 ${alphaReceiptFields}`}>
            <label className="text-sm font-semibold text-gray-700 xl:col-span-2">
              Invoice #
              <input
                value={receipt.invoiceNum}
                onChange={(event) => setReceipt((prev) => ({ ...prev, invoiceNum: event.target.value }))}
                className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 font-normal"
              />
            </label>
            <label className="text-sm font-semibold text-gray-700 xl:col-span-2">
              Date
              <input
                type="date"
                value={receipt.invoiceDate}
                onChange={(event) => setReceipt((prev) => ({ ...prev, invoiceDate: event.target.value }))}
                className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 font-normal"
              />
            </label>
            <label className="text-sm font-semibold text-gray-700 xl:col-span-4">
              Vendor
              <select
                value={selectedVendorId}
                onChange={(event) => setSelectedVendorId(event.target.value)}
                className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 font-normal"
              >
                <option value="">Select vendor</option>
                {vendors.map((vendor) => (
                  <option key={vendor.id} value={vendor.id}>
                    {vendor.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="text-sm font-semibold text-gray-700 xl:col-span-4">
              <p>Technician</p>
              <div className="mt-1 font-normal">
                <Select
                  value={selectedTech}
                  options={technicianOptions}
                  onChange={(option) => {
                    setSelectedTechId(option ? getCompanyUserId(option) : "");
                    setRememberTechnician(false);
                  }}
                  isClearable
                  isSearchable
                  placeholder="Select a Tech"
                  noOptionsMessage={() => "No technicians found"}
                  filterOption={(option, inputValue) =>
                    option.data.searchText.toLowerCase().includes(inputValue.toLowerCase())
                  }
                  theme={selectTheme}
                  styles={selectStyles}
                />
              </div>
              {technicianMatch && (
                <div className="mt-2 space-y-2 text-xs font-normal text-slate-700">
                  <p>Alpha Water PO # <strong>{technicianMatch.spelling}</strong>
                    {technicianMatch.technician.reason && <> · {technicianMatch.technician.reason}</>}
                  </p>
                  {technicianMatch.technician.suggestions.map((person) => (
                    <button key={person.id} type="button" onClick={() => {
                      setSelectedTechId(person.id);
                      setRememberTechnician(false);
                    }} className="mr-2 rounded-md border border-slate-300 px-2 py-1 text-blue-800">{person.name}</button>
                  ))}
                  {technicianMatch.mayManageAliases && (
                    <>
                      {selectedTech && selectedTechId !== (technicianMatch.aliasKey ? technicianMatch.technician.id : "") && (
                        <label className="flex items-center gap-2">
                          <input type="checkbox" checked={rememberTechnician} onChange={(event) => setRememberTechnician(event.target.checked)} />
                          Remember this spelling for future Alpha receipts
                        </label>
                      )}
                      <Link to={technicianAliasesPath} className="inline-block font-semibold text-blue-800 underline">Manage Technician Aliases</Link>
                    </>
                  )}
                </div>
              )}
            </div>
            <label className="text-sm font-semibold text-gray-700 md:col-span-2 xl:col-span-6">
              Notes
              <textarea
                rows={2}
                value={receipt.notes}
                onChange={(event) => setReceipt((prev) => ({ ...prev, notes: event.target.value }))}
                className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 font-normal"
                placeholder="Receipt notes"
              />
            </label>
            <label className="text-sm font-semibold text-gray-700 xl:col-span-2">
              Subtotal
              <input
                value={receipt.subtotal}
                onChange={(event) => setReceipt((prev) => ({ ...prev, subtotal: event.target.value }))}
                className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 font-normal"
              />
            </label>
            <label className="text-sm font-semibold text-gray-700 xl:col-span-2">
              Tax
              <input
                value={receipt.tax}
                onChange={(event) => setReceipt((prev) => ({ ...prev, tax: event.target.value }))}
                className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 font-normal"
              />
            </label>
            <label className="text-sm font-semibold text-gray-700 xl:col-span-2">
              Total
              <input
                value={receipt.total}
                onChange={(event) => setReceipt((prev) => ({ ...prev, total: event.target.value }))}
                className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 font-normal"
              />
            </label>
          </div>
        </section>

        <div className={alphaReceiptColumns}>
          <div className="min-w-0 space-y-4">
            <section className={alphaReceiptPanel} aria-label="Source">
              <h2 className="text-lg font-bold text-gray-900">Source</h2>
              <div className="mt-4 space-y-3">
                <input
                  key={sourceInputKey}
                  type="file"
                  multiple
                  accept=".txt,.eml,.pdf,.png,.jpg,.jpeg,.webp,text/plain,message/rfc822,application/pdf,image/*"
                  onChange={handleFileChange}
                  disabled={parsing || saving}
                  className="block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
                />
                {sourceFile ? (
                  <p className="text-sm text-gray-500">
                    {isBulkImport ? `Reviewing ${bulkIndex + 1} of ${bulkQueue.length}: ` : ""}
                    {sourceFile.name}
                  </p>
                ) : null}
                <section className="space-y-3" aria-labelledby="alpha-import-source-heading">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h2 id="alpha-import-source-heading" className="text-lg font-bold text-slate-900">Source text</h2>
                    </div>
                    {sourcePreviewUrl ? (
                      <a
                        href={sourcePreviewUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="shrink-0 rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm font-semibold text-gray-700 shadow-sm hover:bg-gray-50"
                      >
                        Open original
                      </a>
                    ) : null}
                  </div>
                  <textarea
                    aria-labelledby="alpha-import-source-heading"
                    rows={14}
                    value={receipt.rawText}
                    onChange={(event) => handleRawTextChange(event.target.value)}
                    className={alphaReceiptSourceText}
                    placeholder="Upload a PDF to auto-fill this, or paste Alpha Water invoice email text here"
                  />
                  <button
                    type="button"
                    onClick={handleParse}
                    disabled={parsing || !receipt.rawText.trim()}
                    className="mt-3 w-full rounded-xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-blue-700 disabled:opacity-60"
                  >
                    {parsing ? "Parsing..." : "Parse Invoice Text"}
                  </button>
                </section>
                <div className="rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <p className="font-semibold text-gray-900">Bulk Queue</p>
                      <p className="mt-1 text-xs font-semibold text-gray-500">
                        {bulkSavedCount} Saved{bulkSkippedCount ? ` / ${bulkSkippedCount} Skipped` : ""} / {selectedSourceCount} Selected
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setBulkQueueExpanded((expanded) => !expanded)}
                      className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50"
                    >
                      {bulkQueueExpanded ? "Collapse" : "Expand"}
                    </button>
                  </div>
                  {bulkQueueExpanded ? (
                    <div className="mt-4 space-y-4">
                      {isBulkImport ? (
                        <div>
                          <div className="max-h-44 space-y-2 overflow-y-auto">
                            {bulkQueue.map((queueItem, queueIndex) => {
                              const isCurrent = queueIndex === bulkIndex;
                              const isSkipped = Boolean(bulkSkippedReceiptIds[queueItem.id]);
                              const isComplete = queueIndex < bulkIndex && !isSkipped;

                              return (
                                <div
                                  key={queueItem.id}
                                  className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2 ${
                                    isCurrent
                                      ? "border-blue-200 bg-blue-50 text-blue-900"
                                      : isSkipped
                                        ? "border-amber-200 bg-amber-50 text-amber-900"
                                        : isComplete
                                        ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                                        : "border-gray-200 bg-white text-gray-600"
                                  }`}
                                >
                                  <span className="min-w-0 truncate">{queueItem.file.name}</span>
                                  <span className="shrink-0 text-xs font-semibold">
                                    {isCurrent ? "Reviewing" : isSkipped ? "Skipped" : isComplete ? "Done" : "Waiting"}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                          <button
                            type="button"
                            onClick={clearBulkImport}
                            disabled={parsing || saving}
                            className="mt-3 rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-60"
                          >
                            Clear Queue
                          </button>
                        </div>
                      ) : (
                        <div className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-gray-600">
                          <div className="flex items-center justify-between gap-3">
                            <span className="min-w-0 truncate">{sourceFileName || "No receipts selected"}</span>
                            {sourceFileName ? <span className="shrink-0 text-xs font-semibold">Reviewing</span> : null}
                          </div>
                        </div>
                      )}
                    </div>
                  ) : null}
                </div>
                <div className={`rounded-lg border p-3 text-sm ${feedbackClass}`}>
                  <p className="font-semibold">{parsing ? "Working..." : parseFeedback.title}</p>
                  {parseFeedback.details?.length ? (
                    <ul className="mt-2 list-disc space-y-1 pl-5">
                      {parseFeedback.details.map((detail) => (
                        <li key={detail}>{detail}</li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              </div>
            </section>

          </div>

          <section className={alphaReceiptPanel} aria-label="Line items">
            <AlphaReceiptLineItemsHeader count={lines.length} subtotal={money(lineTotals.subtotal)}
              tax={money(lineTotals.tax)} total={money(lineTotals.total)} onAdd={addLine} />

            <div className="mt-5 overflow-x-auto">
              <table className={`min-w-[1360px] ${alphaReceiptTable}`} aria-label="Imported receipt line items">
                <thead>
                  <tr className={alphaReceiptTableHeading}>
                    <th className="px-2 py-1">SKU</th>
                    <th className="px-2 py-1">Name</th>
                    <th className="px-2 py-1">Vendor Item</th>
                    <th className="px-2 py-1">Qty</th>
                    <th className="px-2 py-1">UOM</th>
                    <th className="px-2 py-1">Lot/Serial</th>
                    <th className="px-2 py-1">Unit</th>
                    <th className="px-2 py-1">Amount</th>
                    <th className="px-2 py-1">Tax</th>
                    <th className="px-2 py-1">Category</th>
                    <th className="px-2 py-1">Billable</th>
                    <th className="px-2 py-1">Billing Rate</th>
                    <th className="px-2 py-1"></th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((line) => {
                    const matchedDatabaseItem = databaseItemsById.get(line.matchedItemId) || null;
                    const linkedProductId =
                      matchedDatabaseItem?.productId ||
                      matchedDatabaseItem?.genericItemId ||
                      line.matchedProductId ||
                      "";
                    const linkedProduct = productsById.get(linkedProductId) || null;
                    const linkedProductName =
                      linkedProduct ? getProductDisplayName(linkedProduct) : line.productName || matchedDatabaseItem?.productName || matchedDatabaseItem?.genericItemName || "";
                    const priceChange = getLinePriceChange(line, matchedDatabaseItem);
                    const isUpdatingDatabaseItemCost = Boolean(updatingDatabaseItemCostIds[line.id]);

                    return (
                      <tr key={line.id} className={alphaReceiptTableRow}>
                        <td className="px-2 py-2">
                          <input
                            value={line.sku}
                            onChange={(event) => updateLine(line.id, { sku: event.target.value })}
                            className="w-32 rounded-lg border border-gray-300 px-2 py-1"
                          />
                        </td>
                        <td className="px-2 py-2">
                          <input
                            value={line.name}
                            onChange={(event) => updateLine(line.id, { name: event.target.value, description: event.target.value })}
                            className="w-64 rounded-lg border border-gray-300 px-2 py-1"
                          />
                        </td>
                        <td className="px-2 py-2">
                          <div className="w-72">
                            <Select
                              value={databaseItemOptionsById.get(line.matchedItemId) || null}
                              onChange={(option) => updateLine(line.id, { matchedItemId: option?.value || "" })}
                              options={databaseItemOptions}
                              isClearable
                              isSearchable
                              placeholder="Search vendor items"
                              noOptionsMessage={() => "No vendor items found"}
                              formatOptionLabel={formatDatabaseItemOption}
                              filterOption={(option, inputValue) =>
                                option.data.searchText.toLowerCase().includes(inputValue.toLowerCase())
                              }
                              theme={selectTheme}
                              styles={selectStyles}
                              menuPortalTarget={selectMenuPortalTarget || undefined}
                            />
                          </div>
                          <label className="mt-1 flex items-center gap-2 text-xs text-gray-600">
                            <input
                              type="checkbox"
                              checked={line.createDatabaseItem}
                              disabled={Boolean(line.matchedItemId)}
                              onChange={(event) => updateLine(line.id, { createDatabaseItem: event.target.checked })}
                            />
                            New vendor item
                          </label>
                          {line.createDatabaseItem ? (
                            <button
                              type="button"
                              onClick={() => openCreateItemModal(line)}
                              className="mt-2 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-100"
                            >
                              Create Vendor Item
                            </button>
                          ) : null}
                          {linkedProduct ? (
                            <p className="mt-2 rounded-md border border-blue-100 bg-blue-50 px-2 py-1 text-xs font-semibold text-blue-800">
                              Product link inherited{linkedProductName ? `: ${linkedProductName}` : ""}
                            </p>
                          ) : line.matchedItemId && line.createProduct ? (
                            <p className="mt-2 rounded-md border border-amber-100 bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-800">
                              Product link will be created from this vendor item.
                            </p>
                          ) : null}
                          {!linkedProduct && line.createProduct && (matchedDatabaseItem || line.createDatabaseItem) && (
                            <ProductAvailabilityDisclosure
                              value={line.productAvailability}
                              onChange={(patch) => updateLine(line.id, { productAvailability: { ...line.productAvailability, ...patch } })}
                              disabled={saving}
                            />
                          )}
                          {priceChange && !creditReview ? (
                            <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900">
                              <p className="font-semibold">
                                Cost changed: {priceChange.currentRateCents ? moneyFromCents(priceChange.currentRateCents) : "No catalog cost"} -> {moneyFromCents(priceChange.nextRateCents)}
                              </p>
                              <button
                                type="button"
                                onClick={() => updateDatabaseItemCostFromLine(line)}
                                disabled={isUpdatingDatabaseItemCost}
                                className="mt-2 rounded-md bg-amber-600 px-2 py-1 font-semibold text-white hover:bg-amber-700 disabled:opacity-60"
                              >
                                {isUpdatingDatabaseItemCost ? "Updating..." : "Update Vendor Cost"}
                              </button>
                            </div>
                          ) : null}
                        </td>
                        <td className="px-2 py-2">
                          <input
                            value={line.quantity}
                            onChange={(event) => updateLine(line.id, { quantity: event.target.value })}
                            className="w-20 rounded-lg border border-gray-300 px-2 py-1"
                          />
                        </td>
                        <td className="px-2 py-2">
                          <select
                            value={line.uom}
                            onChange={(event) => updateLine(line.id, { uom: event.target.value })}
                            className="w-24 rounded-lg border border-gray-300 px-2 py-1"
                          >
                            {uomOptions.map((uom) => (
                              <option key={uom} value={uom}>
                                {uom}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="px-2 py-2">
                          <input
                            value={line.lotSerial || ""}
                            onChange={(event) => updateLine(line.id, { lotSerial: event.target.value })}
                            className="w-28 rounded-lg border border-gray-300 px-2 py-1"
                          />
                        </td>
                        <td className="px-2 py-2">
                          <input
                            value={line.unitPrice}
                            onChange={(event) => updateLine(line.id, { unitPrice: event.target.value })}
                            className="w-24 rounded-lg border border-gray-300 px-2 py-1"
                          />
                        </td>
                        <td className="px-2 py-2">
                          <input
                            value={line.amount}
                            onChange={(event) => updateLine(line.id, { amount: event.target.value })}
                            className="w-24 rounded-lg border border-gray-300 px-2 py-1"
                          />
                        </td>
                        <td className="px-2 py-2">
                          <input
                            type="checkbox"
                            checked={Boolean(line.taxable)}
                            onChange={(event) => updateLine(line.id, { taxable: event.target.checked })}
                          />
                        </td>
                        <td className="px-2 py-2">
                          <select
                            value={line.category}
                            onChange={(event) => updateLine(line.id, { category: event.target.value })}
                            className="w-32 rounded-lg border border-gray-300 px-2 py-1"
                          >
                            {categoryOptions.map((category) => (
                              <option key={category} value={category}>
                                {category}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="px-2 py-2">
                          <input
                            type="checkbox"
                            checked={line.billable}
                            onChange={(event) => updateLine(line.id, { billable: event.target.checked })}
                          />
                        </td>
                        <td className="px-2 py-2">
                          <input
                            value={line.billingRate}
                            onChange={(event) => updateLine(line.id, { billingRate: event.target.value })}
                            className="w-24 rounded-lg border border-gray-300 px-2 py-1"
                          />
                        </td>
                        <td className="px-2 py-2 text-right">
                          <button
                            type="button"
                            onClick={() => removeLine(line.id)}
                            className="rounded-lg px-2 py-1 text-xs font-semibold text-red-700 hover:bg-red-50"
                          >
                            Remove
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {!lines.length ? (
                <div className="rounded-lg border border-dashed border-gray-300 p-8 text-center text-gray-500">
                  No line items parsed yet.
                </div>
              ) : null}
            </div>

            <div className="mt-6 flex flex-col justify-end gap-3 sm:flex-row sm:items-center">
              {isBulkImport ? (
                <p className="text-sm font-semibold text-gray-500 sm:mr-auto">
                  Bulk receipt {bulkIndex + 1} of {bulkQueue.length}
                </p>
              ) : (
                <button
                  type="button"
                  disabled={loading || parsing || saving || !lines.length || creditReview}
                  onClick={() => requestSaveReceipt({ addAnother: true })}
                  className="rounded-xl border border-green-200 bg-white px-5 py-2 text-sm font-semibold text-green-700 shadow-sm hover:bg-green-50 disabled:opacity-60"
                >
                  {saving ? "Saving..." : "Save and Add Another"}
                </button>
              )}
              {hasReceiptToSkip ? (
                <button
                  type="button"
                  disabled={!canSkipReceipt}
                  onClick={skipCurrentReceipt}
                  className="inline-flex items-center justify-center gap-2 rounded-xl border border-amber-200 bg-white px-5 py-2 text-sm font-semibold text-amber-700 shadow-sm hover:bg-amber-50 disabled:opacity-60"
                >
                  <FaStepForward className="text-xs" />
                  {skipping
                    ? "Skipping..."
                    : isBulkImport && isFinalBulkReceipt
                      ? "Skip Final Receipt"
                      : "Skip Receipt"}
                </button>
              ) : null}
              <button
                type="button"
                disabled={loading || parsing || saving || !lines.length || creditReview}
                onClick={() => requestSaveReceipt()}
                className="rounded-xl bg-green-600 px-5 py-2 text-sm font-semibold text-white shadow-sm hover:bg-green-700 disabled:opacity-60"
              >
                {saving
                  ? "Saving..."
                  : isBulkImport
                    ? isFinalBulkReceipt
                      ? "Save Final Receipt"
                      : "Save and Continue"
                    : "Save Confirmed Receipt"}
              </button>
            </div>
          </section>

        </div>
      {receiptLoading ? (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-lg bg-white p-5 shadow-2xl">
            <div className="flex items-start gap-3">
              <span className="rounded-md bg-blue-50 p-2 text-blue-700">
                <FaSpinner className="animate-spin" />
              </span>
              <div>
                <h2 className="text-xl font-bold text-slate-950">Loading Receipt</h2>
                <p className="mt-2 text-sm text-slate-600">
                  {receiptLoading.total > 1
                    ? `Reading receipt ${receiptLoading.index + 1} of ${receiptLoading.total}.`
                    : "Reading the selected receipt."}
                </p>
              </div>
            </div>

            <div className="mt-5 rounded-md border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600">
              <p className="font-semibold text-slate-900">{receiptLoading.fileName}</p>
              <p className="mt-1">Extracting invoice text and matching Alpha Water line items.</p>
            </div>
          </div>
        </div>
      ) : null}
      {pendingSaveOptions ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-lg rounded-lg bg-white p-5 shadow-2xl">
            <div className="flex items-start gap-3">
              <span className="rounded-md bg-emerald-50 p-2 text-emerald-700">
                <FaReceipt />
              </span>
              <div>
                <h2 className="text-xl font-bold text-slate-950">Create Receipt</h2>
                <p className="mt-2 text-sm text-slate-600">
                  Confirm the parsed receipt before creating the receipt and purchased item records.
                </p>
              </div>
            </div>

            <div className="mt-5 grid gap-3 rounded-md border border-slate-200 bg-slate-50 p-3 text-sm sm:grid-cols-2">
              <div>
                <p className="font-semibold text-slate-500">Invoice</p>
                <p className="mt-1 font-bold text-slate-950">{receipt.invoiceNum || "--"}</p>
              </div>
              <div>
                <p className="font-semibold text-slate-500">Vendor</p>
                <p className="mt-1 font-bold text-slate-950">{selectedVendor?.name || "Not selected"}</p>
              </div>
              <div>
                <p className="font-semibold text-slate-500">Line Items</p>
                <p className="mt-1 font-bold text-slate-950">{lines.length}</p>
              </div>
              <div>
                <p className="font-semibold text-slate-500">Total</p>
                <p className="mt-1 font-bold text-slate-950">{money(lineTotals.total)}</p>
              </div>
              {isBulkImport ? (
                <div className="sm:col-span-2">
                  <p className="font-semibold text-slate-500">Bulk Queue</p>
                  <p className="mt-1 font-bold text-slate-950">
                    Receipt {bulkIndex + 1} of {bulkQueue.length}
                  </p>
                </div>
              ) : null}
            </div>

            <div className="mt-4 rounded-md border border-emerald-100 bg-emerald-50 p-3 text-sm text-emerald-900">
              <div className="flex items-start gap-2">
                <FaCheckCircle className="mt-0.5 shrink-0" />
                <p>
                  This will create {lines.length} purchased item{lines.length === 1 ? "" : "s"}
                  {newDatabaseItemCount ? `, ${newDatabaseItemCount} new vendor item${newDatabaseItemCount === 1 ? "" : "s"}` : ""}
                  {newProductCount ? `, and ${newProductCount} new product${newProductCount === 1 ? "" : "s"}` : ""}.
                </p>
              </div>
            </div>

            <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={closeSaveConfirmation}
                disabled={saving}
                className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmSaveReceipt}
                disabled={saving}
                className="inline-flex items-center justify-center gap-2 rounded-md bg-emerald-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <FaCheckCircle className="text-xs" />
                {isBulkImport
                  ? isFinalBulkReceipt
                    ? "Create Final Receipt"
                    : "Create and Continue"
                  : pendingSaveOptions.addAnother
                    ? "Create and Add Another"
                    : "Create Receipt"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {createItemModalOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div role="dialog" aria-modal="true" aria-labelledby="alpha-water-create-item-title" className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl bg-white shadow-xl">
            <div className="border-b border-gray-200 px-5 py-4">
              <h2 id="alpha-water-create-item-title" className="text-lg font-bold text-gray-900">Create Vendor Item</h2>
              <p className="mt-1 text-sm text-gray-500">Review the parsed line item and connect it to the Product Catalog.</p>
            </div>

            <div className="grid gap-4 p-5 sm:grid-cols-2">
              <label className="text-sm font-semibold text-gray-700 sm:col-span-2">
                Item Name
                <input
                  value={databaseItemForm.name}
                  onChange={(event) => updateDatabaseItemForm({ name: event.target.value })}
                  className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 font-normal"
                />
              </label>
              <label className="text-sm font-semibold text-gray-700 sm:col-span-2">
                Description
                <textarea
                  rows={3}
                  value={databaseItemForm.description}
                  onChange={(event) => updateDatabaseItemForm({ description: event.target.value })}
                  className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 font-normal"
                />
              </label>
              <label className="text-sm font-semibold text-gray-700">
                SKU
                <input
                  value={databaseItemForm.sku}
                  onChange={(event) => updateDatabaseItemForm({ sku: event.target.value })}
                  className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 font-normal"
                />
              </label>
              <label className="text-sm font-semibold text-gray-700">
                Category
                <select
                  value={databaseItemForm.category}
                  onChange={(event) => updateDatabaseItemForm({ category: event.target.value })}
                  className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 font-normal"
                >
                  {categoryOptions.map((category) => (
                    <option key={category} value={category}>
                      {category}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-sm font-semibold text-gray-700">
                UOM
                <select
                  value={databaseItemForm.uom}
                  onChange={(event) => updateDatabaseItemForm({ uom: event.target.value })}
                  className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 font-normal"
                >
                  {uomOptions.map((uom) => (
                    <option key={uom} value={uom}>
                      {uom}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-sm font-semibold text-gray-700">
                Size
                <input
                  value={databaseItemForm.size}
                  onChange={(event) => updateDatabaseItemForm({ size: event.target.value })}
                  className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 font-normal"
                />
              </label>
              <label className="text-sm font-semibold text-gray-700">
                Subcategory
                <input
                  value={databaseItemForm.subCategory}
                  onChange={(event) => updateDatabaseItemForm({ subCategory: event.target.value })}
                  className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 font-normal"
                />
              </label>
              <label className="text-sm font-semibold text-gray-700">
                Cost
                <input
                  value={databaseItemForm.rate}
                  onChange={(event) => updateDatabaseItemForm({ rate: event.target.value.replace(/[^\d.]/g, "") })}
                  className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 font-normal"
                />
              </label>
              <label className="text-sm font-semibold text-gray-700">
                Billing Rate
                <input
                  value={databaseItemForm.billingRate}
                  onChange={(event) => updateDatabaseItemForm({ billingRate: event.target.value.replace(/[^\d.]/g, "") })}
                  className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 font-normal"
                />
              </label>
              <label className="flex items-center gap-2 self-end rounded-lg border border-gray-200 px-3 py-2 text-sm font-semibold text-gray-700">
                <input
                  type="checkbox"
                  checked={databaseItemForm.billable}
                  onChange={(event) => updateDatabaseItemForm({ billable: event.target.checked })}
                />
                Billable
              </label>
              <div className="rounded-lg border border-blue-100 bg-blue-50 p-4 sm:col-span-2">
                <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                  <div>
                    <p className="text-sm font-bold text-blue-950">Product Catalog</p>
                    <p className="mt-1 text-xs leading-5 text-blue-800">
                      Link this vendor-specific item to the product that will be used on jobs and invoices.
                    </p>
                  </div>
                  <label className="flex items-center gap-2 text-xs font-bold text-blue-900">
                    <input
                      type="checkbox"
                      checked={databaseItemForm.createProduct}
                      disabled={Boolean(databaseItemForm.matchedProductId)}
                      onChange={(event) => updateDatabaseItemForm({ createProduct: event.target.checked })}
                    />
                    New product
                  </label>
                </div>
                <div className="mt-3">
                  <Select
                    value={productOptionsById.get(databaseItemForm.matchedProductId) || null}
                    onChange={(option) =>
                      updateDatabaseItemForm({
                        matchedProductId: option?.value || "",
                        createProduct: option ? false : true,
                        productName: option?.name || databaseItemForm.productName,
                      })
                    }
                    options={productOptions}
                    isClearable
                    isSearchable
                    placeholder="Connect to an existing product"
                    noOptionsMessage={() => "No products found"}
                    formatOptionLabel={formatProductOption}
                    filterOption={(option, inputValue) =>
                      option.data.searchText.toLowerCase().includes(inputValue.toLowerCase())
                    }
                    theme={selectTheme}
                    styles={selectStyles}
                    menuPortalTarget={selectMenuPortalTarget || undefined}
                  />
                </div>
                {databaseItemForm.createProduct && !databaseItemForm.matchedProductId ? (
                  <div className="mt-3 grid gap-3 sm:grid-cols-2">
                    <label className="text-sm font-semibold text-blue-950">
                      Product Name
                      <input
                        value={databaseItemForm.productName}
                        onChange={(event) => updateDatabaseItemForm({ productName: event.target.value })}
                        className="mt-1 w-full rounded-lg border border-blue-200 px-3 py-2 font-normal text-slate-900"
                      />
                    </label>
                    <label className="flex items-center gap-2 rounded-lg border border-blue-100 bg-white px-3 py-2 text-sm font-semibold text-blue-950">
                      <input
                        type="checkbox"
                        checked={databaseItemForm.shareProductSellPrice}
                        onChange={(event) => updateDatabaseItemForm({ shareProductSellPrice: event.target.checked })}
                      />
                      Use billing rate as product sell price
                    </label>
                    <label className="text-sm font-semibold text-blue-950">
                      Product Sell Price
                      <input
                        value={databaseItemForm.productSellPrice}
                        onChange={(event) => updateDatabaseItemForm({ productSellPrice: event.target.value.replace(/[^\d.]/g, "") })}
                        disabled={databaseItemForm.shareProductSellPrice}
                        className="mt-1 w-full rounded-lg border border-blue-200 px-3 py-2 font-normal text-slate-900"
                        placeholder="0.00"
                      />
                      {databaseItemForm.shareProductSellPrice ? (
                        <span className="mt-1 block text-xs font-semibold text-blue-700">
                          Matches Billing Rate above.
                        </span>
                      ) : null}
                    </label>
                    <ProductAvailabilityFields
                      className="sm:col-span-2"
                      value={databaseItemForm.productAvailability}
                      onChange={(patch) => updateDatabaseItemForm({ productAvailability: { ...databaseItemForm.productAvailability, ...patch } })}
                      disabled={creatingDatabaseItem}
                    />
                  </div>
                ) : null}
              </div>
              <label className="text-sm font-semibold text-gray-700">
                Color
                <input
                  value={databaseItemForm.color}
                  onChange={(event) => updateDatabaseItemForm({ color: event.target.value })}
                  className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 font-normal"
                />
              </label>
            </div>

            <div className="flex justify-end gap-3 border-t border-gray-200 px-5 py-4">
              <button
                type="button"
                onClick={closeCreateItemModal}
                disabled={creatingDatabaseItem}
                className="rounded-xl border border-gray-200 bg-white px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={createDatabaseItemFromModal}
                disabled={creatingDatabaseItem}
                className="rounded-xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
              >
                {creatingDatabaseItem ? "Creating..." : "Create Vendor Item"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </AlphaReceiptWorkspace>
  );
};

export default AlphaWaterReceiptImport;
