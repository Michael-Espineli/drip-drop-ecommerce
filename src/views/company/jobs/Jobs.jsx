import { displayReferenceValue } from '../../../utils/displayReferences';
import { userFacingErrorMessage } from '../../../utils/permissionErrors';
import { jobStatusClass } from '../../../utils/statusPresentation';
import WorkspaceHeader from '../../../components/workspace/WorkspaceHeader';
import { workspaceButtonClass } from '../../../components/workspace/workspaceStyles';
import React, { useState, useEffect, useContext, useMemo, useCallback, useRef } from "react";
import {
    doc,
    query,
    collection,
    getDocs,
    serverTimestamp,
    where,
    writeBatch
} from "firebase/firestore";
import { db } from "../../../utils/config";
import { Context } from "../../../context/AuthContext";
import CompanyUserSelect from "../../../components/CompanyUserSelect";
import { getJobAdminId, Job } from "../../../utils/models/Job";
import { format } from "date-fns";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { FaRegCommentDots, FaSort, FaSortAmountDown, FaSortAmountUp } from "react-icons/fa";
import toast from "react-hot-toast";
import useCompanyPermissions from "../../../hooks/useCompanyPermissions";
import { FINISHED_JOBS_PERMISSION_ID, UPDATE_JOBS_PERMISSION_ID } from "../../../utils/companyPermissions";
import {
    JOB_BILLING_STATUS,
    JOB_OPERATION_STATUS,
    JOB_OPERATIONS_BILLING_STATUSES,
    JOB_OPERATIONS_STATUSES,
    isAcceptedNotScheduledJob,
    isDraftOperationJob,
    isFinishedOutstandingJob,
} from "../../../utils/jobStatusFilters";
import {
    ISSUE_PRIORITY_OPTIONS,
    getIssuePriorityLabel,
    getIssuePriorityTone,
    normalizeIssuePriority,
} from "../../../utils/models/JobPlan";
import { appConfirm } from "../../../utils/appDialog";
import { filterRecordsByCustomerTags } from "../../../utils/customerTags";
import { CUSTOMER_AREA_FILTERING_FEATURE_FLAG_ID } from "../../../utils/models/FeatureFlag";
import { getCompanyUserDisplayName, getCurrentCompanyUserIds, sortCompanyUsersByName } from "../../../utils/companyUsers";
import CreateJobFlowLauncher from "./CreateJobFlowLauncher";
import JobCommentsDialog from "./JobCommentsDialog";

const OPERATIONS_QUICK_OPERATION_STATUSES = JOB_OPERATIONS_STATUSES;
const OPERATIONS_QUICK_BILLING_STATUSES = JOB_OPERATIONS_BILLING_STATUSES;

const BILLING_QUICK_OPERATION_STATUSES = [JOB_OPERATION_STATUS.finished];

const BILLING_QUICK_BILLING_STATUSES = [
    JOB_BILLING_STATUS.draft,
    JOB_BILLING_STATUS.estimate,
    JOB_BILLING_STATUS.accepted,
    JOB_BILLING_STATUS.inProgress,
    JOB_BILLING_STATUS.expired,
    JOB_BILLING_STATUS.rejected
];

const JOB_LIST_VIEWS = ["operations", "billing"];
const DEFAULT_JOB_LIST_VIEW = "operations";

const OPERATION_STATUS_OPTIONS = [
    "Draft",
    "Estimate Pending",
    "Unscheduled",
    "Scheduled",
    "Waiting for Parts",
    "In Progress",
    "Finished",
    JOB_OPERATION_STATUS.canceled
];

const BILLING_STATUS_OPTIONS = [
    "Draft",
    "Estimate",
    "Accepted",
    "In Progress",
    "Invoiced",
    "Paid",
    "Comped",
    JOB_BILLING_STATUS.customerResolved,
    JOB_BILLING_STATUS.canceled,
    "Expired",
    "Rejected"
];

const JOB_SORT_OPTIONS = [
    { value: "dateCreated-desc", label: "Date Created: Newest First" },
    { value: "dateCreated-asc", label: "Date Created: Oldest First" },
    { value: "internalId-asc", label: "Job ID: A to Z" },
    { value: "internalId-desc", label: "Job ID: Z to A" },
    { value: "customerName-asc", label: "Customer: A to Z" },
    { value: "customerName-desc", label: "Customer: Z to A" },
    { value: "adminName-asc", label: "Admin: A to Z" },
    { value: "adminName-desc", label: "Admin: Z to A" },
    { value: "type-asc", label: "Job Type: A to Z" },
    { value: "type-desc", label: "Job Type: Z to A" },
    { value: "billingStatus-asc", label: "Billing Status: Workflow Order" },
    { value: "billingStatus-desc", label: "Billing Status: Reverse Order" },
    { value: "operationStatus-asc", label: "Operation Status: Workflow Order" },
    { value: "operationStatus-desc", label: "Operation Status: Reverse Order" },
    { value: "priority-asc", label: "Priority: Critical to Optional" },
    { value: "priority-desc", label: "Priority: Optional to Critical" },
    { value: "rate-desc", label: "Rate: High to Low" },
    { value: "rate-asc", label: "Rate: Low to High" },
    { value: "laborCost-desc", label: "Labor Cost: High to Low" },
    { value: "laborCost-asc", label: "Labor Cost: Low to High" },
    { value: "profit-desc", label: "Profit: High to Low" },
    { value: "profit-asc", label: "Profit: Low to High" },
];

const DEFAULT_SORT_DIRECTIONS = {
    dateCreated: "desc",
    internalId: "asc",
    customerName: "asc",
    adminName: "asc",
    type: "asc",
    billingStatus: "asc",
    operationStatus: "asc",
    priority: "asc",
    rate: "desc",
    laborCost: "desc",
    profit: "desc",
};

const billingStatusOrder = BILLING_STATUS_OPTIONS.reduce((acc, status, index) => {
    acc[status.toLowerCase()] = index;
    return acc;
}, {});

const operationStatusOrder = OPERATION_STATUS_OPTIONS.reduce((acc, status, index) => {
    acc[status.toLowerCase()] = index;
    return acc;
}, {});

const PRIORITY_FILTER_OPTIONS = ISSUE_PRIORITY_OPTIONS.map((option) => ({
    ...option,
    value: normalizeIssuePriority(option.value),
}));

const ALL_PRIORITY_FILTER_VALUES = PRIORITY_FILTER_OPTIONS.map((option) => option.value);

const getJobPriorityLevel = (job = {}) => (
    normalizeIssuePriority(job.issuePriorityLevel || job.priorityLevel || job.solutionTier)
);

const toMillis = (value) => {
    if (!value) return 0;
    if (typeof value.toMillis === "function") return value.toMillis();
    if (typeof value.toDate === "function") return value.toDate().getTime();
    if (value instanceof Date) return value.getTime();
    if (typeof value === "number") return value;

    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? 0 : parsed;
};

const compareText = (leftValue, rightValue, direction) => {
    const left = String(leftValue || "").trim();
    const right = String(rightValue || "").trim();

    if (!left && !right) return 0;
    if (!left) return 1;
    if (!right) return -1;

    const result = left.localeCompare(right, undefined, {
        numeric: true,
        sensitivity: "base",
    });

    return direction === "asc" ? result : -result;
};

const compareStatus = (leftValue, rightValue, direction, statusOrder) => {
    const left = String(leftValue || "").trim().toLowerCase();
    const right = String(rightValue || "").trim().toLowerCase();

    if (!left && !right) return 0;
    if (!left) return 1;
    if (!right) return -1;

    const leftRank = statusOrder[left] ?? 999;
    const rightRank = statusOrder[right] ?? 999;

    if (leftRank !== rightRank) {
        return direction === "asc" ? leftRank - rightRank : rightRank - leftRank;
    }

    return compareText(leftValue, rightValue, direction);
};

const compareDateCreated = (leftValue, rightValue, direction) => {
    const left = toMillis(leftValue);
    const right = toMillis(rightValue);

    if (!left && !right) return 0;
    if (!left) return 1;
    if (!right) return -1;

    return direction === "asc" ? left - right : right - left;
};

const compareNumber = (leftValue, rightValue, direction) => {
    const left = Number(leftValue || 0);
    const right = Number(rightValue || 0);
    const result = left - right;

    return direction === "asc" ? result : -result;
};

const normalizeAdminFilterId = (value) => String(value || "").trim();

const adminFilterIdSet = (values = []) => {
    const sourceValues = values instanceof Set ? Array.from(values) : values;
    const list = Array.isArray(sourceValues) ? sourceValues : [sourceValues];

    return new Set(list.map(normalizeAdminFilterId).filter(Boolean));
};

const buildCompanyUserFilterOption = (docSnap) => {
    const data = docSnap.data();
    const docId = docSnap.id;
    const primaryId = data.userId || data.id || data.uid || docId;
    const companyUserId = data.id || data.companyUserId || data.companyUserDocId || docId;
    const name = getCompanyUserDisplayName(data, "Admin");
    const roleName = data.roleName || data.role || "";
    const alternateIds = [
        primaryId,
        data.userId,
        data.uid,
        data.id,
        data.companyUserId,
        data.companyUserDocId,
        docId,
    ];

    return {
        ...data,
        id: primaryId,
        userId: primaryId,
        companyUserId,
        userName: name,
        name,
        label: `${name}${roleName ? ` - ${roleName}` : ""}`,
        value: primaryId,
        alternateIds: Array.from(adminFilterIdSet(alternateIds)),
    };
};

const findCompanyUserOptionById = (options = [], value) => {
    const normalizedValue = normalizeAdminFilterId(value);
    if (!normalizedValue) return null;

    return options.find((option) => {
        const ids = adminFilterIdSet([
            option.value,
            option.id,
            option.userId,
            option.companyUserId,
            option.companyUserDocId,
            ...(option.alternateIds || []),
        ]);

        return ids.has(normalizedValue);
    }) || null;
};

const getJobProfitCents = (job = {}) => Number(job.rate || 0) - Number(job.laborCost || 0);

const jobMatchesAdminFilters = (job = {}, adminFilterActive, adminLookupIds = new Set()) => {
    if (!adminFilterActive) return true;
    if (!adminLookupIds.size) return false;

    return adminLookupIds.has(normalizeAdminFilterId(job.adminId));
};

const sortJobs = (jobList, sortBy) => {
    const [sortField, sortDirection = "asc"] = sortBy.split("-");
    const direction = sortDirection === "desc" ? "desc" : "asc";

    return [...jobList].sort((left, right) => {
        let result = 0;

        switch (sortField) {
            case "dateCreated":
                result = compareDateCreated(left.dateCreated, right.dateCreated, direction);
                break;
            case "internalId":
                result = compareText(left.internalId, right.internalId, direction);
                break;
            case "customerName":
                result = compareText(left.customerName, right.customerName, direction);
                break;
            case "adminName":
                result = compareText(left.adminName, right.adminName, direction);
                break;
            case "type":
                result = compareText(left.type, right.type, direction);
                break;
            case "billingStatus":
                result = compareStatus(left.billingStatus, right.billingStatus, direction, billingStatusOrder);
                break;
            case "operationStatus":
                result = compareStatus(left.operationStatus, right.operationStatus, direction, operationStatusOrder);
                break;
            case "priority":
            case "solutionTier":
                result = compareNumber(
                    getJobPriorityLevel(left),
                    getJobPriorityLevel(right),
                    direction
                );
                break;
            case "rate":
                result = compareNumber(left.rate, right.rate, direction);
                break;
            case "laborCost":
                result = compareNumber(left.laborCost, right.laborCost, direction);
                break;
            case "profit":
                result = compareNumber(getJobProfitCents(left), getJobProfitCents(right), direction);
                break;
            default:
                result = compareDateCreated(left.dateCreated, right.dateCreated, "desc");
        }

        if (result !== 0) return result;

        return (
            compareDateCreated(left.dateCreated, right.dateCreated, "desc") ||
            compareText(left.internalId, right.internalId, "asc")
        );
    });
};

const getStatusKey = (value) => String(value || "").trim().toLowerCase();

const statusInFilter = (value, filters) => {
    if (!filters.length) return true;
    const allowed = new Set(filters.map(getStatusKey));
    return allowed.has(getStatusKey(value));
};

const priorityInFilter = (job, filters) => {
    if (!filters.length) return false;
    const allowed = new Set(filters.map((filter) => normalizeIssuePriority(filter)));
    return allowed.has(getJobPriorityLevel(job));
};

const filterSetEquals = (leftFilters = [], rightFilters = []) => {
    if (leftFilters.length !== rightFilters.length) return false;

    const rightKeys = new Set(rightFilters.map(getStatusKey));
    return leftFilters.every((filter) => rightKeys.has(getStatusKey(filter)));
};

const defaultFiltersForJobListView = (view) => (
    view === "billing"
        ? {
            operationFilters: BILLING_QUICK_OPERATION_STATUSES,
            billingFilters: BILLING_QUICK_BILLING_STATUSES,
            priorityFilters: ALL_PRIORITY_FILTER_VALUES,
        }
        : {
            operationFilters: OPERATIONS_QUICK_OPERATION_STATUSES,
            billingFilters: OPERATIONS_QUICK_BILLING_STATUSES,
            priorityFilters: ALL_PRIORITY_FILTER_VALUES,
        }
);

const filtersMatchJobListViewDefaults = (operationFilters, billingFilters, priorityFilters, view) => {
    const defaults = defaultFiltersForJobListView(view);

    return filterSetEquals(operationFilters, defaults.operationFilters) &&
        filterSetEquals(billingFilters, defaults.billingFilters) &&
        filterSetEquals(priorityFilters, defaults.priorityFilters);
};

const statusConstraint = (field, filters) => {
    if (!filters.length) return null;
    return filters.length === 1
        ? where(field, "==", filters[0])
        : where(field, "in", filters);
};

const chooseServerStatusConstraint = (operationFilters, billingFilters) => {
    if (operationFilters.length && billingFilters.length) {
        return operationFilters.length <= billingFilters.length
            ? statusConstraint("operationStatus", operationFilters)
            : statusConstraint("billingStatus", billingFilters);
    }

    if (operationFilters.length) return statusConstraint("operationStatus", operationFilters);
    if (billingFilters.length) return statusConstraint("billingStatus", billingFilters);

    return null;
};

const SortHeaderButton = ({ children, sortKey, activeSortKey, sortDirection, onSort }) => {
    const active = activeSortKey === sortKey;
    const Icon = active
        ? (sortDirection === "asc" ? FaSortAmountUp : FaSortAmountDown)
        : FaSort;

    return (
        <button
            type="button"
            onClick={() => onSort(sortKey)}
            className={`inline-flex items-center gap-1.5 text-left text-xs font-semibold uppercase tracking-wide transition ${active ? "text-blue-700" : "text-slate-500 hover:text-slate-900"}`}
            aria-label={`Sort jobs by ${children}`}
        >
            {children}
            <Icon className="text-[0.65rem]" aria-hidden="true" />
        </button>
    );
};

const getOutlinedButtonClass = workspaceButtonClass;

const Jobs = ({ fixedView } = {}) => {
    const { view: routeView } = useParams();
    const view = fixedView || routeView;
    const [searchParams, setSearchParams] = useSearchParams();
    const personalOnly = searchParams.get("assignedTo") === "me";
    const [jobs, setJobs] = useState([]);
    const [queueJobs, setQueueJobs] = useState([]);
    const [commentCounts, setCommentCounts] = useState({});
    const [commentJob, setCommentJob] = useState(null);
    const liveCommentCounts = useRef({});
    const [companyUserOptions, setCompanyUserOptions] = useState([]);

    const {
        recentlySelectedCompany,
        user,
        dataBaseUser,
        companyRole,
        companyUserAccess,
        selectedCustomerRegionTag,
        featureFlagsLoaded,
        isFeatureEnabled,
    } = useContext(Context);
    const { can, requirePermission } = useCompanyPermissions();
    const canViewJobs = can("20");
    const canViewCustomers = can("10");
    const canViewFinishedJobs = can(FINISHED_JOBS_PERMISSION_ID) &&
        featureFlagsLoaded && isFeatureEnabled("feature_flag_007");
    const canViewCompanyUsers = can("260");
    const navigate = useNavigate();

    const [searchTerm, setSearchTerm] = useState("");
    const [showFilterModal, setShowFilterModal] = useState(false);
    const [selectedJobIds, setSelectedJobIds] = useState(() => new Set());
    const [bulkOperationStatus, setBulkOperationStatus] = useState("");
    const [bulkBillingStatus, setBulkBillingStatus] = useState("");
    const [bulkPriorityLevel, setBulkPriorityLevel] = useState("");
    const [bulkAdminId, setBulkAdminId] = useState("");
    const [bulkUpdating, setBulkUpdating] = useState(false);
    const [customFiltersActive, setCustomFiltersActive] = useState(false);
    const customerAreaFilteringEnabled = featureFlagsLoaded && isFeatureEnabled(CUSTOMER_AREA_FILTERING_FEATURE_FLAG_ID);

    // Filter and Sort States
    const [operationStatusFilter, setOperationStatusFilter] = useState([
        ...OPERATIONS_QUICK_OPERATION_STATUSES
    ]);

    const [billingStatusFilter, setBillingStatusFilter] = useState([
        ...OPERATIONS_QUICK_BILLING_STATUSES
    ]);

    const [priorityFilter, setPriorityFilter] = useState([
        ...ALL_PRIORITY_FILTER_VALUES
    ]);

    const [adminFilterActive, setAdminFilterActive] = useState(false);
    const [adminIdFilter, setAdminIdFilter] = useState([]);
    const [sortBy, setSortBy] = useState("dateCreated-desc");

    const personalAdminIds = useMemo(() => getCurrentCompanyUserIds({
        user, dataBaseUser, companyUserAccess, companyId: recentlySelectedCompany,
    }), [user, dataBaseUser, companyUserAccess, recentlySelectedCompany]);
    const matchesPersonalScope = useCallback(
        (job) => !personalOnly || personalAdminIds.has(getJobAdminId(job)),
        [personalAdminIds, personalOnly]
    );

    const allAdminFilterValues = useMemo(
        () => Array.from(adminFilterIdSet(companyUserOptions.map((option) => option.value))),
        [companyUserOptions]
    );

    const adminFilterLookupIds = useMemo(() => {
        if (!adminFilterActive) return new Set();

        const selectedIds = adminFilterIdSet(adminIdFilter);
        const lookupIds = new Set(selectedIds);

        companyUserOptions.forEach((option) => {
            if (
                selectedIds.has(option.value) ||
                selectedIds.has(option.id) ||
                selectedIds.has(option.userId) ||
                selectedIds.has(option.companyUserId)
            ) {
                option.alternateIds?.forEach((id) => lookupIds.add(id));
            }
        });

        return lookupIds;
    }, [adminFilterActive, adminIdFilter, companyUserOptions]);

    const currentAdminFilterValues = useMemo(() => {
        const currentUserIds = adminFilterIdSet([
            user?.uid,
            user?.id,
            dataBaseUser?.id,
            dataBaseUser?.uid,
            dataBaseUser?.userId,
            companyUserAccess?.id,
            companyUserAccess?.uid,
            companyUserAccess?.userId,
            companyUserAccess?.companyUserId,
            companyUserAccess?.companyUserDocId,
        ]);

        const matchingOptions = companyUserOptions.filter((option) => (
            option.alternateIds?.some((id) => currentUserIds.has(id))
        ));

        if (matchingOptions.length) {
            return Array.from(adminFilterIdSet(matchingOptions.map((option) => option.value)));
        }

        return Array.from(currentUserIds).slice(0, 1);
    }, [
        companyUserAccess?.companyUserDocId,
        companyUserAccess?.companyUserId,
        companyUserAccess?.id,
        companyUserAccess?.uid,
        companyUserAccess?.userId,
        companyUserOptions,
        dataBaseUser?.id,
        dataBaseUser?.uid,
        dataBaseUser?.userId,
        user?.id,
        user?.uid,
    ]);

    const assignedToMeActive = useMemo(() => {
        if (!adminFilterActive || currentAdminFilterValues.length === 0) return false;

        const currentIds = adminFilterIdSet(currentAdminFilterValues);
        const selectedIds = adminFilterIdSet(adminIdFilter);

        return selectedIds.size === currentIds.size &&
            Array.from(currentIds).every((id) => selectedIds.has(id));
    }, [adminFilterActive, adminIdFilter, currentAdminFilterValues]);

    const getInitialJobListView = useCallback((viewValue) => {
        return JOB_LIST_VIEWS.includes(viewValue) ? viewValue : DEFAULT_JOB_LIST_VIEW;
    }, []);

    const currentJobListView = useMemo(
        () => getInitialJobListView(view),
        [view, getInitialJobListView]
    );

    useEffect(() => {
        setCommentJob(null);
    }, [recentlySelectedCompany, currentJobListView]);

    const handleCommentCountChange = useCallback((jobId, count) => {
        liveCommentCounts.current[jobId] = count;
        setCommentCounts((current) => ({ ...current, [jobId]: count }));
    }, []);

    const applyJobListViewFilters = useCallback((nextView) => {
        setCustomFiltersActive(false);

        if (nextView === "billing") {
            setOperationStatusFilter([...BILLING_QUICK_OPERATION_STATUSES]);
            setBillingStatusFilter([...BILLING_QUICK_BILLING_STATUSES]);
            setPriorityFilter([...ALL_PRIORITY_FILTER_VALUES]);
            return;
        }

        setOperationStatusFilter([...OPERATIONS_QUICK_OPERATION_STATUSES]);
        setBillingStatusFilter([...OPERATIONS_QUICK_BILLING_STATUSES]);
        setPriorityFilter([...ALL_PRIORITY_FILTER_VALUES]);
    }, []);

    useEffect(() => {
        const nextView = getInitialJobListView(view);
        applyJobListViewFilters(nextView);
    }, [view, getInitialJobListView, applyJobListViewFilters]);

    useEffect(() => {
        if (!view || !JOB_LIST_VIEWS.includes(view)) {
            navigate({ pathname: `/company/jobs/${DEFAULT_JOB_LIST_VIEW}`, search: searchParams.toString() }, { replace: true });
        }
    }, [view, navigate, searchParams]);

    useEffect(() => {
        let cancelled = false;

        const fetchCompanyUsers = async () => {
            if (!recentlySelectedCompany || !canViewCompanyUsers) {
                setCompanyUserOptions([]);
                return;
            }

            try {
                const usersSnap = await getDocs(collection(db, "companies", recentlySelectedCompany, "companyUsers"));
                if (cancelled) return;

                setCompanyUserOptions(sortCompanyUsersByName(usersSnap.docs.map(buildCompanyUserFilterOption)));
            } catch (error) {
                console.error("Error fetching company users for job filters: ", error);
                if (!cancelled) setCompanyUserOptions([]);
            }
        };

        fetchCompanyUsers();

        return () => {
            cancelled = true;
        };
    }, [recentlySelectedCompany, canViewCompanyUsers]);

    const fetchJobs = useCallback(async () => {
        if (!recentlySelectedCompany) {
            setJobs([]);
            return;
        }

        try {
            const workOrdersRef = collection(db, "companies", recentlySelectedCompany, "workOrders");
            const customerDocs = canViewCustomers
                ? (await getDocs(collection(db, "companies", recentlySelectedCompany, "customers"))).docs
                : [];
            const customersById = new Map(customerDocs.map((customerDoc) => [
                customerDoc.id,
                { id: customerDoc.id, ...customerDoc.data() },
            ]));
            const filterJobsForRegionalAccess = (records) => filterRecordsByCustomerTags({
                records,
                customersById,
                role: companyRole,
                userAccess: companyUserAccess,
                selectedRegionTag: selectedCustomerRegionTag,
                regionalAccessEnabled: customerAreaFilteringEnabled,
            });

            if (!customFiltersActive && currentJobListView === "billing") {
                const finishedSnapshot = await getDocs(
                    query(workOrdersRef, where("operationStatus", "==", JOB_OPERATION_STATUS.finished))
                );

                setJobs(
                    filterJobsForRegionalAccess(finishedSnapshot.docs
                        .map(doc => Job.fromFirestore(doc))
                        .filter(isFinishedOutstandingJob))
                );
                return;
            }

            let serverConstraint = chooseServerStatusConstraint(operationStatusFilter, billingStatusFilter);
            if (!canViewJobs && currentJobListView === "billing") {
                serverConstraint = where("operationStatus", "==", JOB_OPERATION_STATUS.finished);
            } else if (personalOnly && !customFiltersActive && currentJobListView === "operations") {
                serverConstraint = statusConstraint("operationStatus", OPERATIONS_QUICK_OPERATION_STATUSES);
            }
            const jobsQuery = serverConstraint ? query(workOrdersRef, serverConstraint) : workOrdersRef;

            const querySnapshot = await getDocs(jobsQuery);
            const jobsList = querySnapshot.docs
                .map(doc => Job.fromFirestore(doc))
                .filter((job) => (
                    statusInFilter(job.operationStatus, operationStatusFilter) &&
                    statusInFilter(job.billingStatus, billingStatusFilter)
                ));
            setJobs(filterJobsForRegionalAccess(jobsList));
        } catch (error) {
            console.error("Error fetching jobs: ", error);
        }
    }, [
        recentlySelectedCompany,
        operationStatusFilter,
        billingStatusFilter,
        currentJobListView,
        canViewJobs,
        canViewCustomers,
        customFiltersActive,
        personalOnly,
        companyRole,
        companyUserAccess,
        selectedCustomerRegionTag,
        customerAreaFilteringEnabled
    ]);

    useEffect(() => {
        fetchJobs();
    }, [fetchJobs]);

    const scopedJobs = useMemo(() => jobs.filter(matchesPersonalScope), [jobs, matchesPersonalScope]);
    const visibleJobs = useMemo(() => {
        const normalizedSearchTerm = searchTerm.trim().toLowerCase();

        const priorityFilteredJobs = scopedJobs.filter((job) => priorityInFilter(job, priorityFilter));

        const filteredJobs = normalizedSearchTerm
            ? priorityFilteredJobs.filter(job =>
                [
                    job.customerName,
                    job.adminName,
                    job.internalId,
                    job.type,
                    job.description,
                    job.billingStatus,
                    job.operationStatus,
                    getIssuePriorityLabel(getJobPriorityLevel(job)),
                ].some((value) => String(value || "").toLowerCase().includes(normalizedSearchTerm))
            )
            : priorityFilteredJobs;

        return sortJobs(
            filteredJobs.filter((job) => personalOnly || jobMatchesAdminFilters(job, adminFilterActive, adminFilterLookupIds)),
            sortBy
        );
    }, [adminFilterActive, adminFilterLookupIds, personalOnly, priorityFilter, scopedJobs, searchTerm, sortBy]);

    useEffect(() => {
        setSelectedJobIds((previousIds) => {
            if (previousIds.size === 0) return previousIds;

            const availableJobIds = new Set(scopedJobs.map((job) => job.id));
            const nextIds = new Set(
                [...previousIds].filter((jobId) => availableJobIds.has(jobId))
            );

            return nextIds.size === previousIds.size ? previousIds : nextIds;
        });
    }, [scopedJobs]);

    const selectedJobs = useMemo(
        () => scopedJobs.filter((job) => selectedJobIds.has(job.id)),
        [scopedJobs, selectedJobIds]
    );

    const selectedVisibleCount = useMemo(
        () => visibleJobs.filter((job) => selectedJobIds.has(job.id)).length,
        [visibleJobs, selectedJobIds]
    );

    const selectedBulkAdmin = useMemo(
        () => findCompanyUserOptionById(companyUserOptions, bulkAdminId),
        [bulkAdminId, companyUserOptions]
    );

    const hasBulkJobUpdates = Boolean(
        bulkOperationStatus ||
        bulkBillingStatus ||
        bulkPriorityLevel ||
        bulkAdminId
    );

    const allVisibleJobsSelected = visibleJobs.length > 0 &&
        visibleJobs.every((job) => selectedJobIds.has(job.id));

    const toggleJobSelection = useCallback((jobId) => {
        setSelectedJobIds((previousIds) => {
            const nextIds = new Set(previousIds);

            if (nextIds.has(jobId)) {
                nextIds.delete(jobId);
            } else {
                nextIds.add(jobId);
            }

            return nextIds;
        });
    }, []);

    const handleSelectAllVisibleJobs = useCallback((checked) => {
        setSelectedJobIds((previousIds) => {
            const nextIds = new Set(previousIds);

            visibleJobs.forEach((job) => {
                if (checked) {
                    nextIds.add(job.id);
                } else {
                    nextIds.delete(job.id);
                }
            });

            return nextIds;
        });
    }, [visibleJobs]);

    const clearBatchSelection = useCallback(() => {
        setSelectedJobIds(new Set());
        setBulkOperationStatus("");
        setBulkBillingStatus("");
        setBulkPriorityLevel("");
        setBulkAdminId("");
    }, []);

    const fetchAllJobs = useCallback(async () => {
        if (!recentlySelectedCompany || !canViewJobs) {
            setQueueJobs([]);
            return;
        }

        try {
            const [querySnapshot, customerSnapshot] = await Promise.all([
                getDocs(collection(db, "companies", recentlySelectedCompany, "workOrders")),
                canViewCustomers
                    ? getDocs(collection(db, "companies", recentlySelectedCompany, "customers"))
                    : { docs: [] },
            ]);
            const rawJobs = querySnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
            const customersById = new Map(customerSnapshot.docs.map((customerDoc) => [
                customerDoc.id,
                { id: customerDoc.id, ...customerDoc.data() },
            ]));
            const visibleJobsForCounts = filterRecordsByCustomerTags({
                records: rawJobs,
                customersById,
                role: companyRole,
                userAccess: companyUserAccess,
                selectedRegionTag: selectedCustomerRegionTag,
                regionalAccessEnabled: customerAreaFilteringEnabled,
            });
            setQueueJobs(visibleJobsForCounts.map((job) => ({
                adminId: getJobAdminId(job),
                operationStatus: job.operationStatus ?? job.status,
                billingStatus: job.billingStatus,
            })));
        } catch (error) {
            console.error("Error fetching job summary data: ", error);
            setQueueJobs([]);
        }
    }, [recentlySelectedCompany, canViewJobs, canViewCustomers, companyRole, companyUserAccess, selectedCustomerRegionTag, customerAreaFilteringEnabled]);

    useEffect(() => {
        fetchAllJobs();
    }, [fetchAllJobs]);

    useEffect(() => {
        let cancelled = false;
        liveCommentCounts.current = {};
        const fetchCommentCounts = async () => {
            if (!recentlySelectedCompany || !canViewJobs || visibleJobs.length === 0) {
                setCommentCounts({});
                return;
            }

            try {
                const countsArray = await Promise.all(
                    visibleJobs.map(async (job) => {
                        const commentsRef = collection(
                            db,
                            "companies",
                            recentlySelectedCompany,
                            "workOrders",
                            job.id,
                            "comments"
                        );

                        const unresolvedCommentsQ = query(
                            commentsRef,
                            where("resolved", "==", false)
                        );

                        const snap = await getDocs(unresolvedCommentsQ);

                        return {
                            jobId: job.id,
                            count: snap.size,
                        };
                    })
                );

                const countsMap = countsArray.reduce((acc, item) => {
                    acc[item.jobId] = item.count;
                    return acc;
                }, {});

                if (!cancelled) setCommentCounts({ ...countsMap, ...liveCommentCounts.current });
            } catch (error) {
                console.error("Error fetching comment counts: ", error);
            }
        };

        fetchCommentCounts();
        return () => { cancelled = true; };
    }, [visibleJobs, recentlySelectedCompany, canViewJobs]);

    const clearPersonalScope = () => {
        if (!personalOnly) return;
        const nextParams = new URLSearchParams(searchParams);
        nextParams.delete("assignedTo");
        setSearchParams(nextParams, { replace: true });
    };

    const handleApplyFilters = (
        newOperationFilters,
        newBillingFilters,
        newAdminFilters,
        nextAdminFilterActive = false,
        newPriorityFilters = ALL_PRIORITY_FILTER_VALUES
    ) => {
        setCustomFiltersActive(!filtersMatchJobListViewDefaults(
            newOperationFilters,
            newBillingFilters,
            newPriorityFilters,
            currentJobListView
        ));
        setOperationStatusFilter(newOperationFilters);
        setBillingStatusFilter(newBillingFilters);
        setPriorityFilter(newPriorityFilters);
        if (!filterSetEquals(newAdminFilters, currentAdminFilterValues)) clearPersonalScope();
        setAdminFilterActive(nextAdminFilterActive);
        setAdminIdFilter(newAdminFilters);
        setShowFilterModal(false);
    };

    const handleJobListViewChange = (nextView) => {
        applyJobListViewFilters(nextView);
        navigate({ pathname: `/company/jobs/${nextView}`, search: searchParams.toString() });
    };

    const handleAssignedToMeFilter = () => {
        if (personalOnly) return;
        if (currentAdminFilterValues.length === 0) {
            toast.error("Could not find your admin id for this company.");
            return;
        }

        setAdminFilterActive(true);
        setAdminIdFilter(currentAdminFilterValues);
    };

    const handleCompanyWideFilter = () => {
        clearPersonalScope();
        setAdminFilterActive(false);
        setAdminIdFilter([]);
    };

    const activeQuickFilter = useMemo(() => {
        return customFiltersActive ? "custom" : currentJobListView;
    }, [currentJobListView, customFiltersActive]);

    const adminScopeLabel = useMemo(() => {
        if (personalOnly) return "Assigned to me";
        if (!adminFilterActive) return "Company wide";
        if (assignedToMeActive) return "Assigned to me";
        if (adminIdFilter.length === 0) return "No admins selected";

        return `${adminIdFilter.length} admin${adminIdFilter.length === 1 ? "" : "s"} selected`;
    }, [adminFilterActive, adminIdFilter.length, assignedToMeActive, personalOnly]);

    const [activeSortKey, activeSortDirection = "asc"] = sortBy.split("-");
    const canUpdateJobs = canViewJobs && can(UPDATE_JOBS_PERMISSION_ID);

    const handleHeaderSort = (nextSortKey) => {
        if (activeSortKey === nextSortKey) {
            setSortBy(`${nextSortKey}-${activeSortDirection === "asc" ? "desc" : "asc"}`);
            return;
        }

        setSortBy(`${nextSortKey}-${DEFAULT_SORT_DIRECTIONS[nextSortKey] || "asc"}`);
    };

    const handleApplyBatchJobUpdate = async () => {
        if (!requirePermission("24", "update jobs")) return;

        if (selectedJobs.length === 0) {
            toast.error("Select at least one job.");
            return;
        }

        if (!recentlySelectedCompany) {
            toast.error("Select a company before updating jobs.");
            return;
        }

        if (!hasBulkJobUpdates) {
            toast.error("Choose at least one field to update.");
            return;
        }

        if (bulkAdminId && !selectedBulkAdmin) {
            toast.error("Choose a valid admin before updating jobs.");
            return;
        }

        const selectedLabels = [
            bulkPriorityLevel ? `priority to ${getIssuePriorityLabel(bulkPriorityLevel)}` : null,
            bulkBillingStatus ? `billing status to ${bulkBillingStatus}` : null,
            bulkOperationStatus ? `operation status to ${bulkOperationStatus}` : null,
            selectedBulkAdmin ? `admin to ${selectedBulkAdmin.name || selectedBulkAdmin.userName || "Admin"}` : null,
        ].filter(Boolean);

        const ok = await appConfirm({
            title: "Update Selected Jobs",
            message: `Update ${selectedJobs.length} selected job${selectedJobs.length === 1 ? "" : "s"}: ${selectedLabels.join(", ")}?`,
            confirmLabel: "Update Jobs",
        });

        if (!ok) return;

        const toastId = toast.loading(`Updating ${selectedJobs.length} job${selectedJobs.length === 1 ? "" : "s"}...`);

        try {
            setBulkUpdating(true);

            const nowMillis = Date.now();
            const updates = {
                updatedAt: serverTimestamp(),
                updatedAtMillis: nowMillis,
            };

            if (bulkOperationStatus) {
                updates.operationStatus = bulkOperationStatus;
            }

            if (bulkBillingStatus) {
                updates.billingStatus = bulkBillingStatus;
            }

            if (bulkPriorityLevel) {
                const nextPriorityLevel = normalizeIssuePriority(bulkPriorityLevel);
                const nextPriorityLabel = getIssuePriorityLabel(nextPriorityLevel);

                updates.issuePriorityLevel = nextPriorityLevel;
                updates.issuePriorityLabel = nextPriorityLabel;
                updates.priorityLevel = nextPriorityLevel;
                updates.priorityLabel = nextPriorityLabel;
                updates.solutionTier = nextPriorityLevel;
                updates.solutionTierLabel = nextPriorityLabel;
            }

            if (bulkAdminId && selectedBulkAdmin) {
                updates.adminId = selectedBulkAdmin.id || selectedBulkAdmin.userId || selectedBulkAdmin.value || bulkAdminId;
                updates.adminName = selectedBulkAdmin.name || selectedBulkAdmin.userName || "Admin";
            }

            const writeChunkSize = 450;

            for (let index = 0; index < selectedJobs.length; index += writeChunkSize) {
                const chunk = selectedJobs.slice(index, index + writeChunkSize);
                const batch = writeBatch(db);

                chunk.forEach((job) => {
                    batch.update(
                        doc(db, "companies", recentlySelectedCompany, "workOrders", job.id),
                        updates
                    );
                });

                await batch.commit();
            }

            clearBatchSelection();
            await Promise.all([fetchJobs(), fetchAllJobs()]);
            toast.success("Selected jobs updated.", { id: toastId });
        } catch (error) {
            console.error("Error applying batch job update:", error);
            toast.error(userFacingErrorMessage(error, error?.message || "Failed to update selected jobs."), { id: toastId });
        } finally {
            setBulkUpdating(false);
        }
    };

    const uniqueJobsCount = useMemo(() => {
        const ids = new Set(
            (visibleJobs || [])
                .map((e) => (e?.internalId ?? "").toString().trim())
                .filter(Boolean)
        );

        return ids.size;
    }, [visibleJobs]);

    const jobSummary = useMemo(() => {
        const scopedQueueJobs = queueJobs.filter(matchesPersonalScope);
        return {
            visibleRateCents: visibleJobs.reduce((total, job) => total + Number(job.rate || 0), 0),
            draftOperationCount: scopedQueueJobs.filter(isDraftOperationJob).length,
            acceptedNotScheduledCount: scopedQueueJobs.filter(isAcceptedNotScheduledJob).length,
            finishedOutstandingCount: scopedQueueJobs.filter(isFinishedOutstandingJob).length,
        };
    }, [matchesPersonalScope, queueJobs, visibleJobs]);

    const primaryQueueMetric = useMemo(() => {
        if (currentJobListView === "billing") {
            return {
                label: "Finished Not Invoiced",
                value: jobSummary.finishedOutstandingCount,
                detail: "Finished jobs needing billing action",
                tone: "blue",
            };
        }

        return {
            label: "Draft Operations",
            value: jobSummary.draftOperationCount,
            detail: "Billing or operation status Draft",
            tone: "red",
        };
    }, [currentJobListView, jobSummary]);

    const getStatusClass = jobStatusClass;

    const getSolutionTierClass = (tier) => {
        switch (getIssuePriorityTone(tier)) {
            case "red":
                return "bg-red-100 text-red-800";
            case "amber":
                return "bg-amber-100 text-amber-800";
            case "blue":
                return "bg-blue-100 text-blue-800";
            case "emerald":
                return "bg-emerald-100 text-emerald-800";
            default:
                return "bg-slate-100 text-slate-700";
        }
    };

    const renderSolutionTier = (tier) => {
        const normalizedTier = normalizeIssuePriority(tier);
        return (
            <span className={`px-3 py-1 text-xs font-bold leading-none rounded-full ${getSolutionTierClass(normalizedTier)}`}>
                {normalizedTier} - {getIssuePriorityLabel(normalizedTier)}
            </span>
        );
    };

    const moneyFromCents = (value) => {
        return new Intl.NumberFormat("en-US", {
            style: "currency",
            currency: "USD",
        }).format((Number(value || 0) || 0) / 100);
    };

    const JobMetricCard = ({ label, value, detail, tone = "slate" }) => {
        const toneClasses = {
            slate: "border-slate-200 bg-slate-50 text-slate-950",
            blue: "border-blue-200 bg-slate-50 text-slate-950",
            amber: "border-amber-200 bg-slate-50 text-slate-950",
            red: "border-red-200 bg-red-50 text-red-950",
            green: "border-emerald-200 bg-slate-50 text-slate-950",
        };

        return (
            <div className={`rounded-lg border p-4 shadow-sm ${toneClasses[tone] || toneClasses.slate}`}>
                <p className="text-xs font-bold uppercase tracking-wide text-slate-500">{label}</p>
                <p className="mt-1 text-xl font-bold leading-tight">{value}</p>
                {detail && (
                    <p className="mt-1 text-sm text-slate-600">{detail}</p>
                )}
            </div>
        );
    };

    const FilterModal = ({ onClose, applyFilters }) => {
        const [tempOperationFilters, setTempOperationFilters] = useState(operationStatusFilter);
        const [tempBillingFilters, setTempBillingFilters] = useState(billingStatusFilter);
        const [tempPriorityFilters, setTempPriorityFilters] = useState(priorityFilter);
        const [tempAdminFilters, setTempAdminFilters] = useState(
            personalOnly ? currentAdminFilterValues : (adminFilterActive ? adminIdFilter : allAdminFilterValues)
        );

        const handleOperationChange = (status) => {
            setTempOperationFilters(prev =>
                prev.includes(status)
                    ? prev.filter(s => s !== status)
                    : [...prev, status]
            );
        };

        const handleBillingChange = (status) => {
            setTempBillingFilters(prev =>
                prev.includes(status)
                    ? prev.filter(s => s !== status)
                    : [...prev, status]
            );
        };

        const handlePriorityChange = (priority) => {
            setTempPriorityFilters(prev =>
                prev.includes(priority)
                    ? prev.filter((value) => value !== priority)
                    : [...prev, priority]
            );
        };

        const handleAdminChange = (adminId) => {
            setTempAdminFilters(prev =>
                prev.includes(adminId)
                    ? prev.filter(id => id !== adminId)
                    : [...prev, adminId]
            );
        };

        const handleSelectAllAdmins = () => {
            setTempAdminFilters(allAdminFilterValues);
        };

        const handleDeselectAllAdmins = () => {
            setTempAdminFilters([]);
        };

        const handleSelectAllPriorities = () => {
            setTempPriorityFilters([...ALL_PRIORITY_FILTER_VALUES]);
        };

        const handleDeselectAllPriorities = () => {
            setTempPriorityFilters([]);
        };

        const tempAdminFilterActive = tempAdminFilters.length !== allAdminFilterValues.length ||
            tempAdminFilters.some((id) => !allAdminFilterValues.includes(id));

        return (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
                <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
                    <h3 className="mb-5 text-xl font-bold text-slate-950">Filter & Sort</h3>

                    <div className="space-y-5">
                        <div>
                            <label className="mb-2 block text-xs font-bold uppercase tracking-wide text-slate-500">Sort</label>
                            <select
                                value={sortBy}
                                onChange={(e) => setSortBy(e.target.value)}
                                className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                            >
                                {JOB_SORT_OPTIONS.map((option) => (
                                    <option key={option.value} value={option.value}>
                                        {option.label}
                                    </option>
                                ))}
                            </select>
                        </div>

                        <div>
                            <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                                <label className="block text-xs font-bold uppercase tracking-wide text-slate-500">
                                    Priority
                                </label>

                                <div className="flex flex-wrap gap-2">
                                    <button
                                        type="button"
                                        onClick={handleSelectAllPriorities}
                                        className="rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-bold text-slate-700 transition hover:bg-slate-100"
                                    >
                                        Select All
                                    </button>

                                    <button
                                        type="button"
                                        onClick={handleDeselectAllPriorities}
                                        className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 transition hover:bg-slate-50"
                                    >
                                        Deselect All
                                    </button>
                                </div>
                            </div>

                            <div className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
                                {PRIORITY_FILTER_OPTIONS.map((option) => (
                                    <label key={option.value} className="flex cursor-pointer items-center space-x-3">
                                        <input
                                            type="checkbox"
                                            checked={tempPriorityFilters.includes(option.value)}
                                            onChange={() => handlePriorityChange(option.value)}
                                            className="form-checkbox h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                                        />
                                        <span className="text-sm text-slate-700">
                                            {option.value} - {option.label}
                                        </span>
                                    </label>
                                ))}
                            </div>
                        </div>

                        <div>
                            <label className="mb-3 block text-xs font-bold uppercase tracking-wide text-slate-500">
                                Operational Status
                            </label>

                            <div className="grid grid-cols-2 gap-x-6 gap-y-3">
                                {OPERATION_STATUS_OPTIONS.map(status => (
                                    <label key={status} className="flex cursor-pointer items-center space-x-3">
                                        <input
                                            type="checkbox"
                                            checked={tempOperationFilters.includes(status)}
                                            onChange={() => handleOperationChange(status)}
                                            className="form-checkbox h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                                        />
                                        <span className="text-sm text-slate-700">{status}</span>
                                    </label>
                                ))}
                            </div>
                        </div>

                        <div>
                            <label className="mb-3 block text-xs font-bold uppercase tracking-wide text-slate-500">
                                Billing Status
                            </label>

                            <div className="grid grid-cols-2 gap-x-6 gap-y-3">
                                {BILLING_STATUS_OPTIONS.map(status => (
                                    <label key={status} className="flex cursor-pointer items-center space-x-3">
                                        <input
                                            type="checkbox"
                                            checked={tempBillingFilters.includes(status)}
                                            onChange={() => handleBillingChange(status)}
                                            className="form-checkbox h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                                        />
                                        <span className="text-sm text-slate-700">{status}</span>
                                    </label>
                                ))}
                            </div>
                        </div>

                        <div>
                            <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                                <label className="block text-xs font-bold uppercase tracking-wide text-slate-500">
                                    Admins
                                </label>

                                <div className="flex flex-wrap gap-2">
                                    <button
                                        type="button"
                                        onClick={handleSelectAllAdmins}
                                        className="rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-bold text-slate-700 transition hover:bg-slate-100"
                                    >
                                        Select All
                                    </button>

                                    <button
                                        type="button"
                                        onClick={handleDeselectAllAdmins}
                                        className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 transition hover:bg-slate-50"
                                    >
                                        Deselect All
                                    </button>
                                </div>
                            </div>

                            {companyUserOptions.length === 0 ? (
                                <div className="rounded-md border border-dashed border-slate-300 bg-slate-50 p-3 text-sm text-slate-500">
                                    No company admins found.
                                </div>
                            ) : (
                                <div className="max-h-56 overflow-y-auto rounded-md border border-slate-200 p-3">
                                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                        {companyUserOptions.map((admin) => (
                                            <label key={admin.value} className="flex cursor-pointer items-center space-x-3">
                                                <input
                                                    type="checkbox"
                                                    checked={tempAdminFilters.includes(admin.value)}
                                                    onChange={() => handleAdminChange(admin.value)}
                                                    className="form-checkbox h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                                                />
                                                <span className="text-sm text-slate-700">{admin.label}</span>
                                            </label>
                                        ))}
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>

                    <div className="mt-6 flex justify-end gap-3">
                        <button
                            type="button"
                            onClick={onClose}
                            className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700 shadow-sm transition hover:bg-slate-50"
                        >
                            Cancel
                        </button>

                        <button
                            type="button"
                            onClick={() => applyFilters(
                                tempOperationFilters,
                                tempBillingFilters,
                                tempAdminFilters,
                                tempAdminFilterActive,
                                tempPriorityFilters
                            )}
                            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-bold text-white shadow-sm transition hover:bg-blue-700"
                        >
                            Apply
                        </button>
                    </div>
                </div>
            </div>
        );
    };

    return (
        <div className="min-h-screen bg-slate-50 px-2 py-6 text-slate-900 sm:px-3 lg:px-4">
            <div className="w-full space-y-6">
                <WorkspaceHeader
                    title={currentJobListView === "billing" ? "Finished Jobs" : "Jobs"}
                    eyebrow={currentJobListView === "billing" ? "Company finance" : "Company operations"}
                    description={currentJobListView === "billing"
                        ? "Review finished work that needs billing."
                        : "Track jobs, service schedules, and operational status."}
                    meta={<><span className="workspace-header-badge">Jobs: {visibleJobs.length}</span><span className="workspace-header-badge">Unique IDs: {uniqueJobsCount}</span></>}
                    actions={
                        <div className="flex flex-wrap gap-2 lg:justify-end">
                            {can("920") && <button
                                type="button"
                                onClick={() => navigate("/company/settings/job-templates")}
                                className="inline-flex items-center justify-center rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700 shadow-sm transition hover:bg-slate-50"
                            >
                                Job Templates
                            </button>}

                            {can("400") && featureFlagsLoaded && isFeatureEnabled("feature_flag_004") && <button
                                type="button"
                                onClick={() => navigate("/company/sales/catalog-items")}
                                className="inline-flex items-center justify-center rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700 shadow-sm transition hover:bg-slate-50"
                            >
                                Services
                            </button>}

                            {can("850") && <button
                                type="button"
                                onClick={() => navigate("/company/product-catalog")}
                                className="inline-flex items-center justify-center rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700 shadow-sm transition hover:bg-slate-50"
                            >
                                Products
                            </button>}

                            <CreateJobFlowLauncher />
                        </div>
                    }
                />

                <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                    <JobMetricCard
                        label="Shown Rate"
                        value={moneyFromCents(jobSummary.visibleRateCents)}
                        detail={`${visibleJobs.length} jobs in this view`}
                        tone="blue"
                    />

                    <JobMetricCard
                        label={primaryQueueMetric.label}
                        value={primaryQueueMetric.value}
                        detail={primaryQueueMetric.detail}
                        tone={primaryQueueMetric.tone}
                    />

                    {currentJobListView === "operations" && (
                        <JobMetricCard
                            label="Accepted Not Scheduled"
                            value={jobSummary.acceptedNotScheduledCount}
                            detail="Billing accepted and operation Unscheduled"
                            tone="green"
                        />
                    )}
                </section>

                <section className="rounded-lg border border-slate-200 bg-white shadow-sm">
                    <div className="flex flex-wrap gap-2 border-b border-slate-200 p-5">
                        {canViewJobs && <button
                            type="button"
                            onClick={() => handleJobListViewChange("operations")}
                            className={getOutlinedButtonClass({
                                tone: "blue",
                                active: activeQuickFilter === "operations",
                            })}
                        >
                            Operations
                        </button>}
                        {canViewFinishedJobs && <button
                            type="button"
                            onClick={() => handleJobListViewChange("billing")}
                            className={getOutlinedButtonClass({
                                tone: "emerald",
                                active: activeQuickFilter === "billing",
                            })}
                        >
                            Finished Not Invoiced
                        </button>}
                        <button
                            type="button"
                            onClick={handleAssignedToMeFilter}
                            className={getOutlinedButtonClass({
                                tone: "amber",
                                active: personalOnly || assignedToMeActive,
                            })}
                        >
                            Assigned to me
                        </button>
                        <button
                            type="button"
                            onClick={handleCompanyWideFilter}
                            className={getOutlinedButtonClass({
                                tone: "slate",
                                active: !personalOnly && !adminFilterActive,
                            })}
                        >
                            Company Wide
                        </button>
                    </div>
                    <div className="grid gap-3 border-b border-slate-200 p-5 lg:grid-cols-[minmax(280px,1fr)_auto] lg:items-center">
                        <input
                            value={searchTerm}
                            onChange={(e) => setSearchTerm(e.target.value)}
                            className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-sm placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                            type="text"
                            placeholder="Search by customer, admin, ID, status, or description..."
                        />

                        <button
                            onClick={() => setShowFilterModal(true)}
                            className="inline-flex items-center justify-center rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700 shadow-sm transition hover:bg-slate-50"
                        >
                            Filter & Sort
                        </button>
                    </div>

                    {canUpdateJobs && selectedJobIds.size > 0 && (
                        <div className="border-b border-blue-100 bg-blue-50 p-5">
                            <div className="flex flex-col gap-4 xl:flex-row xl:items-end xl:justify-between">
                                <div>
                                    <p className="text-sm font-bold text-blue-950">
                                        {selectedJobIds.size} selected
                                    </p>
                                    <p className="mt-1 text-sm text-blue-800">
                                        {selectedVisibleCount} selected in the current view.
                                    </p>
                                </div>

                                <div className="grid flex-1 grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:max-w-5xl">
                                    <label className="block">
                                        <span className="text-xs font-bold uppercase tracking-wide text-blue-900">
                                            Priority
                                        </span>
                                        <select
                                            value={bulkPriorityLevel}
                                            onChange={(event) => setBulkPriorityLevel(event.target.value)}
                                            disabled={bulkUpdating}
                                            className="mt-1 w-full rounded-md border border-blue-200 bg-white p-2.5 text-sm text-slate-800 shadow-sm focus:border-blue-500 focus:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-60"
                                        >
                                            <option value="">Leave unchanged</option>
                                            {ISSUE_PRIORITY_OPTIONS.map((option) => (
                                                <option key={option.value} value={option.value}>
                                                    {option.value} - {option.label}
                                                </option>
                                            ))}
                                        </select>
                                    </label>

                                    <label className="block">
                                        <span className="text-xs font-bold uppercase tracking-wide text-blue-900">
                                            Billing Status
                                        </span>
                                        <select
                                            value={bulkBillingStatus}
                                            onChange={(event) => setBulkBillingStatus(event.target.value)}
                                            disabled={bulkUpdating}
                                            className="mt-1 w-full rounded-md border border-blue-200 bg-white p-2.5 text-sm text-slate-800 shadow-sm focus:border-blue-500 focus:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-60"
                                        >
                                            <option value="">Leave unchanged</option>
                                            {BILLING_STATUS_OPTIONS.map((status) => (
                                                <option key={status} value={status}>
                                                    {status}
                                                </option>
                                            ))}
                                        </select>
                                    </label>

                                    <label className="block">
                                        <span className="text-xs font-bold uppercase tracking-wide text-blue-900">
                                            Operation Status
                                        </span>
                                        <select
                                            value={bulkOperationStatus}
                                            onChange={(event) => setBulkOperationStatus(event.target.value)}
                                            disabled={bulkUpdating}
                                            className="mt-1 w-full rounded-md border border-blue-200 bg-white p-2.5 text-sm text-slate-800 shadow-sm focus:border-blue-500 focus:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-60"
                                        >
                                            <option value="">Leave unchanged</option>
                                            {OPERATION_STATUS_OPTIONS.map((status) => (
                                                <option key={status} value={status}>
                                                    {status}
                                                </option>
                                            ))}
                                        </select>
                                    </label>

                                    <div className="min-w-0">
                                        <label htmlFor="bulk-job-admin" className="text-xs font-bold uppercase tracking-wide text-blue-900">
                                            Admin
                                        </label>
                                        <CompanyUserSelect
                                            inputId="bulk-job-admin"
                                            value={selectedBulkAdmin}
                                            options={companyUserOptions}
                                            onChange={(admin) => setBulkAdminId(admin?.value || "")}
                                            isDisabled={bulkUpdating || companyUserOptions.length === 0}
                                            isClearable
                                            placeholder={companyUserOptions.length ? "Leave unchanged" : "No admins available"}
                                            className="mt-1 text-sm"
                                        />
                                    </div>
                                </div>

                                <div className="flex flex-col gap-2 sm:flex-row xl:flex-none">
                                    <button
                                        type="button"
                                        onClick={handleApplyBatchJobUpdate}
                                        disabled={bulkUpdating || !hasBulkJobUpdates}
                                        className={getOutlinedButtonClass({ tone: "blue", className: "py-2.5 font-bold" })}
                                    >
                                        {bulkUpdating ? "Updating..." : "Update Selected"}
                                    </button>

                                    <button
                                        type="button"
                                        onClick={clearBatchSelection}
                                        disabled={bulkUpdating}
                                        className={getOutlinedButtonClass({ tone: "slate", className: "py-2.5 font-bold" })}
                                    >
                                        Clear
                                    </button>
                                </div>
                            </div>
                        </div>
                    )}

                    <div className="flex flex-col gap-1 border-b border-slate-200 px-5 py-3 text-xs text-slate-500 sm:flex-row sm:items-center sm:justify-between">
                        <div>Showing {visibleJobs.length} of {scopedJobs.length} job{scopedJobs.length === 1 ? "" : "s"}</div>
                        <div>{currentJobListView === "billing" ? "Finished not invoiced" : "Operations"} - {adminScopeLabel} - {customFiltersActive ? "Custom filters" : "Default filters"}</div>
                    </div>

                    <div className="overflow-x-auto border-t border-slate-200">
                        <table className="workspace-data-table min-w-full bg-white">
                            <thead>
                                <tr>
                                    <th className="w-px whitespace-nowrap border-b border-r border-slate-200 bg-slate-100 px-1 py-3 text-center">
                                        <div className="flex items-center justify-center">
                                            {canUpdateJobs && (
                                            <label className="inline-flex min-h-[36px] min-w-[44px] cursor-pointer items-center justify-center rounded-md px-3 py-2 transition hover:bg-slate-200 focus-within:ring-2 focus-within:ring-blue-500">
                                                <input
                                                    type="checkbox"
                                                    aria-label="Select all visible jobs"
                                                    checked={allVisibleJobsSelected}
                                                    disabled={visibleJobs.length === 0 || bulkUpdating}
                                                    onChange={(event) => handleSelectAllVisibleJobs(event.target.checked)}
                                                    className="h-5 w-5 cursor-pointer rounded border-slate-300 text-blue-600 focus:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
                                                />
                                            </label>
                                            )}
                                            <span className="sr-only">Select jobs</span>
                                        </div>
                                    </th>
                                    <th className="border-b border-r border-slate-200 bg-white px-5 py-3 text-left">
                                        <SortHeaderButton sortKey="internalId" activeSortKey={activeSortKey} sortDirection={activeSortDirection} onSort={handleHeaderSort}>
                                            Job
                                        </SortHeaderButton>
                                    </th>
                                    <th className="border-b border-r border-slate-200 bg-amber-50 px-5 py-3 text-left">
                                        <SortHeaderButton sortKey="priority" activeSortKey={activeSortKey} sortDirection={activeSortDirection} onSort={handleHeaderSort}>
                                            Priority
                                        </SortHeaderButton>
                                    </th>
                                    <th className="border-b border-r border-slate-200 bg-white px-5 py-3 text-left">
                                        <SortHeaderButton sortKey="dateCreated" activeSortKey={activeSortKey} sortDirection={activeSortDirection} onSort={handleHeaderSort}>
                                            Date Created
                                        </SortHeaderButton>
                                    </th>
                                    <th className="border-b border-r border-slate-200 bg-slate-50 px-5 py-3 text-left">
                                        <SortHeaderButton sortKey="customerName" activeSortKey={activeSortKey} sortDirection={activeSortDirection} onSort={handleHeaderSort}>
                                            Customer
                                        </SortHeaderButton>
                                    </th>
                                    <th className="border-b border-r border-slate-200 bg-emerald-50 px-5 py-3 text-left">
                                        <SortHeaderButton sortKey="rate" activeSortKey={activeSortKey} sortDirection={activeSortDirection} onSort={handleHeaderSort}>
                                            Rate
                                        </SortHeaderButton>
                                    </th>
                                    <th className="border-b border-r border-slate-200 bg-white px-5 py-3 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">Description</th>
                                    <th className="border-b border-r border-slate-200 bg-blue-50 px-5 py-3 text-left">
                                        <SortHeaderButton sortKey="billingStatus" activeSortKey={activeSortKey} sortDirection={activeSortDirection} onSort={handleHeaderSort}>
                                            Billing Status
                                        </SortHeaderButton>
                                    </th>
                                    <th className="border-b border-r border-slate-200 bg-cyan-50 px-5 py-3 text-left">
                                        <SortHeaderButton sortKey="operationStatus" activeSortKey={activeSortKey} sortDirection={activeSortDirection} onSort={handleHeaderSort}>
                                            Operation Status
                                        </SortHeaderButton>
                                    </th>
                                    <th className="border-b border-slate-200 bg-slate-100 px-5 py-3 text-left">
                                        <SortHeaderButton sortKey="adminName" activeSortKey={activeSortKey} sortDirection={activeSortDirection} onSort={handleHeaderSort}>
                                            Admin
                                        </SortHeaderButton>
                                    </th>
                                </tr>
                            </thead>

                            <tbody className="divide-y divide-slate-200">
                                {visibleJobs.length === 0 ? (
                                    <tr>
                                        <td colSpan={10} className="px-6 py-12 text-center">
                                            <p className="font-semibold text-slate-800">No jobs found.</p>
                                            <p className="mt-1 text-sm text-slate-500">
                                                Create a blank job or start from a template.
                                            </p>

                                            <CreateJobFlowLauncher
                                                buttonLabel="Create First Job"
                                                buttonClassName={getOutlinedButtonClass({ tone: "blue", className: "mt-4" })}
                                            />
                                        </td>
                                    </tr>
                                ) : (
                                    visibleJobs.map((job, index) => (
                                        <tr
                                            key={job.id}
                                            className={[
                                                selectedJobIds.has(job.id)
                                                    ? "bg-blue-50 hover:bg-blue-100"
                                                    : index % 2 === 0
                                                        ? "bg-white hover:bg-slate-50"
                                                        : "bg-slate-50/70 hover:bg-slate-100",
                                                canViewJobs ? "transition-colors cursor-pointer" : "",
                                            ].join(" ")}
                                            onClick={canViewJobs ? () => navigate(currentJobListView === "billing" ? `/company/jobs/detail/${job.id}/billing` : `/company/jobs/detail/${job.id}`) : undefined}
                                        >
                                            <td className="border-r border-slate-200 bg-slate-100/70 px-1 py-1 text-sm font-bold text-slate-700">
                                                <div className="flex items-center justify-center">
                                                    {canUpdateJobs && (
                                                    <label
                                                        onClick={(event) => event.stopPropagation()}
                                                        className="inline-flex min-h-[36px] min-w-[44px] cursor-pointer items-center justify-center rounded-md px-3 py-2 transition hover:bg-slate-200 focus-within:ring-2 focus-within:ring-blue-500"
                                                    >
                                                        <input
                                                            type="checkbox"
                                                            aria-label={`Select job ${displayReferenceValue(job.internalId || "Job", "Job")}`}
                                                            checked={selectedJobIds.has(job.id)}
                                                            disabled={bulkUpdating}
                                                            onChange={() => toggleJobSelection(job.id)}
                                                            onClick={(event) => event.stopPropagation()}
                                                            className="h-5 w-5 cursor-pointer rounded border-slate-300 text-blue-600 focus:ring-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
                                                        />
                                                    </label>
                                                    )}
                                                </div>
                                            </td>
                                            <td className="whitespace-nowrap border-r border-slate-200 px-5 py-3 text-sm font-semibold text-slate-900">
                                                {canViewJobs ? <button
                                                    type="button"
                                                    onClick={(event) => {
                                                        event.stopPropagation();
                                                        setCommentJob({ job, companyId: recentlySelectedCompany, view: currentJobListView });
                                                    }}
                                                    aria-label={`Comments for job ${displayReferenceValue(job.internalId, "Job")}, ${commentCounts[job.id] || 0} unresolved`}
                                                    aria-haspopup="dialog"
                                                    title="View, add, and resolve job comments"
                                                    className="flex items-center gap-2 rounded-md p-0 text-blue-700 transition hover:bg-blue-50 focus:outline-none focus:ring-2 focus:ring-blue-500"
                                                >
                                                    <span>{displayReferenceValue(job.internalId, "Job")}</span>
                                                    <FaRegCommentDots className="h-4 w-4 text-slate-400" aria-hidden="true" />

                                                    {(commentCounts[job.id] || 0) > 0 && (
                                                        <span
                                                            className="inline-flex items-center rounded-full bg-red-500 px-2.5 py-0.5 text-xs font-semibold text-white"
                                                            aria-label={`${commentCounts[job.id]} unresolved comments`}
                                                        >
                                                            {commentCounts[job.id]}
                                                        </span>
                                                    )}
                                                </button> : displayReferenceValue(job.internalId, "Job")}
                                            </td>

                                            <td className="whitespace-nowrap border-r border-slate-200 bg-amber-50/60 px-5 py-3 text-sm font-semibold text-slate-900">
                                                {renderSolutionTier(job.issuePriorityLevel || job.priorityLevel || job.solutionTier)}
                                            </td>

                                            <td className="whitespace-nowrap border-r border-slate-200 px-5 py-3 text-sm text-slate-700">
                                                {job.dateCreated ? format(job.dateCreated, "MM/dd/yyyy") : "N/A"}
                                            </td>

                                            <td className="whitespace-nowrap border-r border-slate-200 bg-slate-50/70 px-5 py-3 text-sm font-semibold text-slate-800">
                                                {job.customerName}
                                            </td>

                                            <td className="whitespace-nowrap border-r border-slate-200 bg-emerald-50/60 px-5 py-3 text-sm font-semibold text-slate-800">
                                                {moneyFromCents(job.rate)}
                                            </td>

                                            <td
                                                className="max-w-xs truncate whitespace-nowrap border-r border-slate-200 px-5 py-3 text-sm text-slate-700"
                                                title={job.description}
                                            >
                                                {job.description}
                                            </td>

                                            <td className="whitespace-nowrap border-r border-slate-200 bg-blue-50/60 px-5 py-3 text-sm font-semibold text-slate-900">
                                                <span className={`px-3 py-1 text-xs font-bold leading-none rounded-full ${getStatusClass(job.billingStatus)}`}>
                                                    {job.billingStatus}
                                                </span>
                                            </td>

                                            <td className="whitespace-nowrap border-r border-slate-200 bg-cyan-50/60 px-5 py-3 text-sm font-semibold text-slate-900">
                                                <span className={`px-3 py-1 text-xs font-bold leading-none rounded-full ${getStatusClass(job.operationStatus)}`}>
                                                    {job.operationStatus}
                                                </span>
                                            </td>

                                            <td className="whitespace-nowrap bg-slate-100/70 px-5 py-3 text-sm text-slate-700">
                                                {job.adminName || "Unassigned"}
                                            </td>
                                        </tr>
                                    ))
                                )}
                            </tbody>
                        </table>
                    </div>
                </section>
            </div>

            {showFilterModal && (
                <FilterModal
                    onClose={() => setShowFilterModal(false)}
                    applyFilters={handleApplyFilters}
                />
            )}

            {canViewJobs && commentJob && commentJob.companyId === recentlySelectedCompany && commentJob.view === currentJobListView && (
                <JobCommentsDialog
                    key={`${commentJob.companyId}/${commentJob.job.id}`}
                    companyId={commentJob.companyId}
                    job={commentJob.job}
                    onClose={() => setCommentJob(null)}
                    onCommentCountChange={handleCommentCountChange}
                />
            )}

        </div>
    );
};

export default Jobs;
