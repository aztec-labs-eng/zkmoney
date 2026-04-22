/**
 * BTT — createLookupTagRouter GET /:tag
 *
 * Branch Tree Test covering every path through the lookup-tag route handler:
 *   - Invalid tag (Zod params validation after normalization)
 *   - Normalization (uppercase, @ prefix, .zk.money suffix)
 *   - Tag exists / does not exist
 *   - Unexpected error
 *
 * All dependencies are mocked — no DB or external services required.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import express from "express";
import { createLookupTagRouter } from "../../../src/routes/lookupTag.js";
// ── Mocks ───────────────────────────────────────────────────────────────────
const mockGetTagStatus = vi.fn();
const userStore = { getTagStatus: mockGetTagStatus };
// ── Server ──────────────────────────────────────────────────────────────────
let baseUrl;
let server;
beforeAll(async () => {
    const app = express();
    app.use("/", createLookupTagRouter(userStore));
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
describe("createLookupTagRouter GET /:tag", () => {
    // ── Invalid tag ────────────────────────────────────────────────────────
    describe("given tag param is invalid", () => {
        describe("when tag is too short after normalization", () => {
            it("should respond 400 with validation failed error", async () => {
                const res = await get("ab");
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toBe("Validation failed");
                expect(body.details.some((d) => d.message.includes("at least 3"))).toBe(true);
            });
        });
        describe("when tag is too long", () => {
            it("should respond 400 with validation failed error", async () => {
                const res = await get("a".repeat(33));
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toBe("Validation failed");
                expect(body.details.some((d) => d.message.includes("at most 32"))).toBe(true);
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
        describe("when tag contains SQL injection attempt", () => {
            it("should respond 400 with validation failed error", async () => {
                const res = await get("'; DROP TABLE users;--");
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toBe("Validation failed");
            });
        });
    });
    // ── Normalization ─────────────────────────────────────────────────────
    describe("given tag param is valid and normalized", () => {
        beforeEach(() => {
            mockGetTagStatus.mockResolvedValue(undefined);
        });
        describe("when tag contains uppercase letters", () => {
            it("should normalize to lowercase before lookup", async () => {
                const res = await get("Alice");
                expect(res.status).toBe(200);
                expect(mockGetTagStatus).toHaveBeenCalledWith("alice");
            });
        });
        describe("when tag has @ prefix", () => {
            it("should strip prefix and lookup normalized tag", async () => {
                const res = await get("@alice");
                expect(res.status).toBe(200);
                expect(mockGetTagStatus).toHaveBeenCalledWith("alice");
            });
        });
        describe("when tag has .zk.money suffix", () => {
            it("should strip suffix and lookup normalized tag", async () => {
                const res = await get("alice.zk.money");
                expect(res.status).toBe(200);
                expect(mockGetTagStatus).toHaveBeenCalledWith("alice");
            });
        });
        describe("when tag is already lowercase alphanumeric", () => {
            it("should lookup as-is", async () => {
                const res = await get("alice");
                expect(res.status).toBe(200);
                expect(mockGetTagStatus).toHaveBeenCalledWith("alice");
            });
        });
    });
    // ── Tag availability ──────────────────────────────────────────────────
    describe("given tag does not exist", () => {
        beforeEach(() => {
            mockGetTagStatus.mockResolvedValue(undefined);
        });
        it("should respond 200 with exists false and status not_found", async () => {
            const res = await get("alice");
            expect(res.status).toBe(200);
            const body = await res.json();
            expect(body.exists).toBe(false);
            expect(body.status).toBe("not_found");
        });
    });
    describe("given tag is active", () => {
        beforeEach(() => {
            mockGetTagStatus.mockResolvedValue({ status: "active" });
        });
        it("should respond 200 with exists true and status active", async () => {
            const res = await get("alice");
            expect(res.status).toBe(200);
            const body = await res.json();
            expect(body.exists).toBe(true);
            expect(body.status).toBe("active");
        });
    });
    describe("given tag is retired", () => {
        beforeEach(() => {
            mockGetTagStatus.mockResolvedValue({ status: "retired", successor: "alice2" });
        });
        it("should respond 200 with exists true, status retired, and successor", async () => {
            const res = await get("alice");
            expect(res.status).toBe(200);
            const body = await res.json();
            expect(body.exists).toBe(true);
            expect(body.status).toBe("retired");
            expect(body.successor).toBe("alice2");
        });
    });
    // ── Unexpected error ──────────────────────────────────────────────────
    describe("given userStore.getTagStatus throws", () => {
        beforeEach(() => {
            mockGetTagStatus.mockRejectedValue(new Error("db connection lost"));
        });
        it("should respond 500 with the error message", async () => {
            const res = await get("alice");
            expect(res.status).toBe(500);
            const body = await res.json();
            expect(body.error).toBe("db connection lost");
        });
    });
});
//# sourceMappingURL=lookupTag.test.js.map