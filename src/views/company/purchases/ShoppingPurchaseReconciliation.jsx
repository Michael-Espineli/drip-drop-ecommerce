import { userFacingErrorMessage } from '../../../utils/permissionErrors';
import React, { useContext, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { collection, doc, getDocs, getDocsFromServer, runTransaction, Timestamp } from "firebase/firestore";
import { v4 as uuidv4 } from "uuid";
import { format } from "date-fns";
import {
  ArrowPathIcon,
  ArrowsRightLeftIcon,
  CheckCircleIcon,
  ExclamationTriangleIcon,
  LinkIcon,
  MagnifyingGlassIcon,
  ShoppingBagIcon,
  ShoppingCartIcon,
  XMarkIcon,
} from "@heroicons/react/24/outline";
import { Context } from "../../../context/AuthContext";
import { httpsCallable } from "firebase/functions";
import { db, functions } from "../../../utils/config";
import { linkedPurchaseId, purchaseNeedsReconciliation, purchaseResolution, shoppingAvailableForReconciliation, shoppingPurchaseLink } from "../../../utils/purchaseReconciliation";
import { syncLinkedShoppingPurchase } from "../../../utils/shoppingPurchaseSync";
import { PART_APPROVALS_PERMISSION_ID } from "../../../utils/companyPermissions";
import {
  readJobLinks, readPurchaseLinks, readReconciliationIds, readReconciliationPage,
  readShoppingLinks, readShoppingSuggestions, reconciliationWindow, uniqueSnapshots,
} from "./purchaseReconciliationReads";

const rowFilters = [
  { value: "attention", label: "Needs Review" },
  { value: "all", label: "Purchase link audit" },
  { value: "connected", label: "Connected" },
  { value: "needsSync", label: "Needs Sync" },
  { value: "suggested", label: "Suggested" },
  { value: "shoppingOnly", label: "Shopping Only" },
  { value: "purchaseOnly", label: "Purchased Only" },
  { value: "conflict", label: "Conflicts" },
];

const matchFilters = [
  { value: "all", label: "All Match Types" },
  { value: "explicit", label: "Already Linked" },
  { value: "sameRecordId", label: "Same Record" },
  { value: "sameDatabaseItem", label: "Same Database Item" },
  { value: "none", label: "No Match" },
];

const compactString = (value) => String(value || "").trim();

const lower = (value) => compactString(value).toLowerCase();

const timestampToDate = (value) => {
  if (value?.toDate) return value.toDate();
  if (value instanceof Date) return value;
  if (typeof value === "string" || typeof value === "number") {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  return null;
};

const formatDate = (value) => {
  const date = timestampToDate(value);
  return date ? format(date, "MM/dd/yyyy") : "";
};

const moneyFromCents = (value) => {
  const amount = Number(value || 0);
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(amount / 100);
};

const normalizeDatabaseItemId = (data = {}) =>
  compactString(
    data.itemId ||
    data.dbItemId ||
    data.dataBaseItemId ||
    data.databaseItemId ||
    data.genericItemId ||
    data.sourceDataBaseItemId
  );

const normalizeDatabaseItemName = (data = {}) =>
  compactString(
    data.dbItemName ||
    data.dataBaseItemName ||
    data.databaseItemName ||
    data.itemName ||
    data.genericItemName ||
    data.sourceDataBaseItemName ||
    data.catalogItemName
  );

const buildSearchText = (parts) =>
  parts.filter(Boolean).join(" ").toLowerCase();

const buildDatabaseItemMap = (docs) =>
  docs.reduce((map, docSnap) => {
    const data = docSnap.data();
    const id = data.id || docSnap.id;
    if (!id) return map;

    map.set(id, {
      ...data,
      id,
      name: data.name || normalizeDatabaseItemName(data) || "Database Item",
      category: data.category || "",
      subCategory: data.subCategory || "",
      sku: data.sku || data.SKU || "",
      UOM: data.UOM || data.uom || "",
      storeName: data.storeName || "",
    });

    return map;
  }, new Map());

const databaseItemDisplayName = (item = {}) =>
  item.dataBaseItemName ||
  item.databaseItem?.name ||
  (item.dataBaseItemId ? "Database item linked" : "");

const databaseItemDetails = (item = {}) =>
  [
    item.databaseItem?.category,
    item.databaseItem?.subCategory,
    item.databaseItem?.sku ? `SKU ${item.databaseItem.sku}` : "",
    item.databaseItem?.UOM ? `UOM ${item.databaseItem.UOM}` : "",
    item.databaseItem?.storeName,
  ].filter(Boolean).join(" / ");

const enrichWithDatabaseItems = (items, databaseItemsById) =>
  items.map((item) => {
    const databaseItem = databaseItemsById.get(item.dataBaseItemId) || null;
    const dataBaseItemName =
      item.dataBaseItemName ||
      databaseItem?.name ||
      "";

    return {
      ...item,
      databaseItem,
      vendorItem: databaseItemsById.get(item.dbItemId || item.vendorItemId) || databaseItem,
      dataBaseItemName,
      searchText: buildSearchText([
        item.searchText,
        dataBaseItemName,
        databaseItem?.category,
        databaseItem?.subCategory,
        databaseItem?.sku,
      ]),
    };
  });

const normalizeShoppingItem = (docSnap) => {
  const data = docSnap.data();
  const id = docSnap.id;
  const dataBaseItemId = normalizeDatabaseItemId(data);
  const purchasedItemId = linkedPurchaseId(data) || "";

  const item = {
    ...data,
    id,
    type: "shopping",
    name: data.name || data.dbItemName || data.itemName || "Shopping Item",
    description: data.description || data.notes || "",
    category: data.category || "Uncategorized",
    subCategory: data.subCategory || "",
    status: data.status || "",
    quantity: data.quantity || data.quantityString || "",
    purchaserName: data.purchaserName || data.userName || "",
    customerName: data.customerName || "",
    customerId: data.customerId || data.customerID || "",
    jobId: data.jobId || data.workOrderId || "",
    jobName: data.jobName || data.jobInternalId || "",
    dataBaseItemId,
    dataBaseItemName: normalizeDatabaseItemName(data),
    purchasedItemId,
    dateLabel: formatDate(data.datePurchased || data.purchasedAt || data.updatedAt || data.createdAt),
  };

  return {
    ...item,
    searchText: buildSearchText([
      item.id,
      item.name,
      item.description,
      item.category,
      item.subCategory,
      item.status,
      item.quantity,
      item.purchaserName,
      item.customerName,
      item.customerId,
      item.jobId,
      item.jobName,
      item.dataBaseItemId,
      item.dataBaseItemName,
      item.purchasedItemId,
    ]),
  };
};

const normalizePurchasedItem = (docSnap) => {
  const data = docSnap.data();
  const id = docSnap.id;
  const dataBaseItemId = normalizeDatabaseItemId(data);
  const shoppingListItemId = shoppingPurchaseLink(data) || "";
  const price = Number(data.price || 0);
  const quantity = Number.parseFloat(data.quantityString || data.quantity || "0") || 0;

  const item = {
    ...data,
    id,
    type: "purchase",
    name: data.name || data.dbItemName || data.itemName || "Purchased Item",
    description: data.description || data.notes || "",
    category: data.category || "Uncategorized",
    subCategory: data.subCategory || "",
    quantity: data.quantityString || data.quantity || "",
    techName: data.techName || data.purchaserName || data.userName || "",
    customerName: data.customerName || "",
    customerId: data.customerId || data.customerID || "",
    jobId: data.jobId || data.workOrderId || data.assignedJobId || "",
    jobName: data.jobName || data.jobInternalId || "",
    invoiceNum: data.invoiceNum || "",
    receiptId: data.receiptId || "",
    dataBaseItemId,
    dataBaseItemName: normalizeDatabaseItemName(data),
    shoppingListItemId,
    dateLabel: formatDate(data.date || data.datePurchased || data.purchasedAt || data.createdAt),
    totalLabel: moneyFromCents(data.receiptLineTotalCents ?? data.totalAfterTax ?? data.total ?? price * quantity),
  };

  return {
    ...item,
    searchText: buildSearchText([
      item.id,
      item.name,
      item.description,
      item.category,
      item.subCategory,
      item.quantity,
      item.techName,
      item.customerName,
      item.customerId,
      item.jobId,
      item.jobName,
      item.invoiceNum,
      item.receiptId,
      item.dataBaseItemId,
      item.dataBaseItemName,
      item.shoppingListItemId,
    ]),
  };
};

const getPairKey = (shopping, purchase) =>
  `${shopping?.id || "none"}:${purchase?.id || "none"}`;

const buildReconciliationRows = (shoppingItems, purchasedItems) => {
  const purchaseById = new Map(purchasedItems.map((item) => [item.id, item]));
  const purchaseLinkedByShoppingId = new Map();
  const shoppingLinkedByPurchaseId = new Map();

  purchasedItems.forEach((purchase) => {
    if (purchase.shoppingListItemId && !purchaseLinkedByShoppingId.has(purchase.shoppingListItemId)) {
      purchaseLinkedByShoppingId.set(purchase.shoppingListItemId, purchase);
    }
  });

  shoppingItems.forEach((shopping) => {
    if (shopping.purchasedItemId && !shoppingLinkedByPurchaseId.has(shopping.purchasedItemId)) {
      shoppingLinkedByPurchaseId.set(shopping.purchasedItemId, shopping);
    }
  });

  const rows = [];
  const usedShoppingIds = new Set();
  const usedPurchaseIds = new Set();
  const pushedKeys = new Set();

  const pushRow = (row) => {
    const key = getPairKey(row.shopping, row.purchase);
    if (pushedKeys.has(key)) return;
    rows.push({ ...row, key });
    pushedKeys.add(key);
    if (row.shopping?.id) usedShoppingIds.add(row.shopping.id);
    if (row.purchase?.id) usedPurchaseIds.add(row.purchase.id);
  };

  shoppingItems.forEach((shopping) => {
    const purchaseFromShopping = shopping.purchasedItemId
      ? purchaseById.get(shopping.purchasedItemId)
      : null;
    const purchaseFromPurchase = purchaseLinkedByShoppingId.get(shopping.id) || null;
    const purchase = purchaseFromShopping || purchaseFromPurchase;

    if (!purchase) return;

    const shoppingPointsToPurchase = shopping.purchasedItemId === purchase.id;
    const purchasePointsToShopping = purchase.shoppingListItemId === shopping.id;
    const purchasePointsElsewhere = Boolean(
      purchase.shoppingListItemId &&
      purchase.shoppingListItemId !== shopping.id
    );
    const shoppingPointsElsewhere = Boolean(
      shopping.purchasedItemId &&
      shopping.purchasedItemId !== purchase.id
    );

    let status = "connected";
    let statusLabel = "Connected";
    let matchType = "explicit";

    if (purchasePointsElsewhere || shoppingPointsElsewhere) {
      status = "conflict";
      statusLabel = "Conflict";
    } else if (!shoppingPointsToPurchase || !purchasePointsToShopping) {
      status = "needsSync";
      statusLabel = "Needs Sync";
    }

    pushRow({
      shopping,
      purchase,
      status,
      statusLabel,
      matchType,
      reason: "Linked",
    });
  });

  const unpairedPurchases = () =>
    purchasedItems.filter((purchase) => !usedPurchaseIds.has(purchase.id) && purchaseNeedsReconciliation(purchase));

  shoppingItems.forEach((shopping) => {
    if (usedShoppingIds.has(shopping.id)) return;

    const eligible = shoppingAvailableForReconciliation(shopping) && !shopping.purchasedItemId;
    const sameRecordIdPurchase = purchaseById.get(shopping.id);
    if (eligible && sameRecordIdPurchase && purchaseNeedsReconciliation(sameRecordIdPurchase) && !usedPurchaseIds.has(sameRecordIdPurchase.id)) {
      pushRow({
        shopping,
        purchase: sameRecordIdPurchase,
        status: "suggested",
        statusLabel: "Suggested",
        matchType: "sameRecordId",
        reason: "Same Record",
      });
      return;
    }

    if (eligible && shopping.dataBaseItemId) {
      const candidates = unpairedPurchases().filter(
        (purchase) => purchase.dataBaseItemId === shopping.dataBaseItemId
      );
      if (candidates.length === 1) {
        pushRow({
          shopping,
          purchase: candidates[0],
          status: "suggested",
          statusLabel: "Suggested",
          matchType: "sameDatabaseItem",
          reason: "Same Database Item",
        });
        return;
      }
    }

    if (shopping.purchasedItemId) {
      pushRow({
        shopping,
        purchase: null,
        status: "conflict",
        statusLabel: "Conflict",
        matchType: "explicit",
        reason: "Missing Purchased Item",
      });
      return;
    }

    pushRow({
      shopping,
      purchase: null,
      status: "shoppingOnly",
      statusLabel: "Shopping Only",
      matchType: "none",
      reason: "No Match",
    });
  });

  purchasedItems.forEach((purchase) => {
    if (usedPurchaseIds.has(purchase.id)) return;

    if (purchase.shoppingListItemId) {
      pushRow({
        shopping: null,
        purchase,
        status: "conflict",
        statusLabel: "Conflict",
        matchType: "explicit",
        reason: "Missing Shopping Item",
      });
      return;
    }

    pushRow({
      shopping: null,
      purchase,
      status: "purchaseOnly",
      statusLabel: purchaseResolution(purchase) || "Purchased Only",
      matchType: "none",
      reason: "No Match",
    });
  });

  const statusOrder = {
    conflict: 0,
    needsSync: 1,
    suggested: 2,
    shoppingOnly: 3,
    purchaseOnly: 4,
    connected: 5,
  };

  return rows.sort((left, right) => {
    const statusDifference = (statusOrder[left.status] ?? 99) - (statusOrder[right.status] ?? 99);
    if (statusDifference !== 0) return statusDifference;

    const leftName = left.shopping?.name || left.purchase?.name || "";
    const rightName = right.shopping?.name || right.purchase?.name || "";
    return leftName.localeCompare(rightName);
  });
};

const statusTone = (status) => {
  switch (status) {
    case "connected":
      return "border-emerald-200 bg-emerald-50 text-emerald-700";
    case "suggested":
      return "border-blue-200 bg-blue-50 text-blue-700";
    case "needsSync":
      return "border-amber-200 bg-amber-50 text-amber-700";
    case "conflict":
      return "border-red-200 bg-red-50 text-red-700";
    default:
      return "border-slate-200 bg-slate-50 text-slate-600";
  }
};

const RecordMini = ({ item, type }) => {
  const isShopping = type === "shopping";
  const emptyTitle = isShopping ? "No shopping item" : "No purchased item";
  const Icon = isShopping ? ShoppingCartIcon : ShoppingBagIcon;

  if (!item) {
    return (
      <div className="flex min-h-[126px] items-center justify-center border border-dashed border-slate-200 bg-slate-50 p-4 text-sm font-semibold text-slate-400">
        {emptyTitle}
      </div>
    );
  }

  const detailPath = isShopping
    ? `/company/shopping-list/detail/${item.id}`
    : `/company/purchased-items/detail/${item.id}`;
  const personLabel = isShopping ? item.purchaserName : item.techName;
  const databaseItemPath = item.dataBaseItemId ? `/company/items/detail/${item.dataBaseItemId}` : "";
  const databaseLabel = databaseItemDisplayName(item);
  const databaseDetails = databaseItemDetails(item);
  const hasCustomer = Boolean(item.customerName || item.customerId);
  const hasJob = Boolean(item.jobName || item.jobId);

  return (
    <div className="min-h-[126px] border border-slate-200 bg-white p-4">
      <div className="flex items-start gap-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-slate-100 text-slate-600">
          <Icon className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          <Link to={detailPath} className="line-clamp-2 font-bold text-slate-900 hover:text-blue-700">
            {item.name || (isShopping ? "Shopping Item" : "Purchased Item")}
          </Link>
          <p className="mt-1 line-clamp-2 text-sm text-slate-500">
            {item.description || item.category || "No description"}
          </p>
        </div>
      </div>

      <div className="mt-3 grid gap-2 text-xs text-slate-600 sm:grid-cols-2">
        <div className="min-w-0">
          <p className="font-bold uppercase text-slate-400">Database Name</p>
          {databaseItemPath ? (
            <Link to={databaseItemPath} className="truncate font-bold text-blue-700 hover:text-blue-900">
              {databaseLabel}
            </Link>
          ) : (
            <p className="truncate">{databaseLabel || "Not linked"}</p>
          )}
          {databaseDetails ? <p className="mt-0.5 truncate text-[11px] text-slate-400">{databaseDetails}</p> : null}
        </div>
        <div className="min-w-0">
          <p className="font-bold uppercase text-slate-400">Customer</p>
          <p className="truncate">{hasCustomer ? item.customerName || "Customer linked" : "Not connected"}</p>
        </div>
        <div className="min-w-0">
          <p className="font-bold uppercase text-slate-400">Job</p>
          {hasJob && item.jobId ? (
            <Link to={`/company/jobs/detail/${item.jobId}`} className="truncate font-bold text-blue-700 hover:text-blue-900">
              {item.jobName || "Job linked"}
            </Link>
          ) : (
            <p className="truncate">{hasJob ? item.jobName : "Not connected"}</p>
          )}
        </div>
        <div className="min-w-0">
          <p className="font-bold uppercase text-slate-400">{isShopping ? "Purchaser" : "Tech"}</p>
          <p className="truncate">{personLabel || "-"}</p>
        </div>
      </div>

      {!isShopping ? (
        <div className="mt-2 flex flex-wrap gap-2 text-xs text-slate-500">
          <span>{item.invoiceNum ? `Invoice ${item.invoiceNum}` : "No invoice"}</span>
          <span>{item.totalLabel}</span>
          <span>{item.dateLabel || "No date"}</span>
        </div>
      ) : (
        <div className="mt-2 flex flex-wrap gap-2 text-xs text-slate-500">
          <span>{item.status || "No status"}</span>
          <span>{item.quantity ? `Qty ${item.quantity}` : "No quantity"}</span>
          {item.dateLabel ? <span>{item.dateLabel}</span> : null}
        </div>
      )}
    </div>
  );
};

const EmptySideAction = ({ children, onClick, disabled, icon: Icon }) => (
  <button
    type="button"
    onClick={onClick}
    disabled={disabled}
    className="inline-flex items-center justify-center gap-2 rounded-md border border-slate-200 bg-white px-3 py-2 text-sm font-bold text-slate-700 transition hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
  >
    <Icon className="h-4 w-4" />
    {children}
  </button>
);

const SelectionModal = ({ companyId, selection, onSelect, onClose, isUpdating, error, onlyAvailable }) => {
  const { type, title } = selection;
  const isShoppingPicker = type === "shopping";
  const anchorItem = selection.purchase || selection.shopping;
  const [search, setSearch] = useState("");
  const [prefix, setPrefix] = useState("");
  const [cursors, setCursors] = useState([null]);
  const [nextCursor, setNextCursor] = useState(null);
  const [items, setItems] = useState([]);
  const [suggestions, setSuggestions] = useState(new Set());
  const [loading, setLoading] = useState(true);
  const [lookupError, setLookupError] = useState("");
  const cursor = cursors[cursors.length - 1];

  useEffect(() => {
    let active = true;
    const load = async () => {
      setLoading(true);
      setLookupError("");
      setNextCursor(null);
      try {
        const ref = collection(db, "companies", companyId, isShoppingPicker ? "shoppingList" : "purchasedItems");
        const [page, matches] = await Promise.all([
          readReconciliationPage(ref, { cursor, search: prefix }),
          isShoppingPicker && !prefix && !cursor ? readShoppingSuggestions(ref, [anchorItem]) : [],
        ]);
        const records = uniqueSnapshots([...matches, ...page.docs]);
        const normalized = records.map(isShoppingPicker ? normalizeShoppingItem : normalizePurchasedItem);
        let available = await enrichPage(companyId, normalized);
        if (isShoppingPicker && onlyAvailable) {
          available = available.filter((item) => !item.purchasedItemId && shoppingAvailableForReconciliation(item));
          const ref = collection(db, "companies", companyId, "purchasedItems");
          const links = await readPurchaseLinks(ref, available.map((item) => item.id));
          const linked = new Set(links.map((item) => shoppingPurchaseLink(item.data())));
          available = available.filter((item) => !linked.has(item.id));
        }
        if (!active) return;
        const matchIds = new Set(matches.map((record) => record.id));
        available.sort((left, right) =>
          Number(matchIds.has(right.id)) - Number(matchIds.has(left.id)) || left.name.localeCompare(right.name));
        setItems(available);
        setSuggestions(matchIds);
        setNextCursor(page.nextCursor);
      } catch (loadError) {
        if (active) setLookupError(userFacingErrorMessage(loadError, "Could not load matching records."));
      } finally {
        if (active) setLoading(false);
      }
    };
    load();
    return () => { active = false; };
  }, [anchorItem, companyId, cursor, isShoppingPicker, onlyAvailable, prefix]);

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-950/40 p-4">
      <div role="dialog" aria-modal="true" aria-label={title}
        className="mx-auto my-8 w-full max-w-4xl overflow-hidden rounded-lg bg-white shadow-2xl">
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-5 py-4">
          <div>
            <h3 className="text-xl font-bold text-slate-900">{title}</h3>
            <p className="mt-1 text-sm text-slate-500">{anchorItem?.name || "Select a row"}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isUpdating}
            className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-600 transition hover:bg-slate-50"
            aria-label="Close"
          >
            <XMarkIcon className="h-5 w-5" />
          </button>
        </div>

        <form className="flex gap-2 border-b border-slate-200 p-5" onSubmit={(event) => {
          event.preventDefault();
          setCursors([null]);
          setPrefix(search.trim());
        }}>
          <input type="search" value={search} onChange={(event) => setSearch(event.target.value)}
            aria-label={isShoppingPicker ? "Shopping item name" : "Purchased item name"}
            placeholder="Start of item name" className="min-w-0 flex-1 rounded-md border border-slate-300 px-3 py-2 text-sm" />
          <button type="submit" disabled={loading || isUpdating}
            className="rounded-md border px-3 py-2 text-sm font-semibold disabled:opacity-50">Search</button>
        </form>

        {(lookupError || error) && <p role="alert" className="mx-5 my-3 rounded-md bg-red-50 p-2 text-sm text-red-800">{lookupError || error}</p>}
        <div className="max-h-[560px] divide-y divide-slate-100 overflow-y-auto">
          {loading ? <p className="p-5 text-sm text-slate-600">Loading matches…</p> : items.length ? (
            items.map((item) => {
              const connectedId = isShoppingPicker ? item.purchasedItemId : item.shoppingListItemId;
              const suggested = suggestions.has(item.id);
              const databaseItemPath = item.dataBaseItemId ? `/company/items/detail/${item.dataBaseItemId}` : "";
              const databaseLabel = databaseItemDisplayName(item);
              const databaseDetails = databaseItemDetails(item);
              const jobLabel = item.jobName || (item.jobId ? "Job linked" : "");
              const customerLabel = item.customerName || (item.customerId ? "Customer linked" : "");

              return (
                <div key={item.id} className="flex flex-col gap-4 p-4 md:flex-row md:items-center md:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-bold text-slate-900">{item.name}</p>
                      {suggested ? (
                        <span className="rounded-md bg-blue-50 px-2 py-1 text-xs font-bold text-blue-700">
                          Suggested match
                        </span>
                      ) : null}
                      {connectedId ? (
                        <span className="rounded-md bg-amber-50 px-2 py-1 text-xs font-bold text-amber-700">
                          Linked
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-1 line-clamp-2 text-sm text-slate-500">{item.description || item.category || "-"}</p>
                    <div className="mt-2 flex flex-wrap gap-3 text-xs text-slate-500">
                      {databaseItemPath ? (
                        <Link to={databaseItemPath} className="font-bold text-blue-700 hover:text-blue-900">
                          Database: {databaseLabel}
                        </Link>
                      ) : (
                        <span>{databaseLabel || "No database item"}</span>
                      )}
                      {databaseDetails ? <span>{databaseDetails}</span> : null}
                      <span>{customerLabel || "No customer"}</span>
                      <span>{jobLabel || "No job"}</span>
                      {item.quantity && <span>Qty {item.quantity}</span>}
                      <span>{isShoppingPicker ? item.status || "-" : item.dateLabel || "-"}</span>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => onSelect(item)}
                    disabled={isUpdating || Boolean(lookupError)}
                    aria-label={`Select ${item.name}`}
                    className="inline-flex shrink-0 items-center justify-center gap-2 rounded-md border border-blue-200 bg-blue-50 px-4 py-2 text-sm font-bold text-blue-700 transition hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <LinkIcon className="h-4 w-4" />
                    Select
                  </button>
                </div>
              );
            })
          ) : (
            <div className="p-8 text-center text-sm font-semibold text-slate-500">
              No eligible matches on this page.
            </div>
          )}
        </div>
        {(nextCursor || cursors.length > 1) && (
          <div className="flex justify-end gap-3 border-t px-5 py-3">
            <button type="button" disabled={loading || isUpdating || cursors.length === 1}
              onClick={() => setCursors((pages) => pages.slice(0, -1))}
              className="rounded-md border px-3 py-2 text-sm disabled:opacity-50">Previous results</button>
            <button type="button" disabled={loading || isUpdating || !nextCursor}
              onClick={() => setCursors((pages) => [...pages, nextCursor])}
              className="rounded-md border px-3 py-2 text-sm disabled:opacity-50">Next results</button>
          </div>
        )}
      </div>
    </div>
  );
};

const actionTitles = {
  shopping: "Link shopping list item",
  job: "Link to job",
  approval: "Create linked part approval",
  split: "Split purchase",
  personal: "Mark as personal",
  returned: "Mark returned",
};

function PurchaseActionDialog({
  action, purchase, targets, loading, saving, error, onClose, onSave, onFindTargets, onLoadMoreTargets,
}) {
  const [target, setTarget] = useState("");
  const [search, setSearch] = useState("");
  const jobSearch = action === "job";
  const [searchField, setSearchField] = useState(jobSearch ? "internalId" : "firstName");
  const savedRate = Number(purchase.billingRate);
  const [amount, setAmount] = useState(action === "split"
    ? purchase.quantity > 1 ? "1" : ""
    : savedRate > 0 ? (savedRate / 100).toFixed(2) : "");
  const isAssignment = action === "job" || action === "approval";
  const numericAmount = Number(amount);
  const validQuantity = action !== "split" || (numericAmount > 0 && numericAmount < Number(purchase.quantity));
  const validPrice = action !== "approval" || (/^\d+(\.\d{1,2})?$/.test(amount) && numericAmount >= 0);
  return (
    <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-slate-950/40 p-4">
      <form role="dialog" aria-modal="true" aria-label={actionTitles[action]} className="w-full max-w-lg space-y-4 rounded-lg bg-white p-5 shadow-xl"
        onSubmit={(event) => {
          event.preventDefault();
          onSave(action === "job" ? { jobId: target } : action === "approval"
            ? { customerId: target, unitPriceCents: Math.round(numericAmount * 100) }
            : action === "split" ? { quantity: numericAmount } : {});
        }}>
        <div>
          <h2 className="text-xl font-bold">{actionTitles[action]}</h2>
          <p className="text-sm text-slate-600">{purchase.name} · Qty {purchase.quantity}</p>
        </div>
        {isAssignment && (
          <>
            <div className="flex flex-wrap gap-2">
              <select aria-label="Find by" className="rounded-md border p-2 text-sm" value={searchField}
                onChange={(event) => setSearchField(event.target.value)}>
                {jobSearch ? (
                  <>
                    <option value="internalId">Job number</option>
                    <option value="customerName">Job customer</option>
                  </>
                ) : (
                  <>
                    <option value="firstName">First name</option>
                    <option value="lastName">Last name</option>
                    <option value="company">Company</option>
                    <option value="name">Display name</option>
                  </>
                )}
              </select>
              <input type="search" aria-label="Search job or customer" placeholder="Start of name or number"
                className="min-w-[130px] flex-1 rounded-md border p-2 text-sm" value={search}
                onChange={(event) => setSearch(event.target.value)} />
              <button type="button" disabled={loading || saving} className="rounded-md border px-3 text-sm font-semibold disabled:opacity-50"
                onClick={() => { setTarget(""); onFindTargets(search.trim(), searchField); }}>Find</button>
            </div>
            <label className="block text-sm font-medium">
              {action === "job" ? "Job" : "Customer"}
              <select required className="mt-1 w-full rounded-md border p-2" disabled={loading} value={target}
                onChange={(event) => setTarget(event.target.value)}>
                <option value="">{loading ? "Loading…" : targets.length ? "Choose a record" : "No matching records"}</option>
                {targets.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
            </label>
            {onLoadMoreTargets && <button type="button" disabled={loading || saving} onClick={onLoadMoreTargets}
              className="rounded-md border px-3 py-2 text-sm font-semibold disabled:opacity-50">Load more results</button>}
          </>
        )}
        {(action === "split" || action === "approval") && (
          <label className="block text-sm font-medium">
            {action === "split" ? "Quantity to split off" : "Customer unit price ($)"}
            <input required inputMode="decimal" className="mt-1 w-full rounded-md border p-2" value={amount}
              onChange={(event) => setAmount(event.target.value)} />
          </label>
        )}
        {action === "approval" ? <p className="text-sm text-slate-600">The approval is linked to this purchase and stays pending until the customer approves.</p> : null}
        {action === "job" ? <p className="text-sm text-slate-600">Adds the purchase to the job’s actual material costs.</p> : null}
        {action === "split" ? <p className="text-sm text-slate-600">Both portions will appear in the queue so you can match each to its own customer, job, or shopping item.</p> : null}
        {error && <p role="alert" className="rounded-md bg-red-50 p-2 text-sm text-red-800">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={saving} className="rounded-md border px-3 py-2 text-sm font-semibold">Cancel</button>
          <button type="submit" disabled={saving || loading || (isAssignment && !target) || !validQuantity || !validPrice}
            className="rounded-md bg-blue-700 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">
            {saving ? "Saving…" : actionTitles[action]}
          </button>
        </div>
      </form>
    </div>
  );
}

async function enrichPage(companyId, items, read) {
  const catalog = collection(db, "companies", companyId, "settings", "dataBase", "dataBase");
  const ids = items.flatMap((item) => [item.dataBaseItemId, item.dbItemId, item.vendorItemId]);
  const docs = await readReconciliationIds(catalog, ids, read).catch((error) => {
    if (error.code === "permission-denied") return [];
    throw error;
  });
  return enrichWithDatabaseItems(items, buildDatabaseItemMap(docs));
}

const PurchaseReconciliationQueue = ({ recentlySelectedCompany, canViewPartApprovals }) => {
  const [shoppingItems, setShoppingItems] = useState([]);
  const [purchasedItems, setPurchasedItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [updatingKey, setUpdatingKey] = useState("");
  const [search, setSearch] = useState("");
  const [rowFilter, setRowFilter] = useState("attention");
  const [matchFilter, setMatchFilter] = useState("all");
  const [selection, setSelection] = useState(null);
  const [action, setAction] = useState(null);
  const [targets, setTargets] = useState([]);
  const [targetsLoading, setTargetsLoading] = useState(false);
  const [targetPage, setTargetPage] = useState(null);
  const targetVersion = useRef(0);
  const [feedback, setFeedback] = useState(null);
  const [loadError, setLoadError] = useState("");
  const loadVersion = useRef(0);
  const [lookbackDays, setLookbackDays] = useState(30);
  const [pageCursors, setPageCursors] = useState([null]);
  const [nextCursor, setNextCursor] = useState(null);
  const purchaseWindow = useMemo(() => reconciliationWindow(lookbackDays), [lookbackDays]);
  const pageCursor = pageCursors[pageCursors.length - 1];
  const pageMode = rowFilter === "attention" ? "review"
    : rowFilter === "shoppingOnly" ? "shopping" : rowFilter === "suggested" ? "suggestions" : "audit";

  const loadData = async (fromServer = false) => {
    const version = ++loadVersion.current;
    const read = fromServer ? getDocsFromServer : getDocs;
    setLoadError("");
    setNextCursor(null);
    if (!recentlySelectedCompany) {
      setShoppingItems([]);
      setPurchasedItems([]);
      setLoading(false);
      return;
    }

    try {
      setLoading(true);
      const shoppingRef = collection(db, "companies", recentlySelectedCompany, "shoppingList");
      const purchaseRef = collection(db, "companies", recentlySelectedCompany, "purchasedItems");
      const jobsRef = collection(db, "companies", recentlySelectedCompany, "workOrders");
      const shoppingPage = pageMode === "shopping";
      const page = await readReconciliationPage(shoppingPage ? shoppingRef : purchaseRef, {
        read, cursor: pageCursor, days: lookbackDays, window: purchaseWindow, byPurchaseDate: !shoppingPage,
      });
      let purchased = shoppingPage ? [] : page.docs.map(normalizePurchasedItem);
      let shopping = shoppingPage ? page.docs.map(normalizeShoppingItem) : [];

      if (pageMode === "review") {
        const unresolved = purchased.filter(purchaseNeedsReconciliation);
        const links = await readShoppingLinks(shoppingRef, unresolved.map((item) => item.id), read);
        const linked = new Set(links.map((record) => linkedPurchaseId(record.data())));
        const withoutShopping = unresolved.filter((item) => !linked.has(item.id));
        const jobLinks = await readJobLinks(jobsRef, withoutShopping.map((item) => item.id), read);
        const linkedToJobs = new Set(jobLinks.flatMap((record) => {
          const data = record.data();
          return [data.purchasedItemsIds, data.purchasedItemIds].flatMap((ids) => Array.isArray(ids) ? ids : []);
        }));
        purchased = withoutShopping.filter((item) => !linkedToJobs.has(item.id));
      } else if (shoppingPage) {
        const [forward, reverse] = await Promise.all([
          readReconciliationIds(purchaseRef, shopping.map((item) => item.purchasedItemId), read),
          readPurchaseLinks(purchaseRef, shopping.map((item) => item.id), read),
        ]);
        purchased = uniqueSnapshots([...forward, ...reverse]).map(normalizePurchasedItem);
        shopping = await enrichPage(recentlySelectedCompany, shopping, read);
      } else {
        const [forward, reverse, suggested] = await Promise.all([
          readReconciliationIds(shoppingRef, purchased.map((item) => item.shoppingListItemId), read),
          readShoppingLinks(shoppingRef, purchased.map((item) => item.id), read),
          pageMode === "suggestions" ? readShoppingSuggestions(shoppingRef, purchased.filter(purchaseNeedsReconciliation), read) : [],
        ]);
        shopping = await enrichPage(recentlySelectedCompany,
          uniqueSnapshots([...forward, ...reverse, ...suggested]).map(normalizeShoppingItem), read);
      }
      if (loadVersion.current !== version) return;
      setPurchasedItems(purchased);
      setShoppingItems(shopping);
      setNextCursor(page.nextCursor);
    } catch (error) {
      console.error(error);
      if (loadVersion.current === version) setLoadError(userFacingErrorMessage(error, "Could not load purchases. Use Refresh to try again."));
    } finally {
      if (loadVersion.current === version) setLoading(false);
    }
  };

  useEffect(() => {
    setAction(null);
    setSelection(null);
    setFeedback(null);
    loadData();
    return () => { loadVersion.current += 1; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recentlySelectedCompany, pageCursor, pageMode, lookbackDays]);

  const rows = useMemo(
    () => buildReconciliationRows(shoppingItems, purchasedItems),
    [shoppingItems, purchasedItems]
  );

  const reviewRows = useMemo(() => rows.filter((row) => row.purchase &&
    purchaseNeedsReconciliation(row.purchase) && !row.shopping?.purchasedItemId &&
    ["suggested", "purchaseOnly"].includes(row.status)), [rows]);

  const filteredRows = useMemo(() => {
    const searchText = lower(search);

    return (rowFilter === "attention" ? reviewRows : rows).filter((row) => {
      const matchesRowFilter =
        rowFilter === "all" ||
        (rowFilter === "attention"
          ? ["conflict", "needsSync", "suggested", "shoppingOnly", "purchaseOnly"].includes(row.status)
          : row.status === rowFilter);
      if (!matchesRowFilter || (rowFilter === "shoppingOnly" && !shoppingAvailableForReconciliation(row.shopping))) return false;

      const matchesMatchFilter = matchFilter === "all" || row.matchType === matchFilter;
      if (!matchesMatchFilter) return false;

      if (!searchText) return true;

      return [
        row.statusLabel,
        row.reason,
        row.shopping?.searchText,
        row.purchase?.searchText,
      ].filter(Boolean).join(" ").toLowerCase().includes(searchText);
    });
  }, [matchFilter, reviewRows, rowFilter, rows, search]);

  const runPurchaseAction = async (name, purchase, fields, rowKey = getPairKey(null, purchase)) => {
    if (updatingKey || loadError) return;
    setUpdatingKey(rowKey);
    setFeedback(null);
    const version = loadVersion.current;
    try {
      const { data: result } = await httpsCallable(functions, "reconcilePurchase")({
        companyId: recentlySelectedCompany, purchasedItemId: purchase.id, action: name, ...fields,
      });
      if (loadVersion.current !== version) return;
      const messages = {
        shopping: "Shopping list item linked.",
        job: `Linked to ${result.jobName || "the job"}.`,
        approval: `Pending part approval created for ${result.customerName || "the customer"} and linked to this purchase.`,
        split: `Split saved. ${result.quantity} split off, ${result.remainingQuantity} remaining.`,
        personal: "Marked as personal.",
        returned: "Marked returned.",
      };
      setFeedback({ success: messages[name], approvalId: result.approvalId });
      setAction(null);
      setSelection(null);
      if (pageMode !== "review") {
        await loadData(true);
      } else if (name === "split") {
        const ref = collection(db, "companies", recentlySelectedCompany, "purchasedItems");
        try {
          const split = await readReconciliationIds(ref, [purchase.id, result.id], getDocsFromServer);
          if (loadVersion.current !== version) return;
          setPurchasedItems((items) => [
            ...items.filter((item) => item.id !== purchase.id && item.id !== result.id),
            ...split.map(normalizePurchasedItem).filter(purchaseNeedsReconciliation),
          ]);
        } catch (error) {
          if (loadVersion.current === version) setLoadError(userFacingErrorMessage(error, "Split saved. Refresh to see both portions."));
        }
      } else {
        setPurchasedItems((items) => items.filter((item) => item.id !== purchase.id));
      }
    } catch (error) {
      if (loadVersion.current === version) {
        setFeedback({ error: userFacingErrorMessage(error, error.message || "Could not save the purchase. Try again.") });
      }
    } finally {
      setUpdatingKey("");
    }
  };

  const loadPurchaseTargets = async (name, search = "", searchField, cursor) => {
    const targetRequest = ++targetVersion.current;
    setTargetsLoading(true);
    setFeedback(null);
    if (!cursor) {
      setTargets([]);
      setTargetPage(null);
    }
    const version = loadVersion.current;
    try {
      const ref = collection(db, "companies", recentlySelectedCompany, name === "job" ? "workOrders" : "customers");
      const page = await readReconciliationPage(ref, { cursor, search, searchField });
      if (targetVersion.current !== targetRequest || loadVersion.current !== version) return;
      const next = page.docs.map((record) => {
        const data = record.data();
        return {
          id: record.id,
          name: name === "job"
            ? [data.internalId || data.jobName || data.type, data.customerName].filter(Boolean).join(" · ") || record.id
            : (data.displayAsCompany && data.company) || data.name || [data.firstName, data.lastName].filter(Boolean).join(" ") || data.company || record.id,
        };
      });
      setTargets((current) => [...new Map([...(cursor ? current : []), ...next].map((item) => [item.id, item])).values()]
        .sort((left, right) => left.name.localeCompare(right.name)));
      setTargetPage({ search, searchField, nextCursor: page.nextCursor });
    } catch (error) {
      if (targetVersion.current === targetRequest && loadVersion.current === version) {
        setFeedback({ error: userFacingErrorMessage(error, "Could not load records.") });
      }
    } finally {
      if (targetVersion.current === targetRequest) setTargetsLoading(false);
    }
  };

  const openPurchaseAction = (name, purchase) => {
    setAction({ name, purchase, requestId: uuidv4() });
    setFeedback(null);
    if (name === "job" || name === "approval") loadPurchaseTargets(name);
  };

  const connectPair = async (shopping, purchase) => {
    if (!recentlySelectedCompany || !shopping?.id || !purchase?.id) return;
    const rowKey = getPairKey(shopping, purchase);
    if (rowFilter === "attention" || shopping.jobId || shopping.partApprovalRequestId || shopping.approvalRequestId) {
      return runPurchaseAction("shopping", purchase, { shoppingItemId: shopping.id }, rowKey);
    }
    setUpdatingKey(rowKey);
    try {
      await syncLinkedShoppingPurchase({
        db, companyId: recentlySelectedCompany, shoppingItemId: shopping.id, purchasedItemId: purchase.id,
        shoppingItemData: shopping, purchasedItemData: purchase,
        previousShoppingItemId: purchase.shoppingListItemId, previousPurchasedItemId: shopping.purchasedItemId,
      });
      setFeedback({ success: "Shopping list item linked." });
      setSelection(null);
      await loadData();
    } catch (error) {
      setFeedback({ error: userFacingErrorMessage(error, "Could not connect these items.") });
    } finally {
      setUpdatingKey("");
    }
  };

  const clearPair = async (shopping, purchase) => {
    if (!recentlySelectedCompany || (!shopping?.id && !purchase?.id) || updatingKey) return;
    setUpdatingKey(getPairKey(shopping, purchase));
    setFeedback(null);
    try {
      await runTransaction(db, async (transaction) => {
        const shoppingRef = shopping?.id ? doc(db, "companies", recentlySelectedCompany, "shoppingList", shopping.id) : null;
        const purchaseRef = purchase?.id ? doc(db, "companies", recentlySelectedCompany, "purchasedItems", purchase.id) : null;
        const [shoppingSnap, purchaseSnap] = await Promise.all([
          shoppingRef ? transaction.get(shoppingRef) : null,
          purchaseRef ? transaction.get(purchaseRef) : null,
        ]);
        const currentShopping = shoppingSnap?.data();
        const currentPurchase = purchaseSnap?.data();
        if (currentShopping?.customerApprovalRequired || currentShopping?.partApprovalRequestId ||
            purchaseResolution(currentPurchase) === "Part approval") {
          throw new Error("Review this link from Part Approvals.");
        }
        if (currentShopping && linkedPurchaseId(currentShopping) === shopping.purchasedItemId) {
          transaction.update(shoppingRef, { purchasedItem: "", purchasedItemId: "", sourcePurchasedItemId: "",
            installedPurchasedItemId: "", updatedAt: Timestamp.now() });
        }
        if (currentPurchase && shoppingPurchaseLink(currentPurchase) === purchase.shoppingListItemId) {
          transaction.update(purchaseRef, { shoppingListItemId: "", sourceShoppingListItemId: "",
            installedShoppingListItemId: "", updatedAt: Timestamp.now() });
        }
      });
      setFeedback({ success: "Shopping list link cleared." });
      await loadData();
    } catch (error) {
      setFeedback({ error: userFacingErrorMessage(error, error.message || "Could not clear this connection.") });
    } finally {
      setUpdatingKey("");
    }
  };

  const openPurchasePicker = (shopping) => {
    setFeedback(null);
    setSelection({ type: "purchase", title: "Select Purchased Item", shopping });
  };

  const openShoppingPicker = (purchase) => {
    setFeedback(null);
    setSelection({ type: "shopping", title: "Select Shopping List Item", purchase });
  };

  return (
    <div className="min-h-screen bg-slate-50 px-2 py-6 text-slate-900 sm:px-3 lg:px-4">
      <div className="w-full space-y-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <div className="flex flex-wrap gap-3 text-sm font-bold">
              <Link to="/company/shopping-list" className="text-blue-700 hover:text-blue-900">
                Shopping List
              </Link>
              <span className="text-slate-300">/</span>
              <Link to="/company/purchased-items" className="text-blue-700 hover:text-blue-900">
                Purchased Items
              </Link>
            </div>
            <h2 className="mt-2 text-3xl font-bold text-slate-900">Reconcile Purchases</h2>
            <p className="mt-1 text-sm text-slate-500">
              {rowFilter === "attention" && !loading && (reviewRows.length === 1 ? "1 purchase needs review on this page"
                : `${reviewRows.length} purchases need review on this page`)}
            </p>
          </div>

          <button
            type="button"
            onClick={() => loadData()}
            disabled={loading || Boolean(updatingKey)}
            className="inline-flex items-center justify-center gap-2 rounded-md border border-slate-200 bg-white px-4 py-2 text-sm font-bold text-slate-700 shadow-sm transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <ArrowPathIcon className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex flex-col flex-wrap gap-3 sm:flex-row">
            <div className="relative min-w-0 flex-1">
              <MagnifyingGlassIcon className="pointer-events-none absolute left-3 top-3.5 h-5 w-5 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                aria-label="Filter this page"
                placeholder="Filter this page"
                className="w-full rounded-md border border-slate-300 py-3 pl-10 pr-3 text-sm focus:border-blue-500 focus:ring-blue-500"
              />
            </div>

            <select
              aria-label="Reconciliation view"
              disabled={Boolean(updatingKey)}
              value={rowFilter}
              onChange={(event) => {
                setRowFilter(event.target.value);
                setPageCursors([null]);
                setMatchFilter("all");
              }}
              className="rounded-md border border-slate-300 bg-white px-3 py-3 text-sm font-semibold text-slate-700 focus:border-blue-500 focus:ring-blue-500"
            >
              {rowFilters.map((filter) => (
                <option key={filter.value} value={filter.value}>{filter.label}</option>
              ))}
            </select>

            {pageMode !== "shopping" && (
              <select aria-label="Purchase date range" value={lookbackDays} disabled={Boolean(updatingKey)}
                onChange={(event) => {
                  setLookbackDays(Number(event.target.value));
                  setPageCursors([null]);
                }}
                className="rounded-md border border-slate-300 bg-white px-3 py-3 text-sm font-semibold">
                <option value={30}>Last 30 days</option>
                <option value={90}>Last 90 days</option>
                <option value={365}>Last 365 days</option>
                <option value={0}>Any purchase date</option>
              </select>
            )}
            {rowFilter !== "attention" && <select
              aria-label="Match type"
              value={matchFilter}
              onChange={(event) => setMatchFilter(event.target.value)}
              className="rounded-md border border-slate-300 bg-white px-3 py-3 text-sm font-semibold text-slate-700 focus:border-blue-500 focus:ring-blue-500"
            >
              {matchFilters.map((filter) => (
                <option key={filter.value} value={filter.value}>{filter.label}</option>
              ))}
            </select>}
          </div>

        </div>

        {feedback?.success && (
          <p role="status" className="rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
            {feedback.success}
            {feedback.approvalId && canViewPartApprovals && <Link className="ml-2 font-semibold underline" to={`/company/part-approvals?approvalId=${feedback.approvalId}`}>View approval</Link>}
          </p>
        )}
        {feedback?.error && !action && !selection && (
          <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-800">{feedback.error}</p>
        )}
        {loadError && <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-800">{loadError}</p>}
        {rowFilter === "attention" ? (
          <div aria-busy={loading} className="divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
            {loading ? <p className="p-6 text-sm text-slate-500">Loading purchases…</p> : null}
            {!loading && !loadError && !filteredRows.length && <p className="p-6 text-sm text-slate-600">
              {search ? "No purchases on this page match your filter." : "No purchases on this page need review."}
            </p>}
            {!loading && filteredRows.map(({ purchase }) => (
              <article key={purchase.id} aria-label={purchase.name} className="p-4 sm:flex sm:items-center sm:justify-between sm:gap-4">
                <div className="min-w-0">
                  <Link to={`/company/purchased-items/detail/${purchase.id}`} className="font-bold hover:underline">{purchase.name}</Link>
                  <p className="mt-1 text-sm text-slate-600">
                    {[purchase.venderName, purchase.dateLabel, `Qty ${purchase.quantity}`, purchase.totalLabel, purchase.techName].filter(Boolean).join(" · ")}
                  </p>
                </div>
                <div className="mt-3 flex flex-wrap gap-2 sm:mt-0 sm:justify-end">
                  <button type="button" onClick={() => openShoppingPicker(purchase)} disabled={Boolean(updatingKey || loadError)}
                    className="rounded-md bg-blue-700 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">
                    Match shopping list
                  </button>
                  <details className="relative text-sm">
                    <summary className="cursor-pointer rounded-md border px-3 py-2 font-semibold">More actions</summary>
                    <div className="absolute right-0 z-10 mt-1 w-52 rounded-md border bg-white p-1 shadow-lg">
                      {["job", "approval", ...(Number(purchase.quantity) > 0 ? ["split"] : []), "personal", "returned"].map((name) => (
                        <button key={name} type="button" disabled={Boolean(updatingKey || loadError)} onClick={(event) => {
                          event.currentTarget.closest("details")?.removeAttribute("open");
                          openPurchaseAction(name, purchase);
                        }}
                          className="block w-full rounded px-2 py-2 text-left hover:bg-slate-100 disabled:opacity-50">{actionTitles[name]}</button>
                      ))}
                    </div>
                  </details>
                </div>
              </article>
            ))}
          </div>
        ) : (
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
          <div className="hidden grid-cols-[minmax(0,1fr)_180px_minmax(0,1fr)_190px] border-b border-slate-200 bg-slate-100 px-4 py-3 text-xs font-bold uppercase text-slate-500 xl:grid">
            <span>Shopping List Item</span>
            <span>Match</span>
            <span>Purchased Item</span>
            <span>Actions</span>
          </div>

          {loading ? (
            <div className="flex min-h-[280px] items-center justify-center text-sm font-bold text-slate-500">
              Loading reconciliation rows...
            </div>
          ) : filteredRows.length ? (
            <div className="divide-y divide-slate-100">
              {filteredRows.map((row) => {
                const isUpdating = updatingKey === row.key;
                const canConnect = row.shopping && row.purchase && row.status !== "connected";
                const hasConnectionField = Boolean(row.shopping?.purchasedItemId || row.purchase?.shoppingListItemId);
                const approvalLinked = row.shopping?.customerApprovalRequired || row.shopping?.partApprovalRequestId ||
                  purchaseResolution(row.purchase || undefined) === "Part approval";
                const canClear = !approvalLinked && row.status !== "suggested" && hasConnectionField;

                return (
                  <div key={row.key} className="grid gap-4 p-4 xl:grid-cols-[minmax(0,1fr)_180px_minmax(0,1fr)_190px] xl:items-stretch">
                    <RecordMini item={row.shopping} type="shopping" />

                    <div className="flex flex-col justify-between gap-3 border border-slate-200 bg-slate-50 p-4">
                      <div>
                        <span className={`inline-flex rounded-md border px-2 py-1 text-xs font-bold ${statusTone(row.status)}`}>
                          {row.statusLabel}
                        </span>
                        <p className="mt-2 text-sm font-bold text-slate-800">{row.reason}</p>
                        <p className="mt-1 text-xs text-slate-500">
                          {row.matchType === "sameDatabaseItem"
                            ? row.shopping?.dataBaseItemName || row.purchase?.dataBaseItemName || "Same database item"
                            : row.matchType === "sameRecordId"
                              ? "Same item record"
                              : row.matchType === "explicit"
                                ? "Connection fields"
                                : "Unmatched"}
                        </p>
                      </div>

                      {row.status === "conflict" ? (
                        <div className="flex items-center gap-2 text-xs font-bold text-red-700">
                          <ExclamationTriangleIcon className="h-4 w-4" />
                          Review
                        </div>
                      ) : row.status === "connected" ? (
                        <div className="flex items-center gap-2 text-xs font-bold text-emerald-700">
                          <CheckCircleIcon className="h-4 w-4" />
                          Done
                        </div>
                      ) : null}
                    </div>

                    <RecordMini item={row.purchase} type="purchase" />

                    <div className="flex flex-col justify-center gap-2">
                      {canConnect ? (
                        <EmptySideAction
                          icon={LinkIcon}
                          onClick={() => connectPair(row.shopping, row.purchase)}
                          disabled={isUpdating}
                        >
                          {row.status === "needsSync" ? "Sync Link" : "Connect"}
                        </EmptySideAction>
                      ) : null}

                      {row.shopping && !approvalLinked && row.status !== "connected" ? (
                        <EmptySideAction
                          icon={ShoppingBagIcon}
                          onClick={() => openPurchasePicker(row.shopping)}
                          disabled={isUpdating}
                        >
                          {row.purchase ? "Change Purchase" : "Pick Purchase"}
                        </EmptySideAction>
                      ) : null}

                      {row.purchase && !approvalLinked && row.status !== "connected" ? (
                        <EmptySideAction
                          icon={ShoppingCartIcon}
                          onClick={() => openShoppingPicker(row.purchase)}
                          disabled={isUpdating}
                        >
                          {row.shopping ? "Change Shopping" : "Pick Shopping"}
                        </EmptySideAction>
                      ) : null}

                      {canClear ? (
                        <EmptySideAction
                          icon={XMarkIcon}
                          onClick={() => clearPair(row.shopping, row.purchase)}
                          disabled={isUpdating}
                        >
                          Clear
                        </EmptySideAction>
                      ) : null}

                      {row.shopping && row.purchase && !approvalLinked && row.status === "connected" ? (
                        <EmptySideAction
                          icon={ArrowsRightLeftIcon}
                          onClick={() => openPurchasePicker(row.shopping)}
                          disabled={isUpdating}
                        >
                          Change Purchase
                        </EmptySideAction>
                      ) : null}

                      {row.shopping && row.purchase && !approvalLinked && row.status === "connected" ? (
                        <EmptySideAction
                          icon={ShoppingCartIcon}
                          onClick={() => openShoppingPicker(row.purchase)}
                          disabled={isUpdating}
                        >
                          Change Shopping
                        </EmptySideAction>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="p-8 text-center text-sm font-semibold text-slate-500">
              No reconciliation rows match the current filters.
            </div>
          )}
        </div>
        )}
        {(nextCursor || pageCursors.length > 1) && (
          <div className="flex items-center justify-center gap-3" aria-label="Reconciliation pages">
            <button type="button" className="rounded-md border bg-white px-3 py-2 text-sm font-semibold disabled:opacity-50"
              disabled={loading || Boolean(updatingKey) || pageCursors.length === 1}
              onClick={() => setPageCursors((cursors) => cursors.slice(0, -1))}>Previous page</button>
            <span className="text-sm text-slate-600">Page {pageCursors.length}</span>
            <button type="button" className="rounded-md border bg-white px-3 py-2 text-sm font-semibold disabled:opacity-50"
              disabled={loading || Boolean(updatingKey) || !nextCursor}
              onClick={() => setPageCursors((cursors) => [...cursors, nextCursor])}>Next page</button>
          </div>
        )}
      </div>

      {action && (
        <PurchaseActionDialog key={action.requestId} action={action.name} purchase={action.purchase} targets={targets}
          loading={targetsLoading} saving={Boolean(updatingKey)} error={feedback?.error}
          onClose={() => {
            targetVersion.current += 1;
            setTargetsLoading(false);
            setAction(null);
          }}
          onFindTargets={(search, field) => loadPurchaseTargets(action.name, search, field)}
          onLoadMoreTargets={targetPage?.nextCursor && (() =>
            loadPurchaseTargets(action.name, targetPage.search, targetPage.searchField, targetPage.nextCursor))}
          onSave={(fields) => runPurchaseAction(action.name, action.purchase, { ...fields, requestId: action.requestId })} />
      )}

      {selection && (
        <SelectionModal
          companyId={recentlySelectedCompany}
          selection={selection}
          error={feedback?.error}
          onlyAvailable={rowFilter === "attention"}
          isUpdating={Boolean(updatingKey)}
          onClose={() => setSelection(null)}
          onSelect={(item) => selection.type === "shopping" ? connectPair(item, selection.purchase) : connectPair(selection.shopping, item)}
        />
      )}
    </div>
  );
};

const ShoppingPurchaseReconciliation = () => {
  const { recentlySelectedCompany, hasCompanyPermission } = useContext(Context);
  return <PurchaseReconciliationQueue
    key={recentlySelectedCompany}
    recentlySelectedCompany={recentlySelectedCompany}
    canViewPartApprovals={hasCompanyPermission?.(PART_APPROVALS_PERMISSION_ID) === true}
  />;
};

export default ShoppingPurchaseReconciliation;
