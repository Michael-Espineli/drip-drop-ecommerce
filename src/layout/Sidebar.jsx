import { listenCompanyTodos } from "../utils/companyTodoAccess";
import React, { useEffect, useState, useContext } from 'react';
import { getCompanyPermissionIds } from "../utils/companyPermissionAccess";
import { Link, useLocation } from 'react-router-dom';
import { Context } from '../context/AuthContext';
import { usePurchaseActionCounts } from '../context/PurchaseActionCounts';
import { companyBillingNav } from '../navigation/allNav';
import { COMPANY_PINNED_CATEGORY, getNav } from '../navigation/index';
import { canShowCompanyNavigationItem, splitSidebarNavigation } from '../navigation/companyNavigationPreferences';
import NavigationOrderDialog from '../components/navigation/NavigationOrderDialog';
import { ArrowLeftOnRectangleIcon, ChevronDownIcon, ChevronDoubleLeftIcon, ChevronDoubleRightIcon, Cog6ToothIcon, EllipsisHorizontalIcon, PencilSquareIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { getAuth, signOut } from "firebase/auth";
import { collection, getDocs, onSnapshot, query, where } from "firebase/firestore";
import { db } from '../utils/config';
import { COMPANY_WIDE_MESSAGES_PERMISSION_ID, DASHBOARD_PERMISSION_ID, MESSAGES_PERMISSION_ID, PART_APPROVALS_PERMISSION_ID, TODO_LIST_PERMISSION_ID } from '../utils/companyPermissions';
import { isOpenRepairRequestStatus } from '../utils/models/RepairRequest';
import { isChatUnreadFor, listenVisibleChats } from '../utils/chatMessaging';
import { getFilteredDocsCount, getServerCount, listenForForegroundRefresh } from '../utils/firestoreCounts';
import { isFirebaseClientStorageError } from '../utils/firebaseNetwork';
import {
    buildCustomerActiveById,
    equipmentNeedsMaintenanceForActiveBoard,
} from '../utils/equipmentMaintenance';
import {
    SHOPPING_LIST_STATUS,
    shoppingItemIsReadyToPurchase,
} from '../utils/shoppingListStatus';
import {
    TODO_LIST_FEATURE_FLAG_ID,
    normalizeTodo,
    todoIsOpen,
} from '../utils/models/TodoItem';
import {
    JOB_BILLING_STATUS,
    JOB_OPERATION_STATUS,
    isActionableOperationsJob,
    isFinishedOutstandingJob,
} from '../utils/jobStatusFilters';
import { isWorkOfferRecord } from '../utils/workOffers';
import { isPartApprovalPending } from '../utils/partApprovalShopping';
import { SalesAgreementStatus, salesCollectionNames } from '../utils/models/Sales';
import { AgreementBillingType, getAgreementBillingType, normalizeSalesStatusKey } from '../utils/sales/agreementRouting';
import { loadServiceStops, SERVICE_STOPS_PATH, UNFINISHED_STOPS_PATH } from '../utils/serviceStops/serviceStopList';

const serviceAgreementsNavItem = companyBillingNav.find((item) => item.path === '/company/sales/agreements');
const unfinishedStopsPath = UNFINISHED_STOPS_PATH.toLowerCase();
const unfinishedStopsPermissions = getCompanyPermissionIds({ path: UNFINISHED_STOPS_PATH });
const MAX_BADGE_COUNT = 99;

const normalizeBookmarkPaths = (savedBookmarks) => (
    Array.isArray(savedBookmarks)
        ? [...new Set(savedBookmarks.filter((path) => typeof path === 'string' && path.trim()))]
        : []
);

const getBookmarkedNavItems = (navItemsByCategory, savedBookmarks) => {
    const visibleItemsByPath = new Map();

    Object.entries(navItemsByCategory).forEach(([category, items]) => {
        if (category === COMPANY_PINNED_CATEGORY) return;

        items.forEach((item) => {
            if (!visibleItemsByPath.has(item.path)) {
                visibleItemsByPath.set(item.path, item);
            }
        });
    });

    return normalizeBookmarkPaths(savedBookmarks)
        .map((path) => visibleItemsByPath.get(path))
        .filter(Boolean);
};

const isFirestorePermissionDenied = (error) => (
    error?.code === "permission-denied" ||
    String(error?.message || "").toLowerCase().includes("insufficient permissions")
);

const openWorkOfferStatusValues = [
    "Draft",
    "Sent",
    "Posted",
    "Viewed",
    "Pending",
    "Open",
    "Offered",
    "draft",
    "sent",
    "posted",
    "viewed",
    "pending",
    "open",
    "offered",
];

const purchaseReadyShoppingStatusValues = [
    SHOPPING_LIST_STATUS.needToPurchase,
    "Need To Purchase",
    "needToPurchase",
    "Need Purchase",
    "needPurchase",
    "Ready to Purchase",
    "readyToPurchase",
    "readytopurchase",
    "approved",
    "Approved",
];

const Sidebar = ({ showSidebar, setShowSidebar, isCollapsed, setIsCollapsed, loadCompanyOverview = true }) => {
    const auth = getAuth();
    const { role, recentlySelectedCompany, user, dataBaseUser, companyUserAccess, companyRoleLoading, companyRoleLoaded, hasCompanyPermission, featureFlagsLoaded, isFeatureEnabled } = useContext(Context);
    const { pathname } = useLocation();
    const normalizedPathname = pathname.toLowerCase();
    const { receiptReviewCount, standaloneInvoiceCount } = usePurchaseActionCounts();
    const [navItemsByCategory, setNavItemsByCategory] = useState({});
    const [counts, setCounts] = useState({ leads: 0, messages: 0, shopping: 0, legacyShopping: 0, repairRequests: 0, partApprovals: 0, todoItems: 0, finishedJobs: 0, actionableJobs: 0, offeredWork: 0, equipmentMaintenance: 0 });
    const [draftServiceAgreementCount, setDraftServiceAgreementCount] = useState(0);
    const [unfinishedStopsBadge, setUnfinishedStopsBadge] = useState(null);
    const userId = user?.uid;
    const canCountDraftServiceAgreements = loadCompanyOverview && role === 'Company' && companyRoleLoaded &&
        canShowCompanyNavigationItem(serviceAgreementsNavItem, {
            companyRoleLoaded, companyRoleLoading, hasCompanyPermission, featureFlagsLoaded, isFeatureEnabled,
        });
    const canCountUnfinishedStops = loadCompanyOverview && role === 'Company' && companyRoleLoaded && !companyRoleLoading &&
        unfinishedStopsPermissions.some(hasCompanyPermission);
    // Refresh after service stop navigation so returning from a stop picks up changes.
    const serviceStopPage = normalizedPathname.startsWith(SERVICE_STOPS_PATH.toLowerCase()) ? normalizedPathname : '';
    const [isNavigationEditorOpen, setIsNavigationEditorOpen] = useState(false);
    const [isAllTheRestOpen, setIsAllTheRestOpen] = useState(false);
    const { main: mainNavItemsByCategory, allTheRest: allTheRestItems } = splitSidebarNavigation(
        navItemsByCategory,
        role === 'Company' ? dataBaseUser?.settings?.companyNavigationAllTheRest : []
    );
    const activeRestItemPath = allTheRestItems.find((item) => item.path.toLowerCase() === pathname.toLowerCase())?.path;

    useEffect(() => {
        if (activeRestItemPath) setIsAllTheRestOpen(true);
    }, [activeRestItemPath]);

    const categoryLabel = (category) => category;
    const categoryInitial = (category) => categoryLabel(category).charAt(0).toUpperCase();
    const bookmarkItems = getBookmarkedNavItems(mainNavItemsByCategory, dataBaseUser?.settings?.companyNavigationBookmarks);
    const navigationSections = [
        ...(mainNavItemsByCategory[COMPANY_PINNED_CATEGORY]?.length
            ? [{
                key: COMPANY_PINNED_CATEGORY,
                category: COMPANY_PINNED_CATEGORY,
                label: 'Dashboard Items',
                items: mainNavItemsByCategory[COMPANY_PINNED_CATEGORY],
            }]
            : []),
        ...(bookmarkItems.length
            ? [{
                key: 'book-marks',
                category: 'Book Marks',
                label: 'Book Marks',
                items: bookmarkItems,
            }]
            : []),
        ...Object.entries(mainNavItemsByCategory)
            .filter(([category]) => category !== COMPANY_PINNED_CATEGORY)
            .map(([category, items]) => ({
                key: category,
                category,
                label: categoryLabel(category),
                items,
            })),
    ];

    useEffect(() => {
        if (role) {
            const access = { companyRoleLoaded, companyRoleLoading, hasCompanyPermission, featureFlagsLoaded, isFeatureEnabled };
            const savedCategoryOrder = dataBaseUser?.settings?.companyNavigationCategoryOrder;
            const navs = getNav(role, savedCategoryOrder);
            const filteredNavs = Object.entries(navs).reduce((acc, [category, items]) => {
                const visibleItems = items.filter((item) => {
                    if (item.path === "/company/setup-guide") return false;

                    return item.role !== "Company" ||
                        (item.permissionId === DASHBOARD_PERMISSION_ID && !recentlySelectedCompany) ||
                        canShowCompanyNavigationItem(item, access);
                });

                if (visibleItems.length > 0) {
                    acc[category] = visibleItems;
                }

                return acc;
            }, {});

            setNavItemsByCategory(filteredNavs);
        }
    }, [role, dataBaseUser, recentlySelectedCompany, companyRoleLoaded, companyRoleLoading, hasCompanyPermission, featureFlagsLoaded, isFeatureEnabled]);

    useEffect(() => {
        setDraftServiceAgreementCount(0);
        if (!recentlySelectedCompany || !userId || !canCountDraftServiceAgreements) return;

        let cancelled = false;
        const unsubscribe = onSnapshot(
            query(collection(db, salesCollectionNames.agreements), where('companyId', '==', recentlySelectedCompany)),
            (snapshot) => {
                if (cancelled) return;
                const drafts = snapshot.docs.filter((agreementDoc) => {
                    const agreement = agreementDoc.data();
                    return normalizeSalesStatusKey(agreement.status) === SalesAgreementStatus.draft &&
                        getAgreementBillingType(agreement) === AgreementBillingType.recurring;
                });
                setDraftServiceAgreementCount(drafts.length);
            },
            (error) => {
                if (cancelled) return;
                console.error('Error loading draft service agreement count:', error);
                setDraftServiceAgreementCount(0);
            }
        );

        return () => {
            cancelled = true;
            unsubscribe();
        };
    }, [recentlySelectedCompany, userId, canCountDraftServiceAgreements]);

    useEffect(() => {
        if (!loadCompanyOverview || !recentlySelectedCompany || !user || !companyRoleLoaded || companyRoleLoading) {
            setCounts({ leads: 0, messages: 0, shopping: 0, legacyShopping: 0, repairRequests: 0, repairRequestSources: {}, partApprovals: 0, todoItems: 0, finishedJobs: 0, actionableJobs: 0, offeredWork: 0, equipmentMaintenance: 0 });
            return;
        }

        let cancelled = false;
        let countsLoading = false;
        let clientStorageFailed = false;
        const deniedCounts = new Set();

        setCounts({ leads: 0, messages: 0, shopping: 0, legacyShopping: 0, repairRequests: 0, repairRequestSources: {}, partApprovals: 0, todoItems: 0, finishedJobs: 0, actionableJobs: 0, offeredWork: 0, equipmentMaintenance: 0 });

        const unsubscribePartApprovals = hasCompanyPermission(PART_APPROVALS_PERMISSION_ID) ? onSnapshot(
            query(
                collection(db, "customerPartApprovals"),
                where("companyId", "==", recentlySelectedCompany)
            ),
            snapshot => {
                if (cancelled) return;
                const partApprovals = snapshot.docs.filter((approvalDoc) => (
                    isPartApprovalPending(approvalDoc.data())
                )).length;
                setCounts(prev => ({ ...prev, partApprovals }));
            },
            error => {
                if (cancelled) return;
                console.error("Error loading pending part approval count:", error);
                setCounts(prev => ({ ...prev, partApprovals: 0 }));
            }
        ) : () => {};

        const leadsQuery = query(
            collection(db, "homeownerServiceRequests"),
            where("companyId", "==", recentlySelectedCompany),
            where("status", "==", "Pending")
        );

        const equipmentRef = collection(db, "companies", recentlySelectedCompany, "equipment");

        const repairRequestCounts = { company: 0, homeowner: 0 };
        const repairRequestQueries = {
            company: collection(db, "companies", recentlySelectedCompany, "repairRequests"),
            homeowner: query(collection(db, "homeownerRepairRequests"), where("companyId", "==", recentlySelectedCompany)),
        };
        const unsubscribeRepairRequests = hasCompanyPermission("30") ? Object.entries(repairRequestQueries).map(([source, requestQuery]) => (
            onSnapshot(requestQuery, snapshot => {
                if (cancelled) return;
                repairRequestCounts[source] = snapshot.docs.filter((request) => isOpenRepairRequestStatus(request.data().status)).length;
                setCounts(prev => ({ ...prev, repairRequests: repairRequestCounts.company + repairRequestCounts.homeowner }));
            }, error => {
                if (cancelled) return;
                console.error("Error loading repair request count:", error);
                repairRequestCounts[source] = 0;
                setCounts(prev => ({ ...prev, repairRequests: repairRequestCounts.company + repairRequestCounts.homeowner }));
            })
        )) : [];

        const workOrdersRef = collection(db, "companies", recentlySelectedCompany, "workOrders");
        const workOffersRef = collection(db, "companies", recentlySelectedCompany, "workOffers");

        const finishedJobsQuery = query(
            workOrdersRef,
            where("operationStatus", "==", JOB_OPERATION_STATUS.finished)
        );

        const draftOperationJobsQuery = query(
            workOrdersRef,
            where("operationStatus", "==", JOB_OPERATION_STATUS.draft)
        );

        const draftBillingJobsQuery = query(
            workOrdersRef,
            where("billingStatus", "==", JOB_BILLING_STATUS.draft)
        );

        const acceptedJobsQuery = query(
            workOrdersRef,
            where("billingStatus", "==", JOB_BILLING_STATUS.accepted)
        );

        const openWorkOfferQueries = [];
        for (let index = 0; index < openWorkOfferStatusValues.length; index += 10) {
            openWorkOfferQueries.push(query(
                workOffersRef,
                where("status", "in", openWorkOfferStatusValues.slice(index, index + 10))
            ));
        }

        const loadCount = async (label, loader, enabled = true) => {
            if (!enabled || cancelled || clientStorageFailed || deniedCounts.has(label)) return 0;
            try {
                return await loader();
            } catch (error) {
                if (cancelled) return 0;
                if (isFirebaseClientStorageError(error)) {
                    if (!clientStorageFailed) {
                        console.warn("Sidebar counts paused because browser storage failed. Reload the page to reconnect.", error);
                    }
                    clientStorageFailed = true;
                    return 0;
                }
                if (isFirestorePermissionDenied(error)) deniedCounts.add(label);
                console.error(`Error loading ${label} count:`, error);
                return 0;
            }
        };

        const getEquipmentMaintenanceCount = async () => {
            const [equipmentSnap, customersSnap] = await Promise.all([
                getDocs(equipmentRef),
                (hasCompanyPermission("10") ? getDocs(collection(db, "companies", recentlySelectedCompany, "customers")) : Promise.resolve({ docs: [] })).catch((error) => {
                    console.warn("Unable to load customers for equipment maintenance count:", error);
                    return { docs: [] };
                }),
            ]);
            const customerActiveById = buildCustomerActiveById(
                customersSnap.docs.map((customerDoc) => ({ id: customerDoc.id, ...customerDoc.data() }))
            );

            return equipmentSnap.docs
                .map((equipmentDoc) => ({ id: equipmentDoc.id, ...equipmentDoc.data() }))
                .filter((equipment) => equipmentNeedsMaintenanceForActiveBoard(equipment, customerActiveById))
                .length;
        };

        const getActionableJobCount = async () => {
            const snapshots = await Promise.all([
                getDocs(draftOperationJobsQuery),
                getDocs(draftBillingJobsQuery),
                getDocs(acceptedJobsQuery),
            ]);
            const actionableJobIds = new Set();

            snapshots.forEach((snapshot) => {
                snapshot.docs
                    .map((jobDoc) => ({ id: jobDoc.id, ...jobDoc.data() }))
                    .filter(isActionableOperationsJob)
                    .forEach((job) => actionableJobIds.add(job.id));
            });

            return actionableJobIds.size;
        };

        const getOpenWorkOfferCount = async () => {
            const counts = await Promise.all(openWorkOfferQueries.map((workOfferQuery) => (
                getFilteredDocsCount(
                    workOfferQuery,
                    (workOfferDoc) => isWorkOfferRecord({ id: workOfferDoc.id, ...workOfferDoc.data() })
                )
            )));

            return counts.reduce((total, count) => total + count, 0);
        };

        const getPurchaseReadyShoppingCount = async (collectionName) => {
            const snapshot = await getDocs(query(
                collection(db, "companies", recentlySelectedCompany, collectionName),
                where("status", "in", purchaseReadyShoppingStatusValues)
            ));

            return snapshot.docs
                .map((shoppingDoc) => ({ id: shoppingDoc.id, ...shoppingDoc.data() }))
                .filter(shoppingItemIsReadyToPurchase)
                .length;
        };

        const loadServerBackedCounts = async () => {
            if (cancelled || countsLoading || clientStorageFailed) return;
            countsLoading = true;
            try {
                const [
                    leads,
                    shopping,
                    legacyShopping,
                    finishedJobs,
                    actionableJobs,
                    offeredWork,
                    equipmentMaintenance,
                ] = await Promise.all([
                    loadCount("lead", () => getServerCount(leadsQuery), hasCompanyPermission("610")),
                    loadCount("shopping", () => getPurchaseReadyShoppingCount("shoppingList"), hasCompanyPermission("100")),
                    loadCount("legacy shopping", () => getPurchaseReadyShoppingCount("shoppingListItems"), hasCompanyPermission("100")),
                    loadCount("finished job", () => getFilteredDocsCount(
                        finishedJobsQuery,
                        (jobDoc) => isFinishedOutstandingJob({ id: jobDoc.id, ...jobDoc.data() })
                    ), hasCompanyPermission("20")),
                    loadCount("actionable job", getActionableJobCount, hasCompanyPermission("20")),
                    loadCount("offered work", getOpenWorkOfferCount, hasCompanyPermission("324") || hasCompanyPermission("332")),
                    loadCount("equipment maintenance", getEquipmentMaintenanceCount, hasCompanyPermission("60")),
                ]);

                if (cancelled) return;

                setCounts(prev => ({
                    ...prev,
                    leads,
                    shopping,
                    legacyShopping,
                    repairRequestSources: {},
                    finishedJobs,
                    actionableJobs,
                    offeredWork,
                    equipmentMaintenance,
                }));
            } finally {
                countsLoading = false;
            }
        };

        loadServerBackedCounts();
        const removeForegroundRefresh = listenForForegroundRefresh(loadServerBackedCounts);

        const messagesEnabled = featureFlagsLoaded && isFeatureEnabled("feature_flag_001");
        let unsubscribeMessages = () => {};

        if (messagesEnabled && hasCompanyPermission(MESSAGES_PERMISSION_ID) && companyUserAccess) {
            const includeCompanyWide = hasCompanyPermission(COMPANY_WIDE_MESSAGES_PERMISSION_ID);

            unsubscribeMessages = listenVisibleChats({
                db,
                userId: user.uid,
                companyId: recentlySelectedCompany,
                includeCompanyWide,
                onChange: (visibleChats) => {
                    const unreadCount = visibleChats.filter((chat) => (
                        isChatUnreadFor(chat, user.uid, recentlySelectedCompany)
                    )).length;

                    setCounts(prev => ({ ...prev, messages: unreadCount }));
                },
                onError: (error) => {
                    console.error("Error loading message count:", error);
                    setCounts(prev => ({ ...prev, messages: 0 }));
                },
            });
        } else {
            setCounts(prev => ({ ...prev, messages: 0 }));
        }

        const todoListEnabled = featureFlagsLoaded && isFeatureEnabled(TODO_LIST_FEATURE_FLAG_ID);
        let unsubscribeTodos = () => {};

        if (todoListEnabled && hasCompanyPermission(TODO_LIST_PERMISSION_ID)) {
            unsubscribeTodos = listenCompanyTodos({
                db, companyId: recentlySelectedCompany, userId: user.uid,
                companyUserId: companyUserAccess?.companyUserId,
                companyUserDocId: companyUserAccess?.companyUserDocId,
                onTodos: docs => setCounts(prev => ({ ...prev, todoItems: docs.map(normalizeTodo).filter(todoIsOpen).length })),
                onError: error => console.error("Error loading todo count", error),
            });
        } else {
            setCounts(prev => ({ ...prev, todoItems: 0 }));
        }

        return () => {
            cancelled = true;
            removeForegroundRefresh();
            unsubscribePartApprovals();
            unsubscribeRepairRequests.forEach((unsubscribe) => unsubscribe());
            unsubscribeMessages();
            unsubscribeTodos();
        };
    }, [loadCompanyOverview, recentlySelectedCompany, user, dataBaseUser, companyRoleLoaded, companyRoleLoading, companyUserAccess, featureFlagsLoaded, isFeatureEnabled, hasCompanyPermission]);

    useEffect(() => {
        if (!recentlySelectedCompany || !userId || !canCountUnfinishedStops) {
            setUnfinishedStopsBadge(null);
            return;
        }

        let active = true;
        let loading = false;
        let paused = false;
        const refresh = async () => {
            if (!active || loading || paused) return;
            loading = true;
            try {
                const stops = await loadServiceStops(db, recentlySelectedCompany, {
                    isActive: () => active,
                    maxRows: MAX_BADGE_COUNT + 1,
                });
                if (active) setUnfinishedStopsBadge({ companyId: recentlySelectedCompany, userId, count: stops.length });
            } catch (error) {
                if (!active) return;
                paused = isFirestorePermissionDenied(error) || isFirebaseClientStorageError(error);
                setUnfinishedStopsBadge(null);
                console.error('Error loading unfinished stop count:', error);
            } finally {
                loading = false;
            }
        };

        refresh();
        const removeForegroundRefresh = listenForForegroundRefresh(refresh);
        return () => {
            active = false;
            removeForegroundRefresh();
        };
    }, [recentlySelectedCompany, userId, canCountUnfinishedStops, serviceStopPage]);

    const logout = async () => {
        try {
            await signOut(auth);
        } catch (error) {
            console.error("Logout failed:", error.message);
        }
    };

    const getPath = (itemPath) => {
        if (!recentlySelectedCompany && itemPath !== '/company/selection') {
            return '/company/selection';
        }
        return itemPath;
    };

    const settingsFooterPath = '/company/settings';
    const settingsFooterUploadPaths = new Set([
        '/company/migration/customer-export-import',
        '/company/migration/equipment-import',
        '/company/migration/skimmer-previous-dosages-upload',
        '/company/migration/performance-history-import',
    ]);
    const settingsFooterIsActive = (
        normalizedPathname.startsWith(settingsFooterPath) ||
        settingsFooterUploadPaths.has(normalizedPathname)
    );
    const showSettingsFooterLink = role === 'Company' && companyRoleLoaded && !companyRoleLoading &&
        getCompanyPermissionIds({ path: settingsFooterPath }).some(hasCompanyPermission);
    const unfinishedStopCount = canCountUnfinishedStops && unfinishedStopsBadge &&
        unfinishedStopsBadge.companyId === recentlySelectedCompany && unfinishedStopsBadge.userId === userId
        ? unfinishedStopsBadge.count : 0;

    const renderNavigationItem = (item, sectionKey) => {
        const path = item.path.toLowerCase();
        const isActive = normalizedPathname === path;
        const isReceipts = path === '/company/receipts';
        const isPurchases = path === '/company/purchased-items';
        const isServiceAgreements = path === serviceAgreementsNavItem.path;
        const isUnfinishedStops = path === unfinishedStopsPath;
        const count =
            isReceipts ? receiptReviewCount
            : isPurchases ? standaloneInvoiceCount
            : isServiceAgreements ? draftServiceAgreementCount
            : isUnfinishedStops ? unfinishedStopCount
            : item.title === 'Leads'
                ? counts.leads
                : item.title === 'Messages'
                    ? counts.messages
                    : path === '/company/todo-list'
                        ? counts.todoItems
                        : item.title === 'Shopping List'
                            ? (counts.shopping || 0) + (counts.legacyShopping || 0)
                            : item.title === 'Repair Requests'
                                ? counts.repairRequests
                                : item.title === 'Part Approvals'
                                    ? counts.partApprovals
                                : item.title === 'Finished Jobs'
                                    ? counts.finishedJobs
                                    : item.title === 'Jobs'
                                        ? counts.actionableJobs
                                        : item.title === 'Offered Work'
                                            ? counts.offeredWork
                                        : item.title === 'Equipment'
                                            ? counts.equipmentMaintenance
                                        : 0;
        const badgeText = count > MAX_BADGE_COUNT ? `${MAX_BADGE_COUNT}+` : count;
        const countLabel = isReceipts ? `${count} to reconcile`
            : isPurchases ? `${count} awaiting invoice`
            : isServiceAgreements ? `${count} draft service agreement${count === 1 ? '' : 's'}`
            : isUnfinishedStops ? `${badgeText} unfinished stop${count === 1 ? '' : 's'}`
            : undefined;

        return (
            <li key={`${sectionKey}-${item.path}-${item.title}`}>
                <Link
                    to={getPath(item.path)}
                    title={item.title}
                    className={`app-sidebar-link relative flex w-full items-center justify-start gap-3 rounded-md px-3 py-2 font-semibold transition-all ${isCollapsed ? 'lg:justify-center lg:gap-0 lg:px-2' : ''} ${isActive ? 'app-sidebar-link-active' : ''}`}>
                    <span className={`app-sidebar-icon flex h-6 w-6 shrink-0 items-center justify-center ${isActive ? 'app-sidebar-icon-active' : ''} [&>svg]:h-5 [&>svg]:w-5`}>{item.icon}</span>
                    <span className={isCollapsed ? 'lg:hidden' : ''}>{item.title}</span>
                    {count > 0 && (
                        <span
                            aria-label={countLabel}
                            className={`app-sidebar-count ml-auto rounded-full px-2.5 py-0.5 text-xs font-semibold ${isReceipts || isPurchases || isServiceAgreements || isUnfinishedStops || ['Repair Requests', 'Equipment', 'Part Approvals'].includes(item.title) ? 'app-sidebar-count-attention' : item.title === 'Messages' ? 'app-sidebar-count-unread' : ''} ${isCollapsed ? 'lg:absolute lg:-right-1 lg:-top-1 lg:ml-0 lg:flex lg:h-[1.125rem] lg:min-w-[1.125rem] lg:items-center lg:justify-center lg:px-1 lg:text-[0.625rem]' : ''}`}>
                            {badgeText}
                        </span>
                    )}
                </Link>
            </li>
        );
    };

    return (
        <div>
            {/* Overlay for mobile view */}
            <div onClick={() => setShowSidebar(false)} className={`fixed duration-200 lg:hidden ${showSidebar ? 'w-screen h-screen bg-black/50 top-0 left-0 z-10' : 'w-0'}`}></div>

            {/* Sidebar */}
            <div className={`app-sidebar-shell app-mobile-sidebar-shell fixed top-0 z-50 h-screen w-full transition-all duration-200 ${isCollapsed ? 'lg:w-[4.75rem]' : 'lg:w-[16.25rem]'} ${showSidebar ? 'left-0' : '-left-full lg:left-0'}`}>
                <div className='flex h-full flex-col overflow-hidden'>
                    {/* Header */}
                    <div className={`app-sidebar-header h-[5.9375rem] flex items-center gap-2 border-b px-4 shrink-0 ${isCollapsed ? 'justify-between lg:justify-center lg:px-0' : 'justify-between'}`}>
                        <Link to='/' className={`app-sidebar-brand min-w-0 text-3xl font-bold ${isCollapsed ? 'lg:hidden' : ''}`}>
                            Drip Drop
                        </Link>
                        <button
                            type="button"
                            onClick={() => setShowSidebar(false)}
                            className="app-sidebar-collapse-button flex h-9 w-9 shrink-0 items-center justify-center rounded-md border transition lg:hidden"
                            aria-label="Close navigation"
                            title="Close navigation"
                        >
                            <XMarkIcon className="h-5 w-5" />
                        </button>
                        <button
                            type="button"
                            onClick={() => setIsCollapsed((current) => !current)}
                            className="app-sidebar-collapse-button hidden h-9 w-9 shrink-0 items-center justify-center rounded-md border transition lg:flex"
                            aria-label={isCollapsed ? "Expand navigation" : "Collapse navigation"}
                            title={isCollapsed ? "Expand navigation" : "Collapse navigation"}
                        >
                            {isCollapsed ? (
                                <ChevronDoubleRightIcon className="h-5 w-5" />
                            ) : (
                                <ChevronDoubleLeftIcon className="h-5 w-5" />
                            )}
                        </button>
                    </div>

                    {/* Navigation */}
                    <nav className={`app-sidebar-nav min-h-0 flex-grow overflow-y-auto overscroll-contain px-2 pt-5 ${isCollapsed ? 'lg:px-2' : ''}`}>
                        {navigationSections.map((section, categoryIndex) => (
                            <div
                                key={section.key}
                                className={`mb-3 ${isCollapsed && categoryIndex > 0 ? 'lg:mt-5 lg:pt-2' : ''}`}
                            >
                                {categoryIndex > 0 && (
                                    <div
                                        className={`hidden items-center px-1 pb-3 ${isCollapsed ? 'lg:flex' : ''}`}
                                        role="separator"
                                        aria-label={`${section.label} section`}
                                        title={section.label}
                                    >
                                        <span className="app-sidebar-section-rule h-[2px] flex-1" />
                                        <span className="app-sidebar-section-initial mx-2 shrink-0 text-[0.6875rem] font-bold uppercase leading-none">
                                            {categoryInitial(section.label)}
                                        </span>
                                        <span className="app-sidebar-section-rule h-[2px] flex-1" />
                                    </div>
                                )}
                                {section.category !== COMPANY_PINNED_CATEGORY && (
                                    <h3 className={`app-sidebar-section-title px-3 py-2 text-xs font-bold uppercase tracking-wider ${isCollapsed ? 'lg:hidden' : ''}`}>{section.label}</h3>
                                )}
                                <ul className='flex flex-col gap-1'>
                                    {section.items.map((item) => renderNavigationItem(item, section.key))}
                                </ul>
                            </div>
                        ))}
                        {role === 'Company' && (
                            <div className="mb-3 border-t border-slate-200/20 pt-3">
                                {allTheRestItems.length > 0 && (
                                    <div className="mb-2">
                                        <button
                                            type="button"
                                            aria-label="All the rest"
                                            aria-expanded={isAllTheRestOpen}
                                            aria-controls="sidebar-all-the-rest"
                                            title="All the rest"
                                            onClick={() => setIsAllTheRestOpen((open) => !open)}
                                            className={`app-sidebar-link flex w-full items-center gap-3 rounded-md px-3 py-2 font-semibold transition-all ${isCollapsed ? 'lg:justify-center lg:gap-0 lg:px-2' : ''}`}
                                        >
                                            <EllipsisHorizontalIcon className="app-sidebar-icon h-6 w-6 shrink-0" />
                                            <span className={`min-w-0 flex-1 text-left ${isCollapsed ? 'lg:hidden' : ''}`}>All the rest</span>
                                            <ChevronDownIcon className={`h-4 w-4 shrink-0 transition-transform ${isAllTheRestOpen ? 'rotate-180' : ''} ${isCollapsed ? 'lg:hidden' : ''}`} />
                                        </button>
                                        <ul id="sidebar-all-the-rest" aria-label="All the rest links" hidden={!isAllTheRestOpen} className={isAllTheRestOpen ? 'mt-1 flex flex-col gap-1' : 'hidden'}>
                                            {allTheRestItems.map((item) => renderNavigationItem(item, 'all-the-rest'))}
                                        </ul>
                                    </div>
                                )}
                                <button
                                    type="button"
                                    onClick={() => setIsNavigationEditorOpen(true)}
                                    title="Edit sidebar"
                                    aria-label="Edit sidebar"
                                    className={`app-sidebar-link flex w-full items-center gap-3 rounded-md px-3 py-2 font-semibold transition-all ${isCollapsed ? 'lg:justify-center lg:gap-0 lg:px-2' : ''}`}
                                >
                                    <PencilSquareIcon className="app-sidebar-icon h-6 w-6 shrink-0" />
                                    <span className={isCollapsed ? 'lg:hidden' : ''}>Edit sidebar</span>
                                </button>
                            </div>
                        )}
                    </nav>

                    {/* Footer actions */}
                    <div className="app-sidebar-footer app-sidebar-mobile-footer-safe flex flex-col gap-2 p-4 border-t shrink-0">
                        {showSettingsFooterLink && (
                            <Link
                                to={getPath(settingsFooterPath)}
                                title="Settings"
                                className={`app-sidebar-link relative flex w-full items-center justify-start gap-3 rounded-md px-4 py-3 font-semibold transition-all ${isCollapsed ? 'lg:justify-center lg:gap-0 lg:px-2' : ''} ${settingsFooterIsActive ? 'app-sidebar-link-active' : ''}`}
                            >
                                <Cog6ToothIcon className={`h-6 w-6 shrink-0 ${settingsFooterIsActive ? 'app-sidebar-icon-active' : 'app-sidebar-icon'}`} />
                                <span className={isCollapsed ? 'lg:hidden' : ''}>Settings</span>
                            </Link>
                        )}
                        <button
                            onClick={logout}
                            className={`app-sidebar-logout w-full flex items-center px-4 py-3 text-left rounded-lg font-semibold transition ${isCollapsed ? 'lg:justify-center lg:px-2' : ''}`}
                            title="Logout"
                        >
                            <ArrowLeftOnRectangleIcon className={`w-6 h-6 ${isCollapsed ? 'lg:mr-0' : 'mr-3'}`} />
                            <span className={isCollapsed ? 'lg:hidden' : ''}>Logout</span>
                        </button>
                    </div>
                </div>
            </div>
            {role === 'Company' && isNavigationEditorOpen && <NavigationOrderDialog onClose={() => setIsNavigationEditorOpen(false)} />}
        </div>
    );
};

export default Sidebar;
