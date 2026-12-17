export const STOP_DATA_PATH = "/company/settings/stop-data";
export const STOP_DATA_CLEANUP_PATH = `${STOP_DATA_PATH}/cleanup`;
export const MURDOCK_STOP_DATA_COMPANY_ID = "com_b0a2fcda-6eb8-4024-8703-23aa6c53f78e";

export const canCleanUpStopData = (companyId, hasPermission) =>
  companyId === MURDOCK_STOP_DATA_COMPANY_ID && ["840", "10", "40", "50", "240", "244"].every(id => hasPermission?.(id));
