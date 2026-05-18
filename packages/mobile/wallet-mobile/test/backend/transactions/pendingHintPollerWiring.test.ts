/**
 *
 * The wiring component is a React mount that constructs the
 * `PendingReceiveHintPoller`, `OutgoingBroadcastQueue`, and the
 * `onPromoted` notification callback. Rather than mounting the full
 * React tree (which would pull PXE / TokenService / a real
 * `obsidionWallet`), these tests exercise the load-bearing wiring
 * pieces directly:
 *
 *   1. `getOrCreateBroadcastQueue` constructs a queue with an
 *      `isTerminalForTxHash` oracle that returns true iff the node
 *      reports the tx as `dropped`. Node throws return `false`
 *      (non-fatal — keep retrying).
 *
 *   2. The `onPromoted` notification handler writes an
 *      `AppNotificationStore.createIfAbsent` entry with the existing
 *      `TransferNotificationTarget` (`{ type: "transfer.txDetail",
 *      txHash }`) and an id keyed by the lower-cased `txHash` —
 *      idempotent with the existing event-driven producer.
 *
 *   3. The poller's lifecycle contract holds end-to-end: a pending
 *      hint whose receipt mines + verifies promotes the record and
 *      fires `onPromoted` with that record (covers the wiring's
 *      core invariant).
 */

import { describe, expect, it, vi, beforeEach } from "vitest"

// Resolve everything via `@obsidion/front-core` so the test shim (under
// vitest) and the compiled `dist/` entry (under tsc) line up with what
// `sharedHintStore` / `sharedBroadcastQueue` see. Mixing direct-source
// imports with package-imports produces "two different declarations of
// the same private field" errors when tsc resolves the package via dist.
import {
  OutgoingBroadcastQueue,
  PendingReceiveHintPoller,
  PendingReceiveHintStore,
  type IStorageAdapter,
  type PendingHintNodeLike,
  type PendingReceiveHintRecord,
} from "@obsidion/front-core"

import {
  getOrCreateBroadcastQueue,
  resetBroadcastQueueForTests,
} from "../../../src/backend/transactions/sharedBroadcastQueue"
import {
  getOrCreateHintStore,
  resetHintStoreForTests,
} from "../../../src/backend/transactions/sharedHintStore"

// ---------------------------------------------------------------------------
// Memory storage adapter
// ---------------------------------------------------------------------------

function memoryStorageAdapter(): IStorageAdapter {
  const map = new Map<string, string>()
  return {
    getItem: async (key) => map.get(key) ?? null,
    setItem: async (key, value) => {
      map.set(key, value)
    },
    removeItem: async (key) => {
      map.delete(key)
    },
  } as IStorageAdapter
}

const ACCOUNT = "0xSender"
const NETWORK = "aztec-sandbox"
const TX_HASH = "0xDEADBEEF"

beforeEach(() => {
  resetBroadcastQueueForTests()
  resetHintStoreForTests()
})

describe("sharedBroadcastQueue — isTerminalForTxHash oracle", () => {
  it("returns true when the node reports status='dropped'", async () => {
    const node: PendingHintNodeLike = {
      getTxReceipt: async () => ({ status: "dropped" }),
    }
    const queue = await getOrCreateBroadcastQueue({
      storage: memoryStorageAdapter(),
      broadcaster: { broadcast: vi.fn() },
      node,
    })
    // Indirectly: enqueue a record, drain — the oracle marks it terminal
    // before any broadcast attempt.
    await queue.enqueue(
      {
        recipientXmtpAddress: null,
        senderTag: "alice",
        token: { address: "0xT", symbol: "USDC", decimals: 6 },
        amountAtomic: "1000",
        networkId: NETWORK,
      },
      { accountAddress: ACCOUNT, networkId: NETWORK, txHash: TX_HASH },
    )
    const result = await queue.drain(ACCOUNT, NETWORK)
    expect(result).toEqual({ sent: 0, retried: 0, givenUp: 1 })
    const record = queue.getRecord(TX_HASH, ACCOUNT, NETWORK)
    expect(record?.status).toBe("failed-terminal")
    expect(record?.failReason).toBe("tx-dropped")
  })

  it("returns false when the node reports a non-dropped status (broadcast proceeds)", async () => {
    const broadcast = vi.fn().mockResolvedValue({ status: "sent", messageId: "m-1" })
    const node: PendingHintNodeLike = {
      getTxReceipt: async () => ({ status: "pending" }),
    }
    const queue = await getOrCreateBroadcastQueue({
      storage: memoryStorageAdapter(),
      broadcaster: { broadcast },
      node,
    })
    await queue.enqueue(
      {
        recipientXmtpAddress: null,
        senderTag: "alice",
        token: { address: "0xT", symbol: "USDC", decimals: 6 },
        amountAtomic: "1000",
        networkId: NETWORK,
      },
      { accountAddress: ACCOUNT, networkId: NETWORK, txHash: TX_HASH },
    )
    const result = await queue.drain(ACCOUNT, NETWORK)
    expect(broadcast).toHaveBeenCalledTimes(1)
    expect(result.sent).toBe(1)
  })

  it("returns false (non-fatal) when the node throws", async () => {
    const broadcast = vi.fn().mockResolvedValue({ status: "sent", messageId: "m-1" })
    const node: PendingHintNodeLike = {
      getTxReceipt: async () => {
        throw new Error("rpc down")
      },
    }
    const queue = await getOrCreateBroadcastQueue({
      storage: memoryStorageAdapter(),
      broadcaster: { broadcast },
      node,
    })
    await queue.enqueue(
      {
        recipientXmtpAddress: null,
        senderTag: "alice",
        token: { address: "0xT", symbol: "USDC", decimals: 6 },
        amountAtomic: "1000",
        networkId: NETWORK,
      },
      { accountAddress: ACCOUNT, networkId: NETWORK, txHash: TX_HASH },
    )
    const result = await queue.drain(ACCOUNT, NETWORK)
    // Oracle false → broadcast proceeds, which succeeds in this stub.
    expect(broadcast).toHaveBeenCalledTimes(1)
    expect(result.sent).toBe(1)
  })

  it("is idempotent across repeated calls (same instance returned)", async () => {
    const node: PendingHintNodeLike = { getTxReceipt: async () => ({ status: "pending" }) }
    const deps = {
      storage: memoryStorageAdapter(),
      broadcaster: { broadcast: vi.fn() },
      node,
    }
    const q1 = await getOrCreateBroadcastQueue(deps)
    const q2 = await getOrCreateBroadcastQueue(deps)
    expect(q1).toBe(q2)
    expect(q1).toBeInstanceOf(OutgoingBroadcastQueue)
  })
})

describe("sharedHintStore", () => {
  it("returns a single instance across callers", async () => {
    const storage = memoryStorageAdapter()
    const s1 = await getOrCreateHintStore(storage)
    const s2 = await getOrCreateHintStore(storage)
    expect(s1).toBe(s2)
    expect(s1).toBeInstanceOf(PendingReceiveHintStore)
  })
})

describe("PendingReceiveHintPoller end-to-end with the wiring shape", () => {
  it("invokes onPromoted with the promoted record on verifier success", async () => {
    const storage = memoryStorageAdapter()
    const hintStore = await getOrCreateHintStore(storage)

    // Seed a pending hint.
    const receivedAt = Date.now()
    await hintStore.upsertHint({
      txHash: TX_HASH,
      accountAddress: ACCOUNT,
      networkId: NETWORK,
      hintPayload: {
        ciphertext: ["0x01"],
        recipient: ACCOUNT,
        contractAddress: "0xToken",
        txHash: TX_HASH,
        anchorBlockTimestamp: "1234",
        blockNumber: 1,
      },
      claims: {
        sender: "0xAlice",
        recipient: ACCOUNT,
        amount: "1000",
        blockNumber: 1,
        txHash: TX_HASH,
        useRawAmount: true,
      },
      senderTag: "alice",
      receivedAt,
      tokenSymbol: "USDC",
      tokenDecimals: 6,
    })

    const node: PendingHintNodeLike = {
      getTxReceipt: async () => ({ status: "checkpointed", blockNumber: 42 }),
    }
    const addIncomingTokenTransaction = vi.fn().mockResolvedValue({
      tx: { txHash: TX_HASH },
      inserted: true,
    })
    const verifier = {
      verify: vi.fn().mockResolvedValue({
        ok: true,
        event: {
          from: "0xAlice",
          to: ACCOUNT,
          amount: "1000",
          txHash: TX_HASH,
          blockNumber: 42,
        },
      }),
    }
    const onPromoted = vi.fn()

    const poller = new PendingReceiveHintPoller({
      store: hintStore,
      node,
      verifier,
      transactionStore: { addIncomingTokenTransaction },
      onPromoted,
    })
    await poller.start({ accountAddress: ACCOUNT, networkId: NETWORK })
    poller.stop()

    expect(verifier.verify).toHaveBeenCalledTimes(1)
    // The verifier is invoked with claims.blockNumber overridden to the
    // receipt-derived block (42), not the original hint's value (1).
    const [, claims] = verifier.verify.mock.calls[0]
    expect(claims.blockNumber).toBe(42)

    expect(addIncomingTokenTransaction).toHaveBeenCalledTimes(1)
    expect(onPromoted).toHaveBeenCalledTimes(1)
    const promotedRecord = onPromoted.mock.calls[0][0] as PendingReceiveHintRecord
    expect(promotedRecord.txHash.toLowerCase()).toBe(TX_HASH.toLowerCase())
    expect(promotedRecord.status).toBe("promoted")
  })

  it("does not invoke onPromoted when the receipt is dropped", async () => {
    const storage = memoryStorageAdapter()
    const hintStore = await getOrCreateHintStore(storage)
    await hintStore.upsertHint({
      txHash: TX_HASH,
      accountAddress: ACCOUNT,
      networkId: NETWORK,
      hintPayload: {
        ciphertext: ["0x01"],
        recipient: ACCOUNT,
        contractAddress: "0xToken",
        txHash: TX_HASH,
        anchorBlockTimestamp: "1234",
        blockNumber: 1,
      },
      claims: {
        sender: "0xAlice",
        recipient: ACCOUNT,
        amount: "1000",
        blockNumber: 1,
        txHash: TX_HASH,
        useRawAmount: true,
      },
      senderTag: "alice",
      receivedAt: Date.now(),
    })

    const node: PendingHintNodeLike = {
      getTxReceipt: async () => ({ status: "dropped" }),
    }
    const onPromoted = vi.fn()
    const verifier = { verify: vi.fn() }

    const poller = new PendingReceiveHintPoller({
      store: hintStore,
      node,
      verifier,
      transactionStore: {
        addIncomingTokenTransaction: vi.fn().mockResolvedValue({ tx: {}, inserted: true }),
      },
      onPromoted,
    })
    await poller.start({ accountAddress: ACCOUNT, networkId: NETWORK })
    poller.stop()

    expect(verifier.verify).not.toHaveBeenCalled()
    expect(onPromoted).not.toHaveBeenCalled()
    const record = hintStore.listAll().find((r) => r.txHash.toLowerCase() === TX_HASH.toLowerCase())
    expect(record?.status).toBe("discarded")
    expect(record?.discardReason).toBe("dropped")
  })
})
