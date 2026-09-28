/**
 * The reorg monitor with a chain anchor wired: a confirmed transaction row is bound to the archive
 * its block was proven under, and a regression claim is decided by L1's archive and the wallet's
 * proofs, whatever the node called it. Without the anchor every rule is the receipt-driven one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { QueueStatus } from "@obsidion/sdk"
import { AccountStorage } from "../../../src/core/storages/AccountStorage"
import { NetworkStorage } from "../../../src/core/storages/NetworkStorage"
import { TransactionStorage } from "../../../src/core/storages/TransactionStorage"
import { WithdrawalStorage } from "../../../src/core/services/bridge/WithdrawalStorage"
import { SIPADepositStore } from "../../../src/core/services/deposits/SIPADepositStore"
import { TransactionTracker } from "../../../src/core/services/transactions/TransactionTracker"
import {
  ReorgMonitor,
  runFreezeSweep,
  type ConfirmationOutcome,
  type ReorgMonitorDeps,
} from "../../../src/core/services/coordination/ReorgMonitor"
import type {
  ChainAnchorLike,
  ReorgTxReceiptLike,
} from "../../../src/core/services/chain/receiptTypes"
import type {
  BlockBinding,
  ChainPass,
  FinalityObservation,
} from "../../../src/core/services/chain/NodeChainMonitor"
import type { TokenInTxService } from "../../../src/types"
import { InMemoryStorageAdapter } from "../../__test-helpers__/InMemoryStorageAdapter"
import { resetSingleton } from "../../__test-helpers__/resetSingleton"

vi.mock("@aztec/aztec.js/node", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@aztec/aztec.js/node")>()
  return { ...actual, createAztecNodeClient: vi.fn() }
})

const TX = "0x" + "ab".repeat(32)
const TX2 = "0x" + "cd".repeat(32)
const A = "0x" + "aa".repeat(32)
const B = "0x" + "bb".repeat(32)
const R10 = "0x" + "10".repeat(32)
const GRACE = 90_000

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

function resetSingletons() {
  resetSingleton(AccountStorage as unknown as { instance: AccountStorage | null })
  resetSingleton(TransactionStorage as unknown as { instance: TransactionStorage | null })
  resetSingleton(NetworkStorage as unknown as { instance: NetworkStorage | null })
  resetSingleton(WithdrawalStorage as unknown as { instance: WithdrawalStorage | null })
  resetSingleton(SIPADepositStore as unknown as { instance: SIPADepositStore | null })
  ;(TransactionTracker as unknown as { instance: unknown }).instance = null
  vi.spyOn(TransactionTracker.getInstance(), "getQueue").mockReturnValue([])
}

/** Scripted node: per-hash receipt or "throw"; records call order. */
function makeNode() {
  const scripts = new Map<string, ReorgTxReceiptLike | "throw">()
  const calls: string[] = []
  return {
    script(txHash: string, entry: ReorgTxReceiptLike | "throw") {
      scripts.set(txHash.toLowerCase(), entry)
    },
    calls,
    node: {
      async getTxReceipt(txHash: string): Promise<ReorgTxReceiptLike> {
        calls.push(txHash.toLowerCase())
        const entry = scripts.get(txHash.toLowerCase())
        if (!entry || entry === "throw") throw new Error("rpc down / no script for " + txHash)
        return entry
      },
    },
  }
}

interface Row {
  status?: "pending" | "success" | "failed"
  blockNumber?: number
  blockHash?: string
  tier?: string
  checkpoint?: { number: number; archive: string; node?: string }
  lostEvidence?: { deadline: number }
  finalizedByWallet?: boolean
  reorgEpoch?: number
}

async function seedRow(txHash: string, opts: Row = {}) {
  const transactions = TransactionStorage.get()
  await transactions.addTokenTransaction(
    "send",
    sampleToken(),
    "pending",
    txHash,
    "0xr",
    "q-" + txHash.slice(-4),
  )
  if (opts.status === "success")
    await transactions.updateByTxHash(txHash, QueueStatus.SUCCESS, 1111)
  else if (opts.status === "failed")
    await transactions.updateByTxHash(txHash, QueueStatus.FAILED, 1111)
  await transactions.updateTransaction(
    (tx) => tx.txHash === txHash,
    (tx) => {
      if (opts.blockNumber !== undefined) tx.blockNumber = opts.blockNumber
      if (opts.blockHash !== undefined) tx.blockHash = opts.blockHash
      if (opts.tier !== undefined) tx.tier = opts.tier as never
      if (opts.checkpoint !== undefined) tx.checkpoint = opts.checkpoint
      if (opts.lostEvidence !== undefined) tx.lostEvidence = opts.lostEvidence
      if (opts.finalizedByWallet !== undefined) tx.finalizedByWallet = opts.finalizedByWallet
      if (opts.reorgEpoch !== undefined) tx.reorgEpoch = opts.reorgEpoch
    },
  )
}

async function rowByHash(txHash: string) {
  const txs = await TransactionStorage.get().getTransactions()
  return txs.find((t) => (t.txHash ?? "").toLowerCase() === txHash.toLowerCase())!
}

type Answer<T> = T | Error
interface PassScript {
  laggingRaw?: boolean
  nodeProposedBlock?: number
  anchor?: Partial<ChainPass["anchor"]>
  archiveAt?: Record<number, Answer<string | undefined>>
  bindOwn?: Answer<BlockBinding | undefined>
  bindAnchor?: Answer<BlockBinding | undefined>
}

/** A verified pass whose readers answer from the script and record what was asked. */
function fakePass(script: PassScript = {}) {
  const calls: string[] = []
  const answer = <T>(value: Answer<T>): Promise<T> =>
    value instanceof Error ? Promise.reject(value) : Promise.resolve(value)
  const anchor = {
    checkpoint: 10,
    lastLeaf: 100,
    hash: "0xh",
    root: R10,
    atPendingTip: true,
    provenBlock: 90,
    ...script.anchor,
  }
  const pass = {
    takenAt: 1_000,
    verdict: "ok",
    behindBy: 0,
    laggingRaw: script.laggingRaw ?? false,
    nodeProposedBlock: script.nodeProposedBlock ?? 100,
    tips: {} as never,
    observation: {} as never,
    anchor,
    archiveAt: vi.fn((n: number) => {
      calls.push(`archiveAt:${n}`)
      return answer(script.archiveAt?.[n])
    }),
    bindAtOwnCheckpoint: vi.fn((block: { number: number }) => {
      calls.push(`bindOwn:${block.number}`)
      return answer(script.bindOwn)
    }),
    bindUnderAnchor: vi.fn((block: { number: number }) => {
      calls.push(`bindAnchor:${block.number}`)
      return answer(script.bindAnchor)
    }),
  } as unknown as ChainPass
  return { pass, calls }
}

function fakeGate(
  over: Partial<{
    take: ChainPass | undefined | Error
    current: ChainPass | undefined
    finality: FinalityObservation | undefined
  }> = {},
) {
  const takePass = vi.fn(async () => {
    if (over.take instanceof Error) throw over.take
    return over.take
  })
  const currentPass = vi.fn(async () => over.current ?? over.take ?? undefined)
  const finality = vi.fn(async () => over.finality)
  const gate: ChainAnchorLike = {
    takePass: takePass as never,
    currentPass: currentPass as never,
    finality,
  }
  return { gate, takePass, currentPass, finality }
}

function setup() {
  resetSingletons()
  const adapter = new InMemoryStorageAdapter()
  AccountStorage.get(adapter)
  TransactionStorage.get(adapter)
  const chain = makeNode()
  const outcomes: ConfirmationOutcome[] = []
  const clock = { now: 100_000 }
  const deps: ReorgMonitorDeps = {
    node: chain.node,
    transactionStorage: TransactionStorage.get(),
    onOutcome: (o) => outcomes.push(o),
    graceWindowMs: GRACE,
    now: () => clock.now,
  }
  return { chain, outcomes, deps, clock }
}

const bound = (n: number, archive: string) => ({ number: n, archive })
const runPass = (deps: ReorgMonitorDeps) => new ReorgMonitor(deps).runPass()

describe("ReorgMonitor with the chain gate", () => {
  beforeEach(() => resetSingletons())
  afterEach(() => vi.restoreAllMocks())

  it("vetoes a pending claim on a bound row whose archive L1 still holds, reporting once", async () => {
    const { chain, outcomes, deps } = setup()
    await seedRow(TX, {
      status: "success",
      blockNumber: 42,
      blockHash: "0xb42",
      checkpoint: bound(7, A),
    })
    chain.script(TX, { status: "pending" })
    const { pass, calls } = fakePass({ archiveAt: { 7: A } })
    const { gate } = fakeGate({ take: pass })
    const monitor = new ReorgMonitor({ ...deps, chainAnchor: gate })

    const summary = await monitor.runPass()
    expect((await rowByHash(TX)).status).toBe("success")
    expect(summary).toMatchObject({ vetoed: 1, demoted: 0 })
    expect(calls).toEqual(["archiveAt:7"])
    expect(outcomes).toEqual([{ type: "vetoed", txHash: TX }])

    await monitor.runPass()
    expect(outcomes).toHaveLength(1)

    // An included receipt at the recorded block reconciles: a later veto reports again.
    chain.script(TX, { status: "proposed", blockNumber: 42, blockHash: "0xb42" })
    await monitor.runPass()
    chain.script(TX, { status: "pending" })
    await monitor.runPass()
    expect(outcomes).toEqual([
      { type: "vetoed", txHash: TX },
      { type: "vetoed", txHash: TX },
    ])
  })

  it("the label never decides: dropped and reverted against an intact archive are vetoed too", async () => {
    const { chain, outcomes, deps } = setup()
    await seedRow(TX, {
      status: "success",
      blockNumber: 42,
      blockHash: "0xb42",
      checkpoint: bound(7, A),
    })
    const { pass } = fakePass({ archiveAt: { 7: A } })
    const { gate } = fakeGate({ take: pass })
    const monitor = new ReorgMonitor({ ...deps, chainAnchor: gate })
    chain.script(TX, { status: "dropped" })
    await monitor.runPass()
    chain.script(TX, {
      status: "proposed",
      blockNumber: 42,
      blockHash: "0xb42",
      executionResult: "reverted" as never,
    })
    await monitor.runPass()
    expect((await rowByHash(TX)).status).toBe("success")
    expect(outcomes).toEqual([{ type: "vetoed", txHash: TX }])
  })

  it("an archive replaced while the wallet was closed loses the evidence: grace window, record cleared, no failure yet", async () => {
    const { chain, outcomes, deps, clock } = setup()
    await seedRow(TX, {
      status: "success",
      blockNumber: 42,
      blockHash: "0xb42",
      checkpoint: bound(7, A),
    })
    chain.script(TX, { status: "dropped" })
    // L1 proven through 9 with checkpoint 7 replaced; the node's anchor is at L1's pending tip.
    const { pass, calls } = fakePass({
      archiveAt: { 7: B },
      bindAnchor: undefined,
      anchor: { checkpoint: 9, lastLeaf: 80, atPendingTip: true },
    })
    const { gate } = fakeGate({ take: pass })
    const monitor = new ReorgMonitor({ ...deps, chainAnchor: gate })

    const summary = await monitor.runPass()
    const row = await rowByHash(TX)
    expect(row.status).toBe("pending")
    expect(row.reorgEpoch).toBe(1)
    expect(row.checkpoint).toBeUndefined()
    expect(row.lostEvidence).toEqual({ deadline: clock.now + GRACE })
    expect(summary).toMatchObject({ evidenceLost: 1, failed: 0 })
    expect(calls).toEqual(["archiveAt:7", "bindOwn:42", "bindAnchor:42"])
    expect(outcomes).toEqual([{ type: "evidence-lost", txHash: TX }])

    // Dropped again before the deadline: still in the window.
    clock.now += GRACE / 2
    await monitor.runPass()
    expect((await rowByHash(TX)).status).toBe("pending")
    // A reload does not reset the persisted deadline.
    clock.now += GRACE
    const fresh = new ReorgMonitor({ ...deps, chainAnchor: gate })
    await fresh.runPass()
    expect((await rowByHash(TX)).status).toBe("failed")
    expect(outcomes.at(-1)).toEqual({ type: "failed", txHash: TX, reorgEpoch: 1 })
  })

  it("a binding checkpoint pruned with the block canonical re-binds under the anchor and vetoes", async () => {
    const { chain, outcomes, deps } = setup()
    await seedRow(TX, {
      status: "success",
      blockNumber: 42,
      blockHash: "0xb42",
      checkpoint: bound(10, R10),
    })
    chain.script(TX, { status: "pending" })
    const { pass } = fakePass({
      archiveAt: { 10: undefined },
      bindAnchor: bound(12, "0x" + "12".repeat(32)),
      anchor: { checkpoint: 12, lastLeaf: 120, root: "0x" + "12".repeat(32) },
    })
    const { gate } = fakeGate({ take: pass })

    await new ReorgMonitor({ ...deps, chainAnchor: gate }).runPass()
    const row = await rowByHash(TX)
    expect(row.status).toBe("success")
    expect(row.checkpoint).toEqual(bound(12, "0x" + "12".repeat(32)))
    expect(outcomes).toEqual([{ type: "vetoed", txHash: TX }])
  })

  it("a binding checkpoint pruned with the node behind holds, then vetoes once its anchor passes the block", async () => {
    const { chain, outcomes, deps } = setup()
    await seedRow(TX, {
      status: "success",
      blockNumber: 42,
      blockHash: "0xb42",
      checkpoint: bound(10, R10),
    })
    chain.script(TX, { status: "dropped" })
    const behind = fakePass({
      archiveAt: { 10: undefined },
      bindAnchor: undefined,
      anchor: { checkpoint: 3, lastLeaf: 30, atPendingTip: false },
    })
    const gate = fakeGate({ take: behind.pass })
    const monitor = new ReorgMonitor({ ...deps, chainAnchor: gate.gate })
    const summary = await monitor.runPass()
    expect((await rowByHash(TX)).status).toBe("success")
    expect(summary).toMatchObject({ held: 1, evidenceLost: 0 })
    expect(outcomes).toEqual([{ type: "held", txHash: TX, reason: "short-archive" }])

    const caughtUp = fakePass({
      archiveAt: { 10: undefined },
      bindAnchor: bound(11, B),
      anchor: { checkpoint: 11, lastLeaf: 110 },
    })
    gate.takePass.mockResolvedValue(caughtUp.pass)
    await monitor.runPass()
    expect((await rowByHash(TX)).checkpoint).toEqual(bound(11, B))
    expect(outcomes.at(-1)).toEqual({ type: "vetoed", txHash: TX })
  })

  it("a suffix prune with production paused is decisive only when the anchor is L1's pending tip", async () => {
    for (const atPendingTip of [true, false]) {
      const { chain, deps } = setup()
      await seedRow(TX, {
        status: "success",
        blockNumber: 200,
        blockHash: "0xb200",
        checkpoint: bound(20, "0x" + "20".repeat(32)),
      })
      chain.script(TX, { status: "dropped" })
      const { pass } = fakePass({
        archiveAt: { 20: undefined },
        bindAnchor: undefined,
        anchor: { checkpoint: 16, lastLeaf: 160, atPendingTip },
      })
      const summary = await new ReorgMonitor({
        ...deps,
        chainAnchor: fakeGate({ take: pass }).gate,
      }).runPass()
      expect((await rowByHash(TX)).status).toBe(atPendingTip ? "pending" : "success")
      expect(summary).toMatchObject(atPendingTip ? { evidenceLost: 1 } : { held: 1 })
    }
  })

  it("binds a freshly checkpointed row at its own checkpoint, falling back to the anchor when that world state is gone", async () => {
    const { chain, deps } = setup()
    await seedRow(TX, { status: "success" })
    chain.script(TX, { status: "checkpointed", blockNumber: 42, blockHash: "0xb42" })
    const own = fakePass({ bindOwn: bound(7, A) })
    await new ReorgMonitor({ ...deps, chainAnchor: fakeGate({ current: own.pass }).gate }).runPass()
    expect((await rowByHash(TX)).checkpoint).toEqual(bound(7, A))
    expect(own.calls).toEqual(["bindOwn:42"])

    await seedRow(TX2, { status: "success" })
    chain.script(TX2, { status: "checkpointed", blockNumber: 43, blockHash: "0xb43" })
    const gone = fakePass({ bindOwn: new Error("world state gone"), bindAnchor: bound(10, R10) })
    await new ReorgMonitor({
      ...deps,
      chainAnchor: fakeGate({ current: gone.pass }).gate,
    }).runPass()
    expect((await rowByHash(TX2)).checkpoint).toEqual(bound(10, R10))
    expect(gone.calls).toEqual(["bindOwn:43", "bindAnchor:43"])
  })

  it("a bind that yields nothing writes nothing and is retried; a bound row is not re-proven while intact", async () => {
    const { chain, deps } = setup()
    await seedRow(TX, { status: "success" })
    chain.script(TX, { status: "checkpointed", blockNumber: 42, blockHash: "0xb42" })
    const none = fakePass({ bindOwn: undefined, bindAnchor: undefined })
    await new ReorgMonitor({
      ...deps,
      chainAnchor: fakeGate({ current: none.pass }).gate,
    }).runPass()
    expect((await rowByHash(TX)).checkpoint).toBeUndefined()

    const some = fakePass({ bindOwn: bound(7, A) })
    const monitor = new ReorgMonitor({
      ...deps,
      chainAnchor: fakeGate({ current: some.pass }).gate,
    })
    await monitor.runPass()
    expect((await rowByHash(TX)).checkpoint).toEqual(bound(7, A))
    await monitor.runPass()
    expect(some.calls).toEqual(["bindOwn:42"])
  })

  it("holds an unbound row the node has not reached or is lagging on, and fails a reached one as today", async () => {
    const { chain, deps, outcomes } = setup()
    await seedRow(TX, { status: "success", blockNumber: 50, blockHash: "0xb50" })
    chain.script(TX, { status: "dropped" })
    const restarted = fakePass({
      nodeProposedBlock: 40,
      laggingRaw: true,
      bindOwn: undefined,
      bindAnchor: undefined,
    })
    const gate = fakeGate({ take: restarted.pass })
    const monitor = new ReorgMonitor({ ...deps, chainAnchor: gate.gate })
    expect(await monitor.runPass()).toMatchObject({ held: 1, failed: 0 })
    expect((await rowByHash(TX)).status).toBe("success")
    expect(outcomes).toEqual([{ type: "held", txHash: TX, reason: "lagging" }])

    const synced = fakePass({ nodeProposedBlock: 60, bindOwn: undefined, bindAnchor: undefined })
    gate.takePass.mockResolvedValue(synced.pass)
    expect(await monitor.runPass()).toMatchObject({ failed: 1 })
    expect((await rowByHash(TX)).status).toBe("failed")
  })

  it("a bound row lagged on by the node is still decided by L1", async () => {
    const { chain, deps } = setup()
    await seedRow(TX, {
      status: "success",
      blockNumber: 50,
      blockHash: "0xb50",
      checkpoint: bound(7, A),
    })
    chain.script(TX, { status: "dropped" })
    const { pass } = fakePass({ nodeProposedBlock: 40, laggingRaw: true, archiveAt: { 7: A } })
    expect(
      await new ReorgMonitor({ ...deps, chainAnchor: fakeGate({ take: pass }).gate }).runPass(),
    ).toMatchObject({ vetoed: 1 })
  })

  it("holds every claim when no pass could be taken, and a row whose L1 read fails, once", async () => {
    const { chain, deps, outcomes } = setup()
    await seedRow(TX, {
      status: "success",
      blockNumber: 42,
      blockHash: "0xb42",
      checkpoint: bound(7, A),
    })
    await seedRow(TX2, {
      status: "success",
      blockNumber: 43,
      blockHash: "0xb43",
      checkpoint: bound(7, A),
    })
    chain.script(TX, { status: "pending" })
    chain.script(TX2, { status: "pending" })
    const none = new ReorgMonitor({ ...deps, chainAnchor: fakeGate({ take: undefined }).gate })
    expect(await none.runPass()).toMatchObject({ held: 2, demoted: 0 })

    const { pass } = fakePass({ archiveAt: { 7: A } })
    pass.archiveAt = vi.fn(async (n: number) => {
      if (n === 7) throw new Error("rpc")
      return A
    }) as never
    const failing = new ReorgMonitor({ ...deps, chainAnchor: fakeGate({ take: pass }).gate })
    outcomes.length = 0
    await failing.runPass()
    await failing.runPass()
    expect((await rowByHash(TX)).status).toBe("success")
    expect(outcomes.filter((o) => o.type === "held")).toEqual([
      { type: "held", txHash: TX, reason: "read-failed" },
      { type: "held", txHash: TX2, reason: "read-failed" },
    ])
  })

  it("the prune prediction never reaches a row: identical decisions with and without it", async () => {
    for (const prunable of [true, false]) {
      const { chain, deps } = setup()
      await seedRow(TX, { status: "success", blockNumber: 50, blockHash: "0xb50" })
      chain.script(TX, { status: "dropped" })
      const { pass } = fakePass({
        nodeProposedBlock: 60,
        laggingRaw: true,
        bindOwn: undefined,
        bindAnchor: undefined,
      })
      ;(pass as { observation: unknown }).observation = { prunable }
      expect(
        await new ReorgMonitor({ ...deps, chainAnchor: fakeGate({ take: pass }).gate }).runPass(),
      ).toMatchObject({ held: 1 })
    }
  })

  it("makes no L1 read on a walk with nothing to decide, bind or retire; a claim takes one fresh pass shared by the walk", async () => {
    const { chain, deps } = setup()
    await seedRow(TX, {
      status: "success",
      blockNumber: 42,
      blockHash: "0xb42",
      checkpoint: bound(7, A),
    })
    await seedRow(TX2, {
      status: "success",
      blockNumber: 43,
      blockHash: "0xb43",
      checkpoint: bound(7, A),
    })
    chain.script(TX, { status: "proposed", blockNumber: 42, blockHash: "0xb42" })
    chain.script(TX2, { status: "proposed", blockNumber: 43, blockHash: "0xb43" })
    const { pass } = fakePass({ archiveAt: { 7: A } })
    const gate = fakeGate({ take: pass })
    const monitor = new ReorgMonitor({ ...deps, chainAnchor: gate.gate })
    await monitor.runPass()
    expect(gate.takePass).not.toHaveBeenCalled()
    expect(gate.currentPass).not.toHaveBeenCalled()

    chain.script(TX, { status: "pending" })
    chain.script(TX2, { status: "pending" })
    await monitor.runPass()
    expect(gate.takePass).toHaveBeenCalledTimes(1)
  })

  it("retires a bound row L1's finalized state still holds, once per observation; a replaced one stays walked", async () => {
    const { chain, deps, outcomes } = setup()
    await seedRow(TX, {
      status: "success",
      blockNumber: 42,
      blockHash: "0xb42",
      checkpoint: bound(7, A),
      tier: "finalized",
    })
    await seedRow(TX2, {
      status: "success",
      blockNumber: 43,
      blockHash: "0xb43",
      checkpoint: bound(7, A),
    })
    chain.script(TX, { status: "finalized", blockNumber: 42, blockHash: "0xb42" })
    chain.script(TX2, { status: "finalized", blockNumber: 43, blockHash: "0xb43" })
    const archiveAt = vi.fn(async (_n: number) => A)
    const finality: FinalityObservation = {
      takenAt: 5,
      l1Block: { number: 90, hash: "0x9", timestamp: 0 },
      provenCheckpoint: 7,
      archiveAt,
    }
    const gate = fakeGate({ finality })
    const monitor = new ReorgMonitor({ ...deps, chainAnchor: gate.gate })

    // Node-finalized rows stay in the walk until the wallet retires them.
    gate.finality.mockResolvedValueOnce(undefined)
    await monitor.runPass()
    expect(chain.calls).toEqual([TX, TX2])
    expect((await rowByHash(TX)).finalizedByWallet).toBeUndefined()

    archiveAt.mockImplementation(async () => A)
    const summary = await monitor.runPass()
    expect(summary).toMatchObject({ retired: 2 })
    expect((await rowByHash(TX)).finalizedByWallet).toBe(true)
    expect(archiveAt).toHaveBeenCalledTimes(2)
    chain.calls.length = 0
    await monitor.runPass()
    expect(chain.calls).toEqual([])
    expect(archiveAt).toHaveBeenCalledTimes(2)
    expect(outcomes.filter((o) => o.type === "finalized").map((o) => o.txHash)).toEqual([TX2])
  })

  it("retires nothing above the finalized proven checkpoint, from a replaced archive, or without the finalized tag", async () => {
    const { chain, deps } = setup()
    await seedRow(TX, {
      status: "success",
      blockNumber: 42,
      blockHash: "0xb42",
      checkpoint: bound(9, A),
    })
    await seedRow(TX2, {
      status: "success",
      blockNumber: 43,
      blockHash: "0xb43",
      checkpoint: bound(7, A),
    })
    chain.script(TX, { status: "proven", blockNumber: 42, blockHash: "0xb42" })
    chain.script(TX2, { status: "proven", blockNumber: 43, blockHash: "0xb43" })
    const finality: FinalityObservation = {
      takenAt: 5,
      l1Block: { number: 90, hash: "0x9", timestamp: 0 },
      provenCheckpoint: 7,
      archiveAt: vi.fn(async () => B),
    }
    const gate = fakeGate({ finality })
    const monitor = new ReorgMonitor({ ...deps, chainAnchor: gate.gate })
    await monitor.runPass()
    expect((await rowByHash(TX)).finalizedByWallet).toBeUndefined()
    expect((await rowByHash(TX2)).finalizedByWallet).toBeUndefined()
    expect(finality.archiveAt).toHaveBeenCalledTimes(1)

    gate.finality.mockResolvedValue(undefined)
    await monitor.runPass()
    expect((await rowByHash(TX2)).finalizedByWallet).toBeUndefined()
  })

  it("a retired row is left alone by the freeze sweep, with and without the gate", async () => {
    const { outcomes } = setup()
    await seedRow(TX, {
      status: "success",
      blockNumber: 42,
      blockHash: "0xb42",
      tier: "proven",
      finalizedByWallet: true,
    })
    await seedRow(TX2, {
      status: "success",
      blockNumber: 43,
      blockHash: "0xb43",
      tier: "finalized",
    })
    const { swept } = await runFreezeSweep({
      transactionStorage: TransactionStorage.get(),
      onOutcome: (o) => outcomes.push(o),
    })
    expect(swept).toBe(0)
    expect((await rowByHash(TX)).status).toBe("success")
    expect(outcomes).toEqual([])
  })

  it("without the gate: node-finalized and wallet-retired rows are excluded, lostEvidence is ignored, the rules are today's", async () => {
    const { chain, deps, clock } = setup()
    await seedRow(TX, {
      status: "success",
      blockNumber: 42,
      blockHash: "0xb42",
      checkpoint: bound(7, A),
      finalizedByWallet: true,
    })
    await seedRow(TX2, {
      status: "pending",
      blockNumber: 43,
      blockHash: "0xb43",
      reorgEpoch: 1,
      lostEvidence: { deadline: clock.now + GRACE },
    })
    chain.script(TX, { status: "pending" })
    chain.script(TX2, { status: "dropped" })
    const summary = await runPass(deps)
    expect(chain.calls).toEqual([TX2])
    expect((await rowByHash(TX2)).status).toBe("failed")
    expect(summary).toMatchObject({ failed: 1, vetoed: 0, held: 0 })
  })

  it("without the gate: a row retired under another node is walked, one retired under this node is not", async () => {
    const { chain, deps } = setup()
    await seedRow(TX, {
      status: "success",
      blockNumber: 42,
      blockHash: "0xb42",
      checkpoint: { ...bound(7, A), node: "other" },
      finalizedByWallet: true,
    })
    await seedRow(TX2, {
      status: "success",
      blockNumber: 43,
      blockHash: "0xb43",
      checkpoint: { ...bound(7, A), node: "mine" },
      finalizedByWallet: true,
    })
    chain.script(TX, { status: "dropped" })
    chain.script(TX2, { status: "dropped" })
    await new ReorgMonitor({ ...deps, bindingScope: "mine" }).runPass()
    expect(chain.calls).toEqual([TX])
    expect((await rowByHash(TX)).status).toBe("failed")
    expect((await rowByHash(TX2)).status).toBe("success")
  })

  it("a demotion on lost evidence is re-confirmed and re-bound by an included receipt", async () => {
    const { chain, deps, clock } = setup()
    await seedRow(TX, {
      status: "pending",
      blockNumber: 42,
      blockHash: "0xb42",
      reorgEpoch: 1,
      lostEvidence: { deadline: clock.now + GRACE },
    })
    chain.script(TX, {
      status: "checkpointed",
      blockNumber: 42,
      blockHash: "0xb42",
      executionResult: "success" as never,
    })
    const { pass } = fakePass({ bindOwn: bound(8, B) })
    await new ReorgMonitor({ ...deps, chainAnchor: fakeGate({ current: pass }).gate }).runPass()
    const row = await rowByHash(TX)
    expect(row.status).toBe("success")
    expect(row.lostEvidence).toBeUndefined()
    expect(row.checkpoint).toEqual(bound(8, B))
  })

  it("a reload keeps the persisted lost-evidence deadline for the grace alert", async () => {
    const { chain, deps, clock, outcomes } = setup()
    await seedRow(TX, {
      status: "pending",
      blockNumber: 42,
      blockHash: "0xb42",
      reorgEpoch: 1,
      lostEvidence: { deadline: clock.now + 1_000 },
    })
    chain.script(TX, { status: "pending" })
    const monitor = new ReorgMonitor({ ...deps, chainAnchor: fakeGate({}).gate })
    clock.now += 1_000
    await monitor.runPass()
    expect(outcomes).toEqual([{ type: "grace-expired", txHash: TX, reorgEpoch: 1 }])
  })

  it("a moved claim is decided by L1 like any other, a finalized receipt included", async () => {
    const { chain, outcomes, deps } = setup()
    await seedRow(TX, {
      status: "success",
      blockNumber: 42,
      blockHash: "0xb42",
      checkpoint: bound(7, A),
      tier: "checkpointed",
    })
    const { pass } = fakePass({ archiveAt: { 7: A } })
    const monitor = new ReorgMonitor({ ...deps, chainAnchor: fakeGate({ take: pass }).gate })
    chain.script(TX, { status: "proven", blockNumber: 50, blockHash: "0xb50" })
    await monitor.runPass()
    chain.script(TX, { status: "finalized", blockNumber: 50, blockHash: "0xb50" })
    await monitor.runPass()
    const row = await rowByHash(TX)
    expect(row).toMatchObject({
      status: "success",
      blockNumber: 42,
      blockHash: "0xb42",
      checkpoint: bound(7, A),
    })
    expect(row.finalizedByWallet).toBeUndefined()
    expect(outcomes).toEqual([{ type: "vetoed", txHash: TX }])
  })

  it("a payment reorged and finalized elsewhere while the wallet was closed loses its evidence, then is re-confirmed and bound at the new block", async () => {
    const { chain, deps } = setup()
    await seedRow(TX, {
      status: "success",
      blockNumber: 42,
      blockHash: "0xb42",
      checkpoint: bound(7, A),
    })
    chain.script(TX, { status: "finalized", blockNumber: 50, blockHash: "0xb50" })
    const first = fakePass({
      archiveAt: { 7: B },
      bindOwn: undefined,
      bindAnchor: undefined,
      anchor: { checkpoint: 9, lastLeaf: 80, atPendingTip: true },
    })
    const gate = fakeGate({ take: first.pass })
    const monitor = new ReorgMonitor({ ...deps, chainAnchor: gate.gate })
    await monitor.runPass()
    const demoted = await rowByHash(TX)
    expect(demoted.status).toBe("pending")
    expect(demoted.checkpoint).toBeUndefined()

    const second = fakePass({ bindOwn: bound(8, B) })
    gate.takePass.mockResolvedValue(second.pass)
    gate.currentPass.mockResolvedValue(second.pass)
    await monitor.runPass()
    expect(await rowByHash(TX)).toMatchObject({
      status: "success",
      blockNumber: 50,
      blockHash: "0xb50",
      checkpoint: bound(8, B),
    })
    expect(second.calls).toEqual(["bindOwn:50"])
  })

  it("holds an unbound row the node itself reported finalized while no verified archive covers its block", async () => {
    const { chain, deps, outcomes } = setup()
    await seedRow(TX, {
      status: "success",
      blockNumber: 142,
      blockHash: "0xb142",
      tier: "finalized",
    })
    chain.script(TX, { status: "pending" })
    // The anchor ends below the block and is not L1's pending tip: absence proves nothing yet.
    const { pass } = fakePass({
      bindOwn: undefined,
      bindAnchor: undefined,
      anchor: { lastLeaf: 100, atPendingTip: false },
    })
    const monitor = new ReorgMonitor({ ...deps, chainAnchor: fakeGate({ take: pass }).gate })
    await monitor.runPass()
    chain.script(TX, { status: "dropped" })
    const summary = await monitor.runPass()
    expect((await rowByHash(TX)).status).toBe("success")
    expect(summary).toMatchObject({ held: 1, failed: 0, demoted: 0 })
    expect(outcomes).toEqual([
      { type: "held", txHash: TX, reason: "no-evidence" },
      { type: "held", txHash: TX, reason: "no-evidence" },
    ])
  })

  it("a finalized label on a block no verified archive holds loses its evidence like any other", async () => {
    const { chain, deps, outcomes, clock } = setup()
    await seedRow(TX, { status: "success", blockNumber: 42, blockHash: "0xb42", tier: "finalized" })
    chain.script(TX, { status: "dropped" })
    const { pass } = fakePass({
      bindOwn: undefined,
      bindAnchor: undefined,
      anchor: { lastLeaf: 100, atPendingTip: true },
    })
    const monitor = new ReorgMonitor({ ...deps, chainAnchor: fakeGate({ take: pass }).gate })
    const summary = await monitor.runPass()
    const row = await rowByHash(TX)
    expect(row.status).toBe("pending")
    expect(row.lostEvidence).toEqual({ deadline: clock.now + GRACE })
    expect(summary).toMatchObject({ evidenceLost: 1, held: 0 })
    expect(outcomes).toEqual([{ type: "evidence-lost", txHash: TX }])
    clock.now += GRACE + 1
    await monitor.runPass()
    expect((await rowByHash(TX)).status).toBe("failed")
  })

  it("a record L1 finalized with another archive is kept as evidence and proven again on the next included receipt", async () => {
    const { chain, deps } = setup()
    await seedRow(TX, {
      status: "success",
      blockNumber: 42,
      blockHash: "0xb42",
      checkpoint: bound(7, A),
    })
    chain.script(TX, { status: "proven", blockNumber: 42, blockHash: "0xb42" })
    const finality: FinalityObservation = {
      takenAt: 5,
      l1Block: { number: 90, hash: "0x9", timestamp: 0 },
      provenCheckpoint: 7,
      archiveAt: vi.fn(async () => B),
    }
    const { pass } = fakePass({ bindOwn: bound(6, "0x" + "06".repeat(32)) })
    const monitor = new ReorgMonitor({
      ...deps,
      chainAnchor: fakeGate({ finality, current: pass }).gate,
    })
    await monitor.runPass()
    expect((await rowByHash(TX)).checkpoint).toEqual(bound(6, "0x" + "06".repeat(32)))
    expect((await rowByHash(TX)).finalizedByWallet).toBeUndefined()

    // With the receipt read failing after the sweep, the old record still decides the next claim.
    await seedRow(TX2, {
      status: "success",
      blockNumber: 43,
      blockHash: "0xb43",
      checkpoint: bound(7, A),
    })
    chain.script(TX2, "throw")
    const later: FinalityObservation = { ...finality, takenAt: 6 }
    const dropped = fakePass({
      archiveAt: { 7: B },
      bindOwn: undefined,
      bindAnchor: undefined,
      anchor: { lastLeaf: 100, atPendingTip: true },
    })
    const gate = fakeGate({ finality: later, take: dropped.pass, current: dropped.pass })
    const again = new ReorgMonitor({ ...deps, chainAnchor: gate.gate })
    await again.runPass()
    expect((await rowByHash(TX2)).checkpoint).toEqual(bound(7, A))
    chain.script(TX2, { status: "dropped" })
    const summary = await again.runPass()
    expect(summary).toMatchObject({ evidenceLost: 1, failed: 0 })
    expect((await rowByHash(TX2)).status).toBe("pending")
  })

  it("a failed own-checkpoint read the anchor cannot make up for holds the row", async () => {
    const { chain, deps, outcomes } = setup()
    await seedRow(TX, { status: "success", blockNumber: 105, blockHash: "0xb105" })
    chain.script(TX, { status: "dropped" })
    const { pass } = fakePass({
      bindOwn: new Error("archiveAt failed"),
      bindAnchor: undefined,
      nodeProposedBlock: 110,
      anchor: { lastLeaf: 100 },
    })
    const summary = await new ReorgMonitor({
      ...deps,
      chainAnchor: fakeGate({ take: pass }).gate,
    }).runPass()
    expect((await rowByHash(TX)).status).toBe("success")
    expect(summary).toMatchObject({ held: 1, failed: 0 })
    expect(outcomes).toEqual([{ type: "held", txHash: TX, reason: "read-failed" }])
  })

  it("the sweep retires confirmed rows only: a demoted row with a record is still reconciled", async () => {
    const { chain, deps } = setup()
    await seedRow(TX, {
      status: "pending",
      blockNumber: 42,
      blockHash: "0xb42",
      reorgEpoch: 1,
      checkpoint: bound(7, A),
    })
    chain.script(TX, {
      status: "checkpointed",
      blockNumber: 42,
      blockHash: "0xb42",
      executionResult: "success" as never,
    })
    const finality: FinalityObservation = {
      takenAt: 5,
      l1Block: { number: 90, hash: "0x9", timestamp: 0 },
      provenCheckpoint: 7,
      archiveAt: vi.fn(async () => A),
    }
    const gate = fakeGate({ finality, current: fakePass({}).pass }).gate
    const summary = await new ReorgMonitor({ ...deps, chainAnchor: gate }).runPass()
    const row = await rowByHash(TX)
    expect(summary.retired).toBe(0)
    expect(row.finalizedByWallet).toBeUndefined()
    expect(row.status).toBe("success")
  })

  it("a binding made under another node is not evidence here: the row is proven again and its retirement is void", async () => {
    const { chain, deps } = setup()
    await seedRow(TX, {
      status: "success",
      blockNumber: 42,
      blockHash: "0xb42",
      checkpoint: { ...bound(7, A), node: "other" },
      finalizedByWallet: true,
    })
    chain.script(TX, { status: "checkpointed", blockNumber: 42, blockHash: "0xb42" })
    const { pass, calls } = fakePass({ bindOwn: bound(8, B) })
    const monitor = new ReorgMonitor({
      ...deps,
      chainAnchor: fakeGate({ current: pass }).gate,
      bindingScope: "mine",
    })
    await monitor.runPass()
    const row = await rowByHash(TX)
    expect(row.checkpoint).toEqual({ ...bound(8, B), node: "mine" })
    expect(row.finalizedByWallet).toBeUndefined()
    expect(calls).toEqual(["bindOwn:42"])

    // Under the node that made it, the same binding is evidence and the retirement holds.
    await seedRow(TX2, {
      status: "success",
      blockNumber: 43,
      blockHash: "0xb43",
      checkpoint: { ...bound(7, A), node: "other" },
      finalizedByWallet: true,
    })
    chain.calls.length = 0
    await new ReorgMonitor({
      ...deps,
      chainAnchor: fakeGate({ current: pass }).gate,
      bindingScope: "other",
    }).runPass()
    expect(chain.calls).toEqual([TX])
  })

  it("a proof landing after the disposal writes no record", async () => {
    const { chain, deps } = setup()
    await seedRow(TX, { status: "success" })
    chain.script(TX, { status: "checkpointed", blockNumber: 42, blockHash: "0xb42" })
    let release!: (record: BlockBinding) => void
    const { pass } = fakePass({})
    const bindOwn = pass.bindAtOwnCheckpoint as ReturnType<typeof vi.fn>
    bindOwn.mockImplementation(() => new Promise<BlockBinding>((r) => (release = r)))
    const monitor = new ReorgMonitor({ ...deps, chainAnchor: fakeGate({ current: pass }).gate })
    const running = monitor.runPass()
    await vi.waitFor(() => expect(bindOwn).toHaveBeenCalledTimes(1))
    const disposing = monitor.dispose()
    release(bound(7, A))
    await running
    await disposing
    expect((await rowByHash(TX)).checkpoint).toBeUndefined()
  })
})
