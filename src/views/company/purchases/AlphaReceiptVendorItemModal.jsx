import { useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { arrayUnion, doc } from "firebase/firestore";
import Select from "react-select";
import { v4 as uuidv4 } from "uuid";
import toast from "react-hot-toast";
import { workspaceSelectStyles } from "../../../components/workspace/workspaceStyles";
import { db } from "../../../utils/config";
import { userFacingErrorMessage } from "../../../utils/permissionErrors";
import { createReceiptBatch } from "../../../utils/receiptBatch";
import {
  buildProductFromVendorItem, buildVendorItemProductPatch, getProductDisplayName,
  productCatalogDocRef, productOptionSearchText,
} from "../../../utils/productCatalog";
import ProductAvailabilityFields from "../productCatalog/ProductAvailabilityFields";
import { alphaWaterUomFromDatabaseUom, categoryOptions, inferCategory, normalizedDatabaseUom } from "./alphaReceiptFields";

const uomOptions = ["ea", "gal", "lbs", "oz", "ft", "unit", "tab", "quart"];
const centsFromDollars = value => {
  const amount = Number(String(value ?? "").replace(/[$,\s]/g, ""));
  return Number.isFinite(amount) ? Math.round(amount * 100) : 0;
};
const selectStyles = workspaceSelectStyles({ menuPortal: (base) => ({ ...base, zIndex: 60 }) });
const selectMenuPortalTarget = typeof document === "undefined" ? undefined : document.body;

export default function AlphaReceiptVendorItemModal({ companyId, vendor, line, products, onClose, onCreated, onSavingChange }) {
  const productsById = useMemo(() => new Map(products.map(product => [product.id, product])), [products]);
  const productOptions = useMemo(() => products.map(product => ({
    value: product.id,
    label: getProductDisplayName(product),
    name: getProductDisplayName(product),
    searchText: productOptionSearchText(product),
  })), [products]);
  const productOptionsById = useMemo(() => new Map(productOptions.map(option => [option.value, option])), [productOptions]);
  const [databaseItemForm, setDatabaseItemForm] = useState(() => {
    const selectedProduct = productsById.get(line.matchedProductId);
    const defaultBillingRate = line.billingRate || line.unitPrice || line.price || "";
    return {
      name: line.name || line.sku || "Alpha Water Item",
      description: line.description || line.name || "",
      sku: line.sku || "",
      uom: alphaWaterUomFromDatabaseUom(line.uom) || line.uom || "ea",
      category: line.category || inferCategory(`${line.sku} ${line.name}`),
      subCategory: "Misc",
      size: "",
      color: "",
      rate: line.unitPrice ?? line.price ?? "",
      billable: Boolean(line.billable),
      billingRate: defaultBillingRate,
      matchedProductId: selectedProduct?.id || "",
      createProduct: !selectedProduct && line.createProduct !== false,
      productName: getProductDisplayName(selectedProduct || line),
      productAvailability: line.productAvailability,
      productSellPrice: defaultBillingRate,
      shareProductSellPrice: true,
    };
  });
  const [creatingDatabaseItem, setCreatingDatabaseItem] = useState(false);
  const savingRef = useRef(false);
  const updateDatabaseItemForm = updates => setDatabaseItemForm(previous => {
    const next = { ...previous, ...updates };
    if (next.shareProductSellPrice && (updates.billingRate !== undefined || updates.shareProductSellPrice)) {
      next.productSellPrice = next.billingRate;
    }
    return next;
  });

  const createDatabaseItemFromModal = async () => {
    if (savingRef.current) return;
    if (!databaseItemForm.name.trim()) {
      toast.error("Item name is required.");
      return;
    }
    if (!companyId || !vendor?.id) {
      toast.error("Select a vendor before creating an item.");
      return;
    }

    savingRef.current = true;
    setCreatingDatabaseItem(true);
    onSavingChange?.(true);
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
        storeName: vendor?.name || "",
        subCategory: databaseItemForm.subCategory || "Misc",
        timesPurchased: 0,
        venderId: vendor?.id || "",
        vendorId: vendor?.id || "",
        billingRate: centsFromDollars(databaseItemForm.billingRate || databaseItemForm.rate),
        sellPrice: centsFromDollars(databaseItemForm.billingRate || databaseItemForm.rate),
        tracking: "",
      };

      const productSellPrice = databaseItemForm.shareProductSellPrice
        ? databaseItemForm.billingRate || databaseItemForm.rate
        : databaseItemForm.productSellPrice;

      if (!linkedProduct && databaseItemForm.createProduct) {
        const productId = "com_prod_" + uuidv4();
        linkedProduct = buildProductFromVendorItem({
          productId,
          vendorItem: item,
          overrides: {
            ...databaseItemForm.productAvailability,
            name: databaseItemForm.productName || databaseItemForm.name,
            sellPrice: centsFromDollars(productSellPrice),
          },
          source: "alphaWaterReceiptModal",
          now,
        });
        catalogBatch.set(productCatalogDocRef(db, companyId, productId), linkedProduct);
      } else if (linkedProduct) {
        catalogBatch.update(productCatalogDocRef(db, companyId, linkedProduct.id), {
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

      catalogBatch.set(doc(db, "companies", companyId, "settings", "dataBase", "dataBase", itemId), item);
      await catalogBatch.commit();
      onCreated(item, linkedProduct);
      toast.success("Vendor item created and row updated");
    } catch (error) {
      console.error("Error creating vendor item from receipt import:", error);
      toast.error(userFacingErrorMessage(error, "Could not create vendor item"));
    } finally {
      savingRef.current = false;
      setCreatingDatabaseItem(false);
      onSavingChange?.(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div role="dialog" aria-modal="true" aria-labelledby="alpha-water-create-item-title" className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl bg-white shadow-xl">
        <div className="border-b border-gray-200 px-5 py-4">
          <h2 id="alpha-water-create-item-title" className="text-lg font-bold text-gray-900">Create Vendor Item</h2>
          <p className="mt-1 text-sm text-gray-500">Review the parsed line item and connect it to the Product Catalog.</p>
        </div>

        <fieldset disabled={creatingDatabaseItem} className="min-w-0 grid gap-4 p-5 sm:grid-cols-2">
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
            Vendor Sell Price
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
                isDisabled={creatingDatabaseItem}
                isClearable
                isSearchable
                placeholder="Connect to an existing product"
                noOptionsMessage={() => "No products found"}
                filterOption={(option, inputValue) =>
                  option.data.searchText.toLowerCase().includes(inputValue.toLowerCase())
                }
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
                  Use vendor sell price for the product
                </label>
                <label className="text-sm font-semibold text-blue-950">
                  Product Sell Price
                  <input
                    value={databaseItemForm.shareProductSellPrice ? databaseItemForm.billingRate : databaseItemForm.productSellPrice}
                    onChange={(event) => updateDatabaseItemForm({ productSellPrice: event.target.value.replace(/[^\d.]/g, "") })}
                    disabled={databaseItemForm.shareProductSellPrice}
                    className="mt-1 w-full rounded-lg border border-blue-200 px-3 py-2 font-normal text-slate-900"
                    placeholder="0.00"
                  />
                  {databaseItemForm.shareProductSellPrice ? (
                    <span className="mt-1 block text-xs font-semibold text-blue-700">
                      Matches the vendor sell price above.
                    </span>
                  ) : null}
                </label>
                <ProductAvailabilityFields className="sm:col-span-2" value={databaseItemForm.productAvailability}
                  onChange={patch => setDatabaseItemForm(previous => ({
                    ...previous, productAvailability: { ...previous.productAvailability, ...patch },
                  }))} disabled={creatingDatabaseItem} />
              </div>
            ) : null}
          </div>
          <label className="text-sm font-semibold text-gray-700">
            Color
            <input value={databaseItemForm.color} onChange={event => updateDatabaseItemForm({ color: event.target.value })}
              className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 font-normal" />
          </label>
        </fieldset>
        <div className="flex justify-end gap-3 border-t border-gray-200 px-5 py-4">
          <button type="button" onClick={onClose} disabled={creatingDatabaseItem}
            className="rounded-xl border border-gray-200 bg-white px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-60">Cancel</button>
          <button type="button" onClick={createDatabaseItemFromModal} disabled={creatingDatabaseItem}
            className="rounded-xl bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60">
            {creatingDatabaseItem ? "Creating…" : "Create Vendor Item"}
          </button>
        </div>
      </div>
    </div>, document.body,
  );
}
