import {
  and, documentId, getDocs, limit, or, orderBy, query, startAfter, where,
} from "firebase/firestore";
import { startOfDay, addDays } from "date-fns";

export const RECONCILIATION_PAGE_SIZE = 20;

const shoppingPurchaseFields = ["purchasedItem", "purchasedItemId", "sourcePurchasedItemId", "installedPurchasedItemId"];
const purchaseShoppingFields = ["shoppingListItemId", "sourceShoppingListItemId", "installedShoppingListItemId"];
const jobPurchaseFields = ["purchasedItemsIds", "purchasedItemIds"];

const uniqueIds = (ids) => [...new Set(ids.filter((id) => typeof id === "string" && id && !id.includes("/")))];

function groups(values, size) {
  const batches = [];
  for (let start = 0; start < values.length; start += size) batches.push(values.slice(start, start + size));
  return batches;
}

export const uniqueSnapshots = (snapshots) => [...new Map(snapshots.map((snapshot) => [snapshot.id, snapshot])).values()];

export function reconciliationWindow(days, now = new Date()) {
  const today = startOfDay(now);
  return [addDays(today, 1 - days), addDays(today, 1)];
}

export async function readReconciliationPage(ref, {
  read = getDocs, cursor, days, window, search = "", searchField = "name", byPurchaseDate = false,
} = {}) {
  const constraints = [];
  if (days && byPurchaseDate) {
    const [start, end] = window || reconciliationWindow(days);
    constraints.push(where("date", ">=", start), where("date", "<", end), orderBy("date", "desc"));
  } else if (search) {
    const variants = [...new Set([
      search, search.toLowerCase(), search.toUpperCase(),
      search.toLowerCase().replace(/(^|\s)\p{L}/gu, (letter) => letter.toUpperCase()),
    ])];
    const prefixes = variants.map((prefix) => and(
      where(searchField, ">=", prefix), where(searchField, "<=", `${prefix}\uf8ff`),
    ));
    constraints.push(prefixes.length === 1 ? prefixes[0] : or(...prefixes), orderBy(searchField));
  } else {
    constraints.push(orderBy(documentId()));
  }
  if (cursor) constraints.push(startAfter(cursor));

  const { docs } = await read(query(ref, ...constraints, limit(RECONCILIATION_PAGE_SIZE + 1)));
  return {
    docs: docs.slice(0, RECONCILIATION_PAGE_SIZE),
    nextCursor: docs.length > RECONCILIATION_PAGE_SIZE ? docs[RECONCILIATION_PAGE_SIZE - 1] : null,
  };
}

export async function readReconciliationIds(ref, ids, read = getDocs) {
  const snapshots = await Promise.all(groups(uniqueIds(ids), 30).map((batch) =>
    read(query(ref, where(documentId(), "in", batch), limit(batch.length))),
  ));
  return snapshots.flatMap(({ docs }) => docs);
}

async function readReverseLinks(ref, fields, ids, read, array = false) {
  const operation = array ? "array-contains-any" : "in";
  const pages = await Promise.all(groups(uniqueIds(ids), Math.floor(30 / fields.length)).map(async (batch) => {
    const matching = (values, count) => read(query(
      ref, or(...fields.map((field) => where(field, operation, values))), limit(count),
    ));
    const { docs } = await matching(batch, batch.length);
    if (docs.length < batch.length) return docs;

    // Repeated links can fill the batch while leaving another purchase's link beyond the limit.
    const found = new Set(docs.flatMap((record) => fields.flatMap((field) => record.data()[field] || [])));
    const unconfirmed = batch.filter((id) => !found.has(id));
    const remaining = await Promise.all(unconfirmed.map((id) => matching([id], 1)));
    return [...docs, ...remaining.flatMap((page) => page.docs)];
  }));
  return uniqueSnapshots(pages.flat());
}

export const readShoppingLinks = (ref, purchaseIds, read = getDocs) =>
  readReverseLinks(ref, shoppingPurchaseFields, purchaseIds, read);
export const readPurchaseLinks = (ref, shoppingIds, read = getDocs) =>
  readReverseLinks(ref, purchaseShoppingFields, shoppingIds, read);

export async function readJobLinks(ref, ids, read = getDocs) {
  try {
    return await readReverseLinks(ref, jobPurchaseFields, ids, read, true);
  } catch (error) {
    if (error.code === "permission-denied") return [];
    throw error;
  }
}

export async function readShoppingSuggestions(ref, purchases, read = getDocs) {
  const ids = uniqueIds(purchases.flatMap((item) => [item.dataBaseItemId, item.dbItemId, item.productId, item.genericItemId]));
  const catalogMatches = groups(ids.slice(0, RECONCILIATION_PAGE_SIZE), 10).map((batch) => read(query(
    ref,
    or(...["dbItemId", "genericItemId", "itemId"].map((field) => where(field, "in", batch))),
    limit(10),
  )));
  const [sameRecord, ...catalog] = await Promise.all([
    readReconciliationIds(ref, purchases.map((item) => item.id), read),
    ...catalogMatches,
  ]);
  return uniqueSnapshots([...sameRecord, ...catalog.flatMap(({ docs }) => docs)]);
}
