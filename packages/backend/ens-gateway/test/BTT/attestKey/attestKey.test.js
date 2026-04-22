/**
 * BTT — createAttestKeyRouter POST /
 *
 * Branch Tree Test covering every path through the attest-key route handler:
 *   - Missing / empty fields (including taggingPublicKey)
 *   - Malformed fields (l2Address, taggingPublicKey, keyId, attestation)
 *   - Test mode path (register succeeds / throws)
 *   - Production path (verify null / throws / succeeds → register succeeds / throws)
 *
 * All dependencies are mocked — no DB or external services required.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { createHash } from "node:crypto";
import express from "express";
import { createAttestKeyRouter } from "../../../src/routes/attestKey.js";
// ── Test constants ──────────────────────────────────────────────────────────
const TEST_L2 = "0x" + "aa".repeat(32);
const TEST_TAGGING_KEY = "0x" + "bb".repeat(32);
const TEST_KEY_ID = createHash("sha256").update("test-key").digest("base64");
const TEST_ATTESTATION = "dGVzdA=="; // base64("test")
const VERIFIED_PUB_KEY = "04" + "ab".repeat(64);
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
    APP_ATTEST_ENABLED: true,
    TAG_RESOLVER_ONLY: true,
};
const VALID_BODY = {
    keyId: TEST_KEY_ID,
    attestation: TEST_ATTESTATION,
    l2Address: TEST_L2,
    taggingPublicKey: TEST_TAGGING_KEY,
};
// ── Mocks ───────────────────────────────────────────────────────────────────
const mockVerifyAttestation = vi.fn();
const appAttestVerifier = {
    verifyAttestation: mockVerifyAttestation,
};
const mockRegister = vi.fn();
const appAttestStore = { register: mockRegister };
// ── Servers (one per IS_TEST_MODE value) ────────────────────────────────────
let prodBaseUrl;
let testBaseUrl;
let prodServer;
let testServer;
function buildServer(testMode) {
    const config = { ...BASE_CONFIG, IS_TEST_MODE: testMode };
    const app = express();
    app.use(express.json());
    app.use("/", createAttestKeyRouter(appAttestVerifier, appAttestStore, config));
    return new Promise((resolve) => {
        const server = app.listen(0, () => {
            const addr = server.address();
            resolve({ server, baseUrl: `http://localhost:${addr.port}` });
        });
    });
}
beforeAll(async () => {
    const [prod, test] = await Promise.all([buildServer(false), buildServer(true)]);
    prodServer = prod.server;
    prodBaseUrl = prod.baseUrl;
    testServer = test.server;
    testBaseUrl = test.baseUrl;
});
afterAll(() => {
    prodServer?.close();
    testServer?.close();
});
beforeEach(() => {
    vi.clearAllMocks();
});
// ── Helpers ─────────────────────────────────────────────────────────────────
function post(baseUrl, body) {
    return fetch(baseUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body ?? {}),
    });
}
// ── Tests ───────────────────────────────────────────────────────────────────
describe("createAttestKeyRouter POST /", () => {
    // ── Missing / empty fields ──────────────────────────────────────────────
    describe("given request body is missing or empty", () => {
        describe("when body is completely empty object", () => {
            it("should respond 400 with validation failed error", async () => {
                const res = await post(prodBaseUrl, {});
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toBe("Validation failed");
            });
        });
        describe("when keyId is missing", () => {
            it("should respond 400 with validation failed error", async () => {
                const res = await post(prodBaseUrl, {
                    attestation: TEST_ATTESTATION,
                    l2Address: TEST_L2,
                    taggingPublicKey: TEST_TAGGING_KEY,
                });
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toBe("Validation failed");
                expect(body.details.some((d) => d.field === "keyId")).toBe(true);
            });
        });
        describe("when attestation is missing", () => {
            it("should respond 400 with validation failed error", async () => {
                const res = await post(prodBaseUrl, {
                    keyId: TEST_KEY_ID,
                    l2Address: TEST_L2,
                    taggingPublicKey: TEST_TAGGING_KEY,
                });
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toBe("Validation failed");
                expect(body.details.some((d) => d.field === "attestation")).toBe(true);
            });
        });
        describe("when l2Address is missing", () => {
            it("should respond 400 with validation failed error", async () => {
                const res = await post(prodBaseUrl, {
                    keyId: TEST_KEY_ID,
                    attestation: TEST_ATTESTATION,
                    taggingPublicKey: TEST_TAGGING_KEY,
                });
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toBe("Validation failed");
                expect(body.details.some((d) => d.field === "l2Address")).toBe(true);
            });
        });
        describe("when taggingPublicKey is missing", () => {
            it("should respond 400 with validation failed error", async () => {
                const res = await post(prodBaseUrl, {
                    keyId: TEST_KEY_ID,
                    attestation: TEST_ATTESTATION,
                    l2Address: TEST_L2,
                });
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toBe("Validation failed");
                expect(body.details.some((d) => d.field === "taggingPublicKey")).toBe(true);
            });
        });
    });
    // ── Malformed fields ────────────────────────────────────────────────────
    describe("given fields are present but malformed", () => {
        describe("when l2Address has no 0x prefix", () => {
            it("should respond 400 with validation failed error", async () => {
                const res = await post(prodBaseUrl, { ...VALID_BODY, l2Address: "aa".repeat(32) });
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toBe("Validation failed");
                expect(body.details.some((d) => d.message.includes("Invalid l2Address"))).toBe(true);
            });
        });
        describe("when l2Address is too short", () => {
            it("should respond 400 with validation failed error", async () => {
                const res = await post(prodBaseUrl, {
                    ...VALID_BODY,
                    l2Address: "0x" + "aa".repeat(16),
                });
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toBe("Validation failed");
            });
        });
        describe("when taggingPublicKey has no 0x prefix", () => {
            it("should respond 400 with validation failed error", async () => {
                const res = await post(prodBaseUrl, {
                    ...VALID_BODY,
                    taggingPublicKey: "bb".repeat(32),
                });
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toBe("Validation failed");
                expect(body.details.some((d) => d.message.includes("Invalid taggingPublicKey"))).toBe(true);
            });
        });
        describe("when taggingPublicKey contains non-hex characters", () => {
            it("should respond 400 with validation failed error", async () => {
                const res = await post(prodBaseUrl, {
                    ...VALID_BODY,
                    taggingPublicKey: "0xZZZZ",
                });
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toBe("Validation failed");
            });
        });
        describe("when keyId contains invalid base64 characters", () => {
            it("should respond 400 with validation failed error", async () => {
                const res = await post(prodBaseUrl, {
                    ...VALID_BODY,
                    keyId: "invalid-base64!!!@#$",
                });
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toBe("Validation failed");
                expect(body.details.some((d) => d.message.includes("Invalid keyId"))).toBe(true);
            });
        });
        describe("when keyId is excessively long", () => {
            it("should respond 400 with validation failed error", async () => {
                const res = await post(prodBaseUrl, { ...VALID_BODY, keyId: "A".repeat(257) });
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toBe("Validation failed");
                expect(body.details.some((d) => d.message.includes("Invalid keyId"))).toBe(true);
            });
        });
        describe("when attestation contains invalid base64 characters", () => {
            it("should respond 400 with validation failed error", async () => {
                const res = await post(prodBaseUrl, {
                    ...VALID_BODY,
                    attestation: "not-valid-base64!!!",
                });
                expect(res.status).toBe(400);
                const body = await res.json();
                expect(body.error).toBe("Validation failed");
                expect(body.details.some((d) => d.message.includes("Invalid attestation"))).toBe(true);
            });
        });
    });
    // ── Valid fields ────────────────────────────────────────────────────────
    describe("given all fields are valid", () => {
        // ── Test mode ─────────────────────────────────────────────────────
        describe("given config.IS_TEST_MODE is true", () => {
            describe("when appAttestStore.register succeeds", () => {
                beforeEach(() => {
                    mockRegister.mockResolvedValue(undefined);
                });
                it("should register with dummy public key and taggingPublicKey", async () => {
                    await post(testBaseUrl, VALID_BODY);
                    expect(mockRegister).toHaveBeenCalledWith(TEST_KEY_ID, "04" + "00".repeat(64), TEST_TAGGING_KEY);
                });
                it("should not call appAttestVerifier.verifyAttestation", async () => {
                    await post(testBaseUrl, VALID_BODY);
                    expect(mockVerifyAttestation).not.toHaveBeenCalled();
                });
                it("should respond 201 with keyId", async () => {
                    const res = await post(testBaseUrl, VALID_BODY);
                    expect(res.status).toBe(201);
                    const body = await res.json();
                    expect(body.keyId).toBe(TEST_KEY_ID);
                });
            });
            describe("when appAttestStore.register throws", () => {
                beforeEach(() => {
                    mockRegister.mockRejectedValue(new Error("unique violation"));
                });
                it("should respond 500 with the error message", async () => {
                    const res = await post(testBaseUrl, VALID_BODY);
                    expect(res.status).toBe(500);
                    const body = await res.json();
                    expect(body.error).toBe("unique violation");
                });
            });
        });
        // ── Production mode ───────────────────────────────────────────────
        describe("given config.IS_TEST_MODE is false", () => {
            describe("when appAttestVerifier.verifyAttestation returns null", () => {
                beforeEach(() => {
                    mockVerifyAttestation.mockResolvedValue(null);
                });
                it("should respond 401 with attestation failed error", async () => {
                    const res = await post(prodBaseUrl, VALID_BODY);
                    expect(res.status).toBe(401);
                    const body = await res.json();
                    expect(body.error).toContain("Attestation verification failed");
                });
            });
            describe("when appAttestVerifier.verifyAttestation throws", () => {
                beforeEach(() => {
                    mockVerifyAttestation.mockRejectedValue(new Error("cbor parse error"));
                });
                it("should respond 500 with the error message", async () => {
                    const res = await post(prodBaseUrl, VALID_BODY);
                    expect(res.status).toBe(500);
                    const body = await res.json();
                    expect(body.error).toBe("cbor parse error");
                });
            });
            describe("when appAttestVerifier.verifyAttestation returns a result", () => {
                beforeEach(() => {
                    mockVerifyAttestation.mockResolvedValue({ publicKey: VERIFIED_PUB_KEY });
                });
                describe("when appAttestStore.register succeeds", () => {
                    beforeEach(() => {
                        mockRegister.mockResolvedValue(undefined);
                    });
                    it("should call verifyAttestation with correct clientDataHash", async () => {
                        await post(prodBaseUrl, VALID_BODY);
                        const expectedHash = createHash("sha256")
                            .update(`${TEST_L2}:${TEST_TAGGING_KEY}`, "utf-8")
                            .digest("hex");
                        expect(mockVerifyAttestation).toHaveBeenCalledWith(TEST_ATTESTATION, expectedHash, TEST_KEY_ID);
                    });
                    it("should register with the verified public key and taggingPublicKey", async () => {
                        await post(prodBaseUrl, VALID_BODY);
                        expect(mockRegister).toHaveBeenCalledWith(TEST_KEY_ID, VERIFIED_PUB_KEY, TEST_TAGGING_KEY);
                    });
                    it("should respond 201 with keyId", async () => {
                        const res = await post(prodBaseUrl, VALID_BODY);
                        expect(res.status).toBe(201);
                        const body = await res.json();
                        expect(body.keyId).toBe(TEST_KEY_ID);
                    });
                });
                describe("when appAttestStore.register throws", () => {
                    beforeEach(() => {
                        mockRegister.mockRejectedValue(new Error("fk constraint"));
                    });
                    it("should respond 500 with the error message", async () => {
                        const res = await post(prodBaseUrl, VALID_BODY);
                        expect(res.status).toBe(500);
                        const body = await res.json();
                        expect(body.error).toBe("fk constraint");
                    });
                });
            });
        });
    });
});
//# sourceMappingURL=attestKey.test.js.map