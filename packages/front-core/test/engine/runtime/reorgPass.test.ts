import { afterEach, describe, expect, it, vi } from "vitest"
import { QueueStatus } from "@obsidion/sdk"
import { TxExecutionResult, TxStatus } from "@aztec-labs/stdlib/tx"
import { createTransfers, REORGED, type Transfers } from "../../../src/engine/transfers/transfers"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { scannedRow } from "../../../src/engine/transfers/transferEvents"
import { createWithdrawals } from "../../../src/engine/withdrawals/withdrawals"
import {
  withdrawalRecord,
  type WithdrawalBurnFields,
} from "../../../src/engine/withdrawals/withdrawalRecord"
import { memoryStore, withdrawalStepper, type WithdrawalTrackerNode } from "../../../src/engine"
import {
  REORG_BACKLOG,
  REORG_GRACE_MS,
  REORG_MARGIN_MS,
  reorgPass,
  type ReorgChain,
  type ReorgPassDeps,
} from "../../../src/engine/runtime/reorgPass"
import { reorgEvents, reorgFailedId } from "../../../src/engine/notifications/notificationFeed"
import type { NotificationEvent } from "../../../src/engine/notifications/notifications"
import { loadRecords } from "../../../src/engine/store/persistentStore"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"
import { burnSeen } from "../../../src/engine/withdrawals/withdrawalMessageEvents"
import type { ReorgTxReceiptLike } from "../../../src/core/services/chain/receiptTypes"
import type { TokenInTxService } from "../../../src/types"
import type { OnNetwork } from "../../../src/types/networkStamp"
import type { TokenTransaction } from "../../../src/types/transactions"

const TX = "0x" + "ab".repeat(32)
const TX2 = "0x" + "cd".repeat(32)
const NET = "net-A"
/** The pass's settle window for a withdrawal burn that reads dropped. */
const BURN_SETTLE_MS = 5 * 60_000

const sampleToken = (): TokenInTxService => ({
  name: "ETH",
  decimals: 18,
  logo: "https://example.com/eth.png",
  symbol: "ETH",
  address: "0xtoken",
  hasUnknownAmount: false,
})

let transfers: Transfers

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

async function seedRow(
  txHash: string,
  opts: {
    status?: "pending" | "success" | "failed"
    blockNumber?: number
    blockHash?: string
    networkId?: string
  } = {},
) {
  const status = opts.status ?? "pending"
  await transfers.record({
    id: "q-" + txHash.slice(-4),
    action: "send",
    token: sampleToken(),
    amountAtomic: 0n,
    timestamp: Date.now(),
    status,
    txHash,
    to: "0xr",
    blockNumber: opts.blockNumber,
    blockHash: opts.blockHash,
    networkId: opts.networkId ?? NET,
    ...(status === "pending"
      ? {}
      : {
          detailedStatus: status === "success" ? QueueStatus.SUCCESS : QueueStatus.FAILED,
          endTime: 1111,
          progress: 100,
        }),
  })
}

async function rowByHash(txHash: string) {
  return (await transfers.byHash(txHash))!
}

const setTier = async (txHash: string, tier: TxStatus) =>
  transfers.apply((await rowByHash(txHash)).id, { type: "anchored", tier })

function setup() {
  const db = openDatabase(memoryBackend())
  transfers = createTransfers({ db, now: () => Date.now() })
  const chain = makeNode()
  const deps: Deps = {
    now: () => Date.now(),
    node: chain.node,
    networkId: NET,
    transactionStorage: transfers,
  }
  return { chain, deps, db }
}

type Deps = ReorgPassDeps & ReorgChain

/** A pass whose calls read `deps`' chain, resuming where the last call stopped. */
function passOver(deps: Deps) {
  const pass = reorgPass(deps)
  return { runPass: () => pass(deps) }
}

const runPass = (deps: Deps) => passOver(deps).runPass()

/**
 * What the bell would file at `at` from the reorged rows and `withdrawals`, with the ids in `held`
 * already filed: each event's id and data.
 */
async function bell(
  at = Date.now(),
  held: readonly string[] = [],
  withdrawals: readonly WithdrawalRecord[] = [],
) {
  const rows = await loadRecords(transfers.where("reorged", REORGED))
  const events = new Map(held.map((id) => [id, { id } as NotificationEvent]))
  return reorgEvents(rows, withdrawals, events, at)
    .filter(({ answers }) => answers === undefined || events.has(answers))
    .map(({ event: { id, data } }) => ({ id, data }))
}

const failedAlert = (txHash: string, epoch: number, incoming = false) => ({
  id: reorgFailedId(txHash, epoch),
  data: { outcome: "failed", txHash, incoming },
})

const reconfirmedAlert = (txHash: string, epoch: number, withdrawal = false) => ({
  id: `reorg:reconfirmed:${txHash}:${epoch}`,
  data: { outcome: "reconfirmed", txHash, withdrawal },
})

describe("reorgPass", () => {
  afterEach(() => vi.restoreAllMocks())

  it("confirmed payment dropped while app closed → failed on open, alert outcome", async () => {
    const { chain, deps } = setup()
    await seedRow(TX, { status: "success", blockNumber: 42, blockHash: "0xb42" })
    chain.script(TX, { status: "dropped" })

    const summary = await runPass(deps)

    const row = await rowByHash(TX)
    expect(row.status).toBe("failed")
    expect(row.detailedStatus).toBe(QueueStatus.FAILED)
    expect(row.reorgEpoch).toBe(1)
    expect(summary).toMatchObject({ checked: 1, failed: 1, demoted: 0, reConfirmed: 0 })
    expect(await bell()).toEqual([failedAlert(TX, 1)])
  })

  it("a received payment that fails is flagged incoming", async () => {
    const { chain, deps } = setup()
    await transfers.record(
      scannedRow({
        amountAtomic: 0n,
        txHash: TX,
        from: "@alice",
        senderL2Address: "0xa11ce",
        to: "0xme",
        token: sampleToken(),
        timestamp: Date.now(),
        blockNumber: 42,
        networkId: NET,
      }),
    )
    chain.script(TX, { status: "dropped" })

    await runPass(deps)

    expect((await rowByHash(TX)).status).toBe("failed")
    expect(await bell()).toEqual([failedAlert(TX, 1, true)])
  })

  /** One of `TX`'s transfers to this account, as the scan files it. */
  const received = (amountAtomic: bigint) =>
    scannedRow({
      amountAtomic,
      txHash: TX,
      from: "@alice",
      senderL2Address: "0xa11ce",
      to: "0xme",
      token: sampleToken(),
      timestamp: Date.now(),
      blockNumber: 42,
      networkId: NET,
    })

  it("moves a transaction's transfers together, reading its receipt once", async () => {
    const { chain, deps } = setup()
    await transfers.record(received(1n))
    await transfers.record(received(2n), { event: 1 })
    const read = async () =>
      (await transfers.allByHash(TX)).map((row) => {
        const { amountAtomic, status, reorgEpoch, blockNumber, tier } = row as TokenTransaction
        return [amountAtomic, status, reorgEpoch, blockNumber, tier]
      })
    chain.script(TX, { status: "dropped" })

    const summary = await runPass(deps)

    expect(summary.checked).toBe(1)
    expect(await read()).toEqual([
      [1n, "failed", 1, 42, undefined],
      [2n, "failed", 1, 42, undefined],
    ])
    expect(await bell()).toEqual([failedAlert(TX, 1, true)])

    // A transfer a registry outage held back files only now, as a success beside the failed rows.
    await transfers.record(received(3n), { event: 2 })
    chain.script(TX, {
      status: "proposed",
      blockNumber: 50,
      blockHash: "0xb50",
      executionResult: "success",
    })
    await runPass(deps)

    expect(await read()).toEqual([
      [1n, "success", 1, 50, "proposed"],
      [2n, "success", 1, 50, "proposed"],
      [3n, "success", undefined, 50, "proposed"],
    ])
  })

  it.each([
    ["dropped", { status: "dropped" }],
    ["a reverted inclusion", { status: "proposed", blockNumber: 50, executionResult: "reverted" }],
  ] as const)("fails a transfer filed late beside a failed one on %s", async (_, receipt) => {
    const { chain, deps } = setup()
    await transfers.record(received(1n))
    chain.script(TX, { status: "dropped" })
    await runPass(deps)
    await transfers.record(received(2n), { event: 1 })
    chain.script(TX, receipt)

    await runPass(deps)

    expect((await transfers.allByHash(TX)).map((row) => row.status)).toEqual(["failed", "failed"])
  })

  it("rows on a foreign network are untouched — no receipt fetch, no writes", async () => {
    const { chain, deps } = setup()
    await seedRow(TX, { status: "success", blockNumber: 42, networkId: "net-B" })
    chain.script(TX, { status: "dropped" })

    const summary = await runPass({ ...deps, networkId: "net-A" })

    expect(chain.calls).toEqual([])
    expect(summary.checked).toBe(0)
    expect((await rowByHash(TX)).status).toBe("success")
  })

  it("previously-failed row found re-included → re-confirmed with anchor", async () => {
    const { chain, deps } = setup()
    await seedRow(TX, { status: "failed" })
    chain.script(TX, {
      status: "proposed",
      blockNumber: 50,
      blockHash: "0xb50",
      executionResult: "success",
    })

    const summary = await runPass(deps)

    const row = await rowByHash(TX)
    expect(row.status).toBe("success")
    expect(row.blockNumber).toBe(50)
    expect(row.blockHash).toBe("0xb50")
    expect(row.tier).toBe("proposed")
    expect(summary.reConfirmed).toBe(1)
    // The bell reported no failure, so it has nothing to answer.
    expect(await bell()).toEqual([])
  })

  it("healthy confirmed rows are left unchanged", async () => {
    const { chain, deps } = setup()
    await seedRow(TX, { status: "success", blockNumber: 42, blockHash: "0xb42" })
    await setTier(TX, TxStatus.PROPOSED)
    chain.script(TX, { status: "proposed", blockNumber: 42, blockHash: "0xb42" })
    const before = await rowByHash(TX)
    expect(before.tier).toBe(TxStatus.PROPOSED)

    const summary = await runPass(deps)

    expect(await rowByHash(TX)).toEqual(before)
    expect(summary).toMatchObject({ checked: 1, demoted: 0, failed: 0, reConfirmed: 0 })
    expect(await bell()).toEqual([])
  })

  it("confirmed row regressed to the mempool → demoted, grace window armed", async () => {
    const { chain, deps } = setup()
    await seedRow(TX, { status: "success", blockNumber: 42, blockHash: "0xb42" })
    chain.script(TX, { status: "pending" })

    const summary = await runPass(deps)

    const row = await rowByHash(TX)
    expect(row.status).toBe("pending")
    expect(row.reorgEpoch).toBe(1)
    expect(summary.demoted).toBe(1)
    const graceEnd = row.demotedAt! + REORG_GRACE_MS
    expect(await bell(graceEnd)).toEqual([])
    await runPass({ ...deps, now: () => graceEnd - 1 })
    expect((await rowByHash(TX)).overdueAt).toBeUndefined()
    await runPass({ ...deps, now: () => graceEnd })
    expect((await rowByHash(TX)).overdueAt).toBe(graceEnd)
    expect(await bell(graceEnd)).toEqual([failedAlert(TX, 1)])
  })

  it("confirmed row re-included at the same height with a new hash → demoted", async () => {
    const { chain, deps } = setup()
    await seedRow(TX, { status: "success", blockNumber: 42, blockHash: "0xb42" })
    chain.script(TX, { status: "proposed", blockNumber: 42, blockHash: "0xb42b" })

    const summary = await runPass(deps)

    const row = await rowByHash(TX)
    expect(row.status).toBe("pending")
    expect(row.reorgEpoch).toBe(1)
    expect(summary.demoted).toBe(1)
    expect(await bell()).toEqual([])
  })

  it("rows beyond the four surfaces (faucet, paylink-create) are reconciled", async () => {
    const { chain, deps } = setup()
    await transfers.record({
      id: TX,
      networkId: NET,
      action: "faucet",
      token: sampleToken(),
      amountAtomic: 0n,
      timestamp: Date.now(),
      status: "success",
      txHash: TX,
    })
    await transfers.record({
      id: TX2,
      networkId: NET,
      amountAtomic: 0n,
      timestamp: Date.now(),
      status: "success",
      txHash: TX2,
      action: "Pay To Email",
      emailPaymentAction: "Pay To Email",
      flavor: "direct",
    })

    chain.script(TX, { status: "dropped" })
    chain.script(TX2, { status: "dropped" })

    const summary = await runPass(deps)

    expect(summary.failed).toBe(2)
    expect((await rowByHash(TX)).status).toBe("failed")
    expect((await rowByHash(TX2)).status).toBe("failed")
  })

  it("reads a row the chain has not finalized at any age", async () => {
    const { chain, deps } = setup()
    const TX3 = "0x" + "ef".repeat(32)
    const TX5 = "0x" + "34".repeat(32)
    const old = Date.now() - REORG_MARGIN_MS - 1
    for (const [txHash, status] of [
      [TX, "success"],
      [TX2, "pending"],
      [TX3, "success"],
      [TX5, "success"],
    ] as const) {
      await transfers.record({
        id: txHash,
        networkId: NET,
        action: "send",
        token: sampleToken(),
        amountAtomic: 0n,
        timestamp: old,
        status,
        txHash,
        to: "0xr",
      })
    }
    await setTier(TX3, TxStatus.FINALIZED)
    chain.script(TX, { status: TxStatus.DROPPED })
    chain.script(TX2, { status: TxStatus.DROPPED })
    chain.script(TX5, { status: TxStatus.PENDING })

    await runPass(deps)

    expect([...chain.calls].sort()).toEqual([TX, TX2, TX5].sort())
    expect((await rowByHash(TX)).status).toBe("failed")
    expect((await rowByHash(TX5)).status).toBe("pending")
    const alerts = await bell()
    expect(alerts).toHaveLength(2)
    expect(alerts).toEqual(expect.arrayContaining([failedAlert(TX, 1), failedAlert(TX2, 1)]))
  })

  it("reads at most REORG_BACKLOG rows older than its margin a pass, oldest first", async () => {
    const { chain, deps } = setup()
    const old = Date.now() - REORG_MARGIN_MS - 1
    const hashes = Array.from(
      { length: REORG_BACKLOG + 1 },
      (_, i) => "0x" + (i + 1).toString(16).padStart(64, "0"),
    )
    for (const [i, txHash] of hashes.entries()) {
      await transfers.record({
        id: txHash,
        networkId: NET,
        action: "send",
        token: sampleToken(),
        amountAtomic: 0n,
        timestamp: old - hashes.length + i,
        status: "success",
        txHash,
        to: "0xr",
      })
      chain.script(txHash, { status: TxStatus.FINALIZED })
    }

    const finalized = async () =>
      Promise.all(hashes.map(async (h) => (await rowByHash(h)).tier === TxStatus.FINALIZED))

    expect((await runPass(deps)).checked).toBe(REORG_BACKLOG)
    expect(await finalized()).toEqual(hashes.map((_, i) => i < REORG_BACKLOG))

    expect((await runPass(deps)).checked).toBe(1)
    expect(await finalized()).toEqual(hashes.map(() => true))
  })

  it("resumes the older rows where the last pass stopped, past rows whose reads keep failing", async () => {
    const { chain, deps } = setup()
    const old = Date.now() - REORG_MARGIN_MS - 1
    const hashes = Array.from(
      { length: REORG_BACKLOG + 1 },
      (_, i) => "0x" + (i + 1).toString(16).padStart(64, "0"),
    )
    for (const [i, txHash] of hashes.entries()) {
      await transfers.record({
        id: txHash,
        networkId: NET,
        action: "send",
        token: sampleToken(),
        amountAtomic: 0n,
        timestamp: old - hashes.length + i,
        status: "success",
        txHash,
        to: "0xr",
      })
      chain.script(txHash, i < REORG_BACKLOG ? "throw" : { status: TxStatus.FINALIZED })
    }
    const last = hashes[REORG_BACKLOG]
    const reorg = passOver(deps)

    await reorg.runPass()
    expect((await rowByHash(last)).tier).toBeUndefined()

    await reorg.runPass()
    expect((await rowByHash(last)).tier).toBe(TxStatus.FINALIZED)
  })

  it("keeps a failed row in the walk until the chain can no longer include it", async () => {
    const { chain, deps } = setup()
    const LANDED = "0x" + "a1".repeat(32)
    const EXPIRED = "0x" + "a2".repeat(32)
    const LAGGED = "0x" + "a3".repeat(32)
    const DEADLINE = "0x" + "a4".repeat(32)
    const old = Date.now() - 2 * REORG_MARGIN_MS
    for (const [txHash, status, timestamp] of [
      [LANDED, "failed", old],
      [EXPIRED, "failed", old],
      [LAGGED, "success", old],
      // Failed long ago, its lifetime ended a moment ago: a landing just before it may not show yet.
      [DEADLINE, "failed", Date.now() - REORG_MARGIN_MS - 1],
    ] as const) {
      await transfers.record({
        id: txHash,
        networkId: NET,
        action: "send",
        token: sampleToken(),
        amountAtomic: 0n,
        timestamp,
        status,
        txHash,
        to: "0xr",
        ...(status === "failed" ? { detailedStatus: QueueStatus.FAILED, endTime: old } : {}),
      })
    }
    // Landed inside its lifetime while the wallet was closed.
    chain.script(LANDED, {
      status: TxStatus.PROPOSED,
      executionResult: TxExecutionResult.SUCCESS,
    })
    chain.script(EXPIRED, { status: TxStatus.DROPPED })
    // A replica that has not caught up reads a settled payment as dropped.
    chain.script(LAGGED, { status: TxStatus.DROPPED })
    chain.script(DEADLINE, { status: TxStatus.DROPPED })

    await runPass(deps)
    expect((await rowByHash(LANDED)).status).toBe("success")
    expect((await rowByHash(EXPIRED)).tier).toBe(TxStatus.DROPPED)
    expect((await rowByHash(LAGGED)).status).toBe("failed")
    expect((await rowByHash(DEADLINE)).tier).not.toBe(TxStatus.DROPPED)

    chain.script(LAGGED, {
      status: TxStatus.PROPOSED,
      executionResult: TxExecutionResult.SUCCESS,
    })
    await runPass(deps)
    expect((await rowByHash(LAGGED)).status).toBe("success")
  })

  it("a throwing receipt lookup skips the row, leaving it unchanged", async () => {
    const { chain, deps } = setup()
    await seedRow(TX, { status: "success", blockNumber: 42 })
    await seedRow(TX2, { status: "success", blockNumber: 43 })
    chain.script(TX, "throw")
    chain.script(TX2, { status: "dropped" })

    const summary = await runPass(deps)

    expect((await rowByHash(TX)).status).toBe("success")
    expect((await rowByHash(TX2)).status).toBe("failed")
    expect(summary).toMatchObject({ checked: 2, failed: 1 })
    expect(await bell()).toEqual([failedAlert(TX2, 1)])
  })

  it("finalized receipt marks the tier finalized; the row leaves the walk", async () => {
    const { chain, deps } = setup()
    await seedRow(TX, { status: "success", blockNumber: 42, blockHash: "0xb42" })
    chain.script(TX, { status: "finalized", blockNumber: 42, blockHash: "0xb42" })

    await runPass(deps)

    expect((await rowByHash(TX)).tier).toBe("finalized")

    // finalized rows are excluded from later walks — no more receipt reads
    chain.calls.length = 0
    await runPass(deps)
    expect(chain.calls).toEqual([])
  })

  it("reverted included receipt fails a confirmed row — never SUCCESS", async () => {
    const { chain, deps } = setup()
    await seedRow(TX, { status: "success", blockNumber: 42, blockHash: "0xb42" })
    chain.script(TX, {
      status: "proposed",
      blockNumber: 42,
      blockHash: "0xb42",
      executionResult: "reverted",
    })

    const summary = await runPass(deps)

    const row = await rowByHash(TX)
    expect(row.status).toBe("failed")
    expect(row.reorgEpoch).toBe(1)
    expect(summary.failed).toBe(1)
    expect(summary.reConfirmed).toBe(0)
    expect(await bell()).toEqual([failedAlert(TX, 1)])
  })

  it("reverted finalized receipt fails the row — no SUCCESS write", async () => {
    const { chain, deps } = setup()
    await seedRow(TX, { status: "pending" })
    chain.script(TX, { status: "finalized", blockNumber: 42, executionResult: "reverted" })

    await runPass(deps)

    expect((await rowByHash(TX)).status).toBe("failed")
    expect(await bell()).toEqual([failedAlert(TX, 1)])
  })

  it("undefined executionResult never flips a failed row to SUCCESS (included or finalized)", async () => {
    const { chain, deps } = setup()
    await seedRow(TX, { status: "failed" })
    await seedRow(TX2, { status: "failed" })
    chain.script(TX, { status: "proposed", blockNumber: 50, blockHash: "0xb50" })
    chain.script(TX2, { status: "finalized", blockNumber: 51, blockHash: "0xb51" })

    const summary = await runPass(deps)

    expect((await rowByHash(TX)).status).toBe("failed")
    expect((await rowByHash(TX2)).status).toBe("failed")
    expect(summary.reConfirmed).toBe(0)
    expect(await bell()).toEqual([])
  })

  it("demote then re-inclusion inside grace re-confirms quietly across passes", async () => {
    const { chain, deps } = setup()
    const reorg = passOver(deps)
    await seedRow(TX, { status: "success", blockNumber: 42, blockHash: "0xb42" })
    chain.script(TX, { status: "pending" })

    await reorg.runPass()
    expect((await rowByHash(TX)).status).toBe("pending")

    chain.script(TX, { status: "proposed", blockNumber: 50, blockHash: "0xb50" })
    await reorg.runPass()

    const row = await rowByHash(TX)
    expect(row.status).toBe("success")
    expect(row.blockNumber).toBe(50)
    expect(row.reorgEpoch).toBe(1)
    expect(row.demotedAt).toBeUndefined()
    expect(await bell(Date.now() + REORG_GRACE_MS)).toEqual([])
  })

  it("grace expiry alerts once, then a late re-inclusion issues the corrective", async () => {
    const { chain, deps } = setup()
    let at = Date.now()
    const reorg = passOver({ ...deps, now: () => at })
    await seedRow(TX, { status: "success", blockNumber: 42, blockHash: "0xb42" })
    chain.script(TX, { status: "pending" })

    await reorg.runPass()
    at = (await rowByHash(TX)).demotedAt! + REORG_GRACE_MS
    await reorg.runPass()
    await reorg.runPass()
    expect(await bell(at, [reorgFailedId(TX, 1)])).toEqual([])
    expect((await rowByHash(TX)).status).toBe("pending")

    chain.script(TX, { status: "proposed", blockNumber: 50, blockHash: "0xb50" })
    await reorg.runPass()
    expect((await rowByHash(TX)).status).toBe("success")
    expect(await bell(at, [reorgFailedId(TX, 1)])).toEqual([reconfirmedAlert(TX, 1)])
  })

  it("keeps a demoted row's grace window across a reload, and rings only once a pass reads it", async () => {
    const { chain, deps, db } = setup()
    await seedRow(TX, { status: "success", blockNumber: 42, blockHash: "0xb42" })
    chain.script(TX, { status: "pending" })
    await runPass(deps)
    const { demotedAt } = await rowByHash(TX)
    const graceEnd = demotedAt! + REORG_GRACE_MS

    transfers = createTransfers({ db, now: () => Date.now() })
    expect(await bell(graceEnd)).toEqual([])
    await runPass({ ...deps, transactionStorage: transfers, now: () => graceEnd })

    expect((await rowByHash(TX)).demotedAt).toBe(demotedAt)
    expect(await bell(graceEnd)).toEqual([failedAlert(TX, 1)])
  })

  it("never rings for a payment that lands while the page is closed past its grace window", async () => {
    const { chain, deps, db } = setup()
    await seedRow(TX, { status: "success", blockNumber: 42, blockHash: "0xb42" })
    chain.script(TX, { status: "pending" })
    await runPass(deps)
    const later = (await rowByHash(TX)).demotedAt! + 10 * REORG_GRACE_MS

    chain.script(TX, { status: "proposed", blockNumber: 50, blockHash: "0xb50" })
    transfers = createTransfers({ db, now: () => later })
    expect(await bell(later)).toEqual([])
    await runPass({ ...deps, transactionStorage: transfers, now: () => later })

    expect((await rowByHash(TX)).status).toBe("success")
    expect(await bell(later)).toEqual([])
  })

  // An older build's own row: its send ended with that build's page, so a dropped reading is final.
  it("fails an older build's pending row that reads dropped at once", async () => {
    const { chain, deps } = setup()
    await seedRow(TX)
    chain.script(TX, { status: "dropped" })
    await runPass(deps)
    expect((await rowByHash(TX)).status).toBe("failed")
    expect(await bell()).toEqual([failedAlert(TX, 1)])
  })

  it("confirms an older build's pending row the node includes", async () => {
    const { chain, deps } = setup()
    await seedRow(TX)
    chain.script(TX, { status: "proposed", blockNumber: 42, blockHash: "0xb42" })
    await runPass(deps)
    expect((await rowByHash(TX)).status).toBe("success")
  })

  it("a demoted row whose receipt reads dropped terminal-fails with the alert", async () => {
    const { chain, deps } = setup()
    const reorg = passOver(deps)
    await seedRow(TX, { status: "success", blockNumber: 42, blockHash: "0xb42" })
    chain.script(TX, { status: "pending" })
    await reorg.runPass()

    chain.script(TX, { status: "dropped" })
    await reorg.runPass()

    expect((await rowByHash(TX)).status).toBe("failed")
    // the failure stays inside the demote's episode: same epoch, so its alert id
    // dedupes against any grace-expired alert already filed for this reorg
    expect(await bell()).toEqual([failedAlert(TX, 1)])
  })
})

describe("reorgPass withdrawal burns", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  /** Below the field modulus, so the tracker can parse it. */
  const BURN = `0x${"11".repeat(32)}` as const
  const DROPPED = { code: "withdrawal.reorged" }
  const INCLUDED: ReorgTxReceiptLike = {
    status: "proposed",
    blockNumber: 50,
    blockHash: "0xb50",
    executionResult: "success",
  }

  /** One mined withdrawal and a pass over it on a hand-driven clock. */
  async function setupWithdrawal(opts: { networkId?: string } = {}) {
    const base = setup()
    const db = openDatabase(memoryBackend())
    const withdrawals = createWithdrawals({ db, now: () => Date.now() })
    const seed = withdrawalRecord({
      localId: "wdraw_1",
      recipient: "0x" + "11".repeat(20),
      recipientProvenance: "saved-recipient",
      amount: "1",
      tokenSymbol: "DAI",
      phase: "submitting",
      startTime: 1,
      networkId: opts.networkId ?? NET,
    } as OnNetwork<WithdrawalBurnFields>)
    await withdrawals.create(seed)
    await withdrawals.apply("wdraw_1", {
      type: "mined",
      l2TxHash: BURN,
      blockNumber: 42,
      rawAmount: "1000",
    })
    const clock = { now: 1_000_000 }
    const deps: Deps = {
      ...base.deps,
      withdrawalStorage: withdrawals,
      now: () => clock.now,
    }
    const record = async () => (await withdrawals.get("wdraw_1"))!
    const alerts = async () => bell(Date.now(), [], await withdrawals.all())
    return { ...base, deps, db, withdrawals, clock, record, alerts, reorg: passOver(deps) }
  }

  it("a first dropped answer leaves the withdrawal tracking", async () => {
    const { chain, alerts, reorg, record } = await setupWithdrawal()
    chain.script(BURN, { status: "dropped" })

    const summary = await reorg.runPass()

    expect((await record()).phase).toBe("l2_mined")
    expect((await record()).reorgEpoch).toBeUndefined()
    expect(summary?.failed).toBe(0)
    expect(await alerts()).toEqual([])
  })

  it.each(["l2_mined", "awaiting_proven", "finalizing_l1"] as const)(
    "a burn at %s still dropped a settle window later fails",
    async (phase) => {
      const { chain, alerts, reorg, withdrawals, clock, record } = await setupWithdrawal()
      await withdrawals.apply("wdraw_1", { type: "patch", fields: { phase } })
      chain.script(BURN, { status: "dropped" })

      await reorg.runPass()
      clock.now += BURN_SETTLE_MS - 1
      await reorg.runPass()
      expect((await record()).phase).toBe(phase)

      clock.now += 1
      const summary = await reorg.runPass()

      expect(await record()).toMatchObject({
        phase: "failed",
        droppedBurn: true,
        reorgEpoch: 1,
        failure: DROPPED,
      })
      expect(summary?.failed).toBe(1)
      // The record reports its own failure.
      expect(await alerts()).toEqual([])
    },
  )

  it("the settle window spans pass instances", async () => {
    const { chain, deps, clock, record } = await setupWithdrawal()
    chain.script(BURN, { status: "dropped" })

    await passOver(deps).runPass()
    clock.now += BURN_SETTLE_MS - 1
    await passOver(deps).runPass()
    expect((await record()).phase).toBe("l2_mined")

    clock.now += 1
    await passOver(deps).runPass()

    expect((await record()).phase).toBe("failed")
  })

  it("a receipt read that throws is not a look", async () => {
    const { chain, alerts, reorg, clock, record } = await setupWithdrawal()
    await reorg.runPass() // nothing scripted: the read throws

    chain.script(BURN, { status: "dropped" })
    clock.now += BURN_SETTLE_MS
    await reorg.runPass()

    expect((await record()).phase).toBe("l2_mined")
    expect(await alerts()).toEqual([])
  })

  it("an included answer inside the window clears the pending failure", async () => {
    const { chain, alerts, reorg, clock, record } = await setupWithdrawal()
    chain.script(BURN, { status: "dropped" })
    await reorg.runPass()

    chain.script(BURN, INCLUDED)
    clock.now += 30_000
    await reorg.runPass()

    // Past the first window: this dropped answer opens a new one.
    chain.script(BURN, { status: "dropped" })
    clock.now += BURN_SETTLE_MS
    await reorg.runPass()

    expect((await record()).phase).toBe("l2_mined")
    expect(await alerts()).toEqual([])
  })

  it("a pending answer inside the window clears the pending failure", async () => {
    const { chain, alerts, reorg, clock, record } = await setupWithdrawal()
    chain.script(BURN, { status: "dropped" })
    await reorg.runPass()

    chain.script(BURN, { status: "pending" })
    clock.now += 30_000
    await reorg.runPass()

    chain.script(BURN, { status: "dropped" })
    clock.now += BURN_SETTLE_MS
    await reorg.runPass()

    expect((await record()).phase).toBe("l2_mined")
    expect(await alerts()).toEqual([])
  })

  it("a reverted inclusion fails at once", async () => {
    const { chain, alerts, reorg, record } = await setupWithdrawal()
    chain.script(BURN, { ...INCLUDED, executionResult: "reverted" })

    const summary = await reorg.runPass()

    expect(await record()).toMatchObject({ phase: "failed", droppedBurn: true, failure: DROPPED })
    expect(summary?.failed).toBe(1)
    expect(await alerts()).toEqual([])
  })

  it.each(["proposed", "checkpointed", "proven", "finalized"] as const)(
    "a dropped-burn failure whose burn reads %s and succeeded returns to l2_mined",
    async (status) => {
      const { chain, alerts, reorg, withdrawals, record } = await setupWithdrawal()
      await withdrawals.apply("wdraw_1", { type: "demoted", droppedBurn: true })
      chain.script(BURN, { ...INCLUDED, status })
      const before = Date.now()

      const summary = await reorg.runPass()

      expect((await record()).phase).toBe("l2_mined")
      expect((await record()).reorgEpoch).toBe(2)
      expect((await record()).phaseEnteredAt).toBeGreaterThanOrEqual(before)
      expect((await record()).revivedAt).toBeGreaterThanOrEqual(before)
      expect((await record()).endTime).toBeUndefined()
      expect((await record()).failure).toBeUndefined()
      expect((await record()).droppedBurn).toBeUndefined()
      expect(summary?.reConfirmed).toBe(1)
      // the corrective carries the failure's epoch, pairing it with the alert it answers
      expect((await record()).revivedFrom).toBe(1)
      expect(await alerts()).toEqual([reconfirmedAlert(BURN, 1, true)])
    },
  )

  it("a revived withdrawal gets two looks again", async () => {
    const { chain, reorg, clock, record } = await setupWithdrawal()
    chain.script(BURN, { status: "dropped" })
    await reorg.runPass()
    clock.now += BURN_SETTLE_MS
    await reorg.runPass()
    expect((await record()).phase).toBe("failed")

    chain.script(BURN, INCLUDED)
    await reorg.runPass()
    expect((await record()).phase).toBe("l2_mined")

    chain.script(BURN, { status: "dropped" })
    clock.now += 30_000
    await reorg.runPass()

    expect((await record()).phase).toBe("l2_mined")
  })

  it("a dropped-burn failure that still reads dropped stays failed and quiet", async () => {
    const { chain, alerts, reorg, withdrawals, clock, record } = await setupWithdrawal()
    await withdrawals.apply("wdraw_1", { type: "demoted", droppedBurn: true })
    chain.script(BURN, { status: "dropped" })

    await reorg.runPass()
    clock.now += BURN_SETTLE_MS
    const summary = await reorg.runPass()

    expect(await record()).toMatchObject({ phase: "failed", droppedBurn: true, reorgEpoch: 1 })
    expect(summary).toMatchObject({ failed: 0, reConfirmed: 0 })
    expect(await alerts()).toEqual([])
  })

  it.each([
    ["reverted", { ...INCLUDED, executionResult: "reverted" }],
    ["pending", { status: "pending", executionResult: "success" }],
  ] as const)("a %s receipt does not revive a dropped-burn failure", async (_, receipt) => {
    const { chain, alerts, reorg, withdrawals, record } = await setupWithdrawal()
    await withdrawals.apply("wdraw_1", { type: "demoted", droppedBurn: true })
    chain.script(BURN, receipt)

    await reorg.runPass()

    expect(await record()).toMatchObject({ phase: "failed", droppedBurn: true, reorgEpoch: 1 })
    expect(await alerts()).toEqual([])
  })

  it("a revival the store refuses raises nothing", async () => {
    const { chain, alerts, deps, withdrawals } = await setupWithdrawal()
    await withdrawals.apply("wdraw_1", { type: "demoted", droppedBurn: true })
    chain.script(BURN, INCLUDED)
    const refusing: ReorgPassDeps["withdrawalStorage"] = {
      all: withdrawals.all,
      apply: async (key, event) =>
        event.type === "revived" ? undefined : withdrawals.apply(key, event),
    }

    const summary = await passOver({ ...deps, withdrawalStorage: refusing }).runPass()

    expect(summary?.reConfirmed).toBe(0)
    expect(await alerts()).toEqual([])
  })

  it.each([
    ["dropped", { status: "dropped" }],
    ["reverted", { ...INCLUDED, executionResult: "reverted" }],
    ["pending", { status: "pending" }],
  ] as const)("a released withdrawal whose burn reads %s raises nothing", async (_, receipt) => {
    const { chain, alerts, reorg, withdrawals, clock, record } = await setupWithdrawal()
    const read = { withdrawalId: undefined, ...burnSeen(await record()) }
    await withdrawals.apply("wdraw_1", { type: "messageReleased", ...read })
    await withdrawals.apply("wdraw_1", { type: "patch", fields: { phase: "swapping" } })
    const released = await record()
    chain.script(BURN, receipt)

    await reorg.runPass()
    clock.now += BURN_SETTLE_MS
    const summary = await reorg.runPass()

    expect(await record()).toEqual(released)
    expect(summary).toMatchObject({ failed: 0, demoted: 0 })
    expect(await alerts()).toEqual([])
  })

  it("a failure that was not a dropped burn is never revived", async () => {
    const { chain, alerts, reorg, withdrawals, record } = await setupWithdrawal()
    await withdrawals.apply("wdraw_1", {
      type: "patch",
      fields: { phase: "failed", failure: { code: "withdrawal.failed" } },
    })
    chain.script(BURN, INCLUDED)

    await reorg.runPass()

    expect(await record()).toMatchObject({
      phase: "failed",
      failure: { code: "withdrawal.failed" },
    })
    expect(chain.calls).toEqual([])
    expect(await alerts()).toEqual([])
  })

  it("an included answer without executionResult does not revive", async () => {
    const { chain, alerts, reorg, withdrawals, record } = await setupWithdrawal()
    await withdrawals.apply("wdraw_1", { type: "demoted", droppedBurn: true })
    chain.script(BURN, { status: "proposed", blockNumber: 50, blockHash: "0xb50" })

    const summary = await reorg.runPass()

    expect(await record()).toMatchObject({ phase: "failed", droppedBurn: true, reorgEpoch: 1 })
    expect(summary?.reConfirmed).toBe(0)
    expect(await alerts()).toEqual([])
  })

  it("a live withdrawal on another network is skipped", async () => {
    const { chain, deps, clock, record } = await setupWithdrawal({ networkId: "net-B" })
    chain.script(BURN, { status: "dropped" })
    const reorg = passOver({ ...deps, networkId: "net-A" })

    await reorg.runPass()
    clock.now += BURN_SETTLE_MS
    await reorg.runPass()

    expect(chain.calls).toEqual([])
    expect((await record()).phase).toBe("l2_mined")
  })

  it("a dropped-burn failure on another network is skipped", async () => {
    const { chain, deps, withdrawals, record } = await setupWithdrawal({ networkId: "net-B" })
    await withdrawals.apply("wdraw_1", { type: "demoted", droppedBurn: true })
    chain.script(BURN, INCLUDED)

    await passOver({ ...deps, networkId: "net-A" }).runPass()

    expect(chain.calls).toEqual([])
    expect((await record()).phase).toBe("failed")
  })

  it("a revived withdrawal advances on the tracker's next tick", async () => {
    const { chain, reorg, db, withdrawals, record } = await setupWithdrawal()
    await withdrawals.apply("wdraw_1", {
      type: "bound",
      identities: [{ withdrawalId: `0x${"77".repeat(32)}` }],
      ...burnSeen(await record()),
    })
    await withdrawals.apply("wdraw_1", { type: "demoted", droppedBurn: true })
    chain.script(BURN, INCLUDED)
    const pass = withdrawalStepper(
      withdrawals,
      {
        db,
        node: { getTxReceipt: async () => INCLUDED } as unknown as WithdrawalTrackerNode,
        finalizationReader: {
          isSpent: async () => false,
          spentMany: async () => [],
          resolveL1TxHash: async () => undefined,
        },
        deployment: { portal: `0x${"aa".repeat(20)}`, l2Token: `0x${"bb".repeat(32)}` },
        live: memoryStore<ReadonlySet<string>>(new Set()).readonly,
      },
      () => Date.now(),
    )
    await pass() // while the only record is failed

    await reorg.runPass()
    void pass()

    await vi.waitFor(async () =>
      expect(await record()).toMatchObject({ phase: "awaiting_proven", reorgEpoch: 2 }),
    )
  })
})
