import WorkspaceHeader from '../../../components/workspace/WorkspaceHeader';
import React, { useState, useEffect, useContext, useMemo, useRef } from "react";
import { Link, useParams, useNavigate } from "react-router-dom";
import {
    query,
    collection,
    getDocs,
    getDocsFromServer,
    doc,
    getDoc,
    where,
    limit,
    updateDoc,
    writeBatch,
    runTransaction,
    arrayUnion,
    arrayRemove,
    serverTimestamp,
} from "firebase/firestore";
import { ref, uploadBytes, getDownloadURL } from "firebase/storage";
import { db, storage } from "../../../utils/config";
import { Context } from "../../../context/AuthContext";
import useCompanyPermissions from "../../../hooks/useCompanyPermissions";
import { format } from "date-fns";
import Select from "react-select";
import { appAlert, appConfirm } from "../../../utils/appDialog";
import { userFacingErrorMessage } from "../../../utils/permissionErrors";
import { compareCompanyUsersByName } from "../../../utils/companyUsers";
import ShareItemButton from "../../components/share/ShareItemButton";
import { FaCheckCircle, FaEdit, FaPlus, FaSave, FaTimes, FaTrash, FaUndo } from "react-icons/fa";
import { emailReceiptButton, receiptReviewPath } from "./emailReceiptApi";
import ReceiptLineItemDialog from "./AddReceiptLineItemDialog";
import { readJobLinks, readShoppingLinks } from "./purchaseReconciliationReads";
import { receiptLineEdit, receiptLineLockReason, receiptLineValues } from "./receiptLineItems";

const ReceiptDetailView = () => {
    const { recentlySelectedCompany, emailWorkflowFlags } = useContext(Context);
    const { receiptId } = useParams();

    return <ReceiptDetail key={`${recentlySelectedCompany}/${receiptId}`}
        recentlySelectedCompany={recentlySelectedCompany} receiptId={receiptId} emailWorkflowFlags={emailWorkflowFlags} />;
};

const ReceiptDetail = ({ recentlySelectedCompany, receiptId, emailWorkflowFlags }) => {
    const { can } = useCompanyPermissions();
    const navigate = useNavigate();
    const fileInputRef = useRef(null);

    const [purchaseList, setPurchaseList] = useState([]);
    const [isLoading, setIsLoading] = useState(true);
    const [updating, setUpdating] = useState(false);
    const [uploadingFiles, setUploadingFiles] = useState(false);
    const [edit, setEdit] = useState(false);
    const [lineItemEditor, setLineItemEditor] = useState(null);
    const [receiptLoaded, setReceiptLoaded] = useState(false);
    const [companyUserList, setCompanyUserList] = useState([]);
    const [selectedTech, setSelectedTech] = useState(null);

    const [receipt, setReceipt] = useState({
        id: "",
        cost: "",
        costAfterTax: "",
        costRaw: 0,
        costAfterTaxRaw: 0,
        tax: "",
        taxRaw: 0,
        date: "",
        dateRaw: null,
        invoiceNum: "",
        referenceNumber: "",
        numberOfItems: "",
        pdfUrlList: [],
        purchasedItemIds: [],
        storeId: "",
        storeName: "",
        techId: "",
        techName: "",
    });

    const [editForm, setEditForm] = useState({
        invoiceNum: "",
        date: "",
        numberOfItems: "",
        storeName: "",
        techId: "",
        techName: "",
        cost: "",
        costAfterTax: "",
    });

    const selectTheme = (theme) => ({
        ...theme,
        borderRadius: 12,
        colors: {
            ...theme.colors,
            primary25: "#EFF6FF",
            primary: "#2563EB",
            neutral0: "#FFFFFF",
            neutral20: "#D1D5DB",
            neutral30: "#9CA3AF",
        },
    });

    const selectStyles = {
        control: (base, state) => ({
            ...base,
            minHeight: 44,
            borderRadius: 12,
            borderColor: state.isFocused ? "#2563EB" : "#D1D5DB",
            boxShadow: state.isFocused ? "0 0 0 2px rgba(37,99,235,0.25)" : "none",
            "&:hover": { borderColor: state.isFocused ? "#2563EB" : "#9CA3AF" },
        }),
        menu: (base) => ({ ...base, borderRadius: 12, overflow: "hidden", zIndex: 50 }),
    };

    const normalizeTextValue = (value) => String(value || "").trim();

    const getCompanyUserId = (userOption) =>
        userOption?.userId || userOption?.id || userOption?.value || "";

    const getCompanyUserDisplayName = (userOption) =>
        normalizeTextValue(
            userOption?.userName ||
            userOption?.name ||
            userOption?.label ||
            `${userOption?.firstName || ""} ${userOption?.lastName || ""}`
        );

    const buildCompanyUserOption = (userData, docId = "") => {
        const userId = userData.userId || userData.id || docId || "";
        const userName = getCompanyUserDisplayName(userData) || userData.email || "Unnamed Technician";

        return {
            ...userData,
            id: userData.id || docId || userId,
            userId,
            userName,
            value: userId,
            label: userName,
        };
    };

    const resolveTechOption = (techId, techName, options = companyUserList) => {
        const normalizedTechId = normalizeTextValue(techId);
        const normalizedTechName = normalizeTextValue(techName);
        const lowerTechName = normalizedTechName.toLowerCase();

        const matchingOption =
            options.find((option) => normalizedTechId && getCompanyUserId(option) === normalizedTechId) ||
            options.find((option) => lowerTechName && getCompanyUserDisplayName(option).toLowerCase() === lowerTechName);

        if (matchingOption) return matchingOption;
        if (!normalizedTechId && !normalizedTechName) return null;

        return {
            id: normalizedTechId || "receipt-tech",
            userId: normalizedTechId,
            userName: normalizedTechName || "Unknown Technician",
            value: normalizedTechId || normalizedTechName,
            label: normalizedTechName || "Unknown Technician",
        };
    };

    useEffect(() => {
        fetchReceipt();
    }, [recentlySelectedCompany, receiptId]);

    useEffect(() => {
        const fetchCompanyUsers = async () => {
            if (!recentlySelectedCompany) {
                setCompanyUserList([]);
                setSelectedTech(null);
                return;
            }

            try {
                const usersRef = collection(db, "companies", recentlySelectedCompany, "companyUsers");
                const snapshot = await getDocs(query(usersRef));
                const users = snapshot.docs
                    .map((docSnap) => buildCompanyUserOption(docSnap.data(), docSnap.id))
                    .sort(compareCompanyUsersByName);

                setCompanyUserList(users);
            } catch (error) {
                console.log("Error loading company users for receipt detail");
                console.log(error);
            }
        };

        fetchCompanyUsers();
    }, [recentlySelectedCompany]);

    useEffect(() => {
        if (edit) return;
        setSelectedTech(resolveTechOption(receipt.techId, receipt.techName, companyUserList));
    }, [companyUserList, edit, receipt.techId, receipt.techName]);

    const fetchReceipt = async () => {
        try {
            setIsLoading(true);

            const docRef = doc(db, "companies", recentlySelectedCompany, "receipts", receiptId);
            const docSnap = await getDoc(docRef);

            if (docSnap.exists()) {
                const data = docSnap.data();

                const formattedDate = data.date?.toDate
                    ? format(data.date.toDate(), "MM / d / yyyy")
                    : "";
                const dateRaw = data.date?.toDate ? data.date.toDate() : data.date || null;

                const receiptData = {
                    id: data.id || docSnap.id || "",
                    cost: formatCurrency((data.cost || 0) / 100),
                    costAfterTax: formatCurrency((data.costAfterTax || 0) / 100),
                    costRaw: data.cost || 0,
                    costAfterTaxRaw: data.costAfterTax || 0,
                    tax: formatCurrency((data.tax || Math.max((data.costAfterTax || 0) - (data.cost || 0), 0)) / 100),
                    taxRaw: data.tax || Math.max((data.costAfterTax || 0) - (data.cost || 0), 0),
                    date: formattedDate,
                    dateRaw,
                    invoiceNum: data.invoiceNum || "",
                    referenceNumber: data.referenceNumber || data.receiptReferenceNumber || data.receiptNumber || data.id || docSnap.id || "",
                    numberOfItems: data.numberOfItems || 0,
                    pdfUrlList: data.pdfUrlList || [],
                    purchasedItemIds: data.purchasedItemIds || [],
                    storeId: data.storeId || "",
                    storeName: data.storeName || "",
                    techId: data.techId || "",
                    techName: data.techName || data.tech || "",
                    emailReceiptSourceId: data.emailReceiptSourceId || "",
                    creditDocument: data.creditDocument === true,
                    hasReturns: data.hasReturns === true,
                    ignoredEmailReceiptLines: data.ignoredEmailReceiptLines || [],
                };

                setReceipt(receiptData);

                setEditForm({
                    invoiceNum: data.invoiceNum || "",
                    date: dateRaw ? format(dateRaw, "yyyy-MM-dd") : "",
                    numberOfItems: data.numberOfItems || 0,
                    storeName: data.storeName || "",
                    techId: data.techId || "",
                    techName: data.techName || data.tech || "",
                    cost: ((data.cost || 0) / 100).toString(),
                    costAfterTax: ((data.costAfterTax || 0) / 100).toString(),
                });

                const querySnapshot = await getDocs(linkedPurchasesQuery());

                const purchases = querySnapshot.docs.map((docSnap) => {
                    const purchaseData = docSnap.data();
                    const formattedPurchaseDate = purchaseData.date?.toDate
                        ? format(purchaseData.date.toDate(), "MM / d / yyyy")
                        : "";

                    const line = receiptLineValues(purchaseData);

                    return {
                        id: purchaseData.id || docSnap.id,
                        documentId: docSnap.id,
                        itemId: purchaseData.itemId || purchaseData.dbItemId || purchaseData.dataBaseItemId || "",
                        productId: purchaseData.productId || purchaseData.genericItemId || "",
                        productName: purchaseData.productName || purchaseData.genericItemName || "Product",
                        ...line,
                        lockReason: receiptLineLockReason(purchaseData),
                        category: purchaseData.category || "Uncategorized",
                        invoiceNum: purchaseData.invoiceNum,
                        techId: purchaseData.techId || "",
                        techName: purchaseData.techName || purchaseData.tech || "",
                        venderName: purchaseData.venderName,
                        date: formattedPurchaseDate,
                        returned: !!purchaseData.returned,
                        originalPurchaseId: purchaseData.originalPurchaseId || "",
                        originalInvoiceNum: purchaseData.originalInvoiceNum || "",
                        vendorReturnedQuantity: purchaseData.vendorReturnedQuantity || 0,
                        receiptTotalCents: Number.isSafeInteger(purchaseData.originalPurchaseLineAmountCents)
                            ? purchaseData.originalPurchaseLineAmountCents : line.totalCents,
                        status: purchaseData.status || "",
                    };
                });

                setPurchaseList(purchases);
                setReceiptLoaded(true);
            } else {
                setPurchaseList([]);
                setReceiptLoaded(false);
                console.log("No such document!");
            }
        } catch (error) {
            console.log("Error loading receipt detail");
            console.log(error);
        } finally {
            setIsLoading(false);
        }
    };

    function formatCurrency(number, locale = "en-US", currency = "USD") {
        return new Intl.NumberFormat(locale, {
            style: "currency",
            currency,
        }).format(number || 0);
    }

    const itemSummary = useMemo(() => {
        const subtotalCents = purchaseList.reduce((total, item) => total + (item.receiptTotalCents || 0), 0);
        const storedTax = Number(receipt.taxRaw || Math.max((receipt.costAfterTaxRaw || 0) - (receipt.costRaw || 0), 0)) / 100;
        const storedTotal = Number(receipt.costAfterTaxRaw || 0) / 100;

        return {
            subtotal: subtotalCents / 100,
            storedTax,
            storedTotal,
            subtotalDifferenceCents: Number(receipt.costRaw || 0) - subtotalCents,
        };
    }, [purchaseList, receipt.costAfterTaxRaw, receipt.costRaw, receipt.taxRaw]);

    const receiptReferenceNumber = receipt.referenceNumber || receipt.id || receiptId;
    const returnedItemCount = useMemo(
        () => purchaseList.filter((item) => item.returned).length,
        [purchaseList]
    );
    const allItemsReturned = purchaseList.length > 0 && returnedItemCount === purchaseList.length;
    const linkedReturns = receipt.hasReturns || purchaseList.some(item => item.vendorReturnedQuantity > 0 || item.originalPurchaseId);
    const canEditLineItem = receiptLoaded && can("104");
    const canAddLineItem = canEditLineItem && can("102");
    const canDeleteLineItem = canEditLineItem && can("106");
    const lineActionsDisabled = isLoading || updating || uploadingFiles || edit;
    const companyCollection = (name) => collection(db, "companies", recentlySelectedCompany, name);
    const linkedPurchasesQuery = () => query(companyCollection("purchasedItems"), where("receiptId", "==", receiptId));

    const addLineItem = async ({ id, name, quantityString, price }) => {
        const receiptRef = doc(db, "companies", recentlySelectedCompany, "receipts", receiptId);
        const purchaseRef = doc(db, "companies", recentlySelectedCompany, "purchasedItems", id);

        await runTransaction(db, async (transaction) => {
            const snapshot = await transaction.get(receiptRef);
            if (!snapshot.exists()) throw new Error("This receipt was removed.");

            const data = snapshot.data();
            // Use the server list after reading the receipt so a stale tab can't reattach a deleted purchase.
            const linked = await getDocsFromServer(linkedPurchasesQuery());
            const linkedIds = new Set(linked.docs.map((item) => item.id));
            if (linkedIds.has(id)) return;

            const vendorId = data.storeId || data.vendorId || data.venderId || "";
            const vendorName = data.storeName || data.vendorName || data.venderName || "";
            const techName = data.techName || data.tech || "";
            transaction.set(purchaseRef, {
                id,
                receiptId,
                name,
                quantityString,
                price,
                invoiceNum: data.invoiceNum || "",
                date: data.date || serverTimestamp(),
                vendorId,
                vendorName,
                venderId: vendorId,
                venderName: vendorName,
                techId: data.techId || "",
                techName,
                itemId: "",
                category: "Uncategorized",
                billable: false,
                billingRate: 0,
                invoiced: false,
                returned: false,
                status: "Non-billable",
                customerId: "",
                customerName: "",
                sku: "",
                notes: "",
                jobId: "",
                assignedToJob: false,
                assignmentStatus: "unassigned",
                billingOwner: "purchasedItem",
                source: "receiptDetail",
                createdAt: serverTimestamp(),
            });
            transaction.update(receiptRef, {
                purchasedItemIds: [...linkedIds, id],
                numberOfItems: linkedIds.size + 1,
            });
        });

        setLineItemEditor(null);
        await fetchReceipt();
    };

    const changeLineItem = async (item, changes) => {
        const receiptRef = doc(db, "companies", recentlySelectedCompany, "receipts", receiptId);
        const purchaseRef = doc(db, "companies", recentlySelectedCompany, "purchasedItems", item.documentId);

        await runTransaction(db, async (transaction) => {
            const [receiptSnapshot, purchaseSnapshot] = await Promise.all([
                transaction.get(receiptRef), transaction.get(purchaseRef),
            ]);
            if (!receiptSnapshot.exists()) throw new Error("This receipt was removed.");
            if (!purchaseSnapshot.exists() && !changes) return;
            const purchase = purchaseSnapshot.data();
            if (purchase?.receiptId !== receiptId) throw new Error("This line item is no longer attached to this receipt.");
            const lockReason = receiptLineLockReason(purchase);
            if (lockReason) throw new Error(lockReason);

            const ids = [...new Set([item.documentId, purchase.id].filter((id) => typeof id === "string" && id))];
            const [jobLinks, shoppingLinks, returns] = await Promise.all([
                readJobLinks(companyCollection("workOrders"), ids, getDocsFromServer),
                readShoppingLinks(companyCollection("shoppingList"), ids, getDocsFromServer),
                getDocsFromServer(query(companyCollection("purchasedItems"), where("originalPurchaseId", "in", ids), limit(1))),
            ]);
            if (jobLinks.length || shoppingLinks.length || returns.docs.length) {
                throw new Error("This line is linked to a job, shopping list, or return.");
            }

            if (changes) {
                const patch = receiptLineEdit(purchase, item, changes);
                if (patch) transaction.update(purchaseRef, { ...patch, updatedAt: serverTimestamp() });
                return;
            }

            const latest = receiptLineValues(purchase);
            if (Object.keys(latest).some((field) => !Object.is(latest[field], item[field]))) {
                throw new Error("This line item changed. Refresh the receipt and review it before deleting.");
            }
            const linked = await getDocsFromServer(linkedPurchasesQuery());
            const purchasedItemIds = linked.docs.map((record) => record.id).filter((id) => id !== item.documentId);
            transaction.update(receiptRef, { purchasedItemIds, numberOfItems: purchasedItemIds.length });
            transaction.delete(purchaseRef);
        });

        setLineItemEditor(null);
        await fetchReceipt();
    };

    const deleteLineItem = async (item) => {
        const confirmed = await appConfirm({
            title: "Delete line item",
            message: `Remove ${item.name || "this line"} from the receipt and delete its purchased item?`,
            confirmLabel: "Delete line item",
            variant: "danger",
        });
        if (!confirmed) return;

        try {
            setUpdating(true);
            await changeLineItem(item, null);
        } catch (error) {
            await appAlert({ title: "Could not delete line item", message: userFacingErrorMessage(error) });
        } finally {
            setUpdating(false);
        }
    };

    const handleEditFieldChange = (field, value) => {
        setEditForm((prev) => ({
            ...prev,
            [field]: value,
        }));
    };

    const handleTechChange = (selectedOption) => {
        setSelectedTech(selectedOption);
        setEditForm((prev) => ({
            ...prev,
            techId: getCompanyUserId(selectedOption),
            techName: getCompanyUserDisplayName(selectedOption),
        }));
    };

    const editJob = () => {
        const currentTech = resolveTechOption(receipt.techId, receipt.techName, companyUserList);
        setEditForm({
            invoiceNum: receipt.invoiceNum || "",
            date: receipt.dateRaw ? format(receipt.dateRaw, "yyyy-MM-dd") : "",
            numberOfItems: receipt.numberOfItems || 0,
            storeName: receipt.storeName || "",
            techId: receipt.techId || "",
            techName: receipt.techName || "",
            cost: ((receipt.costRaw || 0) / 100).toString(),
            costAfterTax: ((receipt.costAfterTaxRaw || 0) / 100).toString(),
        });
        setSelectedTech(currentTech);
        setEdit(true);
    };

    const cancelEditJob = () => {
        setEdit(false);
        setSelectedTech(resolveTechOption(receipt.techId, receipt.techName, companyUserList));
        setEditForm({
            invoiceNum: receipt.invoiceNum || "",
            date: receipt.dateRaw ? format(receipt.dateRaw, "yyyy-MM-dd") : "",
            numberOfItems: receipt.numberOfItems || 0,
            storeName: receipt.storeName || "",
            techId: receipt.techId || "",
            techName: receipt.techName || "",
            cost: ((receipt.costRaw || 0) / 100).toString(),
            costAfterTax: ((receipt.costAfterTaxRaw || 0) / 100).toString(),
        });
    };

    const saveEditChanges = async () => {
        try {
            setUpdating(true);

            const docRef = doc(db, "companies", recentlySelectedCompany, "receipts", receiptId);
            const parsedDate = editForm.date ? new Date(`${editForm.date}T00:00:00`) : null;
            const costCents = Math.round((parseFloat(editForm.cost || 0) || 0) * 100);
            const costAfterTaxCents = Math.round((parseFloat(editForm.costAfterTax || 0) || 0) * 100);
            const nextTechId = getCompanyUserId(selectedTech);
            const nextTechName = getCompanyUserDisplayName(selectedTech);
            const itemCount = parseInt(editForm.numberOfItems || 0, 10);

            const updatePayload = {
                invoiceNum: editForm.invoiceNum || "",
                ...(parsedDate ? { date: parsedDate } : {}),
                ...(itemCount !== Number(receipt.numberOfItems) ? { numberOfItems: itemCount } : {}),
                storeName: editForm.storeName || "",
                techId: nextTechId,
                techName: nextTechName,
                tech: nextTechName,
                cost: costCents,
                costAfterTax: costAfterTaxCents,
                tax: Math.max(costAfterTaxCents - costCents, 0),
            };

            const linkedPurchasesQuery = query(
                collection(db, "companies", recentlySelectedCompany, "purchasedItems"),
                where("receiptId", "==", receiptId)
            );
            await runTransaction(db, async (transaction) => {
                // Adding a line also updates the receipt, so the linked-purchase query retries if a line is added here.
                const snapshot = await transaction.get(docRef);
                if (!snapshot.exists()) throw new Error("This receipt was removed.");
                const linkedPurchasesSnap = await getDocsFromServer(linkedPurchasesQuery);

                transaction.update(docRef, updatePayload);
                linkedPurchasesSnap.docs.forEach((purchaseDoc) => {
                    transaction.update(purchaseDoc.ref, {
                        invoiceNum: updatePayload.invoiceNum,
                        ...(parsedDate ? { date: parsedDate } : {}),
                        venderName: updatePayload.storeName,
                        vendorName: updatePayload.storeName,
                        techId: updatePayload.techId,
                        techName: updatePayload.techName,
                        tech: updatePayload.tech,
                    });
                });
            });

            setReceipt((prev) => ({
                ...prev,
                ...updatePayload,
                costRaw: updatePayload.cost,
                costAfterTaxRaw: updatePayload.costAfterTax,
                taxRaw: updatePayload.tax,
                cost: formatCurrency(updatePayload.cost / 100),
                costAfterTax: formatCurrency(updatePayload.costAfterTax / 100),
                tax: formatCurrency(updatePayload.tax / 100),
                dateRaw: parsedDate || prev.dateRaw,
                date: parsedDate ? format(parsedDate, "MM / d / yyyy") : prev.date,
            }));

            setPurchaseList((prev) =>
                prev.map((item) => ({
                    ...item,
                    invoiceNum: updatePayload.invoiceNum,
                    date: parsedDate ? format(parsedDate, "MM / d / yyyy") : item.date,
                    venderName: updatePayload.storeName,
                    techId: updatePayload.techId,
                    techName: updatePayload.techName,
                }))
            );

            setEdit(false);
        } catch (error) {
            console.log(error);
            console.log("Receipt Detail View Save");
        } finally {
            setUpdating(false);
        }
    };

    const deleteJob = async () => {
        if (linkedReturns) return;
        const confirmed = await appConfirm({
            title: "Delete Receipt",
            message: "Delete this receipt and all purchased items attached to it?",
            confirmLabel: "Delete Receipt",
            variant: "danger",
        });
        if (!confirmed) return;

        try {
            setUpdating(true);

            const docRef = doc(db, "companies", recentlySelectedCompany, "receipts", receiptId);
            const linkedPurchasesQuery = query(
                collection(db, "companies", recentlySelectedCompany, "purchasedItems"),
                where("receiptId", "==", receiptId)
            );
            await runTransaction(db, async (transaction) => {
                const snapshot = await transaction.get(docRef);
                if (!snapshot.exists()) return;
                const linkedPurchasesSnap = await getDocsFromServer(linkedPurchasesQuery);
                linkedPurchasesSnap.docs.forEach((purchaseDoc) => transaction.delete(purchaseDoc.ref));
                transaction.delete(docRef);
            });

            navigate("/company/purchased-items");
        } catch (error) {
            console.log(error);
            console.log("Receipt Detail View Delete");
        } finally {
            setUpdating(false);
        }
    };

    const markReceiptItemsReturned = async () => {
        if (!recentlySelectedCompany || !receiptId || purchaseList.length === 0 || allItemsReturned || linkedReturns) return;

        const confirmed = await appConfirm({
            title: "Mark Receipt Returned",
            message: `Mark all ${purchaseList.length} purchased item(s) on this receipt as returned?`,
            confirmLabel: "Mark Returned",
            variant: "danger",
        });
        if (!confirmed) return;

        try {
            setUpdating(true);

            const linkedPurchasesQuery = query(
                collection(db, "companies", recentlySelectedCompany, "purchasedItems"),
                where("receiptId", "==", receiptId)
            );
            const linkedPurchasesSnap = await getDocs(linkedPurchasesQuery);
            const batch = writeBatch(db);

            linkedPurchasesSnap.docs.forEach((purchaseDoc) => {
                batch.update(purchaseDoc.ref, {
                    returned: true,
                    returnedAt: serverTimestamp(),
                    status: "Returned",
                });
            });

            await batch.commit();

            setPurchaseList((prev) =>
                prev.map((item) => ({
                    ...item,
                    returned: true,
                    status: "Returned",
                    lockReason: item.lockReason || receiptLineLockReason({ returned: true }),
                }))
            );
        } catch (error) {
            console.log(error);
            console.log("Receipt Detail View Mark Returned");
        } finally {
            setUpdating(false);
        }
    };

    const handleAddFilesClick = () => {
        if (fileInputRef.current) {
            fileInputRef.current.click();
        }
    };

    const handleAddFiles = async (e) => {
        const files = Array.from(e.target.files || []);
        if (!files.length) return;

        try {
            setUploadingFiles(true);

            const uploadedUrls = [];

            for (const file of files) {
                const fileRef = ref(
                    storage,
                    `companies/${recentlySelectedCompany}/receipts/${receiptId}/${Date.now()}-${file.name}`
                );

                await uploadBytes(fileRef, file);
                const downloadURL = await getDownloadURL(fileRef);
                uploadedUrls.push(downloadURL);
            }

            const docRef = doc(db, "companies", recentlySelectedCompany, "receipts", receiptId);
            await updateDoc(docRef, {
                pdfUrlList: arrayUnion(...uploadedUrls),
            });

            setReceipt((prev) => ({
                ...prev,
                pdfUrlList: [...(prev.pdfUrlList || []), ...uploadedUrls],
            }));
        } catch (error) {
            console.log(error);
            console.log("Receipt Detail View Upload Files");
        } finally {
            setUploadingFiles(false);
            e.target.value = "";
        }
    };

    const removeUploadedFile = async (url) => {
        const confirmed = await appConfirm({
            title: "Remove Receipt File",
            message: "Remove this receipt file from the receipt?",
            confirmLabel: "Remove File",
            variant: "danger",
        });
        if (!confirmed) return;

        try {
            setUpdating(true);
            const docRef = doc(db, "companies", recentlySelectedCompany, "receipts", receiptId);
            await updateDoc(docRef, {
                pdfUrlList: arrayRemove(url),
            });

            setReceipt((prev) => ({
                ...prev,
                pdfUrlList: (prev.pdfUrlList || []).filter((existingUrl) => existingUrl !== url),
            }));
        } catch (error) {
            console.log(error);
            console.log("Receipt Detail View Remove File");
        } finally {
            setUpdating(false);
        }
    };

    const detailRowClass = "flex items-start justify-between gap-4 rounded-md border border-slate-200 bg-slate-50 p-3";
    const detailLabelClass = "text-sm font-semibold text-slate-500";
    const detailValueClass = "text-right font-semibold text-slate-900";
    const inputClass = "w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100";

    return (
        <div className="min-h-screen bg-slate-50 px-2 py-6 text-slate-900 sm:px-3 lg:px-4">
            <div className="w-full space-y-6">
                <WorkspaceHeader
                    title={receipt.creditDocument ? `Credit Memo ${receipt.invoiceNum}` : receipt.storeName || receipt.invoiceNum || "Receipt"}
                    description={[receipt.invoiceNum ? `Invoice ${receipt.invoiceNum}` : "", receipt.date, receipt.techName].filter(Boolean).join(" - ") || "Review receipt totals, files, and linked purchased items."}
                    meta={allItemsReturned && <span className="workspace-status workspace-status-emerald">Returned</span>}
                    backLink={{ to: "/company/receipts", label: "Back to Receipts" }}
                    actions={!edit ? (
                        <div className="flex flex-wrap items-center gap-2">
                            {emailWorkflowFlags?.alphaReceipts === true && receipt.emailReceiptSourceId && (
                                <Link to={receiptReviewPath + "/" + receipt.emailReceiptSourceId} className={emailReceiptButton}>View source email</Link>
                            )}
                            <ShareItemButton
                                type="receipt"
                                recordId={receiptId}
                                title={receipt.storeName || receipt.vendorName || receipt.invoiceNum || "Receipt"}
                                subtitle={[receipt.techName, receipt.invoiceNum].filter(Boolean).join(" - ")}
                                companyId={recentlySelectedCompany}
                                collectionPath={`companies/${recentlySelectedCompany}/receipts`}
                                webPath={`/company/receipts/detail/${receiptId}`}
                            />
                            <button
                                type="button"
                                onClick={markReceiptItemsReturned}
                                disabled={updating || purchaseList.length === 0 || allItemsReturned || linkedReturns}
                                className="inline-flex items-center gap-2 rounded-md border border-amber-200 bg-amber-50 px-4 py-2 text-sm font-semibold text-amber-800 transition hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                                <FaUndo className="text-xs" />
                                {allItemsReturned ? "Returned" : "Mark as Returned"}
                            </button>
                            <button
                                type="button"
                                onClick={editJob}
                                className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700"
                            >
                                <FaEdit className="text-xs" />
                                Edit
                            </button>
                        </div>
                    ) : (
                        <div className="flex flex-wrap gap-2">
                            <button
                                type="button"
                                onClick={saveEditChanges}
                                disabled={updating}
                                className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700 disabled:opacity-50"
                            >
                                <FaSave className="text-xs" />
                                Save
                            </button>
                            <button
                                type="button"
                                onClick={cancelEditJob}
                                disabled={updating}
                                className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
                            >
                                <FaTimes className="text-xs" />
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={deleteJob}
                                disabled={updating || linkedReturns}
                                className="inline-flex items-center gap-2 rounded-md border border-rose-200 bg-rose-50 px-4 py-2 text-sm font-semibold text-rose-700 transition hover:bg-rose-100 disabled:opacity-50"
                            >
                                <FaTrash className="text-xs" />
                                Delete
                            </button>
                        </div>
                    )}
                />

                <div className="grid grid-cols-1 gap-6 lg:grid-cols-4">
                    <div className="space-y-6 lg:col-span-3">
                        <div className="rounded-lg bg-white p-6 shadow-lg">
                            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                                <h3 className="text-xl font-bold text-gray-800">Items</h3>
                                {canAddLineItem && (
                                    <button type="button" className={`${emailReceiptButton} gap-2`}
                                        disabled={lineActionsDisabled}
                                        onClick={() => setLineItemEditor({})}>
                                        <FaPlus aria-hidden="true" /> Add line item
                                    </button>
                                )}
                            </div>
                            {receipt.ignoredEmailReceiptLines?.length > 0 && <details className="mb-4 rounded-md border border-slate-200 p-3 text-sm">
                                <summary className="cursor-pointer font-semibold text-slate-800">
                                    Ignored email lines ({receipt.ignoredEmailReceiptLines.length})
                                </summary>
                                <ul className="mt-2 list-disc space-y-1 pl-5 text-slate-700">
                                    {receipt.ignoredEmailReceiptLines.map((line, index) => <li key={line.sourceLineIndex ?? "added-" + index}>
                                        {[line.sku, line.name || "Line item", line.quantity && "Qty " + line.quantity,
                                            line.amountCents != null && formatCurrency(line.amountCents / 100)].filter(Boolean).join(" · ")}
                                    </li>)}
                                </ul>
                            </details>}

                            {purchaseList.length > 0 ? (
                                <div className="overflow-x-auto">
                                    <table className="min-w-full bg-white text-left text-sm text-gray-700">
                                        <thead className="bg-gray-100">
                                            <tr>
                                                <th className="p-4 text-left text-sm font-semibold uppercase tracking-wider text-gray-600">Name</th>
                                                <th className="p-4 text-left text-sm font-semibold uppercase tracking-wider text-gray-600">Database Item</th>
                                                <th className="p-4 text-left text-sm font-semibold uppercase tracking-wider text-gray-600">Category</th>
                                                <th className="p-4 text-left text-sm font-semibold uppercase tracking-wider text-gray-600">Technician</th>
                                                <th className="p-4 text-left text-sm font-semibold uppercase tracking-wider text-gray-600">Notes</th>
                                                <th className="p-4 text-left text-sm font-semibold uppercase tracking-wider text-gray-600">Price</th>
                                                <th className="p-4 text-left text-sm font-semibold uppercase tracking-wider text-gray-600">Quantity</th>
                                                <th className="p-4 text-left text-sm font-semibold uppercase tracking-wider text-gray-600">Total</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-gray-200">
                                            {purchaseList.map((item) => (
                                                <tr key={item.documentId} className="transition-colors hover:bg-gray-50">
                                                    <td className="whitespace-nowrap p-4 font-medium">
                                                        <Link
                                                            to={`/company/purchased-items/detail/${item.documentId}`}
                                                            className="text-blue-600 hover:text-blue-800"
                                                        >
                                                            {item.name}
                                                        </Link>
                                                        {item.productId && <Link to={`/company/product-catalog/${item.productId}`} className="mt-1 block text-xs font-semibold text-blue-700 hover:underline">Product: {item.productName}</Link>}
                                                        {item.originalPurchaseId && <Link to={`/company/purchased-items/detail/${item.originalPurchaseId}`}
                                                            className="mt-1 block text-xs font-semibold text-blue-700 hover:underline">
                                                            Original purchase {item.originalInvoiceNum}
                                                        </Link>}
                                                        {item.vendorReturnedQuantity > 0 && <span className="mt-1 block text-xs text-slate-600">
                                                            {item.vendorReturnedQuantity} returned to vendor
                                                        </span>}
                                                        <div className="mt-1 flex items-center gap-3">
                                                            {canEditLineItem && (
                                                                <button type="button" aria-label={`Edit ${item.name || "line item"}`}
                                                                    disabled={lineActionsDisabled || Boolean(item.lockReason)}
                                                                    onClick={() => setLineItemEditor({ item })}
                                                                    className="font-semibold text-blue-700 hover:underline disabled:opacity-50">
                                                                    Edit
                                                                </button>
                                                            )}
                                                            {canDeleteLineItem && (
                                                                <button type="button" aria-label={`Delete ${item.name || "line item"}`}
                                                                    disabled={lineActionsDisabled || Boolean(item.lockReason)}
                                                                    onClick={() => deleteLineItem(item)}
                                                                    className="font-semibold text-rose-700 hover:underline disabled:opacity-50">
                                                                    Delete
                                                                </button>
                                                            )}
                                                        </div>
                                                        {canEditLineItem && item.lockReason && (
                                                            <p className="mt-1 max-w-44 whitespace-normal text-xs text-slate-600">{item.lockReason}</p>
                                                        )}
                                                    </td>
                                                    <td className="whitespace-nowrap p-4">
                                                        {item.itemId ? (
                                                            <Link
                                                                to={`/company/items/detail/${item.itemId}`}
                                                                className="font-semibold text-blue-600 hover:text-blue-800"
                                                            >
                                                                Open
                                                            </Link>
                                                        ) : (
                                                            <span className="text-gray-400">—</span>
                                                        )}
                                                    </td>
                                                    <td className="whitespace-nowrap p-4">
                                                        {item.category || "Uncategorized"}
                                                    </td>
                                                    <td className="whitespace-nowrap p-4">
                                                        {item.techName || "—"}
                                                    </td>
                                                    <td className="min-w-[18rem] max-w-lg whitespace-normal break-words p-4 text-gray-600">
                                                        {item.notes || "—"}
                                                    </td>
                                                    <td className="whitespace-nowrap p-4">
                                                        {formatCurrency(item.priceCents / 100)}
                                                    </td>
                                                    <td className="whitespace-nowrap p-4">
                                                        {item.quantityString}
                                                    </td>
                                                    <td className="whitespace-nowrap p-4 font-semibold text-gray-900">
                                                        {formatCurrency(item.totalCents / 100)}
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            ) : (
                                <div className="text-sm text-gray-500 border border-dashed border-gray-300 rounded-lg p-6 text-center">
                                    No purchased items found for this receipt.
                                </div>
                            )}
                        </div>

                        <div className="rounded-lg bg-white p-6 shadow-lg">
                            <div className="flex items-center justify-between gap-4 mb-4">
                                <h3 className="text-xl font-bold text-gray-800">Uploads</h3>

                                <button
                                    type="button"
                                    onClick={handleAddFilesClick}
                                    disabled={uploadingFiles}
                                    className="py-2 px-4 bg-blue-600 text-white font-semibold rounded-lg shadow-md hover:bg-blue-700 transition disabled:opacity-50"
                                >
                                    {uploadingFiles ? "Uploading..." : "Add Photo/File"}
                                </button>

                                <input
                                    ref={fileInputRef}
                                    type="file"
                                    multiple
                                    className="hidden"
                                    accept="image/*,.pdf"
                                    onChange={handleAddFiles}
                                />
                            </div>

                            {receipt.pdfUrlList && receipt.pdfUrlList.length > 0 ? (
                                <div className="space-y-3">
                                    {receipt.pdfUrlList.map((url, index) => (
                                        <div
                                            key={index}
                                            className="flex items-center justify-between gap-3 rounded-lg border border-gray-200 p-3"
                                        >
                                            <a
                                                href={url}
                                                target="_blank"
                                                rel="noreferrer"
                                                className="text-blue-600 hover:text-blue-800"
                                            >
                                                Receipt File {index + 1}
                                            </a>
                                            <button
                                                type="button"
                                                onClick={() => removeUploadedFile(url)}
                                                className="rounded-md bg-red-50 px-2 py-1 text-xs font-semibold text-red-700 hover:bg-red-100"
                                            >
                                                Remove
                                            </button>
                                        </div>
                                    ))}
                                </div>
                            ) : (
                                <div className="text-sm text-gray-500 border border-dashed border-gray-300 rounded-lg p-6 text-center">
                                    No files uploaded yet.
                                </div>
                            )}
                        </div>
                    </div>

                    <div className="space-y-6">
                        <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
                            <h3 className="text-lg font-bold text-slate-950">Details</h3>
                            <div className="mt-4 space-y-3 text-sm text-slate-700">
                                <div className={detailRowClass}>
                                    <span className={detailLabelClass}>Receipt Reference</span>
                                    <span className={`${detailValueClass} break-all`}>{receiptReferenceNumber || "—"}</span>
                                </div>

                                <div className={detailRowClass}>
                                    <span className={detailLabelClass}>Invoice Number</span>
                                    {edit ? (
                                        <input
                                            type="text"
                                            value={editForm.invoiceNum}
                                            onChange={(e) => handleEditFieldChange("invoiceNum", e.target.value)}
                                            className={inputClass}
                                        />
                                    ) : (
                                        <span className={detailValueClass}>{receipt.invoiceNum || "—"}</span>
                                    )}
                                </div>

                                <div className={detailRowClass}>
                                    <span className={detailLabelClass}>Store</span>
                                    {edit ? (
                                        <input
                                            type="text"
                                            value={editForm.storeName}
                                            onChange={(e) => handleEditFieldChange("storeName", e.target.value)}
                                            className={inputClass}
                                        />
                                    ) : (
                                        <span className={detailValueClass}>{receipt.storeName || "—"}</span>
                                    )}
                                </div>

                                <div className={detailRowClass}>
                                    <span className={detailLabelClass}>Technician</span>
                                    {edit ? (
                                        <div className="min-w-0 flex-1">
                                            <Select
                                                value={selectedTech}
                                                options={companyUserList}
                                                onChange={handleTechChange}
                                                isSearchable
                                                placeholder="Select a Tech"
                                                theme={selectTheme}
                                                styles={selectStyles}
                                            />
                                        </div>
                                    ) : (
                                        <span className={detailValueClass}>{receipt.techName || "—"}</span>
                                    )}
                                </div>

                                <div className={detailRowClass}>
                                    <span className={detailLabelClass}>Date</span>
                                    {edit ? (
                                        <input
                                            type="date"
                                            value={editForm.date}
                                            onChange={(e) => handleEditFieldChange("date", e.target.value)}
                                            className={inputClass}
                                        />
                                    ) : (
                                        <span className={detailValueClass}>{receipt.date || "—"}</span>
                                    )}
                                </div>

                                <div className={detailRowClass}>
                                    <span className={detailLabelClass}>Items</span>
                                    {edit ? (
                                        <input
                                            type="number"
                                            value={editForm.numberOfItems}
                                            onChange={(e) => handleEditFieldChange("numberOfItems", e.target.value)}
                                            className={inputClass}
                                        />
                                    ) : (
                                        <span className={detailValueClass}>{receipt.numberOfItems || 0}</span>
                                    )}
                                </div>

                                <div className={detailRowClass}>
                                    <span className={detailLabelClass}>Returned Items</span>
                                    <span className={`${detailValueClass} inline-flex items-center gap-2`}>
                                        {allItemsReturned ? <FaCheckCircle className="text-emerald-600" /> : null}
                                        {returnedItemCount} of {purchaseList.length}
                                    </span>
                                </div>

                                <div className={detailRowClass}>
                                    <span className={detailLabelClass}>Receipt Subtotal</span>
                                    {edit ? (
                                        <input
                                            type="number"
                                            step="0.01"
                                            value={editForm.cost}
                                            onChange={(e) => handleEditFieldChange("cost", e.target.value)}
                                            className={inputClass}
                                        />
                                    ) : (
                                        <span className={detailValueClass}>{receipt.cost || formatCurrency(0)}</span>
                                    )}
                                </div>

                                <div className={detailRowClass}>
                                    <span className={detailLabelClass}>Receipt Tax</span>
                                    <span className={detailValueClass}>{formatCurrency(itemSummary.storedTax)}</span>
                                </div>

                                <div className={detailRowClass}>
                                    <span className={detailLabelClass}>Item Subtotal</span>
                                    <span className={detailValueClass}>{formatCurrency(itemSummary.subtotal)}</span>
                                </div>

                                {itemSummary.subtotalDifferenceCents !== 0 && (
                                    <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-800">
                                        Receipt subtotal differs from linked item subtotal by {formatCurrency(itemSummary.subtotalDifferenceCents / 100)}.
                                    </div>
                                )}

                                <div className="flex items-start justify-between gap-4 rounded-md border border-slate-300 bg-slate-100 p-3 text-base font-bold text-slate-950">
                                    <span>Receipt Total</span>
                                    {edit ? (
                                        <input
                                            type="number"
                                            step="0.01"
                                            value={editForm.costAfterTax}
                                            onChange={(e) => handleEditFieldChange("costAfterTax", e.target.value)}
                                            className={inputClass}
                                        />
                                    ) : (
                                        <span className="text-right">{formatCurrency(itemSummary.storedTotal)}</span>
                                    )}
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            {lineItemEditor && (lineItemEditor.item ? canEditLineItem : canAddLineItem) && (
                <ReceiptLineItemDialog lineItem={lineItemEditor.item} subtotalDifferenceCents={itemSummary.subtotalDifferenceCents}
                    formatCurrency={formatCurrency}
                    onSave={lineItemEditor.item ? (changes) => changeLineItem(lineItemEditor.item, changes) : addLineItem}
                    onClose={() => setLineItemEditor(null)} />
            )}

            {(isLoading || updating || uploadingFiles) && (
                <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50">
                    <div className="bg-white rounded-xl shadow-xl px-8 py-6 text-gray-800 font-semibold">
                        {isLoading
                            ? "Loading receipt..."
                            : uploadingFiles
                                ? "Uploading files..."
                                : "Saving changes..."}
                    </div>
                </div>
            )}
        </div>
    );
};

export default ReceiptDetailView;
