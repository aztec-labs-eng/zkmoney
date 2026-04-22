/**
 * BTT — createResolveOwnerRouter GET /:address
 *
 * Branch Tree Test covering every path through the resolve-owner route:
 *   - Invalid address (Zod params validation)
 *   - Not found (tag: null)
 *   - Found (tag: "alice")
 *   - Unexpected error
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import express from "express";
import { createResolveOwnerRouter } from "../../../src/routes/resolveOwner.js";
// ── Test constants ──────────────────────────────────────────────────────────
const VALID_ADDRESS = "0x" + "aa".repeat(32);
const OWNER = {
    userId: "user-uuid-1",
    tag: "alice",
    taggingPublicKey: "0x" + "a1".repeat(32),
    rollupId: "test-rollup",
    editCount: 0,
    registeredAt: Date.now(),
};
// ── Mocks ───────────────────────────────────────────────────────────────────
const mockGetByOwner = vi.fn();
const userStore = { getByOwner: mockGetByOwner };
// ── Server ──────────────────────────────────────────────────────────────────
let baseUrl;
let server;
beforeAll(async () => {
    const app = express();
    app.use("/", createResolveOwnerRouter(userStore));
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
function get(address) {
    return fetch(`${baseUrl}/${encodeURIComponent(address)}`);
}
// ── Tests ───────────────────────────────────────────────────────────────────
describe("createResolveOwnerRouter GET /:address", () => {
    describe("given address param is invalid", () => {
        describe("when address has no 0x prefix", () => {
            it("should respond 400 with validation failed error", async () => {
                const res = await get("aa".repeat(32));
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toBe("Validation failed");
            });
        });
        describe("when address is too short", () => {
            it("should respond 400 with validation failed error", async () => {
                const res = await get("0x" + "aa".repeat(16));
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toBe("Validation failed");
            });
        });
        describe("when address is too long", () => {
            it("should respond 400 with validation failed error", async () => {
                const res = await get("0x" + "aa".repeat(33));
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toBe("Validation failed");
            });
        });
        describe("when address contains non-hex characters", () => {
            it("should respond 400 with validation failed error", async () => {
                const res = await get("0x" + "gg".repeat(32));
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toBe("Validation failed");
            });
        });
    });
    describe("given address is valid but not found", () => {
        beforeEach(() => {
            mockGetByOwner.mockResolvedValue(undefined);
        });
        it("should respond 200 with tag null", async () => {
            const res = await get(VALID_ADDRESS);
            expect(res.status).toBe(200);
            const body = await res.json();
            expect(body.tag).toBeNull();
        });
    });
    describe("given address is found", () => {
        beforeEach(() => {
            mockGetByOwner.mockResolvedValue(OWNER);
        });
        it("should respond 200 with the tag", async () => {
            const res = await get(VALID_ADDRESS);
            expect(res.status).toBe(200);
            const body = await res.json();
            expect(body.tag).toBe("alice");
        });
    });
    describe("given userStore.getByOwner throws", () => {
        beforeEach(() => {
            mockGetByOwner.mockRejectedValue(new Error("db connection lost"));
        });
        it("should respond 500 with the error message", async () => {
            const res = await get(VALID_ADDRESS);
            expect(res.status).toBe(500);
            const body = await res.json();
            expect(body.error).toBe("db connection lost");
        });
    });
});
//# sourceMappingURL=resolveOwner.test.js.map