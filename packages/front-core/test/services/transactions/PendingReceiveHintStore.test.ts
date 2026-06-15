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
import { globalEventEmitter } from "../../../src/core/services/GlobalEventEmitter"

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
      expect(result.inserted).toBe(true)
      expect(result.record.status).toBe("pending")
      expect(result.record.retryCount).toBe(0)
      expect(result.record.expiresAt).toBe(42 + PENDING_HINT_TTL_MS)
      expect(result.record.txHash).toBe("0xabc")
      expect(result.record.senderTag).toBe("alice")
    })

    it("emits a global pendingHintAdded event on a new insert, but not on a duplicate", async () => {
      const { store } = makeStore()
      let count = 0
      const listener = () => {
        count++
      }
      globalEventEmitter.onPendingHintAdded(listener)
      try {
        await store.upsertHint(makeInput({ receivedAt: 1 }))
        expect(count).toBe(1)
        // Same (network, account, txHash) key → merge, not a new insert → no emit.
        await store.upsertHint(makeInput({ receivedAt: 2, memo: "updated" }))
        expect(count).toBe(1)
      } finally {
        globalEventEmitter.offPendingHintAdded(listener)
      }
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

      // Bump retryCount to verify it isn't reset.
      await store.applyPatch("0xABC", ACCT_A, NET_TEST, { retryCount: 2 })

      const second = await store.upsertHint(makeInput({ receivedAt: 9999, memo: "updated", xmtpMessageId: "msg-2" }))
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
      expect(second.record.status).toBe("promoted")

      const { store: store2 } = makeStore()
      await store2.upsertHint(makeInput())
      await store2.markDiscarded("0xABC", ACCT_A, NET_TEST, "claim_invalid")
      const third = await store2.upsertHint(makeInput())
      expect(third.record.status).toBe("discarded")
      expect(third.record.discardReason).toBe("claim_invalid")
    })

    it("per-sender cap evicts that sender's oldest pending hint", async () => {
      const { store } = makeStore({ perSenderCap: 3 })
      for (let i = 0; i < 3; i++) {
        await store.upsertHint(
          makeInput({ txHash: `0xh${i}`, senderTag: "alice", receivedAt: 100 + i }),
        )
      }
      const overflow = await store.upsertHint(
        makeInput({ txHash: "0xover", senderTag: "alice", receivedAt: 200 }),
      )
      expect(overflow.inserted).toBe(true)
      expect(overflow.evicted).toEqual({ txHash: "0xh0", scope: "per_sender" })

      const pending = store.listPending(ACCT_A, NET_TEST).map((r) => r.txHash)
      expect(pending).toHaveLength(3)
      expect(pending).toContain("0xover")
      expect(pending).not.toContain("0xh0")
    })

    it("per-sender eviction does NOT touch other senders' pending hints", async () => {
      const { store } = makeStore({ perSenderCap: 2 })
      await store.upsertHint(makeInput({ txHash: "0xa1", senderTag: "alice", receivedAt: 100 }))
      await store.upsertHint(makeInput({ txHash: "0xa2", senderTag: "alice", receivedAt: 101 }))
      await store.upsertHint(makeInput({ txHash: "0xb1", senderTag: "bob", receivedAt: 50 }))

      const overflow = await store.upsertHint(
        makeInput({ txHash: "0xa3", senderTag: "alice", receivedAt: 200 }),
      )
      expect(overflow.inserted).toBe(true)
      expect(overflow.evicted).toEqual({ txHash: "0xa1", scope: "per_sender" })

      // Bob's older record is untouched even though it was older than alice's victim.
      const pending = store.listPending(ACCT_A, NET_TEST).map((r) => r.txHash)
      expect(pending).toContain("0xb1")
    })

    it("total cap evicts the global-oldest pending hint", async () => {
      const { store } = makeStore({ totalCap: 2, perSenderCap: 100 })
      await store.upsertHint(makeInput({ txHash: "0xh1", senderTag: "a", receivedAt: 100 }))
      await store.upsertHint(makeInput({ txHash: "0xh2", senderTag: "b", receivedAt: 200 }))

      const overflow = await store.upsertHint(
        makeInput({ txHash: "0xh3", senderTag: "c", receivedAt: 300 }),
      )
      expect(overflow.inserted).toBe(true)
      expect(overflow.evicted).toEqual({ txHash: "0xh1", scope: "total" })

      const pending = store.listPending(ACCT_A, NET_TEST).map((r) => r.txHash)
      expect(pending).toHaveLength(2)
      expect(pending).not.toContain("0xh1")
    })

    it("caps do NOT count promoted/discarded records (no eviction needed)", async () => {
      const { store } = makeStore({ perSenderCap: 2 })
      await store.upsertHint(makeInput({ txHash: "0xh1", senderTag: "alice", receivedAt: 100 }))
      await store.upsertHint(makeInput({ txHash: "0xh2", senderTag: "alice", receivedAt: 101 }))
      // Promote one to free a slot.
      await store.markPromoted("0xh1", ACCT_A, NET_TEST)

      const third = await store.upsertHint(
        makeInput({ txHash: "0xh3", senderTag: "alice", receivedAt: 200 }),
      )
      expect(third.inserted).toBe(true)
      expect(third.evicted).toBeUndefined()
    })

    it("idempotent merge never evicts (existing row update doesn't consume cap)", async () => {
      const { store } = makeStore({ perSenderCap: 1 })
      await store.upsertHint(makeInput({ txHash: "0xh1", senderTag: "alice", receivedAt: 100 }))
      const merge = await store.upsertHint(
        makeInput({ txHash: "0xh1", senderTag: "alice", memo: "v2", receivedAt: 200 }),
      )
      expect(merge.inserted).toBe(false)
      expect(merge.evicted).toBeUndefined()
      expect(store.listPending(ACCT_A, NET_TEST)).toHaveLength(1)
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
