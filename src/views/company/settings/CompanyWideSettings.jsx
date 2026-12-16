import { userFacingErrorMessage } from '../../../utils/permissionErrors';
import React, { useContext, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  ArchiveBoxIcon,
  ArrowLeftIcon,
  ArrowPathIcon,
  BeakerIcon,
  BriefcaseIcon,
  ChatBubbleLeftRightIcon,
  CheckCircleIcon,
  Cog6ToothIcon,
  CreditCardIcon,
  CurrencyDollarIcon,
  DocumentTextIcon,
  EnvelopeIcon,
  MapIcon,
} from "@heroicons/react/24/outline";
import { collection, doc, getCountFromServer, getDoc, serverTimestamp, setDoc, writeBatch } from "firebase/firestore";
import { httpsCallable } from 'firebase/functions';
import toast from "react-hot-toast";
import { Context } from "../../../context/AuthContext";
import { db, functions } from "../../../utils/config";
import { TESTER_STRIPS_FEATURE_FLAG_ID } from "../../../utils/models/FeatureFlag";
import {
  COMPANY_WIDE_SETTINGS_DOC_ID,
  DEFAULT_COMPANY_WORK_SETTINGS,
  PAYROLL_ENABLED_FIELD,
  isPayrollEnabled,
  normalizeCompanyWorkSettings,
} from "../../../utils/companyWorkSettings";
import {
  CUSTOMER_BILLING_ENABLED_FIELD,
  SALES_BILLING_AUTOMATION_FIELD,
  SALES_CREATE_BILLING_SUBSCRIPTION_ON_ACCEPTANCE_FIELD,
  isCustomerBillingEnabled,
  isShoppingItemInstallInvoiceAutomationEnabled,
  shouldCreateBillingSubscriptionOnAgreementAcceptance,
} from "../../../utils/sales/billingSettings";
import useCompanyPermissions from "../../../hooks/useCompanyPermissions";
import { DEFAULT_LABOR_MULTIPLIER, parseLaborMultiplier, suggestedLaborPriceCents } from "../../../utils/laborPricing";

const settingsRef = (companyId) =>
  doc(db, "companies", companyId, "settings", COMPANY_WIDE_SETTINGS_DOC_ID);

const emptyOverview = {
  company: null,
  emailConfiguration: null,
  paySettings: null,
  testerStripSettings: null,
  counters: {
    recurringServiceStops: null,
    workOrders: null,
  },
  counts: {
    taskGroups: null,
    jobTemplates: null,
    termsTemplates: null,
    readingTemplates: null,
    dosageTemplates: null,
    productCatalog: null,
    vendorItems: null,
    onboardingChecklist: null,
    pipelineStages: null,
    leadSources: null,
    textTemplates: null,
  },
};

const companyDocRef = (companyId) => doc(db, "companies", companyId);
const emailConfigurationRef = (companyId) => doc(db, "companies", companyId, "settings", "emailConfiguration");
const paySettingsRef = (companyId) => doc(db, "companies", companyId, "paySettings", "main");
const testerStripSettingsRef = (companyId) => doc(db, "companies", companyId, "settings", "testerStripProfiles");
const workOrderCounterRef = (companyId) => doc(db, "companies", companyId, "settings", "workOrders");
const recurringStopCounterRef = (companyId) => doc(db, "companies", companyId, "settings", "recurringServiceStops");

const collectionRefs = (companyId) => ({
  taskGroups: collection(db, "companies", companyId, "settings", "taskGroup", "taskGroup"),
  jobTemplates: collection(db, "companies", companyId, "jobTemplates"),
  termsTemplates: collection(db, "companies", companyId, "termsTemplates"),
  readingTemplates: collection(db, "companies", companyId, "settings", "readings", "readings"),
  dosageTemplates: collection(db, "companies", companyId, "settings", "dosages", "dosages"),
  productCatalog: collection(db, "companies", companyId, "settings", "genericItems", "genericItems"),
  vendorItems: collection(db, "companies", companyId, "settings", "dataBase", "dataBase"),
  onboardingChecklist: collection(db, "companies", companyId, "settings", "onboardingChecklist", "items"),
  pipelineStages: collection(db, "companies", companyId, "settings", "customerPipeline", "items"),
  leadSources: collection(db, "companies", companyId, "settings", "customerPipeline", "leadSources"),
  textTemplates: collection(db, "companies", companyId, "settings", "textTemplates", "templates"),
});

const safeGetDocData = async (ref, label) => {
  try {
    const snap = await getDoc(ref);
    return snap.exists() ? { id: snap.id, ...snap.data() } : null;
  } catch (error) {
    console.error(`Failed to load ${label}:`, error);
    return null;
  }
};

const safeGetCollectionCount = async (ref, label) => {
  try {
    const snap = await getCountFromServer(ref);
    return Number(snap.data().count || 0);
  } catch (error) {
    console.error(`Failed to count ${label}:`, error);
    return null;
  }
};

const dateFromValue = (value) => {
  if (!value) return null;
  if (value?.toDate) return value.toDate();
  if (value instanceof Date) return value;

  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

const formatDateTime = (value) => {
  const date = dateFromValue(value);
  if (!date) return "Not saved";

  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
};

const labelize = (value) => {
  if (!value) return "Not set";

  return String(value)
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]/g, " ")
    .trim()
    .replace(/\b\w/g, (char) => char.toUpperCase());
};

const formatCount = (value, singular, plural = `${singular}s`) => {
  if (value === null || value === undefined) return "Unavailable";
  return `${value} ${Number(value) === 1 ? singular : plural}`;
};

const formatNextNumber = (value, prefix) => {
  if (value === null || value === undefined) return "Unavailable";
  return `${prefix}${Number(value || 0) + 1}`;
};

const normalizeStripeAccountId = (value) => {
  const id = typeof value === "string" ? value.trim() : "";
  return id.startsWith("acct_") ? id : "";
};

const getCompanyConnectedAccountId = (companyData = {}) => (
  normalizeStripeAccountId(companyData.stripeConnectedAccountId) ||
  normalizeStripeAccountId(companyData.stripeConnectAccountId)
);

const onOffLabel = (enabled) => (enabled ? "On" : "Off");

const settingSections = [
  {
    title: "Route Mileage",
    icon: MapIcon,
    items: [
      {
        key: "requireEmployeeRouteMileage",
        label: "Require route mileage for employees",
        helper: "Employees must enter starting and ending odometer readings to finish a route. Contractors choose their own reminder preference.",
      },
    ],
  },
  {
    title: "Offered Work",
    icon: BriefcaseIcon,
    items: [
      {
        key: "workOffersGoLiveByDefault",
        label: "Offers go live by default",
        helper: "Technician and management offers post without a review step.",
      },
      {
        key: "workOffersRequireApprovalBeforePosting",
        label: "Require approval before posting",
        helper: "New offers stay pending until management approves them.",
      },
      {
        key: "workOffersAutoAssignOnAcceptance",
        label: "Auto-assign accepted work",
        helper: "Accepted offers are assigned to the claiming technician immediately.",
      },
      {
        key: "workOffersRequireApprovalBeforeAssignment",
        label: "Require approval before assignment",
        helper: "Accepted offers wait for management approval before assignment.",
      },
    ],
  },
  {
    title: "Route Coverage",
    icon: MapIcon,
    items: [
      {
        key: "technicianCanOfferFullRoutes",
        label: "Technicians can offer full routes",
        helper: "Route owners can post the whole day route for coverage.",
      },
      {
        key: "technicianCanOfferPartialRoutes",
        label: "Technicians can offer partial routes",
        helper: "Route owners can post selected route stops instead of the whole route.",
      },
      {
        key: "technicianCanOfferOneOffJobs",
        label: "Technicians can offer one-off jobs",
        helper: "Technicians can offer short-term job work from their queue.",
      },
      {
        key: "technicianCanOfferRecurringWork",
        label: "Technicians can offer recurring work",
        helper: "Technicians can offer recurring or long-term coverage.",
      },
      {
        key: "managementCanOfferAnyWork",
        label: "Management can offer any work",
        helper: "Managers can post routes, route stops, recurring work, and jobs for any technician.",
      },
    ],
  },
  {
    title: "Payroll",
    icon: CurrencyDollarIcon,
    items: [
      {
        key: "payrollEnabled",
        label: "Payroll enabled",
        helper: "Allows scheduled work to estimate and generate technician payroll line items.",
      },
      {
        key: "workOfferIncentivesCreatePayrollLines",
        label: "Create payroll lines for incentives",
        helper: "Accepted offer incentives are preserved for payroll line generation.",
      },
    ],
  },
  {
    title: "Billing",
    icon: CreditCardIcon,
    items: [
      {
        key: "partApprovalAutoSendInvoices",
        label: "Automatically send approved-part invoices",
        helper: "Separate part invoices: turn on to email automatically, or leave off to review drafts in Sales. Include on next bill uses the recurring bill’s existing delivery and payment settings.",
      },
      {
        key: "customerBillingEnabled",
        label: "Customer billing enabled",
        helper: "Links a billing subscription when a recurring service agreement is accepted.",
      },
      {
        key: "salesCreateBillingSubscriptionOnAcceptanceDefault",
        label: "Default to online autopay",
        helper: "Preselects online autopay when accepting an agreement. Recurring invoices are also available.",
      },
    ],
  },
];

const dependentSettingUpdates = (key, value) => {
  if (key === "workOffersGoLiveByDefault" && value) {
    return { workOffersRequireApprovalBeforePosting: false };
  }
  if (key === "workOffersRequireApprovalBeforePosting" && value) {
    return { workOffersGoLiveByDefault: false };
  }
  if (key === "workOffersAutoAssignOnAcceptance" && value) {
    return { workOffersRequireApprovalBeforeAssignment: false };
  }
  if (key === "workOffersRequireApprovalBeforeAssignment" && value) {
    return { workOffersAutoAssignOnAcceptance: false };
  }
  if (key === "customerBillingEnabled" && !value) {
    return { salesCreateBillingSubscriptionOnAcceptanceDefault: false };
  }
  if (key === "salesCreateBillingSubscriptionOnAcceptanceDefault" && value) {
    return { customerBillingEnabled: true };
  }
  return {};
};

const CompanyWideSettings = () => {
  const {
    recentlySelectedCompany,
    setCustomerBillingEnabled,
    setPayrollEnabled,
    setSalesBillingAutomationEnabled,
    user,
    featureFlagsLoaded,
    isFeatureEnabled,
  } = useContext(Context);
  const { requirePermission, can } = useCompanyPermissions();
  const testerStripsEnabled = featureFlagsLoaded && isFeatureEnabled(TESTER_STRIPS_FEATURE_FLAG_ID);
  const currentCompanyId = useRef(recentlySelectedCompany);
  currentCompanyId.current = recentlySelectedCompany;
  const loadedSettings = useRef(DEFAULT_COMPANY_WORK_SETTINGS);
  const [settings, setSettings] = useState(DEFAULT_COMPANY_WORK_SETTINGS);
  const [laborMultiplierInput, setLaborMultiplierInput] = useState(String(DEFAULT_LABOR_MULTIPLIER));
  const [settingsCompanyId, setSettingsCompanyId] = useState("");
  const [settingsLoadError, setSettingsLoadError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState(null);
  const [overview, setOverview] = useState(emptyOverview);
  const [overviewLoading, setOverviewLoading] = useState(true);

  const normalizedSettings = useMemo(() => normalizeCompanyWorkSettings(settings), [settings]);
  const laborMultiplier = parseLaborMultiplier(laborMultiplierInput);
  const examplePrice = laborMultiplier === null ? null : suggestedLaborPriceCents(4000, laborMultiplier);

  useEffect(() => {
    let cancelled = false;

    const loadSettings = async () => {
      setSettingsCompanyId("");
      setSettingsLoadError(false);
      setLaborMultiplierInput(String(DEFAULT_LABOR_MULTIPLIER));
      if (!recentlySelectedCompany) {
        setSettings(DEFAULT_COMPANY_WORK_SETTINGS);
        setLoading(false);
        return;
      }

      setLoading(true);

      try {
        const [snap, companySnap] = await Promise.all([
          getDoc(settingsRef(recentlySelectedCompany)),
          getDoc(companyDocRef(recentlySelectedCompany)),
        ]);
        if (cancelled) return;

        const settingsData = snap.exists() ? snap.data() : {};
        const companyData = companySnap.exists() ? companySnap.data() : {};
        const nextSettings = normalizeCompanyWorkSettings({
          ...settingsData,
          customerBillingEnabled: companySnap.exists()
            ? isCustomerBillingEnabled(companyData)
            : settingsData.customerBillingEnabled,
          salesCreateBillingSubscriptionOnAcceptanceDefault: companySnap.exists()
            ? shouldCreateBillingSubscriptionOnAgreementAcceptance(companyData)
            : settingsData.salesCreateBillingSubscriptionOnAcceptanceDefault,
          payrollEnabled: companySnap.exists()
            ? isPayrollEnabled(companyData)
            : settingsData.payrollEnabled,
        });
        setSettings(nextSettings);
        loadedSettings.current = nextSettings;
        setLaborMultiplierInput(String(nextSettings.laborMultiplier));
        setSettingsCompanyId(recentlySelectedCompany);
        setLastSavedAt(snap.exists() ? snap.data()?.updatedAt || null : null);
      } catch (error) {
        if (cancelled) return;
        setSettingsLoadError(true);
        console.error("Failed to load company-wide settings:", error);
        toast.error(userFacingErrorMessage(error, "Could not load company-wide settings."));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    loadSettings();

    return () => {
      cancelled = true;
    };
  }, [recentlySelectedCompany]);

  useEffect(() => {
    let cancelled = false;

    const loadOverview = async () => {
      if (!recentlySelectedCompany) {
        setOverview(emptyOverview);
        setOverviewLoading(false);
        return;
      }

      setOverviewLoading(true);

      const refs = collectionRefs(recentlySelectedCompany);
      const [
        company,
        emailConfiguration,
        paySettings,
        testerStripSettings,
        recurringCounter,
        workOrderCounter,
        taskGroups,
        jobTemplates,
        termsTemplates,
        readingTemplates,
        dosageTemplates,
        productCatalog,
        vendorItems,
        onboardingChecklist,
        pipelineStages,
        leadSources,
        textTemplates,
      ] = await Promise.all([
        safeGetDocData(companyDocRef(recentlySelectedCompany), "company profile"),
        safeGetDocData(emailConfigurationRef(recentlySelectedCompany), "email configuration"),
        safeGetDocData(paySettingsRef(recentlySelectedCompany), "payroll settings"),
        testerStripsEnabled ? safeGetDocData(testerStripSettingsRef(recentlySelectedCompany), "tester strip settings") : null,
        safeGetDocData(recurringStopCounterRef(recentlySelectedCompany), "recurring service stop counter"),
        safeGetDocData(workOrderCounterRef(recentlySelectedCompany), "work order counter"),
        safeGetCollectionCount(refs.taskGroups, "task groups"),
        safeGetCollectionCount(refs.jobTemplates, "job templates"),
        safeGetCollectionCount(refs.termsTemplates, "terms templates"),
        safeGetCollectionCount(refs.readingTemplates, "reading templates"),
        safeGetCollectionCount(refs.dosageTemplates, "dosage templates"),
        safeGetCollectionCount(refs.productCatalog, "product catalog"),
        safeGetCollectionCount(refs.vendorItems, "vendor items"),
        safeGetCollectionCount(refs.onboardingChecklist, "onboarding checklist"),
        safeGetCollectionCount(refs.pipelineStages, "customer pipeline stages"),
        safeGetCollectionCount(refs.leadSources, "lead sources"),
        safeGetCollectionCount(refs.textTemplates, "text templates"),
      ]);

      if (cancelled) return;

      setOverview({
        company,
        emailConfiguration,
        paySettings,
        testerStripSettings,
        counters: {
          recurringServiceStops: recurringCounter?.increment ?? 0,
          workOrders: workOrderCounter?.increment ?? 0,
        },
        counts: {
          taskGroups,
          jobTemplates,
          termsTemplates,
          readingTemplates,
          dosageTemplates,
          productCatalog,
          vendorItems,
          onboardingChecklist,
          pipelineStages,
          leadSources,
          textTemplates,
        },
      });
      setOverviewLoading(false);
    };

    loadOverview();

    return () => {
      cancelled = true;
    };
  }, [recentlySelectedCompany, testerStripsEnabled]);

  const updateSetting = (key, value) => {
    setSettings((current) => normalizeCompanyWorkSettings({
      ...current,
      [key]: value,
      ...dependentSettingUpdates(key, value),
    }));
  };

  const saveSettings = async () => {
    if (!requirePermission("900", "update company-wide settings")) return;
    if (!recentlySelectedCompany) {
      toast.error("Select a company before saving settings.");
      return;
    }
    if (loading || settingsLoadError || settingsCompanyId !== recentlySelectedCompany) {
      toast.error("Load this company's settings before saving.");
      return;
    }
    if (laborMultiplier === null) {
      toast.error("Enter a labor multiplier greater than zero.");
      return;
    }

    const billingEnabled = normalizedSettings.customerBillingEnabled === true;
    const createSubscriptionOnAcceptanceDefault = billingEnabled &&
      normalizedSettings.salesCreateBillingSubscriptionOnAcceptanceDefault === true;
    const payrollEnabled = isPayrollEnabled(normalizedSettings);
    const billingChanged = billingEnabled !== loadedSettings.current.customerBillingEnabled ||
      createSubscriptionOnAcceptanceDefault !== loadedSettings.current.salesCreateBillingSubscriptionOnAcceptanceDefault;
    const payrollChanged = payrollEnabled !== loadedSettings.current.payrollEnabled;
    const timestamp = serverTimestamp();
    const updatedByName = user?.displayName || user?.email || "Company user";
    const nextSettings = { ...normalizedSettings, laborMultiplier };
    const payload = {
      ...Object.fromEntries(Object.entries(nextSettings).filter(([key, value]) => value !== loadedSettings.current[key])),
      laborMultiplier,
      updatedAt: timestamp,
      updatedByUserId: user?.uid || "",
      updatedByName,
    };
    const companyBillingPayload = {
      [CUSTOMER_BILLING_ENABLED_FIELD]: billingEnabled,
      salesBillingEnabled: billingEnabled,
      [SALES_BILLING_AUTOMATION_FIELD]: createSubscriptionOnAcceptanceDefault,
      [SALES_CREATE_BILLING_SUBSCRIPTION_ON_ACCEPTANCE_FIELD]: createSubscriptionOnAcceptanceDefault,
      salesBillingAutomationUpdatedAt: timestamp,
      salesBillingAutomationUpdatedByUserId: user?.uid || "",
      salesBillingAutomationUpdatedByUserName: updatedByName,
      customerBillingSettingsUpdatedAt: timestamp,
      customerBillingSettingsUpdatedByUserId: user?.uid || "",
      customerBillingSettingsUpdatedByUserName: updatedByName,
      [PAYROLL_ENABLED_FIELD]: payrollEnabled,
      payrollSettingsUpdatedAt: timestamp,
      payrollSettingsUpdatedByUserId: user?.uid || "",
      payrollSettingsUpdatedByUserName: updatedByName,
    };
    const paySettingsPayload = {
      [PAYROLL_ENABLED_FIELD]: payrollEnabled,
      updatedAt: timestamp,
      updatedByUserId: user?.uid || "",
      updatedByName,
    };

    setSaving(true);

    try {
      const batch = writeBatch(db);
      batch.set(settingsRef(recentlySelectedCompany), payload, { merge: true });
      if (billingChanged || payrollChanged) batch.set(companyDocRef(recentlySelectedCompany), companyBillingPayload, { merge: true });
      if (payrollChanged) batch.set(paySettingsRef(recentlySelectedCompany), paySettingsPayload, { merge: true });
      await batch.commit();
      if (currentCompanyId.current !== recentlySelectedCompany) return;
      setSettings(nextSettings);
      loadedSettings.current = nextSettings;
      if (billingChanged) {
        setCustomerBillingEnabled(billingEnabled);
        setSalesBillingAutomationEnabled(createSubscriptionOnAcceptanceDefault);
      }
      if (payrollChanged) setPayrollEnabled(payrollEnabled);
      const savedAt = new Date();
      if (billingChanged || payrollChanged) setOverview((current) => ({
        ...current,
        company: {
          ...(current.company || {}),
          [CUSTOMER_BILLING_ENABLED_FIELD]: billingEnabled,
          salesBillingEnabled: billingEnabled,
          [SALES_BILLING_AUTOMATION_FIELD]: createSubscriptionOnAcceptanceDefault,
          [SALES_CREATE_BILLING_SUBSCRIPTION_ON_ACCEPTANCE_FIELD]: createSubscriptionOnAcceptanceDefault,
          salesBillingAutomationUpdatedAt: savedAt,
          salesBillingAutomationUpdatedByUserId: user?.uid || "",
          salesBillingAutomationUpdatedByUserName: updatedByName,
          customerBillingSettingsUpdatedAt: savedAt,
          customerBillingSettingsUpdatedByUserId: user?.uid || "",
          customerBillingSettingsUpdatedByUserName: updatedByName,
          [PAYROLL_ENABLED_FIELD]: payrollEnabled,
          payrollSettingsUpdatedAt: savedAt,
          payrollSettingsUpdatedByUserId: user?.uid || "",
          payrollSettingsUpdatedByUserName: updatedByName,
        },
        paySettings: payrollChanged ? {
          ...(current.paySettings || {}),
          [PAYROLL_ENABLED_FIELD]: payrollEnabled,
          updatedAt: savedAt,
          updatedByUserId: user?.uid || "",
          updatedByName,
        } : current.paySettings,
      }));
      setLastSavedAt(savedAt);
      toast.success("Company settings saved.");
    } catch (error) {
      console.error("Failed to save company-wide settings:", error);
      toast.error(userFacingErrorMessage(error, "Could not save company settings."));
    } finally {
      setSaving(false);
    }
  };

  const resetDefaults = () => {
    setSettings(DEFAULT_COMPANY_WORK_SETTINGS);
    setLaborMultiplierInput(String(DEFAULT_LABOR_MULTIPLIER));
  };

  const formatSavedAt = (value) => {
    if (!value) return "Not saved yet";
    const date = value?.toDate?.() || (value instanceof Date ? value : new Date(value));
    if (Number.isNaN(date?.getTime?.())) return "Not saved yet";
    return new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(date);
  };

  return (
    <div className="min-h-screen bg-slate-50 px-3 py-6 text-slate-950 sm:px-4 lg:px-6">
      <div className="w-full space-y-6">
        <header className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
            <div>
              <Link
                to="/company/settings"
                className="inline-flex items-center gap-2 text-sm font-semibold text-slate-600 hover:text-slate-900"
              >
                <ArrowLeftIcon className="h-4 w-4" />
                Settings
              </Link>
              <div className="mt-4 flex items-start gap-3">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md bg-slate-900 text-white">
                  <Cog6ToothIcon className="h-6 w-6" />
                </span>
                <div>
                  <p className="text-xs font-bold uppercase tracking-wide text-blue-700">Company configuration</p>
                  <h1 className="mt-1 text-3xl font-bold text-slate-950">Company Settings</h1>
                  <p className="mt-1 text-sm text-slate-500">
                    Company-wide settings for labor pricing, billing, offered work, route coverage, assignment, and payroll incentives.
                  </p>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={resetDefaults}
                disabled={saving || loading}
                className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
              >
                <ArrowPathIcon className="h-4 w-4" />
                Defaults
              </button>
              <button
                type="button"
                onClick={saveSettings}
                disabled={saving || loading || settingsLoadError || settingsCompanyId !== recentlySelectedCompany}
                className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
              >
                <CheckCircleIcon className="h-4 w-4" />
                {saving ? "Saving..." : "Save"}
              </button>
            </div>
          </div>

          <p className="mt-4 text-xs font-semibold text-slate-500">Last saved: {formatSavedAt(lastSavedAt)}</p>
          {settingsLoadError && <p role="alert" className="mt-3 text-sm text-red-700">Company settings could not be loaded. Reload this page before saving.</p>}
        </header>

        {overviewLoading ? (
          <OverviewLoading />
        ) : (
          <CompanyOverview overview={overview} currentUserId={user?.uid || ""} testerStripsEnabled={testerStripsEnabled} />
        )}

        {loading ? (
          <div className="rounded-lg border border-slate-200 bg-white p-8 text-center text-sm font-semibold text-slate-500 shadow-sm">
            Loading company settings...
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
            <section aria-label="Labor pricing" className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
              <h2 className="text-lg font-semibold text-slate-950">Labor Pricing</h2>
              <p className="mt-1 text-sm text-slate-500">Suggest customer prices from service internal labor costs. The default multiplier is 2×; apply each suggestion when you are ready to set the price.</p>
              <label className="mt-4 block text-sm font-semibold text-slate-700">Labor multiplier
                <input type="number" min="0" step="any" value={laborMultiplierInput} disabled={saving || settingsLoadError}
                  aria-invalid={laborMultiplier === null} aria-describedby="labor-multiplier-help"
                  onChange={(event) => setLaborMultiplierInput(event.target.value)}
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm" />
              </label>
              <p id="labor-multiplier-help" className="mt-2 text-xs text-slate-600">{laborMultiplier === null ? "Enter a number greater than zero." : examplePrice !== null ? `$40.00 internal labor cost × ${laborMultiplier} = ${new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(examplePrice / 100)} suggested customer price.` : "Customer price suggestions use internal labor cost × labor multiplier."}</p>
            </section>
            <section className="rounded-xl border border-theme bg-surface p-5"><h2 className="text-lg font-bold">Route coverage approval</h2><p className="mt-1 text-sm text-theme-subtle">Choose how management handles a technician covering another route. Posting review settings still apply.</p><select aria-label="Route coverage approval" value={normalizedSettings.routeCoverageMode} onChange={e=>updateSetting("routeCoverageMode", e.target.value)} disabled={loading || saving} className="mt-3 w-full rounded-md border border-theme bg-surface p-3"><option value="review">Require management review before reassignment</option><option value="notify">Assign automatically and inform management</option><option value="automatic">Assign automatically</option></select></section>
            {settingSections.map((section) => {
              const Icon = section.icon;

              return (
                <section key={section.title} className="rounded-lg border border-slate-200 bg-white shadow-sm">
                  <div className="flex items-center gap-3 border-b border-slate-200 px-5 py-4">
                    <span className="flex h-9 w-9 items-center justify-center rounded-md bg-slate-100 text-slate-700">
                      <Icon className="h-5 w-5" />
                    </span>
                    <h2 className="text-lg font-semibold text-slate-950">{section.title}</h2>
                  </div>

                  <div className="divide-y divide-slate-100">
                    {section.items.map((item) => (
                      <ToggleRow
                        key={item.key}
                        label={item.label}
                        helper={item.helper}
                        checked={Boolean(normalizedSettings[item.key])}
                        onChange={(value) => updateSetting(item.key, value)}
                      />
                    ))}
                    {section.title === "Billing" && recentlySelectedCompany && can("404") && (
                      <ChemicalBillingSetting key={recentlySelectedCompany} companyId={recentlySelectedCompany} />
                    )}
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

const ChemicalBillingSetting = ({ companyId }) => {
  const [enabled, setEnabled] = useState(null);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState(false);
  useEffect(() => {
    let active = true;
    getDoc(doc(db, "chemicalBillingPolicies", companyId)).then(snapshot => {
      if (active) setEnabled(snapshot.data()?.enabled === true);
    }).catch(() => {
      if (active) setLoadError(true);
    });
    return () => { active = false; };
  }, [companyId]);

  const change = async () => {
    if (enabled === null || saving) return;
    setSaving(true);
    try {
      const next = !enabled;
      await setDoc(doc(db, "chemicalBillingPolicies", companyId), {
        enabled: next,
        enabledAt: next ? serverTimestamp() : null,
      });
      setEnabled(next);
      toast.success(next ? "Automatic chemical billing enabled." : "Automatic chemical billing disabled.");
    } catch (error) {
      toast.error(userFacingErrorMessage(error, "Unable to update automatic chemical billing."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-2 px-5 py-4">
      <p className="text-sm font-semibold text-slate-900">Add chemical usage to recurring invoices</p>
      <p className="text-xs text-slate-600">Bills separately charged dosages from stops completed after you enable this setting. Set the customer price per unit in Dosages.</p>
      {loadError ? <p role="alert" className="text-xs text-rose-700">Could not load the chemical billing setting.</p> : (
        <button type="button" onClick={change} disabled={saving || enabled === null}
          className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-semibold text-slate-800 disabled:opacity-50">
          {saving ? "Saving…" : enabled === null ? "Loading…" : enabled ? "Disable chemical billing" : "Enable chemical billing"}
        </button>
      )}
      <ChemicalInvoicePolicy companyId={companyId} />
    </div>
  );
};

function ChemicalInvoicePolicy({ companyId }) {
  const [policy, setPolicy] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    async function read() {
      try {
        const response = await httpsCallable(functions, 'manageChemicalInvoicePolicy')({ companyId, action: 'read' });
        if (active) setPolicy({ mode: response.data.mode, variableAutopayEnabled: response.data.variableAutopayEnabled,
          percent: response.data.alertPercent == null ? '' : String(response.data.alertPercent),
          amount: response.data.alertAmountCents == null ? '' : String(response.data.alertAmountCents / 100) });
      } catch (err) { if (active) setError(userFacingErrorMessage(err, 'Could not load chemical invoice settings.')); }
    }
    read();
    return () => { active = false; };
  }, [companyId]);

  async function save() {
    setSaving(true); setError('');
    try {
      await httpsCallable(functions, 'manageChemicalInvoicePolicy')({ companyId, action: 'save', mode: policy.mode,
        variableAutopayEnabled: policy.variableAutopayEnabled, alertPercent: policy.percent === '' ? null : Number(policy.percent),
        alertAmountCents: policy.amount === '' ? null : Math.round(Number(policy.amount) * 100) });
      toast.success('Chemical invoice settings saved.');
    } catch (err) { setError(userFacingErrorMessage(err, 'Could not save chemical invoice settings.')); }
    finally { setSaving(false); }
  }
  const update = (field, value) => setPolicy(current => ({ ...current, [field]: value }));
  const inputClass = 'mt-1 w-full rounded-md border border-slate-300 bg-white p-2 text-sm';
  return (
    <section className="mt-4 space-y-3 border-t border-slate-200 pt-4" aria-label="Chemical invoice review and autopay">
      <h3 className="text-sm font-semibold text-slate-900">Chemical invoice review and autopay</h3>
      {error && <p role="alert" className="text-sm text-rose-800">{error}</p>}
      {policy && <>
        <label className="block text-sm text-slate-800">Delivery for bills with extra chemicals
          <select value={policy.mode} onChange={event => update('mode', event.target.value)} className={inputClass}>
            <option value="review">Require office review before sending</option>
            <option value="automatic">Send automatically</option>
          </select>
        </label>
        <label className="flex items-start gap-2 text-sm text-slate-800">
          <input type="checkbox" checked={policy.variableAutopayEnabled} onChange={event => update('variableAutopayEnabled', event.target.checked)} className="mt-1" />
          Offer variable autopay at monthly service signup
        </label>
        <p className="text-xs text-slate-600">Customers set their own payment limit. Bills above it go to Chemical Billing for review. Scheduled charges require an itemized email at least 10 days in advance.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm text-slate-800">Alert above (% of service fee)
            <input className={inputClass} type="number" min="0" max="10000" step="0.01" value={policy.percent} onChange={event => update('percent', event.target.value)} placeholder="Off" />
          </label>
          <label className="block text-sm text-slate-800">Alert above ($ in chemicals)
            <input className={inputClass} type="number" min="0" max="1000000" step="0.01" value={policy.amount} onChange={event => update('amount', event.target.value)} placeholder="Off" />
          </label>
        </div>
        <p className="text-xs text-slate-600">Either threshold can alert the office. The delivery setting controls whether the bill waits for approval.</p>
        <button type="button" disabled={saving} onClick={save} className="rounded-md border border-slate-300 px-3 py-2 text-sm font-semibold disabled:opacity-50">{saving ? 'Saving…' : 'Save chemical invoice settings'}</button>
      </>}
    </section>
  );
}

const StatusPill = ({ enabled, children }) => (
  <span
    className={`inline-flex rounded-full border px-2.5 py-1 text-xs font-bold ${
      enabled
        ? "border-emerald-200 bg-emerald-50 text-emerald-700"
        : "border-slate-200 bg-slate-100 text-slate-600"
    }`}
  >
    {children}
  </span>
);

const OverviewRow = ({ label, value, muted = false }) => (
  <div className="flex items-start justify-between gap-4 py-2">
    <dt className="text-sm text-slate-500">{label}</dt>
    <dd className={`max-w-[58%] break-words text-right text-sm font-semibold ${muted ? "text-slate-500" : "text-slate-900"}`}>
      {value || "Not set"}
    </dd>
  </div>
);

const OverviewCard = ({ title, icon: Icon, badge, links = [], children }) => (
  <section className="rounded-lg border border-slate-200 bg-white shadow-sm">
    <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
      <div className="flex min-w-0 items-center gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-slate-100 text-slate-700">
          <Icon className="h-5 w-5" />
        </span>
        <h2 className="min-w-0 text-lg font-semibold text-slate-950">{title}</h2>
      </div>
      {badge}
    </div>
    <dl className="divide-y divide-slate-100 px-5 py-2">
      {children}
    </dl>
    {links.length > 0 ? (
      <div className="flex flex-wrap gap-2 border-t border-slate-200 px-5 py-4">
        {links.map((link) => (
          <Link
            key={link.to}
            to={link.to}
            className="inline-flex items-center rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
          >
            {link.label}
          </Link>
        ))}
      </div>
    ) : null}
  </section>
);

const OverviewLoading = () => (
  <section className="rounded-lg border border-slate-200 bg-white p-8 text-center text-sm font-semibold text-slate-500 shadow-sm">
    Loading company overview...
  </section>
);

const CompanyOverview = ({ overview, currentUserId, testerStripsEnabled }) => {
  const company = overview.company || {};
  const emailConfiguration = overview.emailConfiguration || {};
  const paySettings = overview.paySettings || {};
  const testerStripSettings = overview.testerStripSettings || {};
  const counts = overview.counts || {};
  const counters = overview.counters || {};

  const customerBillingEnabled = isCustomerBillingEnabled(company);
  const agreementSubscriptionAutomationEnabled = shouldCreateBillingSubscriptionOnAgreementAcceptance(company);
  const installInvoiceAutomationEnabled = isShoppingItemInstallInvoiceAutomationEnabled(company);
  const connectedAccountId = getCompanyConnectedAccountId(company);
  const ownerCanManageStripe = Boolean(company.ownerId && currentUserId && company.ownerId === currentUserId);
  const enabledTesterProfiles = Array.isArray(testerStripSettings.enabledProfileIds)
    ? testerStripSettings.enabledProfileIds.length
    : 0;
  const payrollEnabled = isPayrollEnabled(company) && isPayrollEnabled(paySettings);
  const setupConfigured = counts.taskGroups > 0 || counts.jobTemplates > 0 || counts.termsTemplates > 0
    || counts.productCatalog > 0 || counts.vendorItems > 0 || counts.onboardingChecklist > 0;
  const poolDataConfigured = counts.readingTemplates > 0 || counts.dosageTemplates > 0 || (testerStripsEnabled && enabledTesterProfiles > 0);
  const payrollConfigured = Boolean(overview.paySettings);
  const customerSetupConfigured = counts.pipelineStages > 0;

  return (
    <section className="space-y-4">
      <div>
        <p className="text-xs font-bold uppercase text-blue-700">Company overview</p>
        <h2 className="mt-1 text-2xl font-bold text-slate-950">Settings Snapshot</h2>
      </div>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2 2xl:grid-cols-4">
        <OverviewCard
          title="Company Profile"
          icon={DocumentTextIcon}
          badge={<StatusPill enabled={!company.hideFromBrowse}>{company.hideFromBrowse ? "Hidden" : "Visible"}</StatusPill>}
          links={[{ to: "/Company/CompanyInfo", label: "Company Info" }]}
        >
          <OverviewRow label="Company email" value={company.email} />
          <OverviewRow label="Phone" value={company.phoneNumber} />
          <OverviewRow label="Website" value={company.websiteURL} />
          <OverviewRow label="Verification" value={company.verified ? "Verified" : "Not verified"} />
        </OverviewCard>

        <OverviewCard
          title="Billing & Stripe"
          icon={CreditCardIcon}
          badge={<StatusPill enabled={customerBillingEnabled}>{onOffLabel(customerBillingEnabled)}</StatusPill>}
          links={[{ to: "/company/settings/stripe-billing", label: ownerCanManageStripe ? "Manage Stripe Billing" : "View Stripe Billing" }]}
        >
          <OverviewRow label="Customer billing" value={onOffLabel(customerBillingEnabled)} />
          <OverviewRow label="Agreement subscriptions" value={onOffLabel(agreementSubscriptionAutomationEnabled)} />
          <OverviewRow label="Installed-item invoices" value={onOffLabel(installInvoiceAutomationEnabled)} />
          <OverviewRow label="Connected account" value={connectedAccountId ? "Connected" : "Not connected"} muted={!connectedAccountId} />
          <OverviewRow label="Last billing update" value={formatDateTime(company.salesBillingAutomationUpdatedAt)} />
          {customerBillingEnabled && !connectedAccountId ? (
            <div className="py-2">
              <dt className="sr-only">Billing setup warning</dt>
              <dd className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-900">
                Billing is on, but no Stripe connected account is saved.
              </dd>
            </div>
          ) : null}
        </OverviewCard>

        <OverviewCard
          title="Communication"
          icon={EnvelopeIcon}
          badge={<StatusPill enabled={emailConfiguration.emailIsOn === true}>{onOffLabel(emailConfiguration.emailIsOn === true)}</StatusPill>}
          links={[
            { to: "/Company/EmailConfiguration", label: "Email Configuration" },
            { to: "/company/settings/text-templates", label: "Text Templates" },
          ]}
        >
          <OverviewRow label="Service emails" value={onOffLabel(emailConfiguration.emailIsOn === true)} />
          <OverviewRow label="Photo required" value={onOffLabel(emailConfiguration.requirePhoto === true)} />
          <OverviewRow label="From email" value={emailConfiguration.fromEmail} />
          <OverviewRow label="Reply-to email" value={emailConfiguration.replyToEmail} />
          <OverviewRow label="Text templates" value={formatCount(counts.textTemplates, "saved template")} />
        </OverviewCard>

        <OverviewCard
          title="Setup Libraries"
          icon={ArchiveBoxIcon}
          badge={<StatusPill enabled={setupConfigured}>{setupConfigured ? "Configured" : "Needs setup"}</StatusPill>}
          links={[
            { to: "/Company/TaskGroups", label: "Task Groups" },
            { to: "/company/settings/job-templates", label: "Job Templates" },
            { to: "/company/settings/terms-templates", label: "Terms Templates" },
            { to: "/company/settings/product-catalog", label: "Products" },
            { to: "/company/settings/vendor-items", label: "Vendor Items" },
            { to: "/company/settings/user-onboarding-checklist", label: "User Onboarding Checklist" },
          ]}
        >
          <OverviewRow label="Task groups" value={formatCount(counts.taskGroups, "group")} />
          <OverviewRow label="Job templates" value={formatCount(counts.jobTemplates, "template")} />
          <OverviewRow label="Terms templates" value={formatCount(counts.termsTemplates, "template")} />
          <OverviewRow label="Products" value={formatCount(counts.productCatalog, "product")} />
          <OverviewRow label="Vendor items" value={formatCount(counts.vendorItems, "vendor item")} />
          <OverviewRow label="User onboarding items" value={formatCount(counts.onboardingChecklist, "item")} />
        </OverviewCard>

        <OverviewCard
          title="Pool Data"
          icon={BeakerIcon}
          badge={<StatusPill enabled={poolDataConfigured}>{poolDataConfigured ? "Mapped" : "Needs setup"}</StatusPill>}
          links={[
            { to: "/company/readingsAndDosages", label: "Readings & Dosages" },
            ...(testerStripsEnabled ? [{ to: "/company/settings/tester-strips", label: "Tester Strips" }] : []),
            { to: "/company/settings/stop-data", label: "Stop Data" },
          ]}
        >
          <OverviewRow label="Reading templates" value={formatCount(counts.readingTemplates, "template")} />
          <OverviewRow label="Dosage templates" value={formatCount(counts.dosageTemplates, "template")} />
          {testerStripsEnabled && <OverviewRow label="Tester strip profiles" value={formatCount(enabledTesterProfiles, "enabled profile")} />}
          <OverviewRow label="Next recurring stop" value={formatNextNumber(counters.recurringServiceStops, "RSS")} />
        </OverviewCard>

        <OverviewCard
          title="Payroll"
          icon={CurrencyDollarIcon}
          badge={<StatusPill enabled={payrollEnabled}>{onOffLabel(payrollEnabled)}</StatusPill>}
          links={[{ to: "/company/settings/payroll-setup", label: "Payroll Setup" }]}
        >
          <OverviewRow label="Payroll enabled" value={onOffLabel(payrollEnabled)} />
          <OverviewRow label="Pay mode" value={labelize(paySettings.payMode)} />
          <OverviewRow label="Route pay source" value={labelize(paySettings.routePaySource)} />
          <OverviewRow label="Lock after approval" value={onOffLabel(paySettings.lockPayAfterApproval === true)} />
          {!payrollConfigured ? <OverviewRow label="Pay rules" value="Default rules" muted /> : null}
        </OverviewCard>

        <OverviewCard
          title="Customer Setup"
          icon={ChatBubbleLeftRightIcon}
          badge={<StatusPill enabled={customerSetupConfigured}>{customerSetupConfigured ? "Pipeline" : "Needs setup"}</StatusPill>}
          links={[{ to: "/company/settings/customer-onboarding-pipeline", label: "Customer Onboarding Pipeline" }]}
        >
          <OverviewRow label="Pipeline stages" value={formatCount(counts.pipelineStages, "stage")} />
          <OverviewRow label="Lead sources" value={formatCount(counts.leadSources, "source")} />
          <OverviewRow label="Next work order" value={formatNextNumber(counters.workOrders, "J")} />
        </OverviewCard>
      </div>
    </section>
  );
};

const ToggleRow = ({ label, helper, checked, onChange }) => (
  <label className="flex cursor-pointer items-start justify-between gap-4 px-5 py-4 transition hover:bg-slate-50">
    <span>
      <span className="block text-sm font-semibold text-slate-900">{label}</span>
      <span className="mt-1 block text-xs leading-5 text-slate-500">{helper}</span>
    </span>
    <span className={`relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition ${checked ? "bg-blue-600" : "bg-slate-300"}`}>
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="sr-only"
      />
      <span
        className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition ${checked ? "left-5" : "left-0.5"}`}
      />
    </span>
  </label>
);

export default CompanyWideSettings;
