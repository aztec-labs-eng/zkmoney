/**
 * PgAppAttestStore integration tests.
 *
 * Requires a running Postgres instance. Set DATABASE_URL or defaults to:
 *   postgres://postgres:postgres@localhost:5432/ens_gateway_test
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { PgAppAttestStore } from "../../src/stores/PgAppAttestStore.js";
import { setupTestDb, truncateAll, teardownTestDb, getPool } from "./pgTestHelper.js";
// ── Test constants ──────────────────────────────────────────────────────────
const ALICE_TPK = "0x" + "a1".repeat(32);
const BOB_TPK = "0x" + "b1".repeat(32);
// ── Setup ───────────────────────────────────────────────────────────────────
let attestStore;
beforeAll(async () => {
    await setupTestDb();
    attestStore = new PgAppAttestStore(getPool());
});
afterAll(async () => {
    await teardownTestDb();
});
beforeEach(async () => {
    await truncateAll();
});
// ── Tests ───────────────────────────────────────────────────────────────────
describe("PgAppAttestStore", () => {
    describe("register and lookup", () => {
        it("registers an attest key and retrieves it", async () => {
            await attestStore.register("key-1", "04aabb...", ALICE_TPK);
            const record = await attestStore.getByKeyId("key-1");
            expect(record).toBeDefined();
            expect(record.publicKey).toBe("04aabb...");
            expect(record.taggingPublicKey).toBe(ALICE_TPK);
            expect(record.counter).toBe(0);
        });
        it("returns undefined for unknown keyId", async () => {
            const record = await attestStore.getByKeyId("nonexistent");
            expect(record).toBeUndefined();
        });
    });
    describe("hasKeyId", () => {
        it("returns true for registered key", async () => {
            await attestStore.register("key-1", "04aabb...", ALICE_TPK);
            expect(await attestStore.hasKeyId("key-1")).toBe(true);
            expect(await attestStore.hasKeyId("key-2")).toBe(false);
        });
    });
    describe("hasTaggingKey", () => {
        it("returns true when tagging key has attested keys", async () => {
            await attestStore.register("key-1", "04aabb...", ALICE_TPK);
            expect(await attestStore.hasTaggingKey(ALICE_TPK)).toBe(true);
            expect(await attestStore.hasTaggingKey(BOB_TPK)).toBe(false);
        });
        it("returns true when tagging key has multiple attested keys (multiple devices)", async () => {
            await attestStore.register("key-1", "04aabb...", ALICE_TPK);
            await attestStore.register("key-2", "04ccdd...", ALICE_TPK);
            expect(await attestStore.hasTaggingKey(ALICE_TPK)).toBe(true);
            const r1 = await attestStore.getByKeyId("key-1");
            const r2 = await attestStore.getByKeyId("key-2");
            expect(r1.taggingPublicKey).toBe(ALICE_TPK);
            expect(r2.taggingPublicKey).toBe(ALICE_TPK);
            expect(r1.publicKey).not.toBe(r2.publicKey);
        });
    });
    describe("counter management", () => {
        it("updates counter and persists it", async () => {
            await attestStore.register("key-1", "04aabb...", ALICE_TPK);
            await attestStore.updateCounter("key-1", 5);
            const record = await attestStore.getByKeyId("key-1");
            expect(record.counter).toBe(5);
            await attestStore.updateCounter("key-1", 10);
            const updated = await attestStore.getByKeyId("key-1");
            expect(updated.counter).toBe(10);
        });
        it("rejects counter update for unknown keyId", async () => {
            await expect(attestStore.updateCounter("nonexistent", 1)).rejects.toThrow("No record for keyId nonexistent");
        });
    });
    describe("upsert behavior", () => {
        it("re-registering the same keyId updates the public key", async () => {
            await attestStore.register("key-1", "04aabb...", ALICE_TPK);
            await attestStore.register("key-1", "04eeff...", ALICE_TPK);
            const record = await attestStore.getByKeyId("key-1");
            expect(record.publicKey).toBe("04eeff...");
        });
    });
});
//# sourceMappingURL=pgAppAttestStore.test.js.map