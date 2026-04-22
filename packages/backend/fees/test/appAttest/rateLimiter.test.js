import { describe, it, expect, beforeEach } from "vitest";
import { checkUserRateLimit, clearUserRateLimitStore } from "../../src/appAttest/rateLimiter.js";
describe("rateLimiter", () => {
    beforeEach(() => {
        clearUserRateLimitStore();
    });
    it("should allow first transaction and return index 0", () => {
        const result = checkUserRateLimit("user-001");
        expect(result).toBe(0);
    });
    it("should increment tx index on subsequent calls", () => {
        expect(checkUserRateLimit("user-001")).toBe(0);
        expect(checkUserRateLimit("user-001")).toBe(1);
        expect(checkUserRateLimit("user-001")).toBe(2);
    });
    it("should allow 20 transactions", () => {
        for (let i = 0; i < 20; i++) {
            const result = checkUserRateLimit("user-001");
            expect(result).toBe(i);
        }
    });
    it("should reject 21st transaction", () => {
        for (let i = 0; i < 20; i++) {
            checkUserRateLimit("user-001");
        }
        const result = checkUserRateLimit("user-001");
        expect(result).toBeNull();
    });
    it("should track users independently", () => {
        expect(checkUserRateLimit("user-001")).toBe(0);
        expect(checkUserRateLimit("user-002")).toBe(0);
        expect(checkUserRateLimit("user-001")).toBe(1);
        expect(checkUserRateLimit("user-002")).toBe(1);
    });
    it("should reset after clearing store", () => {
        for (let i = 0; i < 20; i++) {
            checkUserRateLimit("user-001");
        }
        expect(checkUserRateLimit("user-001")).toBeNull();
        clearUserRateLimitStore();
        expect(checkUserRateLimit("user-001")).toBe(0);
    });
});
//# sourceMappingURL=rateLimiter.test.js.map