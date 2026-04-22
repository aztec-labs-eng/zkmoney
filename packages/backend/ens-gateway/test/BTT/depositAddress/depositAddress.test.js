/**
 * BTT — createDepositAddressRouter GET /:tag
 *
 * Branch Tree Test covering every path through the deposit-address route handler:
 *   - Invalid tag (Zod params validation: too short, too long, bad chars, injection)
 *   - Valid tag boundary cases (min, max, hyphens)
 *   - User lookup (not found, throws, missing stealth keys, partial keys)
 *   - Stealth address generation (succeeds, throws)
 *
 * All dependencies are mocked — no DB or external services required.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import express from "express";
import { createDepositAddressRouter } from "../../../src/routes/depositAddress.js";
// ── Test constants ──────────────────────────────────────────────────────────
const TEST_TAG = "alice";
const TEST_ROLLUP_ID = "test-rollup";
const FULL_RESOLUTION = {
    l2Address: "0x" + "aa".repeat(32),
    rollupId: TEST_ROLLUP_ID,
    taggingPublicKey: "0x" + "a1".repeat(32),
    spendingPublicKey: "0x" + "bb".repeat(33),
    viewingKeyNodeXpriv: "xprv-test-key",
    refundBasePublicKey: "0x" + "cc".repeat(33),
};
const NO_STEALTH_RESOLUTION = {
    l2Address: "0x" + "aa".repeat(32),
    rollupId: TEST_ROLLUP_ID,
    taggingPublicKey: "0x" + "a1".repeat(32),
};
const PARTIAL_STEALTH_RESOLUTION = {
    l2Address: "0x" + "aa".repeat(32),
    rollupId: TEST_ROLLUP_ID,
    taggingPublicKey: "0x" + "a1".repeat(32),
    spendingPublicKey: "0x" + "bb".repeat(33),
};
const TEST_DEPOSIT_ADDRESS = "0x" + "dd".repeat(20);
// ── Mocks ───────────────────────────────────────────────────────────────────
const mockResolveTag = vi.fn();
const userStore = { resolveTag: mockResolveTag };
const mockGenerate = vi.fn();
const stealthService = { generate: mockGenerate };
// ── Server ──────────────────────────────────────────────────────────────────
let baseUrl;
let server;
beforeAll(async () => {
    const app = express();
    app.use("/", createDepositAddressRouter(userStore, stealthService, TEST_ROLLUP_ID));
    await new Promise((resolve) => {
        server = app.listen(0, () => {
            const addr = server.address();
            baseUrl = `http://localhost:${addr.port}`;
            resolve();
        });
    });
});
afterAll(() => {
    server?.close();
});
beforeEach(() => {
    vi.clearAllMocks();
});
// ── Helpers ─────────────────────────────────────────────────────────────────
function get(tag) {
    return fetch(`${baseUrl}/${encodeURIComponent(tag)}`);
}
// ── Tests ───────────────────────────────────────────────────────────────────
describe("createDepositAddressRouter GET /:tag", () => {
    // ── Invalid tag ────────────────────────────────────────────────────────
    describe("given tag is invalid", () => {
        describe("when tag is too short (less than 3 characters)", () => {
            it("should respond 400 with validation failed error", async () => {
                const res = await get("ab");
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toBe("Validation failed");
                expect(body.details.some((d) => d.message.includes("at least 3"))).toBe(true);
            });
        });
        describe("when tag is a single character", () => {
            it("should respond 400 with validation failed error", async () => {
                const res = await get("a");
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toBe("Validation failed");
            });
        });
        describe("when tag is too long (more than 32 characters)", () => {
            it("should respond 400 with validation failed error", async () => {
                const res = await get("a".repeat(33));
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toBe("Validation failed");
                expect(body.details.some((d) => d.message.includes("at most 32"))).toBe(true);
            });
        });
        describe("when tag contains uppercase letters", () => {
            it("should normalize to lowercase and proceed", async () => {
                // With the tag normalization transform, uppercase is lowercased — not rejected
                const res = await get("Alice");
                // 404 because no user is registered, but validation passes
                expect(res.status).toBe(404);
            });
        });
        describe("when tag has .zk.money suffix", () => {
            it("should strip suffix before lookup", async () => {
                const res = await get("alice.zk.money");
                // 404 because no user is registered, but validation passes with stripped tag
                expect(res.status).toBe(404);
            });
        });
        describe("when tag contains special characters", () => {
            it("should respond 400 with validation failed error", async () => {
                const res = await get("alice!@#");
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toBe("Validation failed");
            });
        });
        describe("when tag starts with a hyphen", () => {
            it("should respond 400 with validation failed error", async () => {
                const res = await get("-alice");
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toBe("Validation failed");
            });
        });
        describe("when tag ends with a hyphen", () => {
            it("should respond 400 with validation failed error", async () => {
                const res = await get("alice-");
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toBe("Validation failed");
            });
        });
        describe("when tag contains path traversal attempt", () => {
            it("should respond 400 with validation failed error", async () => {
                const res = await get("../etc/passwd");
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toBe("Validation failed");
            });
        });
        describe("when tag contains SQL injection attempt", () => {
            it("should respond 400 with validation failed error", async () => {
                const res = await get("'; DROP TABLE users;--");
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toBe("Validation failed");
            });
        });
    });
    // ── Valid tag boundary cases ───────────────────────────────────────────
    describe("given tag is valid", () => {
        beforeEach(() => {
            mockResolveTag.mockResolvedValue(FULL_RESOLUTION);
            mockGenerate.mockReturnValue({ depositAddress: TEST_DEPOSIT_ADDRESS });
        });
        describe("when tag is exactly 3 characters (minimum)", () => {
            it("should pass validation and proceed to lookup", async () => {
                const res = await get("abc");
                expect(res.status).toBe(200);
                expect(mockResolveTag).toHaveBeenCalledWith("abc", TEST_ROLLUP_ID);
            });
        });
        describe("when tag is exactly 32 characters (maximum)", () => {
            it("should pass validation and proceed to lookup", async () => {
                const tag = "a".repeat(32);
                const res = await get(tag);
                expect(res.status).toBe(200);
                expect(mockResolveTag).toHaveBeenCalledWith(tag, TEST_ROLLUP_ID);
            });
        });
        describe("when tag contains hyphens in the middle", () => {
            it("should pass validation and proceed to lookup", async () => {
                const res = await get("alice-bob");
                expect(res.status).toBe(200);
                expect(mockResolveTag).toHaveBeenCalledWith("alice-bob", TEST_ROLLUP_ID);
            });
        });
    });
    // ── User lookup ────────────────────────────────────────────────────────
    describe("given tag is valid and user lookup occurs", () => {
        describe("when userStore.resolveTag returns undefined", () => {
            beforeEach(() => {
                mockResolveTag.mockResolvedValue(undefined);
            });
            it("should respond 404 with not registered error", async () => {
                const res = await get(TEST_TAG);
                expect(res.status).toBe(404);
                const body = await res.json();
                expect(body.error).toContain("not registered for L1 deposits");
            });
        });
        describe("when userStore.resolveTag throws", () => {
            beforeEach(() => {
                mockResolveTag.mockRejectedValue(new Error("db connection lost"));
            });
            it("should respond 500 with the error message", async () => {
                const res = await get(TEST_TAG);
                expect(res.status).toBe(500);
                const body = await res.json();
                expect(body.error).toBe("db connection lost");
            });
        });
        describe("when user has no stealth keys at all", () => {
            beforeEach(() => {
                mockResolveTag.mockResolvedValue(NO_STEALTH_RESOLUTION);
            });
            it("should respond 404 with not registered error", async () => {
                const res = await get(TEST_TAG);
                expect(res.status).toBe(404);
                const body = await res.json();
                expect(body.error).toContain("not registered for L1 deposits");
            });
            it("should not call stealthService.generate", async () => {
                await get(TEST_TAG);
                expect(mockGenerate).not.toHaveBeenCalled();
            });
        });
        describe("when user has only spendingPublicKey (partial stealth keys)", () => {
            beforeEach(() => {
                mockResolveTag.mockResolvedValue(PARTIAL_STEALTH_RESOLUTION);
            });
            it("should respond 404 with not registered error", async () => {
                const res = await get(TEST_TAG);
                expect(res.status).toBe(404);
                const body = await res.json();
                expect(body.error).toContain("not registered for L1 deposits");
            });
        });
    });
    // ── Stealth address generation ─────────────────────────────────────────
    describe("given user has all stealth keys", () => {
        beforeEach(() => {
            mockResolveTag.mockResolvedValue(FULL_RESOLUTION);
        });
        describe("when stealthService.generate succeeds", () => {
            beforeEach(() => {
                mockGenerate.mockReturnValue({ depositAddress: TEST_DEPOSIT_ADDRESS });
            });
            it("should call resolveTag with correct tag and rollupId", async () => {
                await get(TEST_TAG);
                expect(mockResolveTag).toHaveBeenCalledWith(TEST_TAG, TEST_ROLLUP_ID);
            });
            it("should call generate with correct stealth keys", async () => {
                await get(TEST_TAG);
                expect(mockGenerate).toHaveBeenCalledWith(FULL_RESOLUTION.spendingPublicKey, FULL_RESOLUTION.l2Address, TEST_TAG, FULL_RESOLUTION.viewingKeyNodeXpriv, FULL_RESOLUTION.refundBasePublicKey);
            });
            it("should respond 200 with deposit address", async () => {
                const res = await get(TEST_TAG);
                expect(res.status).toBe(200);
                const body = await res.json();
                expect(body.depositAddress).toBe(TEST_DEPOSIT_ADDRESS);
            });
        });
        describe("when stealthService.generate throws", () => {
            beforeEach(() => {
                mockGenerate.mockImplementation(() => {
                    throw new Error("nonce overflow");
                });
            });
            it("should respond 500 with the error message", async () => {
                const res = await get(TEST_TAG);
                expect(res.status).toBe(500);
                const body = await res.json();
                expect(body.error).toBe("nonce overflow");
            });
        });
    });
});
//# sourceMappingURL=depositAddress.test.js.map