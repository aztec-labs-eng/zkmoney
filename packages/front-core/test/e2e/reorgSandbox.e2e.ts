import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { NO_FROM } from "@aztec/aztec.js/account"
import { NO_WAIT } from "@aztec/aztec.js/contracts"
import { Fr } from "@aztec/aztec.js/fields"
import { setupTest } from "../../../sdk/test/utils/helper.js"
// @ts-expect-error zero-dep .mjs script, no types
import { healNonceGaps, makeRpc, reorgL1 } from "../../../../scripts/reorg-l1.mjs"
import { AccountStorage } from "../../src/core/storages/AccountStorage"
import { TransactionStorage } from "../../src/core/storages/TransactionStorage"
import {
  ConfirmationTracker,
  type ConfirmationOutcome,
} from "../../src/core/services/transactions/ConfirmationTracker"
import { ChainTipWatcher, type ChainTipEvent } from "../../src/core/services/chain/ChainTipWatcher"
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
 *   re-confirm asserted when the sequencer re-includes (the 5.0.1 pin never re-proposes
 *   restored pool txs, so the fallback asserts the held demoted state instead).
 *   no-recover (sender / recipient): deeper rollback, then whichever designed terminal the
 *   chain produces — eviction (dropped → failed, alert), grace-expiry (alert), or
 *   re-inclusion inside grace (quiet re-confirm, no alert) — with that path's invariants.
 *
 * XMTP is deliberately absent: it only delivers the recipient's txHash hint. Rows enter
 * the watch set here exactly as TransferReceiver / hint promotion would insert them.
 */

const L1_RPC = process.env.SANDBOX_L1_RPC_URL ?? "http://localhost:8545"
const L2_RPC = process.env.SANDBOX_URL ?? "http://localhost:8080"

const l1 = makeRpc(L1_RPC)
const l1Tip = async () => Number(await l1("eth_blockNumber"))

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
  let watcher: ChainTipWatcher

  const txHashObjs = new Map<string, unknown>()
  const outcomes: ConfirmationOutcome[] = []
  const watcherEvents: ChainTipEvent[] = []
  let healTimer: ReturnType<typeof setInterval> | null = null

  const receiptNode = {
    getTxReceipt: async (txHash: string): Promise<ReorgTxReceiptLike> => {
      const raw = txHashObjs.get(txHash.toLowerCase())
      if (!raw) throw new Error(`unknown txHash ${txHash}`)
      const receipt = await node.getTxReceipt(raw)
      const exec = (receipt as { executionResult?: string }).executionResult
      return {
        status: receipt.status?.toString?.() ?? String(receipt.status),
        blockNumber: receipt.blockNumber !== undefined ? Number(receipt.blockNumber) : undefined,
        blockHash: receipt.blockHash?.toString?.(),
        executionResult: exec === "success" || exec === "reverted" ? exec : undefined,
      }
    },
  }
  const tipNode = {
    getBlockNumber: async () => Number(await node.getBlockNumber()),
    getBlockHeader: async (n: number) => {
      const block = await node.getBlock(n)
      if (!block) return undefined
      return { number: Number(block.number), hash: block.hash?.toString?.() ?? String(block.hash) }
    },
  }

  const startTracker = (graceWindowMs: number): ConfirmationTracker => {
    ConfirmationTracker.reset()
    const tracker = ConfirmationTracker.get({
      node: receiptNode,
      transactionStorage: storage,
      recheckIntervalMs: 400,
      // Young chains prove almost immediately; keep proven entries on a fast recheck so
      // demotes do not depend on watcher-event timing.
      postProvenRecheckIntervalMs: 2_000,
      graceWindowMs,
    })
    tracker.subscribe((o) => {
      outcomes.push(o)
      console.log("[reorg e2e] outcome", JSON.stringify(o))
    })
    tracker.connectWatcher(watcher)
    tracker.start()
    return tracker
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
        const transient = msg.includes("Reference block") || msg.includes("Existing nullifier")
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
    // The L1 tip from the latest poll that still saw the tx un-checkpointed. The checkpoint's
    // L1 tx is therefore above it, so unwinding back to it is the SMALLEST rollback that
    // removes the checkpoint. Read the tip before the receipt so a checkpoint landing between
    // the two reads can only make this too low (still a valid unwind), never too high.
    let tipBeforeCheckpoint = await l1Tip()
    // "proposed" is only the gossiped L2 block; the tx is not on L1 until its block is
    // CHECKPOINTED. Rolling back earlier cannot touch it, so wait for the checkpoint — keeping
    // the builder fed, since a chain left idle mid-reconcile can sit on a pending tx for minutes.
    await waitForWithActivity(
      `${label} checkpointed on L1`,
      async () => {
        const tip = await l1Tip()
        const r = await receiptNode.getTxReceipt(hash)
        if (r.status === "checkpointed" || r.status === "proven" || r.status === "finalized") {
          return true
        }
        tipBeforeCheckpoint = tip
        return false
      },
      420_000,
    )
    const receipt = await receiptNode.getTxReceipt(hash)
    return { hash, blockNumber: receipt.blockNumber!, tipBeforeCheckpoint }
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
    setActiveNetworkId(String(info.l1ContractAddresses.rollupAddress))

    const adapter = new InMemoryStorageAdapter()
    AccountStorage.get(adapter)
    storage = TransactionStorage.get(adapter)
    ChainTipWatcher.reset()
    watcher = ChainTipWatcher.get({ node: tipNode, pollIntervalMs: 400 })
    watcher.subscribe((e) => watcherEvents.push(e))
    watcher.start()

    // A rollback rewinds the sequencer publisher's L1 account nonce while its cached nonce
    // manager keeps counting; the next checkpoint parks behind the gap and the rollup
    // freezes. Heal continuously so post-reorg re-inclusion can actually happen.
    healTimer = setInterval(() => void healNonceGaps(L1_RPC).catch(() => {}), 3_000)
  })

  afterAll(async () => {
    if (healTimer) clearInterval(healTimer)
    ConfirmationTracker.reset()
    ChainTipWatcher.reset()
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
   * Send one tx, seed its row, track it, wait for the tracker to stamp the block anchor,
   * then roll L1 back past the tx's checkpoint. One tx per cycle, reorged right after
   * checkpointing: the prover-delayed sandbox keeps recent blocks unproven and unwindable.
   * No mining hold — the automine sequencer re-includes restored txs at the same height
   * within milliseconds, and the hash-aware anchor compare is what detects it.
   */
  const includeAndReorg = async (
    kind: "send" | "receive",
    graceWindowMs: number,
    opts: { extraDepth?: number } = {},
  ) => {
    outcomes.length = 0
    const tracker = startTracker(graceWindowMs)
    const tx = await sendRealTx(`${kind} tx`)
    await seedRow(kind, tx.hash, tx.blockNumber)
    tracker.track(tx.hash, { blockNumber: tx.blockNumber })
    await waitFor(
      "block anchor stamped on the row",
      async () => (await rowFor(tx.hash)).blockHash !== undefined,
      30_000,
    )
    const anchorHash = (await rowFor(tx.hash)).blockHash

    // Unwind back to just under the checkpoint: the minimum that removes the tx from L1, so
    // it regresses to pending in the pool and can be re-included. `extraDepth` is what
    // deliberately overshoots the tx's proof anchor for the no-recover legs, making the pool
    // evict it instead (dropped -> terminal failed). Anchoring depth to the checkpoint rather
    // than to a pre-send tip keeps the two legs distinct no matter how many L1 blocks the
    // checkpoint took to land — that span is wall-clock-dependent, and on a slow/cold chain it
    // is deep enough to evict on its own, collapsing the recover leg into the failure path.
    const depth = (await l1Tip()) - tx.tipBeforeCheckpoint + (opts.extraDepth ?? 0)
    expect(depth).toBeGreaterThan(0)
    await reorgL1(L1_RPC, depth)
    return { tracker, tx, anchorHash }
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

  const assertRecovers = async (kind: "send" | "receive") => {
    // Grace outlasts the observation window (detection + re-confirm) so the no-alert invariant
    // holds in both branches — otherwise it expires mid-observation and mints the very alert
    // this leg asserts never happens.
    const { tracker, tx, anchorHash } = await includeAndReorg(kind, REORG_DETECT_MS + 360_000)

    const preReorg = await receiptNode.getTxReceipt(tx.hash)
    if (
      outcomesFor(tx.hash).some((o) => o.type === "finalized") ||
      preReorg.status === "finalized"
    ) {
      // The self-proving sandbox finalized the tx before the rollback landed and will now
      // unwind a "finalized" block — impossible on a real network. The wallet stops
      // watching at FINALIZED by design, so the honest assertion is the held terminal row.
      expect((await rowFor(tx.hash)).status).toBe(TRANSACTION_STATUS.SUCCESS)
      console.log(
        `[reorg e2e] ${kind} tx ${tx.hash}: finalized before the rollback — watch closed by design`,
      )
      tracker.stop()
      return
    }
    await waitForWithActivity(
      "demote outcome",
      () => outcomesFor(tx.hash).some((o) => o.type === "demoted"),
      REORG_DETECT_MS,
    )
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
      // Sandbox 5.0.1 never re-proposes reorg-restored pool txs (fresh txs flow; restored
      // ones are never selected by the block builder — likely an upstream gap given
      // txPoolDeleteTxsAfterReorg=false exists to keep them). The wallet's job is to hold
      // the honest demoted state: in-progress, epoch-fenced, no false heal, no premature
      // alert. Quiet re-confirm mechanics are covered by the ConfirmationTracker unit suite.
      // False-green guard: this branch is only valid while the chain really has NOT
      // re-included the tx — an included receipt here means the tracker failed to
      // re-confirm, a wallet regression rather than the platform gap.
      const receipt = await receiptNode.getTxReceipt(tx.hash)
      expect(INCLUDED_TIERS.has(receipt.status) || receipt.status === "finalized").toBe(false)
      expect(row.status).toBe(TRANSACTION_STATUS.PENDING)
      console.log(
        `[reorg e2e] ${kind} tx ${tx.hash}: sandbox never re-included — row held demoted (pending)`,
      )
    }
    tracker.stop()
  }

  /**
   * "Does not recover" — the deeper rollback also prunes the block the tx's proof anchored
   * on, so the pool evicts the restored tx (dropped → terminal failed) or, if it survives
   * as pending without re-inclusion, grace expires. Both are designed alert paths minting
   * the same reorg:failed notification.
   */
  const assertAlertsAsFailed = async (kind: "send" | "receive") => {
    const { tracker, tx } = await includeAndReorg(kind, 4_000, { extraDepth: 3 })
    // The chain decides which designed terminal follows the demote: eviction (dropped →
    // terminal failed, alert), grace-expiry (still pending at deadline, alert), or
    // re-inclusion inside grace (quiet re-confirm, no alert — the debounce working).
    await waitForWithActivity(
      "a designed terminal outcome",
      () =>
        outcomesFor(tx.hash).some(
          (o) => o.type === "grace-expired" || o.type === "failed" || o.type === "re-confirmed",
        ),
      REORG_DETECT_MS,
    )
    const terminal = outcomesFor(tx.hash).find(
      (o) => o.type === "grace-expired" || o.type === "failed" || o.type === "re-confirmed",
    )!
    expect((await rowFor(tx.hash)).reorgEpoch).toBeGreaterThanOrEqual(1)

    if (terminal.type === "re-confirmed") {
      expect(terminal).toMatchObject({ hadAlerted: false })
      // quiet recovery inside grace: nothing may map to a user-facing notification
      expect(outcomesFor(tx.hash).map(notificationIdFor).filter(Boolean)).toEqual([])
      console.log(
        `[reorg e2e] ${kind} tx ${tx.hash}: re-included inside grace — quiet recovery, no alert`,
      )
      tracker.stop()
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
    tracker.stop()
  }

  it("sender payment reorged: demotes with epoch fence, no premature alert, quiet re-confirm when re-included", async () => {
    await assertRecovers("send")
    expect(watcherEvents.length).toBeGreaterThan(0)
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
