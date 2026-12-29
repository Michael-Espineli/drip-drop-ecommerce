import { getCompanyPermissionIds } from '../../../utils/companyPermissionAccess';
import { userFacingErrorMessage } from '../../../utils/permissionErrors';
import WorkspaceSectionHeader from '../../../components/workspace/WorkspaceSectionHeader';
import WorkspaceHeader from '../../../components/workspace/WorkspaceHeader';
import React, { useContext, useEffect, useId, useState } from 'react';
import { Link } from 'react-router-dom';
import {
    BuildingOffice2Icon,
    UsersIcon,
    CogIcon,
    EnvelopeIcon,
    BeakerIcon,
    ArchiveBoxIcon,
    CreditCardIcon,
    CurrencyDollarIcon,
    ChatBubbleLeftRightIcon,
    ClipboardDocumentCheckIcon,
    ClipboardDocumentListIcon,
    DocumentTextIcon,
    BuildingStorefrontIcon,
    TruckIcon,
    ChevronRightIcon,
    ArrowDownTrayIcon,
    ArrowUpTrayIcon,
    WrenchScrewdriverIcon,
    LinkIcon,
    CodeBracketIcon,
} from '@heroicons/react/24/outline';
import { BiPurchaseTagAlt } from 'react-icons/bi';
import { httpsCallable } from 'firebase/functions';
import { doc, getDoc } from 'firebase/firestore';
import toast from 'react-hot-toast';
import { Context } from "../../../context/AuthContext";
import { db, firebaseEnvironment, functions } from '../../../utils/config';
import { ACCOUNTING_MODE_FEATURE_FLAG_ID, DEVELOPER_MODE_FEATURE_FLAG_ID, PERFORMANCE_HISTORY_UPLOAD_FEATURE_FLAG_ID, QUICKBOOKS_SANDBOX_FEATURE_FLAG_ID, TESTER_STRIPS_FEATURE_FLAG_ID } from '../../../utils/models/FeatureFlag';
import { MANAGE_API_INTEGRATIONS_PERMISSION_ID } from '../../../utils/companyPermissions';
import NavigationOrderSettings from '../../../components/navigation/NavigationOrderSettings';
import useCompanyPermissions from '../../../hooks/useCompanyPermissions';
import { DevMockDataSettings } from '../setup/DevMockDataOptions';
import { receiptReconciliationSettingsPath } from '../purchases/emailReceiptApi';
import CompanyOwnership from './CompanyOwnership';
import './CompanySettings.css';

const SettingsLink = ({ to, state, icon, title, description, accent = "default" }) => {
    const isAccounting = accent === "accounting";
    const isDeveloper = accent === "developer";
    const isModeLink = isAccounting || isDeveloper;

    return (
        <Link
            to={to}
            state={state}
            className={`group flex items-center gap-4 px-4 py-3 transition-colors sm:px-5 ${isAccounting
                    ? "border-l-4 border-l-[#34d399] bg-emerald-800 text-white shadow-sm ring-1 ring-emerald-950/10 hover:bg-emerald-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#34d399] focus-visible:ring-offset-2"
                    : isDeveloper ? "company-settings-developer-link" : "bg-white hover:bg-slate-50"
                }`}
        >
            <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-md ${isAccounting ? "bg-white text-[#065f46] shadow-sm ring-1 ring-white/40" : isDeveloper ? "bg-[#F3A9C5] text-[#411A2B]" : "bg-slate-100 text-slate-600"
                }`}>
                {icon}
            </div>
            <div className="min-w-0 flex-1">
                <p className={`font-semibold ${isModeLink ? "text-white" : "text-slate-900"}`}>{title}</p>
                <p className={`mt-0.5 text-sm ${isAccounting ? "text-emerald-50" : isDeveloper ? "text-[#FFF2F6]" : "text-slate-500"}`}>{description}</p>
            </div>
            <ChevronRightIcon className={`h-5 w-5 shrink-0 transition-transform group-hover:translate-x-0.5 ${isModeLink ? "text-white" : "text-slate-400"
                }`} />
        </Link>
    );
};

const SettingsSection = ({ id, title, items }) => {
    const headingId = useId();

    return (
        <section id={id} aria-labelledby={headingId} className="company-settings-section mb-6 scroll-mt-24 overflow-hidden rounded-lg border border-slate-200 bg-white">
            <WorkspaceSectionHeader headingId={headingId} title={title} icon={CogIcon} />
            <div className="divide-y divide-slate-200">
                {items.map(item => <SettingsLink key={item.to} {...item} />)}
            </div>
        </section>
    );
};

const featureFlagsEnabledForItem = (item, featureFlagsLoaded, isFeatureEnabled) => {
    const featureFlagIds = [
        item.featureFlagId,
        ...(Array.isArray(item.featureFlagIds) ? item.featureFlagIds : []),
    ].filter(Boolean);

    return featureFlagIds.length === 0 || (featureFlagsLoaded && featureFlagIds.every((featureFlagId) => isFeatureEnabled(featureFlagId)));
};

const permissionsEnabledForItem = (item, canPermission) => {
    const permissionIds = getCompanyPermissionIds({ ...item, path: item.to });

    return permissionIds.length === 0 || permissionIds.some((permissionId) => canPermission(permissionId));
};

const CompanySettings = () => {
    const {
        user,
        recentlySelectedCompany,
        companyOwnerId,
        ownershipTransferId,
        apiAccessEnabled,
        emailWorkflowFlags,
        featureFlagsLoaded,
        isFeatureEnabled,
    } = useContext(Context);
    const { can } = useCompanyPermissions();
    const [selectedCompany, setSelectedCompany] = useState(null);
    const [companyLoading, setCompanyLoading] = useState(false);

    useEffect(() => {
        let cancelled = false;

        const loadSelectedCompany = async () => {
            setSelectedCompany(null);

            if (!recentlySelectedCompany) return;

            setCompanyLoading(true);

            try {
                const companySnapshot = await getDoc(doc(db, "companies", recentlySelectedCompany));
                if (!cancelled) {
                    setSelectedCompany(companySnapshot.exists()
                        ? { id: companySnapshot.id, ...companySnapshot.data() }
                        : null
                    );
                }
            } catch (error) {
                console.error("Failed to load selected company for settings:", error);
                if (!cancelled) {
                    toast.error(userFacingErrorMessage(error, "Could not load company settings."));
                }
            } finally {
                if (!cancelled) {
                    setCompanyLoading(false);
                }
            }
        };

        loadSelectedCompany();

        return () => {
            cancelled = true;
        };
    }, [recentlySelectedCompany]);

    const ownerCanManageStripe = Boolean(
        !companyLoading &&
        selectedCompany?.id === recentlySelectedCompany &&
        user?.uid &&
        (companyOwnerId || selectedCompany?.ownerId) === user.uid
    );
    const isCompanyOwner = Boolean(user?.uid && recentlySelectedCompany && companyOwnerId === user.uid);
    const externalConnectionsPath = recentlySelectedCompany
        ? `/admin/company/detail/${encodeURIComponent(recentlySelectedCompany)}#company-email-connections`
        : '';

    const settings = {
        general: [
            {
                to: '/company/setup-guide',
                icon: <DocumentTextIcon className="w-6 h-6" />,
                title: 'Setup Guide',
                description: 'Walk through setup from customers to service, routing, agreements, and billing.',
                permissionId: '900',
            },
            {
                to: '/company/selector',
                icon: <CogIcon className="w-6 h-6" />,
                title: 'Change Selected Company',
                description: 'Switch between different company profiles.'
            },
            {
                to: '/company/settings/subscriptions',
                icon: <CreditCardIcon className="w-6 h-6" />,
                title: 'Manage Subscriptions',
                description: 'Upgrade, downgrade, or cancel your subscription plans.',
                permissionId: '890',
            },
            {
                to: '/Company/CompanyInfo',
                icon: <BuildingOffice2Icon className="w-6 h-6" />,
                title: 'Company Information',
                description: 'Update your company\'s name, address, and other details.',
                permissionId: '810',
            },
            {
                to: '/company/settings/company-wide',
                icon: <CogIcon className="w-6 h-6" />,
                title: 'Company Settings',
                description: 'Manage labor pricing, billing, offered work, route coverage, assignment, and incentives.',
                permissionId: '900',
            },
        ],
        configuration: [
            ...(recentlySelectedCompany && emailWorkflowFlags?.alphaReceipts === true && can('100') ? [{
                to: receiptReconciliationSettingsPath,
                icon: <ClipboardDocumentCheckIcon className="w-6 h-6" />,
                title: 'Receipt Reconciliation Settings',
                description: 'Choose how emailed Alpha Water invoices are saved and manage technician aliases.',
                permissionId: '900',
            }] : []),
            {
                to: '/company/settings/job-templates',
                icon: <DocumentTextIcon className="w-6 h-6" />,
                title: 'Job Templates',
                description: 'Create and manage prebuilt jobs with tasks, planned stops, service lines, and products.',
                permissionId: '920',
            },
            {
                to: '/Company/EmailConfiguration',
                icon: <EnvelopeIcon className="w-6 h-6" />,
                title: 'Email Configuration',
                description: 'Configure your company\'s email settings.',
                permissionId: '830',
            },
            {
                to: '/Company/TaskGroups',
                icon: <ArchiveBoxIcon className="w-6 h-6" />,
                title: 'Task Groups',
                description: 'Manage templates for recurring job tasks.',
                permissionId: '820',
            },
            {
                to: '/company/settings/text-templates',
                icon: <ChatBubbleLeftRightIcon className="w-6 h-6" />,
                title: 'Text Templates',
                description: 'Create SMS draft templates for route technicians.',
                permissionId: '900',
            },
            {
                to: '/company/readingsAndDosages',
                icon: <BeakerIcon className="w-6 h-6" />,
                title: 'Readings & Dosages',
                description: 'Set up measurement units and chemical dosages.',
                permissionId: '840',
            },
            {
                to: '/Company/Roles',
                icon: <UsersIcon className="w-6 h-6" />,
                title: 'User Roles',
                description: 'Define and manage roles and permissions for your team.',
                permissionId: '860',
            },
            {
                to: '/company/settings/user-onboarding-checklist',
                icon: <ClipboardDocumentCheckIcon className="w-6 h-6" />,
                title: 'User Onboarding Checklist',
                description: 'Manage the default setup list copied onto new company users.',
                permissionId: '900',
            },
            {
                to: '/company/leads/settings',
                state: { fromCompanySettings: true },
                icon: <ClipboardDocumentListIcon className="w-6 h-6" />,
                title: 'Lead Settings',
                description: 'Set up the intake questions shown in Company Private Notes.',
                permissionId: '900',
            },
            {
                to: '/company/settings/customer-onboarding-pipeline',
                icon: <ChatBubbleLeftRightIcon className="w-6 h-6" />,
                title: 'Customer Onboarding Pipeline',
                description: 'Manage customer setup stages, lead sources, and pipeline follow-through defaults.',
                permissionIds: ['900', '634'],
            },
            {
                to: '/company/settings/tester-strips',
                icon: <BeakerIcon className="w-6 h-6" />,
                title: 'Tester Strips',
                description: 'Enable strip profiles and map strip readings to company reading templates.',
                permissionId: '900',
                featureFlagId: TESTER_STRIPS_FEATURE_FLAG_ID,
            },
        ],
        connections: [
            ...(recentlySelectedCompany && firebaseEnvironment === 'development' ? [{
                to: '/company/accounting/quickbooks',
                icon: <LinkIcon className="w-6 h-6" />,
                title: 'QuickBooks Sandbox',
                description: 'Connect QuickBooks and review customers, catalog items, and invoices.',
                permissionId: '404',
                featureFlagId: QUICKBOOKS_SANDBOX_FEATURE_FLAG_ID,
            }] : []),
            ...(ownerCanManageStripe ? [{
                to: '/company/settings/stripe-billing',
                icon: <CreditCardIcon className="w-6 h-6" />,
                title: 'Stripe',
                description: 'Connect Stripe, manage customer billing, and check payouts.',
                permissionId: '400',
            }] : []),
            ...(externalConnectionsPath ? [{
                to: `/adminSignIn?redirect=${encodeURIComponent(externalConnectionsPath)}`,
                icon: <EnvelopeIcon className="w-6 h-6" />,
                title: 'Inbound Email Workflows',
                description: 'Manage connected inboxes in the Admin Console.',
                permissionId: '830',
            }] : []),
        ],
        billing: [
            {
                to: '/company/accounting',
                icon: <CurrencyDollarIcon className="w-6 h-6" />,
                title: 'Switch to Accounting Mode',
                description: 'Open the accountant workspace for AR, reconciliation, payouts, tax, and accounting notes.',
                permissionId: '400',
                featureFlagIds: ['feature_flag_004', ACCOUNTING_MODE_FEATURE_FLAG_ID],
                accent: 'accounting',
            },
            // Update 3.1
            // {
            //     to: '/Company/StripeProfile',
            //     icon: <CurrencyDollarIcon className="w-6 h-6" />,
            //     title: 'Stripe Profile',
            //     description: 'Manage your company\'s Stripe account and payment details.'
            // },
            {
                to: '/company/settings/payroll-setup',
                icon: <CurrencyDollarIcon className="w-6 h-6" />,
                title: 'Payroll Setup',
                description: 'Configure stop pay, technician rates, and pay rules.',
                permissionId: '420',
                featureFlagId: 'feature_flag_006',
            },
            {
                to: '/company/settings/product-catalog',
                icon: <BiPurchaseTagAlt className="w-6 h-6" />,
                title: 'Products',
                description: 'Manage the generic Product Catalog used by jobs, invoices, and service templates.',
                permissionId: '850',
            },
            {
                to: '/company/settings/vendor-items',
                icon: <ArchiveBoxIcon className="w-6 h-6" />,
                title: 'Vendor Items',
                description: 'Manage vendor-specific purchasable items for receipts, costs, suppliers, and audit history.',
                permissionId: '850',
            },
            {
                to: '/company/sales/catalog-items',
                icon: <BiPurchaseTagAlt className="w-6 h-6" />,
                title: 'Service Catalog',
                description: 'Manage billable services, recurring service charges, fees, discounts, and Stripe references.',
                permissionId: '400',
                featureFlagId: 'feature_flag_004',
            },
            {
                to: '/company/settings/terms-templates',
                icon: <DocumentTextIcon className="w-6 h-6" />,
                title: 'Service Agreement Templates',
                description: 'Create and manage reusable agreement language and billing defaults.',
                permissionId: '880',
            },
        ],
        uploads: [
            {
                to: '/company/settings/vendor-items/bulk-upload',
                icon: <ArrowUpTrayIcon className="w-6 h-6" />,
                title: 'Vendor Item Upload',
                description: 'Import supplier SKUs, costs, vendor links, and purchase-side item records.',
                permissionId: '910',
            },
            {
                to: '/company/migration/customer-export-import',
                icon: <DocumentTextIcon className="w-6 h-6" />,
                title: 'Customer Export Upload',
                description: 'Upload the old customer export workbook and import customer migration records.',
                permissionId: '910',
                featureFlagId: 'feature_flag_008',
            },
            {
                to: '/company/migration/equipment-import',
                icon: <WrenchScrewdriverIcon className="w-6 h-6" />,
                title: 'Equipment Upload',
                description: 'Import equipment records and connect them with customers, pools, and service locations.',
                permissionId: '910',
                featureFlagId: 'feature_flag_008',
            },
            {
                to: '/company/migration/skimmer-previous-dosages-upload',
                icon: <BeakerIcon className="w-6 h-6" />,
                title: 'Service History Upload',
                description: 'Upload previous service readings and dosage history for migrated customers.',
                permissionId: '910',
                featureFlagId: 'feature_flag_009',
            },
            {
                to: '/company/migration/performance-history-import',
                icon: <ClipboardDocumentCheckIcon className="w-6 h-6" />,
                title: 'Performance History Upload (Murdock Only)',
                description: 'Import technician performance history for supported migration workflows.',
                permissionId: '910',
                featureFlagId: PERFORMANCE_HISTORY_UPLOAD_FEATURE_FLAG_ID,
            },
        ],
        exports: [
            {
                to: '/company/migration/customer-export',
                icon: <ArrowDownTrayIcon className="w-6 h-6" />,
                title: 'Customer Export',
                description: 'Export customer records, billing addresses, tags, and contact fields.',
                permissionId: '910',
                featureFlagId: 'feature_flag_008',
            },
            {
                to: '/company/migration/service-location-export',
                icon: <ArrowDownTrayIcon className="w-6 h-6" />,
                title: 'Service Location Export',
                description: 'Export locations, access notes, rates, linked customers, and pool details.',
                permissionId: '910',
                featureFlagId: 'feature_flag_008',
            },
            {
                to: '/company/migration/equipment-export',
                icon: <WrenchScrewdriverIcon className="w-6 h-6" />,
                title: 'Equipment Export',
                description: 'Export equipment, service settings, linked locations, pools, and equipment parts.',
                permissionId: '910',
                featureFlagId: 'feature_flag_008',
            },
            {
                to: '/company/migration/service-history-export',
                icon: <BeakerIcon className="w-6 h-6" />,
                title: 'Service History Export',
                description: 'Export stop data, readings, dosages, observations, and service history details.',
                permissionId: '910',
                featureFlagId: 'feature_flag_008',
            },
            {
                to: '/company/migration/performance-history-export',
                icon: <ClipboardDocumentCheckIcon className="w-6 h-6" />,
                title: 'Performance History Export (Murdock Only)',
                description: 'Export technician performance history for supported migration workflows.',
                permissionId: '910',
                featureFlagId: 'feature_flag_008',
            },
            {
                to: '/company/settings/stop-data',
                icon: <BeakerIcon className="w-6 h-6" />,
                title: 'Stop Data',
                description: 'Review captured readings, dosages, observations, and service stop details.',
                permissionId: '840',
            },
        ],
        other: [
            {
                to: '/company/vendors',
                icon: <BuildingStorefrontIcon className="w-6 h-6" />,
                title: 'Vendors',
                description: 'Manage vendors used for purchases, receipts, parts, and company records.',
                permissionId: '600',
            },
            {
                to: '/company/fleet',
                icon: <TruckIcon className="w-6 h-6" />,
                title: 'Fleet',
                description: 'Manage company vehicles used for routing, reports, and route assignments.',
                permissionId: '290',
            },
        ],
    };

    const visibleSettings = Object.fromEntries(
        Object.entries(settings).map(([section, items]) => [
            section,
            items.filter((item) => featureFlagsEnabledForItem(item, featureFlagsLoaded, isFeatureEnabled)
                && permissionsEnabledForItem(item, can)),
        ])
    );
    async function runFunction(e) {
        e.preventDefault()
        try {
            //Get Subscription Information From Stripe
            console.log('cancelStripeSubscription')

            const functionName = httpsCallable(functions, 'updateCompanyReadingsSettings');
            functionName({
                companyId: recentlySelectedCompany,
            })
                .then((result) => {
                    console.log("[CompanySettings][runFunction]")
                    console.log(result)
                    // Handle the result from the function
                })
                .catch((error) => {
                    // Handle any errors
                    console.log("[CompanySettings][runFunction]")
                    console.error(error);
                });
        } catch (error) {
            console.log("[CompanySettings][runFunction]")
            console.error(error);
        }
    }

    return (
        <div className="min-h-screen bg-gray-50 px-2 py-6 sm:px-3 lg:px-4">
            <div className="w-full">
                <WorkspaceHeader
                    title="Settings"
                    eyebrow="Company workspace"
                    description="Manage your company's information, users, billing, and integrations."
                    className="mb-6"
                />

                {firebaseEnvironment === 'development' && ownerCanManageStripe && selectedCompany.id === recentlySelectedCompany && (
                    <DevMockDataSettings key={recentlySelectedCompany} companyId={recentlySelectedCompany} />
                )}
                {visibleSettings.general.length > 0 && <SettingsSection title="General" items={visibleSettings.general} />}
                {visibleSettings.configuration.length > 0 && <SettingsSection title="Configuration" items={visibleSettings.configuration} />}
                {visibleSettings.connections.length > 0 && <SettingsSection id="external-connections" title="External Connections" items={visibleSettings.connections} />}
                {visibleSettings.billing.length > 0 && <SettingsSection title="Billing & Payroll" items={visibleSettings.billing} />}
                {apiAccessEnabled === true && featureFlagsLoaded && isFeatureEnabled(DEVELOPER_MODE_FEATURE_FLAG_ID) &&
                    can(MANAGE_API_INTEGRATIONS_PERMISSION_ID) && <SettingsSection title="Developer" items={[{
                        to: '/company/developer',
                        icon: <CodeBracketIcon className="w-6 h-6" />,
                        title: 'Switch to Developer Mode',
                        description: 'Read the API documentation and manage integration keys.',
                        accent: 'developer',
                    }]} />}
                {visibleSettings.other.length > 0 && <SettingsSection title="Other" items={visibleSettings.other} />}
                {visibleSettings.uploads.length > 0 && (
                    <SettingsSection title="Data Uploads" items={visibleSettings.uploads} />
                )}
                {visibleSettings.exports.length > 0 && (
                    <SettingsSection title="Data Exports" items={visibleSettings.exports} />
                )}

                <NavigationOrderSettings />


                {process.env.NODE_ENV === 'development' && (
                    <div className="p-4 my-4 bg-yellow-900 border-2 border-yellow-500 rounded-lg">
                        <h3 className="text-xl font-bold text-yellow-400">🚧 Development Only:Upload For Developers To Call Different Cloud Functions 🚧</h3>
                        <p className="text-yellow-300">This feature is for testing and will not be in the final product.</p>
                        {/* You can put any component or button here. For example: */}
                        <button
                            onClick={(e) => runFunction(e)}
                            className='font-bold text-[#ffffff] px-4 py-1 text-base py-1 px-2 bg-[#9C0D38] cursor-pointer rounded mt-3'>Run updateCompanyReadingsSettings</button>
                    </div>
                )}
                {user?.uid && recentlySelectedCompany && (isCompanyOwner || ownershipTransferId) && (
                    <CompanyOwnership key={`${recentlySelectedCompany}:${user.uid}`} companyId={recentlySelectedCompany}
                        owner={isCompanyOwner} transferId={ownershipTransferId} />
                )}
            </div>
        </div>
    );
};

export default CompanySettings;
