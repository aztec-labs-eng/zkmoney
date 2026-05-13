/**
 * PgStealthAddressStore integration tests.
 *
 * Requires a running Postgres instance. Set DATABASE_URL or defaults to:
 *   postgres://postgres:postgres@localhost:5433/ens_gateway_test
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest"
import { PgStealthAddressStore } from "../../src/stores/PgStealthAddressStore.js"
import { setupTestDb, truncateAll, teardownTestDb, getPool } from "./pgTestHelper.js"
import type { StealthAddressRecord } from "../../src/stores/IStealthAddressStore.js"

// ── Test constants ──────────────────────────────────────────────────────────

const DEPOSIT_ADDR = "0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef" as `0x${string}`
const SALT = `0x${"ab".repeat(32)}` as `0x${string}`
const RECIPIENT_HASH = `0x${"cd".repeat(32)}` as `0x${string}`
const REFUND_ADDR = `0x${"ef".repeat(20)}` as `0x${string}`
const EPH_KEY = `0x${"04".repeat(33)}` as `0x${string}`
const SHARED_SECRET = `0x${"shared-secret-hex-value"}` as `0x${string}`
const RECIPIENT = `0x${"11".repeat(20)}` as `0x${string}`

function makeRecord(overrides: Partial<StealthAddressRecord> = {}): StealthAddressRecord {
  return {
    depositAddress: DEPOSIT_ADDR,
    salt: SALT,
    recipientHash: RECIPIENT_HASH,
    refundAddress: REFUND_ADDR,
    ephemeralPublicKey: EPH_KEY,
    sharedSecret: SHARED_SECRET,
    nonce: "0",
    recipient: RECIPIENT,
    username: "alice",
    status: "pending",
    createdAt: Date.now(),
    ...overrides,
  }
}

// ── Setup ───────────────────────────────────────────────────────────────────

let store: PgStealthAddressStore

beforeAll(async () => {
  await setupTestDb()
  store = new PgStealthAddressStore(getPool())
})

afterAll(async () => {
  await teardownTestDb()
})

beforeEach(async () => {
  await truncateAll()
})

// ── Tests ───────────────────────────────────────────────────────────────────

describe("PgStealthAddressStore", () => {
  describe("addAddress and getAddress", () => {
    it("inserts a record and retrieves it with correct field mapping", async () => {
      const now = Date.now()
      const record = makeRecord({ createdAt: now })
      await store.addAddress(record)

      const fetched = await store.getAddress(DEPOSIT_ADDR)
      expect(fetched).not.toBeNull()
      expect(fetched!.depositAddress).toBe(DEPOSIT_ADDR.toLowerCase())
      expect(fetched!.salt).toBe(SALT)
      expect(fetched!.recipientHash).toBe(RECIPIENT_HASH)
      expect(fetched!.refundAddress).toBe(REFUND_ADDR)
      expect(fetched!.ephemeralPublicKey).toBe(EPH_KEY)
      expect(fetched!.sharedSecret).toBe(SHARED_SECRET)
      expect(fetched!.nonce).toBe("0")
      expect(fetched!.recipient).toBe(RECIPIENT)
      expect(fetched!.username).toBe("alice")
      expect(fetched!.status).toBe("pending")
      expect(fetched!.retries).toBe(0)
      // createdAt round-trips through Postgres TIMESTAMPTZ — allow 1 second tolerance
      expect(Math.abs(fetched!.createdAt - now)).toBeLessThan(1000)
      // Phase D dropped `stealth_tag` — the row should not surface the field.
      expect("stealthTag" in fetched!).toBe(false)
    })

    it("does not surface a stealth_tag column on the underlying row (Phase D migration 004)", async () => {
      // Probes the schema directly — the migration must have dropped the
      // column. Catches the "TS types updated but SQL migration missing"
      // failure mode where a Phase B/C deploy would still create new rows
      // with a NOT NULL `stealth_tag` and break inserts at runtime.
      const { rows } = await getPool().query(
        `SELECT column_name FROM information_schema.columns
         WHERE table_name = 'stealth_addresses' AND column_name = 'stealth_tag'`,
      )
      expect(rows).toHaveLength(0)
    })
  })

  describe("nextNonce", () => {
    it("returns 0n for a new username with no records", async () => {
      const nonce = await store.nextNonce("bob")
      expect(nonce).toBe(0n)
    })

    it("increments nonce on subsequent inserts", async () => {
      await store.addAddress(makeRecord({ nonce: "0", depositAddress: "0x0001" as `0x${string}` }))
      await store.addAddress(makeRecord({ nonce: "1", depositAddress: "0x0002" as `0x${string}` }))

      const next = await store.nextNonce("alice")
      expect(next).toBe(2n)
    })
  })

  describe("getPendingAddresses", () => {
    it("returns only pending records", async () => {
      await store.addAddress(
        makeRecord({ depositAddress: "0x0001" as `0x${string}`, status: "pending" }),
      )
      await store.addAddress(
        makeRecord({ depositAddress: "0x0002" as `0x${string}`, status: "sweeping" }),
      )
      await store.addAddress(
        makeRecord({ depositAddress: "0x0003" as `0x${string}`, status: "swept" }),
      )

      const pending = await store.getPendingAddresses()
      expect(pending).toHaveLength(1)
      expect(pending[0].depositAddress).toBe("0x0001")
      expect(pending[0].status).toBe("pending")
    })
  })

  describe("getSweepingAddresses", () => {
    it("returns only sweeping records", async () => {
      await store.addAddress(
        makeRecord({ depositAddress: "0x0001" as `0x${string}`, status: "pending" }),
      )
      await store.addAddress(
        makeRecord({ depositAddress: "0x0002" as `0x${string}`, status: "sweeping" }),
      )
      await store.addAddress(
        makeRecord({ depositAddress: "0x0003" as `0x${string}`, status: "sweeping" }),
      )

      const sweeping = await store.getSweepingAddresses()
      expect(sweeping).toHaveLength(2)
      expect(sweeping.every((r) => r.status === "sweeping")).toBe(true)
    })
  })

  describe("updateStatus", () => {
    it("changes status and updates statusUpdatedAt", async () => {
      await store.addAddress(makeRecord())

      const before = Date.now()
      await store.updateStatus(DEPOSIT_ADDR, "sweeping", "job-42")
      const after = Date.now()

      const fetched = await store.getAddress(DEPOSIT_ADDR)
      expect(fetched!.status).toBe("sweeping")
      expect(fetched!.sweepJobId).toBe("job-42")
      expect(fetched!.statusUpdatedAt).toBeGreaterThanOrEqual(before - 100)
      expect(fetched!.statusUpdatedAt).toBeLessThanOrEqual(after + 1000)
    })

    it("preserves sweepJobId when marking a completed sweep as swept", async () => {
      await store.addAddress(makeRecord())
      await store.updateStatus(DEPOSIT_ADDR, "sweeping", "job-42")

      await store.updateStatus(DEPOSIT_ADDR, "swept")

      const fetched = await store.getAddress(DEPOSIT_ADDR)
      expect(fetched!.status).toBe("swept")
      expect(fetched!.sweepJobId).toBe("job-42")
    })

    it("clears sweepJobId when resetting status to pending", async () => {
      await store.addAddress(makeRecord())
      await store.updateStatus(DEPOSIT_ADDR, "sweeping", "job-42")

      await store.updateStatus(DEPOSIT_ADDR, "pending")

      const fetched = await store.getAddress(DEPOSIT_ADDR)
      expect(fetched!.status).toBe("pending")
      expect(fetched!.sweepJobId).toBeUndefined()
    })
  })

  describe("resetForRetry", () => {
    it("returns 'retried' and resets status to pending when retries < MAX_RETRIES", async () => {
      await store.addAddress(makeRecord({ status: "sweeping" }))
      await store.updateStatus(DEPOSIT_ADDR, "sweeping", "job-1")

      const result = await store.resetForRetry(DEPOSIT_ADDR)
      expect(result).toBe("retried")

      const fetched = await store.getAddress(DEPOSIT_ADDR)
      expect(fetched!.status).toBe("pending")
      expect(fetched!.retries).toBe(1)
      expect(fetched!.sweepJobId).toBeUndefined()
    })

    it("returns 'exhausted' and sets status to failed when retries reach MAX_RETRIES (5)", async () => {
      // Insert with retries already at 4; one more reset pushes it to 5 which exceeds the budget
      await store.addAddress(makeRecord({ status: "sweeping" }))

      // Manually push retries to 4 by calling resetForRetry four times
      for (let i = 0; i < 4; i++) {
        await store.updateStatus(DEPOSIT_ADDR, "sweeping", `job-${i}`)
        const r = await store.resetForRetry(DEPOSIT_ADDR)
        expect(r).toBe("retried")
        await store.updateStatus(DEPOSIT_ADDR, "sweeping", `job-${i}-again`)
      }

      // 5th reset — retries becomes 5, which meets MAX_RETRIES (terminal failed)
      const result = await store.resetForRetry(DEPOSIT_ADDR)
      expect(result).toBe("exhausted")

      const fetched = await store.getAddress(DEPOSIT_ADDR)
      expect(fetched!.status).toBe("failed")
      expect(fetched!.retries).toBe(5)
    })

    it("returns 'not-found' for an unknown address", async () => {
      const result = await store.resetForRetry("0xunknownaddress")
      expect(result).toBe("not-found")
    })
  })

  describe("setFundingDetails", () => {
    it("is idempotent — second call does not overwrite the first", async () => {
      await store.addAddress(makeRecord())

      await store.setFundingDetails(DEPOSIT_ADDR, {
        fundingTxHash: "0xfirsttx",
        fundingFromAddress: "0xsender1",
        fundingAmount: "1000000",
      })

      // Second call with different values — should be ignored
      await store.setFundingDetails(DEPOSIT_ADDR, {
        fundingTxHash: "0xsecondtx",
        fundingFromAddress: "0xsender2",
        fundingAmount: "9999999",
      })

      const fetched = await store.getAddress(DEPOSIT_ADDR)
      expect(fetched!.fundingTxHash).toBe("0xfirsttx")
      expect(fetched!.fundingFromAddress).toBe("0xsender1")
      expect(fetched!.fundingAmount).toBe("1000000")
    })
  })

  describe("getAddress case insensitivity", () => {
    it("returns the record regardless of the case of the queried address", async () => {
      // Insert using lowercase (as addAddress does)
      await store.addAddress(
        makeRecord({
          depositAddress: "0xDeAdBeEfDeAdBeEfDeAdBeEfDeAdBeEfDeAdBeEf" as `0x${string}`,
        }),
      )

      // Query with mixed case — should still find it
      const fetched = await store.getAddress("0xDeAdBeEfDeAdBeEfDeAdBeEfDeAdBeEfDeAdBeEf")
      expect(fetched).not.toBeNull()
      expect(fetched!.depositAddress).toBe("0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef")
    })
  })
})
