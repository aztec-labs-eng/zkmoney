/**
 * The chain anchor and the reorg gate against a real node and a real L1. The test owns its anvil
 * and launches the local network in-process with epoch settlement disabled, so the proven tip is
 * set by the test (`node.prove`), not raced: the checkpointed tip is proven the last leaf of L1's
 * archive with a real 30-level witness, the proven boundary is pinned through a real header, a
 * transaction row binds at its own checkpoint, and two kinds of L1 rollback (the automine
 * sequencer's `revertToCheckpoint`, which reorgs anvil and brings the node's archiver back in sync)
 * are decided through the wired gate. The provider compatibility reads (hash-pinned `eth_call`, the
 * `finalized` tag) run on the same anvil.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { rmSync } from "node:fs"
import { NO_FROM } from "@aztec/aztec.js/account"
import { NO_WAIT } from "@aztec/aztec.js/contracts"
import { Fr } from "@aztec/aztec.js/fields"
import { createLocalNetwork } from "@aztec/aztec"
import { startAnvil } from "@aztec/ethereum/test"
import { BlockNumber, CheckpointNumber } from "@aztec/foundation/branded-types"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { TxHash, TxStatus } from "@aztec/stdlib/tx"
import { SponsoredFPCContract } from "@aztec/noir-contracts.js/SponsoredFPC"
import {
  RollupReadError,
  getSponsoredFPCInstance,
  readArchiveAt,
  readL1Block,
  readRollupObservation,
  readRollupStatus,
} from "@obsidion/sdk"
import { ObsidionWalletTest } from "@obsidion/sdk/test"
import { createPublicClient, http, type Hex, type PublicClient } from "viem"
import { foundry } from "viem/chains"

import { healNonceGaps } from "../../../../scripts/reorg-l1.mjs"
import { setActiveNetworkId } from "../../src/core/activeNetworkId"
import { chainAnchorFromMonitor } from "../../src/core/reorgBoot"
import { proveBlockUnderArchive } from "../../src/core/services/chain/chainAnchor"
import { NodeChainMonitor, type ChainPass } from "../../src/core/services/chain/NodeChainMonitor"
import type { ReorgNodeLike, ReorgTxReceiptLike } from "../../src/core/services/chain/receiptTypes"
import {
  ReorgMonitor,
  type ConfirmationOutcome,
} from "../../src/core/services/coordination/ReorgMonitor"
import { AccountStorage } from "../../src/core/storages/AccountStorage"
import { TransactionStorage } from "../../src/core/storages/TransactionStorage"
import { TRANSACTION_STATUS } from "../../src/core/services/transactions/constants"
import type { TokenInTxService } from "../../src/types/tokens"
import { InMemoryStorageAdapter } from "../__test-helpers__/InMemoryStorageAdapter"
import { PausableSerialTask } from "./PausableSerialTask"
import { withPausedReorgWriters } from "./ReorgRollbackGuard"

const CHECKPOINT_PROPOSED_TOPIC =
  "0x6ff492bf2b4ca1b93a175167d14b3e46085b935cab3f39ca94013000799b93a0"
const uint256Topic = (value: number) => `0x${BigInt(value).toString(16).padStart(64, "0")}`

/** How long the node may take to notice an L1 unwind while the chain is kept busy. */
const REORG_DETECT_MS = 240_000
const NUDGE_INTERVAL_MS = 5_000
const GRACE_MS = 60_000

const waitFor = async (
  label: string,
  pred: () => Promise<boolean> | boolean,
  timeoutMs = 120_000,
) => {
  const start = Date.now()
  while (!(await pred())) {
    if (Date.now() - start > timeoutMs) throw new Error(`timeout waiting for: ${label}`)
    await new Promise((r) => setTimeout(r, 250))
  }
}

const log = (message: string) => console.log(`[chain-anchor e2e] ${message}`)

describe("chain anchor e2e (in-process local network)", () => {
  let anvilRpc: string
  let stopAnvil: () => Promise<void>
  let stopNetwork: () => Promise<void>
  let node: Awaited<ReturnType<typeof createLocalNetwork>>["node"]
  let wallet: ObsidionWalletTest
  let client: PublicClient
  let rollup: Hex
  let monitor: NodeChainMonitor
  let storage: TransactionStorage
  let receiptNode: ReorgNodeLike
  let nonceHealer: PausableSerialTask
  const receiptOverrides = new Map<string, ReorgTxReceiptLike>()
  const outcomes: ConfirmationOutcome[] = []
  const pxeDirectory = `pxe-chain-anchor-${process.pid}`
  /** L1 blocks the rollbacks removed: their numbers are canonical again under other hashes. */
  const removedL1Blocks: { number: number; hash: Hex }[] = []

  const l1Rpc = (method: string, params: unknown[] = []) =>
    client.request({ method, params } as never) as Promise<unknown>

  const checkpointLogs = (checkpointNumber: number) =>
    l1Rpc("eth_getLogs", [
      {
        address: rollup,
        fromBlock: "0x0",
        toBlock: "latest",
        topics: [CHECKPOINT_PROPOSED_TOPIC, uint256Topic(checkpointNumber)],
      },
    ]) as Promise<{ blockNumber?: string; blockHash?: string }[]>

  const tokenInTx = (): TokenInTxService => ({
    address: "0xchain-anchor-token",
    name: "Anchor Test",
    symbol: "ANC",
    decimals: 18,
    logo: "",
    amount: 1,
    price: 0,
  })

  /** A fresh Schnorr account deploy: the lightest tx the network admits, sponsored by the FPC. */
  const sendTx = async () => {
    const manager = await wallet.createSchnorrAccount(Fr.random(), Fr.random())
    const instance = await manager.getInstance()
    const deployMethod = await manager.getDeployMethod()
    const { fee } = await wallet.getDefaultSendOptions(AztecAddress.ZERO)
    for (let attempt = 1; ; attempt++) {
      try {
        const sent = await deployMethod.send({
          from: NO_FROM,
          universalDeploy: true,
          contractAddressSalt: instance.salt,
          fee,
          wait: NO_WAIT,
        })
        return sent.txHash as TxHash
      } catch (err) {
        const msg = String((err as { message?: string })?.message ?? err)
        const transient =
          msg.includes("Reference block") ||
          msg.includes("Existing nullifier") ||
          ((msg.includes("Block hash") || msg.includes("Block header")) &&
            msg.includes("not found"))
        if (attempt >= 4 || !transient) throw err
        await new Promise((r) => setTimeout(r, 2_000))
      }
    }
  }

  const receiptOf = async (hash: TxHash): Promise<ReorgTxReceiptLike> => {
    const receipt = await node.getTxReceipt(hash)
    return {
      status: receipt.status,
      blockNumber: receipt.blockNumber !== undefined ? Number(receipt.blockNumber) : undefined,
      blockHash: receipt.blockHash?.toString(),
      executionResult: receipt.executionResult,
    }
  }

  const describeState = async () => {
    const tips = await node.getChainTips()
    const l1Block = await readL1Block(client, "latest")
    const status = await readRollupStatus(client, rollup, { l1Block })
    return `node checkpointed ${tips.checkpointed.checkpoint.number}@${
      tips.checkpointed.block.number
    } ${tips.checkpointed.block.hash.slice(0, 10)} proposed ${tips.proposed.number}; L1 block ${
      l1Block.number
    } pending ${status.pendingCheckpoint} proven ${status.provenCheckpoint}`
  }

  /** Keep the chain busy while waiting: the node syncs L1 as it builds, and an empty block needs no PXE. */
  const waitForWithActivity = async (
    label: string,
    pred: () => Promise<boolean>,
    timeoutMs: number,
  ) => {
    const start = Date.now()
    let lastNudge = 0
    let lastReport = Date.now()
    while (true) {
      if (Date.now() - lastNudge >= NUDGE_INTERVAL_MS) {
        lastNudge = Date.now()
        await node.mineBlock().catch((err) => log(`nudge failed: ${String(err).slice(0, 200)}`))
      }
      if (await pred()) return
      if (Date.now() - lastReport >= 15_000) {
        lastReport = Date.now()
        log(`waiting for ${label}: ${await describeState().catch((err) => String(err))}`)
      }
      if (Date.now() - start > timeoutMs) throw new Error(`timeout waiting for: ${label}`)
      await new Promise((r) => setTimeout(r, 250))
    }
  }

  /** One included and checkpointed tx with the L1 block its checkpoint landed in. */
  const sendCheckpointedTx = async (label: string) => {
    const hash = await sendTx()
    const key = hash.toString().toLowerCase()
    await waitForWithActivity(
      `${label} checkpointed`,
      async () => {
        const r = await receiptOf(hash)
        return (
          r.status === TxStatus.CHECKPOINTED ||
          r.status === TxStatus.PROVEN ||
          r.status === TxStatus.FINALIZED
        )
      },
      240_000,
    )
    const receipt = await receiptOf(hash)
    const data = await node.getBlockData(BlockNumber(receipt.blockNumber!))
    const checkpointNumber = Number(data!.checkpointNumber)
    expect(await checkpointLogs(checkpointNumber)).toHaveLength(1)
    return {
      hash,
      key,
      blockNumber: receipt.blockNumber!,
      blockHash: receipt.blockHash!,
      checkpointNumber,
    }
  }

  const seedRow = async (tx: { key: string; blockNumber: number; blockHash: string }) => {
    await storage.addTokenTransaction(
      "send",
      tokenInTx(),
      TRANSACTION_STATUS.SUCCESS,
      tx.key,
      "0xrecipient",
    )
    await storage.updateTransaction(
      (row) => (row.txHash ?? "").toLowerCase() === tx.key,
      (row) => {
        row.blockNumber = tx.blockNumber
        row.blockHash = tx.blockHash
        row.tier = TxStatus.CHECKPOINTED
      },
    )
  }

  const rowFor = async (key: string) => {
    const row = (await storage.getTransactions()).find(
      (tx) => (tx.txHash ?? "").toLowerCase() === key,
    )
    if (!row) throw new Error(`no row for ${key}`)
    return row
  }

  const reorgMonitor = () =>
    new ReorgMonitor({
      node: receiptNode,
      transactionStorage: storage,
      chainAnchor: chainAnchorFromMonitor(monitor),
      graceWindowMs: GRACE_MS,
      onOutcome: (o) => {
        outcomes.push(o)
        log(`outcome ${JSON.stringify(o)}`)
      },
    })

  /** The node has unwound to L1's pending checkpoint (or below): a pass now cannot read "ahead". */
  const nodeCaughtUp = async () => {
    const [tips, status] = await Promise.all([
      node.getChainTips(),
      readRollupStatus(client, rollup, { l1Block: await readL1Block(client, "latest") }),
    ])
    return tips.checkpointed.checkpoint.number <= status.pendingCheckpoint
  }

  const verifiedPass = async (): Promise<ChainPass> => {
    const result = await monitor.runPass({ phase: "reorg" })
    if (result.kind !== "ok" && result.kind !== "behind") {
      throw new Error(`expected a verified pass, got ${JSON.stringify(result)}`)
    }
    return result.pass
  }

  /**
   * Roll L1 back so that every L1 block after the one that published `targetCheckpoint` is gone,
   * with the node's archiver and world state brought back in sync, then replace the removed
   * checkpoint with an empty block at a later slot (a rebuild from the same slot and pool would
   * reproduce the removed block hash for hash) and wait for `until` while the chain is kept busy.
   */
  const revertTo = async (
    targetCheckpoint: number,
    removedCheckpoint: number,
    until: () => Promise<boolean>,
  ) => {
    log(`reverting to checkpoint ${targetCheckpoint} (removing ${removedCheckpoint} and later)`)
    const sequencer = node.automineSequencer!
    const [targetLog] = await checkpointLogs(targetCheckpoint)
    const targetL1Block = Number(targetLog!.blockNumber)
    const [removedLog] = await checkpointLogs(removedCheckpoint)
    removedL1Blocks.push({
      number: Number(removedLog!.blockNumber),
      hash: removedLog!.blockHash as Hex,
    })
    await withPausedReorgWriters(node, nonceHealer, async () => {
      await sequencer.revertToCheckpoint(targetCheckpoint)
      // The sequencer reads the L1 tip through a client that caches it for 4s, so a second revert
      // inside that window rolls L1 back too little. Finish the rollback from a fresh tip.
      const tip = Number(await l1Rpc("eth_blockNumber"))
      if (tip > targetL1Block) {
        await l1Rpc("anvil_rollback", [tip - targetL1Block])
        await l1Rpc("anvil_dropAllTransactions")
      }
      expect(await checkpointLogs(removedCheckpoint)).toEqual([])
      const { slotDuration } = await node.getL1Constants()
      await sequencer.warpBy(slotDuration * 2)
    })
    await waitForWithActivity(
      "the rollback took effect",
      async () => (await nodeCaughtUp()) && (await until()),
      REORG_DETECT_MS,
    )
  }

  beforeAll(async () => {
    const anvil = await startAnvil({ port: 0 })
    anvilRpc = anvil.rpcUrl
    stopAnvil = anvil.stop
    log(`anvil at ${anvilRpc}`)
    const network = await createLocalNetwork(
      { l1RpcUrls: [anvilRpc], automineEnableProveEpoch: false, testAccounts: true },
      log,
    )
    node = network.node
    stopNetwork = network.stop
    // A rollback rewinds the sequencer publisher's L1 nonce while its cached nonce manager keeps
    // counting; the next checkpoint would park behind the gap and freeze the rollup.
    nonceHealer = new PausableSerialTask(
      () => healNonceGaps(anvilRpc).then(() => {}),
      3_000,
      (error) => log(`nonce healing failed: ${String(error).slice(0, 200)}`),
    )
    nonceHealer.start()

    rollup = (await node.getL1ContractAddresses()).rollupAddress.toString() as Hex
    setActiveNetworkId(rollup)
    client = createPublicClient({ chain: foundry, transport: http(anvilRpc) }) as PublicClient

    wallet = await ObsidionWalletTest.create(node, { dataDirectory: pxeDirectory })
    await wallet.pxe.registerContractClass(SponsoredFPCContract.artifact)
    await wallet.pxe.registerContract(await getSponsoredFPCInstance())

    monitor = new NodeChainMonitor({
      node,
      readL1Block: (tag) => readL1Block(client, tag),
      readObservation: (args) => readRollupObservation(client, rollup, args),
      readStatus: (args) => readRollupStatus(client, rollup, args),
      readArchiveAt: (checkpoint, args) => readArchiveAt(client, rollup, checkpoint, args),
      confirmDelayMs: 2_000,
      retryDelayMs: 250,
      finalityIntervalMs: 0,
      onEvent: (phase, outcome) => log(`event ${phase}:${outcome}`),
    })

    const adapter = new InMemoryStorageAdapter()
    AccountStorage.get(adapter)
    storage = TransactionStorage.get(adapter)
    receiptNode = {
      getTxReceipt: async (txHash: string) =>
        receiptOverrides.get(txHash.toLowerCase()) ?? receiptOf(TxHash.fromString(txHash)),
    }
  }, 900_000)

  afterAll(async () => {
    await nonceHealer?.stop()
    await stopNetwork?.().catch(() => {})
    await stopAnvil?.().catch(() => {})
    rmSync(pxeDirectory, { recursive: true, force: true })
  })

  it("quiet chain: the checkpointed tip is the proposed tip and verifies as the last leaf at Lc + 1", async () => {
    await node.pauseSequencer()
    try {
      await waitFor("the last proposed block checkpointed", async () => {
        const tips = await node.getChainTips()
        return (
          tips.checkpointed.block.number === tips.proposed.number &&
          tips.checkpointed.checkpoint.number > 0
        )
      })
      const tips = await node.getChainTips()
      const Cc = tips.checkpointed.checkpoint.number
      const Lc = tips.checkpointed.block.number
      const observation = await readRollupObservation(client, rollup, {
        l1Block: await readL1Block(client, "latest"),
        checkpoint: Cc,
        slotSeconds: 12,
      })
      expect(observation.pendingCheckpoint).toBe(Cc)
      expect(observation.archiveOfCheckpoint).toBeDefined()
      // A real 30-level witness, its right siblings the empty-subtree roots.
      await expect(
        proveBlockUnderArchive({
          node,
          referenceBlock: Lc + 1,
          block: { number: Lc, hash: tips.checkpointed.block.hash },
          root: observation.archiveOfCheckpoint!,
          mustBeLast: true,
        }),
      ).resolves.toBe("verified")
      const pass = await verifiedPass()
      expect(pass.anchor).toMatchObject({
        checkpoint: Cc,
        lastLeaf: Lc,
        root: observation.archiveOfCheckpoint,
        atPendingTip: true,
      })
    } finally {
      await node.resumeSequencer()
    }
  })

  it("a proven checkpoint held below the checkpointed one pins the boundary through a real header", async () => {
    const tips = await node.getChainTips()
    const Cc = tips.checkpointed.checkpoint.number
    expect(Cc).toBeGreaterThan(1)
    const Cp = Cc - 1
    await node.prove(CheckpointNumber(Cp))
    await waitFor("L1 proven checkpoint", async () => {
      const status = await readRollupStatus(client, rollup, {
        l1Block: await readL1Block(client, "latest"),
      })
      return status.provenCheckpoint === Cp
    })
    const checkpoint = await node.getCheckpoint(CheckpointNumber(Cp))
    const Lp = checkpoint!.startBlock + checkpoint!.blockCount - 1
    const pass = await verifiedPass()
    expect(pass.observation.provenCheckpoint).toBe(Cp)
    expect(pass.anchor.provenBlock).toBe(Lp)
  })

  it("a transaction row binds at its own checkpoint", async () => {
    const tx = await sendCheckpointedTx("bind")
    await seedRow(tx)
    receiptOverrides.clear()
    // The cached pass predates the checkpoint; binding reads L1 at the pass's pin.
    await verifiedPass()
    const summary = await reorgMonitor().runPass()
    expect(summary).toMatchObject({ vetoed: 0, held: 0, evidenceLost: 0 })
    const row = await rowFor(tx.key)
    expect(row.checkpoint?.number).toBe(tx.checkpointNumber)
    const archive = await readArchiveAt(client, rollup, tx.checkpointNumber, {
      l1Block: await readL1Block(client, "latest"),
    })
    expect(row.checkpoint?.archive).toBe(archive)
  })

  it("an L1 rollback that removes the row's checkpoint loses the evidence: grace window, record cleared", async () => {
    const tx = await sendCheckpointedTx("rollback")
    await seedRow(tx)
    await verifiedPass()
    await reorgMonitor().runPass()
    const record = (await rowFor(tx.key)).checkpoint
    expect(record?.number).toBe(tx.checkpointNumber)

    await revertTo(tx.checkpointNumber - 1, tx.checkpointNumber, async () => {
      const l1Block = await readL1Block(client, "latest")
      const archive = await readArchiveAt(client, rollup, tx.checkpointNumber, { l1Block })
      const tips = await node.getChainTips()
      // L1 no longer holds the recorded archive, and the node's tip is no longer the row's block.
      return archive !== record!.archive && tips.checkpointed.block.hash !== tx.blockHash
    })

    // The anchor is re-proven on the next pass: its roots changed.
    const before = monitor.snapshot()
    const pass = await verifiedPass()
    expect(pass.anchor.root).not.toBe(before?.anchor.root)

    outcomes.length = 0
    const summary = await reorgMonitor().runPass()
    const row = await rowFor(tx.key)
    log(
      `after the rollback: ${JSON.stringify({
        status: row.status,
        checkpoint: row.checkpoint,
        lostEvidence: row.lostEvidence,
        summary,
      })}`,
    )
    expect(summary.evidenceLost).toBe(1)
    expect(row.status).toBe("pending")
    expect(row.checkpoint).toBeUndefined()
    expect(row.lostEvidence?.deadline).toBeGreaterThan(Date.now())
    expect(outcomes.map((o) => o.type)).toContain("evidence-lost")
  })

  it("a row bound under a later checkpoint survives that checkpoint's rollback: re-bound and vetoed", async () => {
    const earlier = await sendCheckpointedTx("kept")
    const later = await sendCheckpointedTx("removed")
    expect(later.checkpointNumber).toBeGreaterThan(earlier.checkpointNumber)
    await seedRow(earlier)
    // Bound under the later checkpoint on purpose: the fallback path.
    const pass = await verifiedPass()
    expect(pass.anchor.checkpoint).toBeGreaterThanOrEqual(later.checkpointNumber)
    const forced = await pass.bindUnderAnchor({
      number: earlier.blockNumber,
      hash: earlier.blockHash,
    })
    expect(forced).toBeDefined()
    await storage.updateTransaction(
      (row) => (row.txHash ?? "").toLowerCase() === earlier.key,
      (row) => {
        row.checkpoint = forced
      },
    )

    // Back to the earlier row's own checkpoint: its block is kept, the later checkpoint is gone.
    await revertTo(earlier.checkpointNumber, later.checkpointNumber, async () => {
      const l1Block = await readL1Block(client, "latest")
      const archive = await readArchiveAt(client, rollup, forced!.number, { l1Block })
      return archive !== forced!.archive
    })
    // The earlier block is still canonical on the node.
    expect((await receiptOf(earlier.hash)).blockHash).toBe(earlier.blockHash)

    // A regression claim an honest node would not make: the gate must not take its word.
    receiptOverrides.set(earlier.key, { status: TxStatus.PENDING })
    try {
      outcomes.length = 0
      const summary = await reorgMonitor().runPass()
      expect(summary).toMatchObject({ vetoed: 1, evidenceLost: 0, demoted: 0 })
      const row = await rowFor(earlier.key)
      expect(row.status).toBe("success")
      expect(row.checkpoint).toBeDefined()
      expect(row.checkpoint).not.toEqual(forced)
      expect(outcomes.map((o) => o.type)).toContain("vetoed")
    } finally {
      receiptOverrides.clear()
    }
  })

  it("provider compatibility: hash-pinned reads answer, a removed hash is refused, the finalized tag answers", async () => {
    const latest = await readL1Block(client, "latest")
    await expect(readRollupStatus(client, rollup, { l1Block: latest })).resolves.toMatchObject({
      l1Block: latest,
    })

    const finalized = await readL1Block(client, "finalized")
    expect(finalized.hash).toMatch(/^0x[0-9a-f]{64}$/)
    await expect(readRollupStatus(client, rollup, { l1Block: finalized })).resolves.toMatchObject({
      l1Block: finalized,
    })

    // A block the rollbacks above removed, whose number is canonical again under another hash.
    expect(removedL1Blocks.length).toBeGreaterThan(0)
    for (const removed of removedL1Blocks) {
      // Mine up to its number, so the refusal is about the hash and not a number past the tip.
      const gap = removed.number - (await readL1Block(client, "latest")).number
      if (gap > 0) await l1Rpc("anvil_mine", [`0x${gap.toString(16)}`])
      const err = await readRollupStatus(client, rollup, {
        l1Block: { ...removed, timestamp: 0 },
      }).catch((e) => e)
      expect(err).toBeInstanceOf(RollupReadError)
      expect(err.pinRefused).toBe(true)
    }
  })

  // Not reachable here: the network's setup leaves Cc > 0, so the genesis (Cc == 0) branch never
  // runs, and the proof-submission window is not waited out, so every prune is a forced rollback.
  it.skip("genesis anchor and a natural proof-timeout prune", () => {})
})
