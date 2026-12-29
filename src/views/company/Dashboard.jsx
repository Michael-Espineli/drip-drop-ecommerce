import { displayReferenceValue } from '../../utils/displayReferences';
import { jobStatusClass } from '../../utils/statusPresentation';
import WorkspaceSectionHeader from '../../components/workspace/WorkspaceSectionHeader';
import WorkspaceHeader from '../../components/workspace/WorkspaceHeader';
import './Dashboard.css';
import useAlertInbox from '../../hooks/useAlertInbox';
import useCompanyRepairRequests from '../../hooks/useCompanyRepairRequests';
import React, { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
    collection,
    getDocs,
    orderBy,
    query,
    where,
} from "firebase/firestore";
import {
    FaCalendarAlt,
    FaClipboardCheck,
    FaExclamationTriangle,
    FaFileContract,
    FaTasks,
    FaTools,
    FaUser,
    FaUsers,
} from 'react-icons/fa';
import { MdConstruction, MdOutlineLocalOffer } from 'react-icons/md';
import Chart from 'react-apexcharts';
import { db } from "../../utils/config";
import { Context } from "../../context/AuthContext";
import { MANAGER_DASHBOARD_PERMISSION_ID, MESSAGES_PERMISSION_ID, TODO_LIST_PERMISSION_ID } from '../../utils/companyPermissions';
import { listenCompanyTodos } from '../../utils/companyTodoAccess';
import { ACCOUNTING_MODE_FEATURE_FLAG_ID, CUSTOMER_AREA_FILTERING_FEATURE_FLAG_ID } from '../../utils/models/FeatureFlag';
import { getCompanyUserDisplayName, getCurrentCompanyUserIds } from '../../utils/companyUsers';
import { isOperationsListJob, JOB_OPERATIONS_STATUSES } from '../../utils/jobStatusFilters';
import { getJobAdminId } from '../../utils/models/Job';
import { SalesAgreementSourceType, salesCollectionNames } from '../../utils/models/Sales';
import { AgreementStatusFilter, isPendingServiceAgreement } from '../../utils/sales/agreementStatusFilters';
import { AgreementBillingType, getAgreementBillingType } from '../../utils/sales/agreementRouting';
import { SERVICE_STOP_TYPE_USE_CASES, normalizeServiceStopTypeBucket } from '../../utils/serviceStopTypes/serviceStopTypeResolver';
import { normalizeEquipmentStatus } from '../../utils/models/Equipment';
import { compareRepairRequestsByDate, isOpenRepairRequestStatus, isRepairRequestSubmittedByUser } from '../../utils/models/RepairRequest';
import {
    customerHasAnyTag,
    filterRecordsByCustomerTags,
    getCustomerTagAccessList,
    getCustomerTagOptions,
    getEffectiveCustomerRegionAccess,
    normalizeCustomerTags,
} from '../../utils/customerTags';
import {
    getDashboardViewIds,
    getEffectiveDashboardScopeAccess,
    getManagerDashboardArea,
    getRecordCustomerId,
    recordMatchesCustomerTags,
    recordMatchesManagerDashboardArea,
} from '../../utils/dashboardAccess';
import { ExpenseOverviewPanel, MoneyMetric } from '../../components/billing/ExpenseOverviewPanel';
import useCompanyExpensePayroll, { readExpenseCompanyRecords, readExpenseShoppingItems } from '../../hooks/useCompanyExpensePayroll';
import { buildDashboardExpenses, expenseMonthEnd, expenseMonthKey } from '../../utils/dashboardExpenses';
import RecentChatsWidget from '../dashboard/components/RecentChatsWidget';
import MyRoutePanel from './routing/MyRoutePanel';
import {
    TODO_LIST_FEATURE_FLAG_ID,
    compareTodosByUrgency,
    normalizeTodo,
    todoIsOpen,
    todoNeedsAttention,
} from '../../utils/models/TodoItem';
import {
    ALERTS_NOTIFICATIONS_FEATURE_FLAG_ID,
    ALERT_STATUS,
    alertIsUnread,
    alertNeedsAttention,
    compareAlertsFresh,
} from '../../utils/models/AlertNotification';

const currencyFormatter = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
});
const weekdayFormatter = new Intl.DateTimeFormat('en-US', { weekday: 'short' });
const dayNumberFormatter = new Intl.DateTimeFormat('en-US', { day: 'numeric' });
const monthFormatter = new Intl.DateTimeFormat('en-US', { month: 'short' });
const timeFormatter = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const shortDateFormatter = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });

const appPaymentMethods = new Set(['stripeCard', 'stripeAch']);
const activeJobStatuses = new Set(["Estimate Pending", "Unscheduled", "Scheduled", "In Progress"]);
const finishedRouteStatuses = new Set(['finished', 'complete', 'completed', 'done']);
const agreementMonthlyStatuses = new Set(['accepted', 'active']);
const serviceAgreementSurveyBuckets = new Set([
    SERVICE_STOP_TYPE_USE_CASES.serviceAgreementEstimate,
    'serviceagreementestimate',
    'serviceestimate',
    'newserviceestimate',
    'recurringserviceestimate',
    'startup',
    'startupservice',
    'startups',
    'newpool',
    'systemserviceagreementestimateservicestop',
].map(normalizeServiceStopTypeBucket));

const DASHBOARD_VIEW_OPTIONS = [
    {
        id: 'personal',
        label: "Personal",
        description: "My assigned routes, jobs, tasks, purchases, and alerts.",
        icon: FaUser,
    },
    {
        id: 'manager',
        label: "Manager",
        description: "Company work and financial activity, filtered by customer area.",
        icon: FaUsers,
    },
];

const REGIONAL_COMPANY_TOP_STAT_IDS = [
    'pendingLeads',
    'surveys',
    'pendingServiceAgreements',
    'needsRouting',
    'routedCustomers',
    'todayRoutes',
    'openRepairRequests',
    'openJobs',
];

const toMillis = (value) => {
    if (!value) return 0;
    if (typeof value.toMillis === 'function') return value.toMillis();
    if (typeof value.toDate === 'function') return value.toDate().getTime();
    if (value instanceof Date) return value.getTime();
    if (typeof value === 'number') return value;

    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? 0 : parsed;
};

const formatCurrency = (amountCents = 0) => currencyFormatter.format((Number(amountCents) || 0) / 100);

const formatShortDate = (value) => {
    const millis = toMillis(value);
    return millis ? shortDateFormatter.format(new Date(millis)) : 'Not set';
};

const startOfLocalDay = (value = new Date()) => {
    const date = value instanceof Date ? new Date(value) : new Date(toMillis(value));
    if (Number.isNaN(date.getTime())) return null;
    date.setHours(0, 0, 0, 0);
    return date;
};

const endOfLocalDay = (value = new Date()) => {
    const date = startOfLocalDay(value);
    if (!date) return null;
    date.setHours(23, 59, 59, 999);
    return date;
};

const addDays = (value, days) => {
    const date = startOfLocalDay(value);
    if (!date) return null;
    date.setDate(date.getDate() + days);
    return date;
};

const sameLocalDay = (left, right) => {
    const leftStart = startOfLocalDay(left);
    const rightStart = startOfLocalDay(right);
    return Boolean(leftStart && rightStart && leftStart.getTime() === rightStart.getTime());
};

const normalizeStatus = (value) => String(value || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();

const invoiceBalanceCents = (invoice) => {
    if (invoice.amountDueCents !== undefined && invoice.amountDueCents !== null) return Number(invoice.amountDueCents) || 0;
    const total = Number(invoice.totalAmountCents || 0);
    const paid = Number(invoice.amountPaidCents || 0);
    const writtenOff = Number(invoice.writeOffAmountCents || 0);
    return Math.max(total - paid - writtenOff, 0);
};

const sortFresh = (records) => (
    [...records].sort((left, right) => (
        toMillis(right.updatedAt || right.receivedAt || right.createdAt || right.dateCreated || right.dueDate)
        - toMillis(left.updatedAt || left.receivedAt || left.createdAt || left.dateCreated || left.dueDate)
    ))
);

const getRecordCustomerIds = (record = {}) => normalizeCustomerTags([
    getRecordCustomerId(record),
    record.customerID,
    record.homeownerCustomerID,
    record.relationshipCustomerId,
    ...(Array.isArray(record.customerIds) ? record.customerIds : []),
    ...(Array.isArray(record.customerIDList) ? record.customerIDList : []),
]);

const getRecordUserIds = (record = {}) => normalizeCustomerTags([
    record.adminId,
    record.admin?.id,
    record.admin?.userId,
    record.assignedAdminId,
    record.assignedAdminUserId,
    record.userId,
    record.uid,
    record.techId,
    record.technicianId,
    record.assignedTechId,
    record.workerId,
    record.assignedTo,
    record.assignedTo?.id,
    record.assignedTo?.userId,
    record.assignedToId,
    record.assignedToUserId,
    record.assignedToCompanyUserDocId,
    record.assignedUserId,
    record.companyUserId,
    ...(Array.isArray(record.boardMemberUserIds) ? record.boardMemberUserIds : []),
    ...(Array.isArray(record.boardMemberCompanyUserDocIds) ? record.boardMemberCompanyUserDocIds : []),
    record.ownerId,
    record.createdBy,
    record.createdById,
    record.createdByUid,
    record.createdByUserId,
    record.requesterId,
    record.requestedBy,
    record.requestedByUid,
    record.requestedByUserId,
    record.homeownerId,
    record.submittedBy,
    record.submittedByUserId,
    record.authorId,
    record.purchaserId,
    ...(Array.isArray(record.assignedUserIds) ? record.assignedUserIds : []),
    ...(Array.isArray(record.techIds) ? record.techIds : []),
    ...(Array.isArray(record.participantIds) ? record.participantIds : []),
]);

const getRecordAdminNames = (record = {}) => normalizeCustomerTags([
    record.adminName,
    record.admin?.name,
    record.admin?.userName,
    record.assignedAdminName,
]);

const recordBelongsToUser = (record = {}, userIds = []) => {
    const normalizedUserIds = normalizeCustomerTags(userIds).map((id) => id.toLowerCase());
    if (normalizedUserIds.length === 0) return false;

    const recordUserIds = getRecordUserIds(record).map((id) => id.toLowerCase());
    return recordUserIds.some((id) => normalizedUserIds.includes(id));
};

const jobAdminAssignedToUser = (job = {}, userIds = [], userTags = []) => {
    const normalizedUserIds = normalizeCustomerTags(userIds).map((id) => id.toLowerCase());
    const normalizedUserTags = normalizeCustomerTags(userTags).map((tag) => tag.toLowerCase());
    const jobAdminIds = normalizeCustomerTags([
        job.adminId,
        job.admin?.id,
        job.admin?.userId,
        job.assignedAdminId,
        job.assignedAdminUserId,
    ]).map((id) => id.toLowerCase());
    const jobAdminNames = getRecordAdminNames(job).map((name) => name.toLowerCase());

    return (
        jobAdminIds.some((id) => normalizedUserIds.includes(id)) ||
        jobAdminNames.some((name) => normalizedUserTags.includes(name))
    );
};

const recordMatchesCustomerIds = (record = {}, customerIds = new Set()) => {
    if (!customerIds?.size) return false;
    return getRecordCustomerIds(record).some((customerId) => customerIds.has(customerId));
};

const recordMatchesPersonalAssignment = (record = {}, customersById = new Map(), userIds = [], customerIds = new Set(), userTags = []) => (
    recordBelongsToUser(record, userIds) ||
    jobAdminAssignedToUser(record, userIds, userTags) ||
    recordMatchesCustomerIds(record, customerIds) ||
    (normalizeCustomerTags(userTags).length > 0 && recordMatchesCustomerTags(record, customersById, userTags))
);

const getNameParts = (...values) => normalizeCustomerTags(values)
    .flatMap((value) => String(value || '').split(/\s+/))
    .filter((part) => part.length > 1);

const buildCurrentUserTagAliases = ({ user, dataBaseUser, companyUserAccess } = {}) => {
    const fullNames = normalizeCustomerTags([
        companyUserAccess?.displayName,
        companyUserAccess?.name,
        dataBaseUser?.displayName,
        `${dataBaseUser?.firstName || ''} ${dataBaseUser?.lastName || ''}`,
        user?.displayName,
    ]);
    const emailValues = normalizeCustomerTags([
        companyUserAccess?.email,
        dataBaseUser?.email,
        user?.email,
    ]);
    const emailPrefixes = emailValues
        .map((email) => email.split('@')[0])
        .filter(Boolean);

    return normalizeCustomerTags([
        user?.uid,
        dataBaseUser?.uid,
        dataBaseUser?.id,
        companyUserAccess?.id,
        companyUserAccess?.userId,
        companyUserAccess?.uid,
        companyUserAccess?.companyUserId,
        companyUserAccess?.companyUserDocId,
        ...fullNames,
        ...getNameParts(...fullNames),
        ...emailValues,
        ...emailPrefixes,
        ...emailPrefixes.map((prefix) => `@${prefix}`),
        ...getCustomerTagAccessList(companyUserAccess),
    ]);
};

const isRouteFinished = (route = {}) => finishedRouteStatuses.has(normalizeStatus(route.status || route.routeStatus || route.operationStatus));

const getServiceStopDate = (stop = {}) => {
    const millis = toMillis(stop.serviceDate || stop.scheduledDate || stop.date);
    return millis ? new Date(millis) : null;
};

const isServiceStopFinished = (stop = {}) => (
    finishedRouteStatuses.has(normalizeStatus(stop.operationStatus || stop.status || stop.routeStatus))
);

const isServiceAgreementSurveyStop = (stop = {}) => {
    const bucketValues = [
        stop.serviceStopTypeUseCaseRawValue,
        stop.serviceStopUseCaseSourceId,
        stop.serviceStopTypeUseCase,
        stop.typeUseCase,
        stop.category,
        stop.serviceStopCategory,
        stop.serviceStopTypeCategory,
        stop.typeId,
        stop.serviceStopTypeId,
        stop.type,
        stop.serviceStopTypeName,
        stop.sourceId,
        stop.stopPayCategory,
        stop.stopPayBucketId,
        stop.serviceStopBucketId,
        stop.serviceStopBucket,
    ].map(normalizeServiceStopTypeBucket).filter(Boolean);

    return bucketValues.some((value) => (
        serviceAgreementSurveyBuckets.has(value) ||
        value.includes('serviceagreementestimate') ||
        value.includes('serviceestimate') ||
        value.includes('newpool') ||
        value.includes('startup')
    ));
};

const serviceStopHasLinkedAgreement = (stop = {}, linkedSurveyIds = new Set()) => (
    Boolean(
        stop.serviceAgreementId ||
        stop.serviceAgreementTitle ||
        stop.salesAgreementId ||
        stop.agreementId ||
        (stop.id && linkedSurveyIds.has(stop.id))
    )
);

const getRecordDate = (record = {}, fields = []) => {
    const candidateFields = fields.length ? fields : [
        'date',
        'serviceDate',
        'scheduledDate',
        'completedDate',
        'completedAt',
        'receivedAt',
        'issuedAt',
        'createdAt',
        'updatedAt',
    ];

    for (const field of candidateFields) {
        const millis = toMillis(record[field]);
        if (millis) return new Date(millis);
    }

    return null;
};

const formatTime = (value) => {
    const millis = toMillis(value);
    if (millis) return timeFormatter.format(new Date(millis));
    const text = String(value || '').trim();
    return text || 'Not started';
};

const centsField = (...values) => {
    for (const value of values) {
        if (value === undefined || value === null || value === '') continue;
        const amount = Number(value);
        if (Number.isFinite(amount) && amount !== 0) return Math.round(amount);
    }

    return 0;
};

const lineItemsAmountCents = (lineItems = []) => (
    (Array.isArray(lineItems) ? lineItems : []).reduce((total, item) => {
        const quantity = Number(item.quantity || 1) || 1;
        const explicitTotal = centsField(item.totalAmountCents, item.amountCents, item.totalCents);
        if (explicitTotal) return total + explicitTotal;
        return total + Math.round(centsField(item.unitAmountCents, item.rateAmountCents, item.priceCents) * quantity);
    }, 0)
);

const agreementAmountCents = (agreement = {}) => (
    centsField(
        agreement.totalAmountCents,
        agreement.rateAmountCents,
        agreement.subtotalAmountCents,
        agreement.amountCents,
        agreement.monthlyAmountCents,
        agreement.monthlyRateCents
    ) || lineItemsAmountCents(agreement.lineItems)
);

const agreementMonthlyAmountCents = (agreement = {}) => {
    const amountCents = agreementAmountCents(agreement);
    if (!amountCents) return 0;

    const cadence = normalizeStatus(
        agreement.billingFrequency ||
        agreement.billingCadence ||
        agreement.invoiceFrequency ||
        agreement.interval ||
        agreement.rateInterval ||
        agreement.rateType ||
        'monthly'
    );
    const count = Math.max(
        Number(agreement.billingFrequencyCount || agreement.billingCadenceCount || agreement.invoiceFrequencyCount || 1),
        1
    );

    if (cadence.includes('one') && cadence.includes('time')) return 0;
    if (cadence.includes('annual') || cadence.includes('year')) return Math.round(amountCents / (12 * count));
    if (cadence.includes('quarter')) return Math.round(amountCents / (3 * count));
    if (cadence.includes('biweek')) return Math.round(amountCents * (2.172 / count));
    if (cadence.includes('week')) return Math.round(amountCents * (4.345 / count));
    if (cadence.includes('day')) return Math.round(amountCents * (30.4375 / count));
    return Math.round(amountCents / count);
};

const isCurrentMonthlyAgreement = (agreement = {}) => {
    const status = normalizeStatus(agreement.status);
    const sourceType = agreement.sourceType || '';
    const isOneTime =
        sourceType === SalesAgreementSourceType.oneOffJob ||
        agreement.rateType === 'oneTime' ||
        agreement.serviceCadence === 'oneTime' ||
        Boolean(agreement.jobId || agreement.workOrderId);

    return agreementMonthlyStatuses.has(status) && !isOneTime;
};

const monthSeriesSkeleton = (today, monthsBack = 5) => {
    return Array.from({ length: monthsBack + 1 }, (_, index) => {
        const date = new Date(today.getFullYear(), today.getMonth() - monthsBack + index, 1);
        return {
            key: expenseMonthKey(date),
            label: monthFormatter.format(date),
            revenueCents: 0,
            collectedCents: 0,
        };
    });
};

const buildFinancialMonthSeries = ({ today, invoices, payments, expenses }) => {
    const rows = monthSeriesSkeleton(today);
    const rowsByKey = new Map(rows.map((row) => [row.key, row]));
    const addCents = (date, key, amountCents) => {
        const row = date && rowsByKey.get(expenseMonthKey(date));
        if (!row || !amountCents) return;
        row[key] += amountCents;
    };

    invoices
        .filter((invoice) => !['draft', 'void'].includes(normalizeStatus(invoice.status)))
        .forEach((invoice) => {
            addCents(
                getRecordDate(invoice, ['issuedAt', 'invoiceDate', 'createdAt', 'updatedAt']),
                'revenueCents',
                Number(invoice.totalAmountCents || invoice.totalCents || 0)
            );
        });

    payments
        .filter((payment) => normalizeStatus(payment.status) === 'posted')
        .forEach((payment) => {
            addCents(
                getRecordDate(payment, ['receivedAt', 'postedAt', 'createdAt']),
                'collectedCents',
                Number(payment.amountCents || 0)
            );
        });

    return rows.map((row) => ({
        ...row,
        costCents: expenses.recordedExpenses === null ? null : expenses.costsByMonth.get(row.key) ?? 0,
    }));
};

const routeTechValue = (...values) => (
    values.filter((value) => typeof value === 'string').map((value) => value.trim())
        .find((value) => value && value.toLowerCase() !== 'unassigned') || ''
);

const getRouteTechnician = (record, techniciansById) => {
    const id = routeTechValue(
        record.techId,
        record.technicianId,
        record.assignedTechId,
        record.workerId,
        record.userId,
        record.assignedToId,
        record.assignedTo?.userId,
        record.assignedTo?.id,
        record.assignedUserId,
    );
    const technician = techniciansById.get(id);
    const name = routeTechValue(
        technician?.name,
        record.techName,
        record.tech,
        record.technicianName,
        record.assignedTechName,
        record.workerName,
        record.userName,
        record.assignedToName,
        record.assignedTo?.name,
        record.adminName,
    );
    if (id) return { key: `id:${technician?.id || id}`, name };
    return { key: name ? `name:${name.toLowerCase()}` : '', name };
};

const routeTechLabel = (key, name) => (
    name || (key ? 'Technician name unavailable' : 'Unassigned')
);

const routeStartValue = (record = {}) => (
    record.startTime ||
    record.routeStartTime ||
    record.scheduledStartTime ||
    record.startedAt ||
    record.startDate
);

const numericRouteField = (record = {}, fields = []) => {
    for (const field of fields) {
        const value = Number(record[field]);
        if (Number.isFinite(value) && value >= 0) return value;
    }

    return null;
};

const buildTodayRouteRows = ({ activeRoutes = [], serviceStops = [], techniciansById = new Map() } = {}) => {
    const today = new Date();
    const todayStops = serviceStops.filter((stop) => {
        const serviceDate = getServiceStopDate(stop);
        return serviceDate && sameLocalDay(serviceDate, today);
    });
    const stopsByTech = new Map();

    todayStops.forEach((stop) => {
        const { key, name } = getRouteTechnician(stop, techniciansById);
        const existing = stopsByTech.get(key) || {
            key,
            techName: name,
            startValue: routeStartValue(stop),
            total: 0,
            completed: 0,
        };

        existing.total += 1;
        existing.completed += isServiceStopFinished(stop) ? 1 : 0;
        if (!existing.techName) existing.techName = name;
        if (!existing.startValue) existing.startValue = routeStartValue(stop);
        stopsByTech.set(key, existing);
    });

    const activeTodayRoutes = activeRoutes.filter((route) => {
        const routeDate = getRecordDate(route, ['routeDate', 'serviceDate', 'scheduledDate', 'date', 'startedAt', 'createdAt']);
        return !routeDate || sameLocalDay(routeDate, today);
    });
    const usedTechKeys = new Set();
    const routeRows = activeTodayRoutes.map((route) => {
        const { key, name } = getRouteTechnician(route, techniciansById);
        const stopGroup = stopsByTech.get(key);
        usedTechKeys.add(key);

        const total = numericRouteField(route, ['totalStops', 'stopCount', 'routeStopCount', 'plannedStops']) ??
            (Array.isArray(route.stops) ? route.stops.length : null) ??
            stopGroup?.total ??
            0;
        const completed = numericRouteField(route, ['completedStops', 'finishedStops', 'stopsCompleted', 'completedStopCount']) ??
            stopGroup?.completed ??
            (isRouteFinished(route) ? total : 0);

        return {
            id: route.id || key || 'unassigned',
            techName: routeTechLabel(key, name || stopGroup?.techName),
            startLabel: formatTime(routeStartValue(route) || stopGroup?.startValue),
            completed: Math.min(completed, total),
            total,
            status: route.status || route.routeStatus || route.operationStatus || 'Active',
        };
    });

    const stopRows = [...stopsByTech.values()]
        .filter((group) => !usedTechKeys.has(group.key))
        .map((group) => ({
            id: group.key || 'unassigned',
            techName: routeTechLabel(group.key, group.techName),
            startLabel: formatTime(group.startValue),
            completed: group.completed,
            total: group.total,
            status: 'Service Stops',
        }));

    return [...routeRows, ...stopRows]
        .sort((left, right) => right.total - left.total || String(left.techName).localeCompare(String(right.techName)))
        .slice(0, 6);
};

const equipmentDateIsDue = (value) => {
    const millis = toMillis(value);
    const dueThrough = endOfLocalDay(new Date());
    return Boolean(millis && dueThrough && millis <= dueThrough.getTime());
};

const equipmentNeedsMaintenance = (equipment = {}) => {
    const status = normalizeEquipmentStatus(equipment.status || equipment.operationStatus || equipment.equipmentStatus);
    if (status === 'nonoperational') return false;
    return ['needsmaintenance', 'maintenance', 'needsservice'].includes(status) ||
        (equipment.needsService === true && equipmentDateIsDue(equipment.nextServiceDate));
};

const equipmentNeedsRepair = (equipment = {}) => (
    normalizeEquipmentStatus(equipment.status || equipment.operationStatus || equipment.equipmentStatus) === 'needsrepair'
);

const equipmentIsNonOperational = (equipment = {}) => (
    normalizeEquipmentStatus(equipment.status || equipment.operationStatus || equipment.equipmentStatus) === 'nonoperational'
);

const isOpenShoppingItem = (item = {}) => {
    const status = normalizeStatus(item.status || item.purchaseStatus || item.state);
    return !['purchased', 'ordered', 'complete', 'completed', 'closed', 'cancelled', 'canceled'].includes(status);
};

const isUnassignedPurchasedItem = (item = {}) => {
    const status = normalizeStatus(item.status || item.assignmentStatus || item.state);
    return !item.jobId && !item.workOrderId && !item.customerId && !['assigned', 'installed', 'complete', 'completed', 'closed'].includes(status);
};

const recurringStopIsRouted = (stop = {}) => (
    Boolean(
        (stop.techId || stop.tech || stop.assignedTechId || stop.assignedToId) &&
        (stop.day || stop.daysOfWeek || stop.routeId || stop.recurringRouteId || stop.recurringRouteDocId)
    )
);

const buildRoutedCustomerCoverage = (recurringStops = [], customerCount = 0) => {
    const customerIds = new Set();
    const serviceLocationIds = new Set();
    const technicianIds = new Set();

    recurringStops.filter(recurringStopIsRouted).forEach((stop) => {
        const customerId = stop.customerId || stop.customer?.id;
        const serviceLocationId = stop.serviceLocationId || stop.locationId;
        const technicianId = stop.techId || stop.assignedTechId || stop.tech || stop.assignedToId;

        if (customerId) customerIds.add(customerId);
        if (serviceLocationId) serviceLocationIds.add(serviceLocationId);
        if (technicianId) technicianIds.add(technicianId);
    });

    return {
        routedCustomerCount: customerIds.size,
        routedServiceLocationCount: serviceLocationIds.size,
        routedTechnicianCount: technicianIds.size,
        unroutedCustomerCount: Math.max(Number(customerCount || 0) - customerIds.size, 0),
    };
};

const equipmentAttentionLabel = (equipment = {}) => {
    if (equipmentIsNonOperational(equipment)) return 'Non-operational';
    if (equipmentNeedsRepair(equipment)) return 'Needs repair';
    if (equipmentNeedsMaintenance(equipment)) return 'Needs maintenance';
    return equipment.status || equipment.operationStatus || equipment.equipmentStatus || 'Equipment';
};

const ScopeButton = ({ scope, isActive, onClick }) => {
    const Icon = scope.icon;

    return (
        <button
            type="button"
            onClick={onClick}
            title={scope.description}
            aria-pressed={isActive}
            className={`inline-flex h-9 items-center gap-2 rounded-md border px-3 text-sm font-bold transition ${
                isActive
                    ? 'border-blue-500 bg-blue-50 text-blue-950 ring-2 ring-blue-100'
                    : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50'
            }`}
        >
            <span className={`${isActive ? 'text-blue-700' : 'text-slate-500'}`}>
                <Icon className="h-3.5 w-3.5" />
            </span>
            <span>{scope.label}</span>
        </button>
    );
};

const StatTile = ({ icon: Icon, label, value, helper, to, tone = 'slate' }) => {
    const tones = {
        slate: 'bg-slate-100 text-slate-600',
        blue: 'bg-blue-50 text-blue-700',
        emerald: 'bg-emerald-50 text-emerald-700',
        amber: 'bg-amber-50 text-amber-700',
        rose: 'bg-rose-50 text-rose-700',
    };

    const content = (
        <div className="h-full rounded-lg border border-slate-200 bg-white p-3 shadow-sm transition hover:border-blue-200">
            <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                    <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</p>
                    <p className="mt-2 text-2xl font-bold text-slate-950">{value}</p>
                </div>
                <span className={`shrink-0 rounded-md p-2 ${tones[tone] || tones.slate}`}>
                    <Icon />
                </span>
            </div>
            {helper && <p className="mt-3 text-sm text-slate-500">{helper}</p>}
        </div>
    );

    return to ? <Link className="min-w-0" to={to}>{content}</Link> : content;
};

const EmptyRow = ({ children }) => (
    <div className="p-5 text-sm text-slate-500">{children}</div>
);

const FinancialOverviewPanel = ({ summary, moneySeries, recordedExpenses }) => {
    const { featureFlagsLoaded, isFeatureEnabled, hasCompanyPermission } = useContext(Context);
    const showAccountingLink = featureFlagsLoaded
        && isFeatureEnabled('feature_flag_004')
        && isFeatureEnabled(ACCOUNTING_MODE_FEATURE_FLAG_ID)
        && hasCompanyPermission('400');
    const categories = moneySeries.map((row) => row.label);
    const chartSeries = [
        { name: 'Revenue', data: moneySeries.map((row) => Math.round(row.revenueCents / 100)) },
        { name: 'Collected', data: moneySeries.map((row) => Math.round(row.collectedCents / 100)) },
        ...(recordedExpenses === null ? [] : [{ name: 'Recorded Expenses', data: moneySeries.map((row) => row.costCents / 100) }]),
    ];
    const hasData = chartSeries.some((series) => series.data.some((value) => value !== 0));
    const options = {
        chart: {
            toolbar: { show: false },
            fontFamily: 'Inter, ui-sans-serif, system-ui, sans-serif',
        },
        colors: ['#2563eb', '#059669', '#f59e0b'],
        dataLabels: { enabled: false },
        grid: {
            borderColor: '#e2e8f0',
            strokeDashArray: 3,
        },
        plotOptions: {
            bar: {
                borderRadius: 4,
                columnWidth: '48%',
            },
        },
        xaxis: {
            categories,
            labels: { style: { colors: '#64748b', fontSize: '11px' } },
            axisBorder: { show: false },
            axisTicks: { show: false },
        },
        yaxis: {
            labels: {
                style: { colors: '#64748b', fontSize: '11px' },
                formatter: (value) => `$${Math.round(value).toLocaleString()}`,
            },
        },
        legend: {
            position: 'top',
            horizontalAlign: 'right',
            fontSize: '12px',
            labels: { colors: '#475569' },
        },
        tooltip: {
            y: { formatter: (value) => currencyFormatter.format(Number(value || 0)) },
        },
    };

    return (
        <section className="dashboard-money-panel min-w-0 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                <div>
                    <h2 className="text-sm font-bold text-slate-950">Money Overview</h2>
                    <p className="mt-1 text-xs text-slate-500">Service agreement run rate, issued revenue, and collections.</p>
                </div>
                {showAccountingLink && (
                    <Link to="/company/accounting" className="dashboard-panel-link text-xs font-bold text-blue-700 hover:text-blue-900">Accounting</Link>
                )}
            </div>
            <div className="dashboard-money-metrics mt-4">
                <MoneyMetric
                    label="Monthly Agreements"
                    value={formatCurrency(summary.currentMonthlyAgreementCents)}
                    helper={`${summary.currentMonthlyAgreementCount} active agreements`}
                    tone="blue"
                />
                <MoneyMetric
                    label="Business Done"
                    value={formatCurrency(summary.issuedInvoiceCents)}
                    helper={`${formatCurrency(summary.currentMonthInvoiceCents)} this month`}
                    tone="emerald"
                />
                {recordedExpenses !== null && <MoneyMetric
                    label="Revenue Less Recorded Expenses"
                    value={formatCurrency(summary.currentMonthInvoiceCents - recordedExpenses)}
                    helper="This month's issued invoices and direct expenses"
                    tone={summary.currentMonthInvoiceCents >= recordedExpenses ? 'slate' : 'rose'}
                />}
            </div>
            <div className="mt-4">
                {hasData ? (
                    <Chart options={options} series={chartSeries} type="bar" height={250} />
                ) : (
                    <div className="flex h-[250px] items-center justify-center rounded-lg border border-dashed border-slate-200 bg-slate-50 text-sm text-slate-500">
                        No money data in this scope.
                    </div>
                )}
            </div>
        </section>
    );
};

const RouteOverviewPanel = ({ routeRows = [] }) => (
    <section aria-labelledby="today-routes-heading" className="rounded-lg border border-slate-200 bg-white shadow-sm">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-4 py-3">
            <div>
                <h2 id="today-routes-heading" className="text-sm font-bold text-slate-950">Today's Routes</h2>
                <p className="mt-1 text-xs text-slate-500">Active route and service stop progress.</p>
            </div>
            <Link to="/company/route-day-management" className="dashboard-panel-link text-xs font-bold text-blue-700 hover:text-blue-900">Routes</Link>
        </div>
        <div className="divide-y divide-slate-100">
            {routeRows.length === 0 ? (
                <EmptyRow>No routes or service stops scheduled today.</EmptyRow>
            ) : routeRows.map((row) => {
                const percent = row.total ? Math.round((row.completed / row.total) * 100) : 0;

                return (
                    <div key={row.id} className="px-4 py-3">
                        <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                                <p className="truncate text-sm font-bold text-slate-900">{row.techName}</p>
                                <p className="mt-0.5 text-xs text-slate-500">{row.startLabel} · {row.status}</p>
                            </div>
                            <span className="shrink-0 rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs font-bold text-slate-700">
                                {row.completed}/{row.total}
                            </span>
                        </div>
                        <div className="mt-3 h-2 overflow-hidden rounded-full bg-slate-100">
                            <div className="h-full rounded-full bg-blue-600" style={{ width: `${Math.min(percent, 100)}%` }} />
                        </div>
                    </div>
                );
            })}
        </div>
    </section>
);

const OperationsMetric = ({ label, value, tone = 'slate' }) => {
    const tones = {
        slate: 'text-slate-950',
        amber: 'text-amber-700',
        rose: 'text-rose-700',
        emerald: 'text-emerald-700',
        blue: 'text-blue-700',
    };

    return (
        <div className="px-2 py-3 sm:px-3">
            <p className={`text-xl font-bold ${tones[tone] || tones.slate}`}>{value}</p>
            <p className="mt-0.5 text-[11px] font-bold uppercase tracking-wide text-slate-500">{label}</p>
        </div>
    );
};

const dashboardSectionIcons = {
    'Assigned Jobs': FaClipboardCheck, 'Recent Messages': FaUsers, Alerts: FaExclamationTriangle,
    Equipment: FaTools, 'Assigned Customers': FaUsers, 'Active Jobs': FaClipboardCheck,
};

const OperationsPreviewPanel = ({ title, helper, count, to, children }) => (
    <section className="rounded-lg border border-slate-200 bg-white shadow-sm">
        <WorkspaceSectionHeader title={title} subtitle={helper} icon={dashboardSectionIcons[title] || FaClipboardCheck}
            actions={<>
                <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-bold text-slate-700">{count}</span>
                {to && <Link to={to} className="text-xs font-bold text-blue-700 hover:text-blue-900">View</Link>}
            </>}
        />
        {children}
    </section>
);

const OperationsOverviewSection = ({ overview }) => (
    <section className="dashboard-preview-grid">
        <OperationsPreviewPanel
            title="Equipment"
            helper="Maintenance, repair, and non-operational equipment."
            count={overview.equipmentAttentionCount}
            to="/company/equipment"
        >
            <div className="grid grid-cols-3 divide-x divide-slate-100 border-b border-slate-100">
                <OperationsMetric label="Maintain" value={overview.equipmentNeedingMaintenance.length} tone="amber" />
                <OperationsMetric label="Repair" value={overview.equipmentNeedingRepair.length} tone="rose" />
                <OperationsMetric label="Down" value={overview.nonOperationalEquipment.length} tone="slate" />
            </div>
            <div className="divide-y divide-slate-100">
                {overview.equipmentAttentionRows.length === 0 ? (
                    <EmptyRow>No equipment needs attention.</EmptyRow>
                ) : overview.equipmentAttentionRows.map((equipment) => (
                    <Link key={equipment.id} to={`/company/equipment/detail/${equipment.id}`} className="block px-4 py-3 transition hover:bg-slate-50">
                        <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                                <p className="truncate text-sm font-bold text-slate-900">{equipment.name || equipment.type || 'Equipment'}</p>
                                <p className="mt-0.5 truncate text-xs text-slate-500">{equipment.customerName || equipment.serviceLocationName || 'Location not set'}</p>
                            </div>
                            <span className="shrink-0 rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-bold text-slate-600">
                                {equipmentAttentionLabel(equipment)}
                            </span>
                        </div>
                    </Link>
                ))}
            </div>
        </OperationsPreviewPanel>

        <OperationsPreviewPanel
            title="Repair Requests"
            helper="Open requests submitted internally or by homeowners."
            count={overview.openRepairRequests.length}
            to="/company/repair-requests"
        >
            <div className="divide-y divide-slate-100">
                {overview.repairRequestRows.length === 0 ? (
                    <EmptyRow>No open repair requests.</EmptyRow>
                ) : overview.repairRequestRows.map((request) => (
                    <Link key={`${request.sourcePath}-${request.id}`} to={`/company/repair-requests/detail/${request.id}?sourcePath=${request.sourcePath}`} className="block px-4 py-3 transition hover:bg-slate-50">
                        <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                                <p className="truncate text-sm font-bold text-slate-900">{request.description || request.title || request.issue || request.problem || request.equipmentName || 'Repair request'}</p>
                                <p className="mt-0.5 truncate text-xs text-slate-500">{request.customerName || request.homeownerName || 'Customer not set'}</p>
                            </div>
                            <span className="shrink-0 text-xs font-bold text-slate-500">{formatShortDate(request.date || request.dateCreated || request.createdAt)}</span>
                        </div>
                    </Link>
                ))}
            </div>
        </OperationsPreviewPanel>

        <OperationsPreviewPanel
            title="Jobs"
            helper="Active work orders by operational status."
            count={overview.openJobs.length}
            to="/company/jobs/operations"
        >
            <div className="grid grid-cols-3 divide-x divide-slate-100 border-b border-slate-100">
                <OperationsMetric label="Scheduled" value={overview.scheduledJobs.length} tone="blue" />
                <OperationsMetric label="Progress" value={overview.inProgressJobs.length} tone="emerald" />
                <OperationsMetric label="Pending" value={overview.pendingJobs.length} tone="amber" />
            </div>
            <div className="divide-y divide-slate-100">
                {overview.jobRows.length === 0 ? (
                    <EmptyRow>No active jobs.</EmptyRow>
                ) : overview.jobRows.map((job) => (
                    <Link key={job.id} to={`/company/jobs/detail/${job.id}`} className="block px-4 py-3 transition hover:bg-slate-50">
                        <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                                <p className="truncate text-sm font-bold text-slate-900">{displayReferenceValue(job.internalId || job.jobName || job.customerName || 'Job', "Customer")}</p>
                                <p className="mt-0.5 truncate text-xs text-slate-500">{job.customerName || job.description || 'Customer not set'}</p>
                            </div>
                            <span className={jobStatusClass(job.operationStatus || job.status || "Open")}>
                                {job.operationStatus || job.status || 'Open'}
                            </span>
                        </div>
                    </Link>
                ))}
            </div>
        </OperationsPreviewPanel>
    </section>
);

const RegionalCompanyDashboardView = ({ renderStatTile, summary, moneySeries, routeRows, operationsOverview, expensePanelProps }) => (
    <div className="dashboard-stack">
        <section className="dashboard-metric-grid">
            {REGIONAL_COMPANY_TOP_STAT_IDS.map(renderStatTile)}
        </section>
        <ExpenseOverviewPanel {...expensePanelProps} metricsClassName="dashboard-metric-grid" />
        <section className="dashboard-manager-overview">
            <FinancialOverviewPanel summary={summary} moneySeries={moneySeries} recordedExpenses={expensePanelProps.expenses.recordedExpenses} />
            <RouteOverviewPanel routeRows={routeRows} />
        </section>
        <OperationsOverviewSection overview={operationsOverview} />
    </div>
);

const PersonalStatCard = ({ icon: Icon, title, value, helper, to, tone = 'blue' }) => {
    const tones = {
        blue: 'bg-blue-50 text-blue-700',
        amber: 'bg-amber-50 text-amber-700',
        emerald: 'bg-emerald-50 text-emerald-700',
        rose: 'bg-rose-50 text-rose-700',
        slate: 'bg-slate-100 text-slate-600',
    };
    const content = (
        <div className="h-full rounded-lg border border-slate-200 bg-white px-4 py-3 shadow-sm transition hover:border-blue-200">
            <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                    <p className="text-xs font-bold uppercase tracking-wide text-slate-500">{title}</p>
                    <p className="mt-1 text-2xl font-bold text-slate-950">{value}</p>
                </div>
                <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-md ${tones[tone] || tones.blue}`}>
                    <Icon className="h-4 w-4" />
                </span>
            </div>
            {helper && <p className="mt-2 text-xs font-medium text-slate-500">{helper}</p>}
        </div>
    );

    return to ? <Link className="min-w-0" to={to}>{content}</Link> : content;
};

const PersonalPanel = ({ title, helper, count, to, actionLabel = 'View', children }) => (
    <section aria-label={title} className="min-w-0 rounded-lg border border-slate-200 bg-white shadow-sm">
        <WorkspaceSectionHeader title={title} subtitle={helper} icon={dashboardSectionIcons[title] || FaClipboardCheck}
            actions={<>
                {count !== undefined && <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-bold text-slate-700">{count}</span>}
                {to && <Link to={to} className="text-xs font-bold text-blue-700 hover:text-blue-900">{actionLabel}</Link>}
            </>}
        />
        {children}
    </section>
);

const PersonalWeekTimeline = ({ days = [] }) => {
    const maxTotal = Math.max(1, ...days.map((day) => Number(day.total || 0)));

    return (
        <section className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="mb-3 flex items-center justify-between gap-3">
                <div>
                    <h2 className="text-sm font-bold text-slate-950">Service Stops This Week</h2>
                    <p className="mt-0.5 text-xs text-slate-500">Scheduled stops and completed work, starting today.</p>
                </div>
                <Link to="/company/serviceStops" className="dashboard-panel-link text-xs font-bold text-blue-700 hover:text-blue-900">Stops</Link>
            </div>
            <div className="grid grid-cols-7 gap-1 sm:gap-2">
                {days.map((day) => {
                    const totalPercent = `${Math.max(8, Math.round((day.total / maxTotal) * 100))}%`;
                    const finishedPercent = day.total ? `${Math.round((day.finished / day.total) * 100)}%` : '0%';

                    return (
                        <div key={day.key} className="min-w-0">
                            <div className="dashboard-week-day">
                                <p className="text-xs font-bold text-slate-700">{day.label}</p>
                                <p className="text-[11px] font-semibold text-slate-400">{day.dateLabel}</p>
                            </div>
                            <div className="mt-2 flex h-20 items-end rounded-md bg-slate-100 p-1">
                                <div className="relative w-full overflow-hidden rounded-sm bg-blue-100" style={{ height: totalPercent }}>
                                    <div className="absolute bottom-0 left-0 w-full bg-emerald-500" style={{ height: finishedPercent }} />
                                </div>
                            </div>
                            <p className="mt-1 text-center text-[11px] font-bold text-slate-700 [overflow-wrap:anywhere]">
                                {day.finished}/{day.total}
                            </p>
                        </div>
                    );
                })}
            </div>
        </section>
    );
};

const PersonalDashboardView = ({
    personalDashboard,
    openTodos,
    attentionTodos,
    todoListEnabled,
    dashboardAlerts,
    unreadAlerts,
    alertHref,
    personalCustomerIds,
    personalEquipment,
    messagesEnabled,
}) => {
    const equipmentRows = [
        {
            label: 'Needs Maintenance',
            count: personalDashboard.equipmentNeedingMaintenance.length,
            valueClass: 'text-amber-700',
        },
        {
            label: 'Needs Repair',
            count: personalDashboard.equipmentNeedingRepair.length,
            valueClass: 'text-rose-700',
        },
        {
            label: 'Non-Operational',
            count: personalDashboard.nonOperationalEquipment.length,
            valueClass: 'text-slate-700',
        },
    ];

    const equipmentCountForCustomer = (customer) => (
        personalEquipment.filter((equipment) => getRecordCustomerIds(equipment).includes(customer.id)).length
    );

    return (
        <div className="dashboard-stack">
            <MyRoutePanel />
            <section className="dashboard-personal-overview">
                <PersonalWeekTimeline days={personalDashboard.weekTimeline} />
                <div className="dashboard-personal-metrics">
                    <PersonalStatCard
                        icon={FaCalendarAlt}
                        title="Today's Stops"
                        value={`${personalDashboard.todayFinishedStops.length}/${personalDashboard.todayStops.length}`}
                        helper="finished / scheduled"
                        to="/company/serviceStops"
                        tone={personalDashboard.todayStops.length === personalDashboard.todayFinishedStops.length ? 'emerald' : 'blue'}
                    />
                    <PersonalStatCard
                        icon={FaTools}
                        title="My Repair Requests"
                        value={personalDashboard.submittedRepairRequests.length}
                        helper="open requests I submitted"
                        to="/company/repair-requests?submittedBy=me"
                        tone={personalDashboard.submittedRepairRequests.length ? 'amber' : 'emerald'}
                    />
                    {todoListEnabled && <PersonalStatCard
                        icon={FaTasks}
                        title="Open To Do Items"
                        value={openTodos.length}
                        helper={`${attentionTodos.length} need attention`}
                        to="/company/todo-list"
                        tone={attentionTodos.length ? 'amber' : 'blue'}
                    />}
                </div>
            </section>

            <section className={`dashboard-preview-grid ${messagesEnabled ? '' : 'dashboard-preview-grid-pair'}`}>
                <PersonalPanel
                    title="Assigned Jobs"
                    helper="Unfinished jobs where I am the admin"
                    count={personalDashboard.assignedJobCount}
                    to="/company/jobs/operations?assignedTo=me"
                >
                    <div className="divide-y divide-slate-100">
                        {personalDashboard.assignedJobs.length === 0 ? (
                            <EmptyRow>No unfinished assigned jobs.</EmptyRow>
                        ) : personalDashboard.assignedJobs.map((job) => (
                            <Link key={job.id} to={`/company/jobs/detail/${job.id}`} className="block px-4 py-3 transition hover:bg-slate-50">
                                <div className="flex items-start justify-between gap-3">
                                    <div className="min-w-0">
                                        <p className="truncate text-sm font-bold text-slate-900">{displayReferenceValue(job.internalId || job.jobName || job.customerName || 'Job', "Customer")}</p>
                                        <p className="mt-0.5 truncate text-xs text-slate-500">{job.customerName || job.description || 'No customer saved'}</p>
                                    </div>
                                    <span className={jobStatusClass(job.operationStatus || job.status || "Open")}>
                                        {job.operationStatus || 'Open'}
                                    </span>
                                </div>
                            </Link>
                        ))}
                    </div>
                </PersonalPanel>

                {messagesEnabled && (
                    <PersonalPanel
                        title="Recent Messages"
                        helper="Unread badge and latest conversations"
                        to="/company/messages"
                    >
                        <div className="p-3">
                            <RecentChatsWidget
                                variant="compact"
                                limit={2}
                                personalOnly
                                unreadOnly
                                customerIds={personalCustomerIds}
                            />
                        </div>
                    </PersonalPanel>
                )}

                <PersonalPanel
                    title="Alerts"
                    helper={`${unreadAlerts.length} unread notifications`}
                    count={dashboardAlerts.length}
                    to="/company/alerts"
                    actionLabel="All"
                >
                    <div className="divide-y divide-slate-100">
                        {dashboardAlerts.length === 0 ? (
                            <EmptyRow>No alerts need attention.</EmptyRow>
                        ) : dashboardAlerts.slice(0, 3).map((alert) => (
                            <Link key={alert.id} to={alertHref(alert)} className="block px-4 py-3 transition hover:bg-slate-50">
                                <div className="flex items-start gap-2">
                                    <FaExclamationTriangle className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${alertNeedsAttention(alert) ? 'text-amber-500' : 'text-slate-400'}`} />
                                    <div className="min-w-0">
                                        <p className="truncate text-sm font-bold text-slate-900">{alert.title}</p>
                                        <p className="mt-0.5 line-clamp-2 text-xs text-slate-500">{alert.message || 'Notification'}</p>
                                    </div>
                                </div>
                            </Link>
                        ))}
                    </div>
                </PersonalPanel>

            </section>

            <section className="dashboard-personal-customers">
                <PersonalPanel
                    title="Equipment"
                    helper="Assigned customer equipment status"
                    to="/company/equipment"
                >
                    <div className="grid grid-cols-3 divide-x divide-slate-100">
                        {equipmentRows.map((row) => (
                            <Link key={row.label} to="/company/equipment" className="px-2 py-3 transition hover:bg-slate-50 sm:px-3">
                                <p className={`text-xl font-bold ${row.valueClass}`}>{row.count}</p>
                                <p className="mt-0.5 text-[11px] font-bold uppercase tracking-wide text-slate-500 [overflow-wrap:anywhere]">{row.label}</p>
                            </Link>
                        ))}
                    </div>
                </PersonalPanel>

                <PersonalPanel
                    title="Assigned Customers"
                    helper="Customers tagged to this user"
                    count={personalDashboard.assignedCustomerCount}
                    to="/company/customers"
                >
                    <div className="divide-y divide-slate-100">
                        {personalDashboard.assignedCustomers.length === 0 ? (
                            <div className="px-4 py-4 text-sm text-slate-500">
                                No customers are tagged to this user yet.
                            </div>
                        ) : personalDashboard.assignedCustomers.map((customer) => (
                            <Link key={customer.id} to={`/company/customers/details/${customer.id}`} className="block min-w-0 px-4 py-3 transition hover:bg-blue-50">
                                <p className="truncate text-sm font-bold text-slate-900">
                                    {customer.company || customer.companyName || customer.customerName || `${customer.firstName || ''} ${customer.lastName || ''}`.trim() || 'Customer'}
                                </p>
                                <p className="mt-0.5 truncate text-xs text-slate-500">
                                    {equipmentCountForCustomer(customer)} equipment records
                                </p>
                            </Link>
                        ))}
                    </div>
                </PersonalPanel>
            </section>
        </div>
    );
};

const Dashboard = () => {
    const {
        dataBaseUser,
        recentlySelectedCompany,
        user,
        companyUserAccess,
        companyRole,
        selectedCustomerRegionTag,
        setSelectedCustomerRegionTag,
        featureFlagsLoaded,
        isFeatureEnabled,
        hasCompanyPermission,
    } = useContext(Context);
    const [loading, setLoading] = useState(true);
    const [selectedDashboardView, setSelectedDashboardView] = useState('personal');
    const [allCustomers, setAllCustomers] = useState([]);
    const [jobs, setJobs] = useState([]);
    const [leads, setLeads] = useState([]);
    const { requests: repairRequests } = useCompanyRepairRequests(recentlySelectedCompany);
    const [shoppingItems, setShoppingItems] = useState(null);
    const [purchasedItems, setPurchasedItems] = useState(null);
    const [purchaseReceipts, setPurchaseReceipts] = useState(null);
    const [dashboardDate, setDashboardDate] = useState(() => new Date());
    const [activeRoutes, setActiveRoutes] = useState([]);
    const [routeTechnicianDirectory, setRouteTechnicianDirectory] = useState(null);
    const [invoices, setInvoices] = useState([]);
    const [payments, setPayments] = useState([]);
    const [subscriptions, setSubscriptions] = useState([]);
    const [serviceAgreements, setServiceAgreements] = useState([]);
    const [recurringServiceStops, setRecurringServiceStops] = useState([]);
    const [routes, setRoutes] = useState([]);
    const [serviceStops, setServiceStops] = useState([]);
    const [stopScheduleLoaded, setStopScheduleLoaded] = useState(false);
    const [equipmentList, setEquipmentList] = useState([]);
    const [visibleTodoItems, setTodoItems] = useState([]);

    const todoListEnabled = featureFlagsLoaded && isFeatureEnabled(TODO_LIST_FEATURE_FLAG_ID) && hasCompanyPermission?.(TODO_LIST_PERMISSION_ID);
    const alertsEnabled = featureFlagsLoaded && isFeatureEnabled(ALERTS_NOTIFICATIONS_FEATURE_FLAG_ID);
    const messagesEnabled = featureFlagsLoaded && isFeatureEnabled('feature_flag_001') && hasCompanyPermission?.(MESSAGES_PERMISSION_ID);
    const canAccessFinance = featureFlagsLoaded && isFeatureEnabled('feature_flag_004') && hasCompanyPermission?.('400');
    const canAccessManager = Boolean(hasCompanyPermission?.(MANAGER_DASHBOARD_PERMISSION_ID));
    const canAccessOperations = Boolean(hasCompanyPermission?.('0'));
    const dashboardScopeAccess = useMemo(
        () => getEffectiveDashboardScopeAccess({ userAccess: companyUserAccess, role: companyRole }),
        [companyRole, companyUserAccess]
    );
    const availableDashboardViews = useMemo(
        () => DASHBOARD_VIEW_OPTIONS.filter((view) => getDashboardViewIds(canAccessManager ? dashboardScopeAccess.scopes : ['personal']).includes(view.id)),
        [canAccessManager, dashboardScopeAccess.scopes]
    );
    const dashboardView = availableDashboardViews.some((view) => view.id === selectedDashboardView)
        ? selectedDashboardView : availableDashboardViews[0]?.id || '';
    const canViewPurchases = Boolean(hasCompanyPermission?.('100'));
    const canViewPayroll = Boolean(featureFlagsLoaded && isFeatureEnabled('feature_flag_006') && hasCompanyPermission?.('420'));
    const canViewStopSchedule = Boolean(hasCompanyPermission?.('240'));
    const canLoadCompanyRoutes = canAccessManager && Boolean(hasCompanyPermission?.('210'));
    const canLoadCompanyStops = canAccessManager && canViewStopSchedule;
    const canViewBodiesOfWater = Boolean(hasCompanyPermission?.('50'));
    const canLoadRouteTechnicians = availableDashboardViews.some((view) => view.id === 'manager') &&
        hasCompanyPermission?.('260');
    const currentUserIds = useMemo(() => normalizeCustomerTags([
        user?.uid,
        dataBaseUser?.uid,
        dataBaseUser?.id,
        companyUserAccess?.id,
        companyUserAccess?.userId,
        companyUserAccess?.uid,
        companyUserAccess?.companyUserId,
        companyUserAccess?.companyUserDocId,
    ]), [companyUserAccess, dataBaseUser, user]);
    const currentUserTagAliases = useMemo(() => (
        buildCurrentUserTagAliases({ user, dataBaseUser, companyUserAccess })
    ), [companyUserAccess, dataBaseUser, user]);

    useEffect(() => {
        if (!recentlySelectedCompany || !user) {
            setAllCustomers([]);
            setJobs([]);
            setLeads([]);
            setShoppingItems(null);
            setPurchasedItems(null);
            setPurchaseReceipts(null);
            setActiveRoutes([]);
            setInvoices([]);
            setPayments([]);
            setSubscriptions([]);
            setServiceAgreements([]);
            setRecurringServiceStops([]);
            setRoutes([]);
            setServiceStops([]);
            setStopScheduleLoaded(false);
            setEquipmentList([]);
            setLoading(false);
            return;
        }

        let current = true;
        const loadDashboard = async () => {
            setLoading(true);
            try {
                const now = new Date();
                const todayStart = startOfLocalDay(now);
                const stopsEnd = new Date(Math.max(addDays(todayStart, 7), expenseMonthEnd(todayStart)));
                const dashboardLookbackStart = addDays(todayStart, -185);
                const [
                    customersSnap,
                    jobsSnap,
                    leadsSnap,
                    invoicesSnap,
                    paymentsSnap,
                    subscriptionsSnap,
                    agreementsSnap,
                    recurringStopsSnap,
                    routesSnap,
                    shoppingSnap,
                    purchasedSnap,
                    receiptsSnap,
                    activeRoutesSnap,
                    serviceStopsSnap,
                    equipmentSnap,
                ] = await Promise.allSettled([
                    getDocs(collection(db, "companies", recentlySelectedCompany, "customers")),
                    getDocs(query(collection(db, "companies", recentlySelectedCompany, "workOrders"), where("operationStatus", "in", JOB_OPERATIONS_STATUSES))),
                    getDocs(query(collection(db, "homeownerServiceRequests"), where("companyId", "==", recentlySelectedCompany), where("status", "==", "Pending"))),
                    getDocs(query(collection(db, salesCollectionNames.invoices), where("companyId", "==", recentlySelectedCompany))),
                    getDocs(query(collection(db, salesCollectionNames.payments), where("companyId", "==", recentlySelectedCompany))),
                    getDocs(query(collection(db, salesCollectionNames.billingSubscriptions), where("companyId", "==", recentlySelectedCompany))),
                    getDocs(query(collection(db, salesCollectionNames.agreements), where("companyId", "==", recentlySelectedCompany))),
                    getDocs(collection(db, "companies", recentlySelectedCompany, "recurringServiceStop")),
                    getDocs(collection(db, "companies", recentlySelectedCompany, "recurringRoutes")),
                    canViewPurchases ? readExpenseShoppingItems(recentlySelectedCompany).catch(() => null) : null,
                    canViewPurchases ? readExpenseCompanyRecords(recentlySelectedCompany, 'purchasedItems').catch(() => null) : null,
                    canViewPurchases ? readExpenseCompanyRecords(recentlySelectedCompany, 'receipts').catch(() => null) : null,
                    getDocs(query(collection(db, "companies", recentlySelectedCompany, "activeRoutes"),
                        ...(canLoadCompanyRoutes ? [] : [where("techId", "==", user.uid)]))),
                    getDocs(query(
                        collection(db, "companies", recentlySelectedCompany, "serviceStops"),
                        ...(canLoadCompanyStops ? [] : [where("techId", "==", user.uid)]),
                        where("serviceDate", ">=", dashboardLookbackStart),
                        where("serviceDate", "<", stopsEnd),
                        orderBy("serviceDate", "asc")
                    )),
                    getDocs(query(collection(db, "companies", recentlySelectedCompany, "equipment"), where("isActive", "==", true))),
                ]).then((results) => results.map((result) => {
                    if (result.status === 'fulfilled') return result.value;
                    if (result.reason?.code !== 'permission-denied') console.error('Error loading dashboard records:', result.reason);
                    return null;
                }));

                if (!current) return;
                const rows = (snapshot) => snapshot?.docs.map((itemDoc) => ({ ...itemDoc.data(), id: itemDoc.id })) || [];
                setDashboardDate(now);
                setAllCustomers(rows(customersSnap));
                setJobs(rows(jobsSnap));
                setLeads(rows(leadsSnap));
                setInvoices(rows(invoicesSnap));
                setPayments(rows(paymentsSnap));
                setSubscriptions(rows(subscriptionsSnap));
                setServiceAgreements(rows(agreementsSnap));
                setRecurringServiceStops(rows(recurringStopsSnap));
                setRoutes(rows(routesSnap));
                setShoppingItems(shoppingSnap);
                setPurchasedItems(purchasedSnap);
                setPurchaseReceipts(receiptsSnap);
                setActiveRoutes(rows(activeRoutesSnap));
                setServiceStops(rows(serviceStopsSnap));
                setStopScheduleLoaded(Boolean(serviceStopsSnap));
                setEquipmentList(rows(equipmentSnap));
            } catch (error) {
                if (current) {
                    setShoppingItems(null);
                    setPurchasedItems(null);
                    setPurchaseReceipts(null);
                    setStopScheduleLoaded(false);
                    console.error("Error loading company dashboard:", error);
                }
            } finally {
                if (current) setLoading(false);
            }
        };

        loadDashboard();
        return () => { current = false; };
    }, [canLoadCompanyRoutes, canLoadCompanyStops, canViewPurchases, recentlySelectedCompany, user]);

    const expenseCustomersById = useMemo(() => new Map(allCustomers.map((customer) => [customer.id, customer])), [allCustomers]);

    useEffect(() => {
        const companyId = recentlySelectedCompany;
        const userId = user?.uid;
        if (!companyId || !userId || !canLoadRouteTechnicians) {
            setRouteTechnicianDirectory(null);
            return undefined;
        }

        let current = true;
        getDocs(collection(db, 'companies', companyId, 'companyUsers')).then(({ docs }) => {
            if (!current) return;
            const byId = new Map();
            docs.forEach((userDoc) => {
                const profile = userDoc.data();
                const ids = [profile.userId, profile.uid, userDoc.id, profile.id, profile.companyUserId]
                    .map((id) => routeTechValue(id)).filter(Boolean);
                const technician = {
                    id: ids[0],
                    name: getCompanyUserDisplayName({ ...profile, email: '' }, ''),
                };
                ids.forEach((id) => byId.set(id, technician));
            });
            setRouteTechnicianDirectory({ companyId, userId, byId });
        }).catch((error) => {
            if (current && error.code !== 'permission-denied') {
                console.error('Error loading dashboard technician names:', error);
            }
        });
        return () => { current = false; };
    }, [canLoadRouteTechnicians, recentlySelectedCompany, user?.uid]);

    useEffect(() => {
        setTodoItems([]);
        if (!todoListEnabled || !recentlySelectedCompany || !user?.uid) return undefined;

        return listenCompanyTodos({
            db, companyId: recentlySelectedCompany, userId: user.uid,
            companyUserId: companyUserAccess?.companyUserId,
            companyUserDocId: companyUserAccess?.companyUserDocId,
            onTodos: docs => setTodoItems(docs.map(normalizeTodo)),
            onError: error => console.error("Error loading dashboard todo items:", error),
        });
    }, [companyUserAccess?.companyUserDocId, companyUserAccess?.companyUserId, recentlySelectedCompany, todoListEnabled, user?.uid]);

    const { alerts: alertNotifications } = useAlertInbox({
        enabled: Boolean(recentlySelectedCompany && featureFlagsLoaded && alertsEnabled),
        companyId: recentlySelectedCompany,
    });

    const customers = useMemo(() => allCustomers.filter((customer) => customer.active === true), [allCustomers]);
    const customersById = useMemo(() => new Map(customers.map((customer) => [customer.id, customer])), [customers]);
    const jobAdminIds = useMemo(() => getCurrentCompanyUserIds({
        user, dataBaseUser, companyUserAccess, companyId: recentlySelectedCompany,
    }), [user, dataBaseUser, companyUserAccess, recentlySelectedCompany]);
    const jobRegionFilteringEnabled = featureFlagsLoaded && isFeatureEnabled(CUSTOMER_AREA_FILTERING_FEATURE_FLAG_ID);
    const personalJobs = useMemo(() => sortFresh(filterRecordsByCustomerTags({
        records: jobs.filter((job) => isOperationsListJob(job) && jobAdminIds.has(getJobAdminId(job))),
        customersById: new Map(allCustomers.map((customer) => [customer.id, customer])),
        userAccess: companyUserAccess,
        role: companyRole,
        selectedRegionTag: selectedCustomerRegionTag,
        regionalAccessEnabled: jobRegionFilteringEnabled,
    })), [allCustomers, companyRole, companyUserAccess, jobAdminIds, jobRegionFilteringEnabled, jobs, selectedCustomerRegionTag]);
    const personalAssignedCustomers = useMemo(() => (
        customers.filter((customer) => (
            recordBelongsToUser(customer, currentUserIds) ||
            customerHasAnyTag(customer, currentUserTagAliases)
        ))
    ), [currentUserIds, currentUserTagAliases, customers]);
    const personalCustomerIds = useMemo(
        () => personalAssignedCustomers.map((customer) => customer.id).filter(Boolean),
        [personalAssignedCustomers]
    );
    const personalCustomerIdSet = useMemo(() => new Set(personalCustomerIds), [personalCustomerIds]);
    const customerRegionAccess = useMemo(
        () => getEffectiveCustomerRegionAccess({ userAccess: companyUserAccess, role: companyRole }),
        [companyRole, companyUserAccess]
    );
    const availableCustomerTags = useMemo(() => getCustomerTagOptions(customers), [customers]);
    const managerArea = useMemo(() => getManagerDashboardArea({
        scopes: dashboardScopeAccess.scopes,
        regionAccess: customerRegionAccess,
        availableTags: availableCustomerTags,
        selectedTag: selectedCustomerRegionTag,
    }), [availableCustomerTags, customerRegionAccess, dashboardScopeAccess.scopes, selectedCustomerRegionTag]);
    const matchesManagerArea = useCallback((record) => (
        recordMatchesManagerDashboardArea(record, customersById, customerRegionAccess, managerArea)
    ), [customerRegionAccess, customersById, managerArea]);
    const matchesExpenseArea = useCallback((record) => (
        recordMatchesManagerDashboardArea(record, expenseCustomersById, customerRegionAccess, managerArea)
    ), [customerRegionAccess, expenseCustomersById, managerArea]);

    const { payrollLines, rateInputs, payrollLoading } = useCompanyExpensePayroll({
        companyId: recentlySelectedCompany,
        userId: user?.uid,
        enabled: dashboardView === 'manager' && managerArea.hasAccess && canViewPayroll,
        canPlanLabor: canViewStopSchedule,
        canViewBodiesOfWater,
    });

    const scopeLabel = dashboardView === 'personal'
        ? 'Personal'
        : `Manager: ${managerArea.selectedTag || managerArea.allAreasLabel}`;
    const operationalStops = useMemo(() => {
        const weekEnd = addDays(dashboardDate, 7);
        return serviceStops.filter((stop) => {
            const date = getServiceStopDate(stop);
            return !date || date < weekEnd;
        });
    }, [dashboardDate, serviceStops]);

    const scopedData = useMemo(() => {
        if (dashboardView === 'manager') {
            const filterByRegion = (records) => records.filter(matchesManagerArea);

            return {
                customers: filterByRegion(customers),
                jobs: filterByRegion(jobs.filter((job) => activeJobStatuses.has(job.operationStatus))),
                leads: filterByRegion(leads),
                repairRequests: filterByRegion(repairRequests),
                shoppingItems: filterByRegion(canViewPurchases ? shoppingItems || [] : []),
                purchasedItems: filterByRegion(canViewPurchases ? purchasedItems || [] : []),
                activeRoutes: canLoadCompanyRoutes ? filterByRegion(activeRoutes) : [],
                invoices: filterByRegion(invoices),
                payments: filterByRegion(payments),
                subscriptions: filterByRegion(subscriptions),
                serviceAgreements: filterByRegion(serviceAgreements),
                recurringServiceStops: filterByRegion(recurringServiceStops),
                routes: filterByRegion(routes),
                serviceStops: canLoadCompanyStops ? filterByRegion(operationalStops) : [],
                equipment: filterByRegion(equipmentList),
            };
        }

        const personalRecordFilter = (records) => records.filter((record) => (
            recordMatchesPersonalAssignment(
                record,
                customersById,
                currentUserIds,
                personalCustomerIdSet,
                currentUserTagAliases
            )
        ));

        return {
            customers: personalAssignedCustomers,
            jobs: personalJobs,
            leads: personalRecordFilter(leads),
            repairRequests: repairRequests.filter((request) => isRepairRequestSubmittedByUser(request, currentUserIds)),
            shoppingItems: personalRecordFilter(canViewPurchases ? shoppingItems || [] : []),
            purchasedItems: personalRecordFilter(canViewPurchases ? purchasedItems || [] : []),
            activeRoutes: personalRecordFilter(activeRoutes),
            invoices: personalRecordFilter(invoices),
            payments: personalRecordFilter(payments),
            subscriptions: personalRecordFilter(subscriptions),
            serviceAgreements: personalRecordFilter(serviceAgreements),
            recurringServiceStops: personalRecordFilter(recurringServiceStops),
            routes: personalRecordFilter(routes),
            serviceStops: personalRecordFilter(operationalStops),
            equipment: personalRecordFilter(equipmentList),
        };
    }, [
        activeRoutes,
        canLoadCompanyRoutes,
        canLoadCompanyStops,
        canViewPurchases,
        currentUserIds,
        currentUserTagAliases,
        customers,
        customersById,
        dashboardView,
        equipmentList,
        invoices,
        jobs,
        personalJobs,
        leads,
        operationalStops,
        payments,
        personalAssignedCustomers,
        personalCustomerIdSet,
        purchasedItems,
        recurringServiceStops,
        matchesManagerArea,
        repairRequests,
        routes,
        serviceAgreements,
        shoppingItems,
        subscriptions,
    ]);

    const scopedTodoItems = useMemo(() => (
        dashboardView === 'manager'
            ? visibleTodoItems.filter(matchesManagerArea)
            : visibleTodoItems.filter((todo) => recordMatchesPersonalAssignment(
                todo,
                customersById,
                currentUserIds,
                personalCustomerIdSet,
                currentUserTagAliases
            ))
    ), [currentUserIds, currentUserTagAliases, customersById, dashboardView, personalCustomerIdSet, matchesManagerArea, visibleTodoItems]);

    const scopedAlertNotifications = useMemo(() => (
        dashboardView === 'manager'
            ? alertNotifications.filter(matchesManagerArea)
            : alertNotifications.filter((alert) => (
                recordMatchesPersonalAssignment(
                    alert,
                    customersById,
                    currentUserIds,
                    personalCustomerIdSet,
                    currentUserTagAliases
                ) || (!getRecordUserIds(alert).length && !getRecordCustomerIds(alert).length)
            ))
    ), [alertNotifications, currentUserIds, currentUserTagAliases, customersById, dashboardView, personalCustomerIdSet, matchesManagerArea]);

    const summary = useMemo(() => {
        const now = new Date();
        const currentMonthStart = new Date(now.getFullYear(), now.getMonth(), 1);
        const nextMonthStart = new Date(now.getFullYear(), now.getMonth() + 1, 1);
        const isCurrentMonth = (record, fields) => {
            const date = getRecordDate(record, fields);
            return Boolean(date && date >= currentMonthStart && date < nextMonthStart);
        };
        const activeRepairs = scopedData.repairRequests.filter((request) => (
            isOpenRepairRequestStatus(request.status)
        ));
        const issuedInvoices = scopedData.invoices
            .filter((invoice) => !['draft', 'void'].includes(normalizeStatus(invoice.status)));
        const issuedInvoiceCents = issuedInvoices
            .reduce((total, invoice) => total + Number(invoice.totalAmountCents || 0), 0);
        const currentMonthInvoiceCents = issuedInvoices
            .filter((invoice) => isCurrentMonth(invoice, ['issuedAt', 'invoiceDate', 'createdAt', 'updatedAt']))
            .reduce((total, invoice) => total + Number(invoice.totalAmountCents || invoice.totalCents || 0), 0);
        const openArCents = scopedData.invoices
            .filter((invoice) => ['open', 'partiallypaid', 'overdue'].includes(normalizeStatus(invoice.status)))
            .reduce((total, invoice) => total + invoiceBalanceCents(invoice), 0);
        const postedPayments = scopedData.payments.filter((payment) => normalizeStatus(payment.status) === 'posted');
        const receivedCents = postedPayments.reduce((total, payment) => total + Number(payment.amountCents || 0), 0);
        const currentMonthReceivedCents = postedPayments
            .filter((payment) => isCurrentMonth(payment, ['receivedAt', 'postedAt', 'createdAt']))
            .reduce((total, payment) => total + Number(payment.amountCents || 0), 0);
        const paidThroughAppCents = postedPayments
            .filter((payment) => appPaymentMethods.has(payment.method) || payment.stripePaymentIntentId || payment.stripeChargeId)
            .reduce((total, payment) => total + Number(payment.amountCents || 0), 0);
        const recurringCents = scopedData.subscriptions
            .filter((subscription) => ['active', 'trialing'].includes(normalizeStatus(subscription.stripeStatus || subscription.status)))
            .reduce((total, subscription) => total + Number(subscription.amountCents || 0), 0);
        const currentMonthlyAgreements = scopedData.serviceAgreements.filter(isCurrentMonthlyAgreement);
        const currentMonthlyAgreementCents = currentMonthlyAgreements
            .reduce((total, agreement) => total + agreementMonthlyAmountCents(agreement), 0);
        const openShoppingItems = scopedData.shoppingItems.filter(isOpenShoppingItem);
        const unassignedPurchasedItems = scopedData.purchasedItems.filter(isUnassignedPurchasedItem);
        const finishedRoutes = scopedData.activeRoutes.filter(isRouteFinished);
        const activeRouteCount = scopedData.activeRoutes.length;

        return {
            activeRepairs,
            issuedInvoiceCents,
            currentMonthInvoiceCents,
            openArCents,
            receivedCents,
            currentMonthReceivedCents,
            paidThroughAppCents,
            recurringCents,
            currentMonthlyAgreementCents,
            currentMonthlyAgreementCount: currentMonthlyAgreements.length,
            openShoppingItems,
            unassignedPurchasedItems,
            activeRouteCount,
            finishedRoutes,
            routeCompletionRate: activeRouteCount ? Math.round((finishedRoutes.length / activeRouteCount) * 100) : 0,
        };
    }, [scopedData]);

    const recurringStopsByServiceLocation = useMemo(() => {
        const set = new Set();
        scopedData.recurringServiceStops.forEach((stop) => {
            if (stop.serviceLocationId && (stop.techId || stop.tech) && (stop.day || stop.daysOfWeek)) {
                set.add(stop.serviceLocationId);
            }
        });
        return set;
    }, [scopedData.recurringServiceStops]);

    const recurringStopsByCustomer = useMemo(() => {
        const set = new Set();
        scopedData.recurringServiceStops.forEach((stop) => {
            if (stop.customerId && (stop.techId || stop.tech) && (stop.day || stop.daysOfWeek)) {
                set.add(stop.customerId);
            }
        });
        return set;
    }, [scopedData.recurringServiceStops]);

    const agreementsNeedRouting = useMemo(() => scopedData.serviceAgreements.filter((agreement) => {
        const status = normalizeStatus(agreement.status);
        const sourceType = agreement.sourceType || '';
        const isJobAgreement =
            sourceType === SalesAgreementSourceType.oneOffJob ||
            agreement.rateType === 'oneTime' ||
            agreement.serviceCadence === 'oneTime' ||
            Boolean(agreement.jobId || agreement.workOrderId);

        if (status !== 'accepted' || isJobAgreement) return false;

        const serviceLocationIds = Array.isArray(agreement.serviceLocationIds)
            ? agreement.serviceLocationIds.filter(Boolean)
            : [];
        const hasLocationMatch = serviceLocationIds.some((serviceLocationId) => recurringStopsByServiceLocation.has(serviceLocationId));
        const hasCustomerFallbackMatch = serviceLocationIds.length === 0 && agreement.customerId && recurringStopsByCustomer.has(agreement.customerId);

        return !agreement.recurringServiceStopId && !hasLocationMatch && !hasCustomerFallbackMatch;
    }), [recurringStopsByCustomer, recurringStopsByServiceLocation, scopedData.serviceAgreements]);

    const pendingServiceAgreements = useMemo(
        () => scopedData.serviceAgreements.filter((agreement) => (
            getAgreementBillingType(agreement) === AgreementBillingType.recurring && isPendingServiceAgreement(agreement)
        )),
        [scopedData.serviceAgreements]
    );

    const linkedSurveyServiceStopIds = useMemo(() => {
        const linkedIds = new Set();
        scopedData.serviceAgreements.forEach((agreement) => {
            [
                agreement.serviceAgreementEstimateServiceStopId,
                agreement.inspectionServiceStopId,
                agreement.sourceServiceStopId,
                agreement.serviceStopId,
                ...(Array.isArray(agreement.serviceStopIds) ? agreement.serviceStopIds : []),
            ].filter(Boolean).forEach((id) => linkedIds.add(id));
        });
        return linkedIds;
    }, [scopedData.serviceAgreements]);

    const pendingSurveys = useMemo(() => (
        scopedData.serviceStops.filter((stop) => (
            isServiceAgreementSurveyStop(stop) &&
            !serviceStopHasLinkedAgreement(stop, linkedSurveyServiceStopIds)
        ))
    ), [linkedSurveyServiceStopIds, scopedData.serviceStops]);

    const completedPendingSurveys = useMemo(() => (
        pendingSurveys.filter(isServiceStopFinished)
    ), [pendingSurveys]);

    const canPlanLabor = canViewStopSchedule && stopScheduleLoaded && !payrollLoading;
    const expenses = useMemo(() => buildDashboardExpenses({
        now: dashboardDate,
        payrollLines,
        purchases: dashboardView === 'manager' && canViewPurchases ? purchasedItems : null,
        receipts: dashboardView === 'manager' && canViewPurchases ? purchaseReceipts : null,
        shoppingItems: dashboardView === 'manager' && canViewPurchases ? shoppingItems : null,
        jobs,
        serviceStops,
        rateInputs,
        matchesArea: matchesExpenseArea,
        canPlanLabor,
    }), [canPlanLabor, canViewPurchases, dashboardDate, dashboardView, jobs, matchesExpenseArea, payrollLines,
        purchaseReceipts, purchasedItems, rateInputs, serviceStops, shoppingItems]);

    const moneySeries = useMemo(() => buildFinancialMonthSeries({
        today: dashboardDate,
        invoices: scopedData.invoices,
        payments: scopedData.payments,
        expenses,
    }), [dashboardDate, expenses, scopedData.invoices, scopedData.payments]);

    const techniciansById = canLoadRouteTechnicians && routeTechnicianDirectory?.companyId === recentlySelectedCompany &&
        routeTechnicianDirectory?.userId === user?.uid ? routeTechnicianDirectory?.byId : undefined;
    const routeRows = useMemo(() => buildTodayRouteRows({
        activeRoutes: scopedData.activeRoutes,
        serviceStops: scopedData.serviceStops,
        techniciansById,
    }), [scopedData.activeRoutes, scopedData.serviceStops, techniciansById]);

    const routedCoverage = useMemo(() => (
        buildRoutedCustomerCoverage(scopedData.recurringServiceStops, scopedData.customers.length)
    ), [scopedData.customers.length, scopedData.recurringServiceStops]);

    const todayRouteTotals = useMemo(() => (
        routeRows.reduce((totals, row) => ({
            completed: totals.completed + Number(row.completed || 0),
            total: totals.total + Number(row.total || 0),
        }), { completed: 0, total: 0 })
    ), [routeRows]);

    const operationsOverview = useMemo(() => {
        const equipmentNeedingMaintenance = scopedData.equipment.filter(equipmentNeedsMaintenance);
        const equipmentNeedingRepair = scopedData.equipment.filter(equipmentNeedsRepair);
        const nonOperationalEquipment = scopedData.equipment.filter(equipmentIsNonOperational);
        const equipmentAttentionById = new Map();

        [
            ...nonOperationalEquipment,
            ...equipmentNeedingRepair,
            ...equipmentNeedingMaintenance,
        ].forEach((equipment) => {
            if (equipment.id) equipmentAttentionById.set(equipment.id, equipment);
        });

        const jobStatus = (job) => normalizeStatus(job.operationStatus || job.status || job.billingStatus);
        const scheduledJobs = scopedData.jobs.filter((job) => jobStatus(job) === 'scheduled');
        const inProgressJobs = scopedData.jobs.filter((job) => jobStatus(job) === 'inprogress');
        const pendingJobs = scopedData.jobs.filter((job) => ['estimatepending', 'unscheduled'].includes(jobStatus(job)));

        return {
            equipmentNeedingMaintenance,
            equipmentNeedingRepair,
            nonOperationalEquipment,
            equipmentAttentionCount: equipmentAttentionById.size,
            equipmentAttentionRows: [...equipmentAttentionById.values()]
                .sort((left, right) => (
                    toMillis(left.nextServiceDate || left.updatedAt || left.createdAt) -
                    toMillis(right.nextServiceDate || right.updatedAt || right.createdAt)
                ))
                .slice(0, 4),
            openRepairRequests: summary.activeRepairs,
            repairRequestRows: [...summary.activeRepairs].sort(compareRepairRequestsByDate).slice(0, 4),
            openJobs: scopedData.jobs,
            scheduledJobs,
            inProgressJobs,
            pendingJobs,
            jobRows: sortFresh(scopedData.jobs).slice(0, 4),
        };
    }, [scopedData.equipment, scopedData.jobs, summary.activeRepairs]);

    const openTodos = useMemo(() => scopedTodoItems.filter(todoIsOpen).sort(compareTodosByUrgency), [scopedTodoItems]);
    const attentionTodos = useMemo(() => openTodos.filter((todo) => todoNeedsAttention(todo)), [openTodos]);
    const unreadAlerts = useMemo(() => scopedAlertNotifications.filter(alertIsUnread), [scopedAlertNotifications]);
    const dashboardAlerts = useMemo(() => scopedAlertNotifications
        .filter((alert) => alert.status !== ALERT_STATUS.archived)
        .sort((left, right) => {
            const attentionDifference = Number(alertNeedsAttention(right)) - Number(alertNeedsAttention(left));
            if (attentionDifference !== 0) return attentionDifference;
            return compareAlertsFresh(left, right);
        })
        .slice(0, 3), [scopedAlertNotifications]);
    const personalDashboard = useMemo(() => {
        const today = new Date();
        const todayStops = scopedData.serviceStops.filter((stop) => {
            const serviceDate = getServiceStopDate(stop);
            return serviceDate && sameLocalDay(serviceDate, today);
        });
        const weekTimeline = Array.from({ length: 7 }, (_, index) => {
            const day = addDays(today, index);
            const dayStops = scopedData.serviceStops.filter((stop) => {
                const serviceDate = getServiceStopDate(stop);
                return serviceDate && sameLocalDay(serviceDate, day);
            });

            return {
                key: day?.toISOString() || String(index),
                label: day ? weekdayFormatter.format(day) : '',
                dateLabel: day ? dayNumberFormatter.format(day) : '',
                total: dayStops.length,
                finished: dayStops.filter(isServiceStopFinished).length,
            };
        });
        const submittedRepairRequests = repairRequests.filter((request) => (
            isOpenRepairRequestStatus(request.status) && isRepairRequestSubmittedByUser(request, currentUserIds)
        ));
        const equipmentNeedingMaintenance = scopedData.equipment.filter(equipmentNeedsMaintenance);
        const equipmentNeedingRepair = scopedData.equipment.filter(equipmentNeedsRepair);
        const nonOperationalEquipment = scopedData.equipment.filter(equipmentIsNonOperational);
        return {
            todayStops,
            todayFinishedStops: todayStops.filter(isServiceStopFinished),
            weekTimeline,
            submittedRepairRequests,
            assignedJobs: personalJobs.slice(0, 4),
            assignedJobCount: personalJobs.length,
            equipmentNeedingMaintenance,
            equipmentNeedingRepair,
            nonOperationalEquipment,
            assignedCustomers: personalAssignedCustomers.slice(0, 5),
            assignedCustomerCount: personalAssignedCustomers.length,
        };
    }, [
        currentUserIds,
        personalAssignedCustomers,
        personalJobs,
        repairRequests,
        scopedData.equipment,
        scopedData.serviceStops,
    ]);
    const alertHref = (alert) => {
        if (alert.route && alert.route.startsWith('/')) return alert.route;
        if (alert.source === 'todoList' || alert.todoId) return '/company/todo-list';
        return '/company/alerts';
    };

    const renderStatTile = (statId) => {
        switch (statId) {
            case 'pendingLeads':
                return <StatTile key={statId} icon={MdOutlineLocalOffer} label="Leads" value={scopedData.leads.length} helper="New homeowner requests" to="/company/leads" tone="blue" />;
            case 'surveys':
                return <StatTile key={statId} icon={FaClipboardCheck} label="Initial Surveys" value={pendingSurveys.length} helper={`${completedPendingSurveys.length} completed awaiting agreement`} to="/company/initial-estimates" tone={pendingSurveys.length ? "amber" : "emerald"} />;
            case 'pendingServiceAgreements': {
                const params = new URLSearchParams({
                    status: AgreementStatusFilter.pending,
                    type: AgreementBillingType.recurring,
                    scope: 'manager',
                });
                if (managerArea.selectedTag) params.set('area', managerArea.selectedTag);
                return <StatTile key={statId} icon={FaFileContract} label="Pending Recurring Service Agreements" value={pendingServiceAgreements.length} helper="Draft, sent, or revised" to={`/company/sales/agreements?${params}`} tone="blue" />;
            }
            case 'needsRouting':
                return <StatTile key={statId} icon={FaFileContract} label="Needs Routing" value={agreementsNeedRouting.length} helper="Accepted service agreements" to="/company/route-dashboard" tone={agreementsNeedRouting.length ? "amber" : "emerald"} />;
            case 'routedCustomers':
                return <StatTile key={statId} icon={FaUsers} label="Routed Customers" value={routedCoverage.routedCustomerCount} helper={`${routedCoverage.routedServiceLocationCount} locations, ${routedCoverage.unroutedCustomerCount} unrouted`} to="/company/recurringServiceStop" tone={routedCoverage.unroutedCustomerCount ? "blue" : "emerald"} />;
            case 'todayRoutes':
                return <StatTile key={statId} icon={FaCalendarAlt} label="Today's Routes" value={routeRows.length} helper={`${todayRouteTotals.completed}/${todayRouteTotals.total} stops completed`} to="/company/route-day-management" tone={todayRouteTotals.total && todayRouteTotals.completed < todayRouteTotals.total ? "blue" : "emerald"} />;
            case 'openRepairRequests':
                return <StatTile key={statId} icon={FaTools} label="Open Repairs" value={summary.activeRepairs.length} helper="Repair requests needing action" to="/company/repair-requests" tone={summary.activeRepairs.length ? "rose" : "emerald"} />;
            case 'openJobs':
                return <StatTile key={statId} icon={MdConstruction} label="Open Jobs" value={scopedData.jobs.length} helper="Active operational work" to="/company/jobs/operations" tone={scopedData.jobs.length ? "amber" : "emerald"} />;
            default:
                return null;
        }
    };

    if (loading) {
        return <div className="min-h-screen bg-slate-50 p-8 text-sm text-slate-500">Loading dashboard...</div>;
    }

    return (
        <div className="company-dashboard min-h-screen bg-slate-100 px-3 py-3 text-slate-900 sm:px-4 lg:px-5">
            <div className="dashboard-stack">
                <WorkspaceHeader
                    title="Dashboard"
                    eyebrow="My workspace"
                    description="Your work, team activity, and company overview."
                    meta={<span className="workspace-header-badge">{scopeLabel}</span>}
                    actions={
                        <div className="dashboard-toolbar">
                            {availableDashboardViews.length > 1 && <div role="group" aria-label="Dashboard view" className="flex flex-wrap gap-2">
                                {availableDashboardViews.map((scope) => (
                                    <ScopeButton
                                        key={scope.id}
                                        scope={scope}
                                        isActive={dashboardView === scope.id}
                                        onClick={() => setSelectedDashboardView(scope.id)}
                                    />
                                ))}
                            </div>}
                            <div className="flex flex-wrap gap-2">
                                {canAccessOperations && (
                                    <Link to="/company/operations-dashboard" className="inline-flex h-9 items-center rounded-md border border-slate-300 bg-white px-3 text-sm font-bold text-slate-700 transition hover:bg-slate-50">
                                        Operations
                                    </Link>
                                )}
                                {canAccessFinance && (
                                    <Link to="/company/sales" className="inline-flex h-9 items-center rounded-md bg-blue-600 px-3 text-sm font-bold text-white shadow-sm transition hover:bg-blue-700">
                                        Finance
                                    </Link>
                                )}
                            </div>
                        </div>
                    }
                />

                {dashboardView === 'manager' && (
                    <section className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
                        <div className="dashboard-area-filter">
                            <div>
                                <label htmlFor="manager-dashboard-area" className="text-sm font-bold text-slate-950">Customer area</label>
                                <p className="mt-1 text-xs text-slate-500">
                                    View all permitted company work or filter this dashboard by a customer tag.
                                </p>
                            </div>
                            <select
                                id="manager-dashboard-area"
                                value={managerArea.selectedTag}
                                onChange={(event) => setSelectedCustomerRegionTag(event.target.value)}
                                disabled={!managerArea.hasAccess}
                                className="h-10 w-full min-w-0 rounded-md border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                            >
                                {managerArea.canViewAllAreas && <option value="">{managerArea.allAreasLabel}</option>}
                                {!managerArea.hasAccess && !managerArea.canViewAllAreas && <option value="">No areas available</option>}
                                {managerArea.tags.map((tag) => (
                                    <option key={tag} value={tag}>{tag}</option>
                                ))}
                            </select>
                        </div>
                    </section>
                )}

                {dashboardView === 'manager' && !managerArea.hasAccess ? (
                    <div className="rounded-lg border border-slate-200 bg-white p-4 text-sm text-slate-500">No areas available. Ask your company administrator to assign customer areas to your role.</div>
                ) : dashboardView === 'personal' ? (
                    <PersonalDashboardView
                        personalDashboard={personalDashboard}
                        openTodos={openTodos}
                        attentionTodos={attentionTodos}
                        todoListEnabled={todoListEnabled}
                        dashboardAlerts={dashboardAlerts}
                        unreadAlerts={unreadAlerts}
                        alertHref={alertHref}
                        personalCustomerIds={personalCustomerIds}
                        personalEquipment={scopedData.equipment}
                        messagesEnabled={messagesEnabled}
                    />
                ) : (
                    <RegionalCompanyDashboardView
                        renderStatTile={renderStatTile}
                        summary={summary}
                        moneySeries={moneySeries}
                        routeRows={routeRows}
                        operationsOverview={operationsOverview}
                        expensePanelProps={{ expenses, today: dashboardDate, canViewPayroll, canViewPurchases, payrollLoading }}
                    />
                )}
            </div>
        </div>
    );
};

export default Dashboard;
