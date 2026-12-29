export const CONFIRM_USER_EMAIL_ON_INVITE_FEATURE_FLAG_ID = 'feature_flag_013';

export const APP_LIVE_FEATURE_FLAG_ID = 'feature_flag_000';
export const CUSTOMER_AREA_FILTERING_FEATURE_FLAG_ID = 'feature_flag_014';
export const POOL_EQUIPMENT_SCANNER_FEATURE_FLAG_ID = 'feature_flag_015';
export const PNL_VIEWER_FEATURE_FLAG_ID = 'feature_flag_016';
export const EMPLOYEE_PAYROLL_FEATURE_FLAG_ID = 'feature_flag_023';
export const TESTER_STRIPS_FEATURE_FLAG_ID = 'feature_flag_018';
export const ACCOUNTING_MODE_FEATURE_FLAG_ID = 'feature_flag_019';
export const QUICKBOOKS_SANDBOX_FEATURE_FLAG_ID = 'feature_flag_020';
export const PERFORMANCE_HISTORY_UPLOAD_FEATURE_FLAG_ID = 'feature_flag_021';
export const CHEMICAL_DISPENSERS_FEATURE_FLAG_ID = 'feature_flag_022';
export const POOL_VOLUME_GUIDE_FEATURE_FLAG_ID = 'feature_flag_024';
export const DEVELOPER_MODE_FEATURE_FLAG_ID = 'feature_flag_025';
export const MANAGEMENT_ROUTES_FEATURE_FLAG_ID = 'feature_flag_026';
export const MAX_FEATURE_FLAG_INDEX = 100;

export class FeatureFlag {
  constructor({
    id,
    key,
    name = '',
    description = '',
    enabled = false,
    releaseDate = null,
    index = 0,
    createdAt = null,
    updatedAt = null,
  }) {
    this.id = id;
    this.key = key || id;
    this.name = name;
    this.description = description;
    this.enabled = Boolean(enabled);
    this.releaseDate = releaseDate;
    this.index = index;
    this.createdAt = createdAt;
    this.updatedAt = updatedAt;
  }

  static documentId(index) {
    return `feature_flag_${String(index).padStart(3, '0')}`;
  }

  static defaultName(index) {
    return (
      {
        0: 'App Launch',
        1: 'iOS Messages',
        2: 'Company User Profile History',
        3: 'Management Technician Performance History',
        4: 'Sales',
        5: 'Legacy email delivery flag',
        6: 'Payroll',
        7: 'Marketing and Estimates',
        8: 'Migration',
        9: 'Skimmer previous dosages upload',
        10: 'To Do List',
        11: 'Alerts and Notifications',
        12: 'Send real customer emails',
        13: 'Confirm user email on invite',
        14: 'Customer Area Filtering',
        15: 'Pool Equipment Scanner',
        16: 'PNL Viewer',
        17: 'Legacy employee payroll flag',
        18: 'Tester Strips',
        19: 'Accounting Mode',
        20: 'QuickBooks Sandbox Preview',
        21: 'Performance History Upload',
        22: 'Chemical Dispensers and Deliveries',
        23: 'Hourly Employee Payroll',
        24: 'Pool Volume Guide',
        25: 'Developer Mode',
        26: 'Management Routes',
      }[index] || ''
    );
  }

  static defaultDescription(index) {
    return (
      {
        0: 'Controls whether Drip Drop is live for new company creation. When off, signup and company creation stay blocked and the home page shows the release countdown.',
        1: 'Enables the iOS Messages experience.',
        2: 'Enables company user profile history views.',
        3: 'Enables management technician performance history.',
        4: 'Enables the Sales slice: dashboard, catalog items, service agreements, and sales billing workflows.',
        5: 'Unused. Real customer email delivery is controlled by feature_flag_012.',
        6: 'Enables Payroll and Payroll Setup under company Finance.',
        7: 'Enables marketing and estimate workflows including leads, public profile, finished jobs, and estimates.',
        8: 'Enables migration tooling for moving company CRM data into Drip Drop.',
        9: 'Enables the Skimmer previous dosages Excel upload inside migration tooling.',
        10: 'Enables the web To Do List for team tasks, specific assignments, linked records, due dates, and reminders.',
        11: 'Enables the shared alerts and notifications framework for dashboard alerts and future iOS notification delivery.',
        12: 'When off, customer-facing emails, including client account emails, route to the internal test inbox. Company-facing emails stay live.',
        13: 'When on, invited company users must verify their signup email before selecting and accessing a company.',
        14: 'Enables customer area tags, the desktop area picker, user-level regional customer access, and area-aware customer/work filtering.',
        15: 'Enables the iOS pool equipment scanner for identifying equipment, mapping above-ground pipe pathways, and collecting technician-confirmed learning feedback.',
        16: 'Shows the PNL Viewer in company Finance when Sales is enabled.',
        17: 'Unused. Employee payroll is controlled by feature_flag_023.',
        18: 'Enables tester strip setup, service-stop photo scanning and reading autofill, and review of saved strip photos.',
        19: 'Enables the company Accounting workspace when Sales is enabled.',
        20: 'Enables read-only QuickBooks Online sandbox previews and invoice backfill review in development.',
        21: 'Enables the Murdock Pool Service technician performance history importer.',
        22: 'Enables chemical dispenser tracking, site drum stock, and delivery requests.',
        23: 'Enables employee payroll setup, hourly shift earnings, and payroll periods.',
        24: 'Enables guided pool photos and volume estimates in the iOS survey and location setup.',
        25: 'Enables Developer Mode and the read-only API for companies with API Access turned on by Platform Admin.',
        26: 'Enables training ride-alongs, manager route audits, and ride-along performance notes.',
      }[index] || ''
    );
  }

  static seedPayload(index, timestamp, enabled = false) {
    const id = FeatureFlag.documentId(index);

    return {
      id,
      key: id,
      name: FeatureFlag.defaultName(index),
      description: FeatureFlag.defaultDescription(index),
      enabled: [22, 23, 24, 25, 26].includes(index) ? false : enabled,
      releaseDate: null,
      index,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
  }

  static fromFirestore(documentSnapshot) {
    return new FeatureFlag({
      id: documentSnapshot.id,
      ...documentSnapshot.data(),
    });
  }
}
