import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { writeFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type {
  MigrationFundingBatch,
  OxideEnvTuple,
  SourceRefundRuntime,
} from "@obsidion/core/types"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { dist } from "@obsidion/generation-v5/check"
import { BroadcasterContract, getBroadcasterArtifact } from "@obsidion/sdk"
import { buildMigrationExecutorCall } from "@oxide/oxide-lib/migration_executor.js"
import { createWalletClient, http, type Address, type Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { migrationRouteFor } from "../../../sdk/src/services/FrozenRefundMigrationRuntime.js"
import {
  FrozenMetadataMigrationSource,
  selectFrozenBatch,
} from "../../../sdk/src/services/FrozenMetadataMigrationSource.js"
import { ApprovalSavedError } from "../../../sdk/src/services/metadataMigration.js"
import { frozenRuntimeFromSourceGeneration } from "../../../sdk/src/services/sourceGenerationRuntime.js"
import { SipaSelfResolver } from "../../../sdk/src/services/sipaSelfResolve.js"
import { selfSipaResolverKeys } from "../../src/oxide/oxideAccountKeys"
import { SoftwareWebauthnKey } from "../../../sdk/test/utils/softwareWebauthn.js"
import type { OxideTokenSandbox } from "../../../sdk/test/utils/oxideTokenSandbox.js"
import {
  deployMigrationExecutorFeature,
  deployMigrationSweep,
  ETH_USD_FEED,
  installEthUsdFeed,
  migrationDestination,
  setupMigrationSandbox,
} from "./metadataMigration/fixture"
import { startV5Bundle, type V5Bundle } from "./metadataMigration/v5Bundle"
import { fundAndFreezeV5Source, startV5Source, type V5Source } from "./metadataMigration/v5Runner"

/**
 * What the v5 bundle reads from its PXE while an account migrates or withdraws a frozen source that
 * holds many notes, deposits and payment link escrows. The bundle reads each owner's frozen notes
 * once per session and checks their refund nullifiers on L1 at every read.
 *
 * The bundle under test is `generation-v5/dist/`, or `V5_BUNDLE_AFTER`. `V5_BUNDLE_BEFORE` names
 * another bundle to compare: it reads the same frozen source in its own page, must list the same
 * funds, and is held to no read count. Each phase logs its wall time, its PXE simulations by
 * selector and its node calls; `V5_READS_REPORT` names a file for them.
 *
 * Needs `aztec start --local-network`, the v5 runner artifact (`GH_TOKEN` or
 * `MIGRATION_SOURCE_ARTIFACTS`), and the built v5 wallet checkout that `build:bundle` leaves at
 * `generation-v5/.source` (or `GENERATION_V5_SOURCE`), which makes the payment links. Run with
 * `pnpm test:e2e:v5-reads`.
 */
const L1_URL = process.env.SANDBOX_L1_RPC_URL ?? "http://localhost:8545"
const V5_CONTRACTS = { network: "sandbox", contracts: {} }
const E18 = 10n ** 18n
const DEPOSITS = [50n * E18, 20n * E18, 30n * E18] as const
const OWN_NOTES = { amount: 250n * E18, notes: Number(process.env.V5_OWN_NOTES ?? 25) }
const ESCROWS = Number(process.env.V5_ESCROWS ?? 9)
const ESCROW_AMOUNT = 5n * E18
/**
 * The PXE reads of frozen notes: an escrow's `enumerate_owned_notes` on the v5 token (NO_FROM), and
 * the account's own, which runs through its entrypoint.
 */
const NOTE_READS = ["0xc49ae7f1", "0x37c455b8"]
const V5_SOURCE =
  process.env.GENERATION_V5_SOURCE ??
  fileURLToPath(new URL("../../../generation-v5/.source", import.meta.url))
/** Anvil account 7 sends the test's refunds to the frozen portal, as a relayer would. */
const REFUNDER_KEY = "0x4bbbf85ce3377467afe5d46f804f221813b2bb87f24d81f60f1fcdbf7cbf4356"

type Phase = { phase: string; ms: number } & ReturnType<V5Bundle["reads"]["snapshot"]>
type Row = Record<string, unknown>

const UNDER_TEST = { name: "after", dist: process.env.V5_BUNDLE_AFTER ?? dist }
const VARIANTS = [
  ...(process.env.V5_BUNDLE_BEFORE ? [{ name: "before", dist: process.env.V5_BUNDLE_BEFORE }] : []),
  UNDER_TEST,
]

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

const enumerations = (bundle: V5Bundle) => {
  const { bySelector } = bundle.reads.snapshot()
  return NOTE_READS.reduce((sum, selector) => sum + (bySelector[selector] ?? 0), 0)
}

/** `step`'s rejection, or a failure when it resolves. */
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
  afterAll(async () => {
    for (const bundle of bundles) await bundle.close().catch(() => {})
    await v5?.stop().catch(() => {})
    await sandbox?.wallet.stop()
  })

  it("reads each owner's frozen notes once per session and drops what L1 refunded", async () => {
    const { publicClient, relayerWallet, l1Deployment: d } = sandbox.oxideStack
    const sweep = await deployMigrationSweep(sandbox)
    const passkey = new SoftwareWebauthnKey()
    const secretKey = Fr.random().toString()
    const profile = { network: V5_CONTRACTS.network, contracts: V5_CONTRACTS }
    v5 = await startV5Source({ l1RpcUrl: L1_URL, underlying: d.testToken })
    await installEthUsdFeed(sandbox)

    // A page that only derives the account's v5 address; it opens no session.
    const deriving = await startV5Bundle({
      dist: UNDER_TEST.dist,
      nodeUrl: v5.nodeUrl,
      l1RpcUrl: L1_URL,
      enclaveUrl: v5.tuple.enclaveUrl!,
      passkey,
      deposits: async () => [],
    })
    const address = await deriving.accountAddress({ secretKey, ...profile })
    await deriving.close()

    // One more link than `ESCROWS`, whose row first carries a wrong fallback secret: no read can
    // rebuild its escrow until the row is corrected.
    const links = makeLinks(v5.start.rollupVersion, ESCROWS + 1)
    const owner = AztecAddress.fromStringUnsafe(address)
    const frozen = await fundAndFreezeV5Source(v5, {
      l1RpcUrl: L1_URL,
      l1: relayerWallet,
      owner,
      destinationRollup: (
        await sandbox.node.getNodeInfo()
      ).l1ContractAddresses.rollupAddress.toString() as Address,
      deposits: DEPOSITS,
      notes: [
        { owner, ...OWN_NOTES },
        ...links.map((link) => ({
          owner: AztecAddress.fromStringUnsafe(link.escrow),
          amount: ESCROW_AMOUNT,
          notes: 1,
        })),
      ],
    })
    expect(frozen.senders).toHaveLength(1)
    // The account's wallet finds the seeded notes only with their sender, which the bundle
    // registers as the deployment's FPC.
    const tuple: OxideEnvTuple = { ...v5.tuple, fpcBeneficiary: frozen.senders[0]! }
    const corrected = links.at(-1)!.row
    const rowsOf = new Map<string, Row[]>()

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
    expect(route).toBeDefined()
    const destination = migrationDestination(sandbox, sweep)
    const context = {
      client: publicClient,
      wallet: sandbox.wallet,
      owner: relayerWallet.account!.address,
      destination,
      selfResolver: new SipaSelfResolver(selfSipaResolverKeys(new Fr(123456n))),
      token: sandbox.tokenContract,
      broadcaster: BroadcasterContract.at(
        AztecAddress.fromStringUnsafe(sandbox.withdrawal.tuple!.l2Broadcaster!),
        await getBroadcasterArtifact(),
        sandbox.wallet,
      ),
      registered: { user: sandbox.accounts[0]!.getAddress() } as never,
    }

    const results: Record<string, Phase[]> = {}
    const pages: Record<string, V5Bundle> = {}
    const runtimes: Record<string, SourceRefundRuntime> = {}
    const summaries: Record<string, unknown> = {}
    const selections: Record<string, string[]> = {}

    /** A new page, with its own PXE, on the account's session. */
    const openPage = async (variant: { name: string; dist: string }, label: string) => {
      // The approval pass stops each build once its challenge is signed, as the wallet's saved
      // signer does.
      const approvals = new Set<string>()
      const signer = Object.create(passkey, {
        sign: {
          value: async (challenge: Buffer) => {
            const key = challenge.toString("hex")
            if (page.approvalPass && approvals.has(key)) throw new Error("APPROVAL_SAVED")
            const signed = await passkey.sign(challenge)
            approvals.add(key)
            if (page.approvalPass) throw new Error("APPROVAL_SAVED")
            return signed
          },
        },
      }) as SoftwareWebauthnKey
      const rows = links.slice(0, -1).map((link) => link.row)
      rows.push({ ...corrected, fallbackSecret: Fr.random().toString() })
      const bundle = await startV5Bundle({
        dist: variant.dist,
        nodeUrl: v5!.nodeUrl,
        l1RpcUrl: L1_URL,
        enclaveUrl: tuple.enclaveUrl!,
        passkey: signer,
        deposits: async () => frozen.descriptors,
        paylinkRows: async () => rows,
      })
      bundles.push(bundle)
      const phases: Phase[] = (results[label] ??= [])
      const measure = async <T>(phase: string, step: () => Promise<T>) => {
        bundle.reads.reset()
        const start = performance.now()
        const out = await step()
        phases.push({
          phase,
          ms: Math.round(performance.now() - start),
          ...bundle.reads.snapshot(),
        })
        console.log(`[${label}] ${JSON.stringify(phases.at(-1))}`)
        return out
      }
      rowsOf.set(label, rows)
      const page = { bundle, rows, measure, approvalPass: false }
      await measure("open", () =>
        bundle.open({ secretKey, l1ChainId: foundry.id, ...profile, proverEnabled: false }),
      )
      return page
    }

    // A rejected read is not kept: the next read reads the PXE again and lists every fund.
    const retry = await openPage(UNDER_TEST, "after: outage")
    retry.bundle.outage("/node")
    await retry.measure("frozenSummary during a node outage", async () =>
      expect(await rejection(retry.bundle.frozenSummary(tuple))).toBeDefined(),
    )
    retry.bundle.outage(undefined)
    const retried = await retry.measure("frozenSummary after the outage", () =>
      retry.bundle.frozenSummary(tuple),
    )
    /** Enumerations of one cold read of every owner. */
    const coldRound = enumerations(retry.bundle)
    expect(coldRound).toBeGreaterThanOrEqual(ESCROWS + 1)
    await retry.bundle.close()

    for (const variant of VARIANTS) {
      const page = await openPage(variant, variant.name)
      const { bundle, measure } = page
      const underTest = variant === UNDER_TEST
      // Concurrent reads share one PXE read of each owner.
      const [boot, concurrent] = await measure("frozenSummary x2 concurrently (boot)", () =>
        Promise.all([bundle.frozenSummary(tuple), bundle.frozenSummary(tuple)]),
      )
      expect(concurrent).toEqual(boot)
      expect(boot).toEqual(retried)
      summaries[variant.name] = boot
      if (underTest) expect(enumerations(bundle)).toBe(coldRound)
      await measure("frozenSummary (again)", () => bundle.frozenSummary(tuple))
      if (underTest) expect(enumerations(bundle)).toBe(0)

      const generation = await measure("refundRuntime", () =>
        bundle.refundRuntime(tuple, destination.operationExecutor),
      )
      runtimes[variant.name] = generation
      pages[variant.name] = bundle
      const runtime = frozenRuntimeFromSourceGeneration(
        {
          ...generation,
          build: async (...args) => {
            try {
              return await generation.build(...args)
            } catch (error) {
              if (String(error).includes("APPROVAL_SAVED")) throw new ApprovalSavedError()
              throw error
            }
          },
        },
        undefined,
        { route, client: publicClient },
      )
      const saved = new Map<string, MigrationFundingBatch>()
      let approvalEnd: Phase | undefined
      const source = new FrozenMetadataMigrationSource({
        ...context,
        batches: {
          get: async (id) => saved.get(id),
          set: async (id, batch) => void saved.set(id, batch),
        },
        runtime,
        destinationAsset: d.testToken,
        approvalPass: async (step) => {
          page.approvalPass = true
          try {
            return await step()
          } finally {
            page.approvalPass = false
          }
        },
      })
      const prepareStart = performance.now()
      await measure("prepareRemaining (approval and proving passes)", () =>
        source.prepareRemaining({
          onApproval: async (approved, total) => {
            if (approved === total && total > 0 && !approvalEnd)
              approvalEnd = {
                phase: "  of which the approval pass",
                ms: Math.round(performance.now() - prepareStart),
                ...bundle.reads.snapshot(),
              }
          },
        }),
      )
      if (approvalEnd) results[variant.name]!.push(approvalEnd)
      if (underTest) expect(enumerations(bundle)).toBe(0)
      const batches = [...saved.values()].filter((batch) => !batch.abandoned)
      expect(batches.length).toBeGreaterThanOrEqual(3)
      console.log(`[${variant.name}] ${batches.length} batches`)
      selections[variant.name] = batches.flatMap((batch) => batch.sourceSelection!).sort()

      // `refundTo`'s reads: the first scan fresh, each later one from memory, a build per batch.
      await measure("refundTo reads (every batch)", async () => {
        const taken = new Set<string>()
        for (let fresh = true; ; fresh = false) {
          const { candidates, waiting: _, ...limits } = await runtime.candidates({ fresh })
          const batch = selectFrozenBatch({
            ...limits,
            candidates: candidates.filter((c) => !taken.has(c.id)),
            minimumAmount: WITHDRAW_RELAYER_TIP + 1n,
          })
          if (!batch) return
          await runtime.build(batch, relayerWallet.account!.address, WITHDRAW_RELAYER_TIP)
          batch.ids.forEach((id) => taken.add(id))
        }
      })
      if (underTest) expect(enumerations(bundle)).toBe(0)
    }

    // Every bundle reads the same funds.
    const listed = async (name: string, fresh: boolean) =>
      (await runtimes[name]!.candidates({ fresh })).candidates
        .map(({ id, amount, kind }) => `${kind}:${id}:${amount}`)
        .sort()
    const names = VARIANTS.map((v) => v.name)
    const first = await listed(UNDER_TEST.name, false)
    expect(first.filter((c) => c.startsWith("note:"))).toHaveLength(OWN_NOTES.notes)
    expect(first.filter((c) => c.startsWith("escrow-note:"))).toHaveLength(ESCROWS)
    expect(first.filter((c) => c.startsWith("frozen-deposit:"))).toHaveLength(DEPOSITS.length)
    for (const name of names) {
      expect(await listed(name, false)).toEqual(first)
      expect(summaries[name]).toEqual(summaries[UNDER_TEST.name])
      expect(selections[name]).toEqual(selections[UNDER_TEST.name])
    }

    // Refund a batch of the account's notes and one escrow's note on L1.
    const refunder = createWalletClient({
      chain: foundry,
      transport: http(L1_URL),
      account: privateKeyToAccount(REFUNDER_KEY),
    })
    const all = (await runtimes[UNDER_TEST.name]!.candidates({ fresh: false })).candidates
    const refunds = [
      all.filter((c) => c.kind === "note").slice(0, 10),
      all.filter((c) => c.kind === "escrow-note").slice(0, 1),
    ]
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
    for (const [i, picked] of refunds.entries()) {
      const built = await runtimes[UNDER_TEST.name]!.build(selectionOf(picked), executorCall(i))
      const hash = await refunder.sendTransaction({
        to: built.operation.target as Address,
        data: built.operation.calldata as Hex,
      })
      expect((await publicClient.waitForTransactionReceipt({ hash })).status).toBe("success")
    }
    const refundedIds = refunds.flat().map((c) => c.id)
    const unrefunded = first.filter((c) => !refundedIds.includes(c.split(":")[1]!))

    // The refunded notes drop out of the same session's candidates and builds, with no PXE read.
    for (const name of names) {
      const bundle = pages[name]!
      const runtime = runtimes[name]!
      const phases = results[name]!
      const underTest = name === UNDER_TEST.name
      expect(await runtime.refunded(refundedIds)).toBe(true)
      for (const fresh of [false, true]) {
        bundle.reads.reset()
        const start = performance.now()
        expect(await listed(name, fresh)).toEqual(unrefunded)
        phases.push({
          phase: `candidates after the L1 refund (fresh: ${fresh})`,
          ms: Math.round(performance.now() - start),
          ...bundle.reads.snapshot(),
        })
        if (underTest) expect(enumerations(bundle)).toBe(0)
      }
      bundle.reads.reset()
      for (const [i, picked] of refunds.entries())
        expect(
          String(await rejection(runtime.build(selectionOf(picked), executorCall(i)))),
        ).toMatch(/no longer refundable/)
      const left = all.filter((c) => c.kind === "note" && !refundedIds.includes(c.id)).slice(0, 10)
      expect((await runtime.build(selectionOf(left), executorCall(9))).amount).toBe(
        String(left.reduce((sum, c) => sum + BigInt(c.amount), 0n)),
      )
      if (underTest) expect(enumerations(bundle)).toBe(0)
      const summary = (await bundle.frozenSummary(tuple)) as Record<string, string | number>
      const was = summaries[name] as Record<string, string | number>
      const refunded = (kind: string) =>
        refunds
          .flat()
          .filter((c) => c.kind === kind)
          .reduce((sum, c) => sum + BigInt(c.amount), 0n)
      expect(BigInt(summary.notes!)).toBe(BigInt(was.notes!) - refunded("note"))
      expect(BigInt(summary.links!)).toBe(BigInt(was.links!) - refunded("escrow-note"))
    }

    // A corrected payment link row finds its escrow on the next read. Soft, so the report prints.
    for (const name of names) {
      const bundle = pages[name]!
      const rows = rowsOf.get(name)!
      rows[rows.length - 1] = corrected
      bundle.reads.reset()
      const start = performance.now()
      const summary = (await bundle.frozenSummary(tuple)) as Record<string, string | number>
      const escrowNotes = (await listed(name, true)).filter((c) => c.startsWith("escrow-note:"))
      results[name]!.push({
        phase: "frozenSummary + fresh candidates after a corrected link row",
        ms: Math.round(performance.now() - start),
        ...bundle.reads.snapshot(),
      })
      expect
        .soft(BigInt(summary.links!), `${name}: summary links after the corrected row`)
        .toBe(BigInt(ESCROWS) * ESCROW_AMOUNT)
      expect
        .soft(escrowNotes, `${name}: escrow notes after the corrected row`)
        .toHaveLength(ESCROWS)
    }

    console.log(JSON.stringify({ results, summaries }, null, 2))
    if (process.env.V5_READS_REPORT)
      await writeFile(process.env.V5_READS_REPORT, JSON.stringify({ results, summaries }, null, 2))
  })
})
