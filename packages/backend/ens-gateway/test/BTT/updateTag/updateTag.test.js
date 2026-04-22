/**
 * BTT — createUpdateTagRouter PUT /
 *
 * Branch Tree Test covering every path through the update-tag route handler:
 *   - Missing / malformed fields (Zod body validation with tag normalization)
 *   - Owner lookup (not found)
 *   - Schnorr signature verification (test mode skips)
 *   - App Attest assertion (when enabled + attested)
 *   - Update conflicts (not owner, edit limit, tag taken)
 *   - Unexpected errors
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import express from "express";
import { createUpdateTagRouter } from "../../../src/routes/updateTag.js";
// ── Mock schnorrAuth ────────────────────────────────────────────────────────
const mockVerifyTagSignature = vi.fn();
vi.mock("../../../src/utils/schnorrAuth.js", async (importOriginal) => {
    const actual = (await importOriginal());
    return {
        ...actual,
        verifyTagSignature: (...args) => mockVerifyTagSignature(...args),
    };
});
// ── Test constants ──────────────────────────────────────────────────────────
const TEST_L2 = "0x" + "aa".repeat(32);
const TEST_TPK = "0x" + "bb".repeat(32);
const TEST_SIG = "0x" + "cc".repeat(64);
const OWNER = {
    userId: "user-uuid-1",
    tag: "alice",
    taggingPublicKey: TEST_TPK,
    rollupId: "test-rollup",
    editCount: 0,
    registeredAt: Date.now(),
};
const DUMMY_HEX = "0x0000000000000000000000000000000000000000";
const DUMMY_KEY = "0x0000000000000000000000000000000000000000000000000000000000000001";
const BASE_CONFIG = {
    signerPrivateKey: DUMMY_KEY,
    l1RpcUrl: "",
    l1ChainId: 0n,
    rollupId: "test-rollup",
    factoryAddress: DUMMY_HEX,
    portalAddress: DUMMY_HEX,
    tokenAddress: DUMMY_HEX,
    relayerUrl: "",
    port: 0,
    responseTtl: 0,
    sweepPollInterval: 999_999_999,
    sweepStaleAfterMs: 999_999_999,
    sweepReconcileInterval: 999_999_999,
    resolverAddress: DUMMY_HEX,
    APP_ATTEST_ENABLED: false,
    TAG_RESOLVER_ONLY: true,
};
const VALID_BODY = {
    oldTag: "alice",
    newTag: "bob",
    l2Address: TEST_L2,
    signature: TEST_SIG,
};
// ── Mocks ───────────────────────────────────────────────────────────────────
const mockGetByOwner = vi.fn();
const mockUpdateTag = vi.fn();
const userStore = {
    getByOwner: mockGetByOwner,
    updateTag: mockUpdateTag,
};
const mockVerifyAssertion = vi.fn();
const appAttestVerifier = {
    verifyAssertion: mockVerifyAssertion,
};
const mockHasTaggingKey = vi.fn();
const appAttestStore = { hasTaggingKey: mockHasTaggingKey };
// ── Servers ─────────────────────────────────────────────────────────────────
let testBaseUrl;
let prodBaseUrl;
let attestBaseUrl;
let testServer;
let prodServer;
let attestServer;
function buildServer(overrides) {
    const config = { ...BASE_CONFIG, IS_TEST_MODE: false, ...overrides };
    const app = express();
    app.use(express.json());
    app.use("/", createUpdateTagRouter(userStore, appAttestVerifier, appAttestStore, config));
    return new Promise((resolve) => {
        const server = app.listen(0, () => {
            const addr = server.address();
            resolve({ server, baseUrl: `http://localhost:${addr.port}` });
        });
    });
}
beforeAll(async () => {
    const [test, prod, attest] = await Promise.all([
        buildServer({ IS_TEST_MODE: true }),
        buildServer({ IS_TEST_MODE: false }),
        buildServer({ IS_TEST_MODE: true, APP_ATTEST_ENABLED: true }),
    ]);
    testServer = test.server;
    testBaseUrl = test.baseUrl;
    prodServer = prod.server;
    prodBaseUrl = prod.baseUrl;
    attestServer = attest.server;
    attestBaseUrl = attest.baseUrl;
});
afterAll(() => {
    testServer?.close();
    prodServer?.close();
    attestServer?.close();
});
beforeEach(() => {
    vi.clearAllMocks();
});
// ── Helpers ─────────────────────────────────────────────────────────────────
function put(baseUrl, body) {
    return fetch(baseUrl, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body ?? {}),
    });
}
// ── Tests ───────────────────────────────────────────────────────────────────
describe("createUpdateTagRouter PUT /", () => {
    // ── Missing fields ────────────────────────────────────────────────────
    describe("given required fields are missing", () => {
        describe("when body is empty", () => {
            it("should respond 400 with validation failed error", async () => {
                const res = await put(testBaseUrl, {});
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toBe("Validation failed");
            });
        });
        describe("when oldTag is missing", () => {
            it("should respond 400 with validation failed error", async () => {
                const { oldTag: _, ...rest } = VALID_BODY;
                const res = await put(testBaseUrl, rest);
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toBe("Validation failed");
                expect(body.details.some((d) => d.field === "oldTag")).toBe(true);
            });
        });
        describe("when newTag is missing", () => {
            it("should respond 400 with validation failed error", async () => {
                const { newTag: _, ...rest } = VALID_BODY;
                const res = await put(testBaseUrl, rest);
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toBe("Validation failed");
                expect(body.details.some((d) => d.field === "newTag")).toBe(true);
            });
        });
        describe("when l2Address is missing", () => {
            it("should respond 400 with validation failed error", async () => {
                const { l2Address: _, ...rest } = VALID_BODY;
                const res = await put(testBaseUrl, rest);
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toBe("Validation failed");
                expect(body.details.some((d) => d.field === "l2Address")).toBe(true);
            });
        });
        describe("when signature is missing", () => {
            it("should respond 400 with validation failed error", async () => {
                const { signature: _, ...rest } = VALID_BODY;
                const res = await put(testBaseUrl, rest);
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toBe("Validation failed");
                expect(body.details.some((d) => d.field === "signature")).toBe(true);
            });
        });
    });
    // ── Malformed fields ──────────────────────────────────────────────────
    describe("given fields are malformed", () => {
        describe("when l2Address has wrong format", () => {
            it("should respond 400 with validation failed error", async () => {
                const res = await put(testBaseUrl, { ...VALID_BODY, l2Address: "not-an-address" });
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toBe("Validation failed");
            });
        });
        describe("when oldTag fails validation after normalization", () => {
            it("should respond 400 with validation failed error", async () => {
                const res = await put(testBaseUrl, { ...VALID_BODY, oldTag: "-!" });
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toBe("Validation failed");
                expect(body.details.some((d) => d.field === "oldTag")).toBe(true);
            });
        });
        describe("when newTag fails validation after normalization", () => {
            it("should respond 400 with validation failed error", async () => {
                const res = await put(testBaseUrl, { ...VALID_BODY, newTag: "a" });
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toBe("Validation failed");
                expect(body.details.some((d) => d.field === "newTag")).toBe(true);
            });
        });
    });
    // ── Owner not found ───────────────────────────────────────────────────
    describe("given fields are valid and owner not found", () => {
        beforeEach(() => {
            mockGetByOwner.mockResolvedValue(undefined);
        });
        it("should respond 404 with no tag found", async () => {
            const res = await put(testBaseUrl, VALID_BODY);
            expect(res.status).toBe(404);
            const body = await res.json();
            expect(body.error).toContain("No tag found");
        });
    });
    // ── Test mode (signature skipped) ─────────────────────────────────────
    describe("given fields are valid and owner found and config.IS_TEST_MODE is true", () => {
        beforeEach(() => {
            mockGetByOwner.mockResolvedValue(OWNER);
        });
        describe("when tags normalize correctly", () => {
            beforeEach(() => {
                mockUpdateTag.mockResolvedValue(undefined);
            });
            it("should normalize both tags before updating", async () => {
                await put(testBaseUrl, { ...VALID_BODY, oldTag: "@Alice.zk.money", newTag: "@Bob.zk.money" });
                expect(mockUpdateTag).toHaveBeenCalledWith("alice", "bob", expect.any(String));
            });
        });
        describe("when update succeeds", () => {
            beforeEach(() => {
                mockUpdateTag.mockResolvedValue(undefined);
            });
            it("should respond 200 with oldTag and newTag", async () => {
                const res = await put(testBaseUrl, VALID_BODY);
                expect(res.status).toBe(200);
                const body = await res.json();
                expect(body.oldTag).toBe("alice");
                expect(body.newTag).toBe("bob");
            });
        });
        describe("when tag does not belong to this account", () => {
            beforeEach(() => {
                mockUpdateTag.mockRejectedValue(new Error("tag does not belong to this account"));
            });
            it("should respond 403 with tag does not belong", async () => {
                const res = await put(testBaseUrl, VALID_BODY);
                expect(res.status).toBe(403);
                const body = await res.json();
                expect(body.error).toBe("tag does not belong to this account");
            });
        });
        describe("when edit limit reached", () => {
            beforeEach(() => {
                mockUpdateTag.mockRejectedValue(new Error("edit limit reached"));
            });
            it("should respond 403 with edit limit reached", async () => {
                const res = await put(testBaseUrl, VALID_BODY);
                expect(res.status).toBe(403);
                const body = await res.json();
                expect(body.error).toBe("edit limit reached");
            });
        });
        describe("when new tag is already taken", () => {
            beforeEach(() => {
                mockUpdateTag.mockRejectedValue(new Error("tag already taken"));
            });
            it("should respond 409 with tag already taken", async () => {
                const res = await put(testBaseUrl, VALID_BODY);
                expect(res.status).toBe(409);
                const body = await res.json();
                expect(body.error).toBe("tag already taken");
            });
        });
        describe("when userStore.updateTag throws unexpected error", () => {
            beforeEach(() => {
                mockUpdateTag.mockRejectedValue(new Error("db connection lost"));
            });
            it("should respond 500 with the error message", async () => {
                const res = await put(testBaseUrl, VALID_BODY);
                expect(res.status).toBe(500);
                const body = await res.json();
                expect(body.error).toBe("db connection lost");
            });
        });
    });
    // ── Production mode (signature verified) ──────────────────────────────
    describe("given fields are valid and owner found and config.IS_TEST_MODE is false", () => {
        beforeEach(() => {
            mockGetByOwner.mockResolvedValue(OWNER);
        });
        describe("when signature format is invalid", () => {
            it("should respond 400 with invalid signature format", async () => {
                const res = await put(prodBaseUrl, { ...VALID_BODY, signature: "not-a-signature" });
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toContain("Invalid signature format");
            });
        });
        describe("when signature verification fails", () => {
            beforeEach(() => {
                mockVerifyTagSignature.mockResolvedValue(false);
            });
            it("should respond 401 with invalid signature", async () => {
                // Use a valid-format Grumpkin point for the owner's tagging key
                mockGetByOwner.mockResolvedValue({
                    ...OWNER,
                    taggingPublicKey: "0x0000000000000000000000000000000000000000000000000000000000000000" +
                        "0000000000000000000000000000000000000000000000000000000000000001",
                });
                const res = await put(prodBaseUrl, {
                    ...VALID_BODY,
                    signature: "0x" + "00".repeat(64),
                });
                expect(res.status).toBe(401);
                const body = await res.json();
                expect(body.error).toBe("Invalid signature");
            });
        });
        describe("when signature verification succeeds", () => {
            beforeEach(() => {
                mockVerifyTagSignature.mockResolvedValue(true);
                mockUpdateTag.mockResolvedValue(undefined);
                mockGetByOwner.mockResolvedValue({
                    ...OWNER,
                    taggingPublicKey: "0x0000000000000000000000000000000000000000000000000000000000000000" +
                        "0000000000000000000000000000000000000000000000000000000000000001",
                });
            });
            it("should respond 200 with oldTag and newTag", async () => {
                const res = await put(prodBaseUrl, {
                    ...VALID_BODY,
                    signature: "0x" + "00".repeat(64),
                });
                expect(res.status).toBe(200);
                const body = await res.json();
                expect(body.oldTag).toBe("alice");
                expect(body.newTag).toBe("bob");
            });
        });
    });
    // ── App Attest ────────────────────────────────────────────────────────
    describe("given App Attest is enabled and account is attested", () => {
        beforeEach(() => {
            mockGetByOwner.mockResolvedValue(OWNER);
            mockHasTaggingKey.mockResolvedValue(true);
            mockUpdateTag.mockResolvedValue(undefined);
        });
        describe("when assertion is missing", () => {
            it("should respond 400 with assertion required", async () => {
                const res = await put(attestBaseUrl, VALID_BODY);
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toContain("assertion required");
            });
        });
        describe("when assertion verification fails", () => {
            beforeEach(() => {
                mockVerifyAssertion.mockResolvedValue(false);
            });
            it("should respond 401 with invalid assertion", async () => {
                const res = await put(attestBaseUrl, {
                    ...VALID_BODY,
                    attestAssertion: "dGVzdA==",
                    keyId: "test-key-id",
                });
                expect(res.status).toBe(401);
                const body = await res.json();
                expect(body.error).toContain("Invalid App Attest assertion");
            });
        });
        describe("when assertion verification succeeds", () => {
            beforeEach(() => {
                mockVerifyAssertion.mockResolvedValue(true);
            });
            it("should proceed to update", async () => {
                const res = await put(attestBaseUrl, {
                    ...VALID_BODY,
                    attestAssertion: "dGVzdA==",
                    keyId: "test-key-id",
                });
                expect(res.status).toBe(200);
                expect(mockUpdateTag).toHaveBeenCalled();
            });
        });
    });
    // ── Unexpected error ──────────────────────────────────────────────────
    describe("given an unexpected error is thrown", () => {
        beforeEach(() => {
            mockGetByOwner.mockRejectedValue(new Error("catastrophic failure"));
        });
        it("should respond 500 with the error message", async () => {
            const res = await put(testBaseUrl, VALID_BODY);
            expect(res.status).toBe(500);
            const body = await res.json();
            expect(body.error).toBe("catastrophic failure");
        });
    });
});
//# sourceMappingURL=updateTag.test.js.map