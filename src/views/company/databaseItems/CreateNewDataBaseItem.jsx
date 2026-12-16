import React, { useState, useEffect, useContext, useMemo, useRef } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  arrayUnion,
  collection,
  doc,
  getDocs,
  orderBy,
  query,
  writeBatch,
} from "firebase/firestore";
import { db, storage } from "../../../utils/config";
import { Context } from "../../../context/AuthContext";
import { v4 as uuidv4 } from "uuid";
import Select from "react-select";
import { fetchCompanyVendors } from "../../../utils/vendors";
import useCompanyPermissions from "../../../hooks/useCompanyPermissions";
import { userFacingErrorMessage } from "../../../utils/permissionErrors";
import { workspaceButtonClass, workspaceSelectStyles } from "../../../components/workspace/workspaceStyles";
import {
  CATEGORY_OPTIONS,
  databaseItemSelectStyles,
  databaseItemSelectTheme,
  DEFAULT_CATEGORY,
  DEFAULT_SUBCATEGORY,
  DEFAULT_UOM,
  isChemicalCategory,
  SUBCATEGORY_OPTIONS,
  UOM_OPTIONS,
} from "./databaseItemOptions";
import {
  dosageLabel,
  queueDatabaseItemDosageLinkUpdates,
  sortDosageTemplates,
} from "../../../utils/dosageItemLinks";
import {
  itemPhotoFieldsFromUrl,
  uploadItemPhoto,
  validateItemPhotoFile,
} from "../../../utils/itemPhotos";
import ProductAvailabilityFields from "../productCatalog/ProductAvailabilityFields";
import EquipmentCatalogPicker from "../../components/equipment/EquipmentCatalogPicker";
import {
  databaseEquipmentMappingPatch,
  emptyDatabaseEquipmentMapping,
  isEquipmentDatabaseCategory,
} from "../../../utils/databaseEquipmentItems";
import {
  buildProductFromVendorItem,
  buildVendorItemProductPatch,
  getProductDisplayName,
  productCatalogCollectionRef,
  isMergedCatalogRecord,
  productCatalogDocRef,
  productOptionSearchText,
} from "../../../utils/productCatalog";

const centsFromDollarInput = (value) => {
  const parsed = Number(String(value || "").replace(/[^0-9.-]/g, ""));
  return Number.isFinite(parsed) ? Math.round(parsed * 100) : 0;
};

const CreateNewDataBaseItem = ({ compact = false, onCreated, onCancel, onSavingChange, initialItem }) => {
  const { recentlySelectedCompany } = useContext(Context);
  const { requirePermission } = useCompanyPermissions();

  const navigate = useNavigate();
  const location = useLocation();
  const vendorItemsBasePath = location.pathname.toLowerCase().startsWith("/company/settings")
    ? "/company/settings/vendor-items"
    : "/company/items";
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const savingRef = useRef(false);
  const mounted = useRef(true);
  const currentCompany = useRef(recentlySelectedCompany);
  currentCompany.current = recentlySelectedCompany;
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const [billable, setBillable] = useState(false);

  const initialRate = initialItem?.price ? (centsFromDollarInput(initialItem.price) / 100).toFixed(2) : "0";
  const [rate, setRate] = useState(initialRate);
  const [rateUSD, setRateUSD] = useState(initialRate);

  const [sellPrice, setSellPrice] = useState("0");
  const [sellPriceUSD, setSellPriceUSD] = useState("0");

  const [sku, setSku] = useState(initialItem?.sku || "");
  const [uom, setUom] = useState(() => {
    const unit = initialItem?.uom?.trim().toLowerCase();
    const catalogUnit = { ea: "unit", gal: "gallon", lb: "pounds", lbs: "pounds", oz: "ounce", ft: "feet" }[unit] || unit;
    return UOM_OPTIONS.find(({ label }) => label.toLowerCase() === catalogUnit) || DEFAULT_UOM;
  });
  const [category, setCategory] = useState(DEFAULT_CATEGORY);
  const [subcategory, setSubcategory] = useState(DEFAULT_SUBCATEGORY);
  const [color, setColor] = useState("");
  const [description, setDescription] = useState("");
  const [itemName, setItemName] = useState(initialItem?.name || "");
  const [photoUrl, setPhotoUrl] = useState("");
  const [photoFile, setPhotoFile] = useState(null);
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState("");
  const [photoError, setPhotoError] = useState("");
  const [size, setSize] = useState("");
  const [tracking, setTracking] = useState("");

  const [venderList, setVenderList] = useState([]);
  const [vender, setVender] = useState(() => initialItem?.vendor
    ? { ...initialItem.vendor, value: initialItem.vendor.id, label: initialItem.vendor.name } : "");
  const [venderName, setVenderName] = useState(initialItem?.vendor?.name || "");
  const [venderId, setVenderId] = useState(initialItem?.vendor?.id || "");
  const [dosages, setDosages] = useState([]);
  const [linkedDosageIds, setLinkedDosageIds] = useState([]);
  const [dosageSearchTerm, setDosageSearchTerm] = useState("");
  const [equipmentMapping, setEquipmentMapping] = useState(() => emptyDatabaseEquipmentMapping());
  const [products, setProducts] = useState([]);
  const [productLinkMode, setProductLinkMode] = useState("create");
  const [selectedProduct, setSelectedProduct] = useState(null);
  const [productName, setProductName] = useState("");
  const [productNameEdited, setProductNameEdited] = useState(false);
  const [productAvailability, setProductAvailability] = useState({});
  const [productSellPrice, setProductSellPrice] = useState("0");

  const [uomList] = useState(UOM_OPTIONS);
  const [categoryList] = useState(CATEGORY_OPTIONS);
  const [subcategoryList] = useState(SUBCATEGORY_OPTIONS);

  const allowsLinkedDosages = isChemicalCategory(category);
  const allowsEquipmentMapping = isEquipmentDatabaseCategory(category?.label || category);

  useEffect(() => {
    return () => {
      if (photoPreviewUrl?.startsWith("blob:")) {
        URL.revokeObjectURL(photoPreviewUrl);
      }
    };
  }, [photoPreviewUrl]);

  const handleUOMChange = (selectedOption2) => {
    (async () => {
      setUom(selectedOption2);
    })();
  };

  const handleCategoryChange = (selectedOption2) => {
    (async () => {
      setCategory(selectedOption2);
    })();
  };

  const handleSubcategoryChange = (selectedOption2) => {
    (async () => {
      setSubcategory(selectedOption2);
    })();
  };

  const handleVenderChange = (selectedOption2) => {
    (async () => {
      setVenderName(selectedOption2?.label || selectedOption2?.name || "");
      setVenderId(selectedOption2?.id || "");
      setVender(selectedOption2);
    })();
  };

  const handlePhotoFileChange = (event) => {
    const file = event.target.files?.[0] || null;
    const validationMessage = validateItemPhotoFile(file);

    if (validationMessage) {
      setPhotoError(validationMessage);
      setPhotoFile(null);
      setPhotoPreviewUrl("");
      return;
    }

    setPhotoError("");
    setPhotoFile(file);
    setPhotoPreviewUrl(file ? URL.createObjectURL(file) : "");
  };

  useEffect(() => {
    let active = true;
    (async () => {
      if (!recentlySelectedCompany) {
        setVenderList([]);
        return;
      }

      try {
        const vendors = await fetchCompanyVendors(db, recentlySelectedCompany);
        if (!active) return;
        setVenderList(vendors);
        if (vendors.length) {
          setVender((current) => current || vendors[0]);
          setVenderName((current) => current || vendors[0].label || vendors[0].name || "");
          setVenderId((current) => current || vendors[0].id || "");
        }
      } catch (error) {
        console.log("Error loading vendors", error);
      }
    })();
    return () => { active = false; };
  }, [recentlySelectedCompany]);

  useEffect(() => {
    let active = true;
    (async () => {
      if (!recentlySelectedCompany) {
        setProducts([]);
        return;
      }

      try {
        const productSnap = await getDocs(query(productCatalogCollectionRef(db, recentlySelectedCompany), orderBy("commonName")));
        if (!active) return;
        setProducts(productSnap.docs.map((productDoc) => ({ ...productDoc.data(), id: productDoc.id })).filter(row => !isMergedCatalogRecord(row)));
      } catch (error) {
        console.log("Error loading products", error);
      }
    })();
    return () => { active = false; };
  }, [recentlySelectedCompany]);

  useEffect(() => {
    let active = true;
    (async () => {
      if (!recentlySelectedCompany) {
        setDosages([]);
        setLinkedDosageIds([]);
        return;
      }

      try {
        const dosageSnap = await getDocs(collection(db, "companies", recentlySelectedCompany, "settings", "dosages", "dosages"));
        if (!active) return;
        setDosages(sortDosageTemplates(dosageSnap.docs.map((dosageDoc) => ({ id: dosageDoc.id, ...dosageDoc.data() }))));
      } catch (error) {
        console.log("Error loading dosages", error);
      }
    })();
    return () => { active = false; };
  }, [recentlySelectedCompany]);

  useEffect(() => {
    if (!allowsLinkedDosages) {
      setLinkedDosageIds([]);
      setDosageSearchTerm("");
    }
  }, [allowsLinkedDosages]);

  const filteredDosages = dosages.filter((dosage) =>
    dosageLabel(dosage).toLowerCase().includes(dosageSearchTerm.trim().toLowerCase())
  );

  const selectedLinkedDosages = dosages.filter((dosage) => linkedDosageIds.includes(dosage.id));
  const productOptions = useMemo(
    () =>
      products.map((product) => ({
        value: product.id,
        label: getProductDisplayName(product),
        product,
        searchText: productOptionSearchText(product),
      })),
    [products]
  );

  useEffect(() => {
    if (productLinkMode === "create" && !productNameEdited) setProductName(itemName);
  }, [itemName, productLinkMode, productNameEdited]);

  useEffect(() => {
    if (productLinkMode !== "create") return;
    setProductSellPrice(sellPriceUSD || sellPrice || "0");
  }, [productLinkMode, sellPrice, sellPriceUSD]);

  const toggleLinkedDosageId = (dosageId) => {
    setLinkedDosageIds((currentIds) =>
      currentIds.includes(dosageId)
        ? currentIds.filter((currentId) => currentId !== dosageId)
        : [...currentIds, dosageId]
    );
  };

  async function rateInput(e) {
    e.preventDefault();
    try {
      let value = e.target.value.replace(/[^\d.]/g, "");
      setRate(value);
      const parts = value.split(".");
      if (parts.length > 1) {
        parts[1] = parts[1].slice(0, 2);
        value = parts.join(".");
      }
      if (!isNaN(value)) {
        setRateUSD(value);
      } else {
        setRateUSD("0");
      }
    } catch (error) {
      console.log(error);
    }
  }

  async function sellPriceInput(e) {
    e.preventDefault();
    try {
      let value = e.target.value.replace(/[^\d.]/g, "");
      setSellPrice(value);
      const parts = value.split(".");
      if (parts.length > 1) {
        parts[1] = parts[1].slice(0, 2);
        value = parts.join(".");
      }
      if (!isNaN(value)) {
        setSellPriceUSD(value);
      } else {
        setSellPriceUSD("0");
      }
    } catch (error) {
      console.log(error);
    }
  }

  async function billableTrue(e) {
    setBillable(true);
  }

  async function billableFalse(e) {
    setBillable(false);
  }

  async function createNewItem(e) {
    e.preventDefault();
    if (savingRef.current || !recentlySelectedCompany || !requirePermission("852", "create vendor items")) return;
    if (!itemName.trim()) { setSaveError("Enter a vendor item name."); return; }
    const companyId = recentlySelectedCompany;
    savingRef.current = true;
    setSaving(true);
    setSaveError("");
    onSavingChange?.(true);

    try {
      if (
        allowsEquipmentMapping &&
        (!equipmentMapping.type || !equipmentMapping.make || !equipmentMapping.model)
      ) {
        setSaveError("Connect this equipment item to universal equipment or enter custom type, make, and model.");
        return;
      }

      let id = "com_sett_db_" + uuidv4();

      let rateCents = centsFromDollarInput(rateUSD || rate);
      let sellPriceCents = centsFromDollarInput(sellPriceUSD || sellPrice);
      let productSellPriceCents = centsFromDollarInput(productSellPrice || sellPriceUSD || sellPrice);
      const selectedVendorId = vender?.id || venderId || "";
      const selectedVendorName = vender?.label || vender?.name || venderName || "";
      const linkedProduct = productLinkMode === "connect" ? selectedProduct?.product || null : null;

      if (productLinkMode === "connect" && !linkedProduct) {
        setSaveError("Choose an existing product or switch to creating a new product.");
        return;
      }

      let uploadedPhoto = {
        photoUrl: photoUrl.trim(),
        storagePath: "",
      };

      if (photoFile) {
        uploadedPhoto = await uploadItemPhoto({
          storage,
          companyId,
          file: photoFile,
          itemType: "databaseItems",
          itemId: id,
        });
      }

      if (!mounted.current || currentCompany.current !== companyId) return;

      const photoFields = itemPhotoFieldsFromUrl(
        uploadedPhoto.photoUrl,
        itemName || "Vendor item photo",
        uploadedPhoto.storagePath
      );

      let item = {
        UOM: uom?.label || "Unit",
        id: id,
        billable: billable,
        category: category?.label || "Misc",
        color: color,
        dateUpdated: new Date(),
        description: description,
        name: itemName.trim(),
        rate: rateCents,
        size: size,
        sku: sku,
        storeName: selectedVendorName,
        subCategory: subcategory?.label || "Misc",
        timesPurchased: 0,
        venderId: selectedVendorId,
        vendorId: selectedVendorId,
        sellPrice: sellPriceCents,
        billingRate: sellPriceCents,
        tracking: tracking,
        ...(allowsEquipmentMapping ? databaseEquipmentMappingPatch(equipmentMapping) : {}),
        ...photoFields,
      };

      let productRecord = linkedProduct;
      const now = new Date();
      if (productLinkMode === "create") {
        const productId = "com_prod_" + uuidv4();
        productRecord = buildProductFromVendorItem({
          productId,
          vendorItem: item,
          overrides: {
            ...productAvailability,
            name: productName || itemName,
            sellPrice: productSellPriceCents,
          },
          source: "manualVendorItemCreate",
          now,
        });
      }

      if (productRecord) {
        item = {
          ...item,
          ...buildVendorItemProductPatch(productRecord, now),
        };
      }

      const batch = writeBatch(db);
      if (productLinkMode === "create" && productRecord) {
        batch.set(productCatalogDocRef(db, companyId, productRecord.id), productRecord);
      } else if (productRecord) {
        batch.update(productCatalogDocRef(db, companyId, productRecord.id), {
          storeItems: arrayUnion(item.name),
          storeItemsIds: arrayUnion(id),
          vendorItemIds: arrayUnion(id),
          dateUpdated: now,
          updatedAt: now,
        });
      }
      batch.set(doc(db, "companies", companyId, "settings", "dataBase", "dataBase", id), item);
      queueDatabaseItemDosageLinkUpdates(batch, {
        companyId,
        itemId: id,
        dosages,
        selectedDosageIds: allowsLinkedDosages ? linkedDosageIds : [],
      });
      await batch.commit();
      if (!mounted.current || currentCompany.current !== companyId) return;
      if (onCreated) onCreated(item);
      else navigate(`${vendorItemsBasePath}/detail/${id}`);
    } catch (error) {
      if (mounted.current && currentCompany.current === companyId) setSaveError(userFacingErrorMessage(error, "Could not create this vendor item. Please try again."));
    } finally {
      savingRef.current = false;
      if (mounted.current && currentCompany.current === companyId) { setSaving(false); onSavingChange?.(false); }
    }
  }

  const PhotoContainer = compact ? "details" : "div";
  const selectStyles = compact ? workspaceSelectStyles() : databaseItemSelectStyles;

  return (
    <div className={compact ? "flex max-h-[90vh] min-h-0 flex-col text-slate-900" : "min-h-screen bg-slate-50 px-2 py-6 text-slate-900 sm:px-3 lg:px-4"}>
      <div className={compact ? "contents" : "w-full space-y-6"}>
        <section className={compact ? "shrink-0 border-b border-slate-200 bg-white p-5" : "rounded-lg border border-slate-200 bg-white p-5 shadow-sm"}>
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="text-xs font-bold uppercase tracking-wide text-blue-700">Vendor Items</p>
              <h2 id="create-vendor-item-title" className={`mt-1 font-bold text-slate-950 ${compact ? "text-xl" : "text-3xl"}`}>Create Vendor Item</h2>
              <p className="mt-1 text-sm text-slate-500">Add a vendor-specific purchasable item and link it to the Product Catalog.</p>
            </div>

            {compact ? <button type="button" disabled={saving} onClick={onCancel} aria-label="Close create vendor item" className={workspaceButtonClass({ tone: "slate" })}>Close</button> : <Link
              className="inline-flex items-center justify-center rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700 shadow-sm transition hover:bg-slate-50"
              to={vendorItemsBasePath}
            >
              &larr; Back to Vendor Items
            </Link>}
          </div>
        </section>

        <form onSubmit={createNewItem} className={compact ? "flex min-h-0 flex-1 flex-col overflow-hidden bg-white" : "overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm"}>
          {!compact && <div className="px-6 py-5 border-b border-slate-200 bg-slate-50">
            <div className="text-sm font-semibold text-slate-700">Vendor Item Details</div>
            <div className="text-xs text-slate-500 mt-1">Fill out the supplier-specific item details and product catalog link.</div>
          </div>}

          <div className={compact ? "min-h-0 overflow-y-auto" : ""}>
          <fieldset disabled={saving} className={compact ? "grid min-w-0 gap-4 p-5 sm:grid-cols-2" : "min-w-0 space-y-4 p-6"}>
            {/* Item Name */}
            <div>
              <label htmlFor="vendor-item-name" className="block text-sm font-semibold text-slate-700">Vendor Item Name</label>
              <input id="vendor-item-name" required autoFocus={compact}
                className="mt-2 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                onChange={(e) => setItemName(e.target.value)}
                type="text"
                placeholder="e.g. Chlorine Tabs"
                value={itemName}
              />
            </div>

            {/* SKU */}
            <div>
              <label htmlFor="vendor-item-sku" className="block text-sm font-semibold text-slate-700">SKU</label>
              <input id="vendor-item-sku"
                className="mt-2 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                onChange={(e) => setSku(e.target.value)}
                type="text"
                placeholder="e.g. SKU-1234"
                value={sku}
              />
            </div>

            {/* Selects Grid */}
            <div className="grid grid-cols-1 gap-4 sm:col-span-2 sm:grid-cols-2">
              <div>
                <label htmlFor="vendor-item-vendor" className="block text-sm font-semibold text-slate-700">Vendor</label>
                <div className="mt-2">
                  <Select inputId="vendor-item-vendor"
                    value={vender}
                    options={venderList}
                    onChange={handleVenderChange}
                    isSearchable
                    placeholder="Select a Vendor"
                    styles={selectStyles}
                    isDisabled={saving || Boolean(initialItem?.vendor)}
                    menuPosition={compact ? "fixed" : "absolute"}
                    theme={databaseItemSelectTheme}
                  />
                </div>
              </div>

              <div>
                <label htmlFor="vendor-item-uom" className="block text-sm font-semibold text-slate-700">U.O.M.</label>
                <div className="mt-2">
                  <Select inputId="vendor-item-uom"
                    value={uom}
                    options={uomList}
                    onChange={handleUOMChange}
                    isSearchable
                    placeholder="Select a UOM"
                    styles={selectStyles}
                    isDisabled={saving}
                    menuPosition={compact ? "fixed" : "absolute"}
                    theme={databaseItemSelectTheme}
                  />
                </div>
              </div>

              <div>
                <label htmlFor="vendor-item-category" className="block text-sm font-semibold text-slate-700">Category</label>
                <div className="mt-2">
                  <Select inputId="vendor-item-category"
                    value={category}
                    options={categoryList}
                    onChange={handleCategoryChange}
                    isSearchable
                    placeholder="Select a Category"
                    styles={selectStyles}
                    isDisabled={saving}
                    menuPosition={compact ? "fixed" : "absolute"}
                    theme={databaseItemSelectTheme}
                  />
                </div>
              </div>

              <div>
                <label htmlFor="vendor-item-subcategory" className="block text-sm font-semibold text-slate-700">Sub-category</label>
                <div className="mt-2">
                  <Select inputId="vendor-item-subcategory"
                    value={subcategory}
                    options={subcategoryList}
                    onChange={handleSubcategoryChange}
                    isSearchable
                    placeholder="Select a Sub-category"
                    styles={selectStyles}
                    isDisabled={saving}
                    menuPosition={compact ? "fixed" : "absolute"}
                    theme={databaseItemSelectTheme}
                  />
                </div>
              </div>
            </div>

            <PhotoContainer className="rounded-lg border border-slate-200 bg-slate-50 p-4 sm:col-span-2">
              {compact && <summary className="cursor-pointer text-sm font-semibold text-slate-700">Photo (optional)</summary>}
              <div className={`flex flex-col gap-4 sm:flex-row sm:items-start ${compact ? "mt-4" : ""}`}>
                <div className="h-24 w-24 shrink-0 overflow-hidden rounded-md border border-slate-200 bg-white">
                  {photoPreviewUrl || photoUrl ? (
                    <img
                      src={photoPreviewUrl || photoUrl}
                      alt=""
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-xs font-semibold text-slate-400">
                      Photo
                    </div>
                  )}
                </div>

                <div className="min-w-0 flex-1 space-y-3">
                  <div>
                    <label htmlFor="vendor-item-photo" className="block text-sm font-semibold text-slate-700">Vendor Item Photo</label>
                    <input id="vendor-item-photo"
                      className="mt-2 block w-full text-sm text-slate-700 file:mr-3 file:rounded-md file:border-0 file:bg-blue-50 file:px-3 file:py-2 file:text-sm file:font-semibold file:text-blue-700 hover:file:bg-blue-100"
                      type="file"
                      accept="image/*"
                      onChange={handlePhotoFileChange}
                    />
                    {photoFile ? (
                    <p className="mt-1 text-xs text-slate-500">{photoFile.name} will upload when you create the vendor item.</p>
                    ) : null}
                    {photoError ? (
                      <p className="mt-1 text-xs font-semibold text-red-600">{photoError}</p>
                    ) : null}
                  </div>

                  <div>
                    <label htmlFor="vendor-item-photo-url" className="block text-sm font-semibold text-slate-700">Photo URL</label>
                    <input id="vendor-item-photo-url"
                      className="mt-2 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                      type="url"
                      placeholder="https://..."
                      value={photoUrl}
                      onChange={(e) => setPhotoUrl(e.target.value)}
                    />
                  </div>
                </div>
              </div>
            </PhotoContainer>

            {/* Rate */}
            <div>
              <label htmlFor="vendor-item-cost" className="block text-sm font-semibold text-slate-700">Rate</label>
              <div className="mt-2 flex items-center gap-2 rounded-md border border-slate-300 bg-white px-3 py-2 shadow-sm focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-100">
                <span className="text-sm font-semibold text-slate-500">$</span>
                <input id="vendor-item-cost"
                  className="w-full bg-transparent text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none"
                  onChange={(e) => rateInput(e)}
                  type="text"
                  placeholder="0.00"
                  value={rate}
                />
              </div>
              <div className="text-xs text-slate-500 mt-1">Supplier unit cost.</div>
            </div>

            {/* Billable Toggle + Billing Rate */}
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-semibold text-slate-800">Billing</div>
                  <div className="text-xs text-slate-500 mt-1">
                    Mark billable to set the customer-facing sell price.
                  </div>
                </div>

                {billable ? (
                  <button
                    type="button"
                    onClick={(e) => billableFalse(e)}
                    className="inline-flex items-center justify-center rounded-md bg-emerald-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-700"
                  >
                    Billable
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={(e) => billableTrue(e)}
                    className="inline-flex items-center justify-center rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
                  >
                    Not Billable
                  </button>
                )}
              </div>

              {billable && (
                <div className="mt-4">
                  <label htmlFor="vendor-item-sell-price" className="block text-sm font-semibold text-slate-700">Sell Price</label>
                  <div className="mt-2 flex items-center gap-2 rounded-md border border-slate-300 bg-white px-3 py-2 shadow-sm focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-100">
                    <span className="text-sm font-semibold text-slate-500">$</span>
                    <input id="vendor-item-sell-price"
                      className="w-full bg-transparent text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none"
                      onChange={(e) => sellPriceInput(e)}
                      type="text"
                      placeholder="0.00"
                      value={sellPrice}
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="rounded-lg border border-blue-100 bg-blue-50 p-4 sm:col-span-2">
              <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                <div>
                  <div className="text-sm font-semibold text-blue-950">Product Catalog Link</div>
                  <div className="mt-1 text-xs leading-5 text-blue-800">
                    Connect customer pricing for jobs and approvals while keeping supplier costs and receipt history with this vendor item.
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {[
                    { value: "create", label: "Create Product" },
                    { value: "connect", label: "Connect Product" },
                    { value: "skip", label: "Skip" },
                  ].map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      onClick={() => setProductLinkMode(option.value)}
                      className={`rounded-md px-3 py-2 text-xs font-bold transition ${
                        productLinkMode === option.value
                          ? "bg-blue-700 text-white"
                          : "border border-blue-200 bg-white text-blue-800 hover:bg-blue-100"
                      }`}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>

              {productLinkMode === "connect" ? (
                <div className="mt-4">
                  <label htmlFor="vendor-item-existing-product" className="block text-sm font-semibold text-blue-950">Existing Product</label>
                  <div className="mt-2">
                    <Select inputId="vendor-item-existing-product"
                      value={selectedProduct}
                      options={productOptions}
                      onChange={setSelectedProduct}
                      isSearchable
                      isClearable
                      placeholder="Search the Product Catalog"
                      filterOption={(option, inputValue) =>
                        option.data.searchText.toLowerCase().includes(inputValue.toLowerCase())
                      }
                      styles={selectStyles}
                    isDisabled={saving}
                    menuPosition={compact ? "fixed" : "absolute"}
                      theme={databaseItemSelectTheme}
                    />
                  </div>
                </div>
              ) : null}

              {productLinkMode === "create" ? (
                <div className="mt-4 grid gap-4 md:grid-cols-2">
                  <div>
                    <label htmlFor="vendor-item-product-name" className="block text-sm font-semibold text-blue-950">Product Name</label>
                    <input id="vendor-item-product-name"
                      className="mt-2 w-full rounded-md border border-blue-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                      onChange={(e) => { setProductName(e.target.value); setProductNameEdited(true); }}
                      type="text"
                      placeholder="Generic product name"
                      value={productName}
                    />
                  </div>
                  <div>
                    <label htmlFor="vendor-item-product-price" className="block text-sm font-semibold text-blue-950">Product Sell Price</label>
                    <div className="mt-2 flex items-center gap-2 rounded-md border border-blue-200 bg-white px-3 py-2 shadow-sm focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-100">
                      <span className="text-sm font-semibold text-slate-500">$</span>
                      <input id="vendor-item-product-price"
                        className="w-full bg-transparent text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none"
                        onChange={(e) => setProductSellPrice(e.target.value.replace(/[^\d.]/g, ""))}
                        type="text"
                        placeholder="0.00"
                        value={productSellPrice}
                      />
                    </div>
                  </div>
                  <ProductAvailabilityFields
                    className="md:col-span-2"
                    value={productAvailability}
                    onChange={(patch) => setProductAvailability((current) => ({ ...current, ...patch }))}
                    disabled={saving}
                  />
                </div>
              ) : null}
            </div>

            {/* Color / Size / Description */}
            <div className="grid grid-cols-1 gap-4 sm:col-span-2 sm:grid-cols-2">
              <div>
                <label htmlFor="vendor-item-color" className="block text-sm font-semibold text-slate-700">Color</label>
                <input id="vendor-item-color"
                  className="mt-2 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                  onChange={(e) => setColor(e.target.value)}
                  type="text"
                  placeholder="e.g. White"
                  value={color}
                />
              </div>

              <div>
                <label htmlFor="vendor-item-size" className="block text-sm font-semibold text-slate-700">Size</label>
                <input id="vendor-item-size"
                  className="mt-2 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                  onChange={(e) => setSize(e.target.value)}
                  type="text"
                  placeholder="e.g. 25lb"
                  value={size}
                />
              </div>
            </div>

            <div>
              <label htmlFor="vendor-item-description" className="block text-sm font-semibold text-slate-700">Description</label>
              <input id="vendor-item-description"
                className="mt-2 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                onChange={(e) => setDescription(e.target.value)}
                type="text"
                placeholder="Short description"
                value={description}
              />
            </div>

            <div>
              <label htmlFor="vendor-item-tracking" className="block text-sm font-semibold text-slate-700">Tracking</label>
              <input id="vendor-item-tracking"
                className="mt-2 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                onChange={(e) => setTracking(e.target.value)}
                type="text"
                placeholder="Optional linked tracking/template ID"
                value={tracking}
              />
            </div>

            {allowsLinkedDosages && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 sm:col-span-2">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <div className="text-sm font-semibold text-slate-800">Linked Dosages</div>
                    <div className="mt-1 text-xs text-slate-500">
                      Purchases of this item will count toward the selected dosage templates in the waste report.
                    </div>
                  </div>
                  <span className="rounded-md bg-white px-2 py-1 text-xs font-bold text-slate-600">
                    {linkedDosageIds.length} selected
                  </span>
                </div>

                <input
                  className="mt-4 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                  type="search"
                  value={dosageSearchTerm}
                  onChange={(event) => setDosageSearchTerm(event.target.value)}
                  placeholder="Search dosage name, amount, or unit"
                />

                <div className="mt-4 grid max-h-72 gap-2 overflow-y-auto md:grid-cols-2">
                  {filteredDosages.map((dosage) => {
                    const checked = linkedDosageIds.includes(dosage.id);
                    return (
                      <label
                        key={dosage.id}
                        className={`flex items-start gap-3 rounded-md border px-3 py-2 text-sm transition ${
                          checked ? "border-blue-300 bg-white text-blue-900" : "border-slate-200 bg-white text-slate-700 hover:border-blue-200"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleLinkedDosageId(dosage.id)}
                          className="mt-1 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                        />
                        <span>
                          <span className="block font-semibold">{dosage.name || dosage.chemType || "Unnamed dosage"}</span>
                          <span className="block text-xs text-slate-500">{dosageLabel(dosage)}</span>
                        </span>
                      </label>
                    );
                  })}

                  {filteredDosages.length === 0 ? (
                    <p className="rounded-md border border-dashed border-slate-300 bg-white p-4 text-sm text-slate-500">
                      No dosage templates match that search.
                    </p>
                  ) : null}
                </div>

                {selectedLinkedDosages.length ? (
                  <div className="mt-4 flex flex-wrap gap-2">
                    {selectedLinkedDosages.map((dosage) => (
                      <span key={dosage.id} className="rounded-md bg-blue-100 px-3 py-1 text-xs font-semibold text-blue-800">
                        {dosage.name || dosage.chemType || "Unnamed dosage"}
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
            )}

            {allowsEquipmentMapping && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 sm:col-span-2">
                <div className="mb-4">
                  <div className="text-sm font-semibold text-slate-800">Equipment Mapping</div>
                  <div className="mt-1 text-xs text-slate-500">
                    Connect this product to universal equipment or enter a custom equipment type, make, and model.
                  </div>
                </div>
                <EquipmentCatalogPicker
                  value={equipmentMapping}
                  onChange={setEquipmentMapping}
                  preferCustom
                  inputClassName="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                  labelClassName="block text-xs font-bold uppercase tracking-wide text-slate-600"
                  gridClassName="grid grid-cols-1 gap-3 md:grid-cols-3"
                  labels={{ type: "Equipment Type", make: "Make", model: "Model" }}
                />
              </div>
            )}
          </fieldset>
          </div>

          {/* Actions */}
          <div className="shrink-0 border-t border-slate-200 bg-white px-5 py-4">
            {saveError && <p role="alert" className="mb-3 text-sm font-semibold text-red-700">{saveError}</p>}
            <div className="flex flex-wrap justify-end gap-2">
              {compact && <button type="button" disabled={saving} onClick={onCancel} className={workspaceButtonClass({ tone: "slate" })}>Cancel</button>}
              <button type="submit" disabled={saving || !recentlySelectedCompany} className={workspaceButtonClass({ tone: "blue", className: compact ? "" : "w-full" })}>
                {saving ? "Creating..." : "Create Vendor Item"}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};

export default CreateNewDataBaseItem;
