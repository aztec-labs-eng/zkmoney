/**
 * PgUserStore integration tests.
 *
 * Requires a running Postgres instance. Set DATABASE_URL or defaults to:
 *   postgres://postgres:postgres@localhost:5432/ens_gateway_test
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { PgUserStore } from "../../src/stores/PgUserStore.js";
import { setupTestDb, truncateAll, teardownTestDb, getPool } from "./pgTestHelper.js";
// ── Test constants ──────────────────────────────────────────────────────────
const ALICE_TPK = "0x" + "a1".repeat(32);
const BOB_TPK = "0x" + "b1".repeat(32);
const CAROL_TPK = "0x" + "c1".repeat(32);
const ALICE_ADDR = "0x" + "aa".repeat(32);
const BOB_ADDR = "0x" + "bb".repeat(32);
const CAROL_ADDR = "0x" + "cc".repeat(32);
const ROLLUP_A = "rollup-a";
const ROLLUP_B = "rollup-b";
// ── Setup ───────────────────────────────────────────────────────────────────
let store;
beforeAll(async () => {
    await setupTestDb();
    store = new PgUserStore(getPool());
});
afterAll(async () => {
    await teardownTestDb();
});
beforeEach(async () => {
    await truncateAll();
});
// ── Users table tests ───────────────────────────────────────────────────────
describe("users table — identity anchored on tagging public key", () => {
    it("registers a user and retrieves by tag and owner", async () => {
        await store.register("alice", ALICE_TPK, ALICE_ADDR, ROLLUP_A);
        const tagStatus = await store.getTagStatus("alice");
        expect(tagStatus).toBeDefined();
        expect(tagStatus.taggingPublicKey).toBe(ALICE_TPK);
        expect(tagStatus.status).toBe("active");
        const resolution = await store.resolveTag("alice", ROLLUP_A);
        expect(resolution).toBeDefined();
        expect(resolution.l2Address).toBe(ALICE_ADDR);
        expect(resolution.rollupId).toBe(ROLLUP_A);
        expect(resolution.taggingPublicKey).toBe(ALICE_TPK);
        const owner = await store.getByOwner(ALICE_ADDR);
        expect(owner).toBeDefined();
        expect(owner.tag).toBe("alice");
        expect(owner.taggingPublicKey).toBe(ALICE_TPK);
        expect(owner.editCount).toBe(0);
    });
    it("tagging public key is unique — rejects duplicate identity", async () => {
        await store.register("alice", ALICE_TPK, ALICE_ADDR, ROLLUP_A);
        await expect(store.register("alice2", ALICE_TPK, BOB_ADDR, ROLLUP_A)).rejects.toThrow("account already has a tag");
    });
    it("stores stealth keys on the user record (shared across rollups)", async () => {
        const spendingKey = "0x02" + "ab".repeat(32);
        const viewingKey = "xprv...";
        await store.register("alice", ALICE_TPK, ALICE_ADDR, ROLLUP_A, {
            spendingPublicKey: spendingKey,
            viewingKeyNodeXpriv: viewingKey,
        });
        const resA = await store.resolveTag("alice", ROLLUP_A);
        expect(resA.spendingPublicKey).toBe(spendingKey);
        expect(resA.viewingKeyNodeXpriv).toBe(viewingKey);
        // Register on a second rollup — stealth keys are the same
        await store.registerL2Address(ALICE_TPK, "0x" + "dd".repeat(32), ROLLUP_B);
        const resB = await store.resolveTag("alice", ROLLUP_B);
        expect(resB.spendingPublicKey).toBe(spendingKey);
        expect(resB.viewingKeyNodeXpriv).toBe(viewingKey);
    });
});
// ── name_bindings table tests ───────────────────────────────────────────────
describe("name_bindings — tag registration and updates", () => {
    it("rejects registering a tag that is already active", async () => {
        await store.register("alice", ALICE_TPK, ALICE_ADDR, ROLLUP_A);
        await expect(store.register("alice", BOB_TPK, BOB_ADDR, ROLLUP_A)).rejects.toThrow("tag already taken");
    });
    it("should not be able to register the same tag (alice) on a different rollup", async () => {
        await store.register("alice", ALICE_TPK, ALICE_ADDR, ROLLUP_A);
        await expect(store.register("alice", BOB_TPK, BOB_ADDR, ROLLUP_B)).rejects.toThrow("tag already taken");
    });
    it("retires old tag and creates new one on update", async () => {
        await store.register("alice", ALICE_TPK, ALICE_ADDR, ROLLUP_A);
        await store.updateTag("alice", "alice2", ALICE_TPK);
        // Old tag is retired with successor
        const oldTag = await store.getTagStatus("alice");
        expect(oldTag).toBeDefined();
        expect(oldTag.status).toBe("retired");
        expect(oldTag.successor).toBe("alice2");
        // New tag is active
        const newTag = await store.getTagStatus("alice2");
        expect(newTag).toBeDefined();
        expect(newTag.status).toBe("active");
        // Resolution works with new tag
        const resolution = await store.resolveTag("alice2", ROLLUP_A);
        expect(resolution).toBeDefined();
        expect(resolution.l2Address).toBe(ALICE_ADDR);
        // Owner record reflects update
        const owner = await store.getByOwner(ALICE_ADDR);
        expect(owner.tag).toBe("alice2");
        expect(owner.previousTag).toBe("alice");
        expect(owner.editCount).toBe(1);
    });
    it("enforces edit limit — rejects second tag update", async () => {
        await store.register("alice", ALICE_TPK, ALICE_ADDR, ROLLUP_A);
        await store.updateTag("alice", "alice2", ALICE_TPK);
        await expect(store.updateTag("alice2", "alice3", ALICE_TPK)).rejects.toThrow("edit limit reached");
    });
    it("retired tag cannot be re-registered by another user", async () => {
        await store.register("alice", ALICE_TPK, ALICE_ADDR, ROLLUP_A);
        await store.updateTag("alice", "alice2", ALICE_TPK);
        await expect(store.register("alice", BOB_TPK, BOB_ADDR, ROLLUP_A)).rejects.toThrow("tag already taken");
    });
    it("rejects update when oldTag does not match current tag", async () => {
        await store.register("alice", ALICE_TPK, ALICE_ADDR, ROLLUP_A);
        await expect(store.updateTag("wrong-tag", "alice2", ALICE_TPK)).rejects.toThrow("tag does not belong to this account");
    });
    it("rejects update for nonexistent user", async () => {
        await expect(store.updateTag("alice", "alice2", ALICE_TPK)).rejects.toThrow("tag does not belong to this account");
    });
    it("resolving a retired tag returns undefined", async () => {
        await store.register("alice", ALICE_TPK, ALICE_ADDR, ROLLUP_A);
        await store.updateTag("alice", "alice2", ALICE_TPK);
        const resolution = await store.resolveTag("alice", ROLLUP_A);
        expect(resolution).toBeUndefined();
    });
    it("hasTag returns true for both active and retired tags", async () => {
        await store.register("alice", ALICE_TPK, ALICE_ADDR, ROLLUP_A);
        await store.updateTag("alice", "alice2", ALICE_TPK);
        expect(await store.hasTag("alice")).toBe(true);
        expect(await store.hasTag("alice2")).toBe(true);
        expect(await store.hasTag("nonexistent")).toBe(false);
    });
    it("concurrent register race — only one wins", async () => {
        const p1 = store.register("alice", ALICE_TPK, ALICE_ADDR, ROLLUP_A);
        const p2 = store.register("alice", BOB_TPK, BOB_ADDR, ROLLUP_A);
        const results = await Promise.allSettled([p1, p2]);
        const fulfilled = results.filter((r) => r.status === "fulfilled");
        const rejected = results.filter((r) => r.status === "rejected");
        expect(fulfilled).toHaveLength(1);
        expect(rejected).toHaveLength(1);
    });
    it("getCount returns number of active tags", async () => {
        expect(await store.getCount()).toBe(0);
        await store.register("alice", ALICE_TPK, ALICE_ADDR, ROLLUP_A);
        expect(await store.getCount()).toBe(1);
        await store.register("bob", BOB_TPK, BOB_ADDR, ROLLUP_A);
        expect(await store.getCount()).toBe(2);
        await store.updateTag("alice", "alice2", ALICE_TPK);
        expect(await store.getCount()).toBe(2);
    });
});
// ── l2_bindings table tests ─────────────────────────────────────────────────
describe("l2_bindings — multi-rollup L2 address management", () => {
    it("resolves to different addresses on different rollups", async () => {
        const addrB = "0x" + "dd".repeat(32);
        await store.register("alice", ALICE_TPK, ALICE_ADDR, ROLLUP_A);
        await store.registerL2Address(ALICE_TPK, addrB, ROLLUP_B);
        const resA = await store.resolveTag("alice", ROLLUP_A);
        expect(resA.l2Address).toBe(ALICE_ADDR);
        expect(resA.rollupId).toBe(ROLLUP_A);
        const resB = await store.resolveTag("alice", ROLLUP_B);
        expect(resB.l2Address).toBe(addrB);
        expect(resB.rollupId).toBe(ROLLUP_B);
    });
    it("returns undefined when user has no address on the requested rollup", async () => {
        await store.register("alice", ALICE_TPK, ALICE_ADDR, ROLLUP_A);
        const res = await store.resolveTag("alice", ROLLUP_B);
        expect(res).toBeUndefined();
    });
    it("registerL2Address updates existing rollup binding", async () => {
        await store.register("alice", ALICE_TPK, ALICE_ADDR, ROLLUP_A);
        const newAddr = "0x" + "ee".repeat(32);
        await store.registerL2Address(ALICE_TPK, newAddr, ROLLUP_A);
        const res = await store.resolveTag("alice", ROLLUP_A);
        expect(res.l2Address).toBe(newAddr);
        const oldOwner = await store.getByOwner(ALICE_ADDR);
        expect(oldOwner).toBeUndefined();
    });
    it("registerL2Address rejects unknown tagging public key", async () => {
        await expect(store.registerL2Address(ALICE_TPK, ALICE_ADDR, ROLLUP_A)).rejects.toThrow("user not found");
    });
    it("getByOwner returns the correct rollup context", async () => {
        const addrB = "0x" + "dd".repeat(32);
        await store.register("alice", ALICE_TPK, ALICE_ADDR, ROLLUP_A);
        await store.registerL2Address(ALICE_TPK, addrB, ROLLUP_B);
        const ownerA = await store.getByOwner(ALICE_ADDR);
        expect(ownerA.rollupId).toBe(ROLLUP_A);
        const ownerB = await store.getByOwner(addrB);
        expect(ownerB.rollupId).toBe(ROLLUP_B);
        expect(ownerA.tag).toBe("alice");
        expect(ownerB.tag).toBe("alice");
        expect(ownerA.taggingPublicKey).toBe(ALICE_TPK);
        expect(ownerB.taggingPublicKey).toBe(ALICE_TPK);
    });
});
// ── Core invariants ─────────────────────────────────────────────────────────
describe("core invariants", () => {
    it("tagging public key is the immutable identity — L2 address can change", async () => {
        await store.register("alice", ALICE_TPK, ALICE_ADDR, ROLLUP_A);
        const newAddr = "0x" + "ff".repeat(32);
        await store.registerL2Address(ALICE_TPK, newAddr, ROLLUP_A);
        const tagStatus = await store.getTagStatus("alice");
        expect(tagStatus.taggingPublicKey).toBe(ALICE_TPK);
        const resolution = await store.resolveTag("alice", ROLLUP_A);
        expect(resolution.l2Address).toBe(newAddr);
        expect(resolution.taggingPublicKey).toBe(ALICE_TPK);
    });
    it("tags are global — same tag resolves on any rollup the user is on", async () => {
        const addrB = "0x" + "dd".repeat(32);
        await store.register("alice", ALICE_TPK, ALICE_ADDR, ROLLUP_A);
        await store.registerL2Address(ALICE_TPK, addrB, ROLLUP_B);
        await store.updateTag("alice", "alice2", ALICE_TPK);
        expect(await store.resolveTag("alice", ROLLUP_A)).toBeUndefined();
        expect(await store.resolveTag("alice", ROLLUP_B)).toBeUndefined();
        const resA = await store.resolveTag("alice2", ROLLUP_A);
        expect(resA.l2Address).toBe(ALICE_ADDR);
        const resB = await store.resolveTag("alice2", ROLLUP_B);
        expect(resB.l2Address).toBe(addrB);
    });
    it("a stale tag must not resolve to an L2 address", async () => {
        await store.register("alice", ALICE_TPK, ALICE_ADDR, ROLLUP_A);
        await store.updateTag("alice", "alice2", ALICE_TPK);
        const resolution = await store.resolveTag("alice", ROLLUP_A);
        expect(resolution).toBeUndefined();
        const status = await store.getTagStatus("alice");
        expect(status.status).toBe("retired");
        expect(status.successor).toBe("alice2");
    });
    it("changing name does not change identity — L1 and L2 stay linked", async () => {
        const spendingKey = "0x02" + "ab".repeat(32);
        await store.register("alice", ALICE_TPK, ALICE_ADDR, ROLLUP_A, {
            spendingPublicKey: spendingKey,
        });
        await store.updateTag("alice", "alice2", ALICE_TPK);
        const resolution = await store.resolveTag("alice2", ROLLUP_A);
        expect(resolution.taggingPublicKey).toBe(ALICE_TPK);
        expect(resolution.spendingPublicKey).toBe(spendingKey);
        expect(resolution.l2Address).toBe(ALICE_ADDR);
    });
    it("name only affects discoverability — not identity", async () => {
        await store.register("alice", ALICE_TPK, ALICE_ADDR, ROLLUP_A);
        await store.register("bob", BOB_TPK, BOB_ADDR, ROLLUP_A);
        const aliceOwner = await store.getByOwner(ALICE_ADDR);
        const bobOwner = await store.getByOwner(BOB_ADDR);
        expect(aliceOwner.taggingPublicKey).toBe(ALICE_TPK);
        expect(bobOwner.taggingPublicKey).toBe(BOB_TPK);
        expect(aliceOwner.userId).not.toBe(bobOwner.userId);
    });
});
//# sourceMappingURL=pgUserStore.test.js.map