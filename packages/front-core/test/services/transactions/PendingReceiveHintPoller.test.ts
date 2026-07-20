import { describe, expect, it } from "vitest"

import { InMemoryStorageAdapter } from "../../__test-helpers__/InMemoryStorageAdapter"
import {
  PendingReceiveHintPoller,
  PendingReceiveHintStore,
} from "../../../src/core/services/transactions"
import type { NodeLike, TxReceiptLike } from "../../../src/core/services/transactions/nodeLike"
import type {
  ITokenTransferVerifier,
  TransferEventClaimsEnvelope,
  NewIncomingTokenTx,
} from "../../../src/xmtp/receiverTypes"
import {
  fakeIncomingTokenTx,
  makeReceipt,
  makeScheduler,
  makeXmtpReceiveClaims,
  type FakeScheduler,
} from "../../utils/xmtpReceiveFixtures"

const ACCT = "0xAlice"
const NET = "testnet-alpha"
const TX = "0xabc"

interface Harness {
  store: PendingReceiveHintStore
  poller: PendingReceiveHintPoller
  sched: FakeScheduler
  addedTxs: NewIncomingTokenTx[]
  promoted: string[]
  tracked: Array<{ txHash: string; anchor?: { blockNumber?: number; blockHash?: string } }>
  verifierInputs: Array<{ claims: TransferEventClaimsEnvelope }>
  setReceipt: (r: TxReceiptLike | Error) => void
  setVerifier: (
    v:
      | { kind: "ok"; from: string }
      | { kind: "false" }
      | { kind: "throws"; err: unknown }
      | { kind: "sequence"; results: Array<"ok" | "false"> },
  ) => void
  setStoreFailure: (err: Error | null) => void
  /** Fire the injected "pending hint added" wake signal. */
  emitHintAdded: () => void
}

function makeHarness(overrides: {
  receipt?: TxReceiptLike | Error
  insertedDefault?: boolean
} = {}): Harness {
  const storage = new InMemoryStorageAdapter()
  const store = new PendingReceiveHintStore({ storage })
  const sched = makeScheduler()

  let currentReceipt: TxReceiptLike | Error = overrides.receipt ?? makeReceipt({ status: "pending" })
  let verifierConfig:
    | { kind: "ok"; from: string }
    | { kind: "false" }
    | { kind: "throws"; err: unknown }
    | { kind: "sequence"; results: Array<"ok" | "false">; idx: number } = { kind: "false" }
  let storeFailure: Error | null = null

  const node: NodeLike = {
    async getTxReceipt() {
      if (currentReceipt instanceof Error) throw currentReceipt
      return currentReceipt
    },
  }

  const verifier: ITokenTransferVerifier = {
    async verify() {
      const cfg = verifierConfig
      if (cfg.kind === "throws") throw cfg.err
      if (cfg.kind === "ok") {
        return {
          ok: true,
          event: {
            from: cfg.from,
            to: ACCT,
            amount: "1000",
            txHash: TX,
            blockNumber: 99,
          },
        }
      }
      if (cfg.kind === "false") {
        return { ok: false, reason: "rejected" }
      }
      // sequence
      const result = cfg.results[cfg.idx] ?? "false"
      cfg.idx++
      if (result === "ok") {
        return {
          ok: true,
          event: {
            from: "0xsender",
            to: ACCT,
            amount: "1000",
            txHash: TX,
            blockNumber: 99,
          },
        }
      }
      return { ok: false, reason: "rejected" }
    },
  }

  const addedTxs: NewIncomingTokenTx[] = []
  const promoted: string[] = []
  const verifierInputs: Array<{ claims: TransferEventClaimsEnvelope }> = []
  const insertedDefault = overrides.insertedDefault ?? true

  const originalVerify = verifier.verify.bind(verifier)
  verifier.verify = async (verifierClaims) => {
    verifierInputs.push({ claims: verifierClaims })
    return originalVerify(verifierClaims)
  }

  const transactionStore = {
    async addIncomingTokenTransaction(input: NewIncomingTokenTx) {
      if (storeFailure) throw storeFailure
      addedTxs.push(input)
      return { tx: fakeIncomingTokenTx(input), inserted: insertedDefault }
    },
  }

  // Inject a per-harness wake source instead of the global emitter so tests
  // stay isolated (the real store still emits globally on insert, but no
  // global listener is wired here).
  const hintAddedListeners = new Set<() => void>()
  const emitHintAdded = () => {
    for (const listener of hintAddedListeners) listener()
  }

  const tracked: Harness["tracked"] = []

  const poller = new PendingReceiveHintPoller({
    store,
    node,
    verifier,
    transactionStore,
    tracker: {
      track: (txHash, anchor) => {
        tracked.push({ txHash, anchor })
      },
    },
    onPromoted: (record) => {
      promoted.push(record.txHash)
    },
    scheduler: sched,
    now: sched.now,
    subscribeHintAdded: (listener) => {
      hintAddedListeners.add(listener)
      return () => hintAddedListeners.delete(listener)
    },
  })

  return {
    store,
    poller,
    sched,
    addedTxs,
    promoted,
    tracked,
    verifierInputs,
    setReceipt: (r) => {
      currentReceipt = r
    },
    setVerifier: (v) => {
      if (v.kind === "sequence") {
        verifierConfig = { ...v, idx: 0 }
      } else {
        verifierConfig = v
      }
    },
    setStoreFailure: (err) => {
      storeFailure = err
    },
    emitHintAdded,
  }
}

async function seedPending(
  store: PendingReceiveHintStore,
  overrides: { txHash?: string; receivedAt?: number } = {},
) {
  const result = await store.upsertHint({
    txHash: overrides.txHash ?? TX,
    accountAddress: ACCT,
    networkId: NET,
    claims: makeXmtpReceiveClaims({ recipient: ACCT, txHash: TX, blockNumber: 50 }),
    senderTag: "alice",
    xmtpMessageId: "msg-1",
    memo: "thx",
    tokenAddress: "0xcontract",
    tokenSymbol: "BOLD",
    tokenDecimals: 6,
    receivedAt: overrides.receivedAt ?? 1_000,
  })
  return result.record
}

/** Let an internally `void`-ed `tickNow()` (fired by the wake listener) run. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

// ---------------------------------------------------------------------------
// Hint-added wake
// ---------------------------------------------------------------------------

describe("PendingReceiveHintPoller hint-added wake", () => {
  it("processes a hint that arrives while the poller is idle, when woken", async () => {
    const h = makeHarness({ receipt: makeReceipt({ status: "checkpointed", blockNumber: 99 }) })
    h.setVerifier({ kind: "ok", from: "0xsenderL2" })

    // Start with NO pending hints → the poller ticks once and goes idle
    // (it only reschedules while hints remain). Nothing promoted yet.
    await h.poller.start({ accountAddress: ACCT, networkId: NET })
    expect(h.promoted).toEqual([])

    // A deferred receive lands while idle. Without the wake this would sit
    // unprocessed until the next foreground transition / restart.
    await seedPending(h.store)
    h.emitHintAdded()
    await flush()

    expect(h.promoted).toEqual([TX])
  })

  it("does not wake after stop() (listener unsubscribed)", async () => {
    const h = makeHarness({ receipt: makeReceipt({ status: "checkpointed", blockNumber: 99 }) })
    h.setVerifier({ kind: "ok", from: "0xsenderL2" })

    await h.poller.start({ accountAddress: ACCT, networkId: NET })
    h.poller.stop()

    await seedPending(h.store)
    h.emitHintAdded()
    await flush()

    expect(h.promoted).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Per-tick algorithm
// ---------------------------------------------------------------------------

describe("PendingReceiveHintPoller per-tick algorithm", () => {
  it("pending → receipt mined → verifier ok → addIncomingTokenTransaction called, markPromoted, onPromoted fires", async () => {
    const h = makeHarness({ receipt: makeReceipt({ status: "checkpointed", blockNumber: 99 }) })
    h.setVerifier({ kind: "ok", from: "0xsenderL2" })
    await seedPending(h.store)

    await h.poller.start({ accountAddress: ACCT, networkId: NET })

    expect(h.addedTxs).toHaveLength(1)
    expect(h.addedTxs[0].txHash).toBe(TX)
    expect(h.addedTxs[0].senderL2Address).toBe("0xsenderL2")
    expect(h.addedTxs[0].from).toBe("alice")
    expect(h.addedTxs[0].to).toBe(ACCT)
    expect(h.promoted).toEqual([TX])
    expect(h.verifierInputs[0].claims.blockNumber).toBe(99)
    const stored = h.store.getRecord(TX, ACCT, NET)
    expect(stored?.status).toBe("promoted")
    h.poller.stop()
  })

  it("pending → receipt mined → verifier false × 3 → markDiscarded('claim_invalid')", async () => {
    const h = makeHarness({ receipt: makeReceipt({ status: "checkpointed", blockNumber: 99 }) })
    h.setVerifier({ kind: "false" })
    await seedPending(h.store)

    await h.poller.tickNow() // not running yet → no-op
    await h.poller.start({ accountAddress: ACCT, networkId: NET })

    // After tick 1: retryCount=1
    let rec = h.store.getRecord(TX, ACCT, NET)
    expect(rec?.status).toBe("pending")
    expect(rec?.retryCount).toBe(1)

    await h.poller.tickNow()
    rec = h.store.getRecord(TX, ACCT, NET)
    expect(rec?.status).toBe("pending")
    expect(rec?.retryCount).toBe(2)

    await h.poller.tickNow()
    rec = h.store.getRecord(TX, ACCT, NET)
    expect(rec?.status).toBe("discarded")
    expect(rec?.discardReason).toBe("claim_invalid")
    expect(h.addedTxs).toHaveLength(0)
    h.poller.stop()
  })

  it("pending → receipt mined → verifier false × 2 then ok → promoted (not discarded)", async () => {
    const h = makeHarness({ receipt: makeReceipt({ status: "checkpointed", blockNumber: 99 }) })
    h.setVerifier({ kind: "sequence", results: ["false", "false", "ok"] })
    await seedPending(h.store)

    await h.poller.start({ accountAddress: ACCT, networkId: NET })
    expect(h.store.getRecord(TX, ACCT, NET)?.retryCount).toBe(1)

    await h.poller.tickNow()
    expect(h.store.getRecord(TX, ACCT, NET)?.retryCount).toBe(2)

    await h.poller.tickNow()
    const final = h.store.getRecord(TX, ACCT, NET)
    expect(final?.status).toBe("promoted")
    expect(h.addedTxs).toHaveLength(1)
    h.poller.stop()
  })

  it("pending → receipt.status === 'dropped' → markDiscarded('dropped'), no verifier call", async () => {
    let verifierCalls = 0
    const h = makeHarness({ receipt: makeReceipt({ status: "dropped" }) })
    h.setVerifier({ kind: "ok", from: "0xsenderL2" })
    // Override the verifier to track calls.
    const origVerify = (h.poller as unknown as { verifier: ITokenTransferVerifier }).verifier.verify
    ;(h.poller as unknown as { verifier: ITokenTransferVerifier }).verifier.verify = async (...args) => {
      verifierCalls++
      return origVerify.apply(
        (h.poller as unknown as { verifier: ITokenTransferVerifier }).verifier,
        args,
      )
    }
    await seedPending(h.store)

    await h.poller.start({ accountAddress: ACCT, networkId: NET })
    const stored = h.store.getRecord(TX, ACCT, NET)
    expect(stored?.status).toBe("discarded")
    expect(stored?.discardReason).toBe("dropped")
    expect(verifierCalls).toBe(0)
    expect(h.addedTxs).toHaveLength(0)
    h.poller.stop()
  })

  it("pending → receipt.blockNumber === undefined → no verifier call, lastCheckedAt updated, stays pending", async () => {
    let verifierCalls = 0
    const h = makeHarness({ receipt: makeReceipt({ status: "pending" }) })
    ;(h.poller as unknown as { verifier: ITokenTransferVerifier }).verifier.verify = async () => {
      verifierCalls++
      return { ok: false, reason: "rejected" }
    }
    await seedPending(h.store)

    await h.poller.start({ accountAddress: ACCT, networkId: NET })
    const stored = h.store.getRecord(TX, ACCT, NET)
    expect(stored?.status).toBe("pending")
    expect(stored?.lastCheckedAt).toBeDefined()
    expect(stored?.retryCount).toBe(0)
    expect(verifierCalls).toBe(0)
    h.poller.stop()
  })

  // AE4: promoted incoming rows enter the confirmation watch set with a block anchor.
  it("promotion stamps the receipt blockNumber on the row and registers the tx with the tracker", async () => {
    const h = makeHarness({ receipt: makeReceipt({ status: "checkpointed", blockNumber: 99 }) })
    h.setVerifier({ kind: "ok", from: "0xsenderL2" })
    await seedPending(h.store)

    await h.poller.start({ accountAddress: ACCT, networkId: NET })

    expect(h.addedTxs).toHaveLength(1)
    expect(h.addedTxs[0].blockNumber).toBe(99)
    expect(h.tracked).toEqual([{ txHash: TX, anchor: { blockNumber: 99 } }])
    h.poller.stop()
  })

  it("never-promoted hint (dropped) → no row, no tracker registration", async () => {
    const h = makeHarness({ receipt: makeReceipt({ status: "dropped" }) })
    h.setVerifier({ kind: "ok", from: "0xsenderL2" })
    await seedPending(h.store)

    await h.poller.start({ accountAddress: ACCT, networkId: NET })

    expect(h.store.getRecord(TX, ACCT, NET)?.status).toBe("discarded")
    expect(h.addedTxs).toHaveLength(0)
    expect(h.tracked).toHaveLength(0)
    h.poller.stop()
  })

  // Promotion is gated on a mined receipt (blockNumber defined), so an
  // undefined-anchor promotion is unreachable; assert the gate does no tracking.
  it("receipt without blockNumber → stays pending, no tracker registration", async () => {
    const h = makeHarness({ receipt: makeReceipt({ status: "pending" }) })
    await seedPending(h.store)

    await h.poller.start({ accountAddress: ACCT, networkId: NET })

    expect(h.store.getRecord(TX, ACCT, NET)?.status).toBe("pending")
    expect(h.tracked).toHaveLength(0)
    h.poller.stop()
  })

  it("pending → expiresAt past → markDiscarded('expired') regardless of receipt", async () => {
    let receiptCalls = 0
    const h = makeHarness()
    // wrap the node's getTxReceipt to count calls.
    const origNode = (h.poller as unknown as { node: NodeLike }).node
    ;(h.poller as unknown as { node: NodeLike }).node = {
      async getTxReceipt(t) {
        receiptCalls++
        return origNode.getTxReceipt(t)
      },
    }
    // Seed an already-expired record.
    await seedPending(h.store, { receivedAt: 1 })
    // Advance virtual time past expiry.
    await h.sched.advance(25 * 60 * 60 * 1000)

    await h.poller.start({ accountAddress: ACCT, networkId: NET })
    const stored = h.store.getRecord(TX, ACCT, NET)
    expect(stored?.status).toBe("discarded")
    expect(stored?.discardReason).toBe("expired")
    expect(receiptCalls).toBe(0)
    h.poller.stop()
  })

  it("pending → node.getTxReceipt throws → lastCheckError set, stays pending, no status change", async () => {
    const h = makeHarness({ receipt: new Error("rpc failure") })
    await seedPending(h.store)

    await h.poller.start({ accountAddress: ACCT, networkId: NET })
    const stored = h.store.getRecord(TX, ACCT, NET)
    expect(stored?.status).toBe("pending")
    expect(stored?.lastCheckError).toBe("rpc failure")
    expect(stored?.lastCheckedAt).toBeDefined()
    expect(stored?.retryCount).toBe(0)
    h.poller.stop()
  })

  it("verifier ok + addIncomingTokenTransaction throws → stays pending (no retryCount bump); succeeds on retry", async () => {
    const h = makeHarness({ receipt: makeReceipt({ status: "checkpointed", blockNumber: 99 }) })
    h.setVerifier({ kind: "ok", from: "0xsenderL2" })
    h.setStoreFailure(new Error("transient db failure"))
    await seedPending(h.store)

    // Tick 1 — write throws. Transient downstream failure must not burn the
    // verifier retry budget.
    await h.poller.start({ accountAddress: ACCT, networkId: NET })
    let rec = h.store.getRecord(TX, ACCT, NET)
    expect(rec?.status).toBe("pending")
    expect(rec?.retryCount).toBe(0)
    expect(rec?.lastCheckError).toBe("transient db failure")
    expect(h.addedTxs).toHaveLength(0)
    expect(h.promoted).toEqual([])

    // Tick 2 — write succeeds. Promotes; retryCount stays 0.
    h.setStoreFailure(null)
    await h.poller.tickNow()
    rec = h.store.getRecord(TX, ACCT, NET)
    expect(rec?.status).toBe("promoted")
    expect(rec?.retryCount).toBe(0)
    expect(h.addedTxs).toHaveLength(1)
    expect(h.addedTxs[0].txHash).toBe(TX)
    expect(h.promoted).toEqual([TX])
    h.poller.stop()
  })

  it("already-confirmed row in TransactionStorage (inserted=false) → markPromoted still flips status; no duplicate ", async () => {
    const h = makeHarness({
      receipt: makeReceipt({ status: "checkpointed", blockNumber: 99 }),
      insertedDefault: false,
    })
    h.setVerifier({ kind: "ok", from: "0xsenderL2" })
    await seedPending(h.store)

    await h.poller.start({ accountAddress: ACCT, networkId: NET })
    expect(h.addedTxs).toHaveLength(1) // call is made; idempotency lives in TransactionStorage
    const stored = h.store.getRecord(TX, ACCT, NET)
    expect(stored?.status).toBe("promoted")
    expect(h.promoted).toEqual([TX])
    h.poller.stop()
  })
})

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

describe("PendingReceiveHintPoller lifecycle", () => {
  it("start loads pending records and runs an immediate tick", async () => {
    const h = makeHarness({ receipt: makeReceipt({ status: "checkpointed", blockNumber: 99 }) })
    h.setVerifier({ kind: "ok", from: "0xs" })
    await seedPending(h.store)

    await h.poller.start({ accountAddress: ACCT, networkId: NET })
    expect(h.addedTxs).toHaveLength(1)
    h.poller.stop()
  })

  it("schedules a next tick when records remain pending after a tick", async () => {
    const h = makeHarness({ receipt: makeReceipt({ status: "pending" }) })
    await seedPending(h.store)

    await h.poller.start({ accountAddress: ACCT, networkId: NET })
    expect(h.sched.pendingCount()).toBe(1)
    h.poller.stop()
  })

  it("no next tick scheduled when no pending records remain", async () => {
    const h = makeHarness({ receipt: makeReceipt({ status: "dropped" }) })
    await seedPending(h.store)

    await h.poller.start({ accountAddress: ACCT, networkId: NET })
    expect(h.sched.pendingCount()).toBe(0)
    h.poller.stop()
  })

  it("overlapping tickNow calls coalesce via the in-flight guard", async () => {
    let inflight = 0
    let maxInflight = 0
    const storage = new InMemoryStorageAdapter()
    const store = new PendingReceiveHintStore({ storage })
    const sched = makeScheduler()
    const node: NodeLike = {
      async getTxReceipt() {
        inflight++
        maxInflight = Math.max(maxInflight, inflight)
        await Promise.resolve()
        await Promise.resolve()
        inflight--
        return makeReceipt({ status: "pending" })
      },
    }
    const verifier: ITokenTransferVerifier = {
      async verify() {
        return { ok: false, reason: "rejected" }
      },
    }
    const transactionStore = {
      async addIncomingTokenTransaction(input: NewIncomingTokenTx) {
        return { tx: fakeIncomingTokenTx(input), inserted: true }
      },
    }
    const poller = new PendingReceiveHintPoller({
      store,
      node,
      verifier,
      transactionStore,
      scheduler: sched,
      now: sched.now,
    })
    await seedPending(store)

    const p1 = poller.start({ accountAddress: ACCT, networkId: NET })
    const p2 = poller.tickNow()
    const p3 = poller.tickNow()
    await Promise.all([p1, p2, p3])
    expect(maxInflight).toBe(1)
    poller.stop()
  })

  it("stop clears the timer and prevents further scheduled work", async () => {
    const h = makeHarness({ receipt: makeReceipt({ status: "pending" }) })
    await seedPending(h.store)

    await h.poller.start({ accountAddress: ACCT, networkId: NET })
    expect(h.sched.pendingCount()).toBe(1)
    h.poller.stop()
    expect(h.sched.pendingCount()).toBe(0)
    await h.sched.advance(60_000)
    expect(h.sched.pendingCount()).toBe(0)
  })

  it("account/network switch stops the previous context and starts fresh for the new one", async () => {
    const h = makeHarness({ receipt: makeReceipt({ status: "pending" }) })
    await seedPending(h.store)

    await h.poller.start({ accountAddress: ACCT, networkId: NET })
    expect(h.sched.pendingCount()).toBe(1)

    await h.poller.start({ accountAddress: ACCT, networkId: "other-net" })
    // Previous timer cleared; new context has no pending records, so no timer.
    expect(h.sched.pendingCount()).toBe(0)
    h.poller.stop()
  })

  it("tickNow returns without work when not running", async () => {
    const h = makeHarness()
    await h.poller.tickNow()
    expect(h.sched.pendingCount()).toBe(0)
  })

  it("tickNow after stop is a no-op", async () => {
    const h = makeHarness({ receipt: makeReceipt({ status: "pending" }) })
    await seedPending(h.store)
    await h.poller.start({ accountAddress: ACCT, networkId: NET })
    h.poller.stop()
    await h.poller.tickNow()
    expect(h.sched.pendingCount()).toBe(0)
  })
})
