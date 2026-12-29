export const DASHBOARD_PERMISSION_ID = "2";
export const MANAGER_DASHBOARD_PERMISSION_ID = "934";
export const TECHNICIAN_ROUTES_AND_DASHBOARD_CATEGORY = "Technician Routes & Dashboard";
export const PART_APPROVALS_PERMISSION_ID = "108";
export const MESSAGES_PERMISSION_ID = "302";
export const TODO_LIST_PERMISSION_ID = "312";
export const PUBLIC_PAGE_PERMISSION_ID = "640";
export const COMPANY_WIDE_MESSAGES_PERMISSION_ID = "300";
export const MANAGE_TODO_BOARDS_PERMISSION_ID = "310";
export const FINISHED_JOBS_PERMISSION_ID = "410";
export const ESTIMATES_PERMISSION_ID = "620";
export const MANAGE_CUSTOMER_BILLING_PERMISSION_ID = "404";
export const OFFERED_WORK_PERMISSION_ID = "320";
export const CREATE_OFFERED_WORK_PERMISSION_ID = "322";
export const UPDATE_OFFERED_WORK_PERMISSION_ID = "324";
export const SPLIT_OFFERED_WORK_PERMISSION_ID = "326";
export const INCENTIVIZE_OFFERED_WORK_PERMISSION_ID = "328";
export const APPROVE_OFFERED_WORK_PERMISSION_ID = "330";
export const VIEW_ALL_OFFERED_WORK_PERMISSION_ID = "332";
export const ACCEPT_OFFERED_WORK_PERMISSION_ID = "334";
export const JOBS_PERMISSION_ID = "20";
export const CREATE_JOBS_PERMISSION_ID = "22";
export const MANAGE_JOB_TEMPLATES_PERMISSION_ID = "920";
export const MANAGE_API_INTEGRATIONS_PERMISSION_ID = "930";
export const SCHEDULE_TEMPLATE_WORK_ORDERS_PERMISSION_ID = "23";
export const UPDATE_JOBS_PERMISSION_ID = "24";
export const EDIT_TEMPLATE_WORK_ORDERS_PERMISSION_ID = "28";
export const CREATE_TEMPLATE_WORK_ORDERS_FOR_OTHERS_PERMISSION_ID = "29";
export const CREATE_CUSTOM_WORK_ORDERS_FOR_SELF_PERMISSION_ID = "27";
export const CREATE_CUSTOM_WORK_ORDERS_FOR_OTHERS_PERMISSION_ID = "31";
export const FIELD_JOB_ESTIMATE_PLAN_PERMISSION_ID = "72";
export const FIELD_JOB_ESTIMATE_SEND_PERMISSION_ID = "74";
export const SERVICE_AGREEMENTS_PERMISSION_ID = "430";
export const CREATE_SERVICE_AGREEMENTS_PERMISSION_ID = "432";
export const UPDATE_SERVICE_AGREEMENTS_PERMISSION_ID = "434";
export const DELETE_SERVICE_AGREEMENTS_PERMISSION_ID = "436";
export const SEND_SERVICE_AGREEMENTS_PERMISSION_ID = "438";
export const FIELD_INITIAL_SURVEY_PRICE_PERMISSION_ID = "627";
export const FIELD_SERVICE_AGREEMENT_WORKFLOW_PERMISSION_ID = "628";
export const LEGACY_WORKSPACE_PERMISSION_IDS = [DASHBOARD_PERMISSION_ID, MESSAGES_PERMISSION_ID, TODO_LIST_PERMISSION_ID, PUBLIC_PAGE_PERMISSION_ID];
export const BASIC_WORK_ORDER_PERMISSION_IDS = [
  SCHEDULE_TEMPLATE_WORK_ORDERS_PERMISSION_ID,
  CREATE_TEMPLATE_WORK_ORDERS_FOR_OTHERS_PERMISSION_ID,
  CREATE_CUSTOM_WORK_ORDERS_FOR_SELF_PERMISSION_ID,
  CREATE_CUSTOM_WORK_ORDERS_FOR_OTHERS_PERMISSION_ID,
];

const webImplementedPermissionIds = new Set([
  ...LEGACY_WORKSPACE_PERMISSION_IDS, MANAGER_DASHBOARD_PERMISSION_ID, PART_APPROVALS_PERMISSION_ID,
  "100", "102", "104", "106", "268", "274", "408", MANAGE_JOB_TEMPLATES_PERMISSION_ID,
  MANAGE_CUSTOMER_BILLING_PERMISSION_ID,
  "0", "10", "12", "14", "16", JOBS_PERMISSION_ID, CREATE_JOBS_PERMISSION_ID, SCHEDULE_TEMPLATE_WORK_ORDERS_PERMISSION_ID, UPDATE_JOBS_PERMISSION_ID, "26", CREATE_CUSTOM_WORK_ORDERS_FOR_SELF_PERMISSION_ID, EDIT_TEMPLATE_WORK_ORDERS_PERMISSION_ID, CREATE_TEMPLATE_WORK_ORDERS_FOR_OTHERS_PERMISSION_ID, "30", CREATE_CUSTOM_WORK_ORDERS_FOR_OTHERS_PERMISSION_ID, "32", "34", "36",
  "40", "42", "44", "50", "52", "54", "60", "62", "64", "66", FIELD_JOB_ESTIMATE_PLAN_PERMISSION_ID, FIELD_JOB_ESTIMATE_SEND_PERMISSION_ID,
  "210", "230", "232", "234", "236", "240", "242", "244", "246", "260", "262", "264", "280", "290", "292", "294", "296", COMPANY_WIDE_MESSAGES_PERMISSION_ID, MANAGE_TODO_BOARDS_PERMISSION_ID, OFFERED_WORK_PERMISSION_ID, CREATE_OFFERED_WORK_PERMISSION_ID, UPDATE_OFFERED_WORK_PERMISSION_ID, SPLIT_OFFERED_WORK_PERMISSION_ID, INCENTIVIZE_OFFERED_WORK_PERMISSION_ID, APPROVE_OFFERED_WORK_PERMISSION_ID, VIEW_ALL_OFFERED_WORK_PERMISSION_ID, ACCEPT_OFFERED_WORK_PERMISSION_ID, "400", FINISHED_JOBS_PERMISSION_ID, "420", "424",
  SERVICE_AGREEMENTS_PERMISSION_ID, CREATE_SERVICE_AGREEMENTS_PERMISSION_ID, UPDATE_SERVICE_AGREEMENTS_PERMISSION_ID, DELETE_SERVICE_AGREEMENTS_PERMISSION_ID, SEND_SERVICE_AGREEMENTS_PERMISSION_ID,
  "600", "610", "612", "614", "620", "622", FIELD_INITIAL_SURVEY_PRICE_PERMISSION_ID, FIELD_SERVICE_AGREEMENT_WORKFLOW_PERMISSION_ID, "630", "632", "634", "800", "810", "820", "822", "824", "826", "830",
  "840", "850", "852", "854", "856", "860", "864", "870", "880", "882", "884", "886", "890", "900", "910", MANAGE_API_INTEGRATIONS_PERMISSION_ID
]);

const permissionCatalog = [
  {"id": "100", "name": "Purchases and Receipts", "description": "View purchasing requests, purchases, and receipts.", "category": "Finance", "ios": true, "web": true},
  {"id": "102", "name": "Create Purchases", "description": "Create shopping requests, purchases, and receipts.", "category": "Finance", "ios": true, "web": true},
  {"id": "104", "name": "Update Purchases", "description": "Update purchase records and reconcile receipts.", "category": "Finance", "ios": true, "web": true},
  {"id": "106", "name": "Delete Purchases", "description": "Remove editable purchase records.", "category": "Finance", "ios": true, "web": true},
  {"id": "268", "name": "Private Personnel Files", "description": "View private personnel documents.", "category": "Management", "ios": true, "web": true},
  {"id": "274", "name": "Manage Performance Reviews", "description": "Create and update performance reviews and personnel attachments.", "category": "Management", "ios": true, "web": true},
  {"id": "408", "name": "Manage Connected Account", "description": "Manage company Stripe connection and payout configuration.", "category": "Finance", "ios": true, "web": true},
  {"id": MANAGE_JOB_TEMPLATES_PERMISSION_ID, "name": "Manage Job Templates", "description": "Manage job templates, availability, and template pay setup.", "category": "Office Operations", "ios": true, "web": true},
  { id: "0", name: "Operations Dashboard", description: "Open the Operations Dashboard.", category: "Office Operations", ios: true, web: false },
  { id: DASHBOARD_PERMISSION_ID, name: "Personal Dashboard", description: "Available to every active company member.", category: "Dashboard", ios: true, web: true, membershipAccess: true },
  { id: MANAGER_DASHBOARD_PERMISSION_ID, name: "Manager Dashboard", description: "Open the Manager dashboard within the allowed company or regional scope.", category: "Dashboard", ios: true, web: true },
  { id: PART_APPROVALS_PERMISSION_ID, name: "View Part Approvals", description: "Open Part Approvals and its history.", category: "Office Operations", ios: false, web: true },
  { id: "10", name: "Customer", description: "", category: "Office Operations", ios: true, web: false },
  { id: "12", name: "Create Customer", description: "", category: "Office Operations", ios: false, web: false },
  { id: "14", name: "Update Customer", description: "", category: "Office Operations", ios: false, web: false },
  { id: "16", name: "Delete Customer", description: "", category: "Office Operations", ios: false, web: false },
  { id: JOBS_PERMISSION_ID, name: "Jobs", description: "", category: "Office Operations", ios: true, web: false },
  { id: CREATE_JOBS_PERMISSION_ID, name: "Create Jobs", description: "Can use the full job creation workflow, including billing, labor, materials, and admin assignment fields.", category: "Office Operations", ios: false, web: false },
  { id: SCHEDULE_TEMPLATE_WORK_ORDERS_PERMISSION_ID, name: "Schedule Template Jobs For Self", description: "Can create and schedule available job templates for themselves from Create and Schedule Job.", category: "Field Routes", ios: true, web: true },
  { id: UPDATE_JOBS_PERMISSION_ID, name: "Update Jobs", description: "", category: "Office Operations", ios: false, web: false },
  { id: "26", name: "Delete Jobs", description: "", category: "Office Operations", ios: false, web: false },
  { id: CREATE_CUSTOM_WORK_ORDERS_FOR_SELF_PERMISSION_ID, name: "Create Custom Jobs For Self", description: "Can create and schedule a custom job assigned to themselves.", category: "Field Routes", ios: true, web: true },
  { id: EDIT_TEMPLATE_WORK_ORDERS_PERMISSION_ID, name: "Edit Template Jobs", description: "Can make basic scope and schedule edits to jobs that were created from templates.", category: "Office Operations", ios: false, web: false },
  { id: CREATE_TEMPLATE_WORK_ORDERS_FOR_OTHERS_PERMISSION_ID, name: "Create Template Jobs For Others", description: "Can create and schedule available template jobs for another company user.", category: "Office Operations", ios: true, web: true },
  { id: "30", name: "Repair Requests", description: "", category: "Office Operations", ios: true, web: false },
  { id: CREATE_CUSTOM_WORK_ORDERS_FOR_OTHERS_PERMISSION_ID, name: "Create Custom Jobs For Others", description: "Can create and schedule a custom job assigned to another company user.", category: "Office Operations", ios: true, web: true },
  { id: "32", name: "Create Repair Requests", description: "", category: "Office Operations", ios: false, web: false },
  { id: "34", name: "Update Repair Requests", description: "", category: "Office Operations", ios: false, web: false },
  { id: "36", name: "Delete Repair Requests", description: "", category: "Office Operations", ios: false, web: false },
  { id: "40", name: "Service Location", description: "", category: "Office Operations", ios: false, web: false },
  { id: "42", name: "Create Service Location", description: "", category: "Office Operations", ios: false, web: false },
  { id: "44", name: "Update Service Location", description: "", category: "Office Operations", ios: false, web: false },
  { id: "46", name: "Delete Service Location", description: "", category: "Office Operations", ios: false, web: false },
  { id: "50", name: "Bodies of Water", description: "", category: "Office Operations", ios: false, web: false },
  { id: "52", name: "Create Bodies of Water", description: "", category: "Office Operations", ios: false, web: false },
  { id: "54", name: "Update Bodies of Water", description: "", category: "Office Operations", ios: false, web: false },
  { id: "56", name: "Delete Bodies of Water", description: "", category: "Office Operations", ios: false, web: false },
  { id: "60", name: "Equipment", description: "", category: "Office Operations", ios: true, web: false },
  { id: "62", name: "Create Equipment", description: "", category: "Office Operations", ios: true, web: false },
  { id: "64", name: "Update Equipment", description: "", category: "Office Operations", ios: true, web: false },
  { id: "66", name: "Delete Equipment", description: "", category: "Office Operations", ios: true, web: false },
  { id: FIELD_JOB_ESTIMATE_PLAN_PERMISSION_ID, name: "Build Field Job Estimate Plans", description: "Can save technician-built job estimate plans from a job estimate service stop without full job update access.", category: "Field Routes", ios: true, web: true },
  { id: FIELD_JOB_ESTIMATE_SEND_PERMISSION_ID, name: "Send Field Job Estimates", description: "Can send a job estimate from field workflows after the plan is ready.", category: "Field Routes", ios: true, web: true },
  { id: "200", name: "Management", description: "", category: "Office Operations", ios: false, web: false },
  { id: "210", name: "Route Over View", description: "", category: "Office Operations", ios: true, web: false },
  { id: "220", name: "Live Route Access", description: "", category: "Office Operations", ios: true, web: false },
  { id: "230", name: "Routes", description: "", category: "Office Operations", ios: false, web: false },
  { id: "232", name: "Create Routes", description: "", category: "Office Operations", ios: false, web: false },
  { id: "234", name: "Update Routes", description: "Change route plans and move assigned visits.", category: "Office Operations", ios: false, web: false },
  { id: "236", name: "Delete Routes", description: "", category: "Office Operations", ios: false, web: false },
  { id: "240", name: "ServiceStops", description: "View service stops company-wide. Technicians can already view and finish their assigned stops.", category: "Office Operations", ios: true, web: false },
  { id: "242", name: "Create ServiceStops", description: "", category: "Office Operations", ios: false, web: false },
  { id: "244", name: "Update ServiceStops", description: "Edit company visits and reassign work when scheduling rules allow.", category: "Office Operations", ios: false, web: false },
  { id: "246", name: "Delete ServiceStops", description: "", category: "Office Operations", ios: false, web: false },
  { id: "248", name: "Train on Own Route", description: "Share selected stops and review trainee submissions on your own active route.", category: "Field Routes", ios: true, web: true },
  { id: "249", name: "Ride Along and Audit", description: "Join an authorized active route, assist, and record property audits and coaching.", category: "Field Routes", ios: true, web: true },
  { id: "250", name: "ServiceStops For Others", description: "", category: "Office Operations", ios: false, web: false },
  { id: "252", name: "Create ServiceStops For Others", description: "", category: "Office Operations", ios: false, web: false },
  { id: "254", name: "Update ServiceStops For Others", description: "", category: "Office Operations", ios: false, web: false },
  { id: "256", name: "Delete ServiceStops For Others", description: "", category: "Office Operations", ios: false, web: false },
  { id: "260", name: "CompanyUsers", description: "", category: "Management", ios: true, web: false },
  { id: "262", name: "Create CompanyUsers", description: "", category: "Management", ios: false, web: false },
  { id: "264", name: "Update CompanyUsers", description: "", category: "Management", ios: false, web: false },
  { id: "266", name: "Delete CompanyUsers", description: "", category: "Management", ios: false, web: false },
  { id: "280", name: "WorkLogs", description: "", category: "Management", ios: false, web: false },
  { id: "282", name: "Create WorkLogs", description: "", category: "Management", ios: false, web: false },
  { id: "284", name: "Update WorkLogs", description: "", category: "Management", ios: false, web: false },
  { id: "286", name: "Delete WorkLogs", description: "", category: "Management", ios: false, web: false },
  { id: "290", name: "Fleet", description: "", category: "Management", ios: true, web: false },
  { id: "292", name: "Create Fleet", description: "", category: "Management", ios: false, web: false },
  { id: "294", name: "Update Fleet", description: "", category: "Management", ios: false, web: false },
  { id: "296", name: "Delete Fleet", description: "", category: "Management", ios: false, web: false },
  { id: MESSAGES_PERMISSION_ID, name: "View Messages", description: "Open company conversations you participate in.", category: "Management", ios: true, web: true },
  { id: TODO_LIST_PERMISSION_ID, name: "View To Do List", description: "Open your assigned tasks and shared to do boards.", category: "Management", ios: true, web: true },
  { id: COMPANY_WIDE_MESSAGES_PERMISSION_ID, name: "Company Inbox", description: "Read and reply as the company in company-visible conversations, including threads you did not join.", category: "Management", ios: true, web: true },
  { id: MANAGE_TODO_BOARDS_PERMISSION_ID, name: "Manage To Do Boards", description: "Can manage membership and settings for to do boards they belong to.", category: "Management", ios: false, web: true },
  { id: OFFERED_WORK_PERMISSION_ID, name: "Offered Work", description: "Can open the offered work board.", category: "Field Routes", ios: false, web: false },
  { id: CREATE_OFFERED_WORK_PERMISSION_ID, name: "Create Offered Work", description: "Can offer their own routes, route stops, or one-off work to a board or direct technician.", category: "Field Routes", ios: false, web: false },
  { id: UPDATE_OFFERED_WORK_PERMISSION_ID, name: "Update Offered Work", description: "Can post work on behalf of another technician and manage work offer details.", category: "Office Operations", ios: false, web: false },
  { id: SPLIT_OFFERED_WORK_PERMISSION_ID, name: "Split Offered Work", description: "Can break route coverage into partial route or individual-stop offers.", category: "Field Routes", ios: false, web: false },
  { id: INCENTIVIZE_OFFERED_WORK_PERMISSION_ID, name: "Incentivize Offered Work", description: "Can add flat-rate or percentage incentives to work offers.", category: "Office Operations", ios: false, web: false },
  { id: APPROVE_OFFERED_WORK_PERMISSION_ID, name: "Approve Offered Work", description: "Can approve work offers or accepted coverage when company settings require approval.", category: "Office Operations", ios: false, web: false },
  { id: VIEW_ALL_OFFERED_WORK_PERMISSION_ID, name: "View All Offered Work", description: "Can view every direct offer, board post, route coverage offer, and incentive.", category: "Office Operations", ios: false, web: false },
  { id: ACCEPT_OFFERED_WORK_PERMISSION_ID, name: "Accept Offered Work", description: "Can claim eligible board posts and direct work offers.", category: "Field Routes", ios: false, web: false },
  { id: "400", name: "View Sales and Billing", description: "View the Finance Dashboard, invoices, payment history, billing subscriptions, service catalog, and accounting.", category: "Finance", ios: true, web: false },
  { id: MANAGE_CUSTOMER_BILLING_PERMISSION_ID, name: "Manage Customer Billing", description: "Includes Sales and Billing visibility. Create, send, and change invoices, record payments, and manage subscriptions, service agreements, and the service catalog.", category: "Finance", ios: true, web: true },
  { id: FINISHED_JOBS_PERMISSION_ID, name: "Finished Jobs", description: "View the finished jobs billing queue. Jobs access opens full job details.", category: "Finance", ios: true, web: false },
  { id: "412", name: "Create Finished Jobs", description: "", category: "Finance", ios: false, web: false },
  { id: "414", name: "Update Finished Jobs", description: "", category: "Finance", ios: false, web: false },
  { id: "416", name: "Delete Finished Jobs", description: "", category: "Finance", ios: false, web: false },
  { id: "420", name: "Payroll Information", description: "View Payroll, Payroll Setup, pay statements, technician pay line items, and PNL Viewer.", category: "Finance", ios: true, web: false },
  { id: "424", name: "Manage Payroll", description: "Includes Payroll and PNL Viewer access. Approve payroll, manage rates, and decide technician pay requests.", category: "Finance", ios: true, web: true },
  { id: SERVICE_AGREEMENTS_PERMISSION_ID, name: "Service Agreements", description: "Can view service agreements.", category: "Finance", ios: true, web: false },
  { id: CREATE_SERVICE_AGREEMENTS_PERMISSION_ID, name: "Create Service Agreements", description: "Can create service agreements.", category: "Finance", ios: false, web: false },
  { id: UPDATE_SERVICE_AGREEMENTS_PERMISSION_ID, name: "Update Service Agreements", description: "Can edit service agreements.", category: "Finance", ios: false, web: false },
  { id: DELETE_SERVICE_AGREEMENTS_PERMISSION_ID, name: "Delete Service Agreements", description: "Can delete service agreements.", category: "Finance", ios: false, web: false },
  { id: SEND_SERVICE_AGREEMENTS_PERMISSION_ID, name: "Send Service Agreements", description: "Can send service agreements to customers.", category: "Finance", ios: false, web: false },
  { id: "600", name: "View Vendors and Contracts", description: "Open vendor and legacy contract pages.", category: "Finance", ios: false, web: false },
  { id: "610", name: "Leads", description: "", category: "Marketing", ios: false, web: false },
  { id: "612", name: "Respond Leads", description: "", category: "Marketing", ios: false, web: false },
  { id: "614", name: "Update Leads", description: "", category: "Marketing", ios: false, web: false },
  { id: "616", name: "Delete Leads", description: "", category: "Marketing", ios: false, web: false },
  { id: ESTIMATES_PERMISSION_ID, name: "Estimates", description: "Open Estimates and Initial Estimates.", category: "Finance", ios: false, web: false },
  { id: "622", name: "Respond Estimates", description: "", category: "Finance", ios: false, web: false },
  { id: "624", name: "Update Estimates", description: "", category: "Finance", ios: false, web: false },
  { id: "626", name: "Delete Estimates", description: "", category: "Finance", ios: false, web: false },
  { id: FIELD_INITIAL_SURVEY_PRICE_PERMISSION_ID, name: "Recommend Initial Survey Price", description: "Can save a technician's recommended service agreement price from an initial survey service stop.", category: "Field Routes", ios: false, web: false },
  { id: FIELD_SERVICE_AGREEMENT_WORKFLOW_PERMISSION_ID, name: "Send Service Agreements From Field", description: "Can create and send a service agreement from an initial survey in the field.", category: "Field Routes", ios: true, web: false },
  { id: PUBLIC_PAGE_PERMISSION_ID, name: "View Public Page Settings", description: "Open the company public-page editor. Updating company information still requires an existing write grant.", category: "Marketing", ios: true, web: true },
  { id: "630", name: "Pipeline", description: "Can view the customer onboarding pipeline.", category: "Marketing", ios: false, web: false },
  { id: "632", name: "Create Pipeline", description: "Can sync leads and customers into the pipeline and add manual pipeline rows.", category: "Marketing", ios: false, web: false },
  { id: "634", name: "Update Pipeline", description: "Can update pipeline notes, manual signoffs, statuses, lead sources, and pipeline settings.", category: "Marketing", ios: false, web: false },
  { id: "800", name: "Settings", description: "", category: "Settings", ios: true, web: false },
  { id: "810", name: "Company Information", description: "", category: "Settings", ios: true, web: false },
  { id: "812", name: "Create Company Information", description: "", category: "Settings", ios: false, web: false },
  { id: "814", name: "Update Company Information", description: "", category: "Settings", ios: false, web: false },
  { id: "816", name: "Delete Company Information", description: "", category: "Settings", ios: false, web: false },
  { id: "820", name: "Task Groups", description: "", category: "Office Operations", ios: true, web: false },
  { id: "822", name: "Create Task Groups", description: "", category: "Office Operations", ios: false, web: false },
  { id: "824", name: "Update Task Groups", description: "", category: "Office Operations", ios: false, web: false },
  { id: "826", name: "Delete Task Groups", description: "", category: "Office Operations", ios: false, web: false },
  { id: "830", name: "Email Configuration", description: "", category: "Settings", ios: true, web: false },
  { id: "832", name: "Create Email Configuration", description: "", category: "Settings", ios: false, web: false },
  { id: "834", name: "Update Email Configuration", description: "", category: "Settings", ios: false, web: false },
  { id: "836", name: "Delete Email Configuration", description: "", category: "Settings", ios: false, web: false },
  { id: "840", name: "Readings and Dosages", description: "", category: "Office Operations", ios: true, web: false },
  { id: "842", name: "Create Readings and Dosages", description: "", category: "Office Operations", ios: false, web: false },
  { id: "844", name: "Update Readings and Dosages", description: "", category: "Office Operations", ios: false, web: false },
  { id: "846", name: "Delete Readings and Dosages", description: "", category: "Office Operations", ios: false, web: false },
  { id: "850", name: "Product Catalog and Vendor Items", description: "Open the Product Catalog and Vendor Items.", category: "Finance", ios: true, web: false },
  { id: "852", name: "Create Vendor Items", description: "", category: "Finance", ios: false, web: false },
  { id: "854", name: "Update Vendor Items", description: "", category: "Finance", ios: false, web: false },
  { id: "856", name: "Delete Vendor Items", description: "", category: "Finance", ios: false, web: false },
  { id: "860", name: "User Roles", description: "", category: "Settings", ios: true, web: false },
  { id: "862", name: "Create User Roles", description: "", category: "Settings", ios: false, web: false },
  { id: "864", name: "Update User Roles", description: "", category: "Settings", ios: false, web: false },
  { id: "866", name: "Delete User Roles", description: "", category: "Settings", ios: false, web: false },
  { id: "870", name: "Reports", description: "", category: "Management", ios: true, web: false },
  { id: "872", name: "Create Reports", description: "", category: "Management", ios: false, web: false },
  { id: "874", name: "Update Reports", description: "", category: "Management", ios: false, web: false },
  { id: "876", name: "Delete Reports", description: "", category: "Management", ios: false, web: false },
  { id: "880", name: "Terms Templates", description: "", category: "Settings", ios: true, web: false },
  { id: "882", name: "Create Terms Templates", description: "", category: "Settings", ios: false, web: false },
  { id: "884", name: "Update Terms Templates", description: "", category: "Settings", ios: false, web: false },
  { id: "886", name: "Delete Terms Templates", description: "", category: "Settings", ios: false, web: false },
  { id: "890", name: "Manage Subscriptions", description: "", category: "Settings", ios: true, web: false },
  { id: "892", name: "Create Manage Subscriptions", description: "", category: "Settings", ios: false, web: false },
  { id: "894", name: "Update Manage Subscriptions", description: "", category: "Settings", ios: false, web: false },
  { id: "896", name: "Delete Manage Subscriptions", description: "", category: "Settings", ios: false, web: false },
  { id: "900", name: "General Company Configuration", description: "Can manage general company setup and configuration tools.", category: "Office Operations", ios: false, web: false },
  { id: "910", name: "Data Uploads", description: "Can access company data import and upload tools.", category: "Settings", ios: false, web: false },
  { id: MANAGE_API_INTEGRATIONS_PERMISSION_ID, name: "Manage API Integrations", description: "Can open Developer Mode and manage keys that provide company-wide API access.", category: "Settings", ios: false, web: true }
];

export const companyPermissions = permissionCatalog.map(permission => ({
  ...permission,
  web: webImplementedPermissionIds.has(permission.id)
}));

export const companyPermissionIds = companyPermissions.map(permission => permission.id);

export const companyPermissionsByCategory = companyPermissions.reduce((acc, permission) => {
  if (!acc[permission.category]) acc[permission.category] = [];
  acc[permission.category].push(permission);
  return acc;
}, {});

const childPermissionPrefixes = ["Create", "Update", "Delete", "Respond", "Split", "Incentivize", "Approve", "View All", "Accept", "Schedule", "Edit", "Build", "Send", "Recommend"];

const normalizePermissionName = (value = "") =>
  value.toLowerCase().replace(/[^a-z0-9]/g, "");

const stripChildPermissionPrefix = (name = "") => {
  const prefix = childPermissionPrefixes.find((candidate) =>
    name.toLowerCase().startsWith(`${candidate.toLowerCase()} `)
  );

  return prefix ? name.slice(prefix.length).trim() : "";
};

const permissionById = companyPermissions.reduce((acc, permission) => {
  acc[permission.id] = permission;
  return acc;
}, {});

const explicitPermissionParentIds = {
  [FIELD_SERVICE_AGREEMENT_WORKFLOW_PERMISSION_ID]: SERVICE_AGREEMENTS_PERMISSION_ID,
  "852": "850",
  "854": "850",
  "856": "850",
};

const permissionByNormalizedName = companyPermissions.reduce((acc, permission) => {
  acc[normalizePermissionName(permission.name)] = permission;
  return acc;
}, {});

export const getPermissionParent = (permission) => {
  if (!permission) return null;

  const explicitParentId = explicitPermissionParentIds[permission.id];
  if (explicitParentId) return permissionById[explicitParentId] || null;

  const parentName = stripChildPermissionPrefix(permission.name);
  if (!parentName) return null;

  return permissionByNormalizedName[normalizePermissionName(parentName)] || null;
};

export const getPermissionChildren = (permission) => {
  if (!permission) return [];

  return companyPermissions.filter((candidate) => {
    const parent = getPermissionParent(candidate);
    return parent?.id === permission.id;
  });
};

export const getPermissionGroupIds = (permission) => {
  if (!permission) return [];

  const children = getPermissionChildren(permission);
  if (children.length > 0) {
    return [permission.id, ...children.map((child) => child.id)];
  }

  return [permission.id];
};

const orderPermissionIds = (ids) => {
  const selected = new Set(ids);
  const orderedIds = companyPermissions
    .filter((permission) => selected.has(permission.id))
    .map((permission) => permission.id);
  const unknownIds = [...selected].filter((id) => !permissionById[id]).sort();

  return [...orderedIds, ...unknownIds];
};

export const normalizePermissionSelection = (ids = []) =>
  orderPermissionIds(Array.isArray(ids) ? ids.map(String) : []);

export const getPermissionSelectionState = (permission, selectedIds = []) => {
  if (permission.membershipAccess) return "selected";
  const selected = new Set(selectedIds);
  const children = getPermissionChildren(permission);

  if (selected.has(permission.id)) return "selected";
  if (children.length === 0) return "empty";

  const childIds = children.map((child) => child.id);
  const selectedChildren = childIds.filter((id) => selected.has(id));

  if (selectedChildren.length > 0) return "partial";
  return "empty";
};

export const togglePermissionSelection = (permissionId, selectedIds = []) => {
  const permission = permissionById[permissionId];
  if (!permission || permission.membershipAccess) return selectedIds;

  const selected = new Set(selectedIds);
  if (selected.has(permission.id)) selected.delete(permission.id);
  else selected.add(permission.id);

  return orderPermissionIds(selected);
};

const permissionCategoryForEditor = (permission) =>
  ["Dashboard", "Field Routes"].includes(permission.category)
    ? TECHNICIAN_ROUTES_AND_DASHBOARD_CATEGORY
    : permission.category;

const editorCategories = companyPermissions.reduce((categories, permission) => {
  const category = permissionCategoryForEditor(permission);
  (categories[category] ??= []).push(permission);
  return categories;
}, {});
const primaryCategories = [TECHNICIAN_ROUTES_AND_DASHBOARD_CATEGORY, "Office Operations"];

export const companyPermissionCategoryGroups = [
  ...primaryCategories,
  ...Object.keys(editorCategories).filter(category => !primaryCategories.includes(category) && category !== "Settings"),
  "Settings",
].map((category) => {
  const categoryPermissions = editorCategories[category];
  const categoryIds = new Set(categoryPermissions.map(permission => permission.id));
  const childIds = new Set();

  categoryPermissions.forEach((permission) => {
    const parent = getPermissionParent(permission);
    if (parent && categoryIds.has(parent.id)) {
      childIds.add(permission.id);
    }
  });

  const groups = categoryPermissions
    .filter((permission) => !childIds.has(permission.id))
    .map((permission) => ({
      parent: permission,
      children: getPermissionChildren(permission).filter((child) => categoryIds.has(child.id)),
    }));

  return {
    category,
    permissions: categoryPermissions,
    groups,
  };
});

export const getCategorySelectionState = (categoryGroup, selectedIds = []) => {
  const selected = new Set(selectedIds);
  const categoryIds = categoryGroup.permissions.filter((permission) => !permission.membershipAccess).map((permission) => permission.id);
  const selectedCount = categoryIds.filter((id) => selected.has(id)).length;

  if (selectedCount === 0) return "empty";
  if (selectedCount === categoryIds.length) return "selected";
  return "partial";
};

export const setPermissionCategorySelection = (category, enabled, selectedIds = []) => {
  const categoryGroup = companyPermissionCategoryGroups.find((group) => group.category === category);
  if (!categoryGroup) return selectedIds;

  const selected = new Set(selectedIds);

  categoryGroup.permissions.filter((permission) => !permission.membershipAccess).forEach((permission) => {
    if (enabled) selected.add(permission.id);
    else selected.delete(permission.id);
  });

  return orderPermissionIds(selected);
};
