import React, { createContext, useContext, useEffect, useReducer, useState } from "react";
import { collection, onSnapshot, query, where } from "firebase/firestore";
import { Context } from "./AuthContext";
import useCompanyPermissions from "../hooks/useCompanyPermissions";
import { db } from "../utils/config";
import { listenForForegroundRefresh } from "../utils/firestoreCounts";
import { purchaseNeedsStandaloneInvoice } from "../utils/purchaseBillingStatus";
import { emailReceiptRequest } from "../views/company/purchases/emailReceiptApi";

const PurchaseActionCounts = createContext({
  receiptReviewCount: 0,
  standaloneInvoiceCount: 0,
  refreshReceiptReviewCount: () => {},
});

export const usePurchaseActionCounts = () => useContext(PurchaseActionCounts);

export function PurchaseActionCountsProvider({ children, loadCompanyOverview = true }) {
  const { role, recentlySelectedCompany, user, emailWorkflowFlags } = useContext(Context);
  const { can } = useCompanyPermissions();
  const uid = user?.uid;
  const companyId = loadCompanyOverview && role === "Company" && uid && can("100") ? recentlySelectedCompany : "";
  const receiptCompanyId = emailWorkflowFlags?.alphaReceipts === true ? companyId : "";
  const [receiptSnapshot, setReceiptSnapshot] = useState(null);
  const [purchaseSnapshot, setPurchaseSnapshot] = useState(null);
  const [receiptRevision, refreshReceiptReviewCount] = useReducer((revision) => revision + 1, 0);

  useEffect(() => {
    if (!receiptCompanyId) {
      setReceiptSnapshot(null);
      return;
    }
    let current = true;
    emailReceiptRequest(receiptCompanyId, "count").then(({ count }) => {
      if (current) setReceiptSnapshot({ companyId: receiptCompanyId, uid, count });
    }).catch(() => {
      if (current) setReceiptSnapshot(null);
    });
    return () => { current = false; };
  }, [receiptCompanyId, uid, receiptRevision]);

  useEffect(() => {
    if (!receiptCompanyId) return;
    const stopForegroundRefresh = listenForForegroundRefresh(refreshReceiptReviewCount);
    const refreshInterval = window.setInterval(() => {
      if (document.visibilityState !== "hidden") refreshReceiptReviewCount();
    }, 60000);
    return () => {
      window.clearInterval(refreshInterval);
      stopForegroundRefresh();
    };
  }, [receiptCompanyId]);

  useEffect(() => {
    if (!companyId) {
      setPurchaseSnapshot(null);
      return;
    }
    const billablePurchases = query(
      collection(db, "companies", companyId, "purchasedItems"),
      where("billable", "==", true)
    );
    let current = true;
    const unsubscribe = onSnapshot(billablePurchases, (snapshot) => {
      if (!current) return;
      const count = snapshot.docs.filter((purchase) => purchaseNeedsStandaloneInvoice(purchase.data())).length;
      setPurchaseSnapshot({ companyId, uid, count });
    }, () => {
      if (current) setPurchaseSnapshot(null);
    });
    return () => {
      current = false;
      unsubscribe();
    };
  }, [companyId, uid]);

  const countForCompany = (snapshot, activeCompanyId) => (
    activeCompanyId && snapshot?.companyId === activeCompanyId && snapshot.uid === uid ? snapshot.count : 0
  );
  return (
    <PurchaseActionCounts.Provider value={{
      receiptReviewCount: countForCompany(receiptSnapshot, receiptCompanyId),
      standaloneInvoiceCount: countForCompany(purchaseSnapshot, companyId),
      refreshReceiptReviewCount,
    }}>
      {children}
    </PurchaseActionCounts.Provider>
  );
}
