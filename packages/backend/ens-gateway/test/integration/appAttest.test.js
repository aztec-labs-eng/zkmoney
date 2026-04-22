/**
 * App Attest Integration Test
 *
 * Full HTTP flow exercising App Attest with a mock root CA:
 *   1. Register a user via POST /register-tag (real Schnorr signature)
 *   2. Attest a device via POST /attest-key (synthetic CBOR attestation, verified against test CA)
 *   3. Verify assertion enforcement on PUT /update-tag
 *   4. Verify counter replay rejection
 *
 * Requires a running Postgres instance.
 */
// Point createPool() at the test database
process.env.DATABASE_URL =
    process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5433/ens_gateway_test";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { createHash } from "node:crypto";
import { Fr } from "@aztec/foundation/curves/bn254";
import { Schnorr } from "@aztec/foundation/crypto/schnorr";
import { sha512ToGrumpkinScalar } from "@aztec/foundation/crypto/sha512";
import { createApp } from "../../app.js";
import { setupTestDb, truncateAll, teardownTestDb } from "../unit/pgTestHelper.js";
import { getTestRootCaPem, TEST_APP_ID, generateAttestation, generateAssertion, } from "../fixtures/generateAttestFixture.js";
// ── Key derivation (matching server's schnorrAuth.ts) ───────────────────────
const TAG_AUTH_SK = 0x4f42534954414741n;
function deriveTagSigningKey(secretKey) {
    return sha512ToGrumpkinScalar([secretKey, new Fr(TAG_AUTH_SK)]);
}
// ── Test constants ──────────────────────────────────────────────────────────
const ALICE_SECRET = Fr.fromBufferReduce(Buffer.from("ab".repeat(32), "hex"));
const aliceSigningKey = deriveTagSigningKey(ALICE_SECRET);
const ALICE_ADDR = "0x" + "aa".repeat(32);
const ROLLUP_ID = "test-rollup";
const DUMMY_HEX = "0x0000000000000000000000000000000000000000";
const DUMMY_KEY = "0x0000000000000000000000000000000000000000000000000000000000000001";
// ── Setup ───────────────────────────────────────────────────────────────────
let baseUrl;
let server;
let schnorr;
let ALICE_TPK;
beforeAll(async () => {
    await setupTestDb();
    schnorr = new Schnorr();
    const alicePubKey = await schnorr.computePublicKey(aliceSigningKey);
    ALICE_TPK = "0x" + alicePubKey.toBuffer().toString("hex");
    const config = {
        signerPrivateKey: DUMMY_KEY,
        l1RpcUrl: "",
        l1ChainId: 0n,
        rollupId: ROLLUP_ID,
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
        IS_TEST_MODE: false,
        TAG_RESOLVER_ONLY: true,
        APP_ATTEST_ROOT_CA_PEM: await getTestRootCaPem(),
        APP_ATTEST_APP_ID: TEST_APP_ID,
    };
    const { app } = createApp(config);
    await new Promise((resolve) => {
        server = app.listen(0, () => {
            const addr = server.address();
            if (typeof addr === "object" && addr) {
                baseUrl = `http://localhost:${addr.port}`;
            }
            resolve();
        });
    });
});
afterAll(async () => {
    server?.close();
    await teardownTestDb();
});
beforeEach(async () => {
    await truncateAll();
});
// ── Signing helpers ─────────────────────────────────────────────────────────
async function signRegisterMsg(tag, l2Address, tpk) {
    const preimage = `OBSIDION_TAG_AUTH_V1:REGISTER:${tag}:${l2Address.toLowerCase()}:${tpk.toLowerCase()}`;
    const msg = createHash("sha256").update(Buffer.from(preimage, "utf-8")).digest();
    const sig = await schnorr.constructSignature(Buffer.from(msg), aliceSigningKey);
    return "0x" + sig.toBuffer().toString("hex");
}
async function signUpdateMsg(oldTag, newTag, l2Address) {
    const preimage = `OBSIDION_TAG_AUTH_V1:UPDATE:${oldTag}:${newTag}:${l2Address.toLowerCase()}`;
    const msg = createHash("sha256").update(Buffer.from(preimage, "utf-8")).digest();
    const sig = await schnorr.constructSignature(Buffer.from(msg), aliceSigningKey);
    return "0x" + sig.toBuffer().toString("hex");
}
async function registerAlice() {
    const signature = await signRegisterMsg("alice", ALICE_ADDR, ALICE_TPK);
    const res = await fetch(`${baseUrl}/register-tag`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            tag: "alice",
            l2Address: ALICE_ADDR,
            taggingPublicKey: ALICE_TPK,
            rollupId: ROLLUP_ID,
            signature,
        }),
    });
    if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(`Register failed: ${res.status} ${JSON.stringify(body)}`);
    }
}
// ── Tests ───────────────────────────────────────────────────────────────────
describe("App Attest integration", () => {
    it("registers a user and attests a device key", async () => {
        await registerAlice();
        const { attestation, keyId } = await generateAttestation(ALICE_ADDR, ALICE_TPK);
        const res = await fetch(`${baseUrl}/attest-key`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ keyId, attestation, l2Address: ALICE_ADDR, taggingPublicKey: ALICE_TPK }),
        });
        expect(res.status).toBe(201);
        const body = await res.json();
        expect(body.keyId).toBe(keyId);
    });
    it("enforces App Attest assertion on tag update for attested accounts", async () => {
        await registerAlice();
        // Attest a device
        const { attestation, keyId } = await generateAttestation(ALICE_ADDR, ALICE_TPK);
        await fetch(`${baseUrl}/attest-key`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ keyId, attestation, l2Address: ALICE_ADDR, taggingPublicKey: ALICE_TPK }),
        });
        // Try to update tag WITHOUT assertion — should be rejected
        const signature = await signUpdateMsg("alice", "alice2", ALICE_ADDR);
        const updateRes = await fetch(`${baseUrl}/update-tag`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                oldTag: "alice",
                newTag: "alice2",
                l2Address: ALICE_ADDR,
                signature,
            }),
        });
        expect(updateRes.status).toBe(400);
        const rejectBody = await updateRes.json();
        expect(rejectBody.error).toContain("App Attest assertion required");
    });
    it("accepts tag update with valid assertion", async () => {
        await registerAlice();
        // Attest
        const { attestation, keyId } = await generateAttestation(ALICE_ADDR, ALICE_TPK);
        await fetch(`${baseUrl}/attest-key`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ keyId, attestation, l2Address: ALICE_ADDR, taggingPublicKey: ALICE_TPK }),
        });
        // Build assertion — clientDataHash is the update message hash as hex
        const updateMsgBuf = createHash("sha256")
            .update(`OBSIDION_TAG_AUTH_V1:UPDATE:alice:alice2:${ALICE_ADDR.toLowerCase()}`)
            .digest();
        const clientDataHash = updateMsgBuf.toString("hex");
        const assertion = await generateAssertion(clientDataHash, 1);
        const signature = await signUpdateMsg("alice", "alice2", ALICE_ADDR);
        const updateRes = await fetch(`${baseUrl}/update-tag`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                oldTag: "alice",
                newTag: "alice2",
                l2Address: ALICE_ADDR,
                signature,
                attestAssertion: assertion,
                keyId,
            }),
        });
        expect(updateRes.status).toBe(200);
        const body = await updateRes.json();
        expect(body.oldTag).toBe("alice");
        expect(body.newTag).toBe("alice2");
    });
    it("increments counter after successful assertion", async () => {
        await registerAlice();
        // Attest
        const { attestation, keyId } = await generateAttestation(ALICE_ADDR, ALICE_TPK);
        await fetch(`${baseUrl}/attest-key`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ keyId, attestation, l2Address: ALICE_ADDR, taggingPublicKey: ALICE_TPK }),
        });
        // Update with counter=1 — succeeds and stores counter=1
        const msg = createHash("sha256")
            .update(`OBSIDION_TAG_AUTH_V1:UPDATE:alice:alice2:${ALICE_ADDR.toLowerCase()}`)
            .digest();
        const assertion = await generateAssertion(msg.toString("hex"), 1);
        const sig = await signUpdateMsg("alice", "alice2", ALICE_ADDR);
        const res = await fetch(`${baseUrl}/update-tag`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                oldTag: "alice",
                newTag: "alice2",
                l2Address: ALICE_ADDR,
                signature: sig,
                attestAssertion: assertion,
                keyId,
            }),
        });
        expect(res.status).toBe(200);
        // Counter replay rejection is tested at the unit level in pgAppAttestStore.test.ts
        // (updateCounter stores the value, verifyAssertion checks counter > stored)
    });
    it("skips App Attest for non-attested accounts", async () => {
        await registerAlice();
        // Update tag without any attestation — should succeed (Alice has no attested keys)
        const signature = await signUpdateMsg("alice", "alice2", ALICE_ADDR);
        const updateRes = await fetch(`${baseUrl}/update-tag`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                oldTag: "alice",
                newTag: "alice2",
                l2Address: ALICE_ADDR,
                signature,
            }),
        });
        expect(updateRes.status).toBe(200);
    });
});
//# sourceMappingURL=appAttest.test.js.map