export const regionalManagerReportType = "regionalManager";

const departmentReports = [
  ["departmentHr", "Human Resources", "Workforce and onboarding with a list of HR items that require manual reporting.", [["260"]]],
  ["departmentFinance", "Finance", "Issued revenue, recorded labor and purchases, and the current receivables position.", [["10"], ["400", "404"]]],
  ["departmentOperations", "Operations", "Recurring route assignments, open work, and repair requests.", [["10"], ["240"]]],
  ["departmentManagement", "General Management", "Open and overdue team action items, plus management items that require manual reporting.", [["310"]]],
  ["departmentAcquisitions", "Mergers & Acquisitions", "Monthly acquisition report with fields for information maintained outside Drip Drop.", [["870"]]],
  ["departmentSales", "Sales", "Potential monthly revenue from open recurring proposals and recorded monthly rate changes from service agreements.", [["10"], ["400", "404", "430", "628"]]],
  ["departmentOffice", "Office Administration", "Current invoice balances and collections exceptions, with billing and audit coverage.", [["10"], ["400", "404"]]],
].map(([value, label, source, permissionGroups], index) => ({
  value, label, source, permissionGroups, departmentNumber: String(index + 1).padStart(2, "0"), category: "departments",
  status: value === "departmentAcquisitions" ? "Manual" : "Ready",
}));

export const companyWideDepartmentTypes = new Set(["departmentHr", "departmentManagement", "departmentAcquisitions"]);

export const reportCategories = [
  { value: "departments", label: "Department Reports" },
  { value: "operations", label: "Operations" },
  { value: "marketing", label: "Marketing" },
  { value: "performance", label: "Performance" },
  { value: "finance", label: "Finance / Accounting" },
];

export const reportCatalog = [
  ...departmentReports,
  { value: "funReadingsDosages", label: "Fun Readings & Dosages", status: "Ready", source: "Daily minimum, maximum and average readings and dosages, with trends for the selected dates.", category: "operations" },
  { value: "readings", label: "Readings & Dosages Summary", status: "Ready", source: "Recorded readings and dosages by company, worker or customer. Summary shows counts and ranges; detail lists visits.", category: "operations" },
  { value: "readingHealth", label: "Reading Health", status: "Ready", source: "Pools with recorded readings that match your selected threshold during the date range.", category: "operations" },
  { value: "readingPerformance", label: "Reading Performance", status: "Ready", source: "Reading standards by worker or customer, including success and failure rates for recorded visits.", category: "performance" },
  { value: "pnlPerPool", label: "PNL Per Service Location", status: "Ready", source: "Estimated recurring-service margin by service location: prorated agreements, separate chemical revenue, labor and chemical costs. Missing costs require review.", category: "performance" },
  { value: "pipeline", label: "Pipeline", status: "Ready", source: "Current pipeline snapshot with checklist progress, lead sources, and lost or fired reasons. Dates do not reconstruct historical stages.", category: "marketing" },
  { value: "chemicals", label: "Chemicals", status: "Ready", source: "Recorded chemical usage by company, worker or customer during the selected dates. Quantities retain their units.", category: "operations" },
  { value: "waste", label: "Waste", status: "Ready", source: "Purchased quantities compared with linked chemical usage in the same dates. Differences can include inventory carried between periods.", category: "performance" },
  { value: "users", label: "Users", status: "Ready", source: "Current company users with service stops, jobs, purchases and payroll activity in the selected dates.", category: "operations" },
  { value: "job", label: "Jobs", status: "Ready", source: "Jobs in the selected dates with issued invoice value or quoted value, plus linked purchases and payroll costs recorded in the period.", category: "operations" },
  { value: "vehicle", label: "Vehicle", status: "Ready", source: "Vehicles and dated route activity, including recorded route distance and odometer mileage where available.", category: "operations" },
  { value: "purchases", label: "Purchases", status: "Ready", source: "Purchases recorded in the selected dates, grouped by category. Returned items are excluded; missing tax uses the legacy 8.5% estimate.", category: "finance" },
  { value: "payroll", label: "Payroll", status: "Ready", source: "Non-voided payroll earned in the selected dates, split into paid, approved and unapproved amounts. Includes review items and adjustments.", category: "finance" },
  { value: "futurePayroll", label: "Future Payroll", status: "Ready", source: "Unpaid payroll earned in the selected dates plus unfinished scheduled work estimates. Estimates use current rates and saved work-offer terms.", category: "finance" },
  { value: "pnl", label: "P.N.L.", status: "Ready", source: "Estimated operating margin: prorated recurring agreements, issued job value, separate chemical revenue, purchases and payroll. This is a planning report, not cash receipts.", category: "finance" },
  { value: regionalManagerReportType, label: "Regional Manager Report", status: "Ready", source: "Account and service activity for one customer tag, with issued billing, recorded labor and materials, and regional expense allocations.", category: "finance", permissionGroups: [["10"], ["20"], ["40"], ["50"], ["100"], ["240"], ["420"], ["400", "404"]] },
  { value: "tax", label: "Tax", status: "Ready", source: "Recorded purchase tax and issued Sales invoice tax in the selected dates. Legacy purchases without saved tax use an 8.5% estimate; review before filing.", category: "finance" },
  { value: "routeCompletion", label: "Route Completion & Coverage", status: "Ready", source: "Scheduled visits by week, route and technician, with completion, skipped and overdue visits and open coverage offers.", category: "operations", permissionGroups: [["10"], ["240"]] },
  { value: "unbilledWork", label: "Unbilled Work & Parts", status: "Ready", source: "Completed jobs, installed billable parts and recurring part charges still waiting for an issued invoice or recorded external billing.", category: "finance", permissionGroups: [["10"], ["20"], ["100"], ["400", "404"]] },
  { value: "jobBudget", label: "Job Budget vs. Actual", status: "Ready", source: "Jobs completed in the selected dates, comparing saved labor and material budgets with earned payroll, receipt costs and recorded margin.", category: "performance", permissionGroups: [["10"], ["20"], ["100"], ["420"], ["400", "404"]] },
  { value: "cashCollections", label: "Cash Collected & Open Balances", status: "Ready", source: "Posted receipts, refunds and reversals for the selected dates, with current open invoice balances by age and currency.", category: "finance", permissionGroups: [["10"], ["400", "404"]] },
  { value: "equipmentMaintenance", label: "Equipment Maintenance & Repeat Repairs", status: "Ready", source: "Current equipment due for maintenance, scheduled work, and recorded repairs in the selected dates by equipment and model.", category: "operations", permissionGroups: [["10"], ["60"], ["20"]] },
  { value: "leadConversion", label: "Lead Conversion & Time to First Service", status: "Ready", source: "Leads received in the selected dates, conversion by source, elapsed time to acceptance and first service, and current onboarding blockers.", category: "marketing", permissionGroups: [["10"], ["610"], ["400", "404", "430", "628"]] },
];

export const managementReportTypes = new Set(reportCatalog.filter((report) => report.permissionGroups).map((report) => report.value));
export const fixedGroupingReportTypes = new Set(["funReadingsDosages", "readingHealth", "readingPerformance", "pnlPerPool", "pipeline", "users", "vehicle", ...managementReportTypes]);
export const payrollOnlyReportTypes = new Set(["payroll", "futurePayroll"]);

export const canRunReport = (type, can) => {
  if (payrollOnlyReportTypes.has(type)) return can("420");
  return reportCatalog.find((report) => report.value === type)?.permissionGroups?.every((group) => group.some((id) => can(id))) ?? true;
};

export const reportSourcePermissions = [...new Set([
  ...reportCatalog.flatMap((report) => report.permissionGroups?.flat() || []),
  "30", "40", "210", "230", "260", "324", "332", "630",
])];

export const readingPerformanceViewOptions = [
  { value: "users", label: "User" },
  { value: "customers", label: "Customer" },
];

const groupOptions = [
  { value: "company", label: "Company" },
  { value: "user", label: "User" },
  { value: "customer", label: "Customer" },
];

export const reportGroupOptions = (type) => type === "pnl"
  ? [...groupOptions, { value: "region", label: "Region" }]
  : groupOptions;

export const pnlRegionGrouping = (type, groupBy) => type === "pnl" && groupBy === "region";
export const pnlRegionTagsRequired = "Select at least one customer tag to group P&L by region.";

export const reportDescription = (type) => reportCatalog.find((report) => report.value === type)?.source || "";
