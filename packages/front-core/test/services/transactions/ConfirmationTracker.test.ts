import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { QueueStatus } from "@obsidion/sdk"
import { AccountStorage, NetworkStorage, TransactionStorage } from "../../../src/core"
import { TransactionTracker } from "../../../src/core/services/transactions/TransactionTracker"
import {
  ConfirmationTracker,
  type ConfirmationOutcome,
} from "../../../src/core/services/transactions/ConfirmationTracker"
import type { ReorgTxReceiptLike } from "../../../src/core/services/chain/receiptTypes"
import type { TokenInTxService } from "../../../src/types"
import type { L2Tips } from "@aztec/stdlib/block"
import { InMemoryStorageAdapter } from "../../__test-helpers__/InMemoryStorageAdapter"
import { makeTips } from "../../__test-helpers__/chainTips"

vi.mock("@aztec/aztec.js/node", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@aztec/aztec.js/node")>()
  return { ...actual, createAztecNodeClient: vi.fn() }
})

const TX = "0x" + "ab".repeat(32)
const TX2 = "0x" + "cd".repeat(32)

const sampleToken = (): TokenInTxService => ({
  name: "ETH",
  decimals: 18,
  logo: "https://example.com/eth.png",
  price: 1000,
  symbol: "ETH",
  address: "0xtoken",
  amount: 1,
  hasUnknownAmount: false,
})

const resetSingletons = () => {
  ;(AccountStorage as unknown as { instance: AccountStorage | null }).instance = null
  ;(TransactionStorage as unknown as { instance: TransactionStorage | null }).instance = null
  ;(NetworkStorage as unknown as { instance: NetworkStorage | null }).instance = null
  ConfirmationTracker.reset()
}

const stubTracker = () => {
  ;(TransactionTracker as unknown as { instance: unknown }).instance = null
  const tracker = TransactionTracker.getInstance()
  vi.spyOn(tracker, "getQueue").mockReturnValue([])
}

/** Scripted node: per-hash FIFO of receipts; "throw" entries reject; last value repeats. */
function makeNode() {
  const scripts = new Map<string, Array<ReorgTxReceiptLike | "throw">>()
  const calls: string[] = []
  return {
    script(txHash: string, ...entries: Array<ReorgTxReceiptLike | "throw">) {
      scripts.set(txHash.toLowerCase(), entries)
    },
    calls,
    node: {
      async getTxReceipt(txHash: string): Promise<ReorgTxReceiptLike> {
        calls.push(txHash.toLowerCase())
        const queue = scripts.get(txHash.toLowerCase())
        if (!queue || queue.length === 0) throw new Error("no script for " + txHash)
        const entry =
          queue.length === 1 ? queue[0] : (queue.shift() as ReorgTxReceiptLike | "throw")
        if (entry === "throw") throw new Error("rpc down")
        return entry
      },
    },
  }
}

function makeSched() {
  let cb: (() => unknown) | null = null
  return {
    scheduler: {
      setInterval: (fn: () => void, _ms: number) => {
        cb = fn
        return 1
      },
      clearInterval: (_handle: unknown) => {
        cb = null
      },
    },
    tick: async () => {
      await cb?.()
    },
  }
}

type ReorgEvent = { type: "reorg"; divergence: number } | { type: "deep-reorg" }

function makeWatcher() {
  const listeners: Array<(e: ReorgEvent) => void> = []
  const stateListeners: Array<(tips: L2Tips) => void> = []
  return {
    watcher: {
      subscribe(l: (e: ReorgEvent) => void) {
        listeners.push(l)
        return () => {}
      },
      subscribeChainState(l: (tips: L2Tips) => void) {
        stateListeners.push(l)
        return () => {}
      },
    },
    emit: (e: ReorgEvent) => {
      for (const l of listeners) l(e)
    },
    emitTips: (tips: L2Tips) => {
      for (const l of stateListeners) l(tips)
    },
  }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

async function seedConfirmed(txHash = TX, blockNumber = 42, blockHash = "0xblock42") {
  const transactions = TransactionStorage.get()
  await transactions.addTokenTransaction(
    "send",
    sampleToken(),
    "pending",
    txHash,
    "0xr",
    "q-" + txHash.slice(-4),
  )
  await transactions.updateTransaction(
    (tx) => tx.txHash === txHash,
    (tx) => {
      tx.blockNumber = blockNumber
      tx.blockHash = blockHash
    },
  )
  await transactions.updateByTxHash(txHash, QueueStatus.SUCCESS, 1111)
}

function setup(opts: { graceWindowMs?: number } = {}) {
  resetSingletons()
  stubTracker()
  const adapter = new InMemoryStorageAdapter()
  AccountStorage.get(adapter)
  TransactionStorage.get(adapter)
  const chain = makeNode()
  const sched = makeSched()
  let nowMs = 1_000_000
  const tracker = ConfirmationTracker.get({
    node: chain.node,
    scheduler: sched.scheduler,
    now: () => nowMs,
    graceWindowMs: opts.graceWindowMs ?? 90_000,
  })
  const outcomes: ConfirmationOutcome[] = []
  tracker.subscribe((o) => outcomes.push(o))
  tracker.start()
  return {
    tracker,
    chain,
    sched,
    outcomes,
    advance: (ms: number) => {
      nowMs += ms
    },
  }
}

async function rowByHash(txHash: string) {
  const txs = await TransactionStorage.get().getTransactions()
  return txs.find((t) => (t.txHash ?? "").toLowerCase() === txHash.toLowerCase())!
}

describe("ConfirmationTracker", () => {
  beforeEach(() => resetSingletons())
  afterEach(() => {
    ConfirmationTracker.reset()
    vi.restoreAllMocks()
  })

  it("reorg regression then re-inclusion within grace → demote, re-confirm quietly, anchor rewritten, no grace-expired", async () => {
    const { tracker, chain, sched, outcomes } = setup()
    await seedConfirmed()
    tracker.track(TX, { blockNumber: 42, blockHash: "0xblock42" })

    chain.script(
      TX,
      { status: "pending" },
      { status: "proposed", blockNumber: 50, blockHash: "0xblock50" },
    )

    await sched.tick()
    await flush()
    expect(outcomes).toEqual([{ type: "demoted", txHash: TX }])
    let row = await rowByHash(TX)
    expect(row.status).toBe("pending")
    expect(row.reorgEpoch).toBe(1)

    await sched.tick()
    await flush()
    expect(outcomes).toEqual([
      { type: "demoted", txHash: TX },
      { type: "re-confirmed", txHash: TX, hadAlerted: false, reorgEpoch: 1 },
    ])
    row = await rowByHash(TX)
    expect(row.status).toBe("success")
    expect(row.blockNumber).toBe(50)
    expect(row.blockHash).toBe("0xblock50")
    expect(outcomes.some((o) => o.type === "grace-expired")).toBe(false)
  })

  it("same-height re-inclusion — same block number, new hash → demote, then re-confirm at the new anchor", async () => {
    const { tracker, chain, sched, outcomes } = setup()
    await seedConfirmed()
    tracker.track(TX, { blockNumber: 42, blockHash: "0xblock42" })

    chain.script(TX, { status: "proposed", blockNumber: 42, blockHash: "0xblock42b" })

    await sched.tick()
    await flush()
    expect(outcomes).toEqual([{ type: "demoted", txHash: TX }])
    let row = await rowByHash(TX)
    expect(row.status).toBe("pending")
    expect(row.reorgEpoch).toBe(1)

    await sched.tick()
    await flush()
    expect(outcomes[1]).toEqual({
      type: "re-confirmed",
      txHash: TX,
      hadAlerted: false,
      reorgEpoch: 1,
    })
    row = await rowByHash(TX)
    expect(row.status).toBe("success")
    expect(row.blockNumber).toBe(42)
    expect(row.blockHash).toBe("0xblock42b")
  })

  it("dropped → failed immediately, store lands failed, entry untracked", async () => {
    const { tracker, chain, sched, outcomes } = setup()
    await seedConfirmed()
    tracker.track(TX, { blockNumber: 42 })
    chain.script(TX, { status: "dropped" })

    await sched.tick()
    await flush()
    expect(outcomes).toEqual([{ type: "failed", txHash: TX, reorgEpoch: 1 }])
    const row = await rowByHash(TX)
    expect(row.status).toBe("failed")

    const before = chain.calls.length
    await sched.tick()
    await flush()
    expect(chain.calls.length).toBe(before)
  })

  it("reorg event with divergence above the entry's anchor leaves the entry untouched; anchorless entries re-check", async () => {
    const { tracker, chain } = setup()
    await seedConfirmed(TX, 42)
    tracker.track(TX, { blockNumber: 42 })
    tracker.track(TX2) // no anchor yet
    chain.script(TX, { status: "proposed", blockNumber: 42, blockHash: "0xblock42" })
    chain.script(TX2, { status: "proposed", blockNumber: 90, blockHash: "0xblock90" })

    const { watcher, emit } = makeWatcher()
    tracker.connectWatcher(watcher)
    emit({ type: "reorg", divergence: 100 })
    await flush()

    expect(chain.calls).toContain(TX2.toLowerCase())
    expect(chain.calls).not.toContain(TX.toLowerCase())
  })

  it("deep-reorg re-checks every entry", async () => {
    const { tracker, chain } = setup()
    tracker.track(TX, { blockNumber: 42 })
    tracker.track(TX2, { blockNumber: 900 })
    chain.script(TX, { status: "proposed", blockNumber: 42 })
    chain.script(TX2, { status: "proposed", blockNumber: 900 })

    const { watcher, emit } = makeWatcher()
    tracker.connectWatcher(watcher)
    emit({ type: "deep-reorg" })
    await flush()

    expect(chain.calls).toContain(TX.toLowerCase())
    expect(chain.calls).toContain(TX2.toLowerCase())
  })

  it("a demoted proven-tier entry leaves the slow lane — re-confirm lands on the next tick, not after the proven cadence", async () => {
    const { tracker, chain, sched, outcomes, advance } = setup()
    await seedConfirmed()
    tracker.track(TX, { blockNumber: 42, blockHash: "0xblock42" })

    chain.script(
      TX,
      { status: "proven", blockNumber: 42, blockHash: "0xblock42" },
      { status: "pending" },
      { status: "proposed", blockNumber: 42, blockHash: "0xblock42b" },
    )

    await sched.tick() // healthy proven receipt → slow lane
    await flush()

    const { watcher, emit } = makeWatcher()
    tracker.connectWatcher(watcher)
    emit({ type: "deep-reorg" }) // forced recheck sees the regression despite the slow lane
    await flush()
    expect(outcomes).toEqual([{ type: "demoted", txHash: TX }])

    advance(1_000) // far below postProvenRecheckIntervalMs
    await sched.tick() // regular cadence must pick the demoted entry up immediately
    await flush()
    expect(outcomes[1]).toEqual({
      type: "re-confirmed",
      txHash: TX,
      hadAlerted: false,
      reorgEpoch: 1,
    })
  })

  it("finalized → emits finalized and untracks", async () => {
    const { tracker, chain, sched, outcomes } = setup()
    await seedConfirmed()
    tracker.track(TX, { blockNumber: 42 })
    chain.script(TX, { status: "finalized", blockNumber: 42, blockHash: "0xblock42" })

    await sched.tick()
    await flush()
    expect(outcomes).toEqual([{ type: "finalized", txHash: TX }])

    const before = chain.calls.length
    await sched.tick()
    await flush()
    expect(chain.calls.length).toBe(before)
  })

  it("grace deadline passes but the fresh receipt shows re-inclusion → no grace-expired", async () => {
    const { tracker, chain, sched, outcomes, advance } = setup({ graceWindowMs: 90_000 })
    await seedConfirmed()
    tracker.track(TX, { blockNumber: 42, blockHash: "0xblock42" })
    chain.script(
      TX,
      { status: "pending" },
      { status: "proposed", blockNumber: 55, blockHash: "0xblock55" },
    )

    await sched.tick()
    await flush()
    expect(outcomes).toEqual([{ type: "demoted", txHash: TX }])

    advance(120_000) // past the grace deadline while backgrounded
    await sched.tick()
    await flush()
    expect(outcomes).toEqual([
      { type: "demoted", txHash: TX },
      { type: "re-confirmed", txHash: TX, hadAlerted: false, reorgEpoch: 1 },
    ])
  })

  it("grace expiry with still-missing tx → grace-expired once, keeps watching, later re-inclusion is corrective (hadAlerted)", async () => {
    const { tracker, chain, sched, outcomes, advance } = setup({ graceWindowMs: 90_000 })
    await seedConfirmed()
    tracker.track(TX, { blockNumber: 42, blockHash: "0xblock42" })
    chain.script(
      TX,
      { status: "pending" },
      { status: "pending" },
      { status: "pending" },
      { status: "proposed", blockNumber: 60, blockHash: "0xblock60" },
    )

    await sched.tick()
    await flush()
    advance(120_000)
    await sched.tick()
    await flush()
    expect(outcomes).toEqual([
      { type: "demoted", txHash: TX },
      { type: "grace-expired", txHash: TX, reorgEpoch: 1 },
    ])

    // fires once
    await sched.tick()
    await flush()
    expect(outcomes.filter((o) => o.type === "grace-expired")).toHaveLength(1)

    await sched.tick()
    await flush()
    expect(outcomes.at(-1)).toEqual({
      type: "re-confirmed",
      txHash: TX,
      hadAlerted: true,
      reorgEpoch: 1,
    })
    const row = await rowByHash(TX)
    expect(row.status).toBe("success")
    expect(row.blockNumber).toBe(60)
  })

  it("getTxReceipt throw is transient: state held, no demote, retried next tick", async () => {
    const { tracker, chain, sched, outcomes } = setup()
    await seedConfirmed()
    tracker.track(TX, { blockNumber: 42, blockHash: "0xblock42" })
    chain.script(TX, "throw", { status: "proposed", blockNumber: 42, blockHash: "0xblock42" })

    await sched.tick()
    await flush()
    expect(outcomes).toEqual([])
    const row = await rowByHash(TX)
    expect(row.status).toBe("success")

    await sched.tick()
    await flush()
    expect(outcomes).toEqual([])
  })

  it("epoch guard: stale epoch-less SUCCESS after tracker demote stays blocked; tracker re-confirm carries the epoch", async () => {
    const { tracker, chain, sched } = setup()
    await seedConfirmed()
    tracker.track(TX, { blockNumber: 42, blockHash: "0xblock42" })
    chain.script(
      TX,
      { status: "pending" },
      { status: "proposed", blockNumber: 50, blockHash: "0xblock50" },
    )

    await sched.tick()
    await flush()
    // stale writer (no epoch) races in after the demote
    await TransactionStorage.get().updateByTxHash(TX, QueueStatus.SUCCESS, 9999)
    let row = await rowByHash(TX)
    expect(row.status).toBe("pending")

    await sched.tick()
    await flush()
    row = await rowByHash(TX)
    expect(row.status).toBe("success")
    expect(row.reorgEpoch).toBe(1)
  })

  it("freeze → terminal demote + exit-required per entry, no grace timers, no re-checking while frozen", async () => {
    const { tracker, chain, sched, outcomes, advance } = setup()
    await seedConfirmed(TX, 42, "0xblock42")
    await seedConfirmed(TX2, 43, "0xblock43")
    tracker.track(TX, { blockNumber: 42 })
    tracker.track(TX2, { blockNumber: 43 })
    chain.script(TX, { status: "proposed", blockNumber: 42 })
    chain.script(TX2, { status: "proposed", blockNumber: 43 })

    tracker.setFrozen(true)
    await flush()
    expect(outcomes).toEqual(
      expect.arrayContaining([
        { type: "exit-required", txHash: TX },
        { type: "exit-required", txHash: TX2 },
      ]),
    )
    expect(outcomes).toHaveLength(2)
    expect((await rowByHash(TX)).status).toBe("failed")
    expect((await rowByHash(TX2)).status).toBe("failed")

    advance(600_000)
    await sched.tick()
    await flush()
    expect(chain.calls).toHaveLength(0)
    expect(outcomes).toHaveLength(2)
  })

  it("lifecycle handoff: pending-resolved success registers the hash for tracking", async () => {
    const { tracker, chain, sched } = setup()
    let listener: ((e: { type: string; txHash?: string; outcome?: string }) => void) | null = null
    const fakeLifecycle = {
      subscribe(l: (e: { type: string; txHash?: string; outcome?: string }) => void) {
        listener = l
        return () => {}
      },
    }
    tracker.registerLifecycleHandoff(fakeLifecycle)
    listener!({ type: "pending-resolved", txHash: TX, outcome: "success" })
    listener!({ type: "pending-resolved", txHash: TX2, outcome: "dropped" })

    chain.script(TX, { status: "proposed", blockNumber: 42, blockHash: "0xblock42" })
    await sched.tick()
    await flush()
    expect(chain.calls).toContain(TX.toLowerCase())
    expect(chain.calls).not.toContain(TX2.toLowerCase())
  })

  it("reverted receipt at an included tier after demote → failed, never SUCCESS", async () => {
    const { tracker, chain, sched, outcomes } = setup()
    await seedConfirmed()
    tracker.track(TX, { blockNumber: 42, blockHash: "0xblock42" })
    chain.script(
      TX,
      { status: "pending" },
      { status: "proposed", blockNumber: 50, blockHash: "0xblock50", executionResult: "reverted" },
    )

    await sched.tick()
    await flush()
    await sched.tick()
    await flush()
    expect(outcomes.at(-1)).toEqual({ type: "failed", txHash: TX, reorgEpoch: 1 })
    const row = await rowByHash(TX)
    expect(row.status).toBe("failed")
    expect(row.reorgEpoch).toBe(1)
  })

  it("reverted finalized receipt → failed, not finalized", async () => {
    const { tracker, chain, sched, outcomes } = setup()
    await seedConfirmed()
    tracker.track(TX, { blockNumber: 42, blockHash: "0xblock42" })
    chain.script(TX, { status: "finalized", blockNumber: 42, executionResult: "reverted" })

    await sched.tick()
    await flush()
    expect(outcomes).toEqual([{ type: "failed", txHash: TX, reorgEpoch: 1 }])
    expect((await rowByHash(TX)).status).toBe("failed")

    // untracked: no further receipt fetches
    const before = chain.calls.length
    await sched.tick()
    await flush()
    expect(chain.calls.length).toBe(before)
  })

  it("undefined executionResult on an included receipt never flips a failed row to success", async () => {
    const { tracker, chain, sched, outcomes } = setup()
    await seedConfirmed()
    await TransactionStorage.get().updateByTxHash(TX, QueueStatus.FAILED, 2222)
    tracker.track(TX)
    chain.script(TX, { status: "proposed", blockNumber: 50, blockHash: "0xblock50" })

    await sched.tick()
    await flush()
    expect((await rowByHash(TX)).status).toBe("failed")
    expect(outcomes.some((o) => o.type === "re-confirmed")).toBe(false)
  })

  it("track with demoted state (pass handoff) → re-confirm fires with the seeded epoch", async () => {
    const { tracker, chain, sched, outcomes } = setup()
    await seedConfirmed()
    await TransactionStorage.get().demoteByTxHash(TX) // pass-side demote, epoch 1
    tracker.track(TX, { blockNumber: 42, blockHash: "0xblock42" }, { demoted: true, reorgEpoch: 1 })
    chain.script(TX, { status: "proposed", blockNumber: 50, blockHash: "0xblock50" })

    await sched.tick()
    await flush()
    expect(outcomes).toEqual([
      { type: "re-confirmed", txHash: TX, hadAlerted: false, reorgEpoch: 1 },
    ])
    const row = await rowByHash(TX)
    expect(row.status).toBe("success")
    expect(row.blockNumber).toBe(50)
    expect(row.reorgEpoch).toBe(1)
  })

  it("re-confirm re-reads the row epoch: external second demote does not strand the row", async () => {
    const { tracker, chain, sched, outcomes } = setup()
    await seedConfirmed()
    await TransactionStorage.get().demoteByTxHash(TX) // epoch 1
    tracker.track(TX, { blockNumber: 42, blockHash: "0xblock42" }, { demoted: true, reorgEpoch: 1 })
    await TransactionStorage.get().demoteByTxHash(TX) // deep reorg re-demotes: epoch 2
    chain.script(TX, { status: "proposed", blockNumber: 50, blockHash: "0xblock50" })

    await sched.tick()
    await flush()
    const row = await rowByHash(TX)
    expect(row.status).toBe("success")
    expect(row.reorgEpoch).toBe(2)
    expect(outcomes.at(-1)).toEqual({
      type: "re-confirmed",
      txHash: TX,
      hadAlerted: false,
      reorgEpoch: 2,
    })
  })

  it("a snapshot advances twenty known anchors with no receipt reads", async () => {
    const { tracker, chain, sched } = setup()
    const { watcher, emitTips } = makeWatcher()
    tracker.connectWatcher(watcher)
    for (let i = 0; i < 20; i++) {
      const hash = "0x" + (i + 1).toString(16).padStart(64, "0")
      await seedConfirmed(hash, 42 + i, "0xblock" + i)
      tracker.track(hash, { blockNumber: 42 + i, blockHash: "0xblock" + i })
    }

    emitTips(makeTips({ proposed: 100, checkpointed: 90, proven: 30, finalized: 20 }))
    await flush()
    await sched.tick() // the regular cadence must not undo the saving either
    await flush()

    expect(chain.calls).toHaveLength(0)
  })

  it("an anchor with no block hash takes the receipt path — same-height re-inclusion needs the hash", async () => {
    const { tracker, chain } = setup()
    const { watcher, emitTips } = makeWatcher()
    tracker.connectWatcher(watcher)
    await seedConfirmed(TX, 42, "0xblock42")
    // the row is seeded, but the caller only knows the height — exactly what the e2e harness does
    tracker.track(TX, { blockNumber: 42 })
    chain.script(TX, { status: "proposed", blockNumber: 42, blockHash: "0xblock42" })

    emitTips(makeTips({ proposed: 100, proven: 50 }))
    await flush()

    // one receipt read establishes the hash, and the row carries it
    expect(chain.calls).toEqual([TX.toLowerCase()])
    expect((await rowByHash(TX)).blockHash).toBe("0xblock42")

    // with a full anchor it rides the tips from here
    emitTips(makeTips({ proposed: 110, proven: 60 }))
    await flush()
    expect(chain.calls).toHaveLength(1)
  })

  it("the proven tip passing an anchor advances the tier with no receipt read", async () => {
    const { tracker, chain } = setup()
    const { watcher, emitTips } = makeWatcher()
    tracker.connectWatcher(watcher)
    await seedConfirmed()
    tracker.track(TX, { blockNumber: 42, blockHash: "0xblock42" })

    emitTips(makeTips({ proposed: 100, checkpointed: 80, proven: 50 }))
    await flush()

    expect(chain.calls).toHaveLength(0)
    expect((await rowByHash(TX)).tier).toBe("proven")
  })

  it("an anchorless entry takes one receipt read, then rides the tips", async () => {
    const { tracker, chain } = setup()
    const { watcher, emitTips } = makeWatcher()
    tracker.connectWatcher(watcher)
    await seedConfirmed()
    tracker.track(TX) // no anchor
    chain.script(TX, { status: "proposed", blockNumber: 42, blockHash: "0xblock42" })

    emitTips(makeTips({ proposed: 100 }))
    await flush()
    expect(chain.calls).toHaveLength(1)

    emitTips(makeTips({ proposed: 110, proven: 50 }))
    await flush()
    expect(chain.calls).toHaveLength(1)
    expect((await rowByHash(TX)).tier).toBe("proven")
  })

  it("after a reorg only anchors at or above the divergence re-read, then tips resume", async () => {
    const { tracker, chain } = setup()
    const { watcher, emit, emitTips } = makeWatcher()
    tracker.connectWatcher(watcher)
    await seedConfirmed(TX, 42, "0xblock42")
    await seedConfirmed(TX2, 90, "0xblock90")
    tracker.track(TX, { blockNumber: 42, blockHash: "0xblock42" })
    tracker.track(TX2, { blockNumber: 90, blockHash: "0xblock90" })
    chain.script(TX2, { status: "proposed", blockNumber: 90, blockHash: "0xblock90b" })

    emitTips(makeTips({ proposed: 100, proven: 20 }))
    await flush()
    expect(chain.calls).toHaveLength(0)

    emit({ type: "reorg", divergence: 80 })
    await flush()
    expect(chain.calls).toEqual([TX2.toLowerCase()])
  })

  it("an anchor invalidated by a reorg is not advanced by comparison until a receipt re-verifies it", async () => {
    const { tracker, chain } = setup()
    const { watcher, emit, emitTips } = makeWatcher()
    tracker.connectWatcher(watcher)
    await seedConfirmed()
    tracker.track(TX, { blockNumber: 42, blockHash: "0xblock42" })
    // the post-reorg re-check fails, so the anchor never regains its verified standing
    chain.script(TX, "throw", { status: "proposed", blockNumber: 42, blockHash: "0xblock42" })

    emit({ type: "reorg", divergence: 40 })
    await flush()
    expect(chain.calls).toHaveLength(1)

    emitTips(makeTips({ proposed: 100, proven: 50 }))
    await flush()
    // the receipt path, not the comparison: proven would have been the optimistic answer
    expect(chain.calls).toHaveLength(2)
    expect((await rowByHash(TX)).tier).toBe("proposed")
  })

  it("an anchor at or below the proven tip costs no further receipt reads", async () => {
    const { tracker, chain, sched, advance } = setup()
    const { watcher, emitTips } = makeWatcher()
    tracker.connectWatcher(watcher)
    await seedConfirmed()
    tracker.track(TX, { blockNumber: 42, blockHash: "0xblock42" })

    emitTips(makeTips({ proposed: 100, proven: 50 }))
    await flush()

    advance(600_000)
    await sched.tick()
    await flush()
    emitTips(makeTips({ proposed: 120, proven: 70 }))
    await flush()
    expect(chain.calls).toHaveLength(0)
  })

  it("a proven entry still finalizes once the finalized tip reaches it", async () => {
    const { tracker, chain, outcomes } = setup()
    const { watcher, emitTips } = makeWatcher()
    tracker.connectWatcher(watcher)
    await seedConfirmed()
    tracker.track(TX, { blockNumber: 42, blockHash: "0xblock42" })

    emitTips(makeTips({ proposed: 100, proven: 50 })) // anchor is now immutable
    await flush()
    expect(outcomes).toEqual([])

    emitTips(makeTips({ proposed: 200, proven: 150, finalized: 100 }))
    await flush()
    expect(outcomes).toEqual([{ type: "finalized", txHash: TX }])
    expect(chain.calls).toHaveLength(0)
  })

  it("the finalized tip passing an anchor emits finalized and untracks, with no receipt read", async () => {
    const { tracker, chain, outcomes, sched } = setup()
    const { watcher, emitTips } = makeWatcher()
    tracker.connectWatcher(watcher)
    await seedConfirmed()
    tracker.track(TX, { blockNumber: 42, blockHash: "0xblock42" })

    emitTips(makeTips({ proposed: 100, proven: 60, finalized: 50 }))
    await flush()
    expect(outcomes).toEqual([{ type: "finalized", txHash: TX }])
    expect(chain.calls).toHaveLength(0)

    await sched.tick()
    await flush()
    expect(chain.calls).toHaveLength(0)
  })

  it("grace expiry still fires while tips flow and a demoted entry sits unre-included", async () => {
    const { tracker, chain, sched, outcomes, advance } = setup({ graceWindowMs: 90_000 })
    const { watcher, emitTips } = makeWatcher()
    tracker.connectWatcher(watcher)
    await seedConfirmed()
    tracker.track(TX, { blockNumber: 42, blockHash: "0xblock42" })
    chain.script(TX, { status: "pending" })

    await sched.tick()
    await flush()
    expect(outcomes).toEqual([{ type: "demoted", txHash: TX }])

    advance(120_000)
    emitTips(makeTips({ proposed: 100, proven: 50 }))
    await flush()
    expect(outcomes.at(-1)).toEqual({ type: "grace-expired", txHash: TX, reorgEpoch: 1 })
  })

  it("a snapshot arriving mid-tick does not classify the same entry twice", async () => {
    resetSingletons()
    stubTracker()
    const adapter = new InMemoryStorageAdapter()
    AccountStorage.get(adapter)
    TransactionStorage.get(adapter)
    const sched = makeSched()
    const calls: string[] = []
    let release: (() => void) | null = null
    const node = {
      async getTxReceipt(txHash: string): Promise<ReorgTxReceiptLike> {
        calls.push(txHash.toLowerCase())
        await new Promise<void>((r) => (release = r))
        return { status: "proposed", blockNumber: 50, blockHash: "0xblock50" }
      },
    }
    const tracker = ConfirmationTracker.get({ node, scheduler: sched.scheduler })
    const outcomes: ConfirmationOutcome[] = []
    tracker.subscribe((o) => outcomes.push(o))
    tracker.start()
    const { watcher, emitTips } = makeWatcher()
    tracker.connectWatcher(watcher)

    await seedConfirmed()
    await TransactionStorage.get().demoteByTxHash(TX)
    tracker.track(TX, { blockNumber: 42, blockHash: "0xblock42" }, { demoted: true, reorgEpoch: 1 })

    const ticking = sched.tick() // parks inside getTxReceipt
    await flush()
    expect(calls).toHaveLength(1)

    emitTips(makeTips({ proposed: 100, proven: 30 })) // lands mid-tick
    await flush()
    expect(calls).toHaveLength(1)

    release!()
    await ticking
    await flush()
    expect(outcomes.filter((o) => o.type === "re-confirmed")).toHaveLength(1)
  })

  it("proven tier slows the re-check cadence", async () => {
    resetSingletons()
    stubTracker()
    const adapter = new InMemoryStorageAdapter()
    AccountStorage.get(adapter)
    TransactionStorage.get(adapter)
    const chain = makeNode()
    const sched = makeSched()
    let nowMs = 1_000_000
    const tracker = ConfirmationTracker.get({
      node: chain.node,
      scheduler: sched.scheduler,
      now: () => nowMs,
      recheckIntervalMs: 30_000,
      postProvenRecheckIntervalMs: 300_000,
    })
    tracker.start()
    await seedConfirmed()
    tracker.track(TX, { blockNumber: 42, blockHash: "0xblock42" })
    chain.script(TX, { status: "proven", blockNumber: 42, blockHash: "0xblock42" })

    await sched.tick()
    await flush()
    expect(chain.calls).toHaveLength(1) // now marked proven

    nowMs += 30_000
    await sched.tick()
    await flush()
    expect(chain.calls).toHaveLength(1) // proven: not due yet

    nowMs += 300_000
    await sched.tick()
    await flush()
    expect(chain.calls).toHaveLength(2)
  })
})
