import { useEffect, useMemo, useState } from "react";
import { onSnapshot, runTransaction } from "firebase/firestore";
import { Link } from "react-router-dom";
import Select from "react-select";
import { v4 as uuidv4 } from "uuid";
import { workspaceSelectStyles } from "../../../components/workspace/workspaceStyles";
import useCompanyPermissions from "../../../hooks/useCompanyPermissions";
import { db } from "../../../utils/config";
import { userFacingErrorMessage } from "../../../utils/permissionErrors";
import {
  buildProductFromVendorItem, findLinkedProductForVendorItem, getProductDisplayName, getProductSellPriceCents,
  getVendorItemCostCents, getVendorItemDisplayName, isMergedCatalogRecord, productCatalogCollectionRef,
  productOptionSearchText, vendorItemDocRef, vendorItemsCollectionRef,
} from "../../../utils/productCatalog";
import { saveVendorProductConnection } from "../../../utils/productVendorConnections";
import { ProductAvailabilityDisclosure } from "../productCatalog/ProductAvailabilityFields";
import AlphaReceiptVendorItemModal from "./AlphaReceiptVendorItemModal";
import AlphaReturnPurchasePicker from "./AlphaReturnPurchasePicker";
import { receiptVendorValues } from "./alphaReceiptFields";
import { emailReceiptButton } from "./emailReceiptApi";
import {
  AlphaReceiptLineItemsHeader, alphaReceiptLineInput, alphaReceiptReadOnlyInput, alphaReceiptTable, alphaReceiptTableHeading, alphaReceiptTableRow,
} from "./AlphaReceiptWorkspace";

const selectStyles = workspaceSelectStyles({ menuPortal: (base) => ({ ...base, zIndex: 60 }) });
const selectMenuPortalTarget = typeof document === "undefined" ? undefined : document.body;
const identityFields = [
  ["sku", "SKU", "SKU", "w-[11%]"],
  ["name", "Name", "Name"],
  ["description", "Description", "Description", "w-[19%]"],
];
const invoiceFields = [
  ["quantity", "Qty", "Quantity", "w-12"],
  ["uom", "UOM", "Unit", "w-10"],
  ["lotSerial", "Lot", "Lot / serial", "w-16"],
  ["price", "Unit price", "Unit price", "w-[4.75rem]"],
  ["amount", "Amount", "Line amount", "w-[4.5rem]"],
];
const fieldHeading = ([name, heading, , width = ""]) =>
  <th key={name} scope="col" className={`${width} whitespace-nowrap px-1 py-1`}>{heading}</th>;
const usable = item => item.active !== false && !item.archived && !isMergedCatalogRecord(item);
const skuKey = value => String(value || "").trim().toUpperCase();
const itemVendorId = item => item.vendorId || item.venderId || item.storeId;
const inputAmount = value => {
  const text = String(value ?? "").trim().replace(/^\((.*)\)$/, "-$1").replaceAll("−", "-").replace(/[$,\s]/g, "");
  const amount = Number(text);
  return text && Number.isFinite(amount) ? amount : null;
};
const currency = cents => `$${(cents / 100).toFixed(2)}`;
const filterOption = ({ data }, input) => data.searchText.toLowerCase().includes(input.trim().toLowerCase());

export function receiptLineAmount(quantity, price) {
  const units = inputAmount(quantity);
  const cost = inputAmount(price);
  return units === null || cost === null ? "" : (units * cost).toFixed(2);
}

export function lineItemTotals(lines, tax) {
  const amounts = lines.map(line => inputAmount(line.amount));
  const taxAmount = inputAmount(tax);
  if (!amounts.length || amounts.includes(null) || taxAmount === null) return null;
  const cents = amounts.reduce((total, amount) => total + Math.round(amount * 100), 0);
  return { subtotal: (cents / 100).toFixed(2), total: ((cents + Math.round(taxAmount * 100)) / 100).toFixed(2) };
}

function ProductConnection({ companyId, item, product, products, productOptions, mayCreate, mayUpdate, disabled, onBusyChange }) {
  const [target, setTarget] = useState(null);
  const [availability, setAvailability] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function connect(create) {
    const newProduct = create ? buildProductFromVendorItem({
      productId: "com_prod_" + uuidv4(), vendorItem: item,
      overrides: { ...availability, sellPrice: getProductSellPriceCents(item) },
      source: "alphaWaterEmailImport",
    }) : null;
    setError("");
    setBusy(true);
    onBusyChange(true);
    try {
      await saveVendorProductConnection({
        db, companyId, vendorItemId: item.id, productId: newProduct?.id || target.value, newProduct,
        knownProducts: products, expectedProductId: item.productId || item.genericItemId || "",
      });
      setTarget(null);
    } catch (problem) {
      setError(userFacingErrorMessage(problem, "Could not update the connected product."));
    } finally {
      setBusy(false);
      onBusyChange(false);
    }
  }

  return <div className="space-y-2 text-xs">
    {product && <p>Product <Link target="_blank" rel="noreferrer" className="text-blue-800 underline"
      to={"/company/settings/product-catalog/" + encodeURIComponent(product.id)}>{getProductDisplayName(product)}</Link></p>}
    {mayUpdate && <details>
      <summary className="cursor-pointer font-semibold text-blue-800">{product ? "Change product connection" : "Link or create a product"}</summary>
      <div className="mt-2 space-y-2">
        <Select aria-label="Find a product" value={target} onChange={setTarget} options={productOptions}
          isDisabled={busy || disabled} isClearable filterOption={filterOption} styles={selectStyles}
          menuPortalTarget={selectMenuPortalTarget} menuPosition="fixed" placeholder="Search the Product Catalog" />
        <button type="button" className={emailReceiptButton} disabled={!target || busy || disabled}
          onClick={() => connect(false)}>Link selected product</button>
        {!product && mayCreate && <div className="space-y-2">
          <ProductAvailabilityDisclosure value={availability} onChange={patch => setAvailability(previous => ({ ...previous, ...patch }))}
            disabled={busy || disabled} />
          <button type="button" className={emailReceiptButton} disabled={busy || disabled}
            onClick={() => connect(true)}>Create product from vendor item</button>
        </div>}
      </div>
    </details>}
    {error && <p role="alert" className="text-red-700">{error}</p>}
  </div>;
}

export default function EmailReceiptLineItems({
  companyId, sourceId, vendor, lines, totals, disabled, creditDocument, mayReturn, onChange, onAdd, onRemove, onBusyChange,
}) {
  const { can } = useCompanyPermissions();
  const selectedVendorId = vendor?.id;
  const [vendorItems, setVendorItems] = useState(null);
  const [products, setProducts] = useState(null);
  const [creatingFor, setCreatingFor] = useState("");
  const [updatingCost, setUpdatingCost] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (!selectedVendorId) return undefined;
    const onFailure = problem => setError(userFacingErrorMessage(problem, "Could not load the vendor catalog."));
    const rows = snapshot => snapshot.docs.map(entry => ({ ...entry.data(), id: entry.id }));
    const stopVendor = onSnapshot(vendorItemsCollectionRef(db, companyId), snapshot => setVendorItems(rows(snapshot)), onFailure);
    const stopProducts = onSnapshot(productCatalogCollectionRef(db, companyId), snapshot => setProducts(rows(snapshot)), onFailure);
    return () => { stopVendor(); stopProducts(); };
  }, [companyId, selectedVendorId]);

  const options = useMemo(() => (vendorItems || []).filter(item => usable(item) && itemVendorId(item) === selectedVendorId)
    .map(item => ({
      value: item.id, item,
      label: [item.sku, getVendorItemDisplayName(item)].filter(Boolean).join(" · "),
      searchText: [item.sku, item.name, item.description, item.UOM].filter(Boolean).join(" "),
    })).sort((a, b) => a.label.localeCompare(b.label)), [vendorItems, selectedVendorId]);
  const productOptions = useMemo(() => (products || []).filter(usable).map(product => ({
    value: product.id, label: getProductDisplayName(product), searchText: productOptionSearchText(product),
  })).sort((a, b) => a.label.localeCompare(b.label)), [products]);
  const creatingLine = lines.find(line => line.clientId === creatingFor);
  const mayEditCatalog = !disabled;

  function chooseItem(line, item, created = false) {
    const values = receiptVendorValues(line, item, "price");
    onChange(line.clientId, {
      vendorItemId: item.id, sku: item.sku || line.sku, name: getVendorItemDisplayName(item) || line.name,
      description: created ? item.description : line.description || item.description || "",
      ...values, amount: receiptLineAmount(line.quantity, values.price),
    });
  }

  function itemCreated(item, product) {
    setVendorItems(current => [...(current || []).filter(row => row.id !== item.id), item]);
    if (product) setProducts(current => [...(current || []).filter(row => row.id !== product.id), product]);
    chooseItem(creatingLine, item, true);
    setCreatingFor("");
    onBusyChange(false);
    setNotice("Vendor item added to the line.");
  }

  async function updateCost(line, item, rate) {
    setError("");
    setNotice("");
    setUpdatingCost(true);
    onBusyChange(true);
    try {
      const ref = vendorItemDocRef(db, companyId, item.id);
      await runTransaction(db, async transaction => {
        const snapshot = await transaction.get(ref);
        const current = snapshot.data();
        if (!current || !usable(current) || itemVendorId(current) !== vendor.id
          || getVendorItemCostCents(current) !== getVendorItemCostCents(item)) {
          throw new Error("The vendor item changed. Check the current cost and try again.");
        }
        transaction.update(ref, { rate, dateUpdated: new Date() });
      });
      const price = (rate / 100).toFixed(2);
      onChange(line.clientId, { price, amount: receiptLineAmount(line.quantity, price) });
      setNotice("Vendor item cost updated.");
    } catch (problem) {
      setError(userFacingErrorMessage(problem, "Could not update vendor item cost."));
    } finally {
      setUpdatingCost(false);
      onBusyChange(false);
    }
  }

  const displayTotal = (value) => currency(Math.round((inputAmount(value) ?? 0) * 100));
  const ignoredCount = lines.filter(line => line.ignored).length;
  return <section className="min-w-0 space-y-3" aria-label="Line items">
    <AlphaReceiptLineItemsHeader count={lines.length - ignoredCount} subtotal={displayTotal(totals.subtotal)}
      tax={displayTotal(totals.tax)} total={displayTotal(totals.total)} onAdd={onAdd}
      disabled={disabled || lines.length >= 120} />
    {ignoredCount > 0 && <p role="status" className="text-sm text-slate-600">
      {ignoredCount} {ignoredCount === 1 ? "line" : "lines"} ignored. Recalculated totals include the active lines.
    </p>}
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    {notice && <p role="status" className="text-sm text-slate-700">{notice}</p>}
    <div className="overflow-x-auto" role="region" aria-label="Scrollable line items" tabIndex={0}>
      <table className={`min-w-[74rem] ${alphaReceiptTable}`} aria-label="Emailed receipt line items">
        <thead>
          <tr className={alphaReceiptTableHeading}>
            {identityFields.map(fieldHeading)}
            <th scope="col" className="w-[23%] px-1 py-1">{creditDocument ? "Original purchase" : "Purchase or return"}</th>
            {invoiceFields.map(fieldHeading)}
            <th scope="col" className="w-8 px-1 py-1">Tax</th>
            <th scope="col" className="w-20 px-1 py-1"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line, index) => {
            const number = index + 1;
            const lineDisabled = disabled || line.ignored;
            const matches = !line.vendorItemId && skuKey(line.sku) ? options.filter(({ item }) => skuKey(item.sku) === skuKey(line.sku)) : [];
            const selected = options.find(option => option.value === line.vendorItemId) || (matches.length === 1 ? matches[0] : null);
            const item = selected?.item;
            const product = item && products ? findLinkedProductForVendorItem(item, products) : null;
            const price = inputAmount(line.invoicePrice);
            const cost = price === null ? null : Math.round(price * 100);
            const canUpdateCost = !lineDisabled && !line.isReturn && item && can("854") && mayEditCatalog && cost > 0 && getVendorItemCostCents(item) !== cost;
            const selectorId = "receipt-line-vendor-item-" + line.clientId;
            const lineInput = ([name, , label]) => {
              const readOnly = ["uom", "lotSerial", "amount"].includes(name) || (name === "price" && !line.isReturn);
              const value = name === "quantity" && line.isReturn ? String(line.quantity).replace(/^-/, "") : line[name] ?? "";
              return <td key={name}>
                <input className={readOnly ? alphaReceiptReadOnlyInput : alphaReceiptLineInput} value={value}
                  aria-label={(name === "price" && line.isReturn ? "Unit credit" : label) + " for line " + number} title={value} readOnly={readOnly} disabled={lineDisabled}
                  onChange={readOnly ? undefined : event => onChange(line.clientId, name === "sku"
                    ? { sku: event.target.value, vendorItemId: "" } : { [name]: event.target.value })} />
              </td>;
            };
            return <tr key={line.clientId} className={line.ignored ? alphaReceiptTableRow + " text-slate-500" : alphaReceiptTableRow}>
              {identityFields.map(lineInput)}
              <td>
                <div className="min-w-0 space-y-2">
                  {!creditDocument && mayReturn && <select aria-label={"Line type for line " + number}
                    className={alphaReceiptLineInput} value={line.isReturn ? "return" : "purchase"} disabled={lineDisabled}
                    onChange={event => onChange(line.clientId, { isReturn: event.target.value === "return" })}>
                    <option value="purchase">Purchase</option><option value="return">Return</option>
                  </select>}
                  {line.isReturn ? <AlphaReturnPurchasePicker key={(vendor?.id || "") + "/" + line.sku} companyId={companyId} sourceId={sourceId}
                    vendorId={vendor?.id} line={line} number={number} disabled={lineDisabled || !mayReturn}
                    onChange={updates => onChange(line.clientId, updates)} /> : <>
                  <Select inputId={selectorId} aria-label={"Search vendor items for line " + number} value={selected} options={options}
                    isDisabled={lineDisabled || !vendor || !vendorItems} isSearchable isClearable filterOption={filterOption} styles={selectStyles}
                    menuPortalTarget={selectMenuPortalTarget} menuPosition="fixed"
                    placeholder={!vendor ? "Select the invoice vendor first" : "Search by SKU or name"} isLoading={Boolean(vendor && !vendorItems)}
                    onChange={option => option ? chooseItem(line, option.item) : onChange(line.clientId, { vendorItemId: "", sku: "" })} />
                  {matches.length > 1 && <p className="text-xs text-amber-800">Choose the correct vendor item for this SKU.</p>}
                  {line.vendorItemId && vendorItems && !item && <p className="text-xs text-amber-800">The selected item is unavailable. Choose another vendor item.</p>}
                  {!lineDisabled && !item && vendor && vendorItems && can("852") && mayEditCatalog &&
                    <button type="button" className={emailReceiptButton} onClick={() => setCreatingFor(line.clientId)}>Create vendor item</button>}
                  {item && products && <ProductConnection key={item.id} companyId={companyId} item={item} product={product}
                    products={products} productOptions={productOptions} mayCreate={can("852")} mayUpdate={can("854")}
                    disabled={lineDisabled} onBusyChange={onBusyChange} />}
                  {canUpdateCost && <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span>Vendor cost {currency(getVendorItemCostCents(item))} · Invoice cost {currency(cost)}</span>
                    <button type="button" className={emailReceiptButton} disabled={updatingCost}
                      onClick={() => updateCost(line, item, cost)}>Update vendor item cost</button>
                  </div>}
                  </>}
                </div>
              </td>
              {invoiceFields.map(lineInput)}
              <td>
                <input type="checkbox" aria-label={"Taxable for line " + number} checked={Boolean(line.taxable)} disabled={lineDisabled}
                  onChange={event => onChange(line.clientId, { taxable: event.target.checked })} />
              </td>
              <td className="text-right">
                {line.ignored && <p className="px-2 text-xs font-semibold text-slate-600">Ignored</p>}
                <button type="button" className="rounded-lg px-2 py-1 text-xs font-semibold text-blue-800 hover:bg-blue-50"
                  aria-label={(line.ignored ? "Restore line " : "Ignore line ") + number} disabled={disabled}
                  onClick={() => onChange(line.clientId, { ignored: !line.ignored })}>{line.ignored ? "Restore" : "Ignore"}</button>
                {!line.ignored && <button type="button" className="rounded-lg px-2 py-1 text-xs font-semibold text-red-700 hover:bg-red-50"
                  aria-label={"Remove line " + number} disabled={disabled} onClick={() => onRemove(line.clientId)}>Remove</button>}
              </td>
            </tr>;
          })}
        </tbody>
      </table>
      {!lines.length && <p className="rounded-lg border border-dashed border-slate-300 p-5 text-center text-sm text-slate-500">No line items yet.</p>}
    </div>
    {creatingLine && vendor && <AlphaReceiptVendorItemModal companyId={companyId} vendor={vendor}
      line={creatingLine} products={(products || []).filter(usable)} onSavingChange={onBusyChange}
      onClose={() => setCreatingFor("")} onCreated={itemCreated} />}
  </section>;
}
