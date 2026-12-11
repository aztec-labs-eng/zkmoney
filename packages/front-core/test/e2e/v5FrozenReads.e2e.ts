import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest"
import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { OxideEnvTuple, SourceRefundRuntime } from "@obsidion/core/types"
import { buildMigrationExecutorCall } from "@obsidion/l1-contracts/migration_executor.js"
import { createWalletClient, http, type Address, type Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { PaylinkActionEnum } from "@obsidion/core/constants"
import { migrationRouteFor } from "../../../sdk/src/services/migration/FrozenRefundMigrationRuntime.js"
import { SoftwareWebauthnKey } from "../../../sdk/test/utils/wallet/softwareWebauthn.js"
import type { OxideTokenSandbox } from "../../../sdk/test/utils/oxide/oxideTokenSandbox.js"
import {
  deployMigrationExecutorFeature,
  deployMigrationSweep,
  ETH_USD_FEED,
  installEthUsdFeed,
  setupMigrationSandbox,
} from "./metadataMigration/fixture"
import { startV5Bundle, type V5Bundle } from "./metadataMigration/v5Bundle"
import { fundAndFreezeV5Source, startV5Source, type V5Source } from "./metadataMigration/v5Runner"

/**
 * The v5 bundle reads each owner's frozen notes from its PXE once per session, and checks their
 * refund nullifiers on L1 at every read. A fresh refund read reads the PXE again.
 *
 * Needs `aztec start --local-network`, the v5 runner artifact (`GH_TOKEN` or
 * `MIGRATION_SOURCE_ARTIFACTS`), and the built v5 wallet checkout that `build:bundle` leaves at
 * `generation-v5/.source` (or `GENERATION_V5_SOURCE`), which makes the payment links. Run with
 * `pnpm test:e2e:v5-reads`.
 */
const L1_URL = process.env.SANDBOX_L1_RPC_URL ?? "http://localhost:8545"
const PROFILE = { network: "sandbox", contracts: { network: "sandbox", contracts: {} } }
const E18 = 10n ** 18n
const OWN_NOTES = { amount: 50n * E18, notes: 12 }
const ESCROWS = 3
const ESCROW_AMOUNT = 5n * E18
/** An escrow's `enumerate_owned_notes` on the v5 token (NO_FROM), and the account's own read. */
const NOTE_READS = ["0xc49ae7f1", "0x37c455b8"]
const V5_SOURCE =
  process.env.GENERATION_V5_SOURCE ??
  fileURLToPath(new URL("../../../generation-v5/.source", import.meta.url))
/** Anvil account 7 sends the refunds to the frozen portal, as a relayer would. */
const REFUNDER_KEY = "0x4bbbf85ce3377467afe5d46f804f221813b2bb87f24d81f60f1fcdbf7cbf4356"

type Row = Record<string, unknown>

/** v5 payment links made with the pinned v5 wallet's own code, and their escrow addresses. */
function makeLinks(rollupVersion: string, count: number) {
  if (!existsSync(`${V5_SOURCE}/packages/sdk/dist`))
    throw new Error(
      `No built v5 wallet at ${V5_SOURCE}: run pnpm --filter @obsidion/generation-v5 build:bundle`,
    )
  const script = fileURLToPath(new URL("./metadataMigration/v5Links.mjs", import.meta.url))
  const out = execFileSync("node", [script, V5_SOURCE, rollupVersion, String(count)], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
  return JSON.parse(out) as { escrow: string; row: Row }[]
}

async function rejection(step: Promise<unknown>) {
  try {
    await step
  } catch (error) {
    return error
  }
  throw new Error("expected a rejection")
}

describe("v5 frozen source reads", () => {
  let sandbox: OxideTokenSandbox
  let v5: V5Source | undefined
  const bundles: V5Bundle[] = []
  beforeAll(async () => {
    sandbox = await setupMigrationSandbox(true)
  })
  afterEach(async () => {
    for (const bundle of bundles.splice(0))
      await bundle
        .close()
        .catch((error: unknown) => console.error("Closing a v5 bundle failed", error))
    await v5
      ?.stop()
      .catch((error: unknown) => console.error("Stopping the v5 source failed", error))
    v5 = undefined
  })
  afterAll(async () => {
    await sandbox?.wallet.stop()
  })

  it("reads each owner's notes once per session and drops what L1 refunded", async () => {
    const { publicClient, relayerWallet, l1Deployment: d } = sandbox.oxideStack
    const sweep = await deployMigrationSweep(sandbox)
    const passkey = new SoftwareWebauthnKey()
    const secretKey = Fr.random().toString()
    v5 = await startV5Source({ l1RpcUrl: L1_URL, underlying: d.testToken })
    await installEthUsdFeed(sandbox)

    const start = (rows: Row[]) =>
      startV5Bundle({
        nodeUrl: v5!.nodeUrl,
        l1RpcUrl: L1_URL,
        enclaveUrl: v5!.tuple.enclaveUrl!,
        passkey,
        deposits: async () => frozen.descriptors,
        paylinkRows: async () => rows,
      }).then((bundle) => (bundles.push(bundle), bundle))
    const deriving = await start([])
    const owner = AztecAddress.fromStringUnsafe(
      await deriving.accountAddress({ secretKey, ...PROFILE }),
    )
    await deriving.close()

    // One link more than `ESCROWS`, whose row starts with a wrong fallback secret.
    const links = makeLinks(v5.start.rollupVersion, ESCROWS + 1)
    const frozen = await fundAndFreezeV5Source(v5, {
      l1RpcUrl: L1_URL,
      l1: relayerWallet,
      owner,
      destinationRollup: (
        await sandbox.node.getNodeInfo()
      ).l1ContractAddresses.rollupAddress.toString() as Address,
      readFrom: "live-node",
      notes: [
        { owner, ...OWN_NOTES },
        ...links.map((link) => ({
          owner: AztecAddress.fromStringUnsafe(link.escrow),
          amount: ESCROW_AMOUNT,
          notes: 1,
        })),
      ],
    })
    const tuple: OxideEnvTuple = { ...v5.tuple, fpcBeneficiary: frozen.senders[0]! }
    const corrected = links.at(-1)!.row
    const rows = [
      ...links.slice(0, -1).map((link) => link.row),
      { ...corrected, fallbackSecret: Fr.random().toString() },
    ]
    const bundle = await start(rows)
    await bundle.open({ secretKey, l1ChainId: foundry.id, ...PROFILE, proverEnabled: false })
    const noteReads = () => bundle.reads.count(NOTE_READS)

    // A failed read is not kept: the next read reads the PXE again.
    bundle.outage("/node")
    await rejection(bundle.frozenSummary(tuple))
    bundle.outage(undefined)
    bundle.reads.reset()
    const [summary, concurrent] = await Promise.all([
      bundle.frozenSummary(tuple),
      bundle.frozenSummary(tuple),
    ])
    expect(concurrent).toEqual(summary)
    const coldRound = noteReads()
    expect(coldRound).toBeGreaterThanOrEqual(ESCROWS + 1)
    // Concurrent reads shared one read of each owner, and a later read reads no PXE state.
    bundle.reads.reset()
    expect(await bundle.frozenSummary(tuple)).toEqual(summary)
    expect(noteReads()).toBe(0)

    const feature = await deployMigrationExecutorFeature(sandbox, {
      sourcePortal: tuple.portal as Hex,
      sweep,
      priceFeed: ETH_USD_FEED,
    })
    const route = migrationRouteFor(
      feature.deployment,
      tuple.portal as Hex,
      d.tokenPortal as Hex,
      sweep.operationExecutor,
    )!
    const runtime = await bundle.refundRuntime(tuple, sweep.operationExecutor)
    const listed = async (fresh: boolean) =>
      (await runtime.candidates({ fresh })).candidates.map((c) => `${c.kind}:${c.id}`).sort()
    const all = (await runtime.candidates({ fresh: false })).candidates
    expect(all.filter((c) => c.kind === "note")).toHaveLength(OWN_NOTES.notes)
    expect(all.filter((c) => c.kind === "escrow-note")).toHaveLength(ESCROWS)

    // Refund some of the account's notes and one escrow's note on L1.
    const executorCall = (i: number) => {
      const call = buildMigrationExecutorCall({
        executor: EthAddress.fromString(route.executor),
        recipientCommitment: `0x${(i + 1).toString(16).padStart(64, "0")}`,
      })
      return {
        executor: call.executor.toString(),
        userPayload: `0x${call.userPayload.toString("hex")}`,
        relayerPayload: `0x${call.relayerPayload.toString("hex")}`,
      }
    }
    const selectionOf = (picked: typeof all): Parameters<SourceRefundRuntime["build"]>[0] => ({
      kind: picked[0]!.kind,
      ids: picked.map((c) => c.id),
    })
    const refunds = [
      all.filter((c) => c.kind === "note").slice(0, 4),
      all.filter((c) => c.kind === "escrow-note").slice(0, 1),
    ]
    const refunder = createWalletClient({
      chain: foundry,
      transport: http(L1_URL),
      account: privateKeyToAccount(REFUNDER_KEY),
    })
    for (const [i, picked] of refunds.entries()) {
      const built = await runtime.build(selectionOf(picked), executorCall(i))
      const hash = await refunder.sendTransaction({
        to: built.operation.target as Address,
        data: built.operation.calldata as Hex,
      })
      expect((await publicClient.waitForTransactionReceipt({ hash })).status).toBe("success")
    }
    const refundedIds = refunds.flat().map((c) => c.id)

    // The refunded notes drop out of the same session's reads and builds, with no PXE read.
    bundle.reads.reset()
    const left = all
      .filter((c) => !refundedIds.includes(c.id))
      .map((c) => `${c.kind}:${c.id}`)
      .sort()
    expect(await listed(false)).toEqual(left)
    for (const [i, picked] of refunds.entries())
      expect(String(await rejection(runtime.build(selectionOf(picked), executorCall(i))))).toMatch(
        // eslint-disable-next-line no-restricted-syntax -- ZKM-1625
        /no longer refundable/,
      )
    const notesLeft = (await bundle.frozenSummary(tuple)) as { notes: string; links: string }
    const amount = (kind: string) =>
      refunds
        .flat()
        .filter((c) => c.kind === kind)
        .reduce((sum, c) => sum + BigInt(c.amount), 0n)
    const was = summary as { notes: string; links: string }
    expect(BigInt(notesLeft.notes)).toBe(BigInt(was.notes) - amount("note"))
    expect(BigInt(notesLeft.links)).toBe(BigInt(was.links) - amount("escrow-note"))
    expect(noteReads()).toBe(0)

    // A fresh read reads every owner from the PXE again, and a corrected link row finds its escrow.
    expect(await listed(true)).toEqual(left)
    expect(noteReads()).toBeGreaterThanOrEqual(ESCROWS + 1)
    rows[rows.length - 1] = corrected
    bundle.reads.reset()
    const relisted = await listed(true)
    expect(relisted.filter((c) => c.startsWith("escrow-note:"))).toHaveLength(ESCROWS)
    expect(noteReads()).toBeGreaterThanOrEqual(ESCROWS + 2)
  })

  it("refunds a payment link from a snapshot after the source node stops", async () => {
    const { publicClient, relayerWallet, l1Deployment: d } = sandbox.oxideStack
    const sweep = await deployMigrationSweep(sandbox)
    const passkey = new SoftwareWebauthnKey()
    const secretKey = Fr.random().toString()
    v5 = await startV5Source({ l1RpcUrl: L1_URL, underlying: d.testToken })
    await installEthUsdFeed(sandbox)
    const links = makeLinks(v5.start.rollupVersion, 2)
    // Open links as the v5 wallet stores them, funded inside the freeze archive.
    const rows = links.map((link) => ({
      ...link.row,
      action: PaylinkActionEnum.PAY,
      blockNumber: 1,
    }))
    const start = (nodeUrl: string) =>
      startV5Bundle({
        nodeUrl,
        l1RpcUrl: L1_URL,
        enclaveUrl: v5!.tuple.enclaveUrl!,
        passkey,
        deposits: async () => [],
        paylinkRows: async () => rows,
      }).then((bundle) => (bundles.push(bundle), bundle))
    const deriving = await start(v5.nodeUrl)
    const owner = AztecAddress.fromStringUnsafe(
      await deriving.accountAddress({ secretKey, ...PROFILE }),
    )
    await deriving.close()
    const frozen = await fundAndFreezeV5Source(v5, {
      l1RpcUrl: L1_URL,
      l1: relayerWallet,
      owner,
      destinationRollup: (
        await sandbox.node.getNodeInfo()
      ).l1ContractAddresses.rollupAddress.toString() as Address,
      readFrom: "snapshot",
      deposits: [],
      notes: links.map((link) => ({
        owner: AztecAddress.fromStringUnsafe(link.escrow),
        amount: ESCROW_AMOUNT,
        notes: 1,
      })),
    })
    const tuple: OxideEnvTuple = { ...v5.tuple, fpcBeneficiary: frozen.senders[0]! }
    // A fresh browser, which holds nothing it read from the stopped node.
    const bundle = await start(frozen.nodeUrl)
    await bundle.open({ secretKey, l1ChainId: foundry.id, ...PROFILE, proverEnabled: false })
    expect(await bundle.refundedLinks(tuple)).toEqual([])

    const feature = await deployMigrationExecutorFeature(sandbox, {
      sourcePortal: tuple.portal as Hex,
      sweep,
      priceFeed: ETH_USD_FEED,
    })
    const route = migrationRouteFor(
      feature.deployment,
      tuple.portal as Hex,
      d.tokenPortal as Hex,
      sweep.operationExecutor,
    )!
    const runtime = await bundle.refundRuntime(tuple, sweep.operationExecutor)
    const escrowNotes = (await runtime.candidates({ fresh: false })).candidates.filter(
      (c) => c.kind === "escrow-note",
    )
    expect(escrowNotes).toHaveLength(links.length)
    const refundedNote = escrowNotes[0]!
    const call = buildMigrationExecutorCall({
      executor: EthAddress.fromString(route.executor),
      recipientCommitment: `0x${"1".padStart(64, "0")}`,
    })
    const built = await runtime.build(
      { kind: "escrow-note", ids: [refundedNote.id] },
      {
        executor: call.executor.toString(),
        userPayload: `0x${call.userPayload.toString("hex")}`,
        relayerPayload: `0x${call.relayerPayload.toString("hex")}`,
      },
    )
    const refunder = createWalletClient({
      chain: foundry,
      transport: http(L1_URL),
      account: privateKeyToAccount(REFUNDER_KEY),
    })
    const hash = await refunder.sendTransaction({
      to: built.operation.target as Address,
      data: built.operation.calldata as Hex,
    })
    expect((await publicClient.waitForTransactionReceipt({ hash })).status).toBe("success")

    // Only the refunded link reads as refunded, and its note is no longer a candidate.
    const refundedLink = links.find((link) => link.escrow === refundedNote.owner)!
    expect(await bundle.refundedLinks(tuple)).toEqual([refundedLink.row.txHash])
    const left = (await runtime.candidates({ fresh: true })).candidates
    expect(left.map((c) => c.id)).toEqual([escrowNotes[1]!.id])
    // The snapshot answered every node read but the predicted fees, which fall back to the current fees.
    expect(Object.keys(bundle.nodeErrors())).toEqual(["aztec_getPredictedMinFees"])
  })
})
