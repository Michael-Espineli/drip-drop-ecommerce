import { lazy } from "react";
import { COMPANY_SETUP_GUIDE_PATH, COMPANY_SETUP_IMPORT_PATH } from "../../views/company/setup/companyStartupOptions";
import { STOP_DATA_CLEANUP_PATH, STOP_DATA_PATH } from "../../views/company/settings/stopDataCleanupAccess";
import { Navigate, useLocation } from "react-router-dom";
import useCompanyPermissions from "../../hooks/useCompanyPermissions";
import {
    CREATE_SERVICE_AGREEMENTS_PERMISSION_ID,
    ESTIMATES_PERMISSION_ID,
    FIELD_SERVICE_AGREEMENT_WORKFLOW_PERMISSION_ID,
    FINISHED_JOBS_PERMISSION_ID,
    MANAGE_API_INTEGRATIONS_PERMISSION_ID,
    SERVICE_AGREEMENTS_PERMISSION_ID,
} from "../../utils/companyPermissions";
import { ACCOUNTING_MODE_FEATURE_FLAG_ID, DEVELOPER_MODE_FEATURE_FLAG_ID, PERFORMANCE_HISTORY_UPLOAD_FEATURE_FLAG_ID, PNL_VIEWER_FEATURE_FLAG_ID, QUICKBOOKS_SANDBOX_FEATURE_FLAG_ID, TESTER_STRIPS_FEATURE_FLAG_ID } from "../../utils/models/FeatureFlag";

const Home = lazy(() => import("../../views/Home"))
const ProfilePage = lazy(() => import("../../views/company/ProfilePage"))
const MyPayPage = lazy(() => import("../../views/company/personalPay/MyPayPage"))
const CompanyDashboardWrapper = lazy(() => import("../../views/company/CompanyDashboardWrapper"))
const CompanySelection = lazy(() => import("../../views/company/companySelection/CompanySelection"))
const OperationsDashboard = lazy(() => import("../../views/company/dashboard/OperationsDashboard"));

const Jobs = lazy(() => import("../../views/company/jobs/Jobs"))
const CreateNewJob = lazy(() => import("../../views/company/jobs/CreateNewJob"))
const BasicWorkOrderCreate = lazy(() => import("../../views/company/jobs/BasicWorkOrderCreate"))
const JobDetailView = lazy(() => import("../../views/company/jobs/JobDetailView"))
const JobHistoryView = lazy(() => import("../../views/company/jobs/JobHistoryView"))

const ServiceStops = lazy(() => import("../../views/company/serviceStops/ServiceStops"))
const CreateNewServiceStop = lazy(() => import("../../views/company/serviceStops/CreateNewServiceStop"))
const ServiceStopDetails = lazy(() => import("../../views/company/serviceStops/ServiceStopDetails"))

const RepairRequests = lazy(() => import("../../views/company/repairRequests/RepairRequests"))
const CreateNewRepairRequest = lazy(() => import("../../views/company/repairRequests/CreateNewRepairRequest"))
const RepairRequestDetailView = lazy(() => import("../../views/company/repairRequests/RepairRequestDetailView"))
const SuggestedWork = lazy(() => import("../../views/company/suggestedWork/SuggestedWork"))
const OfferedWork = lazy(() => import("../../views/company/offeredWork/OfferedWork"))

const PublicPage = lazy(() => import("../../views/company/PublicPage"))

const ChatInitiation = lazy(() => import("../../views/company/messages/ChatInitiation"));
const Chat = lazy(() => import("../../views/tech/techChat/Chat"));

const WorkInProgress = lazy(() => import("../../views/company/WorkInProgress"))

const Customers = lazy(() => import("../../views/company/customers/Customers"))
const ActiveCustomersWithoutCoverage = lazy(() => import("../../views/company/customers/ActiveCustomersWithoutCoverage"))
const CustomerTagManager = lazy(() => import("../../views/company/customers/CustomerTagManager"))
const CustomerDetails = lazy(() => import("../../views/company/customers/CustomerDetails"))
const CreateNewCustomer = lazy(() => import("../../views/company/customers/CreateNewCustomer"))
const DuplicateCustomer = lazy(() => import("../../views/company/customers/DuplicateCustomer"))
const BulkCustomerUpload = lazy(() => import("../../views/company/customers/BulkCustomerUpload"))
const CustomerHistory = lazy(() => import("../../views/company/customers/CustomerHistory"))
const ReadingsAndDosagesHistory = lazy(() => import("../../views/company/customers/ReadingsAndDosagesHistory"))


const RouteDashboard = lazy(() => import("../../views/company/routing/RouteOverviewDashboard"))
const DailyRouteBoard = lazy(() => import("../../views/company/routing/RouteDashboard"))
const RouteManagement = lazy(() => import("../../views/company/routing/RouteManagement"))
const RouteBuilder = lazy(() => import("../../views/company/routing/RouteBuilder"))

const RecurringServiceStopList = lazy(() => import("../../views/company/recurringServiceStops/RecurringServiceStopList"))
const RecurringServiceStopDetails = lazy(() => import("../../views/company/recurringServiceStops/RecurringServiceStopDetails"))
const CreateNewRecurringServiceStops = lazy(() => import("../../views/company/recurringServiceStops/CreateNewRecurringServiceStop"))

const StripeSubscriptions = lazy(() => import("../../views/company/stripe-subscriptions/StripeSubscriptions"))
const CreateNewProduct = lazy(() => import("../../views/company/stripe-subscriptions/products/CreateNewProduct"))
const Products = lazy(() => import("../../views/company/stripe-subscriptions/products/Products"))
const EditProduct = lazy(() => import("../../views/company/stripe-subscriptions/products/EditProduct"))
const Alerts = lazy(() => import("../../views/company/Alerts"))
const TodoList = lazy(() => import("../../views/company/todo/TodoList"))
const TodoHistory = lazy(() => import("../../views/company/todo/TodoHistory"))

const Contracts = lazy(() => import("../../views/company/contract/Contracts"))
const CreateNew = lazy(() => import("../../views/company/contract/CreateNew"))
const ContractDetailView = lazy(() => import("../../views/company/contract/ContractDetailView"))

const RecurringContracts = lazy(() => import("../../views/company/contractRecurring/RecurringContracts"))
const CreateNewRecurringContract = lazy(() => import("../../views/company/contractRecurring/CreateNewRecurringContract"))
const RecurringContractDetailView = lazy(() => import("../../views/company/contractRecurring/RecurringContractDetailView"))

const PurchaseListView = lazy(() => import("../../views/company/purchases/PurchaseListView"))
const CreateNewPurchase = lazy(() => import("../../views/company/purchases/CreateNewPurchase"))
const PurchaseDetailView = lazy(() => import("../../views/company/purchases/PurchaseDetailView"))
const AlphaWaterReceiptImport = lazy(() => import("../../views/company/purchases/AlphaWaterReceiptImport"))
const HeritageReceiptImport = lazy(() => import("../../views/company/purchases/HeritageReceiptImport"))
const ShoppingPurchaseReconciliation = lazy(() => import("../../views/company/purchases/ShoppingPurchaseReconciliation"))

const ShoppingListView = lazy(() => import("../../views/company/shoppingList/ShoppingListListView"))
const CreateNewShoppingList = lazy(() => import("../../views/company/shoppingList/ShoppingListCreateView"))
const ShoppingListDetailView = lazy(() => import("../../views/company/shoppingList/ShoppingListDetailView"))
const PartApprovals = lazy(() => import("../../views/company/partApprovals/PartApprovals"))
const PartApprovalHistory = lazy(() => import("../../views/company/partApprovals/PartApprovalHistory"))

const DataBaseItemDetailView = lazy(() => import("../../views/company/databaseItems/DataBaseItemDetailView"))
const CreateNewDataBaseItem = lazy(() => import("../../views/company/databaseItems/CreateNewDataBaseItem"))
const DataBaseItems = lazy(() => import("../../views/company/databaseItems/DataBaseItems"))
const DataBaseItemBulkUpload = lazy(() => import("../../views/company/databaseItems/DataBaseItemBulkUpload"))
const ProductCatalog = lazy(() => import("../../views/company/productCatalog/ProductCatalog"))
const ProductCatalogImport = lazy(() => import("../../views/company/productCatalog/ProductCatalogImport"))
const CatalogDuplicates = lazy(() => import("../../views/company/productCatalog/CatalogDuplicates"))

const ReceiptListView = lazy(() => import("../../views/company/purchases/ReceiptListView"))
const EmailReceiptReview = lazy(() => import("../../views/company/purchases/EmailReceiptReview"))
const ReceiptTechnicianAliases = lazy(() => import("../../views/company/purchases/ReceiptTechnicianAliases"))
const ReceiptReconciliationSettings = lazy(() => import("../../views/company/purchases/ReceiptReconciliationSettings"))
const ReceiptDetailView = lazy(() => import("../../views/company/purchases/ReceiptDetailView"))

const ServiceLocations = lazy(() => import("../../views/company/serviceLocations/ServiceLocations"))
const CreateNewServiceLocation = lazy(() => import("../../views/company/serviceLocations/CreateNewServiceLocation"))
const ServiceLocationDetails = lazy(() => import("../../views/company/serviceLocations/ServiceLocationDetails"))

const BodiesOfWater = lazy(() => import("../../views/company/bodiesOfWater/BodiesOfWater"))
const CreateBodyOfWater = lazy(() => import("../../views/company/bodiesOfWater/CreateBodyOfWater"));
const BodiesOfWaterDetails = lazy(() => import("../../views/company/bodiesOfWater/BodiesOfWaterDetails"))

const EquipmentList = lazy(() => import("../../views/company/equipment/EquipmentList"))
const EquipmentDetail = lazy(() => import("../../views/company/equipment/EquipmentDetail"))
const ChemicalDeliveriesPage = lazy(() => import("../../components/ChemicalDeliveries"));
const EquipmentMaintenanceHistory = lazy(() => import("../../views/company/equipment/EquipmentMaintenanceHistory"))
const EquipmentRepairHistory = lazy(() => import("../../views/company/equipment/EquipmentRepairHistory"))
const EquipmentServiceHistory = lazy(() => import("../../views/company/equipment/EquipmentServiceHistory"))
const CreateNewEquipment = lazy(() => import("../../views/company/equipment/CreateNewEquipment"))
const UniversalEquipmentSuggestions = lazy(() => import("../../views/company/equipment/UniversalEquipmentSuggestions"))
const FleetList = lazy(() => import("../../views/company/fleet/FleetList"))
const FleetVehicleDetail = lazy(() => import("../../views/company/fleet/FleetVehicleDetail"))
const FleetTripDetail = lazy(() => import("../../views/company/fleet/FleetTripDetail"))

const Roles = lazy(() => import("../../views/company/roles/Roles"))
const RoleDetails = lazy(() => import("../../views/company/roles/RoleDetails"))

const WorkLogs = lazy(() => import("../../views/company/worklogs/WorkLogs"))
const WorkLogDetails = lazy(() => import("../../views/company/worklogs/WorkLogDetails"))

const CompanyUsers = lazy(() => import("../../views/company/companyUsers/CompanyUsers"))
const CompanyUserDetails = lazy(() => import("../../views/company/companyUsers/CompanyUserDetails"))
const CompanyUserOnboardingMatrix = lazy(() => import("../../views/company/companyUsers/CompanyUserOnboardingMatrix"))
const CreateNewCompanyUser = lazy(() => import("../../views/company/companyUsers/CreateNewCompanyUser"))

const TaskGroups = lazy(() => import("../../views/company/settings/TaskGroups/TaskGroups"))
const CreateNewTaskGroup = lazy(() => import("../../views/company/settings/TaskGroups/CreateNewTaskGroup"))
const TaskGroupDetails = lazy(() => import("../../views/company/settings/TaskGroups/TaskGroupDetails"))

const Vendors = lazy(() => import("../../views/company/venders/Venders"))
const CreateNewVendor = lazy(() => import("../../views/company/venders/CreateNewVenders"))

const ReportsPage = lazy(() => import("../../views/company/reports/ReportsPage"))
const CustomReports = lazy(() => import("../../views/company/reports/CustomReports"))
const CustomerMigrationTracker = lazy(() => import("../../views/company/migration/CustomerMigrationTracker"))
const CustomerExportImport = lazy(() => import("../../views/company/migration/CustomerExportImport"))
const EquipmentImport = lazy(() => import("../../views/company/migration/EquipmentImport"))
const SkimmerPreviousDosagesUpload = lazy(() => import("../../views/company/migration/SkimmerPreviousDosagesUpload"))
const PerformanceHistoryImport = lazy(() => import("../../views/company/migration/PerformanceHistoryImport"))
const CompanyDataExport = lazy(() => import("../../views/company/migration/CompanyDataExport"))

const ChemicalHistory = lazy(() => import("../../views/company/history/ChemicalHistory"))
const ServiceHistory = lazy(() => import("../../views/company/history/ServiceHistory"))
const CompanySettings = lazy(() => import("../../views/company/settings/CompanySettings"))
const CompanyWideSettings = lazy(() => import("../../views/company/settings/CompanyWideSettings"))
const TesterStripSettings = lazy(() => import("../../views/company/settings/TesterStripSettings"))
const StripeBillingSnapshot = lazy(() => import("../../views/company/settings/StripeBillingSnapshot"))
const UserOnboardingChecklistSettings = lazy(() => import("../../views/company/settings/UserOnboardingChecklistSettings"))
const CustomerOnboardingPipelineSettings = lazy(() => import("../../views/company/settings/CustomerOnboardingPipelineSettings"))
const TextMessageTemplates = lazy(() => import("../../views/company/settings/TextMessageTemplates"))
const CompanySetupGuide = lazy(() => import("../../views/company/setup/CompanySetupGuide"))

const EmailConfiguration = lazy(() => import("../../views/company/settings/EmailConfiguration/EmailConfiguration"))
const ReadingsAndDosages = lazy(() => import("../../views/company/settings/ReadingsAndDosages/ReadingsAndDosages"))
const StopData = lazy(() => import("../../views/company/settings/StopData"))
const StopDataCleanup = lazy(() => import("../../views/company/settings/StopDataCleanup"))
const CompanyInfo = lazy(() => import("../../views/company/companyInfo/CompanyInfo"))

const Subscriptions = lazy(() => import("../../views/company/settings/Subscriptions/Subscriptions"))
const SubscriptionDetailView = lazy(() => import("../../views/company/settings/Subscriptions/SubscriptionDetailView"))
const SubscriptionCancellationDetails = lazy(() => import("../../views/company/settings/Subscriptions/SubscriptionCancellationDetails"))
const UpdateSubscription = lazy(() => import("../../views/company/settings/Subscriptions/UpdateSubscription"))
const SubscriptionPicker = lazy(() => import("../../views/company/settings/Subscriptions/SubscriptionPicker"))

const AssociatedBusinessList = lazy(() => import("../../views/company/AssociatedBusiness/AssociatedBusinessList"))
const SearchForAssociatedBusiness = lazy(() => import("../../views/company/AssociatedBusiness/SearchForAssociatedBusiness"))
const AssociatedBusinessPage = lazy(() => import("../../views/company/AssociatedBusiness/AssociatedBusinessPage"))

const Success = lazy(() => import("../../views/Success"))
const Cancel = lazy(() => import("../../views/Cancel"))

const Leads = lazy(() => import('../../views/company/marketing/Leads'));
const LeadDetail = lazy(() => import('../../views/company/marketing/LeadDetail'));
const AddLead = lazy(() => import('../../views/company/marketing/AddLead'));
const LeadSettings = lazy(() => import('../../views/company/marketing/LeadSettings'));
const InitialEstimates = lazy(() => import('../../views/company/marketing/InitialEstimates'));
const CreateCustomerFromLead = lazy(() => import('../../views/company/customers/CreateCustomerFromLead'));

const CreateEstimate = lazy(() => import('../../views/company/marketing/CreateEstimate'));
const Estimates = lazy(() => import('../../views/company/marketing/Estimates'));
const ScheduleEstimate = lazy(() => import('../../views/company/marketing/ScheduleEstimate'));

const Sales = lazy(() => import('../../views/company/sales/Sales'));
const FailedPayments = lazy(() => import('../../views/company/sales/FailedPayments'));
const CompanyAccountingWorkspace = lazy(() => import('../../views/company/accounting/CompanyAccountingWorkspace'));
const DeveloperWorkspace = lazy(() => import('../../views/company/developer/DeveloperWorkspace'));
const QuickBooksSandboxPreview = lazy(() => import('../../views/company/accounting/QuickBooksSandboxPreview'));
const PnlViewer = lazy(() => import('../../views/company/sales/PnlViewer'));
const SalesCatalogItems = lazy(() => import('../../views/company/sales/SalesCatalogItems'));
const SalesAgreements = lazy(() => import('../../views/company/sales/SalesAgreements'));
const CreateSalesAgreement = lazy(() => import('../../views/company/sales/CreateSalesAgreement'));
const SalesAgreementDetail = lazy(() => import('../../views/company/sales/SalesAgreementDetail'));
const SalesFinanceBoard = lazy(() => import('../../views/company/sales/SalesFinanceBoard'));
const SalesBillingSubscriptionDetail = lazy(() => import('../../views/company/sales/SalesBillingSubscriptionDetail'));
const CreateSalesInvoice = lazy(() => import('../../views/company/sales/CreateSalesInvoice'));
const SalesInvoiceDetail = lazy(() => import('../../views/company/sales/SalesInvoiceDetail'));
const MonthlyBillingReview = lazy(() => import('../../views/company/sales/MonthlyBillingReview'));
const Payroll = lazy(() => import("../../views/company/payroll/Payroll"));

const Reviews = lazy(() => import('../../views/company/reviews/Reviews'));

const TermsTemplates = lazy(() => import("../../views/company/settings/TermsTemplates"));
const TermsTemplateDetail = lazy(() => import("../../views/company/settings/TermsTemplateDetail"));
const JobTemplates = lazy(() => import("../../views/company/settings/JobTemplates"));

const PendingInvites = lazy(() => import("../../views/company/invites/CompanyPendingInvites"));
const AcceptedInvites = lazy(() => import("../../views/company/invites/CompanyAcceptedInvites"));
const RejectedInvites = lazy(() => import("../../views/company/invites/CompanyRejectedInvites"));

function OnboardingSettingsRedirect() {
    const { hash, search } = useLocation();
    const { can } = useCompanyPermissions();
    const pathname = hash === '#customer-pipeline' || !can('900')
        ? '/company/settings/customer-onboarding-pipeline'
        : '/company/settings/user-onboarding-checklist';

    return <Navigate to={{ pathname, search }} replace />;
}

export const sellerRoutes = [

    {
        path: '/company/settings',
        element: <CompanySettings />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }, {
        path: '/company/settings/receipt-reconciliation',
        element: <ReceiptReconciliationSettings />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '900',
    }, {
        path: '/company/settings/company-wide',
        element: <CompanyWideSettings />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '900',
    }, {
        path: '/company/settings/tester-strips',
        element: <TesterStripSettings />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '900',
        featureFlagId: TESTER_STRIPS_FEATURE_FLAG_ID,
    }, {
        path: '/company/settings/stripe-billing',
        element: <StripeBillingSnapshot />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '400',
    }, {
        path: '/company/settings/payroll-setup',
        element: <Payroll mode="setup" />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '420',
        featureFlagId: 'feature_flag_006',
    }, {
        path: '/company/settings/onboarding-checklist',
        element: <OnboardingSettingsRedirect />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionIds: ['900', '634'],
    }, {
        path: '/company/settings/user-onboarding-checklist',
        element: <UserOnboardingChecklistSettings />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '900',
    }, {
        path: '/company/settings/customer-onboarding-pipeline',
        element: <CustomerOnboardingPipelineSettings />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionIds: ['900', '634'],
    }, {
        path: '/company/settings/text-templates',
        element: <TextMessageTemplates />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '900',
    }, {
        path: COMPANY_SETUP_GUIDE_PATH,
        element: <CompanySetupGuide />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '900',
    }, {
        path: COMPANY_SETUP_IMPORT_PATH,
        element: <CustomerExportImport fromSetupGuide />,
        role: 'Company',
        ability: ['Admin', 'Seller'],
        permissionId: '910',
    }, { //Basic Pages 
        path: '/company/selector',
        element: <CompanySelection />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }, {
        path: '/company/operations-dashboard',
        element: <OperationsDashboard />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }, {
        path: '/company/dashboard',
        element: <CompanyDashboardWrapper />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }, {
        path: '/company/profile',
        element: <ProfilePage />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }, {
        path: '/company/my-pay',
        element: <MyPayPage />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        featureFlagId: 'feature_flag_006',
    }, {
        path: '/company/customers',
        element: <Customers />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }, {
        path: '/company/customers/tags',
        element: <CustomerTagManager />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '14',
        featureFlagId: 'feature_flag_014',
    }, {
        path: '/company/customers/history/:customerId',
        element: <CustomerHistory />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }, {
        path: '/company/customers/history/readings-dosages/:customerId',
        element: <ReadingsAndDosagesHistory />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    },
    {
        path: '/company/serviceLocations',
        element: <ServiceLocations />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    },
    {
        path: '/company/bodiesOfWater',
        element: <BodiesOfWater />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/equipment',
        element: <EquipmentList />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/equipment/universal-suggestions',
        element: <UniversalEquipmentSuggestions />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/equipment/:tab',
        element: <EquipmentList />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/equipment/detail/:equipmentId',
        element: <EquipmentDetail />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/chemical-deliveries',
        element: <ChemicalDeliveriesPage />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        featureFlagId: 'feature_flag_022',
    }
    ,
    {
        path: '/company/equipment/detail/:equipmentId/service-history',
        element: <EquipmentServiceHistory />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/equipment/createNew/',
        element: <CreateNewEquipment />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/equipment/createNew/:customerId',
        element: <CreateNewEquipment />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/equipment/createNew/:customerId/:locationId',
        element: <CreateNewEquipment />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/equipment/createNew/:customerId/:locationId/:bodyOfWaterId',
        element: <CreateNewEquipment />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/fleet',
        element: <FleetList />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/fleet/:vehicleId',
        element: <FleetVehicleDetail />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/fleet/trips/:routeId',
        element: <FleetTripDetail />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/jobs',
        element: <Jobs />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    , {
        path: '/company/jobs/createNew',
        element: <CreateNewJob />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }, {
        path: '/company/jobs/basic-create',
        element: <BasicWorkOrderCreate />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionIds: ['22', '23', '27', '29', '31']
    }, {
        path: '/company/jobs/createNew/:customerId',
        element: <CreateNewJob />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }, {
        path: '/company/jobs/createNew/:customerId/:locationId',
        element: <CreateNewJob />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }, {
        path: '/company/jobs/detail/:jobId',
        element: <JobDetailView />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }, {
        path: '/company/jobs/detail/:jobId/:section',
        element: <JobDetailView />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }, {
        path: '/company/jobs/billing',
        element: <Jobs fixedView="billing" />,
        role: 'Company',
        permissionId: FINISHED_JOBS_PERMISSION_ID,
        featureFlagId: 'feature_flag_007',
    }, {
        path: '/company/jobs/:view',
        element: <Jobs />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/jobs/history/:jobId',
        element: <JobHistoryView />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/serviceStops',
        element: <ServiceStops />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/serviceStops/unfinished',
        element: <ServiceStops unfinishedOnly />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '240'
    }
    ,
    {
        path: '/company/serviceStops/createNew',
        element: <CreateNewServiceStop />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/serviceStops/createNew/:jobId',
        element: <CreateNewServiceStop />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/serviceLocations/detail/:serviceLocationId',
        element: <ServiceLocationDetails />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/bodiesOfWater/detail/:bodyOfWaterId',
        element: <BodiesOfWaterDetails />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }

    ,
    {
        path: '/company/serviceStops/detail/:serviceStopId',
        element: <ServiceStopDetails />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }, {
        path: '/company/repair-requests',
        element: <RepairRequests />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }, {
        path: '/company/suggested-work',
        element: <SuggestedWork />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }, {
        path: '/company/offered-work',
        element: <OfferedWork />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }, {
        path: '/company/repair-requests/detail/:repairRequestId',
        element: <RepairRequestDetailView />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }, {
        path: '/company/repair-requests/create',
        element: <CreateNewRepairRequest />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }, {
        path: '/company/repair-requests/create/:customerId',
        element: <CreateNewRepairRequest />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }, {
        path: '/company/repair-requests/create/:customerId/:locationId',
        element: <CreateNewRepairRequest />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }, {
        path: '/company/seller',
        element: <Home />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }, {
        path: '/company/product-catalog',
        element: <ProductCatalog />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '850',
    }, {
        path: '/company/product-catalog/duplicates',
        element: <CatalogDuplicates />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '854',
    }, {
        path: '/company/product-catalog/:productId',
        element: <ProductCatalog />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '850',
    }, {
        path: '/company/settings/product-catalog',
        element: <ProductCatalog />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '850',
    }, {
        path: '/company/settings/product-catalog/:productId',
        element: <ProductCatalog />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '850',
    }, {
        path: '/company/product-catalog/import',
        element: <ProductCatalogImport />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '850',
    }, {
        path: '/company/product-catalog/reconciliation',
        element: <ProductCatalogImport />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '850',
    }, {//Vendor Items
        path: '/company/items',
        element: <DataBaseItems />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '850',
    }, {
        path: '/company/settings/vendor-items',
        element: <DataBaseItems />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '850',
    }, {
        path: '/company/items/bulk-upload',
        element: <DataBaseItemBulkUpload />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '910',
    }, {
        path: '/company/settings/vendor-items/bulk-upload',
        element: <DataBaseItemBulkUpload />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '910',
    }, {
        path: '/company/items/createNew',
        element: <CreateNewDataBaseItem />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '852',
    }, {
        path: '/company/settings/vendor-items/createNew',
        element: <CreateNewDataBaseItem />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '852',
    }
    ,
    {
        path: '/company/items/detail/:id',
        element: <DataBaseItemDetailView />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '850',
    }
    ,
    {
        path: '/company/settings/vendor-items/detail/:id',
        element: <DataBaseItemDetailView />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '850',
    }
    //Purchased Items
    ,
    {
        path: '/company/purchased-items',
        element: <PurchaseListView />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/purchased-items/createNew',
        element: <CreateNewPurchase />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/purchased-items/alpha-water-import',
        element: <AlphaWaterReceiptImport />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/purchased-items/heritage-import',
        element: <HeritageReceiptImport />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/shopping-purchase-reconciliation',
        element: <ShoppingPurchaseReconciliation />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/purchased-items/detail/:purchaseId',
        element: <PurchaseDetailView />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/purchasedItems',
        element: <PurchaseListView />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/purchasedItems/createNew',
        element: <CreateNewPurchase />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/purchasedItems/alpha-water-import',
        element: <AlphaWaterReceiptImport />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/purchasedItems/heritage-import',
        element: <HeritageReceiptImport />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/purchasedItems/detail/:purchaseId',
        element: <PurchaseDetailView />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/receipts',
        element: <ReceiptListView />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/receipts/review/:draftId?',
        element: <EmailReceiptReview />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/receipts/review/ignored',
        element: <EmailReceiptReview ignored />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/receipts/review/technician-aliases',
        element: <ReceiptTechnicianAliases />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/receipts/detail/:receiptId',
        element: <ReceiptDetailView />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,


    {
        path: '/company/shopping-list',
        element: <ShoppingListView />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/shopping-list/create',
        element: <CreateNewShoppingList />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/shopping-list/create/:customerId',
        element: <CreateNewShoppingList />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/shopping-list/create/:customerId/:dbItemId',
        element: <CreateNewShoppingList />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/shopping-list/detail/:shoppingItemId',
        element: <ShoppingListDetailView />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/part-approvals/history',
        element: <PartApprovalHistory />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/part-approvals',
        element: <PartApprovals />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/vendors',
        element: <Vendors />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/vendors/create-new',
        element: <CreateNewVendor />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/vendors/detail/:vendorId',
        element: <CreateNewVendor />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/routing',
        element: <RouteDashboard />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/StripeProfile',
        element: <Home />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/Company/EmailConfiguration',
        element: <EmailConfiguration />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/Company/CompanyInfo',
        element: <CompanyInfo />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/readingsAndDosages',
        element: <ReadingsAndDosages />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: STOP_DATA_PATH,
        element: <StopData />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '840',
    }
    ,
    {
        path: STOP_DATA_CLEANUP_PATH,
        element: <StopDataCleanup />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '840',
    }
    // ,
    // {
    //     path:'/company/readings/:templateId',
    //     element: <ReadingsAndDosages/>,
    //     ability :['Admin','Seller'],
    //     role:'Company'
    // }
    // ,
    // {
    //     path:'/company/dosages/:templateId',
    //     element: <ReadingsAndDosages/>,
    //     ability :['Admin','Seller'],
    //     role:'Company'
    // }
    ,
    {
        path: '/company/contracts',
        element: <Contracts />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/contract/detail/:contractId',
        element: <ContractDetailView />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/contract/createNew/:customerId',
        element: <CreateNew />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    //Recurring Contracts
    {
        path: '/company/recurring-contracts',
        element: <RecurringContracts />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/recurring-contracts/detail/:contractId',
        element: <RecurringContractDetailView />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/recurring-contracts/createNew/:customerId',
        element: <CreateNewRecurringContract />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/Company/SubscriptionManagement',
        element: <StripeSubscriptions />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/settings/subscriptions',
        element: <Subscriptions />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/settings/terms-templates',
        element: <TermsTemplates />,
        role: 'company',
        name: 'Service Agreement Templates'
    },
    {
        path: '/company/settings/terms-templates/:templateId',
        element: <TermsTemplateDetail />,
        role: 'company',
        name: 'Service Agreement Templates'
    },
    {
        path: '/company/settings/job-templates',
        element: <JobTemplates />,
        role: 'company',
        name: 'Job Templates'
    },
    {
        path: '/company/settings/job-templates/detail/:templateId',
        element: <JobTemplates />,
        role: 'company',
        name: 'Job Template Detail'
    },

    {
        path: '/success',
        element: <Success />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/cancel',
        element: <Cancel />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/Company/ManageSubscriptions/Detail/:subscriptionId',
        element: <SubscriptionDetailView />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/Company/ManageSubscriptions/Update/:subscriptionId',
        element: <UpdateSubscription />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/Company/ManageSubscriptions/Picker',
        element: <SubscriptionPicker />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/settings/subscriptions/picker',
        element: <SubscriptionPicker />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,

    {
        path: '/Company/ManageSubscriptions/Cancel/:subscriptionId',
        element: <SubscriptionCancellationDetails />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }, {
        path: '/company/messages',
        element: <Chat />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        featureFlagId: 'feature_flag_001',
    }, {
        path: '/company/messages/:clientId',
        element: <ChatInitiation />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        featureFlagId: 'feature_flag_001',
    }, {
        path: '/company/public-profile',
        element: <PublicPage />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        featureFlagId: 'feature_flag_007',
    }, {
        // List Pages
        path: '/company/stripe-subscriptions/products',
        element: <Products />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }, {
        // Detail Pages
        path: '/company/customers/details/:customerId',
        element: <CustomerDetails />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }, {
        path: '/company/customers/details/:customerId/:tab',
        element: <CustomerDetails />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }, {
        path: '/company/customers/duplicate/:customerId',
        element: <DuplicateCustomer />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }, {
        path: '/company/stripe-subscriptions/products/addNew',
        element: <CreateNewProduct />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/stripe-subscriptions/products/edit/:productId',
        element: <EditProduct />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/alerts',
        element: <Alerts />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        featureFlagId: 'feature_flag_011',
    }
    ,
    {
        path: '/company/todo-list',
        element: <TodoList />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        featureFlagId: 'feature_flag_010',
    }
    ,
    {
        path: '/company/todo-history',
        element: <TodoHistory />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        featureFlagId: 'feature_flag_010',
    }
    ,
    {
        path: '/company/todos',
        element: <Navigate to="/company/todo-list" replace />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        featureFlagId: 'feature_flag_010',
    }
    ,
    {
        path: '/company/route-management',
        element: <RouteManagement />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/route-dashboard',
        element: <RouteDashboard />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/route-day-management',
        element: <DailyRouteBoard />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/route-builder',
        element: <RouteBuilder />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/recurringServiceStop',
        element: <RecurringServiceStopList />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }, {
        path: '/company/recurringServiceStop/active-customers-without-recurring-service-stops',
        element: <ActiveCustomersWithoutCoverage mode="recurringServiceStops" />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }, {
        path: '/company/recurring-service-stops/create',
        element: <CreateNewRecurringServiceStops />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }, {
        path: '/company/recurring-service-stops/create/:customerId',
        element: <CreateNewRecurringServiceStops />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }, {
        path: '/company/recurringServiceStop/details/:recurringServiceStopId',
        element: <RecurringServiceStopDetails />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/Company/Roles',
        element: <Roles />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/Company/Roles/:roleId',
        element: <RoleDetails />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/companyUsers',
        element: <CompanyUsers />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/CompanyUsers',
        element: <CompanyUsers />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/companyUsers/onboarding-matrix',
        element: <CompanyUserOnboardingMatrix />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '260'
    }
    ,
    {
        path: '/company/companyUsers/:companyUserId',
        element: <CompanyUserDetails />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/companyUsers/:companyUserId/:tab',
        element: <CompanyUserDetails />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/companyUsers/detail/:companyUserId',
        element: <CompanyUserDetails />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/companyUsers/detail/:companyUserId/:tab',
        element: <CompanyUserDetails />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/companyUsers/createNew',
        element: <CreateNewCompanyUser />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/workLogs',
        element: <WorkLogs />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/workLogs/:workLogId',
        element: <WorkLogDetails />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/pipeline',
        element: <CustomerMigrationTracker />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '630',
    }
    ,
    {
        path: '/company/migration',
        element: <CustomerMigrationTracker />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '630',
    }
    ,
    {
        path: '/company/migration/customer-export-import',
        element: <CustomerExportImport />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '910',
        featureFlagId: 'feature_flag_008',
    }
    ,
    {
        path: '/company/migration/equipment-import',
        element: <EquipmentImport />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '910',
        featureFlagId: 'feature_flag_008',
    }
    ,
    {
        path: '/company/migration/skimmer-previous-dosages-upload',
        element: <SkimmerPreviousDosagesUpload />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '910',
        featureFlagId: 'feature_flag_009',
    }
    ,
    {
        path: '/company/migration/performance-history-import',
        element: <PerformanceHistoryImport />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '910',
        featureFlagId: PERFORMANCE_HISTORY_UPLOAD_FEATURE_FLAG_ID,
    }
    ,
    {
        path: '/company/migration/customer-export',
        element: <CompanyDataExport exportType="customer-export" />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '910',
        featureFlagId: 'feature_flag_008',
    }
    ,
    {
        path: '/company/migration/service-location-export',
        element: <CompanyDataExport exportType="service-location-export" />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '910',
        featureFlagId: 'feature_flag_008',
    }
    ,
    {
        path: '/company/migration/equipment-export',
        element: <CompanyDataExport exportType="equipment-export" />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '910',
        featureFlagId: 'feature_flag_008',
    }
    ,
    {
        path: '/company/migration/service-history-export',
        element: <CompanyDataExport exportType="service-history-export" />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '910',
        featureFlagId: 'feature_flag_008',
    }
    ,
    {
        path: '/company/migration/performance-history-export',
        element: <CompanyDataExport exportType="performance-history-export" />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '910',
        featureFlagId: 'feature_flag_008',
    }
    ,
    {
        path: '/company/payroll',
        element: <Payroll />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '420',
        featureFlagId: 'feature_flag_006',
    }
    ,
    {
        path: '/company/payroll/setup',
        element: <Navigate to="/company/settings/payroll-setup" replace />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '420',
        featureFlagId: 'feature_flag_006',
    }
    ,
    {
        path: '/company/customers/createNew',
        element: <CreateNewCustomer />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/customers/bulk-upload',
        element: <BulkCustomerUpload />,
        ability: ['Admin', 'Seller'],
        role: 'Company',
        permissionId: '910',
    }
    ,
    {
        path: '/company/serviceLocations/createNew',
        element: <CreateNewServiceLocation />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/serviceLocations/createNew/:customerId',
        element: <CreateNewServiceLocation />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/bodiesOfWater/createNew',
        element: <CreateBodyOfWater />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/bodiesOfWater/createNew/:customerId',
        element: <CreateBodyOfWater />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/bodiesOfWater/createNew/:customerId/:serviceLocationId',
        element: <CreateBodyOfWater />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/taskGroups',
        element: <TaskGroups />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/taskGroups/createNew',
        element: <CreateNewTaskGroup />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/taskGroups/details/:taskGroupId',
        element: <TaskGroupDetails />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/reports/custom',
        element: <CustomReports />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/reports',
        element: <ReportsPage />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/chemicalHistory/:customerId/:serviceLocationId/:bodyOfWaterId',
        element: <ChemicalHistory />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,

    {
        path: '/company/serviceHistory/:customerId/:serviceLocationId/:bodyOfWaterId',
        element: <ServiceHistory />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/associatedBusiness',
        element: <AssociatedBusinessList />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }
    ,
    {
        path: '/company/associatedBusiness/search',
        element: <SearchForAssociatedBusiness />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }, {
        path: '/company/associatedBusiness/detail/:companyId',
        element: <AssociatedBusinessPage />,
        ability: ['Admin', 'Seller'],
        role: 'Company'
    }, {
        path: '/company/leads',
        element: <Leads />,
        role: 'Company',
        featureFlagId: 'feature_flag_007',
    }, {
        path: '/company/leads/settings',
        element: <LeadSettings />,
        role: 'Company',
        permissionId: '900',
    }, {
        path: '/company/leads/new',
        element: <AddLead />,
        role: 'Company',
    }, {
        path: '/company/leads/:leadId',
        element: <LeadDetail />,
        role: 'Company',
    }, {
        path: '/company/leads/:leadId/edit',
        element: <AddLead />,
        role: 'Company',
    }, {
        path: '/company/customers/create-from-lead/:leadId',
        element: <CreateCustomerFromLead />,
        role: 'Company',
    }, {
        path: '/company/initial-estimates',
        element: <InitialEstimates />,
        role: 'Company',
        permissionId: ESTIMATES_PERMISSION_ID,
        featureFlagId: 'feature_flag_007',
    }, {
        path: '/company/estimates',
        element: <Estimates />,
        role: 'Company',
        featureFlagId: 'feature_flag_007',
    }, {
        path: '/company/estimates/create/:leadId',
        element: <CreateEstimate />,
        role: 'Company',
        featureFlagId: 'feature_flag_007',
    }, {
        path: '/company/estimates/schedule/:leadId',
        element: <ScheduleEstimate />,
        role: 'Company',
        featureFlagId: 'feature_flag_007',
    }, {
        path: '/company/estimates/:agreementId',
        element: <SalesAgreementDetail detailMode="estimate" />,
        role: 'Company',
        featureFlagId: 'feature_flag_007',
    }, {
        path: '/company/sales',
        element: <Sales />,
        role: 'Company',
        featureFlagId: 'feature_flag_004',
    }, {
        path: '/company/developer/*',
        element: <DeveloperWorkspace />,
        role: 'Company',
        permissionId: MANAGE_API_INTEGRATIONS_PERMISSION_ID,
        featureFlagId: DEVELOPER_MODE_FEATURE_FLAG_ID,
    }, {
        path: '/company/accounting',
        element: <CompanyAccountingWorkspace />,
        role: 'Company',
        permissionId: '400',
        featureFlagId: 'feature_flag_004',
        featureFlagIds: [ACCOUNTING_MODE_FEATURE_FLAG_ID],
    }, {
        path: '/company/accounting/quickbooks',
        element: <QuickBooksSandboxPreview />,
        role: 'Company',
        permissionId: '404',
        featureFlagId: QUICKBOOKS_SANDBOX_FEATURE_FLAG_ID,
    }, {
        path: '/company/sales/pnl-viewer',
        element: <PnlViewer />,
        role: 'Company',
        permissionId: '420',
        featureFlagId: 'feature_flag_004',
        featureFlagIds: [PNL_VIEWER_FEATURE_FLAG_ID],
    }, {
        path: '/company/sales/catalog-items',
        element: <SalesCatalogItems />,
        role: 'Company',
        featureFlagId: 'feature_flag_004',
    }, {
        path: '/company/sales/catalog-items/:catalogItemId',
        element: <SalesCatalogItems />,
        role: 'Company',
        featureFlagId: 'feature_flag_004',
    }, {
        path: '/company/sales/billing-review',
        element: <MonthlyBillingReview />,
        role: 'Company',
        permissionId: '404',
        featureFlagId: 'feature_flag_004',
    }, {
        path: '/company/sales/chemical-billing',
        element: <MonthlyBillingReview chemicalOnly />,
        role: 'Company',
        permissionId: '404',
        featureFlagId: 'feature_flag_004',
    }, {
        path: '/company/sales/invoices',
        element: <SalesFinanceBoard key="invoices" defaultView="invoices" />,
        role: 'Company',
        featureFlagId: 'feature_flag_004',
    }, {
        path: '/company/sales/invoices/new',
        element: <CreateSalesInvoice />,
        role: 'Company',
        featureFlagId: 'feature_flag_004',
    }, {
        path: '/company/sales/invoices/:invoiceId',
        element: <SalesInvoiceDetail />,
        role: 'Company',
        featureFlagId: 'feature_flag_004',
    }, {
        path: '/company/sales/payments',
        element: <SalesFinanceBoard key="payments" defaultView="payments" />,
        role: 'Company',
        featureFlagId: 'feature_flag_004',
    }, {
        path: '/company/sales/failed-payments',
        element: <FailedPayments />,
        role: 'Company',
        permissionId: '404',
        featureFlagId: 'feature_flag_004',
    }, {
        path: '/company/sales/failed-payments/:invoiceId',
        element: <FailedPayments />,
        role: 'Company',
        permissionId: '404',
        featureFlagId: 'feature_flag_004',
    }, {
        path: '/company/sales/subscriptions',
        element: <SalesFinanceBoard key="subscriptions" defaultView="subscriptions" />,
        role: 'Company',
        featureFlagId: 'feature_flag_004',
    }, {
        path: '/company/sales/subscriptions/:billingSubscriptionId',
        element: <SalesBillingSubscriptionDetail />,
        role: 'Company',
        featureFlagId: 'feature_flag_004',
    }, {
        path: '/company/sales/agreements',
        element: <SalesAgreements />,
        role: 'Company',
        permissionIds: ['404', SERVICE_AGREEMENTS_PERMISSION_ID],
        featureFlagId: 'feature_flag_004',
    }, {
        path: '/company/sales/agreements/needs-routing',
        element: <SalesAgreements routingQueueOnly />,
        role: 'Company',
        permissionIds: ['404', SERVICE_AGREEMENTS_PERMISSION_ID],
        featureFlagId: 'feature_flag_004',
    }, {
        path: '/company/sales/agreements/active-customers-without-service-agreements',
        element: <ActiveCustomersWithoutCoverage mode="serviceAgreements" />,
        role: 'Company',
        permissionIds: ['404', SERVICE_AGREEMENTS_PERMISSION_ID],
        featureFlagId: 'feature_flag_004',
    }, {
        path: '/company/sales/agreements/new',
        element: <CreateSalesAgreement />,
        role: 'Company',
        permissionIds: ['404', CREATE_SERVICE_AGREEMENTS_PERMISSION_ID, FIELD_SERVICE_AGREEMENT_WORKFLOW_PERMISSION_ID],
        featureFlagId: 'feature_flag_004',
    }, {
        path: '/company/sales/agreements/:agreementId',
        element: <SalesAgreementDetail />,
        role: 'Company',
        permissionIds: ['404', SERVICE_AGREEMENTS_PERMISSION_ID, FIELD_SERVICE_AGREEMENT_WORKFLOW_PERMISSION_ID],
        featureFlagId: 'feature_flag_004',
    }, {
        path: '/company/reviews/:companyId',
        element: <Reviews />,
        role: 'Company',
        permissionId: '810',
    }, {
        path: '/company/reviews/detail/:reviewId',
        element: <Reviews />,
        role: 'Company',
        permissionId: '810',
    },
    {
        path: '/company/invites/pending',
        element: <PendingInvites />,
        role: 'company',
        name: 'Pending Invites'
    },
    {
        path: '/company/invites/rejected',
        element: <RejectedInvites />,
        role: 'company',
        name: 'Rejected Invites'
    },
    {
        path: '/company/invites/accepted',
        element: <AcceptedInvites />,
        role: 'company',
        name: 'Accepted Invites'
    },
]
