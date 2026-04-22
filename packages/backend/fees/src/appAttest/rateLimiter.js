import { getUtcDateInt } from "../ObsidionFPC/ObsidionFPCService.js";
const MAX_DAILY_TX = 20;
export const userRateLimitStore = new Map();
/**
 * Check if a user is within their daily rate limit.
 * Keys on UTC date so reset aligns with UTC midnight.
 * Returns the current tx_index (0-based) if allowed, or null if over the limit.
 */
export function checkUserRateLimit(userIdHashHex) {
    const dateKey = `${userIdHashHex}:${getUtcDateInt()}`;
    const userData = userRateLimitStore.get(dateKey);
    if (!userData) {
        // First tx of the day
        userRateLimitStore.set(dateKey, {
            count: 1,
            dateKey,
        });
        return 0; // first tx, index 0
    }
    if (userData.count >= MAX_DAILY_TX) {
        return null; // over limit
    }
    const txIndex = userData.count;
    userData.count++;
    return txIndex;
}
/**
 * Clear the rate limit store (for testing).
 */
export function clearUserRateLimitStore() {
    userRateLimitStore.clear();
}
// Periodic cleanup of expired entries (remove entries from previous days)
setInterval(() => {
    const todaySuffix = `:${getUtcDateInt()}`;
    for (const key of userRateLimitStore.keys()) {
        if (!key.endsWith(todaySuffix)) {
            userRateLimitStore.delete(key);
        }
    }
}, 60 * 60 * 1000); // cleanup every hour
//# sourceMappingURL=rateLimiter.js.map