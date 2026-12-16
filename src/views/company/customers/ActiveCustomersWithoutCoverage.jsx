import { displayRecordReference } from '../../../utils/displayReferences';
import { userFacingErrorMessage } from '../../../utils/permissionErrors';
import React, { useContext, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { collection, doc, getDocs, onSnapshot, query, updateDoc, where } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { Menu, MenuButton, MenuItem, MenuItems } from "@headlessui/react";
import {
  FaArrowLeft,
  FaChevronDown,
  FaExternalLinkAlt,
  FaFileSignature,
  FaPlus,
  FaRoute,
  FaSearch,
  FaTrash,
  FaUserSlash,
  FaUsers,
} from "react-icons/fa";
import toast from "react-hot-toast";

import { Context } from "../../../context/AuthContext";
import { db, functions } from "../../../utils/config";
import { CUSTOMER_AREA_FILTERING_FEATURE_FLAG_ID } from "../../../utils/models/FeatureFlag";
import { SalesAgreementStatus, salesCollectionNames } from "../../../utils/models/Sales";
import { filterCustomersByRegionalAccess } from "../../../utils/customerTags";
import { appPrompt } from "../../../utils/appDialog";
import { getCallableAuthPayload } from "../../../utils/callableAuth";
import {
  DELETE_SERVICE_AGREEMENTS_PERMISSION_ID,
  FIELD_SERVICE_AGREEMENT_WORKFLOW_PERMISSION_ID,
  MANAGE_CUSTOMER_BILLING_PERMISSION_ID,
  SERVICE_AGREEMENTS_PERMISSION_ID,
} from "../../../utils/companyPermissions";
import { deactivateCustomerOption, notifyCustomerStatusChange } from "../../../utils/customerDeactivation";
import { AgreementBillingType, getAgreementBillingType } from "../../../utils/sales/agreementRouting";
import useCompanyPermissions from "../../../hooks/useCompanyPermissions";
import CustomerStatusDialog from "./CustomerStatusDialog";

const agreementTerminalStatuses = new Set([
  SalesAgreementStatus.canceled,
  "cancelled",
  SalesAgreementStatus.rejected,
  SalesAgreementStatus.expired,
  SalesAgreementStatus.superseded,
]);

const pageConfig = {
  serviceAgreements: {
    title: "Active Customers Without Service Agreements",
    backTo: "/company/sales/agreements",
    backLabel: "Service Agreements",
    coverageLabel: "Service Agreements",
    coveredLabel: "With Agreements",
    missingLabel: "Missing Agreements",
    actionLabel: "New Agreement",
    icon: FaFileSignature,
    actionTo: (customerId) => `/company/sales/agreements/new?customerId=${encodeURIComponent(customerId)}`,
  },
  recurringServiceStops: {
    title: "Active Customers Without Recurring Service Stops",
    backTo: "/company/recurringServiceStop",
    backLabel: "Recurring Stops",
    coverageLabel: "Recurring Stops",
    coveredLabel: "With Recurring Stops",
    missingLabel: "Missing Stops",
    actionLabel: "New Recurring Stop",
    icon: FaRoute,
    actionTo: (customerId) => `/company/recurring-service-stops/create/${encodeURIComponent(customerId)}`,
  },
};

const normalizeStatus = (value) => String(value || "").trim().toLowerCase();

const toMillis = (value) => {
  if (!value) return 0;
  if (typeof value.toMillis === "function") return value.toMillis();
  if (typeof value.toDate === "function") return value.toDate().getTime();
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;

  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
};

const customerDisplayName = (customer = {}) => {
  if (customer.displayAsCompany) {
    return customer.company || customer.companyName || "Unnamed Customer";
  }

  return [customer.firstName, customer.lastName].filter(Boolean).join(" ")
    || customer.company
    || customer.companyName
    || customer.email
    || "Unnamed Customer";
};

const customerContact = (customer = {}) => (
  customer.email
  || customer.billingEmail
  || customer.phoneNumber
  || customer.phone
  || customer.mobilePhone
  || ""
);

const formatAddress = (source = {}) => [
  source.streetAddress,
  source.addressLine1,
  source.city,
  source.state,
  source.zip || source.zipCode,
].filter(Boolean).join(", ");

const customerAddress = (customer = {}) => (
  formatAddress(customer.billingAddress)
  || formatAddress(customer.address)
  || formatAddress(customer.serviceAddress)
  || customer.streetAddress
  || ""
);

const isActiveCustomer = (customer = {}) => customer.active === true;

const isLiveAgreement = (agreement = {}) => {
  if (!agreement.customerId) return false;
  return !agreementTerminalStatuses.has(normalizeStatus(agreement.status));
};

const agreementLabel = (agreement) => {
  const createdMillis = toMillis(agreement.createdAt);
  return [
    displayRecordReference(agreement, "Service Agreement"),
    normalizeStatus(agreement.status),
    createdMillis ? new Date(createdMillis).toLocaleString() : "",
  ].filter(Boolean).join(" · ");
};

const isLiveRecurringStop = (stop = {}) => {
  if (!stop.customerId) return false;
  if ((stop.active ?? stop.isActive ?? true) === false) return false;

  const endMillis = toMillis(stop.endDate);
  return stop.noEndDate || !endMillis || endMillis >= Date.now();
};

const searchableCustomerText = (customer = {}) => [
  customerDisplayName(customer),
  customer.email,
  customer.billingEmail,
  customer.phoneNumber,
  customer.phone,
  customerAddress(customer),
  customer.id,
].filter(Boolean).join(" ").toLowerCase();

const ActiveCustomersWithoutCoverage = ({ mode = "serviceAgreements" }) => {
  const {
    recentlySelectedCompany,
    recentlySelectedCompanyName,
    user,
    dataBaseUser,
    companyRole,
    companyUserAccess,
    selectedCustomerRegionTag,
    featureFlagsLoaded,
    isFeatureEnabled,
  } = useContext(Context);
  const { can, requirePermission } = useCompanyPermissions();
  const config = pageConfig[mode] || pageConfig.serviceAgreements;
  const CoverageIcon = config.icon;
  const useCustomerActionsMenu = mode === "recurringServiceStops";
  const canManageBilling = can(MANAGE_CUSTOMER_BILLING_PERMISSION_ID);
  const canDeleteServiceAgreements = canManageBilling || can(DELETE_SERVICE_AGREEMENTS_PERMISSION_ID);
  const canReadServiceAgreements = canManageBilling
    || can(SERVICE_AGREEMENTS_PERMISSION_ID)
    || can(FIELD_SERVICE_AGREEMENT_WORKFLOW_PERMISSION_ID)
    || can("400");
  const showAgreementActions = useCustomerActionsMenu && canDeleteServiceAgreements && canReadServiceAgreements;
  const customerAreaFilteringEnabled = featureFlagsLoaded && isFeatureEnabled(CUSTOMER_AREA_FILTERING_FEATURE_FLAG_ID);

  const [customers, setCustomers] = useState([]);
  const [coveredCustomerIds, setCoveredCustomerIds] = useState(new Set());
  const [coverageRecordCount, setCoverageRecordCount] = useState(0);
  const [searchTerm, setSearchTerm] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [statusDialog, setStatusDialog] = useState(null);
  const [coverageRevision, setCoverageRevision] = useState(0);
  const [agreementActions, setAgreementActions] = useState(null);
  const [deletingAgreementFor, setDeletingAgreementFor] = useState("");

  useEffect(() => {
    let cancelled = false;

    const loadCoverage = async () => {
      if (!recentlySelectedCompany) {
        setCustomers([]);
        setCoveredCustomerIds(new Set());
        setCoverageRecordCount(0);
        setLoading(false);
        return;
      }

      setLoading(true);
      setError("");

      try {
        const customerRef = collection(db, "companies", recentlySelectedCompany, "customers");
        const coverageRef = mode === "recurringServiceStops"
          ? collection(db, "companies", recentlySelectedCompany, "recurringServiceStop")
          : query(
            collection(db, salesCollectionNames.agreements),
            where("companyId", "==", recentlySelectedCompany)
          );

        const [customerSnapshot, coverageSnapshot] = await Promise.all([
          getDocs(customerRef),
          getDocs(coverageRef),
        ]);

        if (cancelled) return;

        const customerRows = customerSnapshot.docs
          .map((customerDoc) => ({ id: customerDoc.id, ...customerDoc.data() }))
          .filter(isActiveCustomer)
          .sort((left, right) => customerDisplayName(left).localeCompare(customerDisplayName(right)));

        const liveCoverageRows = coverageSnapshot.docs
          .map((coverageDoc) => ({ id: coverageDoc.id, ...coverageDoc.data() }))
          .filter(mode === "recurringServiceStops" ? isLiveRecurringStop : isLiveAgreement);

        setCustomers(customerRows);
        setCoveredCustomerIds(new Set(liveCoverageRows.map((record) => record.customerId).filter(Boolean)));
        setCoverageRecordCount(liveCoverageRows.length);
      } catch (loadError) {
        console.error("Unable to load active customer coverage", loadError);
        if (!cancelled) {
          setError(userFacingErrorMessage(loadError, `Unable to load ${config.title.toLowerCase()}.`));
          setCustomers([]);
          setCoveredCustomerIds(new Set());
          setCoverageRecordCount(0);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    loadCoverage();

    return () => {
      cancelled = true;
    };
  }, [config.title, coverageRevision, mode, recentlySelectedCompany]);

  useEffect(() => {
    if (!showAgreementActions || !recentlySelectedCompany) return undefined;

    const agreementQuery = query(
      collection(db, salesCollectionNames.agreements),
      where("companyId", "==", recentlySelectedCompany)
    );
    return onSnapshot(agreementQuery, (snapshot) => {
      const byCustomer = new Map();
      snapshot.docs.forEach((agreementDoc) => {
        const agreement = { ...agreementDoc.data(), id: agreementDoc.id };
        if (!agreement.customerId || getAgreementBillingType(agreement) !== AgreementBillingType.recurring) return;

        const agreements = byCustomer.get(agreement.customerId) || [];
        agreements.push(agreement);
        byCustomer.set(agreement.customerId, agreements);
      });
      setAgreementActions({ companyId: recentlySelectedCompany, byCustomer });
    }, (loadError) => {
      console.error("Unable to load agreements for customer actions", loadError);
      setAgreementActions(null);
      toast.error(userFacingErrorMessage(loadError, "Unable to load service agreement actions."));
    });
  }, [recentlySelectedCompany, showAgreementActions]);

  const visibleCustomers = useMemo(
    () => filterCustomersByRegionalAccess(customers, {
      userAccess: companyUserAccess,
      role: companyRole,
      selectedRegionTag: selectedCustomerRegionTag,
      regionalAccessEnabled: customerAreaFilteringEnabled,
    }),
    [companyRole, companyUserAccess, customerAreaFilteringEnabled, customers, selectedCustomerRegionTag]
  );

  const missingCustomers = useMemo(
    () => visibleCustomers.filter((customer) => !coveredCustomerIds.has(customer.id)),
    [coveredCustomerIds, visibleCustomers]
  );

  const filteredMissingCustomers = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    if (!term) return missingCustomers;

    return missingCustomers.filter((customer) => searchableCustomerText(customer).includes(term));
  }, [missingCustomers, searchTerm]);

  const coveredVisibleCount = visibleCustomers.length - missingCustomers.length;
  const agreementsByCustomer = showAgreementActions && agreementActions && agreementActions.companyId === recentlySelectedCompany
    ? agreementActions.byCustomer
    : null;

  const handleDeleteAgreement = async (customer, agreement) => {
    if (!showAgreementActions || deletingAgreementFor || agreement.companyId !== recentlySelectedCompany || normalizeStatus(agreement.status) !== "draft") return;

    setDeletingAgreementFor(customer.id);
    try {
      const confirmation = await appPrompt({
        title: "Delete Service Agreement",
        message: `Permanently delete ${agreementLabel(agreement)} for ${customerDisplayName(customer)}?`,
        confirmLabel: "Delete Agreement",
        requireText: "DELETE",
        variant: "danger",
      });
      if (confirmation?.trim() !== "DELETE") return;

      const deleteAgreement = httpsCallable(functions, "deleteSalesAgreement");
      const authPayload = await getCallableAuthPayload();
      const { data } = await deleteAgreement({
        ...authPayload,
        agreementId: agreement.id,
        companyId: recentlySelectedCompany,
      });
      toast.success(data?.deletedBillingSubscriptionIds?.length
        ? "Service agreement and billing subscription deleted."
        : "Service agreement deleted.");
    } catch (deleteError) {
      console.error("Unable to delete service agreement", deleteError);
      toast.error(userFacingErrorMessage(deleteError, deleteError.message || "Failed to delete service agreement."));
    } finally {
      setDeletingAgreementFor("");
    }
  };

  const openStatusDialog = (customer) => {
    if (!requirePermission("14", "update customers")) return;
    if (!recentlySelectedCompany || !customer?.id) return;

    setStatusDialog({
      companyId: recentlySelectedCompany,
      customerId: customer.id,
      customerName: customerDisplayName(customer),
    });
  };

  const saveInactiveCustomer = async (results) => {
    if (!requirePermission("14", "update customers")) throw new Error("Update Customers permission is required.");

    const { companyId, customerId } = statusDialog;
    await updateDoc(doc(db, "companies", companyId, "customers", customerId), { active: false, isActive: false });
    notifyCustomerStatusChange(false, results);
    setStatusDialog((current) => current === statusDialog ? null : current);
    setCoverageRevision((revision) => revision + 1);
  };

  return (
    <div className="min-h-screen bg-slate-50 px-3 py-6 text-slate-900 sm:px-4 lg:px-5">
      <div className="w-full space-y-6">
        <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full border border-blue-200 bg-blue-50 px-3 py-1 text-xs font-semibold text-blue-700">
                  {recentlySelectedCompanyName || "Selected Company"}
                </span>
              </div>
              <div className="mt-3 flex items-center gap-3">
                <span className="inline-flex h-10 w-10 items-center justify-center rounded-md bg-blue-50 text-blue-700">
                  <CoverageIcon />
                </span>
                <h1 className="text-3xl font-bold text-slate-950">{config.title}</h1>
              </div>
            </div>

            <Link
              to={config.backTo}
              className="inline-flex items-center justify-center gap-2 rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
            >
              <FaArrowLeft className="text-xs" />
              {config.backLabel}
            </Link>
          </div>
        </section>

        {error && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">
            {error}
          </div>
        )}

        <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <SummaryCard icon={FaUsers} label="Active Customers" value={visibleCustomers.length} />
          <SummaryCard icon={CoverageIcon} label={config.coveredLabel} value={coveredVisibleCount} />
          <SummaryCard icon={FaPlus} label={config.missingLabel} value={missingCustomers.length} tone="blue" />
          <SummaryCard icon={CoverageIcon} label={config.coverageLabel} value={coverageRecordCount} />
        </section>

        <section className="rounded-lg border border-slate-200 bg-white shadow-sm">
          <div className="border-b border-slate-200 p-5">
            <div className="relative max-w-xl">
              <FaSearch className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={searchTerm}
                onChange={(event) => setSearchTerm(event.target.value)}
                className="w-full rounded-md border border-slate-300 py-2 pl-10 pr-3 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                placeholder="Search customer, email, phone, address..."
              />
            </div>
          </div>

          <div className="overflow-x-auto">
            {loading ? (
              <div className="p-8 text-sm text-slate-500">Loading customers...</div>
            ) : filteredMissingCustomers.length === 0 ? (
              <div className="p-8 text-center">
                <p className="font-semibold text-slate-800">No active customers found</p>
                <p className="mt-1 text-sm text-slate-500">Every visible active customer currently has coverage in this view.</p>
              </div>
            ) : (
              <table className="min-w-full divide-y divide-slate-200">
                <thead className="bg-slate-50">
                  <tr>
                    <th className="px-5 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">Customer</th>
                    <th className="px-5 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">Contact</th>
                    <th className="px-5 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">Address</th>
                    <th className="px-5 py-3 text-right text-xs font-semibold uppercase tracking-wide text-slate-500">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 bg-white">
                  {filteredMissingCustomers.map((customer) => (
                    <tr key={customer.id} className="hover:bg-slate-50">
                      <td className="px-5 py-4 align-top">
                        <Link
                          to={`/company/customers/details/${customer.id}`}
                          className="font-semibold text-slate-900 hover:text-blue-700"
                        >
                          {customerDisplayName(customer)}
                        </Link>
                        <p className="mt-1 text-xs text-slate-500">{displayRecordReference(customer, "Customer")}</p>
                      </td>
                      <td className="px-5 py-4 align-top text-sm text-slate-600">
                        {customerContact(customer) || "No contact on file"}
                      </td>
                      <td className="px-5 py-4 align-top text-sm text-slate-600">
                        {customerAddress(customer) || "No address on file"}
                      </td>
                      <td className="px-5 py-4 align-top">
                        {useCustomerActionsMenu ? (
                          <CustomerActionsMenu
                            customer={customer}
                            actionLabel={config.actionLabel}
                            actionTo={config.actionTo(customer.id)}
                            canMakeInactive={can("14")}
                            onMakeInactive={() => openStatusDialog(customer)}
                            agreements={agreementsByCustomer?.get(customer.id) || []}
                            deletingAgreement={deletingAgreementFor === customer.id}
                            deleteDisabled={Boolean(deletingAgreementFor)}
                            onDeleteAgreement={(agreement) => handleDeleteAgreement(customer, agreement)}
                          />
                        ) : (
                          <div className="flex flex-wrap justify-end gap-2">
                            <Link
                              to={`/company/customers/details/${customer.id}`}
                              className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition hover:bg-slate-50"
                            >
                              <FaExternalLinkAlt className="text-[10px]" />
                              Customer
                            </Link>
                            <Link
                              to={config.actionTo(customer.id)}
                              className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-3 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-blue-700"
                            >
                              <FaPlus className="text-[10px]" />
                              {config.actionLabel}
                            </Link>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>
      </div>
      {useCustomerActionsMenu && statusDialog && statusDialog.companyId === recentlySelectedCompany && (
        <CustomerStatusDialog
          key={`${statusDialog.companyId}/${statusDialog.customerId}`}
          nextActive={false}
          customerName={statusDialog.customerName}
          can={can}
          onStep={(option) => deactivateCustomerOption({
            db, companyId: statusDialog.companyId, customerId: statusDialog.customerId, option, user, dataBaseUser,
          })}
          onSave={saveInactiveCustomer}
          onClose={() => setStatusDialog(null)}
        />
      )}
    </div>
  );
};

const menuItemClassName = "flex w-full items-center gap-2 px-3 py-2 text-left text-xs font-semibold transition";

const CustomerActionsMenu = ({
  customer,
  actionLabel,
  actionTo,
  canMakeInactive,
  onMakeInactive,
  agreements,
  deletingAgreement,
  deleteDisabled,
  onDeleteAgreement,
}) => (
  <div className="flex justify-end">
    <Menu as="div" className="relative inline-block text-left">
      <MenuButton
        className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
        disabled={deletingAgreement}
        title={`Actions for ${customerDisplayName(customer)}`}
      >
        Actions
        <FaChevronDown className="text-[10px]" aria-hidden="true" />
      </MenuButton>
      <MenuItems
        anchor={{ to: "bottom end", gap: 8, padding: 8 }}
        className="z-30 w-56 origin-top-right overflow-y-auto rounded-lg border border-slate-200 bg-white py-1 shadow-lg focus:outline-none"
      >
        <MenuItem>
          <Link
            to={`/company/customers/details/${customer.id}`}
            className={`${menuItemClassName} text-slate-700 hover:bg-slate-50 data-[focus]:bg-slate-50`}
          >
            <FaExternalLinkAlt className="text-[10px]" aria-hidden="true" />
            Customer
          </Link>
        </MenuItem>
        <MenuItem>
          <Link
            to={actionTo}
            className={`${menuItemClassName} text-blue-700 hover:bg-blue-50 data-[focus]:bg-blue-50`}
          >
            <FaPlus className="text-[10px]" aria-hidden="true" />
            {actionLabel}
          </Link>
        </MenuItem>
        {canMakeInactive && (
          <MenuItem>
            <button
              type="button"
              onClick={onMakeInactive}
              className={`${menuItemClassName} text-amber-700 hover:bg-amber-50 data-[focus]:bg-amber-50`}
            >
              <FaUserSlash className="text-[10px]" aria-hidden="true" />
              Make Inactive
            </button>
          </MenuItem>
        )}
        {agreements.map((agreement) => normalizeStatus(agreement.status) !== "draft" ? (
          <MenuItem key={agreement.id}>
            <Link to={`/company/sales/agreements/${encodeURIComponent(agreement.id)}`} className={`${menuItemClassName} text-slate-700 hover:bg-slate-50`}>
              <FaExternalLinkAlt className="shrink-0 text-[10px]" aria-hidden="true" />
              <span>Manage {agreementLabel(agreement)}</span>
            </Link>
          </MenuItem>
        ) : (
          <MenuItem key={agreement.id} disabled={deleteDisabled}>
            <button
              type="button"
              onClick={() => onDeleteAgreement(agreement)}
              disabled={deleteDisabled}
              className={`${menuItemClassName} text-rose-700 hover:bg-rose-50 data-[focus]:bg-rose-50 disabled:opacity-60`}
            >
              <FaTrash className="shrink-0 text-[10px]" aria-hidden="true" />
              <span>
                Delete Service Agreement
                {agreements.length > 1 && (
                  <span className="block font-normal text-slate-600">{agreementLabel(agreement)}</span>
                )}
              </span>
            </button>
          </MenuItem>
        ))}
      </MenuItems>
    </Menu>
  </div>
);

const SummaryCard = ({ icon: Icon, label, value, tone = "slate" }) => {
  const iconClassName = tone === "blue" ? "bg-blue-50 text-blue-700" : "bg-slate-100 text-slate-600";

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</p>
        <span className={`inline-flex h-9 w-9 items-center justify-center rounded-md ${iconClassName}`}>
          <Icon className="text-sm" />
        </span>
      </div>
      <p className="mt-3 text-2xl font-bold text-slate-900">{Number(value || 0).toLocaleString()}</p>
    </div>
  );
};

export default ActiveCustomersWithoutCoverage;
