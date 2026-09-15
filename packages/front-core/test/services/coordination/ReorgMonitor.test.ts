import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { TxExecutionResult, TxStatus } from "@aztec/stdlib/tx"
import { provingProgress } from "@obsidion/proving-progress"
import { QueueStatus, startOperation } from "@obsidion/sdk"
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
import type { ReorgTxReceiptLike } from "../../../src/core/services/chain/receiptTypes"
import {
  EXPIRED_UNCONFIRMED_ERROR,
  SUBMITTED_UNCONFIRMED_ERROR,
  isSubmittedUnconfirmed,
} from "../../../src/core/services/transactions/submittedUnconfirmed"
import { CLOCK_SKEW_MARGIN_MS, MAX_TX_LIFETIME_MS } from "@obsidion/core/constants"
import type { TokenInTxService, TokenTransaction } from "../../../src/types"
import { TRANSACTIONS_STORAGE_KEY } from "../../../src/core/storages/constants"
import { InMemoryStorageAdapter } from "../../__test-helpers__/InMemoryStorageAdapter"
import { resetSingleton } from "../../__test-helpers__/resetSingleton"

vi.mock("@aztec/aztec.js/node", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@aztec/aztec.js/node")>()
  return { ...actual, createAztecNodeClient: vi.fn() }
})

const TX = "0x" + "ab".repeat(32)
const TX2 = "0x" + "cd".repeat(32)
const TX3 = "0x" + "ef".repeat(32)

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
  resetSingleton(AccountStorage as unknown as { instance: AccountStorage | null })
  resetSingleton(TransactionStorage as unknown as { instance: TransactionStorage | null })
  resetSingleton(NetworkStorage as unknown as { instance: NetworkStorage | null })
  resetSingleton(WithdrawalStorage as unknown as { instance: WithdrawalStorage | null })
  resetSingleton(SIPADepositStore as unknown as { instance: SIPADepositStore | null })
}

const stubTracker = () => {
  ;(TransactionTracker as unknown as { instance: unknown }).instance = null
  const tracker = TransactionTracker.getInstance()
  vi.spyOn(tracker, "getQueue").mockReturnValue([])
}

/** Scripted node: per-hash receipt, pending receipt or "throw"; records call order. */
function makeNode() {
  const scripts = new Map<string, ReorgTxReceiptLike | Promise<ReorgTxReceiptLike> | "throw">()
  const calls: string[] = []
  return {
    script(txHash: string, entry: ReorgTxReceiptLike | Promise<ReorgTxReceiptLike> | "throw") {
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
      if (opts.blockNumber !== undefined) tx.blockNumber = opts.blockNumber
      if (opts.blockHash !== undefined) tx.blockHash = opts.blockHash
      if (opts.networkId !== undefined) tx.networkId = opts.networkId
    },
  )
  if (opts.status === "success") {
    await transactions.updateByTxHash(txHash, QueueStatus.SUCCESS, 1111)
  } else if (opts.status === "failed") {
    await transactions.updateByTxHash(txHash, QueueStatus.FAILED, 1111)
  }
}

async function rowByHash(txHash: string) {
  const txs = await TransactionStorage.get().getTransactions()
  return txs.find((t) => (t.txHash ?? "").toLowerCase() === txHash.toLowerCase())!
}

const OP = "send_1_1700000000000"

/** A send row as the runner writes it: pending, owned by `OP`, hash stamped at Mining. */
async function seedSendRow(txHash: string) {
  const queueId = "q-" + txHash.slice(-4)
  const transactions = TransactionStorage.get()
  await transactions.addPreSubmitTokenTransaction(queueId, OP, sampleToken(), "0xr")
  await transactions.patchSynthRowAtMining(queueId, QueueStatus.MINING, txHash)
  return queueId
}

/** A send row as a receipt-settled runner stamps it right before the tx leaves. */
async function seedSettledSendRow(txHash: string) {
  const queueId = await seedSendRow(txHash)
  await TransactionStorage.get().updateTransaction(
    (tx) => tx.queueId === queueId,
    (tx) => {
      tx.unconfirmedUntilClosed = true
    },
  )
  return queueId
}

/** The runner's write for a send that may have been sent but could not be confirmed. */
async function markUnconfirmed(queueId: string, txHash: string) {
  await TransactionStorage.get().updateTransactionCompletion(
    queueId,
    QueueStatus.FAILED,
    1111,
    undefined,
    { txHash, error: SUBMITTED_UNCONFIRMED_ERROR },
  )
}

async function seedUnconfirmed(txHash: string) {
  await markUnconfirmed(await seedSendRow(txHash), txHash)
}

/**
 * A possibly-sent paylink claim, as old as the caller says. Storage stamps the row from the real
 * clock while the monitor runs on an injected one, so the age has to be written in.
 */
const CLOCK_START = 5_000_000_000

async function seedUnconfirmedClaim(txHash: string, ageMs: number) {
  await seedUnconfirmed(txHash)
  await TransactionStorage.get().updateTransaction(
    (tx) => tx.txHash === txHash,
    (tx) => {
      tx.kind = "paylink-claim"
      tx.timestamp = CLOCK_START - ageMs
    },
  )
}

const deferred = <T>() => {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

const VOUCHED: ReorgTxReceiptLike = {
  status: TxStatus.PROPOSED,
  blockNumber: 50,
  blockHash: "0xb50",
  executionResult: TxExecutionResult.SUCCESS,
}

const REVERTED: ReorgTxReceiptLike = {
  status: TxStatus.PROPOSED,
  blockNumber: 50,
  executionResult: TxExecutionResult.REVERTED,
}

/** A withdrawal whose burn `TX` has mined. */
async function seedMinedBurn(fields: { dispatchUnconfirmed?: boolean } = {}) {
  const withdrawals = WithdrawalStorage.get(new InMemoryStorageAdapter())
  await withdrawals.create({
    localId: "wdraw_1",
    recipient: "0x" + "11".repeat(20),
    recipientProvenance: "saved-recipient",
    amount: "1",
    tokenSymbol: "DAI",
    phase: "submitting",
    startTime: 1,
    ...fields,
  } as Parameters<typeof withdrawals.create>[0])
  await withdrawals.markMined("wdraw_1", TX as `0x${string}`, 42, "1000")
  return withdrawals
}

function setup() {
  resetSingletons()
  stubTracker()
  const adapter = new InMemoryStorageAdapter()
  AccountStorage.get(adapter)
  TransactionStorage.get(adapter)
  const chain = makeNode()
  const outcomes: ConfirmationOutcome[] = []
  const deps: ReorgMonitorDeps = {
    node: chain.node,
    transactionStorage: TransactionStorage.get(),
    onOutcome: (o) => outcomes.push(o),
  }
  return { adapter, chain, outcomes, deps }
}

const runPass = (deps: ReorgMonitorDeps, opts?: { sideEffects?: boolean }) =>
  new ReorgMonitor(deps).runPass(opts ?? { sideEffects: true })

describe("ReorgMonitor.runPass", () => {
  beforeEach(() => resetSingletons())
  afterEach(() => vi.restoreAllMocks())

  it("confirmed payment dropped while app closed → failed on open, alert outcome", async () => {
    const { chain, outcomes, deps } = setup()
    await seedRow(TX, { status: "success", blockNumber: 42, blockHash: "0xb42" })
    chain.script(TX, { status: "dropped" })

    const summary = await runPass(deps)

    const row = await rowByHash(TX)
    expect(row.status).toBe("failed")
    expect(row.detailedStatus).toBe(QueueStatus.FAILED)
    expect(row.reorgEpoch).toBe(1)
    expect(summary).toMatchObject({ checked: 1, failed: 1, demoted: 0, reConfirmed: 0 })
    expect(outcomes).toEqual([{ type: "failed", txHash: TX, reorgEpoch: 1 }])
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
    const { chain, outcomes, deps } = setup()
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
    expect(outcomes).toEqual([{ type: "re-confirmed", txHash: TX, hadAlerted: true }])
  })

  it("healthy confirmed rows are left unchanged", async () => {
    const { chain, outcomes, deps } = setup()
    await seedRow(TX, { status: "success", blockNumber: 42, blockHash: "0xb42" })
    await TransactionStorage.get().updateTransaction(
      (tx) => tx.txHash === TX,
      (tx) => {
        tx.tier = "proposed"
      },
    )
    chain.script(TX, { status: "proposed", blockNumber: 42, blockHash: "0xb42" })

    const summary = await runPass(deps)

    expect((await rowByHash(TX)).status).toBe("success")
    expect(summary).toMatchObject({ checked: 1, demoted: 0, failed: 0, reConfirmed: 0 })
    expect(outcomes).toEqual([])
  })

  it("confirmed row regressed to the mempool → demoted, grace window armed", async () => {
    const { chain, outcomes, deps } = setup()
    await seedRow(TX, { status: "success", blockNumber: 42, blockHash: "0xb42" })
    chain.script(TX, { status: "pending" })

    const summary = await runPass(deps)

    const row = await rowByHash(TX)
    expect(row.status).toBe("pending")
    expect(row.reorgEpoch).toBe(1)
    expect(summary.demoted).toBe(1)
    expect(outcomes).toEqual([{ type: "demoted", txHash: TX }])
  })

  it("confirmed row re-included at the same height with a new hash → demoted", async () => {
    const { chain, outcomes, deps } = setup()
    await seedRow(TX, { status: "success", blockNumber: 42, blockHash: "0xb42" })
    chain.script(TX, { status: "proposed", blockNumber: 42, blockHash: "0xb42b" })

    const summary = await runPass(deps)

    const row = await rowByHash(TX)
    expect(row.status).toBe("pending")
    expect(row.reorgEpoch).toBe(1)
    expect(summary.demoted).toBe(1)
    expect(outcomes).toEqual([{ type: "demoted", txHash: TX }])
  })

  it("rows beyond the four surfaces (faucet, paylink-create) are reconciled", async () => {
    const { chain, deps } = setup()
    const transactions = TransactionStorage.get()
    await transactions.addFaucetTransaction(sampleToken(), "success", TX)
    // paylink row seeded raw — the persisted discriminator is emailPaymentAction
    const rows = await transactions.getTransactions()
    rows.push({
      timestamp: 1,
      status: "success",
      txHash: TX2,
      action: "Pay To Email",
      emailPaymentAction: "Pay To Email",
      flavor: "direct",
    } as (typeof rows)[number])
    await (transactions as unknown as { storage: InMemoryStorageAdapter }).storage.setItem(
      TRANSACTIONS_STORAGE_KEY,
      JSON.stringify(rows),
    )

    chain.script(TX, { status: "dropped" })
    chain.script(TX2, { status: "dropped" })

    const summary = await runPass(deps)

    expect(summary.failed).toBe(2)
    expect((await rowByHash(TX)).status).toBe("failed")
    expect((await rowByHash(TX2)).status).toBe("failed")
  })

  it("a throwing receipt lookup skips the row, leaving it unchanged", async () => {
    const { chain, outcomes, deps } = setup()
    await seedRow(TX, { status: "success", blockNumber: 42 })
    await seedRow(TX2, { status: "success", blockNumber: 43 })
    chain.script(TX, "throw")
    chain.script(TX2, { status: "dropped" })

    const summary = await runPass(deps)

    expect((await rowByHash(TX)).status).toBe("success")
    expect((await rowByHash(TX2)).status).toBe("failed")
    expect(summary).toMatchObject({ checked: 2, failed: 1 })
    expect(outcomes).toEqual([{ type: "failed", txHash: TX2, reorgEpoch: 1 }])
  })

  it("finalized receipt marks the tier finalized and emits finalized; the row leaves the walk", async () => {
    const { chain, outcomes, deps } = setup()
    await seedRow(TX, { status: "success", blockNumber: 42, blockHash: "0xb42" })
    chain.script(TX, { status: "finalized", blockNumber: 42, blockHash: "0xb42" })

    await runPass(deps)

    expect((await rowByHash(TX)).tier).toBe("finalized")
    expect(outcomes).toEqual([{ type: "finalized", txHash: TX }])

    // finalized rows are excluded from later walks — no more receipt reads
    chain.calls.length = 0
    await runPass(deps)
    expect(chain.calls).toEqual([])
  })

  it("the PXE sync kick runs after record writes and after the withdrawal re-check", async () => {
    const { chain, deps } = setup()
    await seedRow(TX, { status: "success", blockNumber: 42 })
    chain.script(TX, { status: "dropped" })

    const order: string[] = []
    let statusAtSync: string | undefined
    const summary = await runPass({
      ...deps,
      rerunWithdrawalFinalization: async () => {
        order.push("l1-check")
      },
      kickPxeSync: async () => {
        order.push("sync")
        statusAtSync = (await rowByHash(TX)).status
      },
    })

    expect(order).toEqual(["l1-check", "sync"])
    expect(statusAtSync).toBe("failed")
    expect(summary.failed).toBe(1)
  })

  it("a pass without sideEffects skips the withdrawal re-check and the PXE kick", async () => {
    const { chain, deps } = setup()
    await seedRow(TX, { status: "success", blockNumber: 42 })
    chain.script(TX, { status: "dropped" })

    const order: string[] = []
    await runPass(
      {
        ...deps,
        rerunWithdrawalFinalization: async () => {
          order.push("l1-check")
        },
        kickPxeSync: async () => {
          order.push("sync")
        },
      },
      { sideEffects: false },
    )

    expect(order).toEqual([])
    expect((await rowByHash(TX)).status).toBe("failed")
  })

  it("reverted included receipt fails a confirmed row — never SUCCESS", async () => {
    const { chain, outcomes, deps } = setup()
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
    expect(outcomes).toEqual([{ type: "failed", txHash: TX, reorgEpoch: 1 }])
  })

  it("reverted finalized receipt fails the row — no SUCCESS write", async () => {
    const { chain, outcomes, deps } = setup()
    await seedRow(TX, { status: "pending" })
    chain.script(TX, { status: "finalized", blockNumber: 42, executionResult: "reverted" })

    await runPass(deps)

    expect((await rowByHash(TX)).status).toBe("failed")
    expect(outcomes).toEqual([{ type: "failed", txHash: TX, reorgEpoch: 1 }])
  })

  it("undefined executionResult never flips a failed row to SUCCESS (included or finalized)", async () => {
    const { chain, outcomes, deps } = setup()
    await seedRow(TX, { status: "failed" })
    await seedRow(TX2, { status: "failed" })
    chain.script(TX, { status: "proposed", blockNumber: 50, blockHash: "0xb50" })
    chain.script(TX2, { status: "finalized", blockNumber: 51, blockHash: "0xb51" })

    const summary = await runPass(deps)

    expect((await rowByHash(TX)).status).toBe("failed")
    expect((await rowByHash(TX2)).status).toBe("failed")
    expect(summary.reConfirmed).toBe(0)
    expect(outcomes).toEqual([])
  })

  it("demote then re-inclusion inside grace re-confirms quietly across passes", async () => {
    const { chain, outcomes, deps } = setup()
    const monitor = new ReorgMonitor(deps)
    await seedRow(TX, { status: "success", blockNumber: 42, blockHash: "0xb42" })
    chain.script(TX, { status: "pending" })

    await monitor.runPass()
    expect((await rowByHash(TX)).status).toBe("pending")

    chain.script(TX, { status: "proposed", blockNumber: 50, blockHash: "0xb50" })
    await monitor.runPass()

    const row = await rowByHash(TX)
    expect(row.status).toBe("success")
    expect(row.blockNumber).toBe(50)
    expect(row.reorgEpoch).toBe(1)
    expect(outcomes).toEqual([
      { type: "demoted", txHash: TX },
      { type: "re-confirmed", txHash: TX, hadAlerted: false, reorgEpoch: 1 },
    ])
  })

  it("grace expiry alerts once, then a late re-inclusion issues the corrective", async () => {
    const { chain, outcomes, deps } = setup()
    let clock = 1_000
    const monitor = new ReorgMonitor({ ...deps, graceWindowMs: 500, now: () => clock })
    await seedRow(TX, { status: "success", blockNumber: 42, blockHash: "0xb42" })
    chain.script(TX, { status: "pending" })

    await monitor.runPass() // demote; grace deadline = 1_500
    clock = 2_000
    await monitor.runPass() // still pending past deadline → grace-expired
    await monitor.runPass() // no duplicate alert
    expect(outcomes).toEqual([
      { type: "demoted", txHash: TX },
      { type: "grace-expired", txHash: TX, reorgEpoch: 1 },
    ])
    expect((await rowByHash(TX)).status).toBe("pending")

    chain.script(TX, { status: "proposed", blockNumber: 50, blockHash: "0xb50" })
    await monitor.runPass()
    expect((await rowByHash(TX)).status).toBe("success")
    expect(outcomes.at(-1)).toEqual({
      type: "re-confirmed",
      txHash: TX,
      hadAlerted: true,
      reorgEpoch: 1,
    })
  })

  it("holds an in-flight row's first dropped reading for 10 seconds before failing it", async () => {
    const { chain, outcomes, deps } = setup()
    // Pending with a hash: stamped before the node received the tx, so the node reads it as dropped.
    await seedRow(TX)
    chain.script(TX, { status: "dropped" })
    let clock = 1_000_000
    const monitor = new ReorgMonitor({ ...deps, now: () => clock })

    await monitor.runPass({ sideEffects: true })
    expect((await rowByHash(TX)).status).toBe("pending")
    clock += 9_999
    await monitor.runPass({ sideEffects: true })
    expect((await rowByHash(TX)).status).toBe("pending")
    expect(outcomes).toEqual([])

    clock += 1
    await monitor.runPass({ sideEffects: true })
    expect((await rowByHash(TX)).status).toBe("failed")
    expect(outcomes).toEqual([{ type: "failed", txHash: TX, reorgEpoch: 1 }])
  })

  it("an in-flight row the node includes inside the settle window confirms and drops the window", async () => {
    const { chain, deps } = setup()
    await seedRow(TX)
    chain.script(TX, { status: "dropped" })
    let clock = 1_000_000
    const monitor = new ReorgMonitor({ ...deps, now: () => clock })
    await monitor.runPass({ sideEffects: true })

    chain.script(TX, { status: "proposed", blockNumber: 42, blockHash: "0xb42" })
    clock += 5_000
    await monitor.runPass({ sideEffects: true })
    expect((await rowByHash(TX)).status).toBe("success")
    // A later dropped reading is a fresh episode, not the tail of the settled one.
    chain.script(TX, { status: "dropped" })
    clock += 200_000
    await monitor.runPass({ sideEffects: true })
    expect((await rowByHash(TX)).status).toBe("failed")
  })

  it("a demoted row whose receipt reads dropped terminal-fails with the alert", async () => {
    const { chain, outcomes, deps } = setup()
    const monitor = new ReorgMonitor(deps)
    await seedRow(TX, { status: "success", blockNumber: 42, blockHash: "0xb42" })
    chain.script(TX, { status: "pending" })
    await monitor.runPass()

    chain.script(TX, { status: "dropped" })
    await monitor.runPass()

    expect((await rowByHash(TX)).status).toBe("failed")
    // the failure stays inside the demote's episode: same epoch, so its alert id
    // dedupes against any grace-expired alert already minted for this reorg
    expect(outcomes).toEqual([
      { type: "demoted", txHash: TX },
      { type: "failed", txHash: TX, reorgEpoch: 1 },
    ])
  })

  it("a frozen probe skips the pass entirely", async () => {
    const { chain, deps } = setup()
    await seedRow(TX, { status: "success", blockNumber: 42 })
    chain.script(TX, { status: "dropped" })

    const summary = await runPass({ ...deps, isFrozen: async () => true })

    expect(summary).toBeNull()
    expect(chain.calls).toEqual([])
    expect((await rowByHash(TX)).status).toBe("success")
  })

  it("requestPass triggers landing mid-pass coalesce into one trailing re-run", async () => {
    const { deps } = setup()
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    let passes = 0
    const monitor = new ReorgMonitor({
      ...deps,
      transactionStorage: {
        async getTransactions() {
          passes++
          if (passes === 1) await gate
          return []
        },
        demoteByTxHash: () => Promise.reject(new Error("unused")),
        updateByTxHash: () => Promise.reject(new Error("unused")),
        updateTransaction: () => Promise.reject(new Error("unused")),
      },
    })

    monitor.requestPass()
    monitor.requestPass()
    monitor.requestPass()
    expect(passes).toBe(1)

    release()
    await new Promise((r) => setTimeout(r, 0))
    await new Promise((r) => setTimeout(r, 0))
    expect(passes).toBe(2)
  })

  it("runFreezeSweep terminal-fails non-finalized rows and emits exit-required, no receipt fetches", async () => {
    const { chain, outcomes, deps } = setup()
    await seedRow(TX, { status: "success", blockNumber: 42, networkId: "net-A" }) // at risk
    await seedRow(TX2, { status: "pending", networkId: "net-A" }) // at risk
    await seedRow(TX3, { status: "failed", networkId: "net-A" }) // already failed: nothing to exit
    const finTx = "0x" + "44".repeat(32)
    await seedRow(finTx, { status: "success" })
    await TransactionStorage.get().updateTransaction(
      (tx) => tx.txHash === finTx,
      (tx) => {
        tx.tier = "finalized"
      },
    )
    const foreignTx = "0x" + "55".repeat(32)
    await seedRow(foreignTx, { status: "success", networkId: "net-B" })

    const adapter = new InMemoryStorageAdapter()
    const withdrawals = WithdrawalStorage.get(adapter)
    const wTx = ("0x" + "66".repeat(32)) as `0x${string}`
    await withdrawals.create({
      localId: "wdraw_f",
      recipient: "0x" + "11".repeat(20),
      recipientProvenance: "saved-recipient",
      amount: "1",
      tokenSymbol: "DAI",
      phase: "submitting",
      startTime: 1,
      networkId: "net-A",
    } as Parameters<typeof withdrawals.create>[0])
    await withdrawals.markMined("wdraw_f", wTx, 42, "1000")

    const result = await runFreezeSweep({
      transactionStorage: TransactionStorage.get(),
      withdrawalStorage: withdrawals,
      networkId: "net-A",
      onOutcome: (o) => outcomes.push(o),
    })

    expect(chain.calls).toEqual([])
    expect((await rowByHash(TX)).status).toBe("failed")
    expect((await rowByHash(TX)).reorgEpoch).toBe(1)
    expect((await rowByHash(TX2)).status).toBe("failed")
    expect((await rowByHash(finTx)).status).toBe("success")
    expect((await rowByHash(foreignTx)).status).toBe("success")
    const w = withdrawals.get("wdraw_f")
    expect(w?.phase).toBe("failed")
    expect(w?.error).toBe("Generation frozen — withdraw via exit flow")
    expect(result.swept).toBe(3)
    expect(outcomes).toEqual(
      expect.arrayContaining([
        { type: "exit-required", txHash: TX },
        { type: "exit-required", txHash: TX2 },
        { type: "exit-required", txHash: wTx },
      ]),
    )
    expect(outcomes).toHaveLength(3)
  })

  it("withdrawal and SIPA records reconcile through their own demote paths", async () => {
    const { chain, deps } = setup()
    const adapter = new InMemoryStorageAdapter()
    const withdrawals = WithdrawalStorage.get(adapter)
    await withdrawals.create({
      localId: "wdraw_1",
      recipient: "0x" + "11".repeat(20),
      recipientProvenance: "saved-recipient",
      amount: "1",
      tokenSymbol: "DAI",
      phase: "submitting",
      startTime: 1,
    } as Parameters<typeof withdrawals.create>[0])
    await withdrawals.markMined("wdraw_1", TX as `0x${string}`, 42, "1000")

    const sipa = SIPADepositStore.get(adapter)
    await sipa.upsert(
      ("0x" + "22".repeat(20)) as `0x${string}`,
      { phase: "claimed", claimTxHash: TX2 },
      {
        recipientL2Address: "0xl2",
        messageSecret: "0x1",
        recipientHash: "0x2",
        recoveryAddress: "0x3",
        l1ChainId: 1,
        amount: "1",
        tokenSymbol: "DAI",
        startTime: 1,
      },
    )

    chain.script(TX, { status: "dropped" }) // withdrawal burn dropped
    // SIPA claim re-included but reverted: gone from chain effect-wise, same undo as dropped
    chain.script(TX2, {
      status: "proposed",
      blockNumber: 60,
      blockHash: "0xb60",
      executionResult: "reverted",
    })

    const summary = await runPass({
      ...deps,
      withdrawalStorage: withdrawals,
      sipaDepositStore: sipa,
    })

    expect(withdrawals.get("wdraw_1")?.phase).toBe("failed")
    expect(sipa.get(("0x" + "22".repeat(20)) as `0x${string}`)?.phase).toBe("pendingClaim")
    expect(summary.failed).toBe(1) // the burn
    expect(summary.demoted).toBe(1) // SIPA
  })

  it("a mined burn read as dropped fails as a dropped burn", async () => {
    const { chain, outcomes, deps } = setup()
    const withdrawals = await seedMinedBurn()
    chain.script(TX, { status: "dropped" })

    const summary = await runPass({ ...deps, withdrawalStorage: withdrawals })

    expect(withdrawals.get("wdraw_1")).toMatchObject({
      phase: "failed",
      droppedBurn: true,
      reorgEpoch: 1,
    })
    expect(summary).toMatchObject({ failed: 1, demoted: 0 })
    expect(outcomes).toEqual([{ type: "failed", txHash: TX, reorgEpoch: 1 }])
  })

  it("a mined burn whose dispatch was not confirmed is demoted, not failed, when read as dropped", async () => {
    const { chain, outcomes, deps } = setup()
    const withdrawals = await seedMinedBurn({ dispatchUnconfirmed: true })
    chain.script(TX, { status: "dropped" })

    const summary = await runPass({ ...deps, withdrawalStorage: withdrawals })

    const record = withdrawals.get("wdraw_1")
    expect(record).toMatchObject({ phase: "l2_mined", reorgEpoch: 1, dispatchUnconfirmed: true })
    expect(record?.droppedBurn).toBeUndefined()
    expect(summary).toMatchObject({ failed: 0, demoted: 1 })
    expect(outcomes).toEqual([{ type: "demoted", txHash: TX }])
  })

  it("a mined burn whose dispatch was not confirmed fails on a reverted inclusion", async () => {
    const { chain, outcomes, deps } = setup()
    const withdrawals = await seedMinedBurn({ dispatchUnconfirmed: true })
    chain.script(TX, { status: "proposed", blockNumber: 42, executionResult: "reverted" })

    const summary = await runPass({ ...deps, withdrawalStorage: withdrawals })

    expect(withdrawals.get("wdraw_1")).toMatchObject({ phase: "failed", droppedBurn: true })
    expect(summary).toMatchObject({ failed: 1, demoted: 0 })
    expect(outcomes).toEqual([{ type: "failed", txHash: TX, reorgEpoch: 1 }])
  })
})

describe("ReorgMonitor.runPass — live and unconfirmed sends", () => {
  beforeEach(() => resetSingletons())
  afterEach(() => {
    vi.restoreAllMocks()
    provingProgress.clearOperationContext()
  })

  it("leaves a live request payment to its runner, which settles it as unconfirmed", async () => {
    const { adapter, chain, outcomes, deps } = setup()
    let clock = 1_000_000
    const operation = startOperation("send", OP)
    const queueId = await seedSendRow(TX)
    await TransactionStorage.get().updateTransaction(
      (tx) => tx.queueId === queueId,
      (tx) => {
        ;(tx as TokenTransaction).requestId = "req-1"
      },
    )
    chain.script(TX, { status: TxStatus.DROPPED })
    const monitor = new ReorgMonitor({ ...deps, now: () => clock })

    // Far enough apart to fail a pending row whose operation had ended.
    await monitor.runPass()
    clock += 60_000
    await monitor.runPass()

    expect(chain.calls).toEqual([])
    expect(await rowByHash(TX)).toMatchObject({ status: "pending", requestId: "req-1" })

    await markUnconfirmed(queueId, TX)
    operation.seal()
    operation.end()
    clock += 60_000
    await monitor.runPass()

    // After a reload: fresh storage over the same adapter and a fresh monitor.
    resetSingleton(TransactionStorage as unknown as { instance: TransactionStorage | null })
    const reloaded = new ReorgMonitor({
      ...deps,
      transactionStorage: TransactionStorage.get(adapter),
      now: () => clock,
    })
    clock += 60_000
    await reloaded.runPass()

    const row = await rowByHash(TX)
    expect(isSubmittedUnconfirmed(row)).toBe(true)
    expect(row).toMatchObject({ txHash: TX, requestId: "req-1" })
    expect(chain.calls).toEqual([TX, TX])
    expect(outcomes).toEqual([])
  })

  it("a row whose operation ends while the pass awaits a receipt is left for the next pass", async () => {
    const { chain, outcomes, deps } = setup()
    const operation = startOperation("send", OP)
    await seedSendRow(TX)
    await seedRow(TX2, { status: "success", blockNumber: 42, blockHash: "0xb42" })
    chain.script(TX, REVERTED)
    const other = deferred<ReorgTxReceiptLike>()
    chain.script(TX2, other.promise)
    const monitor = new ReorgMonitor(deps)

    const pass = monitor.runPass()
    await vi.waitFor(() => expect(chain.calls).toEqual([TX2]))
    operation.end()
    other.resolve({ status: TxStatus.PROPOSED, blockNumber: 42, blockHash: "0xb42" })
    await pass

    expect((await rowByHash(TX)).status).toBe("pending")
    expect(outcomes).toEqual([])

    await monitor.runPass()
    expect((await rowByHash(TX)).status).toBe("failed")
    expect(outcomes).toEqual([{ type: "failed", txHash: TX, reorgEpoch: 1 }])
  })

  it("does not write a row when an operation under its id opens while its receipt is read", async () => {
    const { chain, outcomes, deps } = setup()
    await seedSendRow(TX)
    const receipt = deferred<ReorgTxReceiptLike>()
    chain.script(TX, receipt.promise)

    const pass = new ReorgMonitor(deps).runPass()
    await vi.waitFor(() => expect(chain.calls).toEqual([TX]))
    const operation = startOperation("send", OP)
    receipt.resolve(REVERTED)
    await pass

    expect((await rowByHash(TX)).status).toBe("pending")
    expect(outcomes).toEqual([])

    operation.end()
    await new ReorgMonitor(deps).runPass()
    expect((await rowByHash(TX)).status).toBe("failed")
  })

  it("promotes an unconfirmed row to SUCCESS on a vouched successful inclusion", async () => {
    const { chain, outcomes, deps } = setup()
    await seedUnconfirmed(TX)
    chain.script(TX, VOUCHED)

    const summary = await runPass(deps)

    const row = await rowByHash(TX)
    expect(row).toMatchObject({
      status: "success",
      detailedStatus: QueueStatus.SUCCESS,
      blockNumber: 50,
      error: SUBMITTED_UNCONFIRMED_ERROR,
    })
    expect(isSubmittedUnconfirmed(row)).toBe(false)
    expect(summary.reConfirmed).toBe(1)
    expect(outcomes).toEqual([{ type: "re-confirmed", txHash: TX, hadAlerted: true }])
  })

  it("holds a receipt-settled send its runner never closed on dropped reads, and marks it once confirmed", async () => {
    const { chain, outcomes, deps } = setup()
    let clock = 1_000_000
    const monitor = new ReorgMonitor({ ...deps, now: () => clock })
    const queueId = await seedSettledSendRow(TX)
    chain.script(TX, { status: TxStatus.DROPPED })

    await monitor.runPass()
    clock += 60_000
    await monitor.runPass()
    expect(await rowByHash(TX)).toMatchObject({ status: "pending", queueId })

    chain.script(TX, VOUCHED)
    await monitor.runPass()
    const row = await rowByHash(TX)
    expect(row).toMatchObject({ status: "success", error: SUBMITTED_UNCONFIRMED_ERROR })
    expect(row.queueId).toBeUndefined()
    expect(outcomes).toEqual([{ type: "re-confirmed", txHash: TX, hadAlerted: false }])
  })

  it("keeps today's rules for a receipt-settled send once its row is closed", async () => {
    const { chain, outcomes, deps } = setup()
    const queueId = await seedSettledSendRow(TX)
    await TransactionStorage.get().updateTransactionCompletion(queueId, QueueStatus.SUCCESS, 1111)
    chain.script(TX, { status: TxStatus.DROPPED })

    await runPass(deps)

    expect((await rowByHash(TX)).status).toBe("failed")
    expect(outcomes).toEqual([{ type: "failed", txHash: TX, reorgEpoch: 1 }])
  })

  it("demotes a promoted unconfirmed row on a dropped read without failing it, then re-confirms it", async () => {
    const { chain, outcomes, deps } = setup()
    const monitor = new ReorgMonitor(deps)
    await seedUnconfirmed(TX)
    chain.script(TX, VOUCHED)
    await monitor.runPass()

    chain.script(TX, { status: TxStatus.DROPPED })
    const summary = await monitor.runPass()
    expect(await rowByHash(TX)).toMatchObject({
      status: "pending",
      reorgEpoch: 1,
      error: SUBMITTED_UNCONFIRMED_ERROR,
    })
    expect(summary).toMatchObject({ demoted: 1, failed: 0 })

    await monitor.runPass()
    expect(await rowByHash(TX)).toMatchObject({ status: "pending", reorgEpoch: 1 })

    chain.script(TX, { ...VOUCHED, blockNumber: 51, blockHash: "0xb51" })
    await monitor.runPass()
    expect(await rowByHash(TX)).toMatchObject({ status: "success", reorgEpoch: 1, blockNumber: 51 })
    expect(outcomes).toEqual([
      { type: "re-confirmed", txHash: TX, hadAlerted: true },
      { type: "demoted", txHash: TX },
      { type: "re-confirmed", txHash: TX, hadAlerted: false, reorgEpoch: 1 },
    ])
  })

  it("never raises the grace alert for a demoted unconfirmed row, even after a restart", async () => {
    const { chain, outcomes, deps } = setup()
    let clock = 1_000
    const clocked = { ...deps, graceWindowMs: 500, now: () => clock }
    const monitor = new ReorgMonitor(clocked)
    await seedUnconfirmed(TX)
    chain.script(TX, VOUCHED)
    await monitor.runPass()
    chain.script(TX, { status: TxStatus.PENDING })
    await monitor.runPass() // demoted; the window closes at 1_500

    clock = 10_000
    await monitor.runPass()
    const restarted = new ReorgMonitor(clocked)
    await restarted.runPass() // a fresh window closing at 10_500
    clock = 20_000
    await restarted.runPass()

    expect(await rowByHash(TX)).toMatchObject({ status: "pending", reorgEpoch: 1 })
    expect(outcomes).toEqual([
      { type: "re-confirmed", txHash: TX, hadAlerted: true },
      { type: "demoted", txHash: TX },
    ])
  })

  it.each([
    ["an unconfirmed row", false],
    ["a promoted unconfirmed row", true],
  ])("rewrites %s that reverted as an ordinary failure", async (_, promoted) => {
    const { chain, outcomes, deps } = setup()
    await seedUnconfirmed(TX)
    if (promoted) {
      chain.script(TX, VOUCHED)
      await runPass(deps)
      outcomes.length = 0
    }
    chain.script(TX, REVERTED)

    const summary = await runPass(deps)

    const row = await rowByHash(TX)
    expect(row).toMatchObject({
      status: "failed",
      detailedStatus: QueueStatus.FAILED,
      error: "This transaction was reverted.",
      reorgEpoch: 1,
    })
    expect(isSubmittedUnconfirmed(row)).toBe(false)
    expect(summary.failed).toBe(1)
    expect(outcomes).toEqual([{ type: "failed", txHash: TX, reorgEpoch: 1 }])

    await runPass(deps)
    expect(outcomes).toHaveLength(1)
  })

  it("rewrites a promoted then demoted unconfirmed row that reverted as an ordinary failure", async () => {
    const { chain, outcomes, deps } = setup()
    const monitor = new ReorgMonitor(deps)
    await seedUnconfirmed(TX)
    chain.script(TX, VOUCHED)
    await monitor.runPass()
    chain.script(TX, { status: TxStatus.DROPPED })
    await monitor.runPass()
    chain.script(TX, REVERTED)

    const summary = await monitor.runPass()

    const row = await rowByHash(TX)
    expect(row).toMatchObject({
      status: "failed",
      error: "This transaction was reverted.",
      reorgEpoch: 1,
    })
    expect(isSubmittedUnconfirmed(row)).toBe(false)
    expect(summary.failed).toBe(1)
    expect(outcomes).toEqual([
      { type: "re-confirmed", txHash: TX, hadAlerted: true },
      { type: "demoted", txHash: TX },
      { type: "failed", txHash: TX, reorgEpoch: 1 },
    ])
  })

  it("keeps today's rules for rows of other or ended operations and for ordinary failures", async () => {
    const { chain, outcomes, deps } = setup()
    startOperation("send", "send_2_1700000000000")
    await seedSendRow(TX)
    await TransactionStorage.get().updateByTxHash(TX, QueueStatus.SUCCESS, 1111)
    await seedRow(TX2, { status: "success", blockNumber: 42 })
    await seedRow(TX3, { status: "failed" })
    await TransactionStorage.get().updateTransaction(
      (tx) => tx.txHash === TX3,
      (tx) => {
        tx.error = "Simulation failed"
      },
    )
    chain.script(TX, { status: TxStatus.DROPPED })
    chain.script(TX2, { status: TxStatus.DROPPED })
    chain.script(TX3, REVERTED)

    const summary = await runPass(deps)

    expect((await rowByHash(TX)).status).toBe("failed")
    expect((await rowByHash(TX2)).status).toBe("failed")
    expect(await rowByHash(TX3)).toMatchObject({ status: "failed", error: "Simulation failed" })
    expect(summary.failed).toBe(2)
    expect(outcomes).toEqual(
      expect.arrayContaining([
        { type: "failed", txHash: TX, reorgEpoch: 1 },
        { type: "failed", txHash: TX2, reorgEpoch: 1 },
      ]),
    )
    expect(outcomes).toHaveLength(2)
  })

  describe("a possibly-sent claim the chain never took", () => {
    const AGED = MAX_TX_LIFETIME_MS + CLOCK_SKEW_MARGIN_MS + 1

    /** One monitor across passes: the dropped evidence lives on the instance. */
    const monitorAt = (deps: ReorgMonitorDeps, clock: () => number) =>
      new ReorgMonitor({ ...deps, now: clock })

    it("frees the link after a second dropped read, and not before", async () => {
      const { chain, deps } = setup()
      const monitor = monitorAt(deps, () => CLOCK_START)
      await seedUnconfirmedClaim(TX, AGED)
      chain.script(TX, { status: "dropped" })

      await monitor.runPass()
      // One answer decides nothing, however old the row is.
      expect(await rowByHash(TX)).toMatchObject({ error: SUBMITTED_UNCONFIRMED_ERROR })

      await monitor.runPass()
      const row = await rowByHash(TX)
      expect(row.status).toBe("failed")
      expect(row.error).toBe(EXPIRED_UNCONFIRMED_ERROR)
      expect(isSubmittedUnconfirmed(row)).toBe(false)
    })

    it("leaves a claim inside the horizon alone", async () => {
      const { chain, deps } = setup()
      const monitor = monitorAt(deps, () => CLOCK_START)
      await seedUnconfirmedClaim(TX, 60_000)
      chain.script(TX, { status: "dropped" })

      await monitor.runPass()
      await monitor.runPass()

      expect(await rowByHash(TX)).toMatchObject({ error: SUBMITTED_UNCONFIRMED_ERROR })
    })

    it("forgets its evidence when the chain answers anything else", async () => {
      const { chain, deps } = setup()
      const monitor = monitorAt(deps, () => CLOCK_START)
      await seedUnconfirmedClaim(TX, AGED)

      chain.script(TX, { status: "dropped" })
      await monitor.runPass()
      chain.script(TX, { status: "pending" })
      await monitor.runPass()
      chain.script(TX, { status: "dropped" })
      await monitor.runPass()

      // That dropped read is a first one again, so nothing is spent on it.
      expect(await rowByHash(TX)).toMatchObject({ error: SUBMITTED_UNCONFIRMED_ERROR })
    })

    it("never expires a send, however old and however dropped", async () => {
      const { chain, deps } = setup()
      const monitor = monitorAt(deps, () => CLOCK_START)
      await seedUnconfirmed(TX)
      await TransactionStorage.get().updateTransaction(
        (tx) => tx.txHash === TX,
        (tx) => {
          tx.timestamp = CLOCK_START - AGED
        },
      )
      chain.script(TX, { status: "dropped" })

      await monitor.runPass()
      await monitor.runPass()
      await monitor.runPass()

      // A repeat send has no nullifier to stop it, so its request must stay closed.
      expect(await rowByHash(TX)).toMatchObject({ error: SUBMITTED_UNCONFIRMED_ERROR })
    })

    it("still promotes an expired claim the chain turns out to have included", async () => {
      const { chain, deps } = setup()
      const monitor = monitorAt(deps, () => CLOCK_START)
      await seedUnconfirmedClaim(TX, AGED)
      chain.script(TX, { status: "dropped" })
      await monitor.runPass()
      await monitor.runPass()
      expect((await rowByHash(TX)).error).toBe(EXPIRED_UNCONFIRMED_ERROR)

      chain.script(TX, VOUCHED)
      await monitor.runPass()

      expect((await rowByHash(TX)).status).toBe("success")
    })
  })
})
