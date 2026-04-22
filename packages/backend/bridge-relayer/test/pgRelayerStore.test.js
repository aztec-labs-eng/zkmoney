/**
 * PgRelayerStore integration tests.
 *
 * Requires a running Postgres instance. Configure via environment variables:
 *   DATABASE_URL=postgres://user:pass@host:port/db
 * or defaults to:
 *   postgres://postgres:postgres@localhost:5432/bridge_relayer_test
 *
 * The test suite creates and drops the schema tables on each run, so it is
 * safe to run against a dedicated test database.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import pg from "pg";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { AztecAddress } from "@aztec/stdlib/aztec-address";
import { PgRelayerStore } from "../src/db/PgRelayerStore.js";
const { Pool } = pg;
// ── Test database helpers ────────────────────────────────────────────────────
const TEST_DB_URL = process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/bridge_relayer_test";
let pool;
async function setupTestDb() {
    pool = new Pool({ connectionString: TEST_DB_URL });
    // Drop existing tables so the schema is always fresh
    await pool.query(`
    DROP TABLE IF EXISTS relayer_jobs CASCADE;
    DROP TABLE IF EXISTS user_registrations CASCADE;
    DROP TABLE IF EXISTS schema_migrations CASCADE;
  `);
    // Run the migration SQL directly
    const migrationsDir = path.join(import.meta.dirname, "../src/db/migrations");
    const migrationFiles = fs
        .readdirSync(migrationsDir)
        .filter((f) => f.endsWith(".sql"))
        .sort();
    for (const file of migrationFiles) {
        const sql = fs.readFileSync(path.join(migrationsDir, file), "utf-8");
        await pool.query(sql);
    }
    return pool;
}
async function truncateAll() {
    await pool.query("TRUNCATE relayer_jobs, user_registrations");
}
async function teardownTestDb() {
    await pool.query(`
    DROP TABLE IF EXISTS relayer_jobs CASCADE;
    DROP TABLE IF EXISTS user_registrations CASCADE;
    DROP TABLE IF EXISTS schema_migrations CASCADE;
  `);
    await pool.end();
}
// ── Test fixtures ─────────────────────────────────────────────────────────────
const ALICE_EOA = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const BOB_EOA = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
// A valid 32-byte AztecAddress in hex form
const ALICE_AZTEC = AztecAddress.fromBigInt(0x1111111111111111111111111111111111111111111111111111111111111111n);
const BOB_AZTEC = AztecAddress.fromBigInt(0x2222222222222222222222222222222222222222222222222222222222222222n);
function makeUser(overrides) {
    return {
        recipient: ALICE_AZTEC,
        depositEOA: ALICE_EOA,
        derivationIndex: 0n,
        ...overrides,
    };
}
function makeSweepJob(overrides) {
    const now = Date.now();
    return {
        id: `sweep-${now}`,
        type: "sweep",
        status: "pending",
        params: {
            salt: "0xaaaa",
            recipientHash: "0xbbbb",
            refundAddress: ALICE_EOA,
            recipient: ALICE_AZTEC.toString(),
            sharedSecret: "0xcccc",
            stealthTag: "0xdddd",
            nonce: "12345",
        },
        createdAt: now,
        updatedAt: now,
        ...overrides,
    };
}
function makeWithdrawJob(overrides) {
    const now = Date.now();
    return {
        id: `withdraw-${now}`,
        type: "withdraw",
        status: "pending",
        params: {
            blockNumber: 42,
            amount: "100000000000000000000", // 100 tokens as string
            recipient: BOB_EOA,
            l2TxHash: "0xdeadbeef",
        },
        createdAt: now,
        updatedAt: now,
        ...overrides,
    };
}
// ── Setup ─────────────────────────────────────────────────────────────────────
let store;
beforeAll(async () => {
    await setupTestDb();
    store = new PgRelayerStore(pool);
});
afterAll(async () => {
    await teardownTestDb();
});
beforeEach(async () => {
    await truncateAll();
});
// ── User registration tests ───────────────────────────────────────────────────
describe("user registrations", () => {
    it("happy path: registerUser stores and getUser retrieves by EOA", async () => {
        const user = makeUser();
        await store.registerUser(user);
        const retrieved = await store.getUser(ALICE_EOA);
        expect(retrieved).toBeDefined();
        expect(retrieved.depositEOA.toLowerCase()).toBe(ALICE_EOA.toLowerCase());
        expect(retrieved.recipient.toString()).toBe(ALICE_AZTEC.toString());
        expect(retrieved.derivationIndex).toBe(0n);
    });
    it("happy path: listUsers returns all registered users", async () => {
        await store.registerUser(makeUser({ depositEOA: ALICE_EOA, recipient: ALICE_AZTEC }));
        await store.registerUser(makeUser({ depositEOA: BOB_EOA, recipient: BOB_AZTEC }));
        const users = await store.listUsers();
        expect(users).toHaveLength(2);
        const eoas = users.map((u) => u.depositEOA.toLowerCase());
        expect(eoas).toContain(ALICE_EOA.toLowerCase());
        expect(eoas).toContain(BOB_EOA.toLowerCase());
    });
    it("edge case: getUser with non-existent EOA returns undefined", async () => {
        const result = await store.getUser("0x1234567890123456789012345678901234567890");
        expect(result).toBeUndefined();
    });
    it("edge case: registerUser same EOA twice is idempotent (upsert)", async () => {
        await store.registerUser(makeUser({ derivationIndex: 1n }));
        // Second call with a different recipient — should overwrite
        await store.registerUser(makeUser({ derivationIndex: 2n, recipient: BOB_AZTEC }));
        const users = await store.listUsers();
        expect(users).toHaveLength(1);
        const user = await store.getUser(ALICE_EOA);
        expect(user.derivationIndex).toBe(2n);
        expect(user.recipient.toString()).toBe(BOB_AZTEC.toString());
    });
    it("edge case: case-insensitive EOA lookup — mixed-case input matches stored lowercase", async () => {
        // Store with a lowercase EOA (registerUser normalizes)
        await store.registerUser(makeUser());
        // Lookup with mixed case — should still find it
        const mixedCase = "0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
        const retrieved = await store.getUser(mixedCase);
        expect(retrieved).toBeDefined();
        expect(retrieved.depositEOA.toLowerCase()).toBe(ALICE_EOA.toLowerCase());
    });
    it("happy path: AztecAddress with non-trivial bigint value round-trips correctly", async () => {
        const bigAddress = AztecAddress.fromBigInt(0x0f1e2d3c4b5a6978879665544332211000ffeeddccbbaa9988776655443322n);
        await store.registerUser(makeUser({ recipient: bigAddress }));
        const retrieved = await store.getUser(ALICE_EOA);
        expect(retrieved.recipient.toString()).toBe(bigAddress.toString());
    });
});
// ── Job store tests ───────────────────────────────────────────────────────────
describe("job store — sweep jobs", () => {
    it("happy path: addJob stores and getJob retrieves by ID", async () => {
        const job = makeSweepJob();
        await store.addJob(job);
        const retrieved = await store.getJob(job.id);
        expect(retrieved).toBeDefined();
        expect(retrieved.id).toBe(job.id);
        expect(retrieved.type).toBe("sweep");
        expect(retrieved.status).toBe("pending");
        expect(retrieved.phase).toBeUndefined();
        expect(retrieved.error).toBeUndefined();
    });
    it("happy path: sweep job params round-trip correctly", async () => {
        const job = makeSweepJob();
        await store.addJob(job);
        const retrieved = await store.getJob(job.id);
        expect(retrieved.params).toEqual(job.params);
    });
    it("happy path: updateJob changes status and phase", async () => {
        const job = makeSweepJob();
        await store.addJob(job);
        await store.updateJob(job.id, { status: "running", phase: "sweeping" });
        const updated = await store.getJob(job.id);
        expect(updated.status).toBe("running");
        expect(updated.phase).toBe("sweeping");
    });
    it("happy path: updateJob changes phase from sweeping to claiming", async () => {
        const job = makeSweepJob();
        await store.addJob(job);
        await store.updateJob(job.id, { status: "running", phase: "sweeping" });
        await store.updateJob(job.id, { phase: "claiming" });
        const updated = await store.getJob(job.id);
        expect(updated.phase).toBe("claiming");
        expect(updated.status).toBe("running"); // unchanged
    });
    it("happy path: updateJob sets result on completion", async () => {
        const job = makeSweepJob();
        await store.addJob(job);
        const result = { txHash: "0xresult", success: true };
        await store.updateJob(job.id, { status: "done", result });
        const updated = await store.getJob(job.id);
        expect(updated.status).toBe("done");
        expect(updated.result).toEqual(result);
    });
    it("happy path: updateJob sets error on failure", async () => {
        const job = makeSweepJob();
        await store.addJob(job);
        await store.updateJob(job.id, { status: "failed", error: "sweep reverted" });
        const updated = await store.getJob(job.id);
        expect(updated.status).toBe("failed");
        expect(updated.error).toBe("sweep reverted");
    });
    it("edge case: getJob with non-existent ID returns undefined", async () => {
        const result = await store.getJob("nonexistent-id");
        expect(result).toBeUndefined();
    });
    it("edge case: updateJob on non-existent ID is a no-op (does not throw)", async () => {
        await expect(store.updateJob("nonexistent-id", { status: "done" })).resolves.not.toThrow();
    });
});
describe("job store — withdraw jobs", () => {
    it("happy path: addJob stores and getJob retrieves a withdraw job", async () => {
        const job = makeWithdrawJob();
        await store.addJob(job);
        const retrieved = await store.getJob(job.id);
        expect(retrieved).toBeDefined();
        expect(retrieved.type).toBe("withdraw");
        expect(retrieved.status).toBe("pending");
    });
    it("happy path: withdraw job params round-trip correctly", async () => {
        const job = makeWithdrawJob();
        await store.addJob(job);
        const retrieved = await store.getJob(job.id);
        expect(retrieved.params).toEqual(job.params);
    });
});
describe("job store — bigint round-trip", () => {
    it("happy path: job result containing bigint values round-trips correctly", async () => {
        const job = makeSweepJob();
        await store.addJob(job);
        const bigintResult = {
            amount: 999999999999999999999n,
            blockNumber: 12345n,
            nested: { value: 42n },
        };
        await store.updateJob(job.id, { status: "done", result: bigintResult });
        const updated = await store.getJob(job.id);
        expect(updated.result).toEqual(bigintResult);
        // Explicitly verify the type is restored as bigint (not string)
        const result = updated.result;
        expect(typeof result.amount).toBe("bigint");
        expect(result.amount).toBe(999999999999999999999n);
        expect(result.blockNumber).toBe(12345n);
        expect(result.nested.value).toBe(42n);
    });
});
describe("job store — listJobs", () => {
    it("happy path: listJobs returns all jobs", async () => {
        const sweep = makeSweepJob();
        const withdraw = makeWithdrawJob();
        await store.addJob(sweep);
        await store.addJob(withdraw);
        const jobs = await store.listJobs();
        expect(jobs).toHaveLength(2);
        const ids = jobs.map((j) => j.id);
        expect(ids).toContain(sweep.id);
        expect(ids).toContain(withdraw.id);
    });
    it("happy path: listJobs returns empty array when no jobs exist", async () => {
        const jobs = await store.listJobs();
        expect(jobs).toHaveLength(0);
    });
    it("happy path: listJobs preserves full job state including status and phase", async () => {
        const job = makeSweepJob();
        await store.addJob(job);
        await store.updateJob(job.id, { status: "running", phase: "claiming" });
        const jobs = await store.listJobs();
        expect(jobs).toHaveLength(1);
        expect(jobs[0].status).toBe("running");
        expect(jobs[0].phase).toBe("claiming");
    });
});
describe("data survival across pool reconnection", () => {
    it("data written through one store instance is readable from another store on the same pool", async () => {
        const user = makeUser({ derivationIndex: 7n });
        const job = makeSweepJob();
        // Write via the main store instance
        await store.registerUser(user);
        await store.addJob(job);
        // Create a second store instance pointing to the same pool
        const store2 = new PgRelayerStore(pool);
        const retrievedUser = await store2.getUser(ALICE_EOA);
        expect(retrievedUser).toBeDefined();
        expect(retrievedUser.derivationIndex).toBe(7n);
        const retrievedJob = await store2.getJob(job.id);
        expect(retrievedJob).toBeDefined();
        expect(retrievedJob.type).toBe("sweep");
    });
});
//# sourceMappingURL=pgRelayerStore.test.js.map