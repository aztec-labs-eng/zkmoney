export declare const userRateLimitStore: Map<string, {
    count: number;
    dateKey: string;
}>;
/**
 * Check if a user is within their daily rate limit.
 * Keys on UTC date so reset aligns with UTC midnight.
 * Returns the current tx_index (0-based) if allowed, or null if over the limit.
 */
export declare function checkUserRateLimit(userIdHashHex: string): number | null;
/**
 * Clear the rate limit store (for testing).
 */
export declare function clearUserRateLimitStore(): void;
//# sourceMappingURL=rateLimiter.d.ts.map