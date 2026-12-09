export const POOL_HISTORY_PATH = '/pool-history';
export const POOL_HISTORY_DEFAULT_DAYS = 30;
export const POOL_HISTORY_MAX_DAYS = 90;
export const POOL_HISTORY_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32}$/;

export const poolHistoryUrl = (token) => new URL(`${POOL_HISTORY_PATH}#${token}`, window.location.origin).href;
