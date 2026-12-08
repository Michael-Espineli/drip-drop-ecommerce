export const COMPANY_SETUP_GUIDE_PATH = "/company/setup-guide";
export const COMPANY_SETUP_IMPORT_PATH = "/company/setup-guide/import-customers";

export const companyStarterOptions = [
  {
    id: "userOnboarding",
    label: "Team onboarding checklist",
    description: "Access, profile, permissions, payroll review, and field orientation for new team members.",
  },
  {
    id: "weeklyService",
    label: "Weekly Service checklist",
    description: "Brush, skim, vacuum, empty baskets, and check equipment on recurring visits.",
  },
  {
    id: "waterChemistry",
    label: "Water readings and dosages",
    description: "Standard water test readings and chemical dosage templates.",
  },
  {
    id: "payroll",
    label: "Payroll and standard pay types",
    description: "Enable payroll and add job and route pay types. Set your own rates in Payroll Setup.",
  },
];

export const defaultCompanyStarterOptions = Object.fromEntries(
  companyStarterOptions.map(({ id }) => [id, true])
);
