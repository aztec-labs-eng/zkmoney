import { describe, expect, it, vi } from "vitest"

import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { TxHash } from "@aztec/stdlib/tx"

import { InMemoryStorageAdapter } from "../../__test-helpers__/InMemoryStorageAdapter"
import {
  OUTGOING_BROADCAST_QUEUE_STORAGE_KEY,
  OutgoingBroadcastQueue,
  PENDING_BROADCAST_TTL_MS,
  makeBroadcastKey,
  normalizeBroadcastTxHash,
} from "../../../src/core/services/xmtp"
import type { BroadcastInput, BroadcastStatus } from "../../../src/xmtp/types"

const ACCT_A = "0xAlice"
const ACCT_B = "0xBob"
const NET_TEST = "aztec-testnet"
const NET_OTHER = "aztec-sandbox"

function makeInput(overrides: Partial<BroadcastInput> = {}): BroadcastInput {
  return {
    recipientXmtpAddress: "0xrecipientxmtp",
    senderTag: "alice",
    token: { address: "0xtoken", symbol: "USDC", decimals: 6 },
    amountAtomic: "1000",
    networkId: NET_TEST,
    memo: "thx",
    ...overrides,
  }
}

interface MakeQueueOpts {
  now?: number | (() => number)
  ttlMs?: number
  broadcastImpl?: (input: BroadcastInput) => Promise<BroadcastStatus>
  isTerminalForTxHash?: (txHash: string) => Promise<boolean>
  storage?: InMemoryStorageAdapter
}

function makeQueue(opts: MakeQueueOpts = {}) {
  const storage = opts.storage ?? new InMemoryStorageAdapter()
  const broadcastImpl =
    opts.broadcastImpl ??
    (async (_input) => ({ status: "sent", messageId: "msg-x" } as BroadcastStatus))
  const broadcaster = { broadcast: vi.fn(broadcastImpl) }
  const nowFn =
    typeof opts.now === "function"
      ? opts.now
      : () => (typeof opts.now === "number" ? opts.now : 1_000_000)
  const queue = new OutgoingBroadcastQueue({
    storage,
    broadcaster,
    isTerminalForTxHash: opts.isTerminalForTxHash,
    ttlMs: opts.ttlMs,
    now: nowFn,
  })
  return { storage, broadcaster, queue }
}

describe("OutgoingBroadcastQueue", () => {
  describe("makeBroadcastKey / normalizeBroadcastTxHash", () => {
    it("lowercases account address and tx hash so casing doesn't fork the keyspace", () => {
      expect(makeBroadcastKey(NET_TEST, "0xABC", "0xDEAD")).toBe(
        makeBroadcastKey(NET_TEST, "0xabc", "0xdead"),
      )
    })
    it("normalizes tx hashes via the exported helper", () => {
      expect(normalizeBroadcastTxHash("0xDEAD")).toBe("0xdead")
    })
  })

  describe("enqueue", () => {
    it("creates a record with defaults (status=pending, attempts=0, expiresAt=createdAt+24h)", async () => {
      const { queue } = makeQueue({ now: 42 })
      const result = await queue.enqueue(makeInput(), {
        txHash: "0xABC",
        accountAddress: ACCT_A,
        networkId: NET_TEST,
      })
      expect(result.inserted).toBe(true)
      expect(result.record).not.toBeNull()
      expect(result.record!.status).toBe("pending")
      expect(result.record!.attempts).toBe(0)
      expect(result.record!.createdAt).toBe(42)
      expect(result.record!.expiresAt).toBe(42 + PENDING_BROADCAST_TTL_MS)
      expect(result.record!.txHash).toBe("0xabc")
    })

    it("upserts an existing pending record without resetting attempts/timestamps", async () => {
      const { queue } = makeQueue({ now: 100 })
      const first = await queue.enqueue(makeInput({ memo: "v1" }), {
        txHash: "0xabc",
        accountAddress: ACCT_A,
        networkId: NET_TEST,
      })
      expect(first.inserted).toBe(true)
      // Simulate a prior failed attempt bumping the count.
      await queue.applyPatch("0xabc", ACCT_A, NET_TEST, { attempts: 2 })

      // Bump clock so we'd notice an accidental refresh.
      const { queue: queue2 } = makeQueue({
        now: 5_000_000,
        storage:
          (queue as unknown as { records: { storage: InMemoryStorageAdapter } }).records?.storage ??
          new InMemoryStorageAdapter(),
      })
      // Use the same queue to keep the in-memory map consistent.
      const second = await queue.enqueue(makeInput({ memo: "v2" }), {
        txHash: "0xabc",
        accountAddress: ACCT_A,
        networkId: NET_TEST,
      })
      expect(second.inserted).toBe(false)
      expect(second.noOp).toBeUndefined()
      expect(second.record!.attempts).toBe(2)
      expect(second.record!.createdAt).toBe(100)
      expect(second.record!.expiresAt).toBe(100 + PENDING_BROADCAST_TTL_MS)
      expect(second.record!.input.memo).toBe("v2")
      // Silence unused warning.
      void queue2
    })

    it("is a no-op if the existing record is already sent", async () => {
      const { queue } = makeQueue()
      await queue.enqueue(makeInput(), {
        txHash: "0xabc",
        accountAddress: ACCT_A,
        networkId: NET_TEST,
      })
      await queue.markSent("0xabc", ACCT_A, NET_TEST)
      const result = await queue.enqueue(makeInput({ memo: "newer" }), {
        txHash: "0xabc",
        accountAddress: ACCT_A,
        networkId: NET_TEST,
      })
      expect(result.inserted).toBe(false)
      expect(result.noOp).toBe(true)
      expect(result.record!.status).toBe("sent")
      // memo not overwritten
      expect(result.record!.input.memo).toBe("thx")
    })

    it("is a no-op if the existing record is already failed-terminal", async () => {
      const { queue } = makeQueue()
      await queue.enqueue(makeInput(), {
        txHash: "0xabc",
        accountAddress: ACCT_A,
        networkId: NET_TEST,
      })
      await queue.markFailedTerminal("0xabc", ACCT_A, NET_TEST, "expired")
      const result = await queue.enqueue(makeInput(), {
        txHash: "0xabc",
        accountAddress: ACCT_A,
        networkId: NET_TEST,
      })
      expect(result.inserted).toBe(false)
      expect(result.noOp).toBe(true)
      expect(result.record!.status).toBe("failed-terminal")
    })

    it("treats casing differences in txHash and account as the same record", async () => {
      const { queue } = makeQueue()
      await queue.enqueue(makeInput(), {
        txHash: "0xABC",
        accountAddress: "0xALICE",
        networkId: NET_TEST,
      })
      const result = await queue.enqueue(makeInput({ memo: "new" }), {
        txHash: "0xabc",
        accountAddress: "0xalice",
        networkId: NET_TEST,
      })
      expect(result.inserted).toBe(false)
      expect(result.record!.input.memo).toBe("new")
    })
  })

  describe("drain — happy path", () => {
    it("broadcasts pending records and marks them sent", async () => {
      const { queue, broadcaster } = makeQueue({
        broadcastImpl: async () => ({ status: "sent", messageId: "msg-1" }),
      })
      await queue.enqueue(makeInput(), {
        txHash: "0xtx1",
        accountAddress: ACCT_A,
        networkId: NET_TEST,
      })
      const result = await queue.drain(ACCT_A, NET_TEST)
      expect(result.sent).toBe(1)
      expect(result.retried).toBe(0)
      expect(result.givenUp).toBe(0)
      expect(broadcaster.broadcast).toHaveBeenCalledTimes(1)
      expect(queue.listPending(ACCT_A, NET_TEST)).toHaveLength(0)
      expect(queue.getRecord("0xtx1", ACCT_A, NET_TEST)!.status).toBe("sent")
    })
  })

  describe("drain — failure & retry", () => {
    it("increments attempts on failure and keeps retrying on later drains", async () => {
      let calls = 0
      const { queue, broadcaster } = makeQueue({
        broadcastImpl: async () => {
          calls += 1
          return { status: "failed", reason: `boom-${calls}` }
        },
      })
      await queue.enqueue(makeInput(), {
        txHash: "0xtx",
        accountAddress: ACCT_A,
        networkId: NET_TEST,
      })

      // Attempt 1
      let result = await queue.drain(ACCT_A, NET_TEST)
      expect(result).toEqual({ sent: 0, retried: 1, givenUp: 0 })
      let rec = queue.getRecord("0xtx", ACCT_A, NET_TEST)!
      expect(rec.attempts).toBe(1)
      expect(rec.lastError).toBe("boom-1")
      expect(rec.status).toBe("pending")

      // Attempt 2
      result = await queue.drain(ACCT_A, NET_TEST)
      expect(result).toEqual({ sent: 0, retried: 1, givenUp: 0 })
      rec = queue.getRecord("0xtx", ACCT_A, NET_TEST)!
      expect(rec.attempts).toBe(2)

      // Attempt 3 — stays pending; dropped tx is the only drain give-up path.
      result = await queue.drain(ACCT_A, NET_TEST)
      expect(result).toEqual({ sent: 0, retried: 1, givenUp: 0 })
      rec = queue.getRecord("0xtx", ACCT_A, NET_TEST)!
      expect(rec.attempts).toBe(3)
      expect(rec.status).toBe("pending")
      expect(rec.failReason).toBeUndefined()
      expect(rec.lastError).toBe("boom-3")

      // Subsequent drains continue retrying.
      result = await queue.drain(ACCT_A, NET_TEST)
      expect(result).toEqual({ sent: 0, retried: 1, givenUp: 0 })
      expect(queue.getRecord("0xtx", ACCT_A, NET_TEST)!.attempts).toBe(4)
      expect(broadcaster.broadcast).toHaveBeenCalledTimes(4)
    })
  })

  describe("drain — terminal tx", () => {
    it("marks the record failed-terminal:tx-dropped when isTerminalForTxHash returns true; skips broadcast", async () => {
      const { queue, broadcaster } = makeQueue({
        isTerminalForTxHash: async (h) => h === "0xtx",
        broadcastImpl: async () => ({ status: "sent", messageId: "should-not-fire" }),
      })
      await queue.enqueue(makeInput(), {
        txHash: "0xTX",
        accountAddress: ACCT_A,
        networkId: NET_TEST,
      })
      const result = await queue.drain(ACCT_A, NET_TEST)
      expect(result.givenUp).toBe(1)
      expect(broadcaster.broadcast).not.toHaveBeenCalled()
      const rec = queue.getRecord("0xtx", ACCT_A, NET_TEST)!
      expect(rec.status).toBe("failed-terminal")
      expect(rec.failReason).toBe("tx-dropped")
    })

    it("non-fatal: oracle errors leave the record pending and still attempt broadcast on next drain", async () => {
      const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {})
      let oracleCalled = 0
      const { queue, broadcaster } = makeQueue({
        isTerminalForTxHash: async () => {
          oracleCalled += 1
          throw new Error("oracle-explode")
        },
        broadcastImpl: async () => ({ status: "failed", reason: "still-pending-net" }),
      })
      await queue.enqueue(makeInput(), {
        txHash: "0xtx",
        accountAddress: ACCT_A,
        networkId: NET_TEST,
      })
      const result = await queue.drain(ACCT_A, NET_TEST)
      expect(oracleCalled).toBe(1)
      expect(broadcaster.broadcast).toHaveBeenCalledTimes(1)
      expect(result.retried).toBe(1)
      const rec = queue.getRecord("0xtx", ACCT_A, NET_TEST)!
      expect(rec.status).toBe("pending")
      expect(rec.attempts).toBe(1)
      consoleWarn.mockRestore()
    })
  })

  describe("drain — TTL", () => {
    it("still attempts expired records and keeps them pending on failure", async () => {
      let t = 1_000
      const { queue, broadcaster } = makeQueue({
        ttlMs: 100,
        now: () => t,
        broadcastImpl: async () => ({ status: "failed", reason: "xmtp-down" }),
      })
      await queue.enqueue(makeInput(), {
        txHash: "0xtx",
        accountAddress: ACCT_A,
        networkId: NET_TEST,
      })
      // Jump past expiry.
      t = 5_000
      const result = await queue.drain(ACCT_A, NET_TEST)
      expect(result).toEqual({ sent: 0, retried: 1, givenUp: 0 })
      expect(broadcaster.broadcast).toHaveBeenCalledTimes(1)
      const rec = queue.getRecord("0xtx", ACCT_A, NET_TEST)!
      expect(rec.status).toBe("pending")
      expect(rec.failReason).toBeUndefined()
      expect(rec.attempts).toBe(1)
      expect(rec.lastError).toBe("xmtp-down")
    })
  })

  describe("drain — skipped", () => {
    it("records skipped broadcasts as retryable telemetry and keeps retrying", async () => {
      const { queue, broadcaster } = makeQueue({
        broadcastImpl: async () => ({ status: "skipped", reason: "no-xmtp-address" }),
      })
      await queue.enqueue(makeInput({ recipientXmtpAddress: null }), {
        txHash: "0xtx",
        accountAddress: ACCT_A,
        networkId: NET_TEST,
      })
      const result = await queue.drain(ACCT_A, NET_TEST)
      expect(result).toEqual({ sent: 0, retried: 1, givenUp: 0 })
      const rec = queue.getRecord("0xtx", ACCT_A, NET_TEST)!
      expect(rec.status).toBe("pending")
      expect(rec.failReason).toBeUndefined()
      expect(rec.attempts).toBe(1)
      expect(rec.lastError).toBe("skipped:no-xmtp-address")

      // A second drain attempts again.
      const result2 = await queue.drain(ACCT_A, NET_TEST)
      expect(result2).toEqual({ sent: 0, retried: 1, givenUp: 0 })
      expect(queue.getRecord("0xtx", ACCT_A, NET_TEST)!.attempts).toBe(2)
      expect(broadcaster.broadcast).toHaveBeenCalledTimes(2)
    })
  })

  describe("drain — broadcaster throws", () => {
    it("treats a thrown broadcaster as a failed attempt", async () => {
      const { queue, broadcaster } = makeQueue({
        broadcastImpl: async () => {
          throw new Error("kaboom")
        },
      })
      await queue.enqueue(makeInput(), {
        txHash: "0xtx",
        accountAddress: ACCT_A,
        networkId: NET_TEST,
      })
      const result = await queue.drain(ACCT_A, NET_TEST)
      expect(result.retried).toBe(1)
      expect(broadcaster.broadcast).toHaveBeenCalledTimes(1)
      const rec = queue.getRecord("0xtx", ACCT_A, NET_TEST)!
      expect(rec.attempts).toBe(1)
      expect(rec.lastError).toBe("kaboom")
      expect(rec.status).toBe("pending")
    })
  })

  describe("scoping", () => {
    it("only drains records for the requested (account, network)", async () => {
      const { queue, broadcaster } = makeQueue()
      await queue.enqueue(makeInput(), {
        txHash: "0xA",
        accountAddress: ACCT_A,
        networkId: NET_TEST,
      })
      await queue.enqueue(makeInput({ networkId: NET_OTHER }), {
        txHash: "0xB",
        accountAddress: ACCT_A,
        networkId: NET_OTHER,
      })
      await queue.enqueue(makeInput(), {
        txHash: "0xC",
        accountAddress: ACCT_B,
        networkId: NET_TEST,
      })

      const result = await queue.drain(ACCT_A, NET_TEST)
      expect(result.sent).toBe(1)
      expect(broadcaster.broadcast).toHaveBeenCalledTimes(1)

      expect(queue.getRecord("0xA", ACCT_A, NET_TEST)!.status).toBe("sent")
      expect(queue.getRecord("0xB", ACCT_A, NET_OTHER)!.status).toBe("pending")
      expect(queue.getRecord("0xC", ACCT_B, NET_TEST)!.status).toBe("pending")
    })

    it("listPending returns only matching scope and only status=pending", async () => {
      const { queue } = makeQueue()
      await queue.enqueue(makeInput(), {
        txHash: "0xpending",
        accountAddress: ACCT_A,
        networkId: NET_TEST,
      })
      await queue.enqueue(makeInput(), {
        txHash: "0xsent",
        accountAddress: ACCT_A,
        networkId: NET_TEST,
      })
      await queue.markSent("0xsent", ACCT_A, NET_TEST)
      await queue.enqueue(makeInput({ networkId: NET_OTHER }), {
        txHash: "0xother",
        accountAddress: ACCT_A,
        networkId: NET_OTHER,
      })

      const pending = queue.listPending(ACCT_A, NET_TEST)
      expect(pending).toHaveLength(1)
      expect(pending[0]!.txHash).toBe("0xpending")
    })

    it("clearForAccount removes everything for that (account, network) but not for others", async () => {
      const { queue } = makeQueue()
      await queue.enqueue(makeInput(), {
        txHash: "0xa",
        accountAddress: ACCT_A,
        networkId: NET_TEST,
      })
      await queue.enqueue(makeInput(), {
        txHash: "0xb",
        accountAddress: ACCT_B,
        networkId: NET_TEST,
      })
      await queue.clearForAccount(ACCT_A, NET_TEST)
      expect(queue.getRecord("0xa", ACCT_A, NET_TEST)).toBeNull()
      expect(queue.getRecord("0xb", ACCT_B, NET_TEST)).not.toBeNull()
    })
  })

  describe("persistence", () => {
    it("records survive an IStorageAdapter restart (second queue sees prior state)", async () => {
      const storage = new InMemoryStorageAdapter()
      {
        const q1 = await OutgoingBroadcastQueue.create({
          storage,
          broadcaster: { broadcast: async () => ({ status: "failed", reason: "x" }) },
          now: () => 100,
        })
        await q1.enqueue(makeInput(), {
          txHash: "0xpersist",
          accountAddress: ACCT_A,
          networkId: NET_TEST,
        })
        // Bump attempts so we can verify they survive.
        await q1.applyPatch("0xpersist", ACCT_A, NET_TEST, { attempts: 1 })
      }

      // Confirm the underlying storage has the data under the expected key.
      const raw = await storage.getItem(OUTGOING_BROADCAST_QUEUE_STORAGE_KEY)
      expect(raw).not.toBeNull()

      const q2 = await OutgoingBroadcastQueue.create({
        storage,
        broadcaster: { broadcast: async () => ({ status: "sent", messageId: "m" }) },
        now: () => 200,
      })
      const rec = q2.getRecord("0xpersist", ACCT_A, NET_TEST)
      expect(rec).not.toBeNull()
      expect(rec!.attempts).toBe(1)
      expect(rec!.status).toBe("pending")
      expect(rec!.createdAt).toBe(100)
    })
  })

  describe("markSent / markFailedTerminal", () => {
    it("are no-ops when the record doesn't exist", async () => {
      const { queue } = makeQueue()
      expect(await queue.markSent("0xnope", ACCT_A, NET_TEST)).toBeNull()
      expect(await queue.markFailedTerminal("0xnope", ACCT_A, NET_TEST, "tx-dropped")).toBeNull()
    })

    it("markSent clears lastError and failReason", async () => {
      const { queue } = makeQueue()
      await queue.enqueue(makeInput(), {
        txHash: "0xt",
        accountAddress: ACCT_A,
        networkId: NET_TEST,
      })
      await queue.applyPatch("0xt", ACCT_A, NET_TEST, {
        lastError: "x",
        failReason: "tx-dropped",
        attempts: 1,
      })
      const rec = await queue.markSent("0xt", ACCT_A, NET_TEST)
      expect(rec!.status).toBe("sent")
      expect(rec!.lastError).toBeUndefined()
      expect(rec!.failReason).toBeUndefined()
    })
  })

  describe("transferEventMessage persistence", () => {
    // The codec carries Fr / AztecAddress / TxHash / bigint, none of which
    // survive `JSON.stringify`. The queue projects them to hex/decimal strings
    // on write and hydrates back to runtime types on read.
    function makeTransferEventMessage() {
      return {
        ciphertext: Array.from({ length: 15 }, (_, i) => new Fr(BigInt(i + 1))),
        recipient: AztecAddress.fromBigIntUnsafe(0xaabbn),
        contractAddress: AztecAddress.fromBigIntUnsafe(0xccddn),
        txHash: TxHash.fromString("0x" + "11".repeat(32)),
        anchorBlockTimestamp: 1_700_000_000n,
        blockNumber: 42,
      }
    }

    it("persists a transferEventMessage without throwing on JSON.stringify", async () => {
      const storage = new InMemoryStorageAdapter()
      const { queue } = makeQueue({ storage })
      await queue.enqueue(
        makeInput({ amountAtomic: 15_000_000n, transferEventMessage: makeTransferEventMessage() }),
        { txHash: "0xbig", accountAddress: ACCT_A, networkId: NET_TEST },
      )

      const raw = await storage.getItem(OUTGOING_BROADCAST_QUEUE_STORAGE_KEY)
      expect(raw).not.toBeNull()
      // Sanity: no `[object Object]` corruption and parses cleanly.
      const parsed = JSON.parse(raw!)
      const key = makeBroadcastKey(NET_TEST, ACCT_A, "0xbig")
      expect(parsed[key].input.amountAtomic).toBe("15000000")
      expect(parsed[key].input.transferEventMessage.ciphertext).toHaveLength(15)
      expect(typeof parsed[key].input.transferEventMessage.anchorBlockTimestamp).toBe("string")
    })

    it("hydrates runtime Fr / AztecAddress / bigint when read back", async () => {
      const storage = new InMemoryStorageAdapter()
      const { queue } = makeQueue({ storage })
      const original = makeTransferEventMessage()
      await queue.enqueue(makeInput({ transferEventMessage: original }), {
        txHash: "0xhydrate",
        accountAddress: ACCT_A,
        networkId: NET_TEST,
      })

      // Re-open against the same storage so we go through the load-from-disk path.
      const { queue: reopened } = makeQueue({ storage })
      await reopened.load()
      const rec = reopened.getRecord("0xhydrate", ACCT_A, NET_TEST)
      const hydrated = rec!.input.transferEventMessage!
      expect(hydrated.ciphertext[0]).toBeInstanceOf(Fr)
      expect(hydrated.ciphertext[0].toString()).toBe(original.ciphertext[0].toString())
      expect(hydrated.recipient.toString()).toBe(original.recipient.toString())
      expect(hydrated.contractAddress.toString()).toBe(original.contractAddress.toString())
      expect(hydrated.txHash.toString()).toBe(original.txHash.toString())
      expect(hydrated.anchorBlockTimestamp).toBe(original.anchorBlockTimestamp)
      expect(hydrated.blockNumber).toBe(original.blockNumber)
    })

    it("hands a hydrated runtime input to the broadcaster on drain", async () => {
      const original = makeTransferEventMessage()
      const seen: BroadcastInput[] = []
      const { queue } = makeQueue({
        broadcastImpl: async (input) => {
          seen.push(input)
          return { status: "sent", messageId: "m" } as BroadcastStatus
        },
      })
      await queue.enqueue(makeInput({ transferEventMessage: original }), {
        txHash: "0xdrain",
        accountAddress: ACCT_A,
        networkId: NET_TEST,
      })
      await queue.drain(ACCT_A, NET_TEST)
      expect(seen).toHaveLength(1)
      const handed = seen[0].transferEventMessage!
      expect(handed.ciphertext[0]).toBeInstanceOf(Fr)
      expect(handed.anchorBlockTimestamp).toBe(original.anchorBlockTimestamp)
    })
  })
})
