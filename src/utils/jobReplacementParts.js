import { collection, doc, FieldPath, getDoc, getDocs, runTransaction } from "firebase/firestore";
import {
  getProductDisplayName, normalizeProductKey, productCatalogCollectionRef, productCatalogDocRef,
} from "./productCatalog";
import { catalogEquipmentIdFor } from "./universalEquipmentSuggestions";

const text = (value) => String(value ?? "").trim();
const skuKey = (value) => text(value).toLowerCase();
const validId = (value) => typeof value === "string" && Boolean(value && !value.includes("/") && ![".", ".."].includes(value));
const modelIdFor = (equipment) => {
  const id = catalogEquipmentIdFor(equipment) || text(equipment.modelId);
  return validId(id) && !["custom", "other"].includes(id.toLowerCase()) ? id : "";
};

function matchingProducts(part, products) {
  const sku = skuKey(part.sku);
  const name = normalizeProductKey(part.name);
  const current = products.filter((product) => !product.mergedIntoProductId);
  const exact = sku ? current.filter((product) => skuKey(product.sku) === sku) : [];
  if (exact.length) return exact;
  return name ? current.filter((product) =>
    (!sku || !skuKey(product.sku)) &&
    [getProductDisplayName(product), product.commonName, product.specificName]
      .some((value) => normalizeProductKey(value) === name)
  ) : [];
}

function resolvedProduct(productId, productsById) {
  const visited = new Set();
  while (productId && !visited.has(productId)) {
    visited.add(productId);
    const product = productsById.get(productId);
    if (!product?.mergedIntoProductId) return product;
    productId = product.mergedIntoProductId;
  }
  return undefined;
}

export function replacementPartOptions(parts, products, productIds = {}) {
  const productsById = new Map(products.map((product) => [product.id, product]));
  return parts.filter((part) => text(part.name)).map((part) => {
    const linkedProduct = resolvedProduct(productIds?.[part.id], productsById);
    const matches = linkedProduct ? [] : matchingProducts(part, products);
    return { ...part, linkedProduct, matches };
  }).sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
}

export async function loadJobReplacementParts(db, companyId, equipmentIds) {
  const equipment = await Promise.all(equipmentIds.filter(validId).map(async (id) => {
    const snapshot = await getDoc(doc(db, "companies", companyId, "equipment", id));
    return snapshot.exists() ? { ...snapshot.data(), id } : null;
  }));
  const linked = equipment.filter(Boolean).map((item) => ({ ...item, catalogModelId: modelIdFor(item) }))
    .filter((item) => item.catalogModelId);
  if (!linked.length) return [];

  const modelIds = [...new Set(linked.map((item) => item.catalogModelId))];
  const records = (snapshot) => snapshot.docs.map((row) => ({ ...row.data(), id: row.id }));
  const [products, ...parts] = await Promise.all([
    getDocs(productCatalogCollectionRef(db, companyId)).then(records),
    ...modelIds.map((id) => getDocs(collection(db, "universal", "equipment", "equipment", id, "parts")).then(records)),
  ]);
  const partsByModel = new Map(modelIds.map((id, index) => [id, parts[index]]));
  return linked.map((item) => ({
    id: item.id,
    name: item.name || [item.make, item.model].filter(Boolean).join(" ") || "Equipment",
    catalogModelId: item.catalogModelId,
    parts: replacementPartOptions(
      partsByModel.get(item.catalogModelId), products, item.replacementPartProductIds?.[item.catalogModelId],
    ),
  }));
}

export async function linkJobReplacementPart(db, { companyId, equipmentId, modelId, partId, productId }) {
  const equipmentRef = doc(db, "companies", companyId, "equipment", equipmentId);
  const partRef = doc(db, "universal", "equipment", "equipment", modelId, "parts", partId);
  return runTransaction(db, async (transaction) => {
    const [equipment, part, product] = await Promise.all([
      transaction.get(equipmentRef),
      transaction.get(partRef),
      transaction.get(productCatalogDocRef(db, companyId, productId)),
    ]);
    if (!equipment.exists() || modelIdFor(equipment.data()) !== modelId || !part.exists() ||
        !product.exists() || !matchingProducts(part.data(), [product.data()]).length) {
      throw new Error("The equipment, part, or product changed. Refresh the parts and try again.");
    }

    let currentId = equipment.data().replacementPartProductIds?.[modelId]?.[partId];
    const visited = new Set();
    while (validId(currentId) && !visited.has(currentId)) {
      if (currentId === productId) return;
      visited.add(currentId);
      const current = await transaction.get(productCatalogDocRef(db, companyId, currentId));
      if (!current.exists()) break;
      currentId = current.data().mergedIntoProductId;
      if (!currentId) throw new Error("This part was already linked. Refresh the parts to see the link.");
    }

    transaction.update(equipmentRef, new FieldPath("replacementPartProductIds", modelId, partId), productId);
  });
}
