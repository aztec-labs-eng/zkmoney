/**
 * PgAppAttestStore integration tests.
 *
 * Requires a running Postgres instance. Set DATABASE_URL or defaults to:
 *   postgres://postgres:postgres@localhost:5432/ens_gateway_test
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import { PgAppAttestStore } from "../../src/stores/PgAppAttestStore.js"
import { setupTestDb, truncateAll, teardownTestDb, getPool } from "./pgTestHelper.js"

// ── Test constants ──────────────────────────────────────────────────────────

const ALICE_TPK = "0x" + "a1".repeat(32)
const BOB_TPK = "0x" + "b1".repeat(32)

// ── Setup ───────────────────────────────────────────────────────────────────

let attestStore: PgAppAttestStore

/** Insert a user directly and return its UUID. */
async function insertUser(taggingPublicKey: string): Promise<string> {
  const result = await getPool().query(
    `INSERT INTO users (tagging_public_key) VALUES ($1) RETURNING id`,
    [taggingPublicKey],
  )
  return result.rows[0].id
}

beforeAll(async () => {
  await setupTestDb()
  attestStore = new PgAppAttestStore(getPool())
})

afterAll(async () => {
  await teardownTestDb()
})

beforeEach(async () => {
  await truncateAll()
})

// ── Tests ───────────────────────────────────────────────────────────────────

describe("PgAppAttestStore", () => {
  describe("register and lookup", () => {
    it("registers an attest key and retrieves it", async () => {
      const userId = await insertUser(ALICE_TPK)
      await attestStore.register("key-1", "04aabb...", userId)

      const record = await attestStore.getByKeyId("key-1")
      expect(record).toBeDefined()
      expect(record!.publicKey).toBe("04aabb...")
      expect(record!.userId).toBe(userId)
      expect(record!.counter).toBe(0)
    })

    it("returns undefined for unknown keyId", async () => {
      const record = await attestStore.getByKeyId("nonexistent")
      expect(record).toBeUndefined()
    })
  })

  describe("hasKeyId", () => {
    it("returns true for registered key", async () => {
      const userId = await insertUser(ALICE_TPK)
      await attestStore.register("key-1", "04aabb...", userId)

      expect(await attestStore.hasKeyId("key-1")).toBe(true)
      expect(await attestStore.hasKeyId("key-2")).toBe(false)
    })
  })

  describe("hasUser", () => {
    it("returns true when user has attested keys", async () => {
      const aliceId = await insertUser(ALICE_TPK)
      const bobId = await insertUser(BOB_TPK)

      await attestStore.register("key-1", "04aabb...", aliceId)

      expect(await attestStore.hasUser(aliceId)).toBe(true)
      expect(await attestStore.hasUser(bobId)).toBe(false)
    })

    it("returns true when user has multiple attested keys (multiple devices)", async () => {
      const userId = await insertUser(ALICE_TPK)
      await attestStore.register("key-1", "04aabb...", userId)
      await attestStore.register("key-2", "04ccdd...", userId)

      expect(await attestStore.hasUser(userId)).toBe(true)

      const r1 = await attestStore.getByKeyId("key-1")
      const r2 = await attestStore.getByKeyId("key-2")
      expect(r1!.userId).toBe(userId)
      expect(r2!.userId).toBe(userId)
      expect(r1!.publicKey).not.toBe(r2!.publicKey)
    })
  })

  describe("counter management", () => {
    it("updates counter and persists it", async () => {
      const userId = await insertUser(ALICE_TPK)
      await attestStore.register("key-1", "04aabb...", userId)

      await attestStore.updateCounter("key-1", 5)
      const record = await attestStore.getByKeyId("key-1")
      expect(record!.counter).toBe(5)

      await attestStore.updateCounter("key-1", 10)
      const updated = await attestStore.getByKeyId("key-1")
      expect(updated!.counter).toBe(10)
    })

    it("rejects counter update for unknown keyId", async () => {
      await expect(
        attestStore.updateCounter("nonexistent", 1),
      ).rejects.toThrow("No record for keyId nonexistent")
    })
  })

  describe("upsert behavior", () => {
    it("re-registering the same keyId updates the public key", async () => {
      const userId = await insertUser(ALICE_TPK)
      await attestStore.register("key-1", "04aabb...", userId)
      await attestStore.register("key-1", "04eeff...", userId)

      const record = await attestStore.getByKeyId("key-1")
      expect(record!.publicKey).toBe("04eeff...")
    })
  })

  describe("foreign key constraint", () => {
    it("rejects registering an attest key for a nonexistent user", async () => {
      const fakeUserId = "00000000-0000-0000-0000-000000000000"
      await expect(
        attestStore.register("key-1", "04aabb...", fakeUserId),
      ).rejects.toThrow()
    })
  })
})
