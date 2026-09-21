import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest"
import { NO_FROM } from "@aztec/aztec.js/account"
import { NO_WAIT } from "@aztec/aztec.js/contracts"
import { EthCheatCodes } from "@aztec/ethereum/test"
import { Fr } from "@aztec/aztec.js/fields"
import { DateProvider } from "@aztec/foundation/timer"
import { setupTest } from "../../../sdk/test/utils/helper.js"
// @ts-expect-error zero-dep .mjs script, no types
import { healNonceGaps, makeRpc, reorgL1 } from "../../../../scripts/reorg-l1.mjs"
import { AccountStorage } from "../../src/core/storages/AccountStorage"
import { TransactionStorage } from "../../src/core/storages/TransactionStorage"
import {
  ReorgMonitor,
  type ConfirmationOutcome,
} from "../../src/core/services/coordination/ReorgMonitor"
import { INCLUDED_TIERS, type ReorgTxReceiptLike } from "../../src/core/services/chain/receiptTypes"
import { setActiveNetworkId } from "../../src/core/activeNetworkId"
import { TRANSACTION_STATUS } from "../../src/core/services/transactions/constants"
import type { TokenInTxService } from "../../src/types/tokens"
import { InMemoryStorageAdapter } from "../__test-helpers__/InMemoryStorageAdapter"

/**
 * Real-reorg e2e: real sandbox node, real anvil rollbacks, real front-core stores.
 * Needs `PROVER_TEST_DELAY_MS=120000 aztec start --local-network` — the prover delay keeps
 * recent blocks unproven so rollbacks can unwind them. Four scenarios, one tx each:
 *   recover (sender / recipient): rollback → demote outcome, no premature alert; quiet
 *   re-confirm asserted when the sequencer re-includes (if it never does, the fallback
 *   asserts the held demoted state instead).
 *   no-recover (sender / recipient): deeper rollback, then whichever designed terminal the
 *   chain produces — eviction (dropped → failed, alert), grace-expiry (alert), or
 *   re-inclusion inside grace (quiet re-confirm, no alert) — with that path's invariants.
 *
 * XMTP is deliberately absent: it only delivers the recipient's txHash hint. Rows enter
 * the watch set here exactly as the transfer scanner would insert them.
 */

const L1_RPC = process.env.SANDBOX_L1_RPC_URL ?? "http://localhost:8545"
const L2_RPC = process.env.SANDBOX_URL ?? "http://localhost:8080"

const l1 = makeRpc(L1_RPC)
const l1Tip = async () => Number(await l1("eth_blockNumber"))
const l1CheatCodes = new EthCheatCodes([L1_RPC], new DateProvider())
const CHECKPOINT_PROPOSED_TOPIC =
  "0x6ff492bf2b4ca1b93a175167d14b3e46085b935cab3f39ca94013000799b93a0"

const uint256Topic = (value: number) => `0x${BigInt(value).toString(16).padStart(64, "0")}`

const waitUntil = async (pred: () => Promise<boolean> | boolean, timeoutMs: number) => {
  const start = Date.now()
  while (!(await pred())) {
    if (Date.now() - start > timeoutMs) return false
    await new Promise((r) => setTimeout(r, 250))
  }
  return true
}

const waitFor = async (
  label: string,
  pred: () => Promise<boolean> | boolean,
  timeoutMs = 60_000,
) => {
  if (!(await waitUntil(pred, timeoutMs))) throw new Error(`timeout waiting for: ${label}`)
}

/**
 * Ceiling for the node to notice an L1 unwind once the chain is being kept busy. Detection is
 * activity-gated, not time-gated: the node syncs L1 (and so prunes) only when it builds a block,
 * and it only builds on new tx activity. Waiting passively deadlocks — a CI run sat idle for 4
 * minutes with five log lines, then pruned 4s after the next tx arrived. Anything waiting on a
 * post-reorg observation must therefore drive activity itself; see `waitUntilWithActivity`.
 * The wallet is never the slow part — it emitted its outcome 80ms after the prune.
 */
const REORG_DETECT_MS = 240_000

/** How often to poke the chain while waiting for it to notice something. */
const NUDGE_INTERVAL_MS = 15_000

/** What ReorgNotificationProducer would mint for an outcome (its unit suite pins the real mapping). */
const notificationIdFor = (o: ConfirmationOutcome): string | null => {
  switch (o.type) {
    case "failed":
    case "grace-expired":
      return `reorg:failed:${o.txHash}:${o.reorgEpoch ?? 0}`
    case "re-confirmed":
      return o.hadAlerted ? `reorg:reconfirmed:${o.txHash}:${o.reorgEpoch ?? 0}` : null
    case "exit-required":
      return `reorg:exit:${o.txHash}`
    default:
      return null
  }
}

describe("reorg e2e (sandbox)", () => {
  let node: any
  let wallet: any
  let adminAddress: any
  let sendOptions: any
  let storage: TransactionStorage
  let rollupAddress: string

  const txHashObjs = new Map<string, unknown>()
  const outcomes: ConfirmationOutcome[] = []
  const activeMonitors = new Set<ReorgMonitor>()
  let healTimer: ReturnType<typeof setInterval> | null = null
  let nonceHealingPaused = false

  const receiptNode = {
    getTxReceipt: async (txHash: string): Promise<ReorgTxReceiptLike> => {
      const raw = txHashObjs.get(txHash.toLowerCase())
      if (!raw) throw new Error(`unknown txHash ${txHash}`)
      const receipt = await node.getTxReceipt(raw)
      return {
        status: receipt.status,
        blockNumber: receipt.blockNumber !== undefined ? Number(receipt.blockNumber) : undefined,
        blockHash: receipt.blockHash?.toString(),
        executionResult: receipt.executionResult,
      }
    },
  }
  const startMonitor = (graceWindowMs: number): ReorgMonitor => {
    const monitor = new ReorgMonitor({
      node: receiptNode,
      transactionStorage: storage,
      pollIntervalMs: 400,
      graceWindowMs,
    })
    monitor.subscribe((o) => {
      outcomes.push(o)
      console.log("[reorg e2e] outcome", JSON.stringify(o))
    })
    monitor.start()
    activeMonitors.add(monitor)
    return monitor
  }

  const tokenInTx = (amount: number): TokenInTxService => ({
    address: "0xreorg-test-token",
    name: "Reorg Test",
    symbol: "RRG",
    decimals: 18,
    logo: "",
    amount,
    price: 0,
  })

  /**
   * Submit a fresh Schnorr account deploy — the lightest tx the sandbox admits (the
   * standard Token deploy trips the DA gas cap). A rollback can leave the PXE anchored on
   * a pruned block; it re-anchors on its next sync, so retry the simulation a few times.
   */
  const sendAccountDeploy = async (): Promise<any> => {
    const manager = await wallet.createSchnorrAccount(Fr.random(), Fr.random())
    const instance = await manager.getInstance()
    const deployMethod = await manager.getDeployMethod()
    const deployOpts = {
      from: NO_FROM,
      universalDeploy: true,
      contractAddressSalt: instance.salt,
      fee: sendOptions.fee,
      wait: NO_WAIT,
    }
    for (let attempt = 1; ; attempt++) {
      try {
        return await deployMethod.send(deployOpts)
      } catch (err) {
        const msg = String((err as { message?: string })?.message ?? err)
        // "Block hash … not found when resolving query" is the node refusing a query anchored on
        // a block the rollback pruned — the PXE re-anchors on its next sync.
        const transient =
          msg.includes("Reference block") ||
          msg.includes("Existing nullifier") ||
          (msg.includes("Block hash") && msg.includes("not found"))
        if (attempt >= 4 || !transient) throw err
        await new Promise((r) => setTimeout(r, 4_000))
      }
    }
  }

  /** One real included L2 tx; the reorg layer only ever sees the receipt, and the row
   * content is seeded independently. */
  const sendRealTx = async (label: string) => {
    const sent = await sendAccountDeploy()
    const hash = sent.txHash.toString().toLowerCase()
    txHashObjs.set(hash, sent.txHash)
    // "proposed" is only the gossiped L2 block; the tx is not on L1 until its block is
    // CHECKPOINTED. Rolling back earlier cannot touch it, so wait for the checkpoint — keeping
    // the builder fed, since a chain left idle mid-reconcile can sit on a pending tx for minutes.
    await waitForWithActivity(
      `${label} checkpointed on L1`,
      async () => {
        const r = await receiptNode.getTxReceipt(hash)
        if (r.status === "checkpointed" || r.status === "proven" || r.status === "finalized") {
          return true
        }
        return false
      },
      420_000,
    )
    const receipt = await receiptNode.getTxReceipt(hash)
    const checkpointNumber = receipt.blockNumber!
    const logs = (await l1("eth_getLogs", [
      {
        address: rollupAddress,
        fromBlock: "0x0",
        toBlock: "latest",
        topics: [CHECKPOINT_PROPOSED_TOPIC, uint256Topic(checkpointNumber)],
      },
    ])) as Array<{ blockNumber?: string }>
    const checkpointL1Blocks = logs
      .map((log) => (log.blockNumber ? Number(log.blockNumber) : Number.NaN))
      .filter(Number.isFinite)
    if (checkpointL1Blocks.length !== 1) {
      throw new Error(
        `expected one canonical L1 checkpoint log for checkpoint ${checkpointNumber}, got ${checkpointL1Blocks.length}`,
      )
    }
    return { hash, blockNumber: checkpointNumber, checkpointL1Block: checkpointL1Blocks[0] }
  }

  const rowFor = async (hash: string) => {
    const rows = await storage.getTransactions()
    const row = rows.find((tx) => (tx.txHash ?? "").toLowerCase() === hash)
    if (!row) throw new Error(`no row for ${hash}`)
    return row
  }

  const outcomesFor = (hash: string) => outcomes.filter((o) => o.txHash.toLowerCase() === hash)

  beforeAll(async () => {
    const health = await fetch(L2_RPC, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "node_getNodeInfo", params: [], id: 1 }),
    }).catch(() => null)
    if (!health?.ok) {
      throw new Error(
        `sandbox not reachable at ${L2_RPC} — run \`aztec start --local-network\` first`,
      )
    }

    // The sdk test wallet persists PXE state in ./pxe-<rollupAddress>, and a restarted
    // sandbox reuses the same rollup address — stale state from a previous chain then
    // poisons sends ("Existing nullifier"). Always start from a clean client view.
    const fs = await import("node:fs")
    for (const entry of fs.readdirSync(".")) {
      if (entry.startsWith("pxe-0x")) fs.rmSync(entry, { recursive: true, force: true })
    }

    const setup = await setupTest()
    node = setup.node
    wallet = setup.wallet
    adminAddress = setup.accounts[0].getAddress()
    sendOptions = await wallet.getDefaultSendOptions(adminAddress)

    const info = await node.getNodeInfo()
    rollupAddress = String(info.l1ContractAddresses.rollupAddress)
    setActiveNetworkId(rollupAddress)

    const adapter = new InMemoryStorageAdapter()
    AccountStorage.get(adapter)
    storage = TransactionStorage.get(adapter)

    // A rollback rewinds the sequencer publisher's L1 account nonce while its cached nonce
    // manager keeps counting; the next checkpoint parks behind the gap and the rollup
    // freezes. Heal continuously so post-reorg re-inclusion can actually happen.
    healTimer = setInterval(() => {
      if (!nonceHealingPaused) void healNonceGaps(L1_RPC).catch(() => {})
    }, 3_000)
  })

  afterEach(() => {
    for (const monitor of activeMonitors) monitor.stop()
    activeMonitors.clear()
  })

  afterAll(async () => {
    if (healTimer) clearInterval(healTimer)
  })

  const seedRow = async (kind: "send" | "receive", hash: string, blockNumber: number) => {
    if (kind === "send") {
      await storage.addTokenTransaction(
        "send",
        tokenInTx(25),
        TRANSACTION_STATUS.SUCCESS,
        hash,
        "0xrecipient",
      )
    } else {
      await storage.addIncomingTokenTransaction({
        txHash: hash,
        from: "reorg-sender",
        senderL2Address: adminAddress.toString(),
        to: adminAddress.toString(),
        token: tokenInTx(25),
        timestamp: Date.now(),
        blockNumber,
      })
    }
  }

  /**
   * Send one tx, seed its row, wait for the monitor to stamp the block anchor,
   * then roll L1 back past the tx's checkpoint. One tx per cycle, reorged right after
   * checkpointing: the prover-delayed sandbox keeps recent blocks unproven and unwindable.
   * Mining stays paused until the wallet observes the unwind. Otherwise anvil can re-mine the
   * rolled-back checkpoint before the node sees the replacement chain, producing no reorg at all.
   */
  const includeAndReorg = async (
    kind: "send" | "receive",
    graceWindowMs: number,
    opts: { extraDepth?: number } = {},
  ) => {
    outcomes.length = 0
    const monitor = startMonitor(graceWindowMs)
    const tx = await sendRealTx(`${kind} tx`)
    await seedRow(kind, tx.hash, tx.blockNumber)
    await waitFor(
      "block anchor stamped on the row",
      async () => (await rowFor(tx.hash)).blockHash !== undefined,
      30_000,
    )
    const anchorHash = (await rowFor(tx.hash)).blockHash

    // Unwind back to just under the exact L1 block carrying the checkpoint: the minimum that
    // removes the tx from L1, so it regresses to pending in the pool and can be re-included.
    // Polling an L1 tip beside the L2 receipt is racy: the receipt can lag the checkpoint by a
    // block, making a computed rollback one block too shallow. `extraDepth` is the deliberate
    // overshoot for no-recover legs, where the pool should evict the tx.
    const currentL1Tip = await l1Tip()
    const depth = currentL1Tip - tx.checkpointL1Block + 1 + (opts.extraDepth ?? 0)
    expect(depth).toBeGreaterThan(0)
    console.log(
      `[reorg e2e] ${kind} tx ${tx.hash}: L1 tip ${currentL1Tip}, checkpoint block ${tx.checkpointL1Block}, rollback depth ${depth}`,
    )
    nonceHealingPaused = true
    try {
      const { tip, newTip, resume } = await reorgL1(L1_RPC, depth, { holdMining: true })
      try {
        // A lowered-but-static L1 tip is not enough: the archiver can wait forever for the
        // missing heights it had already synced. Replace the entire removed range with empty
        // blocks while publisher txs remain unmineable, so it can compare the old and new chain
        // through the former tip without the checkpoint being immediately rebuilt.
        await l1CheatCodes.mineEmptyBlock(tip - newTip)
        await waitForWithActivity(
          "wallet observed the L1 rollback while mining was held",
          async () =>
            outcomesFor(tx.hash).some(
              (outcome) => outcome.type === "demoted" || outcome.type === "failed",
            ) || (await finalizedDespiteRollback(tx.hash)),
          REORG_DETECT_MS,
        )
      } finally {
        await resume()
      }
    } finally {
      nonceHealingPaused = false
      await healNonceGaps(L1_RPC)
    }
    return { monitor, tx, anchorHash }
  }

  /** The sandbox only builds blocks on activity; a fresh tx makes the block builder sweep
   * the reorg-restored tx back in with it. */
  const nudgeBlockBuild = async () => {
    await sendAccountDeploy()
  }

  /**
   * Wait for `pred`, poking the chain as we go. Every post-reorg observation needs this: the node
   * only syncs L1 — and so only prunes, regresses receipts, and re-includes restored txs — while
   * it is building blocks, and it only builds on new tx activity. A passive poll waits forever for
   * a state change that its own idleness is preventing. Nudge failures are ignored; a nudge is
   * just noise to make the builder run, and post-reorg sends legitimately bounce.
   */
  const waitUntilWithActivity = async (
    pred: () => Promise<boolean> | boolean,
    timeoutMs: number,
  ): Promise<boolean> => {
    const start = Date.now()
    let lastNudge = 0
    while (!(await pred())) {
      if (Date.now() - start > timeoutMs) return false
      if (Date.now() - lastNudge >= NUDGE_INTERVAL_MS) {
        lastNudge = Date.now()
        await sendAccountDeploy().catch(() => {})
      }
      await new Promise((r) => setTimeout(r, 250))
    }
    return true
  }

  const waitForWithActivity = async (
    label: string,
    pred: () => Promise<boolean> | boolean,
    timeoutMs: number,
  ) => {
    if (!(await waitUntilWithActivity(pred, timeoutMs))) {
      throw new Error(`timeout waiting for: ${label}`)
    }
  }

  /**
   * The self-proving sandbox can finalize the tx despite PROVER_TEST_DELAY_MS — before the
   * rollback lands, or mid-wait on a slow runner whose send→rollback span outlives the prover
   * delay. A finalized block cannot unwind (impossible on a real network), so no demote or
   * later terminal ever fires; the wallet stops watching at FINALIZED by design, and the honest
   * assertion is the held terminal row. The receipt is polled directly because the monitor's
   * proven slow lane can lag the chain by minutes.
   */
  const finalizedDespiteRollback = async (hash: string) =>
    outcomesFor(hash).some((o) => o.type === "finalized") ||
    (await receiptNode.getTxReceipt(hash)).status === "finalized"

  const closeAsFinalized = async (kind: string, hash: string, monitor: { stop(): void }) => {
    expect((await rowFor(hash)).status).toBe(TRANSACTION_STATUS.SUCCESS)
    console.log(
      `[reorg e2e] ${kind} tx ${hash}: finalized despite the rollback — watch closed by design`,
    )
    monitor.stop()
  }

  const assertRecovers = async (kind: "send" | "receive") => {
    // Grace outlasts the observation window (detection + re-confirm) so the no-alert invariant
    // holds in both branches — otherwise it expires mid-observation and mints the very alert
    // this leg asserts never happens.
    const { monitor, tx, anchorHash } = await includeAndReorg(kind, REORG_DETECT_MS + 360_000)

    if (await finalizedDespiteRollback(tx.hash)) return closeAsFinalized(kind, tx.hash, monitor)
    await waitForWithActivity(
      "demote or finalized outcome",
      async () =>
        outcomesFor(tx.hash).some((o) => o.type === "demoted") ||
        (await finalizedDespiteRollback(tx.hash)),
      REORG_DETECT_MS,
    )
    if (!outcomesFor(tx.hash).some((o) => o.type === "demoted")) {
      return closeAsFinalized(kind, tx.hash, monitor)
    }
    // Give the sequencer every chance to re-include: re-gossip the original tx and supply
    // fresh activity (the sandbox only builds blocks on activity). Best-effort — the automine
    // sequencer usually re-includes the restored tx at the same height within ms (see
    // includeAndReorg), so by now its nullifier is often already on-chain and re-gossip throws
    // "Existing nullifier". That IS the recovery the re-confirm wait below asserts, so tolerate
    // it; any other send error is unexpected and still surfaces.
    const pooled = await node.getTxByHash(txHashObjs.get(tx.hash))
    if (pooled) {
      try {
        await node.sendTx(pooled)
      } catch (err) {
        const msg = String((err as { message?: string })?.message ?? err)
        if (!msg.includes("Existing nullifier")) throw err
      }
    }
    await nudgeBlockBuild()

    // Re-inclusion is a block build too, so this wait has to keep the builder fed as well.
    const reconfirmed = await waitUntilWithActivity(
      () => outcomesFor(tx.hash).some((o) => o.type === "re-confirmed"),
      180_000,
    )

    const row = await rowFor(tx.hash)
    expect(row.reorgEpoch).toBeGreaterThanOrEqual(1)
    // A reorged-but-not-failed payment never surfaces an alert inside the grace window.
    expect(outcomesFor(tx.hash).map(notificationIdFor).filter(Boolean)).toEqual([])

    if (reconfirmed) {
      expect(row.status).toBe(TRANSACTION_STATUS.SUCCESS)
      expect(row.blockHash).toBeDefined()
      expect(row.blockHash).not.toBe(anchorHash) // re-included on the new chain
      expect(outcomesFor(tx.hash).find((o) => o.type === "re-confirmed")).toMatchObject({
        type: "re-confirmed",
        hadAlerted: false,
      })
    } else {
      // The sandbox never re-included the restored tx. The wallet's job is to hold
      // the honest demoted state: in-progress, epoch-fenced, no false heal, no premature
      // alert. Quiet re-confirm mechanics are covered by the ReorgMonitor unit suite.
      // False-green guard: this branch is only valid while the chain really has NOT
      // re-included the tx — an included receipt here means the monitor failed to
      // re-confirm, a wallet regression rather than the platform gap.
      const receipt = await receiptNode.getTxReceipt(tx.hash)
      expect(INCLUDED_TIERS.has(receipt.status) || receipt.status === "finalized").toBe(false)
      expect(row.status).toBe(TRANSACTION_STATUS.PENDING)
      console.log(
        `[reorg e2e] ${kind} tx ${tx.hash}: sandbox never re-included — row held demoted (pending)`,
      )
    }
    monitor.stop()
  }

  /**
   * "Does not recover" — the deeper rollback also prunes the block the tx's proof anchored
   * on, so the pool evicts the restored tx (dropped → terminal failed) or, if it survives
   * as pending without re-inclusion, grace expires. Both are designed alert paths minting
   * the same reorg:failed notification.
   */
  const assertAlertsAsFailed = async (kind: "send" | "receive") => {
    const { monitor, tx } = await includeAndReorg(kind, 4_000, { extraDepth: 3 })
    if (await finalizedDespiteRollback(tx.hash)) return closeAsFinalized(kind, tx.hash, monitor)
    // The chain decides which designed terminal follows the demote: eviction (dropped →
    // terminal failed, alert), grace-expiry (still pending at deadline, alert), or
    // re-inclusion inside grace (quiet re-confirm, no alert — the debounce working).
    await waitForWithActivity(
      "a designed terminal or finalized outcome",
      async () =>
        outcomesFor(tx.hash).some(
          (o) => o.type === "grace-expired" || o.type === "failed" || o.type === "re-confirmed",
        ) || (await finalizedDespiteRollback(tx.hash)),
      REORG_DETECT_MS,
    )
    const terminal = outcomesFor(tx.hash).find(
      (o) => o.type === "grace-expired" || o.type === "failed" || o.type === "re-confirmed",
    )
    if (!terminal) return closeAsFinalized(kind, tx.hash, monitor)
    expect((await rowFor(tx.hash)).reorgEpoch).toBeGreaterThanOrEqual(1)

    if (terminal.type === "re-confirmed") {
      expect(terminal).toMatchObject({ hadAlerted: false })
      // quiet recovery inside grace: nothing may map to a user-facing notification
      expect(outcomesFor(tx.hash).map(notificationIdFor).filter(Boolean)).toEqual([])
      console.log(
        `[reorg e2e] ${kind} tx ${tx.hash}: re-included inside grace — quiet recovery, no alert`,
      )
      monitor.stop()
      return
    }

    const alertEpoch = (terminal as { reorgEpoch?: number }).reorgEpoch ?? 0
    expect(alertEpoch).toBeGreaterThanOrEqual(1)
    expect(notificationIdFor(terminal)).toBe(`reorg:failed:${tx.hash}:${alertEpoch}`)
    if (terminal.type === "grace-expired") {
      expect((await rowFor(tx.hash)).status).toBe(TRANSACTION_STATUS.PENDING)
    } else {
      expect((await rowFor(tx.hash)).status).toBe(TRANSACTION_STATUS.FAILED)
    }

    // Late re-inclusion: the alerted row corrects itself. An evicted tx can never
    // re-include (terminal failed); a merely-pending one may sit unrecovered — either way
    // the row must not silently flip healthy without the corrective outcome.
    const corrected = await waitUntilWithActivity(
      async () => (await rowFor(tx.hash)).status === TRANSACTION_STATUS.SUCCESS,
      60_000,
    )
    if (corrected) {
      const reconfirm = outcomesFor(tx.hash).find((o) => o.type === "re-confirmed")!
      expect(reconfirm).toMatchObject({ type: "re-confirmed", hadAlerted: true })
      const reconfirmEpoch = (reconfirm as { reorgEpoch?: number }).reorgEpoch ?? 0
      expect(notificationIdFor(reconfirm)).toBe(`reorg:reconfirmed:${tx.hash}:${reconfirmEpoch}`)
    } else {
      const status = (await rowFor(tx.hash)).status
      expect(status).not.toBe(TRANSACTION_STATUS.SUCCESS)
      console.log(`[reorg e2e] ${kind} tx ${tx.hash} stayed unrecovered (${status})`)
    }
    monitor.stop()
  }

  it("sender payment reorged: demotes with epoch fence, no premature alert, quiet re-confirm when re-included", async () => {
    await assertRecovers("send")
  })

  it("received payment reorged: incoming row demotes the same way, no premature alert", async () => {
    await assertRecovers("receive")
  })

  it("sender payment that does not recover: reorg:failed alert, corrective notice if it re-includes late", async () => {
    await assertAlertsAsFailed("send")
  })

  it("received payment that does not recover: same alert path as the sender side", async () => {
    await assertAlertsAsFailed("receive")
  })
})
