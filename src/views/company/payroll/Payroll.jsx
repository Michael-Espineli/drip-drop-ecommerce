import { displayReferenceValue } from '../../../utils/displayReferences';
import { userFacingErrorMessage } from '../../../utils/permissionErrors';
import WorkspaceHeader from '../../../components/workspace/WorkspaceHeader';
import { workspaceButtonClass } from '../../../components/workspace/workspaceStyles';
import { technicianWorkflow } from "../../../utils/technicianWorkflow";
import { buildCompanyPayType, defaultStopPayCategories, emptyWorkTypeForm, isRideAlongPayType, rateTypeOptions, resolveStopPayCategories, stackBehaviorOptions, supportedRateType, workCategoryOptions } from "../../../utils/payroll/payTypeSetup";
import PayRequestsPanel from './PayRequestsPanel';
import CreatePayrollPayItemDialog from "./CreatePayrollPayItemDialog";
import PayStatementDailySummary from "./PayStatementDailySummary";
import PayStatementPayTypeSummary from "./PayStatementPayTypeSummary";
import StatementLineItemForm from "./StatementLineItemForm";
import StatementLineRemovalDialog from "./StatementLineRemovalDialog";
import StatementNotes from "./StatementNotes";
import StatementWorkHistory, { PayLoading } from "./StatementWorkHistory";
import DownloadPayStatementButton from "./DownloadPayStatementButton";
import PayrollStopCompletion from "./PayrollStopCompletion";
import CompanyPayrollRuns from "./CompanyPayrollRuns";
import { EMPLOYEE_PAYROLL_FEATURE_FLAG_ID, MANAGEMENT_ROUTES_FEATURE_FLAG_ID } from "../../../utils/models/FeatureFlag";
import { buildStatementCandidateGroups, statementPreviewSummary, statementPreviewSummaryState } from "../../../utils/payroll/statementCandidates";
import { statementLineCustomerLabel, statementLineDate } from "../../../utils/payroll/payStatementSummary";
import { canClearZeroTask, isTaskPayLine, normalizePaySources, suggestedBasis } from "../../../utils/payroll/payCalculation";
import useCompanyPermissions from "../../../hooks/useCompanyPermissions";
import usePayrollNotifications from "../../../hooks/usePayrollNotifications";
import React, { useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import { Dialog, DialogPanel, DialogTitle, Description } from "@headlessui/react";
import {
  collection,
  doc,
  documentId,
  getDoc,
  getDocFromServer,
  getDocs,
  getCountFromServer,
  limit as firestoreLimit,
  orderBy,
  query,
  runTransaction,
  setDoc,
  startAfter,
  updateDoc,
  where,
  writeBatch,
} from "firebase/firestore";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { Context } from "../../../context/AuthContext";
import { db } from "../../../utils/config";
import {
  COMPANY_WIDE_SETTINGS_DOC_ID,
  PAYROLL_ENABLED_FIELD,
  isPayrollEnabled,
} from "../../../utils/companyWorkSettings";
import { appConfirm } from "../../../utils/appDialog";
import FeatureInfoButton from "../../../components/FeatureInfoButton";
import { sortCompanyUsersByName } from "../../../utils/companyUsers";
import { v4 as uuidv4 } from "uuid";
import {
  IoBriefcaseOutline,
  IoBuildOutline,
  IoBusinessOutline,
  IoAddOutline,
  IoCalendarOutline,
  IoCallOutline,
  IoCardOutline,
  IoCarOutline,
  IoChevronDownOutline,
  IoChevronUpOutline,
  IoCashOutline,
  IoChatbubbleEllipsesOutline,
  IoCheckmarkCircleOutline,
  IoClipboardOutline,
  IoContractOutline,
  IoConstructOutline,
  IoDocumentTextOutline,
  IoExpandOutline,
  IoFilterOutline,
  IoFlaskOutline,
  IoHammerOutline,
  IoHomeOutline,
  IoListOutline,
  IoLocationOutline,
  IoMapOutline,
  IoPeopleOutline,
  IoPersonOutline,
  IoPricetagOutline,
  IoReaderOutline,
  IoSparklesOutline,
  IoSwapVerticalOutline,
  IoTimeOutline,
  IoTrailSignOutline,
  IoWarningOutline,
  IoWaterOutline,
} from "react-icons/io5";

const SERVICE_STOP_BACKFILL_COMPANY_ID = "com_b0a2fcda-6eb8-4024-8703-23aa6c53f78e";
const SERVICE_STOP_BACKFILL_UID = "tFkiKf61vdgcUD3wR6CP6qf30od2";
const SERVICE_STOP_BACKFILL_EMAIL = "michaelespineli@murdockpoolservice.com";
const BASE_TECHNICIAN_RATE_ID = "base_technician_default";
const BASE_TECHNICIAN_RATE_PLAN_ID = "base_technician_rate_template";
const LINE_ITEMS_PAGE_SIZE = 100;
const PAYROLL_TABS = ["statements", "statementHistory", "lineItems", "requests", "periods"];
const OUTSTANDING_STATEMENT_STATUSES = ["draft", "readyForReview", "approved", "exported"];
const APPROVAL_PENDING_LINE_STATUSES = ["pending", "calculated"];
const lineItemScopeConstraints = (start, end, technicianId, status) => {
  const constraints = [where("completedDate", ">=", start), where("completedDate", "<", end)];
  if (technicianId) constraints.push(where("technicianId", "==", technicianId));
  if (status === "active") {
    constraints.push(where("calculationStatus", "in", ["pending", "calculated", "needsReview", "approved", "paid", "adjusted"]));
  } else if (status === "needsApproval") {
    constraints.push(where("calculationStatus", "in", APPROVAL_PENDING_LINE_STATUSES));
  } else if (status && status !== "all") {
    constraints.push(where("calculationStatus", "==", status));
  }
  return constraints;
};

const moneyFromCents = (value) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(Number(value || 0) / 100);

const dateFromValue = (value) => {
  if (!value) return null;
  if (value?.toDate) return value.toDate();
  if (value instanceof Date) return value;
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year, month, day] = value.split("-").map(Number);
    return new Date(year, month - 1, day);
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
};

const shortDate = (value) => {
  const date = dateFromValue(value);
  return date ? date.toLocaleDateString() : "-";
};

const isoDate = (value) => {
  const date = dateFromValue(value);
  if (!date) return "";
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

const sortStatementLinesByDate = (left, right) =>
  (dateFromValue(statementLineDate(left))?.getTime() || 0) - (dateFromValue(statementLineDate(right))?.getTime() || 0);

const currentWeekDateRange = (now = new Date()) => {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - start.getDay());

  const end = new Date(start);
  end.setDate(start.getDate() + 6);
  end.setHours(23, 59, 59, 999);

  return {
    startDate: isoDate(start),
    endDate: isoDate(end),
  };
};

const isoDateTime = (value) => {
  const date = dateFromValue(value);
  return date ? date.toISOString() : "";
};

const debugDateTime = (value) => isoDateTime(value) || "-";
const readableDateTime = value => dateFromValue(value)?.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }) || "No date recorded";

const statusLabel = (value) =>
  String(value || "unknown")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());

const StatCard = ({ title, value, subtitle }) => (
  <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
    <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</p>
    <p className="mt-2 text-2xl font-bold text-slate-900">{value}</p>
    {subtitle ? <p className="mt-1 text-sm text-slate-500">{subtitle}</p> : null}
  </div>
);

const payrollStatusTones = new Map([
  ["draft", "blue"],
  ["pending", "blue"],
  ["calculated", "blue"],
  ["ready", "blue"],
  ["needsReview", "amber"],
  ["readyForReview", "amber"],
  ["approved", "cyan"],
  ["paid", "emerald"],
  ["adjusted", "violet"],
  ["exported", "violet"],
  ["voided", "rose"],
]);

const StatusPill = ({ status }) => (
  <span className={`workspace-status workspace-status-${payrollStatusTones.get(status) ?? "slate"}`}>
    {statusLabel(status)}
  </span>
);

const RateStatusPill = ({ status }) => (
  <span className="inline-flex rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700">
    {statusLabel(status)}
  </span>
);

const DetailField = ({ label, children }) => (
  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
    <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</p>
    <p className="mt-1 break-words text-sm font-semibold text-slate-900">{children}</p>
  </div>
);

const SortableHeader = ({ label, sortKey, activeSort, onSort, align = "left" }) => {
  const isActive = activeSort?.key === sortKey;
  const Icon = isActive
    ? activeSort.direction === "asc" ? IoChevronUpOutline : IoChevronDownOutline
    : IoSwapVerticalOutline;
  const ariaSort = isActive
    ? activeSort.direction === "asc" ? "ascending" : "descending"
    : "none";

  return (
    <th
      className={`px-4 py-3 ${align === "right" ? "text-right" : "text-left"}`}
      aria-sort={ariaSort}
    >
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={`inline-flex w-full items-center gap-1.5 rounded-md text-xs font-semibold uppercase tracking-wide text-slate-500 transition hover:text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-200 ${align === "right" ? "justify-end" : "justify-start"}`}
      >
        <span>{label}</span>
        <Icon className={`h-3.5 w-3.5 ${isActive ? "text-blue-700" : "text-slate-400"}`} aria-hidden="true" />
      </button>
    </th>
  );
};

const InfoOptionList = ({ items }) => (
  <div className="space-y-2">
    {items.map((item) => (
      <div key={item.label} className="rounded-md bg-slate-50 p-2">
        <p className="font-semibold text-slate-800">{item.label}</p>
        <p className="mt-0.5 text-xs leading-5 text-slate-600">{item.description}</p>
      </div>
    ))}
  </div>
);

const FieldLabelWithInfo = ({ label, infoTitle, infoItems, children, align = "right" }) => (
  <div className="mb-1 flex items-center gap-2">
    <span>{label}</span>
    <FeatureInfoButton label={`${label} information`} title={infoTitle} align={align}>
      {children || <InfoOptionList items={infoItems} />}
    </FeatureInfoButton>
  </div>
);

const emptyPaymentForm = () => ({
  paidDate: isoDate(new Date()),
  paymentReference: "",
  paidNotes: "",
});

const defaultPaySettings = (companyId) => ({
  companyId,
  payrollEnabled: true,
  payMode: "productionOnly",
  routePaySource: "serviceStop",
  hourlyPaySource: "none",
  allowMultipleWorkTypesPerStop: false,
  defaultStackBehavior: "stackable",
  allowTechnicianRateOverrides: true,
  allowManualPayAdjustments: false,
  payCommercialAsSeparateWorkType: false,
  paySpaAsSeparateWorkType: false,
  payPerBodyOfWater: false,
  commercialMultiBodyPayStyle: "singleCommercialRate",
  lockPayAfterApproval: true,
  recalculateUnapprovedPayWhenRatesChange: true,
});

const hourlyPaySettings = (companyId) => ({
  ...defaultPaySettings(companyId),
  payMode: "hourlyOnly",
  routePaySource: "none",
  hourlyPaySource: "activeRouteDuration",
  allowMultipleWorkTypesPerStop: false,
  payCommercialAsSeparateWorkType: false,
  paySpaAsSeparateWorkType: false,
  payPerBodyOfWater: false,
  commercialMultiBodyPayStyle: "singleCommercialRate",
});

const hybridPaySettings = (companyId) => ({
  ...defaultPaySettings(companyId),
  payMode: "hybrid",
  hourlyPaySource: "activeRouteDuration",
});

const normalizePaySettingsForIos = (settings = {}, companyId = "") => {
  const normalized = {
    ...defaultPaySettings(companyId),
    ...settings,
    companyId,
    payrollEnabled: isPayrollEnabled(settings),
  };

  if (normalized.hourlyPaySource === "activeRouteLog") {
    normalized.hourlyPaySource = "activeRouteLogs";
  }

  return normalizePaySources(normalized);
};

const emptyRateForm = (effectiveStartDate = "") => ({
  technicianId: "",
  workTypeId: "",
  payBasis: "technicianHourly",
  rateType: "hourly",
  amount: "",
  effectiveStartDate,
  reason: "",
});


const payBasisOptions = ["serviceStop", "technicianHourly"];
const payModeOptions = ["productionOnly", "hourlyOnly", "hybrid"];
const routePaySourceOptions = ["serviceStop", "hourlyServiceStopDuration", "none"];
const hourlyPaySourceOptions = ["workLogs", "activeRouteDuration", "activeRouteLogs", "serviceStopDuration", "none"];

const commercialMultiBodyPayStyleOptions = ["singleCommercialRate", "sameRatePerBodyOfWater", "basePlusAdditionalBodyRate"];

const payCategoryInfoItems = [
  {
    label: "Route",
    description: "Recurring route or weekly service work. Payroll looks for a service-stop rate first.",
  },
  {
    label: "Maintenance",
    description: "Routine maintenance work paid as the visit itself. Payroll looks for a service-stop rate first.",
  },
  {
    label: "Service Call",
    description: "General visit or customer service work. Payroll looks for a service-stop rate first.",
  },
  {
    label: "Repair",
    description: "Repair work usually tied to a completed task. Payroll looks for a task rate first.",
  },
  {
    label: "Installation",
    description: "Install work usually tied to a completed task. Payroll looks for a task rate first.",
  },
  {
    label: "Cleaning",
    description: "Cleaning add-ons like filters or salt cells. Payroll looks for a task rate first.",
  },
  {
    label: "Commercial",
    description: "Commercial route/service work. Payroll looks for a service-stop rate first.",
  },
  {
    label: "Startup",
    description: "New pool, onboarding, or setup visits. Payroll looks for a service-stop rate first.",
  },
  {
    label: "Drain / Refill",
    description: "Drain and refill work usually tied to a completed task. Payroll looks for a task rate first.",
  },
  {
    label: "Estimate",
    description: "Estimate visits. Payroll treats this as service-stop pay by default.",
  },
  {
    label: "Extra",
    description: "Extra add-on work. Payroll looks for a task rate first.",
  },
  {
    label: "Custom",
    description: "Company-specific work. Payroll looks for a task rate first unless the rate type is hourly.",
  },
];
const rateTypeInfoItems = [
  { label: "Flat Per Stop", description: "One fixed amount for the completed visit." },
  { label: "Hourly", description: "Amount is multiplied by minutes or hours, depending on the pay source." },
  { label: "Per Body of Water", description: "Amount is multiplied by the number of bodies of water." },
  { label: "Per Service Location", description: "Amount is multiplied by the number of service locations." },
  { label: "Percentage", description: "Marks the line for review until there is an invoice or base amount to calculate from." },
  { label: "Manual", description: "Used for manually entered or reviewed payroll amounts." },
];
const stackBehaviorInfoItems = [
  { label: "Stackable", description: "Intended to pay alongside other matching visit or hourly pay." },
  { label: "Exclusive", description: "Intended for cases where only one matching pay type should win." },
  { label: "Replaces Base", description: "Intended for pay that replaces the normal base stop pay." },
  { label: "Modifier", description: "Intended for pay that adjusts another pay amount." },
];
const lineItemStatusFilterOptions = [
  { value: "active", label: "Active" },
  { value: "all", label: "All Statuses" },
  { value: "needsApproval", label: "Needs Approval" },
  { value: "calculated", label: "Calculated" },
  { value: "needsReview", label: "Needs Review" },
  { value: "approved", label: "Approved" },
  { value: "paid", label: "Paid" },
  { value: "voided", label: "Voided" },
];

const statementStatusFilterOptions = [
  { value: "all", label: "All Outstanding" },
  { value: "draft", label: "Draft" },
  { value: "readyForReview", label: "Ready for Review" },
  { value: "approved", label: "Approved" },
  { value: "exported", label: "Exported" },
];

const statementSortOptions = [
  { value: "statementReference-asc", key: "statementReference", direction: "asc", label: "Statement A-Z" },
  { value: "statementReference-desc", key: "statementReference", direction: "desc", label: "Statement Z-A" },
  { value: "startDate-desc", key: "startDate", direction: "desc", label: "Period Start Newest" },
  { value: "startDate-asc", key: "startDate", direction: "asc", label: "Period Start Oldest" },
  { value: "technicianName-asc", key: "technicianName", direction: "asc", label: "Technician A-Z" },
  { value: "status-asc", key: "status", direction: "asc", label: "Status" },
  { value: "totalCents-desc", key: "totalCents", direction: "desc", label: "Total High-Low" },
  { value: "totalCents-asc", key: "totalCents", direction: "asc", label: "Total Low-High" },
  { value: "lineItems-desc", key: "lineItems", direction: "desc", label: "Line Items High-Low" },
  { value: "createdAt-desc", key: "createdAt", direction: "desc", label: "Created Newest" },
  { value: "paidAt-desc", key: "paidAt", direction: "desc", label: "Paid Newest" },
];

const defaultLineItemFilters = () => ({
  technicianId: "",
  status: "needsReview",
  search: "",
});

const defaultStatementFilters = () => ({
  technicianId: "",
  status: "all",
  search: "",
});

const defaultStatementSort = { key: "statementReference", direction: "asc" };
const defaultStatementHistorySort = { key: "startDate", direction: "desc" };
const statementReferenceCollator = new Intl.Collator(undefined, { numeric: true });

const statementSortOptionValue = (sort) => `${sort.key}-${sort.direction}`;

const parseStatementSortOption = (value, fallbackSort) => {
  const option = statementSortOptions.find((item) => item.value === value);
  return option ? { key: option.key, direction: option.direction } : fallbackSort;
};



const iosIconOptions = [
  { name: "figure.pool.swim", label: "Pool Service", category: "Pool", Icon: IoWaterOutline },
  { name: "briefcase", label: "Job", category: "Work", Icon: IoBriefcaseOutline },
  { name: "doc.text.magnifyingglass", label: "Estimate", category: "Sales", Icon: IoDocumentTextOutline },
  { name: "list.clipboard", label: "Checklist", category: "Work", Icon: IoClipboardOutline },
  { name: "person.wave.2", label: "Customer Visit", category: "Customer", Icon: IoPeopleOutline },
  { name: "wrench.and.screwdriver", label: "Repair", category: "Repair", Icon: IoConstructOutline },
  { name: "hammer", label: "Install", category: "Repair", Icon: IoHammerOutline },
  { name: "drop", label: "Water", category: "Pool", Icon: IoWaterOutline },
  { name: "testtube.2", label: "Water Test", category: "Pool", Icon: IoFlaskOutline },
  { name: "leaf", label: "Cleaning", category: "Pool", Icon: IoSparklesOutline },
  { name: "sparkles", label: "Clean Up", category: "Pool", Icon: IoSparklesOutline },
  { name: "calendar", label: "Scheduled", category: "Scheduling", Icon: IoCalendarOutline },
  { name: "clock", label: "Hourly", category: "Scheduling", Icon: IoTimeOutline },
  { name: "checkmark.circle", label: "Completed", category: "Status", Icon: IoCheckmarkCircleOutline },
  { name: "exclamationmark.triangle", label: "Needs Review", category: "Status", Icon: IoWarningOutline },
  { name: "house", label: "Residential", category: "Customer", Icon: IoHomeOutline },
  { name: "building.2", label: "Commercial", category: "Customer", Icon: IoBusinessOutline },
  { name: "person", label: "Customer", category: "Customer", Icon: IoPersonOutline },
  { name: "phone", label: "Call", category: "Customer", Icon: IoCallOutline },
  { name: "bubble.left.and.bubble.right", label: "Conversation", category: "Customer", Icon: IoChatbubbleEllipsesOutline },
  { name: "truck.box", label: "Route", category: "Route", Icon: IoTrailSignOutline },
  { name: "car", label: "Drive Time", category: "Route", Icon: IoCarOutline },
  { name: "map", label: "Route Map", category: "Route", Icon: IoMapOutline },
  { name: "location", label: "Location", category: "Route", Icon: IoLocationOutline },
  { name: "dollarsign.circle", label: "Pay", category: "Payroll", Icon: IoCashOutline },
  { name: "creditcard", label: "Payment", category: "Payroll", Icon: IoCardOutline },
  { name: "doc.plaintext", label: "Paperwork", category: "Admin", Icon: IoReaderOutline },
  { name: "checklist", label: "Task List", category: "Work", Icon: IoListOutline },
  { name: "gearshape.2", label: "Equipment", category: "Repair", Icon: IoBuildOutline },
  { name: "tag", label: "Custom", category: "General", Icon: IoPricetagOutline },
];

const IosIconPicker = ({ label, value, onChange }) => {
  const [query, setQuery] = useState("");
  const selectedIcon = iosIconOptions.find((icon) => icon.name === value);
  const normalizedQuery = query.trim().toLowerCase();
  const visibleIcons = iosIconOptions.filter((icon) => {
    if (!normalizedQuery) return true;
    return [icon.name, icon.label, icon.category].some((field) => field.toLowerCase().includes(normalizedQuery));
  });

  return (
    <div className="text-sm font-semibold text-slate-700 sm:col-span-2">
      <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
        <span>{label}</span>
        <span className="text-xs font-normal text-slate-500">
          {selectedIcon ? `${selectedIcon.label} - ${selectedIcon.name}` : value ? `Current - ${value}` : "Choose an iOS icon"}
        </span>
      </div>
      <input
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.preventDefault();
        }}
        placeholder="Search pool, repair, route, pay..."
        className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
      />
      {value && !selectedIcon ? (
        <p className="mt-1 text-xs font-normal text-amber-700">
          This record is using an icon that is not in the picker yet. Choose a new one below to replace it.
        </p>
      ) : null}
      <div className="mt-2 grid max-h-64 gap-2 overflow-y-auto rounded-md border border-slate-200 bg-slate-50 p-2 sm:grid-cols-2">
        {visibleIcons.length === 0 ? (
          <p className="rounded-md bg-white p-3 text-xs font-normal text-slate-500 sm:col-span-2">
            No icons match that search.
          </p>
        ) : visibleIcons.map((icon) => {
          const PreviewIcon = icon.Icon;
          const isSelected = value === icon.name;

          return (
            <button
              type="button"
              key={icon.name}
              onClick={() => onChange(icon.name)}
              aria-pressed={isSelected}
              className={`flex min-h-[4.5rem] items-center gap-3 rounded-md border p-3 text-left transition ${isSelected
                  ? "border-blue-500 bg-blue-50 text-blue-800 ring-1 ring-blue-500"
                  : "border-slate-200 bg-white text-slate-700 hover:border-blue-200 hover:bg-white"
                }`}
            >
              <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-md ${isSelected ? "bg-white" : "bg-slate-100"}`}>
                <PreviewIcon className="h-5 w-5" aria-hidden="true" />
              </span>
              <span className="min-w-0">
                <span className="block truncate font-semibold">{icon.label}</span>
                <span className="block truncate text-xs font-normal text-slate-500">{icon.name}</span>
                <span className="block text-[11px] font-normal text-slate-400">{icon.category}</span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
};

const normalizeStopPayCategory = (value = "") =>
  String(value || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/[_/-]/g, "");

const stopPayCategoryForValue = (value = "", categories = defaultStopPayCategories) => {
  const normalized = normalizeStopPayCategory(value);
  return categories.find((category) => (
    normalizeStopPayCategory(category.id) === normalized ||
    normalizeStopPayCategory(category.category) === normalized ||
    normalizeStopPayCategory(category.label) === normalized ||
    normalizeStopPayCategory(category.sourceId) === normalized
  )) || null;
};

const stopPayCategoryForServiceStopType = (type = {}, categories = defaultStopPayCategories) => {
  const explicitMatch =
    stopPayCategoryForValue(type.stopPayBucketId, categories) ||
    stopPayCategoryForValue(type.serviceStopBucketId, categories) ||
    stopPayCategoryForValue(type.stopPayBucketLabel, categories) ||
    stopPayCategoryForValue(type.category, categories) ||
    stopPayCategoryForValue(type.serviceStopCategory, categories) ||
    stopPayCategoryForValue(type.serviceStopTypeUseCaseRawValue, categories) ||
    stopPayCategoryForValue(type.id, categories);

  if (explicitMatch) return explicitMatch;

  const searchable = `${type.name || ""} ${type.type || ""}`.toLowerCase();
  if (searchable.includes("service agreement") || searchable.includes("recurring service estimate") || searchable.includes("startup")) {
    return categories.find((category) => category.id === "serviceAgreementEstimate");
  }
  if (searchable.includes("estimate")) {
    return categories.find((category) => category.id === "jobEstimate");
  }
  if (searchable.includes("route") || searchable.includes("weekly") || searchable.includes("maintenance")) {
    return categories.find((category) => category.id === "route");
  }
  if (searchable.includes("customer") || searchable.includes("follow up") || searchable.includes("courtesy")) {
    return categories.find((category) => category.id === "customerRelationship");
  }

  return categories.find((category) => category.id === "job") || categories[0] || null;
};

const stopPayCategoryForWorkType = (type = {}, categories = defaultStopPayCategories) => {
  const explicitMatch =
    stopPayCategoryForValue(type.stopPayBucketId, categories) ||
    stopPayCategoryForValue(type.serviceStopBucketId, categories) ||
    stopPayCategoryForValue(type.stopPayBucketLabel, categories) ||
    stopPayCategoryForValue(type.serviceStopCategory, categories) ||
    stopPayCategoryForValue(type.stopPayCategory, categories) ||
    stopPayCategoryForValue(type.serviceStopBucket, categories) ||
    stopPayCategoryForValue(type.sourceId, categories);

  if (explicitMatch) return explicitMatch;

  const searchable = `${type.name || ""} ${type.type || ""}`.toLowerCase();
  if (searchable.includes("service agreement") || searchable.includes("recurring service estimate") || searchable.includes("startup")) {
    return categories.find((category) => category.id === "serviceAgreementEstimate");
  }
  if (searchable.includes("estimate")) {
    return categories.find((category) => category.id === "jobEstimate");
  }
  if (searchable.includes("route") || searchable.includes("weekly") || searchable.includes("maintenance") || type.category === "route" || type.category === "maintenance") {
    return categories.find((category) => category.id === "route");
  }
  if (searchable.includes("customer") || searchable.includes("follow up") || searchable.includes("courtesy")) {
    return categories.find((category) => category.id === "customerRelationship");
  }

  return categories.find((category) => category.id === "job") || categories[0] || null;
};



const emptyServiceStopTypeForm = () => ({
  name: "",
  categoryId: "job",
  imageName: "",
  defaultWorkTypeIds: [],
});

const dollarsToCents = (value) => {
  const amount = Number(value || 0);
  return Number.isFinite(amount) ? Math.round(amount * 100) : 0;
};

const centsToInputDollars = (value) => {
  const amount = Number(value || 0) / 100;
  return Number.isFinite(amount) ? String(amount) : "";
};

const rateMatrixCellKey = (technicianId, columnId) => `${technicianId || "unknown"}__${columnId || "general"}`;
const ratePayTypeId = (rate) => rate.payTypeId || rate.payWorkTypeId || rate.workTypeId || "";
const defaultRateTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "America/Los_Angeles";
const makeRateDateFormatter = (timeZone) => {
  const options = { year: "numeric", month: "2-digit", day: "2-digit" };
  try {
    return new Intl.DateTimeFormat("en-US", { ...options, timeZone: timeZone || defaultRateTimeZone() });
  } catch {
    return new Intl.DateTimeFormat("en-US", options);
  }
};
const rateDateKey = (formatter, date) => {
  if (!date || !Number.isFinite(date.getTime())) return "";
  const parts = Object.fromEntries(formatter.formatToParts(date).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
};

const effectiveRateStatus = (rate, now) => {
  const status = String(rate.status || "active").toLowerCase();
  if (["draft", "archived", "inactive", "deleted"].includes(status)) return status;
  if (rate.active === false || rate.isActive === false) return "inactive";
  const start = dateFromValue(rate.effectiveStartDate);
  const end = dateFromValue(rate.effectiveEndDate);
  if ((end && (end < now || (start && end < start))) || (status === "expired" && !end)) return "expired";
  return start && start > now ? "scheduled" : "active";
};

const rateStartMillis = (rate) => dateFromValue(rate.effectiveStartDate)?.getTime() || 0;

const displayWorkTitle = (item) => {
  if (item?.statementLineDescription) return item.statementLineDescription;
  if (item?.payrollSource === "locationPremium") return item.displayTitle || "Location premium";
  if (item?.source === "workOfferIncentive") {
    return item.displayTitle || "Work Offer Incentive";
  }

  return item.taskName ||
    item.workTypeName ||
    item.serviceStopTypeName ||
    item.displayTitle ||
    "Payroll Line";
};

const rateTypeLabel = (item) => {
  const isMissingRate =
    item?.calculationStatus === "needsReview" &&
    !item?.rateId &&
    !item?.technicianRateId &&
    Number(item?.rateAmountCents || 0) === 0;

  return isMissingRate ? "Missing Rate" : statusLabel(item?.rateType);
};

const isLineItemPaid = (item) => Boolean(item?.paidAt) || item?.calculationStatus === "paid";
const isEmployeeClockEarning = item => item?.employeePayBasis === "hourly" && item?.payrollSource === "workLogs";

const isLineItemApproved = (item) =>
  Boolean(item?.approvedAt) || item?.calculationStatus === "approved" || isLineItemPaid(item);

const isLineItemVoided = (item) => Boolean(item?.voidedAt) || item?.calculationStatus === "voided";

const isStatementPaid = (statement) => Boolean(statement?.paidAt) || statement?.status === "paid";

const isStatementVoided = (statement) => Boolean(statement?.voidedAt) || statement?.status === "voided";

const canReviseStatement = (statement) => ["draft", "readyForReview", "approved"].includes(statement.status || "draft") &&
  !isStatementPaid(statement) && !isStatementVoided(statement) && !statement.exportedAt;

const isEmptyRevisedStatement = (statement) => statement.lineItemsRevision > 0 && !statement.lineItemIds?.length;

const isStatementApproved = (statement) =>
  Boolean(statement?.approvedAt) || statement?.status === "approved" || isStatementPaid(statement);

const normalizedStatementStatus = (statement = {}) => {
  if (isStatementVoided(statement)) return "voided";
  if (isStatementPaid(statement)) return "paid";
  if (["readyForReview", "exported"].includes(statement.status)) return statement.status;
  if (isStatementApproved(statement)) return "approved";
  return statement.status || "draft";
};

const statementLinkedLineCount = (statement = {}, lineItems = []) => {
  const lineIds = new Set(Array.isArray(statement.lineItemIds) ? statement.lineItemIds.filter(Boolean) : []);
  if (!statement.id) return lineIds.size;

  lineItems
    .filter((item) => item.payStatementId === statement.id)
    .forEach((item) => lineIds.add(item.id));

  return lineIds.size;
};

const statementMatchesSearch = (statement = {}, search = "") => {
  const queryValue = search.trim().toLowerCase();
  if (!queryValue) return true;

  return [
    statement.statementReference,
    statement.statementNumber,
    statement.technicianName,
    statement.workerType,
    statusLabel(normalizedStatementStatus(statement)),
    statement.paymentReference,
    statement.externalReferenceId,
    statement.paidNotes,
    statement.notes,
    shortDate(statement.startDate),
    shortDate(statement.endDate),
    statement.id,
  ]
    .filter(Boolean)
    .some((value) => String(value).toLowerCase().includes(queryValue));
};

const statementStatusRank = {
  draft: 1,
  readyForReview: 2,
  approved: 3,
  exported: 4,
  paid: 5,
  voided: 6,
};

const statementSortValue = (statement = {}, key = "startDate", lineItems = []) => {
  switch (key) {
    case "statementReference":
      return String(statement.statementReference || statement.statementNumber || statement.id || "").toLowerCase();
    case "technicianName":
      return String(statement.technicianName || "").toLowerCase();
    case "status":
      return statementStatusRank[normalizedStatementStatus(statement)] || 99;
    case "lineItems":
      return statementLinkedLineCount(statement, lineItems);
    case "totalCents":
      return Number(statement.totalCents ?? statement.subtotalCents ?? 0);
    case "endDate":
      return dateFromValue(statement.endDate)?.getTime() || 0;
    case "createdAt":
      return dateFromValue(statement.createdAt)?.getTime() || 0;
    case "paidAt":
      return dateFromValue(statement.paidAt)?.getTime() || 0;
    case "startDate":
    default:
      return dateFromValue(statement.startDate)?.getTime() || 0;
  }
};

const compareStatementSortValues = (left, right) => {
  if (typeof left === "number" || typeof right === "number") {
    return Number(left || 0) - Number(right || 0);
  }

  return String(left || "").localeCompare(String(right || ""));
};

const compareStatements = (left = {}, right = {}, sort = defaultStatementSort, lineItems = []) => {
  const direction = sort.direction === "asc" ? 1 : -1;
  const leftValue = statementSortValue(left, sort.key, lineItems);
  const rightValue = statementSortValue(right, sort.key, lineItems);
  const primaryCompare = sort.key === "statementReference"
    ? statementReferenceCollator.compare(leftValue, rightValue)
    : compareStatementSortValues(leftValue, rightValue);

  if (primaryCompare !== 0) return primaryCompare * direction;

  const startDateCompare =
    (dateFromValue(right.startDate)?.getTime() || 0) -
    (dateFromValue(left.startDate)?.getTime() || 0);
  if (startDateCompare !== 0) return startDateCompare;

  return String(left.statementReference || left.id || "").localeCompare(String(right.statementReference || right.id || ""));
};

const defaultStatementSortDirectionForKey = (key) =>
  ["startDate", "endDate", "lineItems", "totalCents", "createdAt", "paidAt"].includes(key) ? "desc" : "asc";

const isActiveCompanyServiceStopType = (type = {}) =>
  type?.isActive !== false &&
  !["archived", "deleted", "inactive"].includes(String(type?.status || "").trim().toLowerCase());

const isActiveCompanyWorkType = (type = {}) =>
  type?.isActive !== false &&
  type?.active !== false &&
  !["archived", "deleted", "inactive"].includes(String(type?.status || "").trim().toLowerCase());

const isFinishedStatus = (status) => {
  const normalized = String(status || "").trim().toLowerCase();
  return ["finished", "completed", "done", "complete"].includes(normalized);
};

const isServiceStopFinished = (stop) =>
  isFinishedStatus(stop?.operationStatus) ||
  Boolean(dateFromValue(stop?.endTime) || dateFromValue(stop?.finishedAt) || dateFromValue(stop?.completedAt));

const serviceStopStreetAddress = (stop = {}) =>
  stop?.address?.streetAddress ||
  stop?.address?.address01 ||
  stop?.serviceLocationAddress ||
  (typeof stop?.address === "string" ? stop.address : "") ||
  "";




const PayrollActionButton = ({ disabledReason = "", className = "", ...props }) => {
  const reasonId = useId();
  const disabled = Boolean(disabledReason);

  // Disabled buttons do not reliably receive hover events. The wrapper owns
  // the browser tooltip and is keyboard-focusable so the reason is accessible.
  return (
    <span className={`inline-flex${disabled ? " cursor-not-allowed" : ""}`} title={disabledReason || undefined}
      tabIndex={disabled ? 0 : undefined} aria-describedby={disabled ? reasonId : undefined}>
      <button {...props} disabled={disabled} aria-describedby={disabled ? reasonId : undefined}
        className={`${className} w-full${disabled ? " pointer-events-none" : ""}`} />
      {disabled ? <span id={reasonId} className="sr-only">{disabledReason}</span> : null}
    </span>
  );
};

const payrollLineNeedsReview = item => item.calculationStatus === "needsReview" &&
  !isLineItemVoided(item) && !isLineItemApproved(item) && !item.payStatementId && !item.exportBatchId;

const payrollLineReviewReason = item => item.calculationNotes || item.notes;
const payrollLineStatus = item => isLineItemVoided(item) ? "voided" : isLineItemPaid(item) ? "paid" : item.calculationStatus;
const payrollDetailButton = (tone = "slate") => workspaceButtonClass({
  tone, className: "justify-center disabled:cursor-not-allowed disabled:opacity-50",
});
const editablePayrollLinePay = item => ["pending", "calculated", "needsReview", "approved"].includes(item.calculationStatus) &&
  !isLineItemPaid(item) && !isLineItemVoided(item) && !item.payStatementId && !item.exportBatchId && !item.statementLineChangedAt &&
  !isTaskPayLine(item) && (!item.payrollSource || ["manualAdjustment", "serviceStop"].includes(item.payrollSource)) &&
  (item.serviceStopId
    ? ["manualAdjustment", "serviceStop"].includes(item.source) && !item.workOfferId &&
      (!item.payrollComponentId || item.payrollComponentId === `stop:${item.serviceStopId}:base`)
    : item.source === "manualAdjustment" && !item.shiftId && !item.activeRouteId && !item.workOfferId);

const PayrollDetailSection = ({ title, details }) => {
  const headingId = useId();
  const rows = details.filter(([, value]) => value != null && value !== "");
  if (!rows.length) return null;

  return (
    <section aria-labelledby={headingId} className="rounded-lg border border-slate-200 bg-white">
      <h3 id={headingId} className="px-4 pb-2 pt-3 text-base font-bold text-slate-900">{title}</h3>
      <dl className="divide-y divide-slate-200 px-4">
        {rows.map(([label, value]) => (
          <div key={label} className="flex flex-col gap-x-4 gap-y-1 py-2.5 sm:flex-row">
            <dt className="text-sm font-medium text-slate-600 sm:w-36 sm:shrink-0">{label}</dt>
            <dd className="min-w-0 whitespace-pre-line break-words text-sm text-slate-900">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
};

function PayrollLinePayForm({ companyId, item, saving, onCancel, onSave }) {
  const amountHintId = useId();
  const originalPayType = item.payTypeId || item.workTypeId || "";
  const originalAmount = item.payrollMode === "custom" || !item.serviceStopId || item.source === "manualAdjustment"
    ? (Number(item.totalAmountCents || 0) / 100).toFixed(2) : "";
  const [payType, setPayType] = useState(originalPayType);
  const [amount, setAmount] = useState(originalAmount);
  const [catalog, setCatalog] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    getDocs(collection(db, "companies", companyId, "companyPayTypes")).then(snapshot => {
      if (active) setCatalog(snapshot.docs.map(row => ({ ...row.data(), id: row.id }))
        .filter(type => type.isActive !== false && type.active !== false && type.archived !== true)
        .sort((left, right) => (left.name || left.label || left.id).localeCompare(right.name || right.label || right.id)));
    }).catch(() => { if (active) setCatalog([]); });
    return () => { active = false; };
  }, [companyId]);

  const enteredAmount = amount.trim();
  const amountChanged = enteredAmount !== originalAmount;
  const payTypeChanged = payType !== originalPayType;
  const submit = async event => {
    event.preventDefault();
    if (saving || (!payTypeChanged && !amountChanged)) return;
    const match = enteredAmount.match(/^(\d*)(?:\.(\d{1,2}))?$/);
    const cents = match && (match[1] || match[2]) ? Number(match[1]) * 100 + Number((match[2] || "").padEnd(2, "0")) : null;
    if ((enteredAmount || !item.serviceStopId) && !Number.isSafeInteger(cents)) {
      setError("Enter a non-negative dollar amount with up to two decimal places.");
      return;
    }
    setError("");
    try {
      await onSave({ ...(payTypeChanged ? { payTypeId: payType } : {}), ...(amountChanged ? { amountCents: cents } : {}) });
    } catch (err) {
      setError(userFacingErrorMessage(err, err.message || "Could not update line pay."));
    }
  };

  return (
    <form onSubmit={submit} aria-label="Edit pay" className="space-y-3 rounded-lg border border-slate-200 bg-white p-4">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_10rem]">
        <label className="block text-sm font-semibold text-slate-700">
          Pay type
          <select value={payType} onChange={event => setPayType(event.target.value)} disabled={Boolean(saving) || !catalog?.length}
            className="theme-field mt-1 block w-full rounded-md border px-3 py-2 text-sm">
            <option value="" disabled>{catalog ? "Select a pay type" : "Loading pay types…"}</option>
            {originalPayType && !catalog?.some(type => type.id === originalPayType) && (
              <option value={originalPayType}>{item.payTypeName || item.workTypeName || "Current pay type"}</option>
            )}
            {catalog?.map(type => <option key={type.id} value={type.id}>{type.name || type.label || type.id}</option>)}
          </select>
        </label>
        <label className="block text-sm font-semibold text-slate-700">
          Amount (USD)
          <input inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} disabled={Boolean(saving)}
            aria-describedby={amountHintId} placeholder={item.serviceStopId ? "Automatic" : undefined}
            className="theme-field mt-1 block w-full rounded-md border px-3 py-2 text-sm" />
        </label>
      </div>
      <p id={amountHintId} className="text-sm text-slate-600">
        {item.serviceStopId ? "Enter a fixed amount for this stop, or leave it blank to use automatic pay." : "Enter the total amount for this line."}
        {isLineItemApproved(item) && " Saving sends this line back for approval."}
      </p>
      {catalog?.length === 0 && <p className="text-sm text-slate-600">No active pay types are available to select.</p>}
      {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={Boolean(saving) || (!payTypeChanged && !amountChanged)} className={payrollDetailButton("blue")}>
          {saving === "save-line-pay" ? "Saving…" : "Save pay"}
        </button>
        <button type="button" onClick={onCancel} disabled={Boolean(saving)} className={payrollDetailButton()}>Cancel</button>
      </div>
    </form>
  );
}

const PayrollLineDetailDialog = ({
  companyId, item, canManage, saving, onClose, onSavePay, onSaveNote, onRefresh, onClear, onApprove, onMarkPaid,
  approvalDisabledReason, paymentDisabledReason,
}) => {
  const [note, setNote] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [editingPay, setEditingPay] = useState(false);
  const closeButton = useRef(null);
  const status = payrollLineStatus(item);
  const needsReview = status === "needsReview";
  const canReview = canManage && payrollLineNeedsReview(item);
  const canClear = canManage && canClearZeroTask(item);
  const canEditPay = canManage && editablePayrollLinePay(item);
  const isLocked = Boolean(item.payStatementId || item.exportBatchId);
  const canRecalculate = canReview && Boolean(item.serviceStopId);
  const calculationNote = payrollLineReviewReason(item);
  const workLink = item.serviceStopId
    ? { label: "Open service stop", to: `/company/serviceStops/detail/${encodeURIComponent(item.serviceStopId)}` }
    : item.jobId ? { label: "Open job", to: `/company/jobs/detail/${encodeURIComponent(item.jobId)}/actual` } : null;
  const technician = displayReferenceValue(item.technicianName || (item.technicianId ? "Assigned technician" : "Technician unassigned"), "Assigned technician");
  const rateLabel = rateTypeLabel(item);
  const hasRate = rateLabel !== "Missing Rate";
  const rateAmount = hasRate && item.rateAmountCents != null && Number.isFinite(Number(item.rateAmountCents))
    ? item.rateType === "percentage" ? `${Number(item.rateAmountCents) / 100}%` : moneyFromCents(item.rateAmountCents)
    : null;

  const submitNote = async event => {
    event.preventDefault();
    if (!canReview || saving || !note.trim()) return;
    setError("");
    setMessage("");
    try {
      await onSaveNote(note.trim());
      setNote("");
      setMessage("Review note saved.");
    } catch (err) {
      setError(userFacingErrorMessage(err, err.message || "Could not save the review note."));
    }
  };

  const runReviewAction = async action => {
    setError("");
    setMessage("");
    try {
      setMessage(await action());
      setConfirmClear(false);
    } catch (err) {
      setError(userFacingErrorMessage(err, err.message || "Could not update the payroll line."));
    }
  };

  return (
    <Dialog open onClose={saving ? () => {} : onClose} initialFocus={closeButton} className="relative z-50">
      <div aria-hidden="true" className="fixed inset-0 bg-slate-950/60" />
      <div className="fixed inset-0 flex items-center justify-center p-3 sm:p-6">
        <DialogPanel className="company-theme flex max-h-[calc(100dvh-1.5rem)] w-full max-w-3xl flex-col overflow-hidden rounded-lg border border-slate-200 bg-white shadow-xl sm:max-h-[calc(100dvh-3rem)]">
          <header className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-200 px-4 py-3 sm:px-6">
            <div className="min-w-0">
              <DialogTitle className="text-xl font-bold text-slate-900">Payroll Line Detail</DialogTitle>
              <Description className="mt-1 break-words text-sm text-slate-600">{displayWorkTitle(item)}</Description>
            </div>
            <button ref={closeButton} type="button" onClick={onClose} disabled={Boolean(saving)} className={payrollDetailButton()}>Close</button>
          </header>

          <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain bg-slate-50 p-4 [scrollbar-color:var(--color-border-strong)_transparent] [scrollbar-width:thin] sm:px-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0">
                <StatusPill status={status} />
                <p className="mt-2 break-words font-bold text-slate-900">{technician}</p>
                {item.completedDate && <p className="mt-0.5 text-sm text-slate-600">{readableDateTime(item.completedDate)}</p>}
              </div>
              <div>
                <p className="text-sm font-medium text-slate-600">{needsReview ? "Recorded amount" : "Total pay"}</p>
                <p className="text-2xl font-bold tabular-nums text-slate-900">{moneyFromCents(item.totalAmountCents)}</p>
              </div>
            </div>

            {needsReview && (
              <section aria-label="Payroll review" className="space-y-3 rounded-lg border border-[var(--workspace-amber-border)] bg-white p-4">
                <div className="flex items-start gap-2">
                  <IoWarningOutline aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[var(--workspace-amber-text)]" />
                  <div className="min-w-0">
                    <h3 className="font-bold text-slate-900">Why this line needs review</h3>
                    <p className="mt-1 whitespace-pre-line break-words text-sm text-slate-700">{calculationNote || "Check the work record and payroll setup for missing information."}</p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {workLink && <Link to={workLink.to} className={payrollDetailButton("blue")}>{workLink.label}</Link>}
                  <Link to="/company/settings/payroll-setup?tab=rates" className={payrollDetailButton("blue")}>Open payroll setup</Link>
                  <button type="button" disabled={Boolean(saving)} className={payrollDetailButton()}
                    onClick={() => runReviewAction(() => onRefresh(canRecalculate))}>
                    {saving === "refresh-line-detail" ? "Checking payroll…" : canRecalculate ? "Recalculate stop pay" : "Refresh line"}
                  </button>
                </div>
                {canReview && (
                  <form onSubmit={submitNote} className="border-t border-slate-200 pt-3">
                    <label className="block text-sm font-semibold text-slate-800">
                      Add a review note
                      <textarea className="theme-field mt-1 block w-full rounded-md border px-3 py-2 text-sm"
                        rows={2} maxLength={1000} value={note} onChange={event => setNote(event.target.value)}
                        disabled={Boolean(saving)} />
                    </label>
                    <button type="submit" disabled={Boolean(saving) || !note.trim()} className={`${payrollDetailButton("blue")} mt-2`}>
                      {saving === "save-line-review-note" ? "Saving…" : "Save review note"}
                    </button>
                  </form>
                )}
              </section>
            )}

            {error && <p role="alert" className="break-words rounded-lg border border-rose-200 bg-white p-3 text-sm text-rose-700">{error}</p>}
            {message && <p role="status" className="break-words rounded-lg border border-slate-200 bg-white p-3 text-sm text-slate-700">{message}</p>}

            {canEditPay && (editingPay ? (
              <PayrollLinePayForm companyId={companyId} item={item} saving={saving} onCancel={() => setEditingPay(false)}
                onSave={async changes => {
                  await onSavePay(changes);
                  setEditingPay(false);
                }} />
            ) : <button type="button" onClick={() => setEditingPay(true)} disabled={Boolean(saving)} className={payrollDetailButton("blue")}>Edit pay</button>)}
            <PayrollDetailSection title="Pay breakdown" details={[
              ["Pay type", item.payTypeName || item.workTypeName],
              ["Pay basis", item.payBasis && statusLabel(item.payBasis)],
              ["Rate", item.rateType || !hasRate ? rateLabel : ""],
              ["Rate amount", rateAmount],
              ["Quantity", item.quantity != null && Number.isFinite(Number(item.quantity)) ? `${Number(item.quantity)} ${item.quantityUnit === "bodyOfWater" ? "bodies of water" : item.quantityUnit === "serviceLocation" ? "locations" : item.quantityUnit || ""}`.trim() : null],
            ]} />
            <PayrollDetailSection title="Work details" details={[
              ["Customer", item.customerName],
              ["Location", item.serviceLocationAddress],
              ["Worker type", item.workerType && statusLabel(item.workerType)],
              ["Source", (item.payrollSource || item.source) && statusLabel(item.payrollSource || item.source)],
              ["Service stop", item.serviceStopInternalId && displayReferenceValue(item.serviceStopInternalId, "Service stop")],
              ["Job", item.jobInternalId && displayReferenceValue(item.jobInternalId, "Job")],
            ]} />
            <PayrollDetailSection title="Notes and payment" details={[
              ["Calculation note", !needsReview && calculationNote ? calculationNote : null],
              ["Review notes", item.adminReviewNotes],
              ["Void reason", item.voidReason && statusLabel(item.voidReason)],
              ["Approved", item.approvedAt && readableDateTime(item.approvedAt)],
              ["Paid", item.paidAt && readableDateTime(item.paidAt)],
              ["Pay statement", item.payStatementReference
                ? displayReferenceValue(item.payStatementReference, "Linked to a pay statement")
                : item.payStatementId ? "Linked to a pay statement" : ""],
              ["Payment reference", (item.paymentReference || item.externalReferenceId) && displayReferenceValue(item.paymentReference || item.externalReferenceId, "Payment recorded")],
              ["Payment notes", item.paidNotes],
            ]} />
            {isLocked && <p className="text-sm text-slate-600">This line is part of a pay statement or payroll export.</p>}
          </div>

          {canManage && !editingPay && (canClear || !needsReview && (!approvalDisabledReason || !paymentDisabledReason) && !isLocked) && (
            <footer className="shrink-0 border-t border-slate-200 px-4 py-3 sm:px-6">
              {confirmClear && canClear ? (
                <div className="space-y-2">
                  <p className="text-sm text-slate-700">Clear this task only if no additional pay is owed.</p>
                  <div className="flex flex-wrap justify-end gap-2">
                    <button type="button" disabled={Boolean(saving)} onClick={() => setConfirmClear(false)} className={payrollDetailButton()}>Cancel</button>
                    <button type="button" disabled={Boolean(saving)} onClick={() => runReviewAction(onClear)} className={payrollDetailButton("amber")}>Confirm clear $0</button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap justify-end gap-2">
                  {canClear ? (
                    <button type="button" disabled={Boolean(saving)} onClick={() => setConfirmClear(true)} className={payrollDetailButton("amber")}>Clear $0</button>
                  ) : (
                    <>
                      {!approvalDisabledReason && <button type="button" onClick={onApprove} className={payrollDetailButton("blue")}>Approve</button>}
                      {!paymentDisabledReason && <button type="button" onClick={onMarkPaid} className={payrollDetailButton("emerald")}>Mark Paid</button>}
                    </>
                  )}
                </div>
              )}
            </footer>
          )}
        </DialogPanel>
      </div>
    </Dialog>
  );
};

const PayrollProgressDialog = ({ progress }) => {
  const panelRef = useRef(null);

  return (
    <Dialog open={Boolean(progress)} onClose={() => {}} initialFocus={panelRef} className="relative z-[1100]">
      <div className="fixed inset-0 bg-slate-950/60" aria-hidden="true" />
      <div className="fixed inset-0 flex items-center justify-center p-4">
        <DialogPanel ref={panelRef} tabIndex={-1} aria-busy="true"
          className="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-6 text-center text-slate-900 shadow-2xl focus:outline-none">
          <span aria-hidden="true" className="mx-auto mb-4 block h-10 w-10 animate-spin rounded-full border-4 border-blue-100 border-t-blue-600 motion-reduce:animate-none" />
          <DialogTitle className="text-lg font-bold">{progress?.title}</DialogTitle>
          <Description role="status" aria-live="polite" className="mt-2 text-sm text-slate-600">{progress?.description}</Description>
        </DialogPanel>
      </div>
    </Dialog>
  );
};

const Payroll = ({ mode = "payroll" }) => {
  const isSetupMode = mode === "setup";
  const { recentlySelectedCompany, recentlySelectedCompanyName, setPayrollEnabled, user, companyOwnerId, companyUserAccess,
    featureFlagsLoaded, isFeatureEnabled } = useContext(Context);
  const { can, permissionsReady } = useCompanyPermissions();
  const notifyPayroll = usePayrollNotifications(recentlySelectedCompany);
  const location = useLocation();
  const navigate = useNavigate();
  const [startDate, setStartDate] = useState(() => {
    return currentWeekDateRange().startDate;
  });
  const [endDate, setEndDate] = useState(() => currentWeekDateRange().endDate);
  const [historyDates, setHistoryDates] = useState(() => {
    const today = new Date();
    const year = today.getFullYear();
    const month = today.getMonth();
    return { startDate: isoDate(new Date(year, month, 1)), endDate: isoDate(new Date(year, month + 1, 0)) };
  });
  const [lineItems, setLineItems] = useState([]);
  const [lineItemPage, setLineItemPage] = useState(0);
  const [lineItemHasNextPage, setLineItemHasNextPage] = useState(false);
  const [lineItemTotalCount, setLineItemTotalCount] = useState(null);
  const [lineItemCountError, setLineItemCountError] = useState(false);
  const [lineItemCountVersion, setLineItemCountVersion] = useState(0);
  const [lineItemFilters, setLineItemFilters] = useState(defaultLineItemFilters);
  const lineItemPageCursorsRef = useRef([]);
  const [statements, setStatements] = useState([]);
  const [statementPreview, setStatementPreview] = useState(null);
  const [previewTechnicianId, setPreviewTechnicianId] = useState("");
  const [statementGenerationInfo, setStatementGenerationInfo] = useState({});
  const [previewProgress, setPreviewProgress] = useState(0);
  const statementActionRef = useRef(false);
  const payrollCatalogCache = useRef(new Map());
  const appliedCatalogKey = useRef(null);
  const [statementFilters, setStatementFilters] = useState(defaultStatementFilters);
  const statementListHeadingId = useId();
  const [settingsForm, setSettingsForm] = useState(() => defaultPaySettings(""));
  const [companyStopPayBuckets, setCompanyStopPayBuckets] = useState([]);
  const [companyServiceStopTypes, setCompanyServiceStopTypes] = useState([]);
  const [companyWorkTypes, setCompanyWorkTypes] = useState([]);
  const [workTypeMappings, setWorkTypeMappings] = useState([]);
  const [companyUsers, setCompanyUsers] = useState([]);
  const [technicianRates, setTechnicianRates] = useState([]);
  const [companyRateTimeZone, setCompanyRateTimeZone] = useState("");
  const [quickAddPayTypeCompany, setQuickAddPayTypeCompany] = useState("");
  const rateDateFormatter = useMemo(() => makeRateDateFormatter(companyRateTimeZone), [companyRateTimeZone]);
  const [advancedRatesOpen, setAdvancedRatesOpen] = useState(false);
  const [rateFeedback, setRateFeedback] = useState(null);
  const advancedRateAmountRef = useRef(null);
  const rateCompanyRef = useRef(recentlySelectedCompany);
  rateCompanyRef.current = recentlySelectedCompany;
  const [rateForm, setRateForm] = useState(emptyRateForm);
  const [workTypeForm, setWorkTypeForm] = useState(emptyWorkTypeForm);
  const [serviceStopTypeForm, setServiceStopTypeForm] = useState(emptyServiceStopTypeForm);
  const [editingWorkTypeId, setEditingWorkTypeId] = useState("");
  const [editingServiceStopTypeId, setEditingServiceStopTypeId] = useState("");
  const [editingRateId, setEditingRateId] = useState("");
  const [activeTab, setActiveTab] = useState(() => {
    const requestedTab = new URLSearchParams(location.search).get("tab");
    const setupTabs = ["overview", "stopPay", "rates", "settings"];
    return isSetupMode
      ? setupTabs.includes(requestedTab) ? requestedTab : "overview"
      : PAYROLL_TABS.includes(requestedTab) ? requestedTab : "statements";
  });
  const isStatementHistory = !isSetupMode && activeTab === "statementHistory";
  const initialStatementSort = isStatementHistory ? defaultStatementHistorySort : defaultStatementSort;
  const [statementSort, setStatementSort] = useState(initialStatementSort);
  const historyStartDate = isStatementHistory ? historyDates.startDate : "";
  const historyEndDate = isStatementHistory ? historyDates.endDate : "";
  const historyRangeValid = Boolean(historyStartDate && historyEndDate && historyStartDate <= historyEndDate);
  const lineItemQueryStatus = !isSetupMode && activeTab === "lineItems" ? lineItemFilters.status : null;
  const lineItemStartDate = lineItemQueryStatus ? startDate : "";
  const lineItemEndDate = lineItemQueryStatus ? endDate : "";
  const lineItemTechnicianId = lineItemQueryStatus ? lineItemFilters.technicianId : "";
  const lineItemQueryPage = lineItemQueryStatus ? lineItemPage : 0;
  const generationTechnicianId = activeTab === "lineItems" ? lineItemFilters.technicianId : previewTechnicianId;
  const previewScopeKey = JSON.stringify([recentlySelectedCompany, startDate, endDate, generationTechnicianId]);
  const previewScopeRef = useRef(previewScopeKey);
  previewScopeRef.current = previewScopeKey;
  const activeStatementPreview = statementPreview?.scopeKey === previewScopeKey ? statementPreview : null;
  const statementCandidateGroups = activeStatementPreview?.groups || [];
  const [loading, setLoading] = useState(false);
  const [payrollReloadVersion, setPayrollReloadVersion] = useState(0);
  const reloadProcessedPayroll = useCallback(() => setPayrollReloadVersion(version => version + 1), []);
  const [error, setError] = useState("");
  const [savingAction, setSavingAction] = useState("");
  const [approvalProgress, setApprovalProgress] = useState(null);
  const payrollActionProgress = savingAction === "generate-statement-previews"
    ? { title: "Generating statement previews", description: `Checked ${previewProgress} approved pay item(s) across the selected date range. Please wait for all previews.` }
    : savingAction.startsWith("create-statement")
      ? { title: "Creating pay statements", description: "Please wait while the reviewed pay items are checked and saved to statements." }
      : savingAction === "clear-zero-tasks"
    ? { title: "Clearing $0 tasks", description: "Please wait while the $0 task pay lines are cleared." }
    : savingAction === "approve-all-lines" || savingAction.startsWith("approve-line-")
      ? { title: "Approving payroll", description: savingAction === "approve-all-lines" && approvalProgress
        ? approvalProgress.processedCount
          ? `Checked ${approvalProgress.processedCount} line(s). Approved ${approvalProgress.approvedCount}; cleared ${approvalProgress.clearedCount} $0 task(s). Please wait while the date range finishes.`
          : "Checking all payroll line items in the selected date range."
        : "Please wait while payroll approval finishes." }
      : null;
  const [paymentModal, setPaymentModal] = useState(null);
  const [paymentForm, setPaymentForm] = useState(emptyPaymentForm);
  const [detailLineItem, setDetailLineItem] = useState(null);
  const lineReviewActionRef = useRef(false);
  const [detailStatement, setDetailStatement] = useState(null);
  const statementWorkHistoryId = useId();
  const statementDetailLoadRef = useRef(0);
  const [showZeroAmountStatementLines, setShowZeroAmountStatementLines] = useState(false);
  const [stopPayModal, setStopPayModal] = useState(null);
  const [rateMatrixEditMode, setRateMatrixEditMode] = useState(false);
  const [rateMatrixDrafts, setRateMatrixDrafts] = useState({});
  const [rateMatrixFiltersOpen, setRateMatrixFiltersOpen] = useState(false);
  const [rateMatrixFullscreen, setRateMatrixFullscreen] = useState(false);
  const [hiddenRateMatrixBucketIds, setHiddenRateMatrixBucketIds] = useState([]);
  const [rateMatrixTechnicianFilterIds, setRateMatrixTechnicianFilterIds] = useState([]);
  const [rateMatrixWorkTypeFilterIds, setRateMatrixWorkTypeFilterIds] = useState([]);

  useEffect(() => {
    setAdvancedRatesOpen(false);
    setRateFeedback(null);
    setRateMatrixEditMode(false);
    setRateMatrixDrafts({});
  }, [recentlySelectedCompany]);

  useEffect(() => {
    if (activeTab !== "rates") setAdvancedRatesOpen(false);
  }, [activeTab]);

  useEffect(() => {
    let cancelled = false;
    setLineItemTotalCount(null);
    setLineItemCountError(false);
    if (!recentlySelectedCompany || !lineItemQueryStatus) return;
    const start = new Date(`${startDate}T00:00:00`);
    const end = new Date(`${endDate}T00:00:00`);
    end.setDate(end.getDate() + 1);
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || start >= end) return;
    const scopedQuery = query(collection(db, "companies", recentlySelectedCompany, "technicianPayLineItems"),
      ...lineItemScopeConstraints(start, end, lineItemFilters.technicianId, lineItemQueryStatus));
    getCountFromServer(scopedQuery).then(snapshot => {
      if (cancelled) return;
      const count = snapshot.data().count;
      setLineItemTotalCount(count);
      setLineItemPage(page => Math.min(page, Math.max(0, Math.ceil(count / LINE_ITEMS_PAGE_SIZE) - 1)));
    }).catch(err => {
      if (cancelled) return;
      console.error("Error counting payroll line items:", err);
      setLineItemCountError(true);
    });
    return () => { cancelled = true; };
  }, [recentlySelectedCompany, startDate, endDate, lineItemFilters.technicianId, lineItemQueryStatus, payrollReloadVersion, lineItemCountVersion]);

  useEffect(() => {
    let cancelled = false;
    setStatementPreview(null);
    setPreviewTechnicianId("");
    setStatementGenerationInfo({});
    payrollCatalogCache.current.clear();
    appliedCatalogKey.current = null;
    setQuickAddPayTypeCompany("");
    setDetailStatement(null);
    lineItemPageCursorsRef.current = [];
    setLineItemPage(0);
    if (recentlySelectedCompany && !isSetupMode) {
      getDoc(doc(db, "companies", recentlySelectedCompany, "settings", "payStatements"))
        .then(snapshot => { if (!cancelled) setStatementGenerationInfo(info => ({ ...(snapshot.exists() ? snapshot.data() : {}), ...info })); })
        .catch(err => { if (!cancelled) setStatementGenerationInfo({ loadError: true }); console.error("Error loading statement generation dates:", err); });
    }
    return () => { cancelled = true; };
  }, [recentlySelectedCompany, isSetupMode]);

  useEffect(() => {
    setDetailStatement(current => current?.type === "candidate" ? null : current);
  }, [previewScopeKey]);

  useEffect(() => {
    setDetailLineItem(null);
  }, [recentlySelectedCompany, activeTab]);

  useEffect(() => {
    setStatementFilters(defaultStatementFilters());
    setStatementSort(initialStatementSort);
    setDetailStatement(null);
  }, [recentlySelectedCompany, initialStatementSort]);

  useEffect(() => {
    setPaymentModal(null);
  }, [recentlySelectedCompany]);

  useEffect(() => {
    setActiveTab(() => {
      const setupTabs = ["overview", "stopPay", "rates", "settings"];
      const allowedTabs = isSetupMode ? setupTabs : PAYROLL_TABS;
      const requestedTab = new URLSearchParams(location.search).get("tab");
      if (allowedTabs.includes(requestedTab)) return requestedTab;
      return allowedTabs[0];
    });
  }, [isSetupMode, location.search]);

  const tabLocation = (nextTab) => {
    const defaultTab = isSetupMode ? "overview" : "statements";
    const nextSearchParams = new URLSearchParams(location.search);

    if (nextTab === defaultTab) {
      nextSearchParams.delete("tab");
    } else {
      nextSearchParams.set("tab", nextTab);
    }

    const nextSearch = nextSearchParams.toString();
    return `${location.pathname}${nextSearch ? `?${nextSearch}` : ""}`;
  };

  const handleTabChange = (nextTab) => {
    setActiveTab(nextTab);
    navigate(tabLocation(nextTab));
  };

  useEffect(() => {
    if (!recentlySelectedCompany) {
      setLineItems([]);
      setLineItemPage(0);
      setLineItemHasNextPage(false);
      setLineItemFilters(defaultLineItemFilters());
      lineItemPageCursorsRef.current = [];
      setStatements([]);
      setSettingsForm(defaultPaySettings(""));
      setCompanyStopPayBuckets([]);
      setCompanyServiceStopTypes([]);
      setCompanyWorkTypes([]);
      setWorkTypeMappings([]);
      setCompanyUsers([]);
      setTechnicianRates([]);
      setRateForm(emptyRateForm());
      setWorkTypeForm(emptyWorkTypeForm());
      setServiceStopTypeForm(emptyServiceStopTypeForm());
      setEditingWorkTypeId("");
      setEditingServiceStopTypeId("");
      setEditingRateId("");
      setDetailStatement(null);
      setShowZeroAmountStatementLines(false);
      setRateMatrixEditMode(false);
      setRateMatrixDrafts({});
      setRateMatrixFiltersOpen(false);
      setRateMatrixFullscreen(false);
      setHiddenRateMatrixBucketIds([]);
      setRateMatrixTechnicianFilterIds([]);
      setRateMatrixWorkTypeFilterIds([]);
      return;
    }

    let cancelled = false;
    const loadPayroll = async () => {
      setLoading(true);
      setError("");

      try {
        const settingsRef = doc(db, "companies", recentlySelectedCompany, "paySettings", "main");
        const companyWideSettingsRef = doc(db, "companies", recentlySelectedCompany, "settings", COMPANY_WIDE_SETTINGS_DOC_ID);
        const stopPayBucketsRef = collection(db, "companies", recentlySelectedCompany, "companyStopPayBuckets");
        const payTypesRef = collection(db, "companies", recentlySelectedCompany, "companyPayTypes");
        const companyUsersRef = collection(db, "companies", recentlySelectedCompany, "companyUsers");
        const technicianRatesRef = collection(db, "companies", recentlySelectedCompany, "technicianRates");

        const emptyCollection = { docs: [] };
        const emptyDocument = { exists: () => false };
        let lineItemsQuery;
        if (lineItemQueryStatus && lineItemStartDate && lineItemEndDate && lineItemStartDate <= lineItemEndDate) {
          const start = new Date(`${lineItemStartDate}T00:00:00`);
          const end = new Date(`${lineItemEndDate}T00:00:00`);
          end.setDate(end.getDate() + 1);
          const constraints = lineItemScopeConstraints(start, end, lineItemTechnicianId, lineItemQueryStatus);
          constraints.push(orderBy("completedDate", "desc"));
          const cursor = lineItemPageCursorsRef.current[lineItemQueryPage];
          if (cursor) constraints.push(startAfter(cursor));
          constraints.push(firestoreLimit(LINE_ITEMS_PAGE_SIZE + 1));
          lineItemsQuery = query(collection(db, "companies", recentlySelectedCompany, "technicianPayLineItems"), ...constraints);
        }

        let statementsQuery;
        const statementsRef = collection(db, "companies", recentlySelectedCompany, "technicianPayStatements");
        if (!isSetupMode && activeTab === "statements") {
          statementsQuery = query(statementsRef, where("status", "in", OUTSTANDING_STATEMENT_STATUSES));
        } else if (historyRangeValid) {
          const start = new Date(`${historyStartDate}T00:00:00`);
          const end = new Date(`${historyEndDate}T00:00:00`);
          end.setDate(end.getDate() + 1);
          statementsQuery = query(statementsRef, where("startDate", "<", end), where("endDate", ">=", start),
            orderBy("startDate", "asc"), orderBy("endDate", "asc"));
        }
        const catalogKey = `${recentlySelectedCompany}:${isSetupMode ? "setup" : activeTab === "requests" ? "requests" : "payroll"}`;
        if (!payrollCatalogCache.current.has(catalogKey)) {
          const catalogs = Promise.all([
            isSetupMode ? getDoc(settingsRef) : Promise.resolve(emptyDocument),
            isSetupMode ? getDoc(companyWideSettingsRef) : Promise.resolve(emptyDocument),
            isSetupMode ? getDocs(stopPayBucketsRef) : Promise.resolve(emptyCollection),
            isSetupMode || activeTab === "requests" ? getDocs(payTypesRef) : Promise.resolve(emptyCollection),
            getDocs(companyUsersRef),
            isSetupMode ? getDocs(technicianRatesRef) : Promise.resolve(emptyCollection),
            isSetupMode ? getDoc(doc(db, "companies", recentlySelectedCompany)) : Promise.resolve(emptyDocument),
          ]).catch(err => { payrollCatalogCache.current.delete(catalogKey); throw err; });
          payrollCatalogCache.current.set(catalogKey, catalogs);
        }
        const [
          lineItemsSnap,
          statementsSnap,
          [settingsSnap, companyWideSettingsSnap, stopPayBucketsSnap, payTypesSnap, companyUsersSnap, technicianRatesSnap, companySnap],
        ] = await Promise.all([
          lineItemsQuery ? getDocs(lineItemsQuery) : Promise.resolve(emptyCollection),
          statementsQuery ? getDocs(statementsQuery) : Promise.resolve(emptyCollection),
          payrollCatalogCache.current.get(catalogKey),
        ]);
        if (cancelled) return;

        const visibleLineItemDocs = lineItemsSnap.docs.slice(0, LINE_ITEMS_PAGE_SIZE);
        const hasNextLineItemPage = lineItemsSnap.docs.length > LINE_ITEMS_PAGE_SIZE;
        const nextLineItems = visibleLineItemDocs
          .map((docSnap) => {
            const data = { id: docSnap.id, ...docSnap.data() };
            return {
              ...data,
              workTypeId: data.workTypeId || data.payTypeId || "",
              workTypeName: data.workTypeName || data.payTypeName || "",
            };
          })
          .sort((a, b) => (dateFromValue(b.completedDate)?.getTime() || 0) - (dateFromValue(a.completedDate)?.getTime() || 0));

        setLineItemHasNextPage(hasNextLineItemPage);
        if (lineItemsQuery) {
          if (hasNextLineItemPage) {
            lineItemPageCursorsRef.current[lineItemQueryPage + 1] = visibleLineItemDocs[visibleLineItemDocs.length - 1];
          } else {
            lineItemPageCursorsRef.current = lineItemPageCursorsRef.current.slice(0, lineItemQueryPage + 1);
          }
        }

        setLineItems(nextLineItems);
        setStatements(statementsSnap.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() })));
        if (appliedCatalogKey.current !== catalogKey) {
          const savedPaySettings = settingsSnap.exists() ? settingsSnap.data() : {};
          const companyWideSettings = companyWideSettingsSnap.exists() ? companyWideSettingsSnap.data() : {};
          const nextPaySettings = normalizePaySettingsForIos(
            {
              ...savedPaySettings,
              payrollEnabled: companyWideSettingsSnap.exists()
                ? isPayrollEnabled(companyWideSettings)
                : savedPaySettings.payrollEnabled,
            },
            recentlySelectedCompany
          );
          setSettingsForm(nextPaySettings);
          const company = companySnap.exists() ? companySnap.data() : {};
          setCompanyRateTimeZone(company.timeZone || company.timezone || company.timeZoneId || "");
          setCompanyStopPayBuckets(
            stopPayBucketsSnap.docs
              .map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }))
              .sort((a, b) => Number(a.sortOrder || 0) - Number(b.sortOrder || 0) || String(a.label || a.name || "").localeCompare(String(b.label || b.name || "")))
          );
          const nextPayTypes = payTypesSnap.docs
            .map((docSnap) => {
              const data = { id: docSnap.id, ...docSnap.data() };
              return {
                ...data,
                imageName: data.imageName || data.iconName || "",
                iconName: data.iconName || data.imageName || "",
                stopPayBucketId: data.stopPayBucketId || data.bucketId || "",
                stopPayBucketLabel: data.stopPayBucketLabel || data.bucketLabel || "",
                defaultWorkTypeIds: [docSnap.id],
              };
            })
            .sort((a, b) => Number(a.sortOrder || 0) - Number(b.sortOrder || 0) || String(a.name || "").localeCompare(String(b.name || "")));
          setCompanyServiceStopTypes(nextPayTypes);
          setCompanyWorkTypes(nextPayTypes);
          setWorkTypeMappings([]);
          setCompanyUsers(
            sortCompanyUsersByName(
              companyUsersSnap.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }))
            )
          );
          setTechnicianRates(technicianRatesSnap.docs.map((row) => ({ ...row.data(), id: row.id })));
          appliedCatalogKey.current = catalogKey;
        }
      } catch (err) {
        if (cancelled) return;
        console.error("Error loading payroll:", err);
        setError(userFacingErrorMessage(err, "Could not load payroll data."));
        notifyPayroll("error", "Could not load payroll data. Please try again.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    loadPayroll();
    return () => { cancelled = true; };
  }, [recentlySelectedCompany, lineItemStartDate, lineItemEndDate, lineItemQueryPage, lineItemTechnicianId, lineItemQueryStatus,
    historyStartDate, historyEndDate, historyRangeValid, payrollReloadVersion, isSetupMode, activeTab, notifyPayroll]);

  const summary = useMemo(() => {
    const activeItems = lineItems.filter((item) => !isLineItemVoided(item));
    const totalCents = activeItems.reduce((total, item) => total + Number(item.totalAmountCents || 0), 0);
    const needsReview = activeItems.filter((item) => item.calculationStatus === "needsReview").length;
    const approved = activeItems.filter(isLineItemApproved).length;
    const paid = activeItems.filter(isLineItemPaid).length;
    const statementCandidateItems = activeItems.filter(
      (item) =>
        isLineItemApproved(item) &&
        !isEmployeeClockEarning(item) &&
        !isLineItemPaid(item) &&
        !item.payStatementId
    );
    const statementCandidateCents = statementCandidateItems.reduce((total, item) => total + Number(item.totalAmountCents || 0), 0);

    return { activeItems, totalCents, needsReview, approved, paid, statementCandidateItems, statementCandidateCents };
  }, [lineItems]);

  const currentUserId = user?.uid || user?.id || "";
  const payrollAdministrator = Boolean(currentUserId && companyOwnerId === currentUserId) ||
    ["owner", "admin", "manager"].includes(String(companyUserAccess?.roleName || "").trim().toLowerCase());
  // Match the clearance callable's existing owner/admin/manager or 424 policy.
  const canManagePayroll = permissionsReady && (payrollAdministrator || can("424"));
  const employeePayrollEnabled = featureFlagsLoaded ? isFeatureEnabled?.(EMPLOYEE_PAYROLL_FEATURE_FLAG_ID) === true : null;
  const showEmployeePayroll = canManagePayroll && employeePayrollEnabled === true;
  useEffect(() => {
    if (activeTab === "periods" && (employeePayrollEnabled === false || (permissionsReady && !canManagePayroll))) setActiveTab("statements");
  }, [activeTab, canManagePayroll, employeePayrollEnabled, permissionsReady]);
  const zeroTaskPermissionReason = !permissionsReady
    ? "Payroll permissions are still loading. Please wait."
    : !canManagePayroll ? "Your account cannot clear payroll tasks. Ask the company owner to enable Manage Payroll for your role." : "";
  const zeroTaskDisabledReason = savingAction ? "Wait for the current payroll action to finish." : zeroTaskPermissionReason;
  const approveAllDisabledReason = savingAction ? "Wait for the current payroll action to finish."
    : !permissionsReady ? "Payroll permissions are still loading. Please wait."
    : !canManagePayroll ? "You need Manage Payroll access to approve all payroll line items."
    : !startDate || !endDate || endDate < startDate ? "Choose a valid payroll date range first." : "";

  const visibleLineItems = useMemo(() => {
    const trimmedSearch = lineItemFilters.search.trim().toLowerCase();
    const statusScopedItems = lineItems.filter((item) => {
      if (lineItemFilters.status === "all") return true;
      if (lineItemFilters.status === "voided") return isLineItemVoided(item);
      if (lineItemFilters.status === "needsApproval") {
        return APPROVAL_PENDING_LINE_STATUSES.includes(item.calculationStatus) &&
          !isEmployeeClockEarning(item) && !isLineItemVoided(item) && !isLineItemApproved(item) && !item.payStatementId && !item.exportBatchId;
      }
      return !isLineItemVoided(item);
    });

    if (!trimmedSearch) return statusScopedItems;

    return statusScopedItems.filter((item) =>
      [
        item.technicianName,
        item.customerName,
        item.serviceLocationAddress,
        displayWorkTitle(item),
        item.paymentReference,
        item.serviceStopId,
        item.id,
      ]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(trimmedSearch))
    );
  }, [lineItems, lineItemFilters.search, lineItemFilters.status]);

  const clearableZeroTasks = visibleLineItems.filter(canClearZeroTask);

  const clearZeroTaskLines = async (items) => {
    const result = await technicianWorkflow("clearZeroDollarPayrollTasks", {
      companyId: recentlySelectedCompany, lineItemIds: items.map(item => item.id),
    });
    const updates = new Map((result.updates || []).map(({ voidedAtMillis, ...item }) => [item.id, { ...item, voidedAt: new Date(voidedAtMillis) }]));
    // Retried requests can return already-cleared IDs without a new audit timestamp.
    const clearedIds = new Set(result.clearedLineItemIds);
    const patch = item => clearedIds.has(item.id) ? { ...item, calculationStatus: "voided", ...updates.get(item.id) } : item;
    setLineItems(current => current.map(patch));
    setDetailLineItem(current => current ? patch(current) : current);
    setStatementPreview(null);
    refreshLineItemResults();
    return clearedIds.size;
  };

  const clearZeroTasks = async (items) => {
    if (!recentlySelectedCompany || !items.length) return;
    if (!canManagePayroll) return setActionFailure(zeroTaskPermissionReason);
    const confirmed = await appConfirm({
      title: "Clear $0 tasks",
      message: `Clear ${items.length} selected $0 task line(s) as no additional task pay? Any missing-setup items in this selection will also be cleared. The tasks and payroll audit history will remain stored.`,
      confirmText: "Clear $0 tasks",
    });
    if (!confirmed) return;
    setSavingAction("clear-zero-tasks");
    setActionNotice();
    try {
      const count = await clearZeroTaskLines(items);
      setActionNotice(`Cleared ${count} $0 task line(s). No payment is required.`);
    } catch (err) {
      setActionFailure(err.message || "Could not clear these tasks. Reload and review their current amounts.");
    } finally { setSavingAction(""); }
  };

  const resetLineItemPaging = () => {
    lineItemPageCursorsRef.current = [];
    setLineItemPage(0);
    setLineItemHasNextPage(false);
  };

  const updateLineItemFilter = (key, value) => {
    resetLineItemPaging();
    setLineItemFilters((filters) => ({
      ...filters,
      [key]: value,
    }));
  };

  const goToPreviousLineItemPage = () => {
    setLineItemPage((page) => Math.max(0, page - 1));
  };

  const goToNextLineItemPage = () => {
    if (!lineItemHasNextPage) return;
    setLineItemPage((page) => page + 1);
  };

  const lineItemsForStatement = (statement) => {
    const ids = new Set(Array.isArray(statement.lineItemIds) ? statement.lineItemIds : []);
    return lineItems.filter((item) => ids.has(item.id) || item.payStatementId === statement.id);
  };

  const statementsForTab = useMemo(() => statements.filter((statement) =>
    !isStatementVoided(statement) && isStatementPaid(statement) === isStatementHistory), [statements, isStatementHistory]);

  const visibleStatements = useMemo(() => {
    return statementsForTab
      .filter((statement) => isStatementHistory || statementFilters.status === "all" || normalizedStatementStatus(statement) === statementFilters.status)
      .filter((statement) => !statementFilters.technicianId || statement.technicianId === statementFilters.technicianId)
      .filter((statement) => statementMatchesSearch(statement, statementFilters.search))
      .sort((left, right) => compareStatements(left, right, statementSort, lineItems));
  }, [statementsForTab, isStatementHistory, statementFilters, statementSort, lineItems]);

  const activeStatementFilterCount = [
    statementFilters.technicianId,
    !isStatementHistory && statementFilters.status !== "all" ? statementFilters.status : "",
    statementFilters.search.trim(),
  ].filter(Boolean).length;

  const updateStatementFilter = (key, value) => {
    setStatementFilters((filters) => ({
      ...filters,
      [key]: value,
    }));
  };

  const clearStatementFilters = () => {
    setStatementFilters(defaultStatementFilters());
    setStatementSort(initialStatementSort);
  };

  const handleStatementSort = (key) => {
    setStatementSort((sort) => {
      if (sort.key === key) {
        return {
          key,
          direction: sort.direction === "asc" ? "desc" : "asc",
        };
      }

      return {
        key,
        direction: defaultStatementSortDirectionForKey(key),
      };
    });
  };

  const fetchLineItemsByIds = async (ids = []) => {
    if (!recentlySelectedCompany || ids.length === 0) return [];

    const cleanIds = [...new Set(ids.filter(Boolean))];
    const lineItemsRef = collection(db, "companies", recentlySelectedCompany, "technicianPayLineItems");
    const chunks = [];

    for (let index = 0; index < cleanIds.length; index += 10) {
      chunks.push(cleanIds.slice(index, index + 10));
    }

    const snapshots = await Promise.all(
      chunks.map((chunk) => getDocs(query(lineItemsRef, where(documentId(), "in", chunk))))
    );

    return snapshots
      .flatMap((snapshot) => snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() })))
      .sort((a, b) => (dateFromValue(a.completedDate)?.getTime() || 0) - (dateFromValue(b.completedDate)?.getTime() || 0));
  };

  const lineItemsForStatementDetail = (detail) => {
    if (!detail) return [];
    if (detail.type === "candidate") return detail.group?.lineItems || [];
    if (Array.isArray(detail.lineItems)) return detail.lineItems;
    return lineItemsForStatement(detail.statement || {});
  };

  const loadStatementCustomers = useCallback(() => {
    const cache = payrollCatalogCache.current;
    const key = `statement-customers:${recentlySelectedCompany}`;
    if (!cache.has(key)) {
      cache.set(key, technicianWorkflow("managePayrollStatement", { action: "listCustomers", companyId: recentlySelectedCompany })
        .then(({ customers }) => customers.sort((left, right) => left.name.localeCompare(right.name)))
        .catch(err => { cache.delete(key); throw err; }));
    }
    return cache.get(key);
  }, [recentlySelectedCompany]);

  const statementDetailSummary = (detail) => {
    if (!detail) return null;
    const lines = lineItemsForStatementDetail(detail);
    const source = detail.type === "candidate" ? detail.group : detail.statement;
    return {
      lines,
      title: detail.type === "candidate"
        ? `${source?.technicianName || "Technician"} Statement Preview`
        : source?.statementReference || source?.technicianName || "Pay Statement",
      technicianName: source?.technicianName || "Technician",
      workerType: source?.workerType || "notAssigned",
      startDate: detail.type === "candidate" ? source.scope.startDateMillis : source?.startDate,
      endDate: detail.type === "candidate" ? source.scope.endDateExclusiveMillis - 1 : source?.endDate,
      subtotalCents: detail.type === "candidate" ? source?.subtotalCents : source?.subtotalCents,
      adjustmentCents: detail.type === "candidate" ? 0 : source?.adjustmentCents,
      totalCents: detail.type === "candidate" ? source?.subtotalCents : source?.totalCents,
      status: detail.type === "candidate" ? "ready" : normalizedStatementStatus(source),
    };
  };

  const setActionNotice = (message = "") => {
    notifyPayroll("success", message);
  };

  const setActionFailure = (message) => {
    notifyPayroll("error", message);
  };

  const refreshLineItemResults = () => {
    if (lineItemQueryStatus === "needsApproval") reloadProcessedPayroll();
    else setLineItemCountVersion(version => version + 1);
  };

  const updateLocalLineItem = (id, payload) => {
    setStatementPreview(null);
    refreshLineItemResults();
    setLineItems((items) => items.map((item) => (item.id === id ? { ...item, ...payload } : item)));
    setDetailLineItem(current => current?.id === id ? { ...current, ...payload } : current);
  };

  const updatePayrollLine = (item, buildChanges) => {
    const lineRef = doc(db, "companies", recentlySelectedCompany, "technicianPayLineItems", item.id);
    return runTransaction(db, async transaction => {
      const current = (await transaction.get(lineRef)).data();
      if (!current || (current.companyId && current.companyId !== recentlySelectedCompany) ||
          (current.technicianId || "") !== (item.technicianId || "") ||
          Number(current.totalAmountCents || 0) !== Number(item.totalAmountCents || 0)) {
        throw new Error("This line changed while you were reviewing it. Refresh payroll and check the current technician and amount.");
      }
      const changes = buildChanges(current);
      transaction.update(lineRef, changes);
      return changes;
    });
  };

  const workerName = (technicianId) => {
    if (technicianId === BASE_TECHNICIAN_RATE_ID) return "Base Technician Defaults";
    const worker = companyUsers.find((item) => item.userId === technicianId || item.id === technicianId);
    return worker?.userName || worker?.name || worker?.displayName || "Technician";
  };

  const workTypeName = (workTypeId) => {
    const workType = companyWorkTypes.find((item) => item.id === workTypeId);
    return workType?.name || "General";
  };

  const serviceStopTypeWorkTypeNames = (type) => {
    const ids = Array.isArray(type.defaultWorkTypeIds) ? type.defaultWorkTypeIds : [];
    const activeNames = ids
      .map((id) => companyWorkTypes.find((item) => item.id === id))
      .filter(isActiveCompanyWorkType)
      .map((workType) => workType.name || "Pay type")
      .filter(Boolean);
    if (activeNames.length === 0) return "No default pay types";
    return activeNames.join(", ");
  };

  const activeCompanyServiceStopTypes = useMemo(
    () => companyServiceStopTypes.filter((type) => isActiveCompanyServiceStopType(type) && !isRideAlongPayType(type)),
    [companyServiceStopTypes]
  );
  const rideAlongPaySetupEnabled = featureFlagsLoaded && isFeatureEnabled?.(MANAGEMENT_ROUTES_FEATURE_FLAG_ID) === true;
  const activeCompanyWorkTypes = useMemo(
    () => companyWorkTypes.filter((type) => isActiveCompanyWorkType(type) && (rideAlongPaySetupEnabled || !isRideAlongPayType(type))),
    [companyWorkTypes, rideAlongPaySetupEnabled]
  );

  const stopPayCategories = useMemo(() => resolveStopPayCategories(companyStopPayBuckets), [companyStopPayBuckets]);

  const serviceStopTypesByStopPayCategory = useMemo(() => {
    const grouped = Object.fromEntries(stopPayCategories.map((category) => [category.id, []]));

    activeCompanyServiceStopTypes.forEach((type) => {
      const category = stopPayCategoryForServiceStopType(type, stopPayCategories);
      const categoryId = category?.id || "job";
      grouped[categoryId] = [...(grouped[categoryId] || []), type];
    });

    return grouped;
  }, [activeCompanyServiceStopTypes, stopPayCategories]);

  const workTypesByStopPayCategory = useMemo(() => {
    const grouped = Object.fromEntries(stopPayCategories.map((category) => [category.id, []]));

    activeCompanyWorkTypes.forEach((type) => {
      const category = stopPayCategoryForWorkType(type, stopPayCategories);
      const categoryId = category?.id || "job";
      grouped[categoryId] = [...(grouped[categoryId] || []), type];
    });

    return grouped;
  }, [activeCompanyWorkTypes, stopPayCategories]);

  const serviceStopTypeFormWorkTypeOptions = workTypesByStopPayCategory[serviceStopTypeForm.categoryId] || [];
  const rateMatrixRows = useMemo(
    () => [
      {
        id: BASE_TECHNICIAN_RATE_ID,
        userId: BASE_TECHNICIAN_RATE_ID,
        matrixTechnicianId: BASE_TECHNICIAN_RATE_ID,
        matrixName: "Base Technician Defaults",
        workerType: "Starting rates for new technicians",
        isRateTemplate: true,
      },
      ...companyUsers
        .map((worker) => ({
          ...worker,
          matrixTechnicianId: worker.userId || worker.id || worker.docId || "",
          matrixName: worker.userName || worker.name || worker.displayName || "Technician",
        }))
        .filter((worker) => worker.matrixTechnicianId)
        .sort((a, b) => String(a.matrixName || "").localeCompare(String(b.matrixName || ""))),
    ],
    [companyUsers]
  );
  const rateMatrixColumns = useMemo(
    () => [
      {
        id: "generalHourly",
        label: "General Hourly",
        helper: "Fallback hourly rate",
        bucketId: "generalHourly",
        bucketLabel: "General",
        bucketHelper: "Fallback rates",
        bucketSortOrder: -1,
        workTypeId: "",
        defaultPayBasis: "technicianHourly",
        defaultRateType: "hourly",
        isGeneralHourly: true,
      },
      ...activeCompanyWorkTypes
        .map((workType) => {
          const bucket = stopPayCategoryForWorkType(workType, stopPayCategories) || stopPayCategories[0] || {};
          return {
            id: workType.id,
            label: workType.name || "Pay Type",
            helper: statusLabel(workType.category || suggestedBasis(workType)),
            bucketId: bucket.id || "job",
            bucketLabel: bucket.label || "Job",
            bucketHelper: bucket.helper || "",
            bucketSortOrder: Number(bucket.sortOrder ?? 0),
            workTypeId: workType.id,
            defaultPayBasis: suggestedBasis(workType),
            defaultRateType: supportedRateType(workType.defaultRateType),
            isGeneralHourly: false,
          };
        })
        .sort((a, b) =>
          Number(a.bucketSortOrder || 0) - Number(b.bucketSortOrder || 0) ||
          String(a.bucketLabel || "").localeCompare(String(b.bucketLabel || "")) ||
          String(a.label || "").localeCompare(String(b.label || ""))
        ),
    ],
    [activeCompanyWorkTypes, stopPayCategories]
  );
  const filteredRateMatrixRows = useMemo(
    () =>
      rateMatrixTechnicianFilterIds.length === 0
        ? rateMatrixRows
        : rateMatrixRows.filter((worker) => rateMatrixTechnicianFilterIds.includes(worker.matrixTechnicianId)),
    [rateMatrixRows, rateMatrixTechnicianFilterIds]
  );
  const filteredRateMatrixColumns = useMemo(
    () =>
      rateMatrixWorkTypeFilterIds.length === 0
        ? rateMatrixColumns
        : rateMatrixColumns.filter((column) => rateMatrixWorkTypeFilterIds.includes(column.id)),
    [rateMatrixColumns, rateMatrixWorkTypeFilterIds]
  );
  const filteredRateMatrixColumnGroups = useMemo(() => {
    const groups = [];
    const groupsById = new Map();

    filteredRateMatrixColumns.forEach((column) => {
      const bucketId = column.bucketId || "uncategorized";
      const group = groupsById.get(bucketId) || {
        bucketId,
        bucketLabel: column.bucketLabel || "Bucket",
        bucketHelper: column.bucketHelper || "",
        bucketSortOrder: Number(column.bucketSortOrder || 0),
        columns: [],
      };

      group.columns.push(column);
      if (!groupsById.has(bucketId)) {
        groupsById.set(bucketId, group);
        groups.push(group);
      }
    });

    return groups;
  }, [filteredRateMatrixColumns]);
  const visibleRateMatrixColumnGroups = useMemo(
    () => filteredRateMatrixColumnGroups.filter((group) => !hiddenRateMatrixBucketIds.includes(group.bucketId)),
    [filteredRateMatrixColumnGroups, hiddenRateMatrixBucketIds]
  );
  const visibleRateMatrixColumnCount = visibleRateMatrixColumnGroups.reduce((total, group) => total + group.columns.length, 0);
  const hiddenCurrentRateMatrixBucketCount = filteredRateMatrixColumnGroups.filter((group) => hiddenRateMatrixBucketIds.includes(group.bucketId)).length;
  const activeRateMatrixFilterCount = rateMatrixTechnicianFilterIds.length + rateMatrixWorkTypeFilterIds.length;

  useEffect(() => {
    const availableTechnicianIds = new Set(rateMatrixRows.map((worker) => worker.matrixTechnicianId));
    const availableWorkTypeIds = new Set(rateMatrixColumns.map((column) => column.id));
    const availableBucketIds = new Set(rateMatrixColumns.map((column) => column.bucketId || "uncategorized"));
    setRateMatrixTechnicianFilterIds((ids) => ids.filter((id) => availableTechnicianIds.has(id)));
    setRateMatrixWorkTypeFilterIds((ids) => ids.filter((id) => availableWorkTypeIds.has(id)));
    setHiddenRateMatrixBucketIds((ids) => ids.filter((id) => availableBucketIds.has(id)));
  }, [rateMatrixRows, rateMatrixColumns]);

  useEffect(() => {
    if (!rateMatrixFullscreen) return undefined;
    const closeOnEscape = (event) => {
      if (event.key === "Escape") {
        setRateMatrixFullscreen(false);
      }
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [rateMatrixFullscreen]);

  const nextWorkTypeSortOrder = () => (companyWorkTypes.map((type) => Number(type.sortOrder || 0)).reduce((max, value) => Math.max(max, value), 0) || 0) + 10;
  const nextServiceStopTypeSortOrder = () => (activeCompanyServiceStopTypes.map((type) => Number(type.sortOrder || 0)).reduce((max, value) => Math.max(max, value), 0) || 0) + 10;

  const updateWorkTypeStopPayCategory = (categoryId) => {
    const category = stopPayCategories.find((item) => item.id === categoryId) || stopPayCategories[1];
    setWorkTypeForm((form) => ({
      ...form,
      stopPayCategoryId: category.id,
      category: category.defaultWorkCategory,
      defaultRateType: category.defaultRateType,
      iconName: form.iconName || category.defaultIconName,
    }));
  };

  const updateServiceStopTypeCategory = (categoryId) => {
    const category = stopPayCategories.find((item) => item.id === categoryId) || stopPayCategories[1];
    const allowedWorkTypeIds = new Set(
      activeCompanyWorkTypes
        .filter((type) => stopPayCategoryForWorkType(type, stopPayCategories)?.id === category.id)
        .map((type) => type.id)
    );
    setServiceStopTypeForm((form) => ({
      ...form,
      categoryId: category.id,
      imageName: form.imageName || category.defaultIconName,
      defaultWorkTypeIds: (form.defaultWorkTypeIds || []).filter((id) => allowedWorkTypeIds.has(id)),
    }));
  };

  const resetWorkTypeForm = () => {
    setEditingWorkTypeId("");
    setWorkTypeForm(emptyWorkTypeForm());
  };

  const resetServiceStopTypeForm = () => {
    setEditingServiceStopTypeId("");
    setServiceStopTypeForm(emptyServiceStopTypeForm());
  };

  const openCreateWorkTypeModal = () => {
    resetWorkTypeForm();
    setStopPayModal("workType");
  };

  const openCreateWorkTypeForCategory = (categoryId) => {
    const category = stopPayCategories.find((item) => item.id === categoryId) || stopPayCategories[1] || stopPayCategories[0];
    setEditingWorkTypeId("");
    setWorkTypeForm({
      ...emptyWorkTypeForm(),
      stopPayCategoryId: category.id,
      category: category.defaultWorkCategory,
      iconName: category.defaultIconName,
      defaultRateType: category.defaultRateType,
    });
    setStopPayModal("workType");
  };

  const openCreateServiceStopTypeModal = () => {
    resetServiceStopTypeForm();
    setStopPayModal("serviceStopType");
  };

  const closeStopPayModal = () => {
    setStopPayModal(null);
    resetWorkTypeForm();
    resetServiceStopTypeForm();
  };

  const editWorkType = (workType) => {
    const category = stopPayCategoryForWorkType(workType, stopPayCategories) || stopPayCategories[1];
    setEditingWorkTypeId(workType.id);
    setWorkTypeForm({
      name: workType.name || "",
      stopPayCategoryId: category.id,
      category: workType.category || category.defaultWorkCategory,
      iconName: workType.iconName || "",
      defaultRateType: supportedRateType(workType.defaultRateType || category.defaultRateType),
      defaultStackBehavior: workType.defaultStackBehavior || "stackable",
    });
    setStopPayModal("workType");
  };

  const editServiceStopType = (serviceStopType) => {
    const category = stopPayCategoryForServiceStopType(serviceStopType, stopPayCategories) || stopPayCategories[1];
    setEditingServiceStopTypeId(serviceStopType.id);
    setServiceStopTypeForm({
      name: serviceStopType.name || "",
      categoryId: category.id,
      imageName: serviceStopType.imageName || serviceStopType.typeImage || "",
      defaultWorkTypeIds: Array.isArray(serviceStopType.defaultWorkTypeIds) ? serviceStopType.defaultWorkTypeIds : [],
    });
    setStopPayModal("serviceStopType");
  };

  const loadOutstandingStopsForServiceStopType = async (serviceStopType) => {
    if (!recentlySelectedCompany || !serviceStopType?.id) return [];

    const serviceStopsRef = collection(db, "companies", recentlySelectedCompany, "serviceStops");
    const lookupFields = [
      ["serviceStopTypeId", serviceStopType.id],
      ["typeId", serviceStopType.id],
      ["serviceStopTypeName", serviceStopType.name],
      ["type", serviceStopType.name],
    ].filter(([, value]) => Boolean(value));

    const snapshots = await Promise.all(
      lookupFields.map(([fieldName, value]) =>
        getDocs(query(serviceStopsRef, where(fieldName, "==", value)))
      )
    );

    const stopsById = new Map();
    snapshots.forEach((snapshot) => {
      snapshot.docs.forEach((docSnap) => {
        stopsById.set(docSnap.id, { id: docSnap.id, ...docSnap.data() });
      });
    });

    return [...stopsById.values()]
      .filter((stop) => !isServiceStopFinished(stop))
      .sort((a, b) => (dateFromValue(a.serviceDate)?.getTime() || 0) - (dateFromValue(b.serviceDate)?.getTime() || 0));
  };

  const deleteCompanyServiceStopType = async (serviceStopType) => {
    if (!recentlySelectedCompany || !serviceStopType?.id) return;

    const actionKey = `delete-service-stop-type-${serviceStopType.id}`;
    setSavingAction(actionKey);
    setActionNotice();

    try {
      const outstandingStops = await loadOutstandingStopsForServiceStopType(serviceStopType);
      const warning = outstandingStops.length > 0
        ? `There are ${outstandingStops.length} unfinished service stop(s) using "${serviceStopType.name || "this type"}". Archiving keeps historical payroll references, but new setup screens will no longer show this pay type. Archive it anyway?`
        : `Archive "${serviceStopType.name || "this pay type"}"? Historical payroll and service stop references will stay stored.`;

      const confirmed = await appConfirm({
        title: "Archive Pay Type",
        message: warning,
        confirmLabel: "Archive Type",
        variant: "danger",
      });
      if (!confirmed) {
        setSavingAction("");
        return;
      }

      const now = new Date();
      const payload = {
        active: false,
        isActive: false,
        status: "Archived",
        archivedAt: now,
        archivedByUserId: currentUserId,
        deletedAt: now,
        deletedByUserId: currentUserId,
        deletionMode: "company_soft_delete",
        deletionNotes: outstandingStops.length > 0
          ? `Archived with ${outstandingStops.length} unfinished service stop(s) still referencing this type.`
          : "Archived from payroll setup.",
        updatedAt: now,
        updatedByUserId: currentUserId,
      };

      await updateDoc(doc(db, "companies", recentlySelectedCompany, "companyPayTypes", serviceStopType.id), payload);
      setCompanyServiceStopTypes((types) =>
        types.map((type) => (type.id === serviceStopType.id ? { ...type, ...payload } : type))
      );
      if (editingServiceStopTypeId === serviceStopType.id) {
        closeStopPayModal();
      }
      setActionNotice("Pay type archived. Historical payroll references were preserved.");
    } catch (err) {
      console.error("Error archiving pay type:", err);
      setActionFailure("Could not archive that pay type.");
    } finally {
      setSavingAction("");
    }
  };

  const deleteCompanyWorkType = async (workType) => {
    if (!recentlySelectedCompany || !workType?.id || isRideAlongPayType(workType)) return;

    const actionKey = `delete-work-type-${workType.id}`;
    setSavingAction(actionKey);
    setActionNotice();

    try {
      const mappedServiceStopTypes = companyServiceStopTypes.filter((type) =>
        Array.isArray(type.defaultWorkTypeIds) && type.defaultWorkTypeIds.includes(workType.id)
      );
      const warning = mappedServiceStopTypes.length > 0
        ? `This pay type is referenced by ${mappedServiceStopTypes.length} older pay type record(s). Archiving keeps historical payroll references and removes it from new setup choices. Archive it anyway?`
        : `Archive "${workType.name || "this pay type"}"? Historical payroll references will stay stored.`;

      const confirmed = await appConfirm({
        title: "Archive Pay Type",
        message: warning,
        confirmLabel: "Archive Pay Type",
        variant: "danger",
      });
      if (!confirmed) {
        setSavingAction("");
        return;
      }

      const now = new Date();
      const payload = {
        active: false,
        isActive: false,
        status: "Archived",
        archivedAt: now,
        archivedByUserId: currentUserId,
        deletedAt: now,
        deletedByUserId: currentUserId,
        deletionMode: "company_soft_delete",
        deletionNotes: mappedServiceStopTypes.length > 0
          ? `Archived and removed from ${mappedServiceStopTypes.length} older pay type reference(s).`
          : "Archived from payroll setup.",
        updatedAt: now,
        updatedByUserId: currentUserId,
      };
      const batch = writeBatch(db);

      batch.update(doc(db, "companies", recentlySelectedCompany, "companyPayTypes", workType.id), payload);
      mappedServiceStopTypes.forEach((serviceStopType) => {
        batch.update(doc(db, "companies", recentlySelectedCompany, "companyPayTypes", serviceStopType.id), {
          defaultWorkTypeIds: (serviceStopType.defaultWorkTypeIds || []).filter((id) => id !== workType.id),
          updatedAt: now,
          updatedByUserId: currentUserId,
        });
      });

      await batch.commit();
      setCompanyWorkTypes((workTypes) =>
        workTypes.map((type) => (type.id === workType.id ? { ...type, ...payload } : type))
      );
      if (mappedServiceStopTypes.length > 0) {
        const mappedServiceStopTypeIds = new Set(mappedServiceStopTypes.map((type) => type.id));
        setCompanyServiceStopTypes((types) =>
          types.map((type) =>
            mappedServiceStopTypeIds.has(type.id)
              ? {
                ...type,
                defaultWorkTypeIds: (type.defaultWorkTypeIds || []).filter((id) => id !== workType.id),
                updatedAt: now,
                updatedByUserId: currentUserId,
              }
              : type
          )
        );
      }
      if (editingWorkTypeId === workType.id) {
        closeStopPayModal();
      }
      setActionNotice("Payroll pay type archived. Historical payroll references were preserved.");
    } catch (err) {
      console.error("Error archiving pay type:", err);
      setActionFailure("Could not archive that pay type.");
    } finally {
      setSavingAction("");
    }
  };

  const savePaySettings = async (event) => {
    event.preventDefault();
    if (!recentlySelectedCompany) return;
    const actionKey = "save-pay-settings";
    setSavingAction(actionKey);
    setActionNotice();

    try {
      const now = new Date();
      const payload = {
        ...normalizePaySettingsForIos(settingsForm, recentlySelectedCompany),
        updatedAt: now,
        updatedByUserId: currentUserId,
      };
      const payrollEnabled = isPayrollEnabled(payload);
      const syncPayload = {
        [PAYROLL_ENABLED_FIELD]: payrollEnabled,
        payrollSettingsUpdatedAt: now,
        payrollSettingsUpdatedByUserId: currentUserId,
      };
      const batch = writeBatch(db);
      batch.set(doc(db, "companies", recentlySelectedCompany, "paySettings", "main"), payload, { merge: true });
      batch.set(doc(db, "companies", recentlySelectedCompany, "settings", COMPANY_WIDE_SETTINGS_DOC_ID), syncPayload, { merge: true });
      batch.set(doc(db, "companies", recentlySelectedCompany), syncPayload, { merge: true });
      await batch.commit();
      setSettingsForm(payload);
      setPayrollEnabled(payrollEnabled);
      setActionNotice("Payroll settings saved.");
    } catch (err) {
      console.error("Error saving payroll settings:", err);
      setActionFailure("Could not save payroll settings.");
    } finally {
      setSavingAction("");
    }
  };

  const applyPaySettingsPreset = (presetName) => {
    const presetSettings = {
      production: defaultPaySettings(recentlySelectedCompany || ""),
      hourly: hourlyPaySettings(recentlySelectedCompany || ""),
      hybrid: hybridPaySettings(recentlySelectedCompany || ""),
    }[presetName];

    if (!presetSettings) return;
    setSettingsForm((form) => ({
      ...form,
      ...presetSettings,
      payrollEnabled: isPayrollEnabled(form),
      companyId: recentlySelectedCompany || form.companyId || "",
    }));
  };

  const saveServiceStopTypeWorkTypes = async (serviceStopTypeId, selectedIds) => {
    if (!recentlySelectedCompany || !serviceStopTypeId) return;
    const actionKey = `save-stop-type-${serviceStopTypeId}`;
    setSavingAction(actionKey);
    setActionNotice();

    try {
      const activeWorkTypeIds = new Set(activeCompanyWorkTypes.map((workType) => workType.id));
      const cleanIds = [...new Set((selectedIds || []).filter((id) => id && activeWorkTypeIds.has(id)))];
      const payload = {
        defaultWorkTypeIds: cleanIds,
        updatedAt: new Date(),
        updatedByUserId: currentUserId,
      };
      await updateDoc(doc(db, "companies", recentlySelectedCompany, "companyPayTypes", serviceStopTypeId), payload);
      setCompanyServiceStopTypes((types) =>
        types.map((type) => (type.id === serviceStopTypeId ? { ...type, ...payload } : type))
      );
      setActionNotice("Pay type saved.");
    } catch (err) {
      console.error("Error saving pay type pay types:", err);
      setActionFailure("Could not save that pay type.");
    } finally {
      setSavingAction("");
    }
  };

  const createCompanyWorkType = async (event) => {
    event.preventDefault();
    if (!recentlySelectedCompany) return;

    const cleanName = workTypeForm.name.trim();
    if (!cleanName) {
      setActionFailure("Add a pay type name first.");
      return;
    }

    const duplicate = activeCompanyWorkTypes.some((workType) =>
      workType.id !== editingWorkTypeId &&
      String(workType.name || "").trim().toLowerCase() === cleanName.toLowerCase()
    );
    if (duplicate) {
      setActionFailure(`A pay type named ${cleanName} already exists.`);
      return;
    }

    const actionKey = editingWorkTypeId ? "update-work-type" : "create-work-type";
    setSavingAction(actionKey);
    setActionNotice();

    try {
      const wasEditing = Boolean(editingWorkTypeId);
      const category = stopPayCategories.find((item) => item.id === workTypeForm.stopPayCategoryId) || stopPayCategories[1];
      const existingWorkType = companyWorkTypes.find((workType) => workType.id === editingWorkTypeId);
      const workTypeId = existingWorkType?.id || `comp_work_type_${uuidv4()}`;
      const payload = isRideAlongPayType(existingWorkType) ? {
        name: cleanName, iconName: workTypeForm.iconName || existingWorkType.iconName,
        imageName: workTypeForm.iconName || existingWorkType.imageName, updatedAt: new Date(), updatedByUserId: currentUserId,
      } : buildCompanyPayType({
        id: workTypeId,
        companyId: recentlySelectedCompany,
        form: { ...workTypeForm, name: cleanName },
        bucket: category,
        existing: existingWorkType,
        sortOrder: nextWorkTypeSortOrder(),
        userId: currentUserId,
      });

      await setDoc(doc(db, "companies", recentlySelectedCompany, "companyPayTypes", workTypeId), payload, { merge: true });
      setCompanyWorkTypes((workTypes) =>
        [{ ...existingWorkType, ...payload }, ...workTypes.filter((workType) => workType.id !== workTypeId)]
          .sort((a, b) => Number(a.sortOrder || 0) - Number(b.sortOrder || 0) || String(a.name || "").localeCompare(String(b.name || "")))
      );
      resetWorkTypeForm();
      setStopPayModal(null);
      setActionNotice(wasEditing ? "Payroll pay type updated." : "Payroll pay type created.");
    } catch (err) {
      console.error("Error saving company pay type:", err);
      setActionFailure("Could not save that pay type.");
    } finally {
      setSavingAction("");
    }
  };

  const createCompanyServiceStopType = async (event) => {
    event.preventDefault();
    if (!recentlySelectedCompany) return;

    const cleanName = serviceStopTypeForm.name.trim();
    if (!cleanName) {
      setActionFailure("Add a pay type name first.");
      return;
    }

    const duplicate = activeCompanyServiceStopTypes.some((type) =>
      type.id !== editingServiceStopTypeId &&
      String(type.name || "").trim().toLowerCase() === cleanName.toLowerCase()
    );
    if (duplicate) {
      setActionFailure(`A pay type named ${cleanName} already exists.`);
      return;
    }

    const actionKey = editingServiceStopTypeId ? "update-service-stop-type" : "create-service-stop-type";
    setSavingAction(actionKey);
    setActionNotice();

    try {
      const wasEditing = Boolean(editingServiceStopTypeId);
      const category = stopPayCategories.find((item) => item.id === serviceStopTypeForm.categoryId) || stopPayCategories[1];
      const existingServiceStopType = companyServiceStopTypes.find((type) => type.id === editingServiceStopTypeId);
      const serviceStopTypeId = existingServiceStopType?.id || `comp_ss_type_${uuidv4()}`;
      const payload = {
        id: serviceStopTypeId,
        companyId: recentlySelectedCompany,
        name: cleanName,
        iconName: serviceStopTypeForm.imageName.trim() || category.defaultIconName,
        isActive: existingServiceStopType?.isActive !== false,
        status: existingServiceStopType?.status || "Active",
        sortOrder: existingServiceStopType?.sortOrder ?? nextServiceStopTypeSortOrder(),
        category: category.defaultWorkCategory,
        serviceStopCategory: category.category,
        defaultRateType: category.defaultRateType,
        defaultStackBehavior: existingServiceStopType?.defaultStackBehavior || "stackable",
        bucketId: category.id,
        bucketLabel: category.label,
        stopPayBucketId: category.id,
        stopPayBucketLabel: category.label,
        payTypeModelVersion: 1,
        createdAt: existingServiceStopType?.createdAt || new Date(),
        createdByUserId: existingServiceStopType?.createdByUserId || currentUserId,
        updatedAt: new Date(),
        updatedByUserId: currentUserId,
      };

      await setDoc(doc(db, "companies", recentlySelectedCompany, "companyPayTypes", serviceStopTypeId), payload, { merge: true });
      setCompanyServiceStopTypes((types) =>
        [payload, ...types.filter((type) => type.id !== serviceStopTypeId)]
          .sort((a, b) => Number(a.sortOrder || 0) - Number(b.sortOrder || 0) || String(a.name || "").localeCompare(String(b.name || "")))
      );
      resetServiceStopTypeForm();
      setStopPayModal(null);
      setActionNotice(wasEditing ? "Pay type updated." : "Pay type created.");
    } catch (err) {
      console.error("Error saving company pay type:", err);
      setActionFailure("Could not save that pay type.");
    } finally {
      setSavingAction("");
    }
  };

  const rateStatusTime = new Date();
  const savingAdvancedRate = savingAction === "save-technician-rate";
  const resetRateForm = () => {
    setEditingRateId("");
    setRateForm(emptyRateForm(rateDateKey(rateDateFormatter, new Date())));
    setRateFeedback(null);
  };

  const openAdvancedRates = () => {
    resetRateForm();
    setAdvancedRatesOpen(true);
  };

  const closeAdvancedRates = () => {
    if (!savingAdvancedRate) setAdvancedRatesOpen(false);
  };

  const editTechnicianRate = (rate) => {
    const today = rateDateKey(rateDateFormatter, new Date());
    const scheduledDay = rateDateKey(rateDateFormatter, dateFromValue(rate.effectiveStartDate));
    setEditingRateId(rate.id);
    setRateFeedback(null);
    setRateForm({
      technicianId: rate.technicianId || "",
      workTypeId: ratePayTypeId(rate),
      payBasis: rate.payBasis || "serviceStop",
      rateType: rate.rateType || "flatPerStop",
      amount: centsToInputDollars(rate.amountCents),
      effectiveStartDate: scheduledDay > today ? scheduledDay : today,
      reason: rate.reason || "",
    });
    advancedRateAmountRef.current?.focus();
  };

  const toggleRateMatrixTechnicianFilter = (technicianId) => {
    setRateMatrixTechnicianFilterIds((ids) =>
      ids.includes(technicianId) ? ids.filter((id) => id !== technicianId) : [...ids, technicianId]
    );
  };

  const toggleRateMatrixWorkTypeFilter = (workTypeId) => {
    setRateMatrixWorkTypeFilterIds((ids) =>
      ids.includes(workTypeId) ? ids.filter((id) => id !== workTypeId) : [...ids, workTypeId]
    );
  };

  const clearRateMatrixFilters = () => {
    setRateMatrixTechnicianFilterIds([]);
    setRateMatrixWorkTypeFilterIds([]);
  };

  const toggleRateMatrixBucketVisibility = (bucketId) => {
    setHiddenRateMatrixBucketIds((ids) =>
      ids.includes(bucketId) ? ids.filter((id) => id !== bucketId) : [...ids, bucketId]
    );
  };

  const showAllRateMatrixBuckets = () => {
    setHiddenRateMatrixBucketIds([]);
  };

  const matrixDraftForCell = (worker, column) => {
    const matches = technicianRates.filter((rate) =>
      rate.technicianId === worker.matrixTechnicianId &&
      ratePayTypeId(rate) === column.workTypeId &&
      payBasisOptions.includes(rate.payBasis) && rateTypeOptions.includes(rate.rateType) &&
      (!column.isGeneralHourly || rate.payBasis === "technicianHourly" && rate.rateType === "hourly")
    );
    const current = matches.filter((rate) => effectiveRateStatus(rate, rateStatusTime) === "active")
      .sort((a, b) => Number(b.payBasis === column.defaultPayBasis) - Number(a.payBasis === column.defaultPayBasis) ||
        rateStartMillis(b) - rateStartMillis(a) || a.id.localeCompare(b.id))[0];
    const next = matches.filter((rate) => (!current || rate.payBasis === current.payBasis) &&
      effectiveRateStatus(rate, rateStatusTime) === "scheduled")
      .sort((a, b) => rateStartMillis(a) - rateStartMillis(b))[0];
    const terms = current || next;
    const amount = current ? centsToInputDollars(current.amountCents) : "";

    return {
      key: rateMatrixCellKey(worker.matrixTechnicianId, column.id),
      rateId: current?.id || "",
      technicianId: worker.matrixTechnicianId,
      workTypeId: column.workTypeId,
      payBasis: terms?.payBasis || column.defaultPayBasis,
      rateType: terms?.rateType || column.defaultRateType,
      amount,
      originalAmount: amount,
      nextEffectiveDay: next ? rateDateKey(rateDateFormatter, dateFromValue(next.effectiveStartDate)) : "",
      reason: current?.reason || "",
      ratePlanId: terms?.ratePlanId || (worker.isRateTemplate ? BASE_TECHNICIAN_RATE_PLAN_ID : "web_matrix_rate_plan"),
      isBaseTechnicianRate: Boolean(worker.isRateTemplate),
    };
  };

  const buildRateMatrixDrafts = () => {
    const drafts = {};
    rateMatrixRows.forEach((worker) => {
      rateMatrixColumns.forEach((column) => {
        const draft = matrixDraftForCell(worker, column);
        drafts[draft.key] = draft;
      });
    });
    return drafts;
  };

  const startRateMatrixEditMode = () => {
    setRateMatrixDrafts(buildRateMatrixDrafts());
    setRateMatrixEditMode(true);
  };

  const cancelRateMatrixEditMode = () => {
    setRateMatrixEditMode(false);
    setRateMatrixDrafts({});
  };

  const updateRateMatrixDraft = (key, field, value) => {
    setRateMatrixDrafts((drafts) => ({
      ...drafts,
      [key]: {
        ...(drafts[key] || {}),
        [field]: value,
      },
    }));
  };

  const persistTechnicianRates = async (rates) => {
    const companyId = recentlySelectedCompany;
    await technicianWorkflow("manageTechnicianRates", { companyId, requestId: uuidv4(), timeZone: defaultRateTimeZone(), rates });
    if (rateCompanyRef.current !== companyId) return "";
    try {
      const snapshot = await getDocs(collection(db, "companies", companyId, "technicianRates"));
      if (rateCompanyRef.current === companyId) {
        setTechnicianRates(snapshot.docs.map((row) => ({ ...row.data(), id: row.id })));
      }
      return "";
    } catch (err) {
      if (rateCompanyRef.current !== companyId) return "";
      const catalogKey = `${companyId}:setup`;
      payrollCatalogCache.current.delete(catalogKey);
      if (appliedCatalogKey.current === catalogKey) appliedCatalogKey.current = null;
      reloadProcessedPayroll();
      return "Rates saved. Reloading the rate list.";
    }
  };

  const saveRateMatrix = async () => {
    if (!recentlySelectedCompany || savingAction) return;

    const draftsToSave = Object.values(rateMatrixDrafts).filter((draft) => {
      if (!draft.amount.trim()) return Boolean(draft.originalAmount);
      return !draft.originalAmount || dollarsToCents(draft.amount) !== dollarsToCents(draft.originalAmount);
    });
    if (draftsToSave.length === 0) {
      cancelRateMatrixEditMode();
      setActionNotice("No technician rate changes to save.");
      return;
    }
    if (draftsToSave.some((draft) => !draft.amount.trim() || !Number.isFinite(Number(draft.amount)) || Number(draft.amount) < 0)) {
      setActionFailure("Enter a non-negative amount for each edited rate. Enter 0 for an intentional zero rate.");
      return;
    }

    setSavingAction("save-rate-matrix");
    setActionNotice();

    try {
      const reloadNotice = await persistTechnicianRates(draftsToSave.map(draft => ({
        existingId: draft.rateId || undefined,
        technicianId: draft.technicianId,
        payBasis: draft.payBasis,
        payTypeId: draft.workTypeId || null,
        amountCents: dollarsToCents(draft.amount),
        rateType: draft.rateType,
        effectiveToday: true,
        reason: draft.reason,
        ratePlanId: draft.ratePlanId,
        isBaseTechnicianRate: draft.isBaseTechnicianRate,
      })));
      if (rateCompanyRef.current !== recentlySelectedCompany) return;
      cancelRateMatrixEditMode();
      setActionNotice(reloadNotice || `Saved ${draftsToSave.length} technician rate${draftsToSave.length === 1 ? "" : "s"} effective today.`);
    } catch (err) {
      if (rateCompanyRef.current === recentlySelectedCompany) {
        setActionFailure(userFacingErrorMessage(err, err.message || "Could not save the technician rate matrix."));
      }
    } finally {
      setSavingAction("");
    }
  };

  const saveTechnicianRate = async (event) => {
    event.preventDefault();
    if (!recentlySelectedCompany || savingAction) return;
    if (rateForm.payBasis !== "technicianHourly" && !rateForm.workTypeId) {
      setRateFeedback({ error: true, message: "Select a pay type for this rate." });
      return;
    }
    const isBaseTechnicianRate = rateForm.technicianId === BASE_TECHNICIAN_RATE_ID;
    const existing = technicianRates.find((rate) => rate.id === editingRateId);
    setSavingAction("save-technician-rate");
    setRateFeedback(null);

    try {
      const reloadNotice = await persistTechnicianRates([{
        existingId: editingRateId || undefined,
        technicianId: rateForm.technicianId,
        payBasis: rateForm.payBasis,
        payTypeId: rateForm.workTypeId || null,
        amountCents: dollarsToCents(rateForm.amount),
        rateType: rateForm.rateType,
        effectiveStartDay: rateForm.effectiveStartDate,
        reason: rateForm.reason.trim(),
        ratePlanId: existing?.ratePlanId || (isBaseTechnicianRate ? BASE_TECHNICIAN_RATE_PLAN_ID : "web_manual_rate_plan"),
        isBaseTechnicianRate,
      }]);
      if (rateCompanyRef.current !== recentlySelectedCompany) return;
      resetRateForm();
      setRateFeedback({ message: reloadNotice || "Technician rate saved." });
    } catch (err) {
      if (rateCompanyRef.current === recentlySelectedCompany) {
        setRateFeedback({ error: true, message: userFacingErrorMessage(err, err.message || "Could not save the technician rate.") });
      }
    } finally {
      setSavingAction("");
    }
  };

  const buildApprovalPayload = () => ({
    approvedAt: new Date(),
    approvedByUserId: currentUserId,
  });

  const buildPaymentPayload = () => {
    const paidDate = paymentForm.paidDate || isoDate(new Date());
    const paymentReference = paymentForm.paymentReference.trim();
    const paidNotes = paymentForm.paidNotes.trim();

    return {
      paidAt: new Date(`${paidDate}T12:00:00`),
      paidByUserId: currentUserId,
      paymentMode: "manual",
      paymentSource: "manual",
      paymentReference: paymentReference || null,
      externalReferenceId: paymentReference || null,
      paidNotes: paidNotes || null,
    };
  };

  const showServiceStopBackfillPanel = recentlySelectedCompany === SERVICE_STOP_BACKFILL_COMPANY_ID &&
    user?.uid === SERVICE_STOP_BACKFILL_UID && user.email?.toLowerCase() === SERVICE_STOP_BACKFILL_EMAIL &&
    (isSetupMode || activeTab === "lineItems");

  const serviceStopTypeForStop = (stop = {}) => {
    const typeId = stop.typeId || stop.serviceStopTypeId || "";
    return (
      companyServiceStopTypes.find((type) => type.id === typeId) || {
        id: typeId,
        name: stop.type || stop.serviceStopTypeName || "Service Stop",
        stopPayBucketId: stop.stopPayBucketId || stop.serviceStopBucketId || "",
        stopPayBucketLabel: stop.stopPayBucketLabel || stop.serviceStopBucketLabel || "",
        category: stop.category || stop.serviceStopCategory || "",
        serviceStopCategory: stop.serviceStopCategory || stop.category || "",
        defaultWorkTypeIds: stop.defaultWorkTypeIds || stop.serviceStopDefaultWorkTypeIds || [],
      }
    );
  };

  const statementGenerationDisabledReason = savingAction ? "Wait for the current payroll action to finish."
    : !recentlySelectedCompany ? "Choose a company first."
    : !permissionsReady ? "Payroll permissions are still loading. Please wait."
    : !canManagePayroll ? "You need Manage Payroll access to generate statement previews."
    : !startDate || !endDate || endDate < startDate ? "Choose a valid payroll date range first." : "";

  const generateStatementPreviews = async () => {
    if (statementActionRef.current || statementGenerationDisabledReason) return;
    statementActionRef.current = true;
    const selectedScopeKey = previewScopeKey;
    const start = new Date(`${startDate}T00:00:00`);
    const end = new Date(`${endDate}T00:00:00`);
    end.setDate(end.getDate() + 1);
    const scope = { companyId: recentlySelectedCompany, startDateMillis: start.getTime(), endDateExclusiveMillis: end.getTime(), technicianId: generationTechnicianId || "" };
    try {
      const confirmed = await appConfirm({ title: "Generate statement previews",
        message: `Check all approved, unpaid payroll items from ${shortDate(start)} through ${shortDate(new Date(end.getTime() - 1))}${generationTechnicianId ? ` for ${workerName(generationTechnicianId)}` : " for all technicians"}? This reads the full selected range and records the generation date. Review the previews before creating statements.`,
        confirmText: "Generate Previews" });
      if (!confirmed || previewScopeRef.current !== selectedScopeKey) return;
      setSavingAction("generate-statement-previews");
      setStatementPreview(null);
      setPreviewProgress(0);
      setActionNotice();
      if (activeTab === "lineItems") {
        setPreviewTechnicianId(generationTechnicianId);
        handleTabChange("statements");
      }
      const items = new Map();
      let cursor = null, processedCount = 0, skippedCount = 0, generatedAtMillis = null;
      do {
        const result = await technicianWorkflow("previewPayrollStatements", { ...scope, cursor,
          ...(cursor ? { summaryBeforePage: statementPreviewSummaryState([...items.values()]) } : {}) });
        if (previewScopeRef.current !== selectedScopeKey) return;
        result.lineItems.forEach(item => items.set(item.id, item));
        processedCount += result.processedCount;
        skippedCount += result.skippedCount;
        cursor = result.nextCursor;
        generatedAtMillis = result.generatedAtMillis;
        setPreviewProgress(processedCount);
      } while (cursor);
      const groups = buildStatementCandidateGroups([...items.values()]).map(group => ({ ...group,
        requestId: uuidv4(), scope, scopeKey: selectedScopeKey }));
      const generatedSummary = statementPreviewSummary([...items.values()]);
      setStatementPreview({ scopeKey: selectedScopeKey, groups, generatedAtMillis, lineCount: items.size, skippedCount });
      setStatementGenerationInfo(info => ({ ...info, loadError: false, lastPreviewGeneratedAt: generatedAtMillis,
        lastPreviewSummary: generatedSummary,
        lastPreviewStartDate: start, lastPreviewEndDateExclusive: end, lastPreviewTechnicianId: scope.technicianId || null }));
      setActionNotice(`Generated ${groups.length} statement preview(s) from ${items.size} eligible pay item(s) across the selected dates.${skippedCount ? ` Skipped ${skippedCount} item(s) already paid, statemented, exported, zero, or missing a technician.` : ""}`);
    } catch (err) {
      console.error("Error generating statement previews:", err);
      if (previewScopeRef.current === selectedScopeKey) setActionFailure(err.message || "Could not finish generating statement previews. No partial previews are available; try again.");
    } finally {
      statementActionRef.current = false;
      setSavingAction("");
    }
  };

  const saveStatementGroup = async group => {
    if (previewScopeRef.current !== group.scopeKey) throw new Error("The payroll dates or technician changed. Generate previews again.");
    const { statement: createdStatement } = await technicianWorkflow("createPayrollStatement", {
      ...group.scope, technicianId: group.technicianId, lineItemIds: group.lineItems.map(item => item.id),
      expectedLineAmountsCents: group.lineItems.map(item => Number(item.totalAmountCents)),
      expectedTotalCents: group.subtotalCents, requestId: group.requestId,
    });
    if (previewScopeRef.current !== group.scopeKey) return createdStatement;
    setStatements(items => [createdStatement, ...items.filter(statement => statement.id !== createdStatement.id)]);
    setStatementPreview(current => current?.scopeKey === group.scopeKey
      ? { ...current, groups: current.groups.filter(item => item.requestId !== group.requestId) } : current);
    setStatementGenerationInfo(info => ({ ...info, loadError: false, lastStatementsGeneratedAt: createdStatement.createdAt }));
    const ids = new Set(createdStatement.lineItemIds);
    setLineItems(items => items.map(item => ids.has(item.id) ? { ...item, payStatementId: createdStatement.id } : item));
    setDetailStatement(current => current?.type === "candidate" && current?.group?.requestId === group.requestId
      ? { type: "statement", statement: createdStatement, showWorkHistory: current.showWorkHistory,
        lineItems: group.lineItems.map(item => ({ ...item, payStatementId: createdStatement.id })) } : current);
    setShowZeroAmountStatementLines(false);
    return createdStatement;
  };

  const createStatementForGroup = async group => {
    if (statementActionRef.current || savingAction || !canManagePayroll) return;
    statementActionRef.current = true;
    try {
      const confirmed = await appConfirm({ title: "Create pay statement",
        message: `Create a draft statement for ${group.technicianName} with ${group.lineItems.length} pay item(s), totaling ${moneyFromCents(group.subtotalCents)}?`, confirmText: "Create Statement" });
      if (!confirmed) return;
      setSavingAction(`create-statement-${group.key}`);
      setActionNotice();
      const created = await saveStatementGroup(group);
      if (previewScopeRef.current === group.scopeKey) setActionNotice(`Created pay statement ${created.statementReference} for ${created.technicianName}.`);
    } catch (err) {
      console.error("Error creating pay statement:", err);
      if (previewScopeRef.current === group.scopeKey) setActionFailure(err.message || "Could not create that pay statement. Retry safely, or regenerate previews if pay items changed.");
    } finally {
      statementActionRef.current = false;
      setSavingAction("");
    }
  };

  const createAllCandidateStatements = async () => {
    if (statementActionRef.current || savingAction || !canManagePayroll || !statementCandidateGroups.length) return;
    statementActionRef.current = true;
    const groups = [...statementCandidateGroups];
    const selectedScopeKey = previewScopeKey;
    let createdCount = 0;
    try {
      const confirmed = await appConfirm({ title: "Create listed pay statements",
        message: `Create ${groups.length} draft statement(s) from ${groups.reduce((sum, group) => sum + group.lineItems.length, 0)} reviewed pay item(s), totaling ${moneyFromCents(groups.reduce((sum, group) => sum + group.subtotalCents, 0))}?`, confirmText: "Create Statements" });
      if (!confirmed || previewScopeRef.current !== selectedScopeKey) return;
      setSavingAction("create-statements");
      setActionNotice();
      for (const group of groups) {
        await saveStatementGroup(group);
        createdCount += 1;
      }
      if (previewScopeRef.current === selectedScopeKey) setActionNotice(`Created ${createdCount} pay statement(s).`);
    } catch (err) {
      console.error("Error creating pay statements:", err);
      if (previewScopeRef.current === selectedScopeKey) setActionFailure(`Created ${createdCount} statement(s) before stopping. Completed statements are saved; remaining previews can be retried. ${err.message || ""}`);
    } finally {
      statementActionRef.current = false;
      setSavingAction("");
    }
  };

  const approveAllLineItems = async () => {
    if (!recentlySelectedCompany || savingAction) return;
    if (approveAllDisabledReason) return setActionFailure(approveAllDisabledReason);
    const start = new Date(`${startDate}T00:00:00`);
    const endExclusive = new Date(`${endDate}T00:00:00`);
    endExclusive.setDate(endExclusive.getDate() + 1);
    const scope = { companyId: recentlySelectedCompany, startDateMillis: start.getTime(),
      endDateExclusiveMillis: endExclusive.getTime(), technicianId: generationTechnicianId || "" };
    const totals = { processedCount: 0, approvedCount: 0, clearedCount: 0, needsReviewCount: 0 };
    let completedPages = 0;
    setStatementPreview(null);
    setSavingAction("approve-all-lines");
    setApprovalProgress({ ...totals });
    setActionNotice();

    try {
      let cursor = null;
      const seenCursors = new Set();
      do {
        const result = await technicianWorkflow("approvePayrollDateRange", { ...scope, cursor });
        completedPages += 1;
        totals.processedCount += result.processedCount || 0;
        totals.approvedCount += result.approvedLineItemIds.length;
        totals.clearedCount += result.clearedLineItemIds.length;
        totals.needsReviewCount += result.needsReviewCount || 0;
        const updates = new Map((result.updates || []).map(({ id, approvedAtMillis, voidedAtMillis, ...fields }) => [id, {
          ...fields, ...(approvedAtMillis !== undefined ? { approvedAt: new Date(approvedAtMillis) } : {}),
          ...(voidedAtMillis !== undefined ? { voidedAt: new Date(voidedAtMillis) } : {}),
        }]));
        const patch = item => updates.has(item.id) ? { ...item, ...updates.get(item.id) } : item;
        setLineItems(items => items.map(patch));
        setDetailLineItem(item => item ? patch(item) : item);
        setApprovalProgress({ ...totals });
        cursor = result.nextCursor || null;
        if (cursor) {
          const key = JSON.stringify(cursor);
          if (seenCursors.has(key)) throw new Error("Approval stopped because processing did not advance. Retry to process the remaining items.");
          seenCursors.add(key);
        }
      } while (cursor);
      setActionNotice(`Approved ${totals.approvedCount} payroll line item(s) across the selected date range. Cleared ${totals.clearedCount} $0 task line(s).${totals.needsReviewCount ? ` ${totals.needsReviewCount} item(s) still need review.` : ""}`);
    } catch (err) {
      console.error("Error approving all payroll line items:", err);
      setActionFailure(`Could not finish all approvals. Confirmed ${totals.approvedCount} approved line(s) and ${totals.clearedCount} cleared $0 task(s). Completed changes are kept; retry processes remaining eligible items. ${err.message || ""}`);
    } finally {
      setSavingAction("");
      setApprovalProgress(null);
      if (completedPages) {
        resetLineItemPaging();
        setPayrollReloadVersion(version => version + 1);
      }
    }
  };

  const approveLineItem = async (item) => {
    if (!recentlySelectedCompany || !item?.id || savingAction || !canManagePayroll) return;
    if (canClearZeroTask(item)) return clearZeroTasks([item]);
    if (disabledLineActions(item).approvalDisabledReason) return;
    const actionKey = `approve-line-${item.id}`;
    const scope = previewScopeKey;
    setSavingAction(actionKey);
    setActionNotice();

    try {
      const payload = await updatePayrollLine(item, current => {
        const reason = disabledLineActions(current).approvalDisabledReason;
        if (reason || canClearZeroTask(current)) throw new Error(reason || "Use Clear $0 for a task with no additional pay.");
        return { ...buildApprovalPayload(), calculationStatus: "approved" };
      });
      if (previewScopeRef.current === scope) updateLocalLineItem(item.id, payload);
      setActionNotice("Line item approved.");
    } catch (err) {
      console.error("Error approving payroll line item:", err);
      setActionFailure(userFacingErrorMessage(err, err.message || "Could not approve that payroll line item."));
    } finally {
      setSavingAction("");
    }
  };

  const saveStatementAction = async (statement, change, actionKey) => {
    if (!recentlySelectedCompany || !statement?.id || !canManagePayroll || savingAction || statementActionRef.current) {
      throw new Error("Wait for the current payroll action to finish and check your payroll access.");
    }
    statementActionRef.current = true;
    const scope = previewScopeKey;
    setSavingAction(actionKey);
    try {
      const result = await technicianWorkflow("managePayrollStatement", { companyId: recentlySelectedCompany,
        statementId: statement.id, expectedRevision: statement.lineItemsRevision ?? 0, ...change });
      if (previewScopeRef.current !== scope) return;
      const changedLines = new Map(result.lineItems.map(item => [item.id, item]));
      if (result.changedLine) changedLines.set(result.changedLine.id, result.changedLine);
      setStatements(items => items.map(item => item.id === statement.id ? result.statement : item));
      setDetailStatement(current => current?.type === "statement" && current.statement.id === statement.id
        ? { type: "statement", statement: result.statement, showWorkHistory: current.showWorkHistory,
          lineItems: [...result.lineItems].sort(sortStatementLinesByDate) } : current);
      setLineItems(items => items.map(item => changedLines.get(item.id) || item));
      setDetailLineItem(item => changedLines.get(item?.id) || item);
      if (result.changedLine) {
        setStatementPreview(null);
        resetLineItemPaging();
        if (change.amountCents === 0) setShowZeroAmountStatementLines(true);
      }
    } finally {
      statementActionRef.current = false;
      setSavingAction("");
    }
  };

  const saveStatementNotes = async (statement, notes, previousNotes) => {
    if (!recentlySelectedCompany || !statement?.id || !canManagePayroll || savingAction || statementActionRef.current) {
      throw new Error("Wait for the current payroll action to finish and check your payroll access.");
    }
    statementActionRef.current = true;
    const scope = previewScopeKey;
    setSavingAction("save-statement-notes");
    try {
      const statementRef = doc(db, "companies", recentlySelectedCompany, "technicianPayStatements", statement.id);
      await runTransaction(db, async transaction => {
        const current = (await transaction.get(statementRef)).data();
        if (!current || isStatementVoided(current)) throw new Error("This pay statement is no longer available.");
        const currentNotes = current.notes ?? "";
        if (currentNotes === (notes ?? "")) return;
        if (currentNotes !== previousNotes) throw new Error("These notes changed while you were editing. Reopen the statement to see the latest notes.");
        transaction.update(statementRef, { notes });
      });
      if (previewScopeRef.current !== scope) return;
      const updateNotes = item => item.id === statement.id ? { ...item, notes } : item;
      setStatements(items => items.map(updateNotes));
      setDetailStatement(current => current?.type === "statement"
        ? { ...current, statement: updateNotes(current.statement) } : current);
      setActionNotice("Statement notes saved.");
    } finally {
      statementActionRef.current = false;
      setSavingAction("");
    }
  };

  const approveStatement = async (statement) => {
    setActionNotice();
    try {
      await saveStatementAction(statement, { action: "approve" }, `approve-statement-${statement.id}`);
      setActionNotice("Statement approved.");
    } catch (err) {
      setActionFailure(userFacingErrorMessage(err, err.message || "Could not approve that payroll statement."));
    }
  };

  const openPaymentModal = (targetType, target) => {
    if (targetType === "lineItem" && disabledLineActions(target).paymentDisabledReason) return;
    setPaymentForm({
      ...emptyPaymentForm(),
      paymentReference: target?.paymentReference || "",
      paidNotes: target?.paidNotes || "",
    });
    setPaymentModal({ targetType, target });
    setActionNotice();
  };

  const closePaymentModal = () => {
    if (savingAction) return;
    setPaymentModal(null);
    setPaymentForm(emptyPaymentForm());
  };

  const markLineItemPaid = async (item) => {
    if (!recentlySelectedCompany || !item?.id || disabledLineActions(item).paymentDisabledReason) return;
    const actionKey = `pay-line-${item.id}`;
    const scope = previewScopeKey;
    setSavingAction(actionKey);
    setActionNotice();

    try {
      const paymentPayload = buildPaymentPayload();
      const payload = await updatePayrollLine(item, current => {
        const reason = disabledLineActions(current).paymentDisabledReason;
        if (reason) throw new Error(reason);
        return {
          ...(current.approvedAt ? {} : buildApprovalPayload()),
          ...paymentPayload,
          calculationStatus: "paid",
        };
      });
      if (previewScopeRef.current === scope) updateLocalLineItem(item.id, payload);
      setPaymentModal(null);
      setActionNotice("Line item marked paid.");
    } catch (err) {
      console.error("Error marking payroll line item paid:", err);
      setActionFailure(userFacingErrorMessage(err, err.message || "Could not mark that payroll line item paid."));
    } finally {
      setSavingAction("");
    }
  };

  const markStatementPaid = async (statement) => {
    setActionNotice();
    try {
      const { paidAt, paymentReference, paidNotes } = buildPaymentPayload();
      await saveStatementAction(statement, { action: "markPaid", paidAtMillis: paidAt.getTime(),
        paymentReference, paidNotes }, `pay-statement-${statement.id}`);
      setPaymentModal(null);
      setActionNotice("Statement marked paid.");
    } catch (err) {
      setActionFailure(userFacingErrorMessage(err, err.message || "Could not mark that payroll statement paid."));
    }
  };

  const submitPayment = async (event) => {
    event.preventDefault();
    if (!paymentModal) return;
    if (paymentModal.targetType === "statement") {
      await markStatementPaid(paymentModal.target);
    } else {
      await markLineItemPaid(paymentModal.target);
    }
  };

  const closeDetailModal = () => {
    setDetailLineItem(null);
  };

  const runLineReviewAction = async (actionKey, action) => {
    if (savingAction || lineReviewActionRef.current) throw new Error("Wait for the current payroll action to finish.");
    lineReviewActionRef.current = true;
    setSavingAction(actionKey);
    try {
      return await action();
    } finally {
      lineReviewActionRef.current = false;
      setSavingAction("");
    }
  };

  const saveLineReviewNote = note => runLineReviewAction("save-line-review-note", async () => {
    if (!canManagePayroll || !detailLineItem || !payrollLineNeedsReview(detailLineItem)) {
      throw new Error("Manage Payroll access and an open review are required to add a review note.");
    }
    const { id } = detailLineItem;
    const scope = previewScopeKey;
    const { adminReviewNotes } = await updatePayrollLine(detailLineItem, line => {
      if (!payrollLineNeedsReview(line)) {
        throw new Error("This line changed while you were reviewing it. Refresh the line and check its current status.");
      }
      return { adminReviewNotes: [line.adminReviewNotes, note].filter(Boolean).join("\n") };
    });
    if (previewScopeRef.current === scope) {
      setLineItems(items => items.map(item => item.id === id ? { ...item, adminReviewNotes } : item));
      setDetailLineItem(item => item?.id === id ? { ...item, adminReviewNotes } : item);
    }
  });

  const savePayrollLinePay = changes => runLineReviewAction("save-line-pay", async () => {
    const item = detailLineItem;
    if (!canManagePayroll || !item || !editablePayrollLinePay(item)) {
      throw new Error("This payroll line can no longer be edited.");
    }
    const scope = previewScopeKey;
    const { lineItemId, noPay } = await technicianWorkflow("updatePayrollLinePay", {
      companyId: recentlySelectedCompany, lineItemId: item.id, ...changes,
      expected: { technicianId: item.technicianId || "", payTypeId: item.payTypeId || item.workTypeId || "",
        totalAmountCents: Number(item.totalAmountCents || 0), calculationStatus: item.calculationStatus },
    });
    if (previewScopeRef.current !== scope) return;
    setStatementPreview(null);
    resetLineItemPaging();
    setLineItemCountVersion(version => version + 1);
    reloadProcessedPayroll();
    try {
      const snapshot = await getDocFromServer(doc(db, "companies", recentlySelectedCompany, "technicianPayLineItems", lineItemId));
      if (previewScopeRef.current !== scope) return;
      const updated = snapshot.data();
      if (!updated) throw new Error("Updated payroll line is unavailable.");
      setDetailLineItem(current => current?.id === item.id ? { ...updated, id: lineItemId } : current);
      setActionNotice(noPay ? "Pay saved. The stop has no payable line."
        : updated.calculationStatus === "needsReview" ? "Pay saved. This line still needs review." : "Pay updated. Review the line before approving it.");
    } catch {
      if (previewScopeRef.current !== scope) return;
      setDetailLineItem(current => current?.id === item.id ? null : current);
      setActionNotice("Pay saved. Reopen the line to see the updated pay.");
    }
  });

  const refreshLineDetail = recalculate => runLineReviewAction("refresh-line-detail", async () => {
    const { id } = detailLineItem;
    const scope = previewScopeKey;
    const lineRef = doc(db, "companies", recentlySelectedCompany, "technicianPayLineItems", id);
    const readLine = async () => {
      const snapshot = await getDocFromServer(lineRef);
      const item = snapshot.data();
      if (!item || (item.companyId && item.companyId !== recentlySelectedCompany)) {
        throw new Error("This payroll line is no longer available. Close the detail and reload the payroll list.");
      }
      return { ...item, id };
    };
    let current = await readLine();
    let result;
    if (recalculate && canManagePayroll && current.serviceStopId && payrollLineNeedsReview(current)) {
      result = await technicianWorkflow("refreshServiceStopPayroll", {
        companyId: recentlySelectedCompany, serviceStopId: current.serviceStopId,
      });
      current = await readLine();
    }
    if (previewScopeRef.current === scope) {
      setDetailLineItem(item => item?.id === id ? current : item);
      setStatementPreview(null);
      reloadProcessedPayroll();
    }
    if (result?.payrollDisabled) return "Payroll is disabled for this company. Open payroll setup to review the setting.";
    if (isLineItemVoided(current)) return "This line was voided. Check the payroll list for any replacement.";
    return payrollLineNeedsReview(current) ? "This line still needs review. See the reason above." : "Payroll line updated.";
  });

  const clearLineFromDetail = () => runLineReviewAction("clear-line-detail", async () => {
    if (!canManagePayroll || !canClearZeroTask(detailLineItem)) throw new Error("This line is no longer eligible for $0 task clearance.");
    await clearZeroTaskLines([detailLineItem]);
    return "Task cleared. No additional pay is due.";
  });

  const disabledLineActions = item => {
    const canClear = canClearZeroTask(item);
    const reviewReason = payrollLineReviewReason(item);
    const reviewDetail = reviewReason ? ` ${reviewReason}` : "";
    const lockReason = isEmployeeClockEarning(item) ? "Review this earning in Payroll Periods."
      : item.payStatementId ? "Manage this line through its pay statement."
      : item.exportBatchId ? "This payroll line has already been exported." : "";
    const unavailable = savingAction ? "Wait for the current payroll action to finish."
      : !permissionsReady ? "Payroll permissions are still loading. Please wait."
      : !canManagePayroll ? "You need Manage Payroll access to update this line item." : "";
    const approval = unavailable || (canClear ? zeroTaskPermissionReason
      : isLineItemPaid(item) ? "This line item has already been paid."
      : isLineItemVoided(item) ? "This line item has been voided and cannot be approved."
      : isLineItemApproved(item) ? "This line item has already been approved."
      : isTaskPayLine(item) ? "Task earnings were retired. Review this historical line before making any adjustment."
      : lockReason || (item.calculationStatus === "needsReview" ? `Resolve this line item's payroll review before approving it.${reviewDetail}` : ""));
    const payment = unavailable || (isLineItemPaid(item) ? "This line item has already been paid."
      : isLineItemVoided(item) ? "This line item has been voided and cannot be marked paid."
      : canClear ? "$0 tasks do not require payment. Use Clear $0 to remove this task from the queue."
      : !isLineItemApproved(item) && isTaskPayLine(item) ? "Task earnings were retired. Review this historical line before making any adjustment."
      : lockReason || (item.calculationStatus === "needsReview" ? `Resolve this line item's payroll review before marking it paid.${reviewDetail}` : ""));
    return { approvalDisabledReason: approval, paymentDisabledReason: payment };
  };

  const openCandidateStatementDetail = (group) => {
    setShowZeroAmountStatementLines(false);
    setDetailStatement({ type: "candidate", group });
  };

  const openStatementDetail = async (statement) => {
    const loadId = ++statementDetailLoadRef.current;
    const scope = previewScopeKey;
    const currentLoad = () => statementDetailLoadRef.current === loadId && previewScopeRef.current === scope;
    setShowZeroAmountStatementLines(false);
    setDetailStatement({
      type: "statement",
      statement,
      lineItems: lineItemsForStatement(statement),
      loadingLineItems: true,
    });

    try {
      const root = ["companies", recentlySelectedCompany];
      const [latest, linked] = await Promise.all([
        getDoc(doc(db, ...root, "technicianPayStatements", statement.id)),
        getDocs(query(collection(db, ...root, "technicianPayLineItems"), where("payStatementId", "==", statement.id))),
      ]);
      if (!currentLoad()) return;
      if (!latest.exists()) throw new Error("This pay statement no longer exists.");
      const fresh = { ...latest.data(), id: statement.id };
      const linesById = new Map(linked.docs.map(row => [row.id, { ...row.data(), id: row.id }]));
      const missingLineIds = (fresh.lineItemIds || []).filter(id => !linesById.has(id));
      const fetchedLines = await fetchLineItemsByIds(missingLineIds);
      if (!currentLoad()) return;
      fetchedLines.forEach(item => linesById.set(item.id, item));
      const nextLines = [...linesById.values()].sort(sortStatementLinesByDate);
      setStatements(items => items.map(item => item.id === statement.id ? fresh : item));
      setDetailStatement(current => current?.type === "statement" && current.statement.id === statement.id
        ? { ...current, statement: fresh, lineItems: nextLines, loadingLineItems: false, lineLoadFailed: missingLineIds.some(id => !linesById.has(id)) }
        : current);
    } catch (err) {
      if (!currentLoad()) return;
      console.error("Error loading statement line items:", err);
      setDetailStatement((current) =>
        current?.type === "statement" && current?.statement?.id === statement.id
          ? { ...current, loadingLineItems: false, lineLoadFailed: true }
          : current
      );
    }
  };

  const closeStatementDetail = () => {
    if (savingAction) return;
    statementDetailLoadRef.current += 1;
    setDetailStatement(null);
    setShowZeroAmountStatementLines(false);
  };

  const renderStatementLineItemsTable = (items, emptyMessage, onEdit, editing) => (
    <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
      <table className="min-w-full divide-y divide-slate-200 text-sm">
        <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
          <tr>
            <th className="px-4 py-3">Date</th>
            <th className="px-4 py-3">Work</th>
            <th className="px-4 py-3">Customer</th>
            <th className="px-4 py-3">Status</th>
            <th className="px-4 py-3 text-right">Amount</th>
            {onEdit && <th className="px-4 py-3 text-right">Actions</th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {items.length === 0 ? (
            <tr>
              <td colSpan={onEdit ? 6 : 5} className="px-4 py-6 text-center text-slate-500">{emptyMessage}</td>
            </tr>
          ) : items.map((item) => (
            <tr key={item.id} className="even:bg-slate-50/70">
              <td className="whitespace-nowrap px-4 py-3 text-slate-600">{shortDate(statementLineDate(item))}</td>
              <td className="px-4 py-3 text-slate-700">
                <div className="font-medium text-slate-900">{displayWorkTitle(item)}</div>
                <div className="text-xs text-slate-500">{item.payrollSource === "statementCustom" ? "Custom item"
                  : item.statementLineDescription ? "Manually edited" : `${rateTypeLabel(item)} · ${Number(item.quantity || 0)} ${item.quantityUnit || "each"}`}</div>
                {item.locationPayAdjustment && item.notes && <div className="mt-1 text-xs text-slate-600">{item.notes}</div>}
              </td>
              <td className="px-4 py-3 text-slate-600">{statementLineCustomerLabel(item) || "-"}</td>
              <td className="whitespace-nowrap px-4 py-3"><StatusPill status={isLineItemPaid(item) ? "paid" : item.calculationStatus} /></td>
              <td className="whitespace-nowrap px-4 py-3 text-right font-semibold tabular-nums text-slate-900">{moneyFromCents(item.totalAmountCents)}</td>
              {onEdit && <td className="px-4 py-3">
                {!isLineItemVoided(item) && <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => onEdit("editLineItem", item)} aria-label={`Edit ${displayWorkTitle(item)}`}
                    disabled={Boolean(editing || savingAction)} className="rounded px-2 py-1 text-xs font-semibold text-blue-700 hover:bg-blue-50 disabled:opacity-50">Edit</button>
                  <button type="button" onClick={() => onEdit("removeLineItem", item)} aria-label={`Remove ${displayWorkTitle(item)}`}
                    disabled={Boolean(editing || savingAction)} className="rounded px-2 py-1 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50">Remove</button>
                </div>}
              </td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  const renderLineItems = () => {
    return (
      <div className="grid gap-4">
        <section className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <div className="grid gap-3 lg:grid-cols-[minmax(10rem,14rem)_minmax(10rem,14rem)_minmax(14rem,1fr)_auto] lg:items-end">
            <label className="text-sm font-semibold text-slate-700">
              Technician
              <select
                value={lineItemFilters.technicianId}
                onChange={(event) => updateLineItemFilter("technicianId", event.target.value)}
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm"
              >
                <option value="">All Technicians</option>
                {companyUsers.map((worker) => {
                  const workerId = worker.userId || worker.id || worker.docId || "";
                  if (!workerId) return null;
                  return (
                    <option key={workerId} value={workerId}>
                      {worker.userName || worker.name || worker.displayName || "Technician"}
                    </option>
                  );
                })}
              </select>
            </label>
            <label className="text-sm font-semibold text-slate-700">
              Status
              <select
                value={lineItemFilters.status}
                onChange={(event) => updateLineItemFilter("status", event.target.value)}
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm"
              >
                {lineItemStatusFilterOptions.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
            </label>
            <label className="text-sm font-semibold text-slate-700">
              Search
              <input
                type="search"
                value={lineItemFilters.search}
                onChange={(event) => setLineItemFilters((filters) => ({ ...filters, search: event.target.value }))}
                placeholder="Worker, customer, work, reference"
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm"
              />
            </label>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <span className="rounded-md bg-slate-100 px-3 py-2 text-sm font-semibold text-slate-700">
                {lineItemCountError ? `Page ${lineItemPage + 1} · total unavailable`
                  : `Page ${lineItemTotalCount === 0 ? 0 : lineItemPage + 1} of ${lineItemTotalCount === null ? "…" : Math.ceil(lineItemTotalCount / LINE_ITEMS_PAGE_SIZE)}`}
              </span>
              <span className="rounded-md bg-slate-100 px-3 py-2 text-sm font-semibold text-slate-700">
                {visibleLineItems.length} / {LINE_ITEMS_PAGE_SIZE}
              </span>
              <PayrollActionButton
                type="button"
                onClick={goToPreviousLineItemPage}
                disabledReason={lineItemPage === 0 ? "You are already on the first page." : ""}
                className="rounded-md border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Previous
              </PayrollActionButton>
              <PayrollActionButton
                type="button"
                onClick={goToNextLineItemPage}
                disabledReason={!lineItemHasNextPage ? "There are no more payroll line items for these filters and dates." : ""}
                className="rounded-md border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Next
              </PayrollActionButton>
            </div>
          </div>
          {lineItemFilters.search.trim() ? <p className="mt-3 text-xs text-slate-500">Search filters this page. Page totals use the selected dates, technician, and status.</p> : null}
        </section>

        {clearableZeroTasks.length > 0 ? (
          <section aria-label="Clear zero-dollar payroll tasks" className="rounded-lg border border-amber-200 bg-amber-50 p-4">
            <h2 className="text-lg font-bold text-slate-900">Clear $0 payroll tasks</h2>
            <p className="mt-1 font-semibold text-slate-900">{clearableZeroTasks.length} $0 task line(s) on this page</p>
            <p className="mt-2 text-sm text-slate-700">Click the button below, then confirm, to remove these $0 pay lines from the payroll queue. Completed tasks and payroll history stay saved.</p>
            <p className="mt-1 text-sm text-slate-700">Use this review for historical zero-dollar task entries.</p>
            <div className="mt-4">
              <PayrollActionButton type="button" onClick={() => clearZeroTasks(clearableZeroTasks)}
                disabledReason={zeroTaskDisabledReason}
                className="rounded-md bg-amber-700 px-5 py-3 text-sm font-bold text-white hover:bg-amber-800 disabled:opacity-50">
                {savingAction === "clear-zero-tasks" ? "Clearing" : "Clear $0 tasks on page"}
              </PayrollActionButton>
              {zeroTaskDisabledReason ? <p role="status" className="mt-2 text-sm font-semibold text-amber-900">{zeroTaskDisabledReason}</p> : null}
            </div>
          </section>
        ) : null}

        {lineItems.length === 0 ? (
          <div className="rounded-lg border border-slate-200 bg-white p-8 text-center text-slate-500">No payroll line items found for this date range.</div>
        ) : visibleLineItems.length === 0 ? (
          <div className="rounded-lg border border-slate-200 bg-white p-8 text-center text-slate-500">No payroll line items match the current filters on this page.</div>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Worker</th>
                  <th className="px-4 py-3">Work</th>
                  <th className="px-4 py-3">Customer</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Amount</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visibleLineItems.map((item) => {
                  const canClear = canClearZeroTask(item);
                  const { approvalDisabledReason, paymentDisabledReason } = disabledLineActions(item);

                  return (
                    <tr key={item.id}>
                      <td className="whitespace-nowrap px-4 py-3 text-slate-600">{shortDate(item.completedDate)}</td>
                      <td className="whitespace-nowrap px-4 py-3 font-semibold text-slate-900">{item.technicianName || "Worker"}</td>
                      <td className="px-4 py-3 text-slate-700">
                        <div className="font-medium">{displayWorkTitle(item)}</div>
                        <div className="text-xs text-slate-500">{rateTypeLabel(item)} · {Number(item.quantity || 0)} {item.quantityUnit || "each"}</div>
                        {item.locationPayAdjustment && item.notes && <div className="mt-1 text-xs text-slate-600">{item.notes}</div>}
                        {item.paymentReference ? <div className="mt-1 text-xs text-slate-500">Ref: {item.paymentReference}</div> : null}
                      </td>
                      <td className="px-4 py-3 text-slate-600">{item.customerName || item.serviceLocationAddress || "-"}</td>
                      <td className="whitespace-nowrap px-4 py-3"><StatusPill status={payrollLineStatus(item)} /></td>
                      <td className="whitespace-nowrap px-4 py-3 text-right font-semibold text-slate-900">{moneyFromCents(item.totalAmountCents)}</td>
                      <td className="whitespace-nowrap px-4 py-3">
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setDetailLineItem(item)}
                            className="rounded-md border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-100"
                          >
                            Inspect
                          </button>
                          <PayrollActionButton
                            type="button"
                            onClick={() => approveLineItem(item)}
                            disabledReason={approvalDisabledReason}
                            className={canClear ? "rounded-md bg-amber-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-amber-800 disabled:cursor-not-allowed disabled:opacity-50" : "rounded-md border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"}
                          >
                            {savingAction === `approve-line-${item.id}` ? "Saving" : canClear ? "Clear $0" : "Approve"}
                          </PayrollActionButton>
                          <PayrollActionButton
                            type="button"
                            onClick={() => openPaymentModal("lineItem", item)}
                            disabledReason={paymentDisabledReason}
                            className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            Mark Paid
                          </PayrollActionButton>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    );
  };

  const renderStatementPreviews = () => {
    const previewEnd = dateFromValue(statementGenerationInfo.lastPreviewEndDateExclusive);
    return (
      <section id="statement-previews" tabIndex={-1} className="scroll-mt-4 rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-3 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 className="text-lg font-bold text-slate-900">Statement Previews</h2>
            <p className="mt-1 text-sm text-slate-500">Generate previews to collect all approved, unpaid pay items across the selected dates and technician. Review them before creating statements.</p>
          </div>
          {statementCandidateGroups.length > 0 ? <button
            type="button"
            onClick={createAllCandidateStatements}
            disabled={!canManagePayroll || Boolean(savingAction)}
            className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {savingAction.startsWith("create-statement") ? "Creating" : "Create Listed Statements"}
          </button> : null}
        </div>

        <div className="mb-4 grid gap-3 sm:grid-cols-3">
          <label className="text-sm font-semibold text-slate-700">
            Preview start date
            <input type="date" value={startDate} onChange={event => { resetLineItemPaging(); setStartDate(event.target.value); }}
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm" />
          </label>
          <label className="text-sm font-semibold text-slate-700">
            Preview end date
            <input type="date" value={endDate} onChange={event => { resetLineItemPaging(); setEndDate(event.target.value); }}
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm" />
          </label>
          <label className="text-sm font-semibold text-slate-700">
            Preview technician
            <select value={previewTechnicianId} onChange={event => setPreviewTechnicianId(event.target.value)}
              disabled={Boolean(savingAction)} className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm disabled:opacity-50">
              <option value="">All Technicians</option>
              {companyUsers.map(worker => {
                const id = worker.userId || worker.id || worker.docId;
                return id ? <option key={id} value={id}>{worker.userName || worker.name || worker.displayName || "Technician"}</option> : null;
              })}
            </select>
          </label>
        </div>
        <dl className="mb-4 grid gap-4 rounded-lg bg-slate-50 p-4 text-sm sm:grid-cols-2">
          <div role="group" aria-label="Last previews generated"><dt className="font-semibold text-slate-600">Last previews generated</dt>
            <dd className="mt-1 text-slate-900">{statementGenerationInfo.loadError ? "Could not load generation dates" : readableDateTime(statementGenerationInfo.lastPreviewGeneratedAt)}</dd>
            {statementGenerationInfo.lastPreviewStartDate && previewEnd ? <dd className="mt-1 text-xs text-slate-500">{shortDate(statementGenerationInfo.lastPreviewStartDate)} – {shortDate(new Date(previewEnd.getTime() - 1))} · {statementGenerationInfo.lastPreviewTechnicianId ? workerName(statementGenerationInfo.lastPreviewTechnicianId) : "All technicians"}</dd> : null}
            {statementGenerationInfo.lastPreviewSummary ? (
              <dd className="mt-3">
                <dl className="grid grid-cols-3 gap-3">
                  <div><dt className="text-xs text-slate-500">Technicians</dt><dd className="mt-1 text-base font-bold tabular-nums text-slate-900">{statementGenerationInfo.lastPreviewSummary.technicianCount}</dd></div>
                  <div><dt className="text-xs text-slate-500">Total pay</dt><dd className="mt-1 break-words text-base font-bold tabular-nums text-slate-900">{moneyFromCents(statementGenerationInfo.lastPreviewSummary.totalAmountCents)}</dd></div>
                  <div><dt title="Unique service stops linked to the generated pay items." className="text-xs text-slate-500">Stops</dt><dd className="mt-1 text-base font-bold tabular-nums text-slate-900">{statementGenerationInfo.lastPreviewSummary.stopCount}</dd></div>
                </dl>
              </dd>
            ) : statementGenerationInfo.lastPreviewGeneratedAt ? <dd className="mt-2 text-xs text-slate-500">Generate previews again to record a summary.</dd> : null}
          </div>
          <div><dt className="font-semibold text-slate-600">Last statement created</dt>
            <dd className="mt-1 text-slate-900">{statementGenerationInfo.loadError ? "Could not load generation dates" : readableDateTime(statementGenerationInfo.lastStatementsGeneratedAt)}</dd>
          </div>
        </dl>
        <div className="mb-3 flex flex-wrap gap-2">
          <PayrollActionButton
            type="button"
            onClick={approveAllLineItems}
            disabledReason={approveAllDisabledReason}
            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-bold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {savingAction === "approve-all-lines" ? "Approving" : "Approve All"}
          </PayrollActionButton>
          <PayrollActionButton
            type="button"
            onClick={generateStatementPreviews}
            disabledReason={statementGenerationDisabledReason}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-bold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {savingAction === "generate-statement-previews" ? "Generating Previews" : "Generate Previews"}
          </PayrollActionButton>
        </div>
        <p className="mb-4 text-xs text-slate-600">Approve All covers the selected dates and technician across every page. Items that need review stay unapproved.</p>
        {statementCandidateGroups.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-8 text-center text-slate-600">
            {!activeStatementPreview ? "Previews have not been generated for this selection. Click Generate Previews and confirm to begin."
              : activeStatementPreview.lineCount > 0 ? "All generated previews have been created. Generate previews again to check for newly approved pay."
                : "No eligible approved, unpaid pay items were found for this selection."}
          </div>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-3">Technician</th>
                  <th className="px-4 py-3">Period</th>
                  <th className="px-4 py-3">Line Items</th>
                  <th className="px-4 py-3 text-right">Ready Total</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {statementCandidateGroups.map((group) => (
                  <tr key={group.key}>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-900">{group.technicianName}</div>
                      <div className="text-xs text-slate-500">{statusLabel(group.workerType)}</div>
                      {group.partCount > 1 ? <div className="mt-1 text-xs text-slate-500">Part {group.part} of {group.partCount}</div> : null}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-slate-600">{shortDate(startDate)} - {shortDate(endDate)}</td>
                    <td className="px-4 py-3 text-slate-600">{group.lineItems.length} approved unpaid line item(s)</td>
                    <td className="whitespace-nowrap px-4 py-3 text-right font-semibold text-slate-900">{moneyFromCents(group.subtotalCents)}</td>
                    <td className="whitespace-nowrap px-4 py-3">
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => openCandidateStatementDetail(group)}
                          className="rounded-md border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-100"
                        >
                          Inspect
                        </button>
                        <button
                          type="button"
                          onClick={() => createStatementForGroup(group)}
                          disabled={!canManagePayroll || Boolean(savingAction)}
                          className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {savingAction === `create-statement-${group.key}` ? "Creating" : "Create"}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    );
  };

  const renderStatementList = () => (
    <section aria-labelledby={statementListHeadingId}>
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
          <h2 id={statementListHeadingId} className="text-lg font-bold text-slate-900">{isStatementHistory ? "Paid Statements" : "Outstanding Statements"}</h2>
          <p className="text-sm text-slate-500">
            Showing {visibleStatements.length} of {statementsForTab.length} statement{statementsForTab.length === 1 ? "" : "s"}.
          </p>
        </div>
        {!isStatementHistory && <Link to={tabLocation("statementHistory")}
          className="shrink-0 pt-1 text-sm font-semibold text-blue-700 underline underline-offset-2 hover:text-blue-900">
          See Statement History
        </Link>}
      </div>

      <div className="mb-4 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <div className={`grid gap-3 lg:items-end ${isStatementHistory ? "lg:grid-cols-[minmax(10rem,14rem)_minmax(14rem,1fr)_minmax(12rem,16rem)]" : "lg:grid-cols-[minmax(10rem,14rem)_minmax(10rem,14rem)_minmax(14rem,1fr)_minmax(12rem,16rem)]"}`}>
          <label className="text-sm font-semibold text-slate-700">
            Technician
            <select
              value={statementFilters.technicianId}
              onChange={(event) => updateStatementFilter("technicianId", event.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm"
            >
              <option value="">All Technicians</option>
              {companyUsers.map((worker) => {
                const workerId = worker.userId || worker.id || worker.docId || "";
                if (!workerId) return null;
                return (
                  <option key={workerId} value={workerId}>
                    {worker.userName || worker.name || worker.displayName || "Technician"}
                  </option>
                );
              })}
            </select>
          </label>
          {!isStatementHistory && <label className="text-sm font-semibold text-slate-700">
            Status
            <select
              value={statementFilters.status}
              onChange={(event) => updateStatementFilter("status", event.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm"
            >
              {statementStatusFilterOptions.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </label>}
          <label className="text-sm font-semibold text-slate-700">
            Search
            <input
              type="search"
              value={statementFilters.search}
              onChange={(event) => updateStatementFilter("search", event.target.value)}
              placeholder="Statement, worker, payment ref, notes"
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm"
            />
          </label>
          <label className="text-sm font-semibold text-slate-700">
            Sort
            <select
              value={statementSortOptionValue(statementSort)}
              onChange={(event) => setStatementSort(parseStatementSortOption(event.target.value, initialStatementSort))}
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm"
            >
              {statementSortOptions.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </label>
        </div>
        {activeStatementFilterCount > 0 || statementSortOptionValue(statementSort) !== statementSortOptionValue(initialStatementSort) ? (
          <div className="mt-3 flex justify-end">
            <button type="button" onClick={clearStatementFilters}
              className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100">
              Clear Filters
            </button>
          </div>
        ) : null}
      </div>

      {statementsForTab.length === 0 ? (
        <div className="rounded-lg border border-slate-200 bg-white p-8 text-center text-slate-500">
          {isStatementHistory ? "No paid statements for this pay period." : "No outstanding statements."}
        </div>
      ) : visibleStatements.length === 0 ? (
        <div className="rounded-lg border border-slate-200 bg-white p-8 text-center text-slate-500">No pay statements match the current filters.</div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
              <tr>
                <SortableHeader label="Statement" sortKey="statementReference" activeSort={statementSort} onSort={handleStatementSort} />
                <SortableHeader label="Technician" sortKey="technicianName" activeSort={statementSort} onSort={handleStatementSort} />
                <SortableHeader label="Period" sortKey="startDate" activeSort={statementSort} onSort={handleStatementSort} />
                <SortableHeader label="Status" sortKey="status" activeSort={statementSort} onSort={handleStatementSort} />
                <SortableHeader label="Line Items" sortKey="lineItems" activeSort={statementSort} onSort={handleStatementSort} align="right" />
                <SortableHeader label="Total" sortKey="totalCents" activeSort={statementSort} onSort={handleStatementSort} align="right" />
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visibleStatements.map((statement) => {
                const isApproved = isStatementApproved(statement);
                const linkedLineCount = statementLinkedLineCount(statement, lineItems);

                return (
                  <tr key={statement.id}>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-900">{statement.statementReference || "Draft Statement"}</div>
                      {statement.paymentReference ? <div className="text-xs text-slate-500">Payment ref: {statement.paymentReference}</div> : null}
                    </td>
                    <td className="px-4 py-3 text-slate-600">{statement.technicianName || "Technician"}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-slate-600">{shortDate(statement.startDate)} - {shortDate(statement.endDate)}</td>
                    <td className="whitespace-nowrap px-4 py-3"><StatusPill status={normalizedStatementStatus(statement)} /></td>
                    <td className="whitespace-nowrap px-4 py-3 text-right text-slate-600">{linkedLineCount}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-right font-semibold text-slate-900">{moneyFromCents(statement.totalCents)}</td>
                    <td className="whitespace-nowrap px-4 py-3">
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => openStatementDetail(statement)}
                          className="rounded-md border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-100"
                        >
                          Inspect
                        </button>
                        {!isStatementHistory && <>
                          <button
                            type="button"
                            onClick={() => approveStatement(statement)}
                            disabled={!canManagePayroll || isApproved || isEmptyRevisedStatement(statement) || Boolean(savingAction)}
                            className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {savingAction === `approve-statement-${statement.id}` ? "Saving" : "Approve"}
                          </button>
                          <button
                            type="button"
                            onClick={() => openPaymentModal("statement", statement)}
                            disabled={!canManagePayroll || isEmptyRevisedStatement(statement) || Boolean(savingAction)}
                            className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            Mark Paid
                          </button>
                        </>}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );

  const renderStatementDetailModal = () => {
    if (!detailStatement) return null;

    const detail = detailStatement;
    const summary = statementDetailSummary(detail);
    const zeroAmountLines = summary.lines.filter((item) => Number(item.totalAmountCents || 0) === 0);
    const visibleStatementLines = showZeroAmountStatementLines
      ? summary.lines
      : summary.lines.filter((item) => Number(item.totalAmountCents || 0) !== 0);
    const hiddenZeroLineCount = summary.lines.length - visibleStatementLines.length;
    const lineItemCountLabel = hiddenZeroLineCount > 0
      ? `${visibleStatementLines.length} shown / ${summary.lines.length} total`
      : summary.lines.length;
    const lineItemsEmptyMessage = hiddenZeroLineCount > 0
      ? "0 amount line items are hidden."
      : "No line items found.";
    const isCandidate = detail.type === "candidate";
    const statement = detail.statement || {};
    const group = detail.group || {};
    const statementPeriod = `${shortDate(summary.startDate)} – ${shortDate(summary.endDate)}`;
    const workHistoryScope = isCandidate ? { audience: "payroll", technicianId: group.technicianId,
      startDateMillis: group.scope.startDateMillis, endDateExclusiveMillis: group.scope.endDateExclusiveMillis }
      : { audience: "payroll", statementId: statement.id };
    const isPaid = !isCandidate && isStatementPaid(statement);
    const isApproved = !isCandidate && isStatementApproved(statement);
    const getStatement = () => ({
      reference: isCandidate ? "" : statement.statementReference || (statement.statementNumber ? `Paysheet #${statement.statementNumber}` : ""),
      preview: isCandidate,
      companyName: recentlySelectedCompanyName || statement.companyName,
      technicianName: summary.technicianName,
      period: `${shortDate(summary.startDate)} - ${shortDate(summary.endDate)}`,
      status: isCandidate ? "Preview" : isPaid && summary.status === "paid" ? "Recorded paid" : statusLabel(summary.status),
      subtotalCents: summary.subtotalCents,
      adjustmentCents: summary.adjustmentCents,
      totalCents: summary.totalCents,
      paidDate: statement.paidAt ? shortDate(statement.paidAt) : "",
      paymentReference: statement.paymentReference || statement.externalReferenceId
        ? displayReferenceValue(statement.paymentReference || statement.externalReferenceId, "Payment recorded") : "",
      notes: statement.notes,
      paidNotes: statement.paidNotes,
      lines: summary.lines.filter(item => !isLineItemVoided(item)).map(item => ({
        date: shortDate(statementLineDate(item)),
        title: displayWorkTitle(item),
        customer: statementLineCustomerLabel(item),
        detail: item.locationPayAdjustment ? item.notes : undefined,
        status: isLineItemPaid(item) ? "Recorded paid" : statusLabel(item.calculationStatus),
        amountCents: item.totalAmountCents,
      })),
    });
    const canEditItems = !isCandidate && canManagePayroll && canReviseStatement(statement) && !detail.loadingLineItems &&
      !detail.lineLoadFailed && !summary.lines.some(item => isLineItemPaid(item) || item.exportBatchId);
    const statementActionsDisabled = !canManagePayroll || Boolean(savingAction || detail.editor || detail.loadingLineItems || detail.lineLoadFailed) || isEmptyRevisedStatement(statement);
    const openLineEditor = (action, item, position = "top") => setDetailStatement(current => ({ ...current,
      editor: { action, item, position, title: item ? displayWorkTitle(item) : "" } }));
    const closeLineEditor = () => setDetailStatement(current => ({ ...current, editor: null }));
    const saveLineEditor = change => saveStatementAction(statement, change, "save-statement-item");
    const removingLine = detail.editor?.action === "removeLineItem";
    const editorAtBottom = detail.editor?.position === "bottom";
    const lineItemForm = detail.editor && !removingLine && (
      <StatementLineItemForm editor={detail.editor} saving={Boolean(savingAction)} resetsApproval={isApproved}
        defaultDate={isoDate(detail.editor.item ? statementLineDate(detail.editor.item) : statement.endDate)}
        loadCustomers={loadStatementCustomers} onCancel={closeLineEditor} onSave={saveLineEditor} />
    );
    const addCustomItemButton = position => canEditItems && (
      <button type="button" onClick={() => openLineEditor("addLineItem", undefined, position)}
        disabled={Boolean(detail.editor || savingAction)}
        className="rounded-md border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-50">
        Add Custom Item
      </button>
    );
    const createActionKey = `create-statement-${group.key}`;

    return (
      <Dialog open onClose={closeStatementDetail} className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
        <DialogPanel className={`company-theme flex max-h-[90vh] w-full flex-col overflow-hidden rounded-xl bg-white shadow-xl ${detail.showWorkHistory ? "payroll-statement-expanded" : "max-w-7xl"}`}>
          <div className="flex shrink-0 flex-col gap-4 border-b border-slate-200 bg-white p-5 lg:flex-row lg:items-start lg:justify-between">
            <div>
              <p className="text-xs font-bold uppercase tracking-wide text-blue-700">
                {isCandidate ? "Statement Preview" : "Statement Detail"}
              </p>
              <DialogTitle as="h2" className="mt-1 text-xl font-bold text-slate-900">{summary.title}</DialogTitle>
              <p className="mt-1 text-sm text-slate-500">
                {summary.technicianName} · {statementPeriod}
              </p>
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <DownloadPayStatementButton disabled={Boolean(savingAction || detail.loadingLineItems || detail.lineLoadFailed)} getStatement={getStatement} />
              <button type="button" aria-expanded={Boolean(detail.showWorkHistory)}
                aria-controls={detail.showWorkHistory ? statementWorkHistoryId : undefined}
                onClick={() => setDetailStatement(current => ({ ...current, showWorkHistory: !current.showWorkHistory }))}
                className={workspaceButtonClass({ active: detail.showWorkHistory })}>
                <IoTimeOutline aria-hidden="true" />
                {detail.showWorkHistory ? "Hide Work History" : "Show Work History"}
              </button>
              {isCandidate ? (
                <button
                  type="button"
                  onClick={() => createStatementForGroup(group)}
                  disabled={!canManagePayroll || Boolean(savingAction)}
                  className="rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {savingAction === createActionKey ? "Creating" : "Create Statement"}
                </button>
              ) : !isPaid && (
                <>
                  <button
                    type="button"
                    onClick={() => approveStatement(statement)}
                    disabled={statementActionsDisabled || isApproved}
                    className="rounded-md border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {savingAction === `approve-statement-${statement.id}` ? "Saving" : "Approve Statement"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowZeroAmountStatementLines(false);
                      setDetailStatement(null);
                      openPaymentModal("statement", statement);
                    }}
                    disabled={statementActionsDisabled}
                    className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Mark Paid
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={closeStatementDetail}
                disabled={Boolean(savingAction)}
                className="rounded-md px-3 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-100 disabled:opacity-50"
              >
                Close
              </button>
            </div>
          </div>

          <div className={`overflow-y-auto ${detail.showWorkHistory ? "payroll-statement-columns" : ""}`}>
            {detail.showWorkHistory && <aside className="payroll-statement-history">
              <StatementWorkHistory id={statementWorkHistoryId} companyId={recentlySelectedCompany} scope={workHistoryScope} period={statementPeriod} />
            </aside>}
          <div className="payroll-statement-main p-5">
            <div className="grid gap-3 sm:grid-cols-2">
              <DetailField label="Status"><StatusPill status={summary.status} /></DetailField>
              <DetailField label="Line Items">{lineItemCountLabel}</DetailField>
            </div>

            {!isCandidate && !detail.loadingLineItems && <StatementNotes
              key={statement.id}
              notes={statement.notes ?? ""}
              canEdit={canManagePayroll && !isStatementVoided(statement)}
              disabled={Boolean(savingAction)}
              saving={savingAction === "save-statement-notes"}
              onSave={(notes, previousNotes) => saveStatementNotes(statement, notes, previousNotes)}
            />}

            <div className="mt-5 grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_19rem]">
              <PayStatementDailySummary
                lines={summary.lines}
                subtotalCents={summary.subtotalCents}
                adjustmentCents={summary.adjustmentCents}
                totalCents={summary.totalCents}
                loading={detail.loadingLineItems}
                expectedLineCount={statement.lineItemIds?.length || 0}
              />
              <div className="min-w-0">
                {!detail.loadingLineItems && !detail.lineLoadFailed && <PayStatementPayTypeSummary
                  lines={summary.lines.filter(item => !isLineItemVoided(item))}
                  adjustmentCents={summary.adjustmentCents}
                  totalCents={summary.totalCents}
                />}
                <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-base font-bold text-slate-900">Line Items</h3>
                    {!isPaid && <p className="mt-1 text-sm text-slate-500">
                      Review each payroll line before {isCandidate ? "creating" : "approving"} this statement.
                    </p>}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {zeroAmountLines.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowZeroAmountStatementLines((value) => !value)}
                        className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        {showZeroAmountStatementLines ? "Hide 0 Amount Line Items" : "Show 0 Amount Line Items"}
                      </button>
                    )}
                    {addCustomItemButton("top")}
                  </div>
                </div>
                {detail.lineLoadFailed && <p role="alert" className="mb-3 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
                  Some statement items could not be loaded. Close and reopen the statement to try again.
                </p>}
                {detail.loadingLineItems && <div className="mb-3"><PayLoading>Loading statement line items…</PayLoading></div>}
                {!editorAtBottom && lineItemForm}
                {renderStatementLineItemsTable(visibleStatementLines, lineItemsEmptyMessage, canEditItems ? openLineEditor : null, detail.editor)}
                {editorAtBottom ? <div className="mt-3">{lineItemForm}</div> : (
                  canEditItems && <div className="mt-3 flex justify-end">{addCustomItemButton("bottom")}</div>
                )}
              </div>
            </div>

            {!isCandidate ? (
              <div className="mt-5 grid gap-4 lg:grid-cols-2">
                <div className="rounded-lg border border-slate-200 bg-white p-4">
                  <h3 className="text-sm font-bold uppercase tracking-wide text-slate-600">Statement Dates</h3>
                  <div className="mt-3 space-y-2 text-sm text-slate-700">
                    <p><span className="font-semibold">Created:</span> {debugDateTime(statement.createdAt)}</p>
                    <p><span className="font-semibold">Approved:</span> {debugDateTime(statement.approvedAt)}</p>
                    <p><span className="font-semibold">Paid:</span> {debugDateTime(statement.paidAt)}</p>
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 bg-white p-4">
                  <h3 className="text-sm font-bold uppercase tracking-wide text-slate-600">Payment</h3>
                  <div className="mt-3 space-y-2 text-sm text-slate-700">
                    <p><span className="font-semibold">Reference:</span> {displayReferenceValue(statement.paymentReference || statement.externalReferenceId || "-", "Payment recorded")}</p>
                    <p className="whitespace-pre-wrap break-words"><span className="font-semibold">Payment notes:</span> {statement.paidNotes || "-"}</p>
                  </div>
                </div>
              </div>
            ) : null}
          </div>
          </div>
        </DialogPanel>
        {removingLine && <StatementLineRemovalDialog editor={detail.editor} saving={Boolean(savingAction)} resetsApproval={isApproved}
          onCancel={closeLineEditor} onSave={saveLineEditor} />}
      </Dialog>
    );
  };

  const renderSettings = () => {
    const payrollIsEnabled = isPayrollEnabled(settingsForm);

    return (
    <form onSubmit={savePaySettings} className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex flex-col gap-3 border-b border-slate-100 pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-lg font-bold text-slate-900">Payroll Settings</h2>
          <p className="mt-1 text-sm text-slate-500">Turn payroll on or off and control the rules used for pay lines.</p>
        </div>
        <button
          type="submit"
          disabled={savingAction === "save-pay-settings"}
          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {savingAction === "save-pay-settings" ? "Saving" : "Save Settings"}
        </button>
      </div>

      <div className={`mt-5 rounded-lg border p-4 ${payrollIsEnabled ? "border-emerald-200 bg-emerald-50" : "border-slate-200 bg-slate-50"}`}>
        <label className="flex cursor-pointer items-start justify-between gap-4">
          <span>
            <span className="block text-sm font-bold text-slate-900">Payroll enabled</span>
            <span className="mt-1 block text-sm leading-6 text-slate-600">
              When off, new scheduled work will not estimate or generate technician payroll line items. Existing payroll history stays visible for review and statements.
            </span>
          </span>
          <span className={`relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition ${payrollIsEnabled ? "bg-emerald-600" : "bg-slate-300"}`}>
            <input
              type="checkbox"
              checked={payrollIsEnabled}
              onChange={(event) => setSettingsForm((form) => ({ ...form, payrollEnabled: event.target.checked }))}
              className="sr-only"
            />
            <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition ${payrollIsEnabled ? "left-5" : "left-0.5"}`} />
          </span>
        </label>
      </div>

      <div className="mt-5 rounded-lg border border-blue-100 bg-blue-50 p-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-blue-700">Quick Setup</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => applyPaySettingsPreset("production")}
            className="rounded-md bg-white px-3 py-2 text-sm font-semibold text-blue-700 shadow-sm hover:bg-blue-100"
          >
            Production Pay Defaults
          </button>
          <button
            type="button"
            onClick={() => applyPaySettingsPreset("hourly")}
            className="rounded-md bg-white px-3 py-2 text-sm font-semibold text-blue-700 shadow-sm hover:bg-blue-100"
          >
            Hourly Pay Defaults
          </button>
          <button
            type="button"
            onClick={() => applyPaySettingsPreset("hybrid")}
            className="rounded-md bg-white px-3 py-2 text-sm font-semibold text-blue-700 shadow-sm hover:bg-blue-100"
          >
            Hybrid Pay Defaults
          </button>
        </div>
      </div>

      <div className="mt-5 grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <label className="text-sm font-semibold text-slate-700">
          Pay mode
          <select
            value={settingsForm.payMode || "productionOnly"}
            onChange={(event) => setSettingsForm((form) => ({ ...form, payMode: event.target.value }))}
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
          >
            {payModeOptions.map((option) => <option key={option} value={option}>{statusLabel(option)}</option>)}
          </select>
        </label>
        <label className="text-sm font-semibold text-slate-700">
          Route pay source
          <select
            value={normalizePaySources(settingsForm).routePaySource}
            onChange={(event) => setSettingsForm((form) => ({ ...form, routePaySource: event.target.value }))}
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
          >
            {routePaySourceOptions.map((option) => <option key={option} value={option}>{statusLabel(option)}</option>)}
          </select>
        </label>
        <label className="text-sm font-semibold text-slate-700">
          Hourly pay source
          <select
            value={normalizePaySources(settingsForm).hourlyPaySource || "none"}
            onChange={(event) => setSettingsForm((form) => ({ ...form, hourlyPaySource: event.target.value }))}
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
          >
            {hourlyPaySourceOptions.map((option) => <option key={option} value={option}>{statusLabel(option)}</option>)}
          </select>
        </label>
        <label className="text-sm font-semibold text-slate-700">
          Default stacking
          <select
            value={settingsForm.defaultStackBehavior || "stackable"}
            onChange={(event) => setSettingsForm((form) => ({ ...form, defaultStackBehavior: event.target.value }))}
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
          >
            {stackBehaviorOptions.map((option) => <option key={option} value={option}>{statusLabel(option)}</option>)}
          </select>
        </label>
        <label className="text-sm font-semibold text-slate-700">
          Commercial Multi-BOW style
          <select
            value={settingsForm.commercialMultiBodyPayStyle || "singleCommercialRate"}
            onChange={(event) => setSettingsForm((form) => ({ ...form, commercialMultiBodyPayStyle: event.target.value }))}
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
          >
            {commercialMultiBodyPayStyleOptions.map((option) => <option key={option} value={option}>{statusLabel(option)}</option>)}
          </select>
        </label>
      </div>

      <div className="mt-5 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {[
          ["allowMultipleWorkTypesPerStop", "Multiple pay types per stop"],
          ["allowTechnicianRateOverrides", "Technician rate overrides"],
          ["allowManualPayAdjustments", "Manual pay adjustments"],
          ["payCommercialAsSeparateWorkType", "Commercial separate pay type"],
          ["paySpaAsSeparateWorkType", "Spa separate pay type"],
          ["payPerBodyOfWater", "Pay per body of water"],
          ["lockPayAfterApproval", "Lock after approval"],
          ["recalculateUnapprovedPayWhenRatesChange", "Recalculate unapproved pay"],
        ].map(([key, label]) => (
          <label key={key} className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-semibold text-slate-700">
            <span>{label}</span>
            <input
              type="checkbox"
              checked={Boolean(settingsForm[key])}
              onChange={(event) => setSettingsForm((form) => ({ ...form, [key]: event.target.checked }))}
              className="h-4 w-4"
            />
          </label>
        ))}
      </div>
    </form>
    );
  };

  const renderSetupOverview = () => {
    const flowSteps = [
      {
        title: "Schedule Stop",
        subtitle: "Route, job, or recurring stop",
        example: "Example: weekly pool route",
      },
      {
        title: "Pick Pay Type",
        subtitle: "The single base pay type for the stop",
        example: "Example: Route + Spa",
      },
      {
        title: "Technician Rate",
        subtitle: "Worker-specific pay for that type",
        example: "Example: Michael · $80",
      },
      {
        title: "Payroll Line",
        subtitle: "Review, approve, create statements, and mark paid",
        example: "Example: calculated line item",
      },
    ];

    return (
      <div className="grid gap-5">
        <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-col gap-1 border-b border-slate-100 pb-4">
            <h2 className="text-lg font-bold text-slate-900">Payroll Setup Flow</h2>
            <p className="text-sm text-slate-500">One scheduled stop becomes one or more payroll lines through this path.</p>
          </div>
          <div className="mt-5 grid gap-3 lg:grid-cols-5">
            {flowSteps.map((step, index) => (
              <div key={step.title} className="relative rounded-lg border border-slate-200 bg-slate-50 p-4">
                <div className="flex h-8 w-8 items-center justify-center rounded-full bg-blue-600 text-sm font-bold text-white">{index + 1}</div>
                <h3 className="mt-3 text-sm font-bold text-slate-900">{step.title}</h3>
                <p className="mt-1 text-xs text-slate-600">{step.subtitle}</p>
                <p className="mt-3 rounded-md bg-white px-2 py-1 text-xs font-semibold text-slate-700">{step.example}</p>
                {index < flowSteps.length - 1 ? (
                  <div className="absolute -right-2 top-1/2 hidden h-4 w-4 -translate-y-1/2 rotate-45 border-r-2 border-t-2 border-blue-300 lg:block" />
                ) : null}
              </div>
            ))}
          </div>
        </section>

        <section className="grid gap-4 lg:grid-cols-3">
          <button
            type="button"
            onClick={() => handleTabChange("stopPay")}
            className="rounded-lg border border-slate-200 bg-white p-5 text-left shadow-sm hover:border-blue-300 hover:bg-blue-50"
          >
            <h3 className="text-base font-bold text-slate-900">Pay Types</h3>
            <p className="mt-2 text-sm text-slate-600">Create the unified pay types available in each scheduling bucket.</p>
          </button>
          <button
            type="button"
            onClick={() => handleTabChange("rates")}
            className="rounded-lg border border-slate-200 bg-white p-5 text-left shadow-sm hover:border-blue-300 hover:bg-blue-50"
          >
            <h3 className="text-base font-bold text-slate-900">Technician Rates</h3>
            <p className="mt-2 text-sm text-slate-600">Set each technician's amount for each pay type.</p>
          </button>
          <button
            type="button"
            onClick={() => handleTabChange("settings")}
            className="rounded-lg border border-slate-200 bg-white p-5 text-left shadow-sm hover:border-blue-300 hover:bg-blue-50"
          >
            <h3 className="text-base font-bold text-slate-900">Pay Rules</h3>
            <p className="mt-2 text-sm text-slate-600">Turn payroll on or off and control approval behavior, pay sources, and recalculation.</p>
          </button>
        </section>
      </div>
    );
  };

  const renderStopPaySetup = () => (
    <section className="space-y-4">
      <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="text-lg font-bold text-slate-900">Pay Types</h2>
            <p className="mt-1 text-sm text-slate-500">
              Manage the unified pay types available for routes, jobs, estimates, service agreements, and customer relationships.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={openCreateWorkTypeModal}
              className="rounded-md bg-blue-600 px-3 py-2 text-sm font-bold text-white hover:bg-blue-700"
            >
              Create Pay Type
            </button>
          </div>
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-5">
        {stopPayCategories.map((category) => {
          const categoryWorkTypes = workTypesByStopPayCategory[category.id] || [];

          return (
            <div key={category.id} className="rounded-lg border border-slate-200 bg-white p-3 shadow-sm">
              <div className="flex flex-col gap-1 border-b border-slate-100 pb-2.5">
                <div className="flex flex-col gap-2 lg:flex-row lg:items-start lg:justify-between">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">{category.label}</h3>
                    <p className="mt-1 text-xs text-slate-500">{category.helper}</p>
                  </div>
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-700">
                      {categoryWorkTypes.length} pay type{categoryWorkTypes.length === 1 ? "" : "s"}
                    </span>
                    <button
                      type="button"
                      onClick={() => openCreateWorkTypeForCategory(category.id)}
                      aria-label={`Add pay type to ${category.label}`}
                      title={`Add pay type to ${category.label}`}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-blue-200 bg-blue-50 text-blue-700 transition hover:border-blue-300 hover:bg-blue-100 focus:outline-none focus:ring-2 focus:ring-blue-200"
                    >
                      <IoAddOutline className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </div>

              <div className="mt-3 rounded-md border border-slate-100 bg-slate-50 p-2.5">
                <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Pay Types</p>
                <div className="mt-2 grid gap-1.5">
                  {categoryWorkTypes.length === 0 ? (
                    <p className="rounded-md border border-dashed border-slate-300 bg-white p-3 text-xs text-slate-500">
                      No pay types in this bucket yet.
                    </p>
                  ) : categoryWorkTypes.map((workType) => (
                    <div key={workType.id} className="flex items-center justify-between gap-2 rounded-md bg-white px-2 py-2 text-xs">
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-slate-800">{workType.name}</p>
                        <p className="truncate text-[11px] text-slate-500">{statusLabel(workType.defaultRateType)} / {statusLabel(workType.category)}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => editWorkType(workType)}
                        className="rounded-md border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50"
                      >
                        Edit
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );

  const renderStopPayEditorModal = () => {
    if (!stopPayModal) return null;
    if (!["workType", "serviceStopType"].includes(stopPayModal)) return null;

    const isWorkTypeModal = stopPayModal === "workType";

    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
        {isWorkTypeModal ? (
          <form onSubmit={createCompanyWorkType} className="max-h-[90vh] w-full max-w-5xl overflow-y-auto rounded-lg bg-white p-5 shadow-xl">
            <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
              <div>
                <h2 className="text-xl font-bold text-slate-900">{editingWorkTypeId ? "Edit Pay Type" : "Create Pay Type"}</h2>
                <p className="mt-1 text-sm text-slate-500">Pay types are the rows technicians get rates for and the choices available in scheduling buckets.</p>
              </div>
              <button type="button" onClick={closeStopPayModal} className="rounded-md px-2 py-1 text-sm font-semibold text-slate-500 hover:bg-slate-100">
                Close
              </button>
            </div>

            <div className="mt-5 grid gap-4 sm:grid-cols-2">
              <label className="text-sm font-semibold text-slate-700 sm:col-span-2">
                Name
                <input
                  value={workTypeForm.name}
                  onChange={(event) => setWorkTypeForm((form) => ({ ...form, name: event.target.value }))}
                  placeholder="Job Estimate, Service Agreement Estimate..."
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
                />
              </label>

              <div className="text-sm font-semibold text-slate-700">
                <FieldLabelWithInfo
                  label="Stop Bucket"
                  infoTitle="Stop Bucket Options"
                  infoItems={stopPayCategories.map((category) => ({
                    label: category.label,
                    description: `${category.helper} New pay types in this bucket default to ${statusLabel(category.defaultWorkCategory)} / ${statusLabel(category.defaultRateType)}.`,
                  }))}
                  align="left"
                />
                <select
                  aria-label="Stop Bucket"
                  value={workTypeForm.stopPayCategoryId}
                  onChange={(event) => updateWorkTypeStopPayCategory(event.target.value)}
                  className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  {stopPayCategories.map((category) => (
                    <option key={category.id} value={category.id}>{category.label}</option>
                  ))}
                </select>
              </div>

              <div className="text-sm font-semibold text-slate-700">
                <FieldLabelWithInfo
                  label="Pay Category"
                  infoTitle="Pay Category Options"
                  infoItems={payCategoryInfoItems}
                  align="left"
                >
                  <p>
                    This does not set the dollar amount. It tells payroll what kind of work this pay type represents, which controls the default rate basis.
                  </p>
                  <InfoOptionList items={payCategoryInfoItems} />
                </FieldLabelWithInfo>
                <select
                  aria-label="Pay Category"
                  value={workTypeForm.category}
                  onChange={(event) => setWorkTypeForm((form) => ({ ...form, category: event.target.value }))}
                  className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  {workCategoryOptions.map((category) => (
                    <option key={category} value={category}>{statusLabel(category)}</option>
                  ))}
                </select>
              </div>

              <div className="text-sm font-semibold text-slate-700">
                <FieldLabelWithInfo
                  label="Rate Type"
                  infoTitle="Rate Type Options"
                  infoItems={rateTypeInfoItems}
                  align="left"
                />
                <select
                  aria-label="Rate Type"
                  value={workTypeForm.defaultRateType}
                  onChange={(event) => setWorkTypeForm((form) => ({ ...form, defaultRateType: event.target.value }))}
                  className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  {rateTypeOptions.map((option) => (
                    <option key={option} value={option}>{statusLabel(option)}</option>
                  ))}
                </select>
              </div>

              <div className="text-sm font-semibold text-slate-700">
                <FieldLabelWithInfo
                  label="Stack"
                  infoTitle="Stack Options"
                  infoItems={stackBehaviorInfoItems}
                  align="left"
                >
                  <p>
                    This stores the intended stacking behavior for this pay type. Automatic payroll still follows the company pay-source rules first.
                  </p>
                  <InfoOptionList items={stackBehaviorInfoItems} />
                </FieldLabelWithInfo>
                <select
                  aria-label="Stack"
                  value={workTypeForm.defaultStackBehavior}
                  onChange={(event) => setWorkTypeForm((form) => ({ ...form, defaultStackBehavior: event.target.value }))}
                  className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  {stackBehaviorOptions.map((option) => (
                    <option key={option} value={option}>{statusLabel(option)}</option>
                  ))}
                </select>
              </div>

              <IosIconPicker
                label="Icon"
                value={workTypeForm.iconName}
                onChange={(iconName) => setWorkTypeForm((form) => ({ ...form, iconName }))}
              />
            </div>

            <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                {editingWorkTypeId && !isRideAlongPayType(editingWorkTypeId) ? (
                  <button
                    type="button"
                    onClick={() => {
                      const workType = companyWorkTypes.find((type) => type.id === editingWorkTypeId);
                      if (workType) deleteCompanyWorkType(workType);
                    }}
                    disabled={savingAction === `delete-work-type-${editingWorkTypeId}`}
                    className="rounded-md border border-red-200 px-4 py-2 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {savingAction === `delete-work-type-${editingWorkTypeId}` ? "Deleting" : "Delete"}
                  </button>
                ) : null}
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={closeStopPayModal} className="rounded-md border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={["create-work-type", "update-work-type"].includes(savingAction)}
                  className="rounded-md bg-blue-600 px-4 py-2 text-sm font-bold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {savingAction === "update-work-type" ? "Updating" : savingAction === "create-work-type" ? "Creating" : editingWorkTypeId ? "Update Pay Type" : "Create Pay Type"}
                </button>
              </div>
            </div>
          </form>
        ) : (
          <form onSubmit={createCompanyServiceStopType} className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-lg bg-white p-5 shadow-xl">
            <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
              <div>
                <h2 className="text-xl font-bold text-slate-900">{editingServiceStopTypeId ? "Edit Pay Type" : "Create Pay Type"}</h2>
                <p className="mt-1 text-sm text-slate-500">Pay types define the payroll row available in a scheduling bucket.</p>
              </div>
              <button type="button" onClick={closeStopPayModal} className="rounded-md px-2 py-1 text-sm font-semibold text-slate-500 hover:bg-slate-100">
                Close
              </button>
            </div>

            <div className="mt-5 grid gap-4 sm:grid-cols-2">
              <label className="text-sm font-semibold text-slate-700 sm:col-span-2">
                Name
                <input
                  value={serviceStopTypeForm.name}
                  onChange={(event) => setServiceStopTypeForm((form) => ({ ...form, name: event.target.value }))}
                  placeholder="Job Estimate, Courtesy Visit..."
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
                />
              </label>

              <div className="text-sm font-semibold text-slate-700">
                <FieldLabelWithInfo
                  label="Stop Bucket"
                  infoTitle="Stop Bucket Options"
                  infoItems={stopPayCategories.map((category) => ({
                    label: category.label,
                    description: `${category.helper} Default pay types for this record must come from the same bucket.`,
                  }))}
                  align="left"
                />
                <select
                  aria-label="Stop Bucket"
                  value={serviceStopTypeForm.categoryId}
                  onChange={(event) => updateServiceStopTypeCategory(event.target.value)}
                  className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  {stopPayCategories.map((category) => (
                    <option key={category.id} value={category.id}>{category.label}</option>
                  ))}
                </select>
              </div>

              <IosIconPicker
                label="Icon"
                value={serviceStopTypeForm.imageName}
                onChange={(imageName) => setServiceStopTypeForm((form) => ({ ...form, imageName }))}
              />

              <div className="text-sm font-semibold text-slate-700 sm:col-span-2">
                <FieldLabelWithInfo label="Default Pay Types" infoTitle="Default Pay Types" align="left">
                  <p>
                    These are the pay types the stop will use by default. The payroll engine uses the selected pay type IDs to find technician rates.
                  </p>
                  <p>
                    Only pay types from the selected Stop Bucket are available here.
                  </p>
                </FieldLabelWithInfo>
                <select
                  aria-label="Default Pay Types"
                  multiple
                  value={serviceStopTypeForm.defaultWorkTypeIds}
                  onChange={(event) => {
                    const selectedIds = Array.from(event.target.selectedOptions).map((option) => option.value);
                    setServiceStopTypeForm((form) => ({ ...form, defaultWorkTypeIds: selectedIds }));
                  }}
                  className="min-h-[8rem] w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  {serviceStopTypeFormWorkTypeOptions.map((workType) => (
                    <option key={workType.id} value={workType.id}>{workType.name}</option>
                  ))}
                </select>
                {serviceStopTypeFormWorkTypeOptions.length === 0 ? (
                  <span className="mt-1 block text-xs font-normal text-slate-500">
                    Create a pay type in this bucket before selecting defaults.
                  </span>
                ) : null}
              </div>
            </div>

            <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                {editingServiceStopTypeId ? (
                  <button
                    type="button"
                    onClick={() => {
                      const serviceStopType = companyServiceStopTypes.find((type) => type.id === editingServiceStopTypeId);
                      if (serviceStopType) deleteCompanyServiceStopType(serviceStopType);
                    }}
                    disabled={savingAction === `delete-service-stop-type-${editingServiceStopTypeId}`}
                    className="rounded-md border border-red-200 px-4 py-2 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {savingAction === `delete-service-stop-type-${editingServiceStopTypeId}` ? "Deleting" : "Delete"}
                  </button>
                ) : null}
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={closeStopPayModal} className="rounded-md border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={["create-service-stop-type", "update-service-stop-type"].includes(savingAction)}
                  className="rounded-md bg-indigo-600 px-4 py-2 text-sm font-bold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {savingAction === "update-service-stop-type" ? "Updating" : savingAction === "create-service-stop-type" ? "Creating" : editingServiceStopTypeId ? "Update Pay Type" : "Create Pay Type"}
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
    );
  };

  const renderTechnicianRates = () => (
    <section className={rateMatrixFullscreen ? "fixed inset-0 z-50 flex flex-col overflow-hidden bg-white p-4" : "rounded-lg border border-slate-200 bg-white p-5 shadow-sm"}>
      <div className="flex shrink-0 flex-col gap-3 border-b border-slate-100 pb-4 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <h2 className="text-lg font-bold text-slate-900">Technician Rates</h2>
          <p className="mt-1 text-sm text-slate-600">Matrix edits take effect today. Use Advanced Rate Rows for a specific date.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setRateMatrixFiltersOpen((isOpen) => !isOpen)}
            disabled={rateMatrixRows.length === 0 || rateMatrixColumns.length === 0}
            aria-expanded={rateMatrixFiltersOpen}
            aria-controls="rate-matrix-filters"
            className="inline-flex items-center gap-2 rounded-md border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <IoFilterOutline className="h-4 w-4" aria-hidden="true" />
            Filters
            {activeRateMatrixFilterCount > 0 ? (
              <span className="rounded-full bg-blue-100 px-2 py-0.5 text-xs font-bold text-blue-700">
                {activeRateMatrixFilterCount}
              </span>
            ) : null}
          </button>
          <button
            type="button"
            onClick={openAdvancedRates}
            disabled={rateMatrixEditMode || Boolean(savingAction)}
            className={payrollDetailButton()}
          >
            Advanced Rate Rows
          </button>
          <button
            type="button"
            onClick={() => setRateMatrixFullscreen((isFullscreen) => !isFullscreen)}
            disabled={rateMatrixRows.length === 0 || rateMatrixColumns.length === 0}
            className="inline-flex items-center gap-2 rounded-md border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {rateMatrixFullscreen ? (
              <IoContractOutline className="h-4 w-4" aria-hidden="true" />
            ) : (
              <IoExpandOutline className="h-4 w-4" aria-hidden="true" />
            )}
            {rateMatrixFullscreen ? "Exit Full Screen" : "Expand Matrix"}
          </button>
          {rateMatrixEditMode ? (
            <>
              <button
                type="button"
                onClick={saveRateMatrix}
                disabled={savingAction === "save-rate-matrix"}
                className="rounded-md bg-blue-600 px-4 py-2 text-sm font-bold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {savingAction === "save-rate-matrix" ? "Saving" : "Save Matrix"}
              </button>
              <button
                type="button"
                onClick={cancelRateMatrixEditMode}
                disabled={savingAction === "save-rate-matrix"}
                className="rounded-md border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Cancel
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={startRateMatrixEditMode}
              disabled={rateMatrixRows.length === 0 || rateMatrixColumns.length === 0}
              className="rounded-md bg-slate-900 px-4 py-2 text-sm font-bold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Edit Matrix
            </button>
          )}
        </div>
      </div>

      {rateMatrixRows.length > 0 && filteredRateMatrixColumnGroups.length > 0 ? (
        <div className="mt-4 shrink-0 rounded-lg border border-slate-200 bg-slate-50 p-3">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-sm font-bold text-slate-900">Rate Buckets</p>
              <p className="mt-1 text-xs text-slate-500">
                Showing {visibleRateMatrixColumnCount} of {filteredRateMatrixColumns.length} pay types.
              </p>
            </div>
            {hiddenCurrentRateMatrixBucketCount > 0 ? (
              <button
                type="button"
                onClick={showAllRateMatrixBuckets}
                className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
              >
                Show All
              </button>
            ) : null}
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {filteredRateMatrixColumnGroups.map((group) => {
              const checked = !hiddenRateMatrixBucketIds.includes(group.bucketId);
              return (
                <label
                  key={group.bucketId}
                  className={[
                    "flex min-w-0 items-center gap-2 rounded-md border px-3 py-2 text-sm font-semibold transition",
                    checked
                      ? "border-blue-200 bg-white text-blue-800"
                      : "border-slate-200 bg-slate-100 text-slate-500",
                  ].join(" ")}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleRateMatrixBucketVisibility(group.bucketId)}
                    className="h-4 w-4 rounded border-slate-300 text-blue-600"
                  />
                  <span className="truncate">{group.bucketLabel}</span>
                  <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[11px] font-bold text-slate-600">
                    {group.columns.length}
                  </span>
                </label>
              );
            })}
          </div>
        </div>
      ) : null}

      {rateMatrixFiltersOpen ? (
        <div id="rate-matrix-filters" className="mt-4 shrink-0 rounded-lg border border-slate-200 bg-slate-50 p-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <p className="text-sm font-bold text-slate-900">Matrix Filters</p>
              <p className="mt-1 text-xs text-slate-500">
                Showing {filteredRateMatrixRows.length} of {rateMatrixRows.length} rate rows and {filteredRateMatrixColumns.length} of {rateMatrixColumns.length} pay types.
              </p>
            </div>
            {activeRateMatrixFilterCount > 0 ? (
              <button
                type="button"
                onClick={clearRateMatrixFilters}
                className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
              >
                Clear Filters
              </button>
            ) : null}
          </div>
          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <section>
              <p className="text-xs font-bold uppercase tracking-wide text-slate-500">Technicians</p>
              <div className="mt-2 grid max-h-56 gap-2 overflow-auto sm:grid-cols-2">
                {rateMatrixRows.map((worker) => (
                  <label key={worker.matrixTechnicianId} className="flex min-w-0 items-center gap-2 rounded-md border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700">
                    <input
                      type="checkbox"
                      checked={rateMatrixTechnicianFilterIds.includes(worker.matrixTechnicianId)}
                      onChange={() => toggleRateMatrixTechnicianFilter(worker.matrixTechnicianId)}
                      className="h-4 w-4 rounded border-slate-300 text-blue-600"
                    />
                    <span className="truncate">{worker.matrixName}</span>
                  </label>
                ))}
              </div>
            </section>
            <section>
              <p className="text-xs font-bold uppercase tracking-wide text-slate-500">Pay Types</p>
              <div className="mt-2 grid max-h-56 gap-2 overflow-auto sm:grid-cols-2">
                {rateMatrixColumns.map((column) => (
                  <label key={column.id} className="flex min-w-0 items-center gap-2 rounded-md border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700">
                    <input
                      type="checkbox"
                      checked={rateMatrixWorkTypeFilterIds.includes(column.id)}
                      onChange={() => toggleRateMatrixWorkTypeFilter(column.id)}
                      className="h-4 w-4 rounded border-slate-300 text-blue-600"
                    />
                    <span className="truncate">{column.label}</span>
                  </label>
                ))}
              </div>
            </section>
          </div>
        </div>
      ) : null}

      {rateMatrixRows.length === 0 || rateMatrixColumns.length === 0 ? (
        <div className="mt-5 rounded-lg border border-slate-200 bg-slate-50 p-6 text-center text-sm text-slate-500">
          Add technicians and pay types before editing rates.
        </div>
      ) : filteredRateMatrixRows.length === 0 || filteredRateMatrixColumns.length === 0 ? (
        <div className="mt-5 rounded-lg border border-slate-200 bg-slate-50 p-6 text-center text-sm text-slate-500">
          <p>No matrix cells match the current filters.</p>
          <button type="button" onClick={clearRateMatrixFilters} className="mt-3 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100">
            Clear Filters
          </button>
        </div>
      ) : visibleRateMatrixColumnCount === 0 ? (
        <div className="mt-5 rounded-lg border border-slate-200 bg-slate-50 p-6 text-center text-sm text-slate-500">
          <p>No rate buckets selected.</p>
          <button type="button" onClick={showAllRateMatrixBuckets} className="mt-3 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100">
            Show All Buckets
          </button>
        </div>
      ) : (
        <div className={rateMatrixFullscreen ? "mt-5 min-h-0 flex-1 overflow-auto rounded-lg border border-slate-200" : "mt-5 max-h-[72vh] overflow-auto rounded-lg border border-slate-200"}>
          <table className="min-w-max border-separate border-spacing-0 text-xs">
            <thead>
              <tr>
                <th rowSpan={2} className="sticky left-0 top-0 z-40 w-56 min-w-[14rem] border-b border-r border-slate-200 bg-slate-100 px-3 py-3 text-left align-top font-bold text-slate-800">
                  Technician
                </th>
                {visibleRateMatrixColumnGroups.map((group) => (
                  <th
                    key={group.bucketId}
                    colSpan={group.columns.length}
                    className="sticky top-0 z-30 h-14 border-b border-r border-blue-200 bg-blue-50 px-3 py-2 text-left align-middle"
                  >
                    <div className="min-w-0">
                      <span className="block truncate text-sm font-bold text-blue-950">{group.bucketLabel}</span>
                      <span className="mt-0.5 block truncate text-[11px] font-normal text-blue-700">
                        {group.columns.length} pay type{group.columns.length === 1 ? "" : "s"}
                      </span>
                    </div>
                  </th>
                ))}
              </tr>
              <tr>
                {visibleRateMatrixColumnGroups.map((group) => (
                  group.columns.map((column) => (
                    <th
                      key={column.id}
                      className="sticky top-14 z-20 w-52 min-w-[13rem] border-b border-r border-slate-200 bg-slate-100 px-3 py-3 text-left align-top"
                    >
                      <span className="block text-sm font-bold text-slate-900">{column.label}</span>
                      <span className="mt-1 block text-[11px] font-normal text-slate-500">
                        {column.isGeneralHourly ? column.helper : `${statusLabel(column.defaultPayBasis)} / ${statusLabel(column.defaultRateType)}`}
                      </span>
                    </th>
                  ))
                ))}
              </tr>
            </thead>
            <tbody>
              {filteredRateMatrixRows.map((worker) => (
                <tr key={worker.matrixTechnicianId}>
                  <th className={`sticky left-0 z-10 w-56 min-w-[14rem] border-b border-r border-slate-200 px-3 py-3 text-left align-top ${worker.isRateTemplate ? "bg-amber-50" : "bg-white"}`}>
                    <span className="block text-sm font-bold text-slate-900">{worker.matrixName}</span>
                    <span className={`mt-1 block truncate text-[11px] font-normal ${worker.isRateTemplate ? "text-amber-700" : "text-slate-500"}`}>{worker.workerType || worker.role || "Technician"}</span>
                  </th>
                  {visibleRateMatrixColumnGroups.map((group) => (
                    group.columns.map((column) => {
                      const key = rateMatrixCellKey(worker.matrixTechnicianId, column.id);
                      const draft = rateMatrixDrafts[key] || matrixDraftForCell(worker, column);
                      const hasRate = Boolean(draft.rateId);
                      const hasAmount = String(draft.amount || "").trim() !== "";
                      const missingRateAmount = rateMatrixEditMode && !hasAmount;
                      const matrixCellFillClass = missingRateAmount
                        ? "bg-red-50"
                        : worker.isRateTemplate ? "bg-amber-50/50" : "bg-white";
                      const matrixAmountInputClass = [
                        "mt-1 w-full rounded-md px-2 py-1.5 text-sm font-semibold text-slate-900",
                        missingRateAmount
                          ? "border border-red-300 bg-red-100"
                          : "border border-slate-300 bg-white",
                      ].join(" ");

                      return (
                        <td key={key} className={`w-52 min-w-[13rem] border-b border-r border-slate-200 p-2 align-top ${matrixCellFillClass}`}>
                          {rateMatrixEditMode ? (
                            <div className="grid gap-1.5">
                              <label className="text-[11px] font-semibold text-slate-500">
                                Amount
                                <input
                                  type="number"
                                  min="0"
                                  step="0.01"
                                  value={draft.amount}
                                  onChange={(event) => updateRateMatrixDraft(key, "amount", event.target.value)}
                                  className={matrixAmountInputClass}
                                />
                              </label>
                              <p className="truncate text-[11px] text-slate-400">{statusLabel(draft.rateType)} / {statusLabel(draft.payBasis)}</p>
                            </div>
                          ) : hasRate || hasAmount ? (
                            <div className="space-y-1.5">
                              <p className="text-base font-bold text-slate-900">{moneyFromCents(dollarsToCents(draft.amount))}</p>
                              <p className="text-[11px] font-semibold text-slate-600">{statusLabel(draft.rateType)}</p>
                              <p className="text-[11px] text-slate-500">{statusLabel(draft.payBasis)}</p>
                              <RateStatusPill status="active" />
                            </div>
                          ) : (
                            <span className="text-xs text-slate-600">No active rate</span>
                          )}
                          {!rateMatrixEditMode && draft.nextEffectiveDay &&
                            <p className="mt-1 text-xs text-slate-600">Scheduled {draft.nextEffectiveDay}</p>}
                        </td>
                      );
                    })
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

    </section>
  );

  const renderAdvancedRatesDialog = () => {
    if (!advancedRatesOpen || !isSetupMode || activeTab !== "rates") return null;
    const activePayTypeIds = new Set(activeCompanyWorkTypes.map((type) => type.id));
    const rateRows = technicianRates.map((rate) => ({ ...rate, currentStatus: effectiveRateStatus(rate, rateStatusTime) }))
      .sort((a, b) => Number(b.currentStatus === "active") - Number(a.currentStatus === "active") ||
        Number(b.currentStatus === "scheduled") - Number(a.currentStatus === "scheduled") ||
        (a.currentStatus === "scheduled" && b.currentStatus === "scheduled" ? rateStartMillis(a) - rateStartMillis(b) : rateStartMillis(b) - rateStartMillis(a)));
    const controlClass = "mt-1 block min-h-11 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 disabled:bg-slate-100";
    const hourly = rateForm.payBasis === "technicianHourly";

    return (
      <Dialog open onClose={closeAdvancedRates} className="relative z-[70]">
        <div aria-hidden="true" className="fixed inset-0 bg-slate-950/60" />
        <div className="fixed inset-0 flex items-center justify-center p-3 sm:p-6">
          <DialogPanel className="company-theme flex max-h-[calc(100dvh-1.5rem)] w-full max-w-5xl flex-col overflow-hidden rounded-lg border border-slate-200 bg-white shadow-xl sm:max-h-[calc(100dvh-3rem)]">
            <header className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-200 px-4 py-3 sm:px-6">
              <div>
                <DialogTitle className="text-xl font-bold text-slate-900">Advanced Rate Rows</DialogTitle>
                <Description className="mt-1 text-sm text-slate-600">Add or edit a dated technician rate and review its history.</Description>
              </div>
              <button type="button" onClick={closeAdvancedRates} disabled={savingAdvancedRate} className={payrollDetailButton()}>Close</button>
            </header>
            <div className="min-h-0 space-y-5 overflow-y-auto overscroll-contain p-4 sm:px-6">
              <form onSubmit={saveTechnicianRate} aria-busy={savingAdvancedRate} className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-4">
                <h3 className="font-bold text-slate-900">{editingRateId ? "Edit rate" : "New rate"}</h3>
                <fieldset disabled={savingAdvancedRate} className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  <label className="text-sm font-semibold text-slate-700">
                    Technician
                    <select required disabled={Boolean(editingRateId)} value={rateForm.technicianId} onChange={(event) => setRateForm((form) => ({ ...form, technicianId: event.target.value }))} className={controlClass}>
                      <option value="">Select technician</option>
                      <option value={BASE_TECHNICIAN_RATE_ID}>Base Technician Defaults</option>
                      {companyUsers.map((worker) => <option key={worker.id} value={worker.userId || worker.id}>{workerName(worker.userId || worker.id)}</option>)}
                    </select>
                  </label>
                  <label className="text-sm font-semibold text-slate-700">
                    Pay type
                    <select disabled={Boolean(editingRateId)} value={rateForm.workTypeId} onChange={(event) => {
                      const workTypeId = event.target.value;
                      const type = activeCompanyWorkTypes.find((item) => item.id === workTypeId);
                      setRateForm((form) => ({
                        ...form, workTypeId,
                        payBasis: type ? suggestedBasis(type) : "technicianHourly",
                        rateType: type ? supportedRateType(type.defaultRateType) : "hourly",
                      }));
                    }} className={controlClass}>
                      <option value="">General hourly</option>
                      {activeCompanyWorkTypes.filter((type) => !isRideAlongPayType(type)).map((type) => <option key={type.id} value={type.id}>{type.name}</option>)}
                    </select>
                  </label>
                  <label className="text-sm font-semibold text-slate-700">
                    Pay basis
                    <select disabled={Boolean(editingRateId) || !rateForm.workTypeId} value={rateForm.payBasis} onChange={(event) => {
                      const payBasis = event.target.value;
                      setRateForm((form) => ({
                        ...form, payBasis,
                        rateType: payBasis === "technicianHourly" ? "hourly" : form.rateType !== "hourly" ? form.rateType
                          : "flatPerStop",
                      }));
                    }} className={controlClass}>
                      {payBasisOptions.map((option) => <option key={option} value={option}>{statusLabel(option)}</option>)}
                    </select>
                  </label>
                  <label className="text-sm font-semibold text-slate-700">
                    Rate type
                    <select disabled={hourly} value={rateForm.rateType} onChange={(event) => setRateForm((form) => ({ ...form, rateType: event.target.value }))} className={controlClass}>
                      {rateTypeOptions.filter((option) => (option === "hourly") === hourly)
                        .map((option) => <option key={option} value={option}>{statusLabel(option)}</option>)}
                    </select>
                  </label>
                  <label className="text-sm font-semibold text-slate-700">
                    Amount
                    <input ref={advancedRateAmountRef} required type="number" min="0" step="0.01" value={rateForm.amount} onChange={(event) => setRateForm((form) => ({ ...form, amount: event.target.value }))} className={controlClass} />
                  </label>
                  <label className="text-sm font-semibold text-slate-700">
                    Effective date
                    <input required type="date" value={rateForm.effectiveStartDate} onChange={(event) => setRateForm((form) => ({ ...form, effectiveStartDate: event.target.value }))} className={controlClass} />
                  </label>
                  <label className="text-sm font-semibold text-slate-700 sm:col-span-2 lg:col-span-3">
                    Notes
                    <input type="text" value={rateForm.reason} onChange={(event) => setRateForm((form) => ({ ...form, reason: event.target.value }))} className={controlClass} />
                  </label>
                </fieldset>
                <div className="flex flex-wrap items-center gap-2">
                  <button type="submit" disabled={savingAdvancedRate} className={workspaceButtonClass({ active: true })}>
                    {savingAdvancedRate ? "Saving…" : editingRateId ? "Update Rate" : "Add Rate"}
                  </button>
                  {editingRateId && <button type="button" onClick={resetRateForm} disabled={savingAdvancedRate} className={payrollDetailButton()}>Cancel edit</button>}
                  <p className="text-xs text-slate-600">Future effective dates are scheduled.</p>
                </div>
                {rateFeedback && <p role={rateFeedback.error ? "alert" : "status"} className={rateFeedback.error ? "text-sm text-red-700" : "text-sm text-slate-700"}>{rateFeedback.message}</p>}
              </form>
              <section aria-label="Technician rate history" className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="w-full divide-y divide-slate-200 text-left text-sm">
                  <thead className="bg-slate-50 text-xs font-semibold text-slate-700">
                    <tr>
                      {["Technician", "Pay Type", "Basis", "Rate", "Effective date", "Status", "Actions"].map(label => <th key={label} scope="col" className="whitespace-nowrap px-3 py-2">{label}</th>)}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {rateRows.length === 0 && <tr><td colSpan={7} className="px-3 py-5 text-center text-slate-600">No technician rates found.</td></tr>}
                    {rateRows.map((rate) => {
                      const payTypeId = ratePayTypeId(rate);
                      const payTypeName = payTypeId ? rate.payTypeName || workTypeName(payTypeId) : "General hourly";
                      const canEdit = ["active", "scheduled"].includes(rate.currentStatus) && payBasisOptions.includes(rate.payBasis) && rateTypeOptions.includes(rate.rateType) &&
                        (payTypeId ? activePayTypeIds.has(payTypeId) : rate.payBasis === "technicianHourly");
                      return (
                        <tr key={rate.id}>
                          <td className="px-3 py-2 font-semibold text-slate-900">{workerName(rate.technicianId)}</td>
                          <td className="px-3 py-2 text-slate-700">{payTypeName}</td>
                          <td className="px-3 py-2 text-slate-600">{statusLabel(rate.payBasis)}</td>
                          <td className="whitespace-nowrap px-3 py-2 text-slate-700">{rate.rateType === "percentage" ? `${Number(rate.amountCents) / 100}%` : moneyFromCents(rate.amountCents)} <span className="block text-xs text-slate-600">{statusLabel(rate.rateType)}</span></td>
                          <td className="whitespace-nowrap px-3 py-2 text-slate-700">{rateDateKey(rateDateFormatter, dateFromValue(rate.effectiveStartDate)) || "—"}</td>
                          <td className="px-3 py-2"><RateStatusPill status={rate.currentStatus} /></td>
                          <td className="px-3 py-2">{canEdit && <button type="button" onClick={() => editTechnicianRate(rate)} disabled={savingAdvancedRate} aria-label={`Edit ${workerName(rate.technicianId)} ${payTypeName} rate`} className={payrollDetailButton()}>Edit</button>}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </section>
            </div>
          </DialogPanel>
        </div>
      </Dialog>
    );
  };

  const tabItems = isSetupMode
    ? [
      ["overview", "Overview", "Setup flow and payroll model"],
      ["stopPay", "Pay Types", "Scheduling buckets and pay rows"],
      ["rates", "Technician Rates", "Worker rates by pay type"],
      ["settings", "Pay Rules", "Approval, source, and recalculation rules"],
    ]
    : [
      ["statements", "Statements", "Outstanding pay statements"],
      ...(showEmployeePayroll ? [["periods", "Payroll Periods", "Payroll preparation, exports, and external payment"]] : []),
      ["lineItems", "Line Items", "Payroll line review"],
      ["requests", "Pay Requests", "Rate changes, counteroffers, and pay questions"],
    ];

  const payrollSetupLink = (
    <Link to="/company/settings/payroll-setup"
      className="inline-flex items-center justify-center rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700 hover:bg-slate-100">
      Payroll Setup
    </Link>
  );

  return (
    <div className="min-h-screen bg-slate-50 px-2 py-6 text-slate-900 sm:px-3 lg:px-4">
      <div className="w-full space-y-6">
        <WorkspaceHeader
          title={isSetupMode ? "Payroll Setup" : isStatementHistory ? "Statement History" : "Payroll"}
          eyebrow={isSetupMode ? "Company settings" : "Payroll review"}
          description={isSetupMode
            ? "Configure how scheduled work turns into technician pay."
            : isStatementHistory ? "Find paid statements by pay period."
              : "Review payroll line items, create statements from approved pay, and mark technician pay as paid."}
          actions={isSetupMode ? (
            <div className="flex flex-wrap gap-2">
              {canManagePayroll && recentlySelectedCompany && (
                <button type="button" onClick={() => setQuickAddPayTypeCompany(recentlySelectedCompany)}
                  disabled={loading || Boolean(savingAction) || rateMatrixEditMode}
                  className={payrollDetailButton("blue")}>
                  <IoAddOutline className="h-4 w-4" aria-hidden="true" />
                  Quick Add Pay Type &amp; Rates
                </button>
              )}
              <Link
                to="/company/payroll"
                className="inline-flex items-center justify-center rounded-md bg-slate-900 px-4 py-2 text-sm font-bold text-white hover:bg-slate-800"
              >
                Open Payroll
              </Link>
            </div>
            ) : isStatementHistory ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="text-sm font-semibold text-slate-700">
                  Pay period from
                  <input type="date" value={historyStartDate}
                    onChange={event => setHistoryDates(dates => ({ ...dates, startDate: event.target.value }))}
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm" />
                </label>
                <label className="text-sm font-semibold text-slate-700">
                  Pay period through
                  <input type="date" value={historyEndDate}
                    onChange={event => setHistoryDates(dates => ({ ...dates, endDate: event.target.value }))}
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm" />
                </label>
              </div>
            ) : activeTab === "statements" ? (
              <div className="flex flex-wrap gap-2">
                <a href="#statement-previews" className="inline-flex items-center justify-center rounded-md bg-slate-900 px-4 py-2 text-sm font-bold text-white hover:bg-slate-800">
                  Statement Previews
                </a>
                {payrollSetupLink}
              </div>
            ) : activeTab !== "periods" ? (
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto_auto_auto]">
                <input
                  type="date"
                  aria-label="Payroll start date"
                  value={startDate}
                  onChange={(event) => {
                    resetLineItemPaging();
                    setStartDate(event.target.value);
                  }}
                  className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm"
                />
                <input
                  type="date"
                  aria-label="Payroll end date"
                  value={endDate}
                  onChange={(event) => {
                    resetLineItemPaging();
                    setEndDate(event.target.value);
                  }}
                  className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm"
                />
                {payrollSetupLink}
                <PayrollActionButton
                  type="button"
                  onClick={approveAllLineItems}
                  disabledReason={approveAllDisabledReason}
                  className="rounded-md bg-blue-600 px-4 py-2 text-sm font-bold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {savingAction === "approve-all-lines" ? "Approving" : "Approve All"}
                </PayrollActionButton>
                <PayrollActionButton
                  type="button"
                  onClick={generateStatementPreviews}
                  disabledReason={statementGenerationDisabledReason}
                  className="rounded-md bg-slate-900 px-4 py-2 text-sm font-bold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {savingAction === "generate-statement-previews" ? "Generating Previews" : "Generate Previews"}
                </PayrollActionButton>
                <p className="col-span-full text-xs text-slate-600">Approve All covers the selected dates and technician across every page. Items that need review stay unapproved.</p>
              </div>
            ) : null}
        />

        <div className="flex flex-wrap gap-2">
          {tabItems.map(([tab, label]) => (
            <button
              key={tab}
              onClick={() => handleTabChange(tab)}
              aria-current={activeTab === tab ? "page" : undefined}
              className={`rounded-md px-4 py-2 text-sm font-bold transition ${activeTab === tab ? "bg-blue-600 text-white" : "bg-white text-slate-700 hover:bg-slate-100"
                }`}
            >
              {label}
            </button>
          ))}
        </div>

        {showServiceStopBackfillPanel && (
          <PayrollStopCompletion
            key={recentlySelectedCompany}
            companyId={recentlySelectedCompany}
            authorizedEmail={SERVICE_STOP_BACKFILL_EMAIL}
            startDate={startDate}
            endDate={endDate}
            onStartDateChange={value => { resetLineItemPaging(); setStartDate(value); }}
            onEndDateChange={value => { resetLineItemPaging(); setEndDate(value); }}
            permissionsReady={permissionsReady}
            canPreview={can("240") && can("420")}
            canFinish={can("240") && can("244") && can("420")}
            canManagePay={can("424")}
            otherAction={savingAction}
            onPayrollProcessed={reloadProcessedPayroll}
          />
        )}

        {!isSetupMode && activeTab === "lineItems" ? (
          <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
            <StatCard title="Payroll total" value={moneyFromCents(summary.totalCents)} subtitle={`${summary.activeItems.length} active line item(s)`} />
            <StatCard title="Needs review" value={summary.needsReview} subtitle="Line items requiring attention" />
            <StatCard title="Approved" value={summary.approved} subtitle="Approved line items" />
            <StatCard title="Ready for statements" value={moneyFromCents(summary.statementCandidateCents)} subtitle={`${summary.statementCandidateItems.length} approved unpaid line(s)`} />
            <StatCard title="Paid" value={summary.paid} subtitle="Marked paid internally" />
          </section>
        ) : null}

        {loading ? <div className="rounded-lg border border-slate-200 bg-white p-8 text-center text-slate-500">Loading payroll...</div> : null}
        {error ? <div className="rounded-lg border border-slate-200 bg-white p-8 text-center">
          <button type="button" onClick={() => { setActionNotice(); setPayrollReloadVersion(version => version + 1); }}
            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700">Retry loading payroll</button>
        </div> : null}
        {!loading && !error && !isSetupMode && activeTab === "requests" && <PayRequestsPanel companyId={recentlySelectedCompany} companyUsers={companyUsers} workTypes={companyWorkTypes} payItems={lineItems} />}
        {!loading && !error && !isSetupMode && activeTab === "lineItems" ? renderLineItems() : null}
        {!loading && !error && !isSetupMode && activeTab === "statements" && <>
          {renderStatementList()}
          {renderStatementPreviews()}
        </>}
        {!loading && !error && isStatementHistory && (historyRangeValid ? renderStatementList()
          : <p role="status" className="rounded-lg border border-slate-200 bg-white p-8 text-center text-slate-600">Choose a valid pay period to view paid statements.</p>)}
        {showEmployeePayroll && !isSetupMode && activeTab === "periods" && <CompanyPayrollRuns key={recentlySelectedCompany} companyId={recentlySelectedCompany} />}
        {!loading && !error && isSetupMode && activeTab === "overview" ? renderSetupOverview() : null}
        {!loading && !error && isSetupMode && activeTab === "stopPay" ? renderStopPaySetup() : null}
        {!loading && !error && isSetupMode && activeTab === "rates" ? renderTechnicianRates() : null}
        {!loading && !error && isSetupMode && activeTab === "settings" ? renderSettings() : null}
        {showEmployeePayroll && isSetupMode && activeTab === "settings" && <CompanyPayrollRuns key={recentlySelectedCompany} companyId={recentlySelectedCompany} setup />}
      </div>
      {isSetupMode && canManagePayroll && quickAddPayTypeCompany && quickAddPayTypeCompany === recentlySelectedCompany && (
        <CreatePayrollPayItemDialog
          companyId={quickAddPayTypeCompany}
          onClose={() => setQuickAddPayTypeCompany("")}
          onCreated={() => {
            const catalogKey = `${quickAddPayTypeCompany}:setup`;
            payrollCatalogCache.current.delete(catalogKey);
            if (appliedCatalogKey.current === catalogKey) appliedCatalogKey.current = null;
            setQuickAddPayTypeCompany("");
            reloadProcessedPayroll();
            setActionNotice("Pay type and rates created.");
          }}
        />
      )}
      {renderStopPayEditorModal()}
      {renderAdvancedRatesDialog()}
      {renderStatementDetailModal()}
      <PayrollProgressDialog progress={payrollActionProgress} />
      {paymentModal ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form aria-labelledby="payroll-payment-title" onSubmit={submitPayment} className="w-full max-w-lg rounded-lg bg-white p-5 shadow-xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 id="payroll-payment-title" className="text-xl font-bold text-slate-900">Mark Paid</h2>
                <p className="mt-1 text-sm text-slate-500">
                  {paymentModal.targetType === "statement"
                    ? paymentModal.target.statementReference || paymentModal.target.technicianName || "Pay statement"
                    : displayWorkTitle(paymentModal.target)}
                </p>
              </div>
              <button type="button" onClick={closePaymentModal} className="rounded-md px-2 py-1 text-sm font-semibold text-slate-500 hover:bg-slate-100">
                Close
              </button>
            </div>

            <div className="mt-5 grid gap-4">
              <label className="text-sm font-semibold text-slate-700">
                Paid date
                <input
                  type="date"
                  value={paymentForm.paidDate}
                  onChange={(event) => setPaymentForm((form) => ({ ...form, paidDate: event.target.value }))}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </label>

              <label className="text-sm font-semibold text-slate-700">
                Reference
                <input
                  type="text"
                  value={paymentForm.paymentReference}
                  onChange={(event) => setPaymentForm((form) => ({ ...form, paymentReference: event.target.value }))}
                  placeholder="Check number, cash note, ACH ref"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </label>

              <label className="text-sm font-semibold text-slate-700">
                Notes
                <textarea
                  value={paymentForm.paidNotes}
                  onChange={(event) => setPaymentForm((form) => ({ ...form, paidNotes: event.target.value }))}
                  rows={3}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </label>
            </div>

            <div className="mt-6 flex justify-end gap-2">
              <button type="button" onClick={closePaymentModal} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">
                Cancel
              </button>
              <button
                type="submit"
                disabled={Boolean(savingAction)}
                className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {savingAction ? "Saving" : "Mark Paid"}
              </button>
            </div>
          </form>
        </div>
      ) : null}
      {detailLineItem ? (
        <PayrollLineDetailDialog
          companyId={recentlySelectedCompany}
          item={detailLineItem}
          canManage={canManagePayroll}
          saving={savingAction}
          onClose={closeDetailModal}
          onSavePay={savePayrollLinePay}
          onSaveNote={saveLineReviewNote}
          onRefresh={refreshLineDetail}
          onClear={clearLineFromDetail}
          onApprove={() => approveLineItem(detailLineItem)}
          onMarkPaid={() => {
            closeDetailModal();
            openPaymentModal("lineItem", detailLineItem);
          }}
          {...disabledLineActions(detailLineItem)}
        />
      ) : null}
    </div>
  );
};

export default Payroll;
