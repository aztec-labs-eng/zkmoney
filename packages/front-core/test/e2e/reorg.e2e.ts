import { afterEach, beforeAll, describe, expect, it } from "vitest"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { NO_WAIT } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { TxHash } from "@aztec-labs/stdlib/tx"
import { setupTest } from "../../../sdk/test/utils/helper.js"
import { lightWorld } from "../../../sdk/test/lightnode/snapshots.js"
import type { World } from "../../../sdk/test/lightnode/world.js"
import { createTransfers, REORGED } from "../../src/engine/transfers/transfers"
import type { Transfers } from "../../src/engine/transfers/transfers"
import { openDatabase } from "../../src/engine/store/database"
import { memoryBackend } from "../../src/engine/store/memoryBackend"
import { scannedRow } from "../../src/engine/transfers/transferEvents"
import { REORG_GRACE_MS, reorgPass } from "../../src/engine/runtime/reorgPass"
import { reorgEvents } from "../../src/engine/notifications/notificationFeed"
import type { NotificationEvent } from "../../src/engine/notifications/notifications"
import { loadRecords } from "../../src/engine/store/persistentStore"
import type { ReorgTxReceiptLike } from "../../src/core/services/chain/receiptTypes"
import type { TokenInTxService } from "../../src/types/tokens"
import { PausableSerialTask } from "./PausableSerialTask"

/**
 * Reorg e2e: a real tx on the light node, rolled back as a node rolls back when L1 drops its
 * checkpoint, and the wallet's real front-core stores and reorg pass watching it, with the bell's
 * reorg Selector reading the rows. The light node's `unwindTo` prunes its stores and world state
 * with Aztec's own code and sets the rollup's tips on L1 back, so its receipts regress as a real
 * node's do; its sequencer pause holds the tx's re-inclusion. Four scenarios, one tx each:
 *   recover-before-grace (sender / recipient): rollback, demote, quiet re-confirm.
 *   recover-after-grace (sender / recipient): rollback, demote, let a pass read the held row past
 *   its grace window, then resume and require the corrective re-confirmation.
 *
 * XMTP is deliberately absent: it only delivers the recipient's txHash hint. Rows enter
 * the watch set here exactly as the transfer scanner would insert them.
 */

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
  timeoutMs = 30_000,
) => {
  if (!(await waitUntil(pred, timeoutMs))) throw new Error(`timeout waiting for: ${label}`)
}

type Setup = Awaited<ReturnType<typeof setupTest>>

describe("reorg e2e (light node)", () => {
  let node: Setup["node"]
  let wallet: Setup["wallet"]
  let adminAddress: ReturnType<Setup["accounts"][number]["getAddress"]>
  let sendOptions: Awaited<ReturnType<Setup["wallet"]["getDefaultSendOptions"]>>
  let storage: Transfers
  let rollupAddress: string

  const txHashObjs = new Map<string, TxHash>()
  /** The reorg events the bell holds, as its reports Task files them. */
  const filed = new Map<string, NotificationEvent>()
  const activePasses = new Set<PausableSerialTask>()
  /** How far ahead of the wall clock the passes read the chain. */
  let skew = 0
  /** The light node behind the test's node client: its sequencer pause and its unwind. */
  const chain = () => (lightWorld() as World).node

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
  /** Passes every 400 ms, one at a time, against the chain the test drives. */
  const startPasses = (): PausableSerialTask => {
    const pass = reorgPass({ now: () => Date.now() + skew, transactionStorage: storage })
    const passes = new PausableSerialTask(
      () => pass({ node: receiptNode, networkId: rollupAddress }).then(() => {}),
      400,
      (error) => console.warn("[reorg e2e] pass failed", error),
    )
    passes.start()
    activePasses.add(passes)
    return passes
  }

  /** Files what the bell's reorg Selector names at `at`, as its reports Task does; their ids. */
  const fileAt = async (at: number) => {
    const rows = await loadRecords(storage.where("reorged", REORGED))
    for (const { event, answers } of reorgEvents(rows, [], filed, at))
      if (answers === undefined || filed.has(answers)) filed.set(event.id, event)
    return [...filed.keys()]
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
   * Submit a fresh Schnorr account deploy, the lightest tx there is. A rollback can leave the PXE anchored on a
   * pruned block; it re-anchors on its next sync, so retry the simulation a few times.
   */
  const sendAccountDeploy = async () => {
    const manager = await wallet.createSchnorrAccount(Fr.random(), Fr.random())
    const deployMethod = await manager.getDeployMethod()
    for (let attempt = 1; ; attempt++) {
      try {
        return await deployMethod.send({
          // NO_FROM locks the deployer to universal.
          from: NO_FROM,
          fee: sendOptions.fee,
          wait: NO_WAIT,
        })
      } catch (err) {
        const msg = String((err as { message?: string })?.message ?? err)
        // "Block hash … not found when resolving query" is the node refusing a query anchored on
        // a block the rollback pruned — the PXE re-anchors on its next sync.
        const transient =
          msg.includes("Reference block") ||
          ((msg.includes("Block hash") || msg.includes("Block header")) &&
            msg.includes("not found"))
        if (attempt >= 4 || !transient) throw err
        await new Promise((r) => setTimeout(r, 250))
      }
    }
  }

  /** One real included L2 tx; the reorg layer only ever sees the receipt, and the row
   * content is seeded independently. */
  const sendRealTx = async (label: string) => {
    const sent = await sendAccountDeploy()
    const hash = sent.txHash.toString().toLowerCase()
    txHashObjs.set(hash, sent.txHash)
    await waitFor(`${label} checkpointed`, async () => {
      const { status } = await receiptNode.getTxReceipt(hash)
      return status === "checkpointed" || status === "proven" || status === "finalized"
    })
    return { hash, blockNumber: (await receiptNode.getTxReceipt(hash)).blockNumber! }
  }

  const rowFor = async (hash: string) => {
    const row = await storage.byHash(hash)
    if (!row) throw new Error(`no row for ${hash}`)
    return row
  }

  beforeAll(async () => {
    const setup = await setupTest()
    node = setup.node
    wallet = setup.wallet
    adminAddress = setup.accounts[0].getAddress()
    sendOptions = await wallet.getDefaultSendOptions(adminAddress)

    const info = await node.getNodeInfo()
    rollupAddress = String(info.l1ContractAddresses.rollupAddress)

    storage = createTransfers({ db: openDatabase(memoryBackend()), now: () => Date.now() })
  })

  afterEach(async () => {
    await Promise.all([...activePasses].map((passes) => passes.stop()))
    activePasses.clear()
  })

  const seedRow = async (kind: "send" | "receive", hash: string, blockNumber: number) => {
    if (kind === "send") {
      // A send the chain shows, filed by the scan as another device's.
      await storage.record({
        id: hash,
        networkId: rollupAddress,
        action: "send",
        token: tokenInTx(25),
        amountAtomic: 25n,
        timestamp: Date.now(),
        status: "success",
        txHash: hash,
        to: "0xrecipient",
      })
    } else {
      await storage.record(
        scannedRow({
          amountAtomic: 25n,
          txHash: hash,
          from: "reorg-sender",
          senderL2Address: adminAddress.toString(),
          to: adminAddress.toString(),
          token: tokenInTx(25),
          timestamp: Date.now(),
          blockNumber,
          networkId: rollupAddress,
        }),
      )
    }
  }

  /**
   * Send one tx, seed its row, wait for the pass to stamp the block anchor, then roll the chain
   * back past the tx's block. Its re-inclusion stays held until the wallet observes the unwind;
   * otherwise the next block could include it again before the next pass, and the wallet would see
   * no reorg at all.
   */
  const includeAndReorg = async (kind: "send" | "receive") => {
    filed.clear()
    skew = 0
    const passes = startPasses()
    const tx = await sendRealTx(`${kind} tx`)
    await seedRow(kind, tx.hash, tx.blockNumber)
    await waitFor(
      "block anchor stamped on the row",
      async () => (await rowFor(tx.hash)).blockHash !== undefined,
    )
    const anchorHash = (await rowFor(tx.hash)).blockHash

    await chain().pauseSequencer()
    await chain().unwindTo(tx.blockNumber - 1)
    // The tx is back in the pool, in no block.
    expect((await receiptNode.getTxReceipt(tx.hash)).status).toBe("pending")
    await waitFor(
      "wallet demoted the row of the removed block while re-inclusion was held",
      async () => {
        const row = await rowFor(tx.hash)
        if (row.status === "failed")
          throw new Error(`expected a demote before a failure for ${tx.hash}`)
        return row.status === "pending" && row.reorgEpoch === 1
      },
    )
    const demoted = await rowFor(tx.hash)
    expect(demoted.demotedAt).toBeDefined()
    return { passes, tx, anchorHash, demotedAt: demoted.demotedAt! }
  }

  /** The sequencer resumes and includes the restored tx in a block of its own. */
  const reinclude = () => chain().resumeSequencer()

  /**
   * Waits for the row to re-confirm at the replacement chain's block, filing the bell as it goes.
   */
  const waitForCanonicalReinclusion = async (tx: Awaited<ReturnType<typeof sendRealTx>>) => {
    await waitFor("re-included transaction checkpointed on the replacement chain", async () => {
      await fileAt(Date.now())
      const receipt = await receiptNode.getTxReceipt(tx.hash)
      if (
        receipt.status !== "checkpointed" &&
        receipt.status !== "proven" &&
        receipt.status !== "finalized"
      ) {
        return false
      }
      const row = await rowFor(tx.hash)
      return row.status === "success" && row.blockHash === receipt.blockHash
    })
    return rowFor(tx.hash)
  }

  const assertRecovers = async (kind: "send" | "receive") => {
    const { passes, tx, anchorHash, demotedAt } = await includeAndReorg(kind)

    await reinclude()
    const row = await waitForCanonicalReinclusion(tx)
    // This leg must recover inside the grace window, or the bell rightly reports it.
    expect(Date.now()).toBeLessThan(demotedAt + REORG_GRACE_MS)
    expect(row.reorgEpoch).toBe(1)
    expect(row.status).toBe("success")
    expect(row.blockHash).toBeDefined()
    expect(row.blockHash).not.toBe(anchorHash)
    expect(row.demotedAt).toBeUndefined()
    expect(await fileAt(Date.now() + REORG_GRACE_MS)).toEqual([])
    await passes.stop()
  }

  const assertAlertsThenRecovers = async (kind: "send" | "receive") => {
    const { passes, tx, anchorHash, demotedAt } = await includeAndReorg(kind)

    // The passes read the row as if its grace window had ended, while re-inclusion is still held.
    skew = demotedAt + REORG_GRACE_MS - Date.now()
    await waitFor("a pass found the held row overdue", async () => {
      return (await rowFor(tx.hash)).overdueAt !== undefined
    })
    expect(await fileAt(Date.now())).toEqual([`reorg:failed:${tx.hash}:1`])
    expect(await rowFor(tx.hash)).toMatchObject({ status: "pending", reorgEpoch: 1 })

    await reinclude()
    const row = await waitForCanonicalReinclusion(tx)
    expect(row.reorgEpoch).toBe(1)
    expect(row.status).toBe("success")
    expect(row.blockHash).not.toBe(anchorHash)
    expect(await fileAt(Date.now())).toEqual([
      `reorg:failed:${tx.hash}:1`,
      `reorg:reconfirmed:${tx.hash}:1`,
    ])
    await passes.stop()
  }

  it("sender payment reorged: demotes with epoch fence, no premature alert, quiet re-confirm when re-included", async () => {
    await assertRecovers("send")
  })

  it("received payment reorged: incoming row demotes the same way, no premature alert", async () => {
    await assertRecovers("receive")
  })

  it("sender payment held past grace: reorg:failed alert followed by corrective recovery notice", async () => {
    await assertAlertsThenRecovers("send")
  })

  it("received payment held past grace: same alert and corrective recovery path", async () => {
    await assertAlertsThenRecovers("receive")
  })
})
