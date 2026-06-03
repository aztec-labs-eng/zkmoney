import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  AccountStorage,
  TRANSACTIONS_STORAGE_KEY,
  TransactionStorage,
  globalEventEmitter,
} from "../../src/core"
import { TransactionTracker } from "../../src/core/services/transactions/TransactionTracker"
import type { Transaction, TokenInTxService } from "../../src/types"
import { InMemoryStorageAdapter } from "../__test-helpers__/InMemoryStorageAdapter"

const resetSingletons = () => {
  ;(AccountStorage as unknown as { instance: AccountStorage | null }).instance = null
  ;(TransactionStorage as unknown as { instance: TransactionStorage | null }).instance = null
}

const setup = () => {
  resetSingletons()
  const adapter = new InMemoryStorageAdapter()
  // AccountStorage must be initialized first: on an empty store, the
  // TransactionStorage load path runs its one-time legacy migration, which calls
  // AccountStorage.get() (which throws "First call requires parameter" if the
  // singleton is uninitialized). Mirrors TransactionStorage.test.ts setup.
  AccountStorage.get(adapter)
  const transactions = TransactionStorage.get(adapter)
  return { adapter, transactions }
}

const sampleToken = (overrides: Partial<TokenInTxService> = {}): TokenInTxService => ({
  name: "ETH",
  decimals: 18,
  logo: "https://example.com/eth.png",
  price: 1000,
  symbol: "ETH",
  address: "0xtoken",
  amount: 1,
  hasUnknownAmount: false,
  ...overrides,
})

const stubTracker = (queue: any[] = []) => {
  ;(TransactionTracker as unknown as { instance: any }).instance = null
  const tracker = TransactionTracker.getInstance()
  vi.spyOn(tracker, "getQueue").mockReturnValue(queue)
  return tracker
}

// Settled rows of various actions, all carrying a real `txHash`.
const settledSend = (overrides: Partial<Transaction> = {}): Transaction =>
  ({
    action: "send",
    token: sampleToken(),
    timestamp: 1,
    status: "success",
    txHash: "0xsend",
    to: "0xbob",
    kind: "send",
    ...overrides,
  }) as Transaction

const settledReceive = (overrides: Partial<Transaction> = {}): Transaction =>
  ({
    action: "receive",
    token: sampleToken(),
    timestamp: 2,
    status: "success",
    txHash: "0xrecv",
    from: "0xalice",
    to: "self",
    ...overrides,
  }) as Transaction

const settledFaucet = (overrides: Partial<Transaction> = {}): Transaction =>
  ({
    action: "faucet",
    token: sampleToken({ symbol: "WETH" }),
    timestamp: 3,
    status: "success",
    txHash: "0xfaucet",
    description: "Received tokens from faucet",
    ...overrides,
  }) as Transaction

describe("TransactionStorage.importRows", () => {
  beforeEach(() => {
    resetSingletons()
    stubTracker()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("imports settled send + receive + faucet rows into an empty store", async () => {
    const { transactions } = setup()

    const rows = [settledSend(), settledReceive(), settledFaucet()]
    const inserted = await transactions.importRows(rows)

    expect(inserted).toBe(3)
    const txs = await transactions.getTransactions()
    expect(txs).toHaveLength(3)
    expect(txs.map((t) => t.action).sort()).toEqual(["faucet", "receive", "send"])
  })

  it("imports both legs of a self-transfer that share one txHash (composite key)", async () => {
    const { transactions } = setup()

    // Self-transfer: the send and receive legs are persisted with the SAME
    // txHash. Keying by txHash alone would drop one — the composite key
    // `(txHash, action)` keeps both.
    const rows = [
      settledSend({ txHash: "0xself", to: "self" }),
      settledReceive({ txHash: "0xself", from: "self", to: "self" }),
    ]
    const inserted = await transactions.importRows(rows)

    expect(inserted).toBe(2)
    const txs = await transactions.getTransactions()
    expect(txs.filter((t) => t.txHash === "0xself")).toHaveLength(2)
    expect(txs.map((t) => t.action).sort()).toEqual(["receive", "send"])
  })

  it("imports a terminal failed/cancelled row with txHash === '' (synthetic id)", async () => {
    const { transactions } = setup()

    // A send that failed/cancelled before a hash came back from wallet.sendTx:
    // txHash is empty, so it is keyed by the synthetic id rather than dropped.
    const hashless = settledSend({
      txHash: "",
      status: "failed",
      detailedStatus: "cancelled" as any,
      endTime: 999,
    })
    const inserted = await transactions.importRows([hashless])

    expect(inserted).toBe(1)
    const txs = await transactions.getTransactions()
    expect(txs).toHaveLength(1)
    expect(txs[0]).toMatchObject({ action: "send", status: "failed", txHash: "" })
  })

  it("distinguishes two hashless rows by their synthetic content key", async () => {
    const { transactions } = setup()

    // Two hashless failed sends to different recipients are distinct rows; the
    // synthetic key folds in `to`/amount/endTime so they don't collapse.
    const a = settledSend({ txHash: "", status: "failed", to: "0xbob", endTime: 100 })
    const b = settledSend({ txHash: "", status: "failed", to: "0xcarol", endTime: 200 })
    const inserted = await transactions.importRows([a, b])

    expect(inserted).toBe(2)
    expect(await transactions.getTransactions()).toHaveLength(2)
  })

  it("is idempotent: re-importing the same rows inserts 0", async () => {
    const { transactions } = setup()

    const rows = [
      settledSend(),
      settledReceive(),
      settledFaucet(),
      settledSend({ txHash: "", status: "failed", to: "0xbob", endTime: 100 }),
    ]

    const first = await transactions.importRows(rows)
    expect(first).toBe(4)

    const second = await transactions.importRows(rows)
    expect(second).toBe(0)

    expect(await transactions.getTransactions()).toHaveLength(4)
  })

  it("de-dupes within a single batch (one hashed + one hashless duplicate)", async () => {
    const { transactions } = setup()

    const hashed = settledSend()
    const hashless = settledSend({ txHash: "", status: "failed", to: "0xbob", endTime: 100 })
    const inserted = await transactions.importRows([hashed, { ...hashed }, hashless, { ...hashless }])

    // Each appears twice in the batch but the second copy is a no-op.
    expect(inserted).toBe(2)
    expect(await transactions.getTransactions()).toHaveLength(2)
  })

  it("inserts only net-new rows against a pre-populated store, leaving existing rows untouched", async () => {
    const { transactions, adapter } = setup()

    const existing = settledSend({ txHash: "0xexisting", to: "0xexisting-recipient" })
    await adapter.setItem(TRANSACTIONS_STORAGE_KEY, JSON.stringify([existing]))

    const inserted = await transactions.importRows([
      settledSend({ txHash: "0xexisting", to: "should-not-overwrite" }),
      settledReceive({ txHash: "0xnew" }),
    ])

    // The colliding `(txHash, action)` is skipped; only the new row lands.
    expect(inserted).toBe(1)

    const txs = await transactions.getTransactions()
    expect(txs).toHaveLength(2)
    const existingAfter = txs.find((t) => t.txHash === "0xexisting") as Transaction & { to?: string }
    expect(existingAfter.to).toBe("0xexisting-recipient")
  })

  it("emits transactionsUpdated when rows are inserted", async () => {
    const { transactions } = setup()
    const handler = vi.fn()
    globalEventEmitter.onTransactionsUpdated(handler)

    try {
      await transactions.importRows([settledSend(), settledReceive()])
      expect(handler).toHaveBeenCalledTimes(1)
    } finally {
      globalEventEmitter.offTransactionsUpdated(handler)
    }
  })

  it("does NOT emit transactionsUpdated when nothing is inserted", async () => {
    const { transactions } = setup()
    await transactions.importRows([settledSend()])

    const handler = vi.fn()
    globalEventEmitter.onTransactionsUpdated(handler)

    try {
      const inserted = await transactions.importRows([settledSend()])
      expect(inserted).toBe(0)
      expect(handler).not.toHaveBeenCalled()
    } finally {
      globalEventEmitter.offTransactionsUpdated(handler)
    }
  })

  it("merges into the existing list so a subsequent getTransactions reflects both", async () => {
    const { transactions } = setup()

    // Seed via the normal write API, then import a disjoint set.
    await transactions.addTokenTransaction(
      "send",
      sampleToken(),
      "success",
      "0xpre-existing",
      "0xbob",
      undefined,
    )

    const inserted = await transactions.importRows([
      settledReceive({ txHash: "0ximported-recv" }),
      settledFaucet({ txHash: "0ximported-faucet" }),
    ])
    expect(inserted).toBe(2)

    const txs = await transactions.getTransactions()
    expect(txs).toHaveLength(3)
    expect(txs.map((t) => t.txHash).sort()).toEqual([
      "0ximported-faucet",
      "0ximported-recv",
      "0xpre-existing",
    ])
    // The pre-existing row is untouched.
    expect(txs.find((t) => t.txHash === "0xpre-existing")).toMatchObject({
      action: "send",
      status: "success",
      to: "0xbob",
    })
  })
})
