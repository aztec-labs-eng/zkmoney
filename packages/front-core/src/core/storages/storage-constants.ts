export const REQUEST_STORAGE_KEY = "obsidion.payment-requests.v1"

/**
 * Default local prune horizon (7 days). Bounds how long after minting a code a
 * connect-back can still be matched — generous so an offline scanner's
 * eventually-delivered connect-back still lands.
 */
export const DEFAULT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
