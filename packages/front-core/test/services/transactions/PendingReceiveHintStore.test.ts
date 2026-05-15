import { describe, expect, it } from "vitest"

import { InMemoryStorageAdapter } from "../../__test-helpers__/InMemoryStorageAdapter"
import {
  PENDING_HINT_TTL_MS,
  PENDING_RECEIVE_HINTS_STORAGE_KEY,
  PendingReceiveHintStore,
  makeHintKey,
  normalizeTxHash,
} from "../../../src/core/services/transactions"
import { makePendingHintInput } from "../../utils/xmtpReceiveFixtures"

const ACCT_A = "0xAlice"
const ACCT_B = "0xBob"
const NET_TEST = "testnet-alpha"
const NET_OTHER = "testnet-bravo"

const makeInput = makePendingHintInput

function makeStore(overrides: { now?: number; perSenderCap?: number; totalCap?: number } = {}) {
  const storage = new InMemoryStorageAdapter()
  const store = new PendingReceiveHintStore({
    storage,
    now: () => overrides.now ?? 1_000_000,
    perSenderCap: overrides.perSenderCap,
    totalCap: overrides.totalCap,
  })
  return { storage, store }
}

describe("PendingReceiveHintStore", () => {
  describe("makeHintKey / normalizeTxHash", () => {
    it("lowercases account address and tx hash so casing doesn't fork the key space", () => {
      expect(makeHintKey(NET_TEST, "0xABC", "0xDEAD")).toBe(
        makeHintKey(NET_TEST, "0xabc", "0xdead"),
      )
    })

    it("normalizes tx hashes via the exported helper", () => {
      expect(normalizeTxHash("0xDEAD")).toBe("0xdead")
    })
  })

  describe("upsertHint", () => {
    it("creates a record with defaults (status=pending, retryCount=0, expiresAt=receivedAt+1h)", async () => {
      const { store } = makeStore()
      const result = await store.upsertHint(makeInput({ receivedAt: 42 }))

      expect("inserted" in result).toBe(true)
      if ("capExceeded" in result) throw new Error("expected insertion")
      expect(result.inserted).toBe(true)
      expect(result.record.status).toBe("pending")
      expect(result.record.retryCount).toBe(0)
      expect(result.record.expiresAt).toBe(42 + PENDING_HINT_TTL_MS)
      expect(result.record.txHash).toBe("0xabc")
      expect(result.record.senderTag).toBe("alice")
    })

    it("persists to the configured storage key", async () => {
      const { storage, store } = makeStore()
      await store.upsertHint(makeInput())

      const raw = await storage.getItem(PENDING_RECEIVE_HINTS_STORAGE_KEY)
      expect(raw).not.toBeNull()
      const parsed = JSON.parse(raw as string)
      expect(Object.keys(parsed)).toHaveLength(1)
    })

    it("duplicate upsert is idempotent — no status reset, no retryCount reset, original receivedAt/expiresAt preserved", async () => {
      const { store } = makeStore()
      const first = await store.upsertHint(makeInput({ receivedAt: 100 }))
      if ("capExceeded" in first) throw new Error("expected insertion")

      // Bump retryCount to verify it isn't reset.
      await store.applyPatch("0xABC", ACCT_A, NET_TEST, { retryCount: 2 })

      const second = await store.upsertHint(makeInput({ receivedAt: 9999, memo: "updated", xmtpMessageId: "msg-2" }))
      if ("capExceeded" in second) throw new Error("expected merge")
      expect(second.inserted).toBe(false)
      expect(second.record.status).toBe("pending")
      expect(second.record.retryCount).toBe(2)
      expect(second.record.receivedAt).toBe(100)
      expect(second.record.expiresAt).toBe(first.record.expiresAt)
      expect(second.record.memo).toBe("updated")
      expect(second.record.xmtpMessageId).toBe("msg-2")
    })

    it("duplicate upsert never resets a promoted/discarded record", async () => {
      const { store } = makeStore()
      await store.upsertHint(makeInput())
      await store.markPromoted("0xABC", ACCT_A, NET_TEST)

      const second = await store.upsertHint(makeInput())
      if ("capExceeded" in second) throw new Error("expected merge")
      expect(second.record.status).toBe("promoted")

      const { store: store2 } = makeStore()
      await store2.upsertHint(makeInput())
      await store2.markDiscarded("0xABC", ACCT_A, NET_TEST, "claim_invalid")
      const third = await store2.upsertHint(makeInput())
      if ("capExceeded" in third) throw new Error("expected merge")
      expect(third.record.status).toBe("discarded")
      expect(third.record.discardReason).toBe("claim_invalid")
    })

    it("per-sender cap rejects insertion past the limit", async () => {
      const { store } = makeStore({ perSenderCap: 3 })
      for (let i = 0; i < 3; i++) {
        const r = await store.upsertHint(makeInput({ txHash: `0xh${i}`, senderTag: "alice" }))
        expect("capExceeded" in r).toBe(false)
      }
      const overflow = await store.upsertHint(makeInput({ txHash: "0xover", senderTag: "alice" }))
      expect(overflow).toEqual({ capExceeded: "per_sender" })
      expect(store.listPending(ACCT_A, NET_TEST)).toHaveLength(3)
    })

    it("per-sender cap does NOT block a different senderTag", async () => {
      const { store } = makeStore({ perSenderCap: 2 })
      await store.upsertHint(makeInput({ txHash: "0xh1", senderTag: "alice" }))
      await store.upsertHint(makeInput({ txHash: "0xh2", senderTag: "alice" }))
      const other = await store.upsertHint(makeInput({ txHash: "0xh3", senderTag: "bob" }))
      expect("capExceeded" in other).toBe(false)
    })

    it("total cap rejects insertion past the limit", async () => {
      const { store } = makeStore({ totalCap: 2, perSenderCap: 100 })
      await store.upsertHint(makeInput({ txHash: "0xh1", senderTag: "a" }))
      await store.upsertHint(makeInput({ txHash: "0xh2", senderTag: "b" }))
      const overflow = await store.upsertHint(makeInput({ txHash: "0xh3", senderTag: "c" }))
      expect(overflow).toEqual({ capExceeded: "total" })
    })

    it("caps do NOT count promoted/discarded records", async () => {
      const { store } = makeStore({ perSenderCap: 2 })
      await store.upsertHint(makeInput({ txHash: "0xh1", senderTag: "alice" }))
      await store.upsertHint(makeInput({ txHash: "0xh2", senderTag: "alice" }))
      // Promote one to free a slot.
      await store.markPromoted("0xh1", ACCT_A, NET_TEST)
      const third = await store.upsertHint(makeInput({ txHash: "0xh3", senderTag: "alice" }))
      expect("capExceeded" in third).toBe(false)
    })

    it("idempotent merge never trips cap (existing row update is always allowed)", async () => {
      const { store } = makeStore({ perSenderCap: 1 })
      await store.upsertHint(makeInput({ txHash: "0xh1", senderTag: "alice" }))
      // Same txHash, should merge — should not be cap-rejected.
      const merge = await store.upsertHint(makeInput({ txHash: "0xh1", senderTag: "alice", memo: "v2" }))
      if ("capExceeded" in merge) throw new Error("merge should never trip cap")
      expect(merge.inserted).toBe(false)
    })
  })

  describe("listPending", () => {
    it("excludes promoted records", async () => {
      const { store } = makeStore()
      await store.upsertHint(makeInput({ txHash: "0xA" }))
      await store.upsertHint(makeInput({ txHash: "0xB" }))
      await store.markPromoted("0xA", ACCT_A, NET_TEST)
      expect(store.listPending(ACCT_A, NET_TEST).map((r) => r.txHash)).toEqual(["0xb"])
    })

    it("excludes discarded records", async () => {
      const { store } = makeStore()
      await store.upsertHint(makeInput({ txHash: "0xA" }))
      await store.markDiscarded("0xA", ACCT_A, NET_TEST, "expired")
      expect(store.listPending(ACCT_A, NET_TEST)).toEqual([])
    })

    it("isolates records by account", async () => {
      const { store } = makeStore()
      await store.upsertHint(makeInput({ txHash: "0xA", accountAddress: ACCT_A }))
      await store.upsertHint(makeInput({ txHash: "0xB", accountAddress: ACCT_B }))
      expect(store.listPending(ACCT_A, NET_TEST).map((r) => r.txHash)).toEqual(["0xa"])
      expect(store.listPending(ACCT_B, NET_TEST).map((r) => r.txHash)).toEqual(["0xb"])
    })

    it("isolates records by network", async () => {
      const { store } = makeStore()
      await store.upsertHint(makeInput({ txHash: "0xA", networkId: NET_TEST }))
      await store.upsertHint(makeInput({ txHash: "0xB", networkId: NET_OTHER }))
      expect(store.listPending(ACCT_A, NET_TEST).map((r) => r.txHash)).toEqual(["0xa"])
      expect(store.listPending(ACCT_A, NET_OTHER).map((r) => r.txHash)).toEqual(["0xb"])
    })

    it("treats account-address casing as equivalent", async () => {
      const { store } = makeStore()
      await store.upsertHint(makeInput({ accountAddress: "0xMixedCase" }))
      expect(store.listPending("0xMIXEDCASE", NET_TEST)).toHaveLength(1)
      expect(store.listPending("0xmixedcase", NET_TEST)).toHaveLength(1)
    })
  })

  describe("applyPatch", () => {
    it("merges the patch into the existing record", async () => {
      const { store } = makeStore()
      await store.upsertHint(makeInput())
      const updated = await store.applyPatch("0xABC", ACCT_A, NET_TEST, {
        retryCount: 1,
        lastCheckedAt: 5,
      })
      expect(updated?.retryCount).toBe(1)
      expect(updated?.lastCheckedAt).toBe(5)
      expect(updated?.status).toBe("pending") // unchanged
    })

    it("returns null when the record is unknown", async () => {
      const { store } = makeStore()
      const result = await store.applyPatch("0xUNKNOWN", ACCT_A, NET_TEST, {})
      expect(result).toBeNull()
    })
  })

  describe("markPromoted / markDiscarded", () => {
    it("markPromoted sets status=promoted", async () => {
      const { store } = makeStore()
      await store.upsertHint(makeInput())
      const r = await store.markPromoted("0xABC", ACCT_A, NET_TEST)
      expect(r?.status).toBe("promoted")
    })

    it("markDiscarded sets status=discarded with reason", async () => {
      const { store } = makeStore()
      await store.upsertHint(makeInput())
      const r = await store.markDiscarded("0xABC", ACCT_A, NET_TEST, "expired")
      expect(r?.status).toBe("discarded")
      expect(r?.discardReason).toBe("expired")
    })
  })

  describe("clearForAccount", () => {
    it("removes only records for the given (account, network) pair", async () => {
      const { store } = makeStore()
      await store.upsertHint(makeInput({ txHash: "0xA", accountAddress: ACCT_A, networkId: NET_TEST }))
      await store.upsertHint(makeInput({ txHash: "0xB", accountAddress: ACCT_A, networkId: NET_OTHER }))
      await store.upsertHint(makeInput({ txHash: "0xC", accountAddress: ACCT_B, networkId: NET_TEST }))

      await store.clearForAccount(ACCT_A, NET_TEST)

      expect(store.listAll().map((r) => r.txHash).sort()).toEqual(["0xb", "0xc"])
    })
  })
})
