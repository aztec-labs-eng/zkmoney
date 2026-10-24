import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest"
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { createAztecNodeClient } from "@aztec-labs/aztec.js/node"
import { createAztecNodeDebugClient } from "@aztec-labs/stdlib/interfaces/client"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AZTEC_NODE_URL } from "@obsidion/core/constants"
import { BroadcasterContract, bootstrapKeyProof, getBroadcasterArtifact } from "@obsidion/sdk"
import { MigrationExecutorAbi, setResolverOperator } from "@oxide/l1-contracts"
import { createWalletClient, erc20Abi, getContractAddress, http, keccak256, toBytes, toHex, type Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import {
  MetadataMigrationService,
  type MetadataMigrationSource,
} from "../../../sdk/src/services/MetadataMigrationService.js"
import {
  createLocalMetadataMigrationSource,
  frozenSourceSummary,
} from "../../../sdk/src/services/FrozenRefundMigrationRuntime.js"
import { FrozenMetadataMigrationSource } from "../../../sdk/src/services/FrozenMetadataMigrationSource.js"
// The harness's copy, which holds the immutables of the token it published.
import { TokenService } from "../../../sdk/src/services/TokenService.js"
import { frozenRuntimeFromSourceGeneration } from "../../../sdk/src/services/sourceGenerationRuntime.js"
import { SipaSelfResolver } from "../../../sdk/src/services/sipaSelfResolve.js"
import { deriveStealthKey, selfSipaResolverKeys } from "../../src/oxide/oxideAccountKeys"
import { EcdsaK256AlphaAuthProvider } from "../../../sdk/src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { buildClaimSponsorPayload } from "../../../sdk/src/feePaymentMethod/index.js"
import { readRecordUpdateResult } from "@oxide/oxide-client/record_update.js"
import { claimFpcSponsoredFee } from "../../../sdk/src/feePaymentMethod/claimFpcBatchGas.js"
import { readPortalDeposits } from "../../../sdk/src/services/sipaChain.js"
import { readSweepEvents } from "../../../sdk/test/utils/sipaSweeps.js"
import {
  migrationDepositCalls,
  resolveMigrationDeposit,
} from "../../../sdk/src/services/migrationDeposit.js"
import { waitForSandboxL1ToL2Message } from "../../../sdk/src/utils/helper.js"
import { SoftwareWebauthnKey } from "../../../sdk/test/utils/softwareWebauthn.js"
import { setupAdditionalPXE } from "../../../sdk/test/utils/helper.js"
import type { OxideTokenSandbox } from "../../../sdk/test/utils/oxideTokenSandbox.js"
import {
  byAnyEntry,
  fixtureRail,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  nameClaimGate,
  openRailSpec,
  setupClaimFPC,
  TEST_RAIL_REGISTRATION_BROADCAST,
} from "../../../sdk/test/utils/claimFpcFixture.js"
import { MetadataMigrationController } from "../../src/core/migration/MetadataMigrationController"
import { MigrationFundingStore } from "../../src/core/migration/MigrationFundingStore"
import {
  deployMigrationFeature,
  deployMigrationSweep,
  METADATA_DOMAIN_KEY,
  migrationDestination,
  recordUpdateSigner,
  registerMigrationIdentity,
  userOperationCost,
  sandboxDepositRail,
  setupMigrationSandbox,
} from "./metadataMigration/fixture"
import { MigrationRelayer } from "./metadataMigration/migrationRelayer"
import { replaceMetadataRegistry } from "./metadataMigration/registry"
import { createPasskeyUsers, FROZEN_NOTES, prepareFrozenMetadataSource } from "./metadataMigration/frozenSource"
import type { SourceChain } from "./metadataMigration/liveSource"
import { prepareV5FrozenSource, type V5FrozenSource } from "./metadataMigration/v5Source"

/**
 * Metadata migration through the wallet's durable controller and Oxide's relayer: the bootstrap broadcast of the
 * account's passkey-signed record update, its NamePortal attestation, the registered subscription, the destination
 * receipt, and a further sponsored transaction. The relayer and the controller restart during settlement.
 *
 * `compatible` keeps the destination record; `absent` starts from an empty destination registry. Neither has a
 * source, so it moves and deposits nothing. `frozen-source` freezes a second portal on the same rollup once its two
 * notes and an unspent deposit are proven, and before a checkpoint absorbs one more deposit; it spends the first
 * deposit on L2 after the freeze, and refunds the notes and each deposit into ordinary DepositSIPAs, the unprocessed one
 * through the L1 Inbox. `frozen-deposits` freezes a portal holding only deposits.
 *
 * Needs `aztec start --local-network` and the sandbox relayer runtime with its test signer (`pnpm build:test` in
 * packages/tooling/sandbox-env/oxide-relayer); run via `pnpm test:e2e:metadata-settlement`, with
 * `METADATA_FROZEN_SOURCE=1` for the frozen-source case after `pnpm --filter @obsidion/oxide-build
 * build:refund-circuits`. `two-rollup-frozen` puts that frozen portal on another rollup: set `METADATA_SOURCE_NODE_URL`
 * to the source rollup's node, and `AZTEC_NODE_URL` and `AZTEC_NODE_ADMIN_URL` to the destination's, two local
 * networks on one anvil (`destinationRollup.sh` in sandbox-env).
 *
 * `v5-frozen` (`METADATA_V5_SOURCE=1`) migrates from the Oxide v5 release on Aztec 5.2.0. Oxide's pinned source runner
 * runs it on the sandbox's anvil, and the web wallet's v5 bundle (`@obsidion/generation-v5`, built or fetched) reads
 * and refunds it in a headless browser. The test makes two deposits for the account's v5 address, which the freeze
 * archive holds. The runner artifact comes from Oxide's private `migration-sources` release through the GitHub REST
 * API, with `GH_TOKEN` or `GITHUB_TOKEN`, or from `MIGRATION_SOURCE_ARTIFACTS`.
 */

const SOURCE_NODE_URL = process.env.METADATA_SOURCE_NODE_URL
const MODES = SOURCE_NODE_URL
  ? (["two-rollup-frozen"] as const)
  : process.env.METADATA_V5_SOURCE === "1"
    ? (["v5-frozen"] as const)
  : process.env.METADATA_FROZEN_SOURCE === "1"
    ? (["frozen-source", "frozen-deposits"] as const)
    : (["compatible", "absent"] as const)
/** Anvil account 3: the destination record's resolver operator. */
const DESTINATION_RESOLVER_KEY =
  "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6"
const L1_URL = process.env.SANDBOX_L1_RPC_URL ?? "http://localhost:8545"

/** The frozen source's rollup, read through its own test wallet: another node on the same L1. */
async function sourceRollupChain(nodeUrl: string): Promise<SourceChain> {
  const node = createAztecNodeClient(nodeUrl)
  const { rollupVersion } = await node.getNodeInfo()
  const chain = await setupAdditionalPXE(node, `pxe-source-${Date.now()}`)
  return { ...chain, node, nodeUrl, rollupVersion: BigInt(rollupVersion) }
}

async function until<T>(read: () => Promise<T | undefined>, timeout = 180_000): Promise<T> {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const value = await read()
    if (value !== undefined) return value
    await new Promise((done) => setTimeout(done, 500))
  }
  throw new Error("Timed out waiting for metadata settlement")
}

describe("metadata migration through the real relayer", () => {
  let sandbox: OxideTokenSandbox
  let sweep: Awaited<ReturnType<typeof deployMigrationSweep>>
  let relayer: MigrationRelayer | undefined
  let sourceWallet: SourceChain["wallet"] | undefined
  let v5Source: V5FrozenSource | undefined
  beforeAll(async () => {
    sandbox = await setupMigrationSandbox(MODES[0] === "v5-frozen")
    sweep = await deployMigrationSweep(sandbox)
  })
  afterEach(async () => {
    await relayer?.stop()
    relayer = undefined
    await sourceWallet?.stop()
    sourceWallet = undefined
    await v5Source?.stop()
    v5Source = undefined
  })
  afterAll(async () => {
    await sandbox?.wallet.stop()
  })

  it.each(MODES)("resumes %s migration and executes a recurring sponsored transaction", async (mode) => {
    const { wallet, accounts, sponsoredFeePaymentMethod, oxideStack } = sandbox
    const { publicClient, relayerWallet, l1Deployment: d } = oxideStack
    const admin = accounts[0]!
    const sourceChain = mode === "two-rollup-frozen" ? await sourceRollupChain(SOURCE_NODE_URL!) : undefined
    sourceWallet = sourceChain?.wallet
    // One secret and passkey: the account on the destination, and its own address on Aztec v5.
    const keys = { secret: Fr.random(), passkey: new SoftwareWebauthnKey(), other: new SoftwareWebauthnKey() }
    const v5Keys = mode === "v5-frozen" ? keys : undefined
    const [user, sourceUser] =
      mode === "frozen-source" || mode === "frozen-deposits" || sourceChain || v5Keys
        ? await createPasskeyUsers(sourceChain ? [sandbox, sourceChain] : [sandbox], keys)
        : [await wallet.createObsidionAccount(Fr.random(), new EcdsaK256AlphaAuthProvider(Fr.random().toBuffer()))]
    const broadcasterAddress = sandbox.withdrawal.tuple!.l2Broadcaster!
    const broadcaster = BroadcasterContract.at(
      AztecAddress.fromStringUnsafe(broadcasterAddress),
      await getBroadcasterArtifact(),
      wallet,
    )
    const resolver = new SipaSelfResolver(selfSipaResolverKeys(new Fr(123456n)))
    const operator = (registry: Hex, client = relayerWallet) =>
      setResolverOperator(client, publicClient, registry, {
        publicKey: deriveStealthKey(new Fr(654321n)).publicKey,
        l2Address: admin.getAddress().toString() as Hex,
        url: "http://localhost:9999",
        oxidePortal: d.forwardingTable,
      })
    await operator(d.accountMetadataRegistry)
    const bootstrapKey = toHex(Fr.random().toBigInt(), { size: 32 })
    const nameHash = keccak256(toBytes(`settlement-${mode}-${Date.now()}`))
    const oldRecord = {
      l2Address: admin.getAddress().toString() as Hex,
      rollupVersion: sandbox.rollupVersion,
      publicKey: deriveStealthKey(new Fr(777777n)).publicKey,
      resolverOperator: relayerWallet.account!.address,
    }
    const { owner } = await registerMigrationIdentity(sandbox, {
      bootstrapKey,
      nameHash,
      record: oldRecord,
    })
    if (mode === "absent") {
      await replaceMetadataRegistry(sandbox, owner)
      await operator(d.accountMetadataRegistry)
    }
    const destinationResolver = createWalletClient({
      chain: foundry,
      transport: http(L1_URL),
      account: privateKeyToAccount(DESTINATION_RESOLVER_KEY),
    })
    await operator(d.accountMetadataRegistry, destinationResolver)
    const deployedIdentity = {
      nameRegistry: d.nameRegistry,
      accountFactory: d.accountFactory!,
      accountImplementation: getContractAddress({ from: d.accountFactory!, nonce: 1n }),
      domainOwnerKey: METADATA_DOMAIN_KEY,
    }
    const fpc = await setupClaimFPC(
      wallet,
      admin,
      sponsoredFeePaymentMethod,
      await makeTestClaimFpcConfig(
        [
          {
            name: TEST_RAIL_REGISTRATION_BROADCAST,
            gate: "nameClaim",
            entries: [byAnyEntry()],
            maxTx: 1,
            refillPeriodSeconds: 0n,
          },
          openRailSpec({ gate: "registration", maxTx: 10 }),
        ],
        { namePortalAddress: d.namePortal, deployedIdentity },
      ),
    )
    const bootstrapRail = fixtureRail(fpc, TEST_RAIL_REGISTRATION_BROADCAST)
    const registeredRail = fpc.rails[1]!
    const { witness } = await makeNameClaimWitness(
      user.getAddress(),
      toBytes(nameHash),
      bootstrapKey,
      deployedIdentity,
    )
    const signer = await recordUpdateSigner(sandbox, owner)
    const commonFpc = {
      fpcAddress: fpc.fpcAddress,
      fpcArtifact: fpc.fpcArtifact,
      user: user.getAddress(),
    }
    const registered = { ...commonFpc, railId: registeredRail.railId, policy: registeredRail.policy }
    const destination = migrationDestination(sandbox, sweep)
    const context = {
      client: publicClient,
      wallet,
      owner,
      destination,
      selfResolver: resolver,
      token: sandbox.tokenContract,
      tokenService: sandbox.tokenService,
      broadcaster,
      registered,
      ...sandboxDepositRail(sandbox, {
        wallet,
        recipient: user.getAddress(),
        recoveryAccount: owner,
        masterNullifierHidingKey: (
          await (await user.makeDepositSpendMetadataResolver())(user.getAddress())
        ).masterNullifierHidingKey as never,
        stealthSecret: new Fr(123456n),
      }),
    }
    const dir = await mkdtemp(join(tmpdir(), "wallet-metadata-settlement-"))
    const file = (key: string) => join(dir, encodeURIComponent(key))
    const storage = {
      getItem: async (key: string) => readFile(file(key), "utf8").catch(() => null),
      setItem: async (key: string, value: string) => writeFile(file(key), value),
    }
    const batches = new MigrationFundingStore(storage, "funding")
    const savedBatches = async () => {
      const ids = (await readdir(dir))
        .map(decodeURIComponent)
        .filter((key) => key.startsWith("funding/"))
        .map((key) => key.slice("funding/".length))
      return new Map(await Promise.all(ids.map(async (id) => [id, (await batches.get(id))!] as const)))
    }
    const frozenSource =
      mode === "frozen-source" || mode === "frozen-deposits" || sourceChain
        ? await prepareFrozenMetadataSource(
            sandbox,
            sourceUser ?? user,
            sourceChain,
            mode === "frozen-deposits" ? "deposits" : "notes",
          )
        : undefined
    if (v5Keys) v5Source = await prepareV5FrozenSource(sandbox, v5Keys)
    const sourceFunds = frozenSource ?? v5Source
    const sourceBalance = () =>
      publicClient.readContract({
        address: d.testToken,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [sourceFunds!.tuple.portal as Hex],
      })
    const sourceBefore = sourceFunds && (await sourceBalance())
    if (v5Source) {
      expect(await v5Source.portal.isFrozen()).toBe(true)
      expect(await v5Source.bundle.frozenSummary(v5Source.tuple)).toEqual({
        notes: "0",
        deposits: v5Source.descriptors.length,
        waiting: 0,
        waitingAmount: "0",
      })
    }
    if (frozenSource) {
      expect(await frozenSource.portal.isFrozen()).toBe(true)
      expect(frozenSource.notes.map(({ note }) => note.amount.toBigInt()).sort()).toEqual(
        mode === "frozen-deposits" ? [] : [...FROZEN_NOTES].sort(),
      )
    }
    // The destination's migration executor for the source portal: every refund deposits through it.
    const migration =
      sourceFunds && (await deployMigrationFeature(sandbox, sweep, sourceFunds.tuple.portal as Hex))
    // Each wallet restart rebuilds the source, service and controller from storage alone.
    const v5Runtime = async () =>
      frozenRuntimeFromSourceGeneration(await v5Source!.bundle.refundRuntime(v5Source!.tuple))
    const session = async () => {
      const source: MetadataMigrationSource | undefined = v5Source
        ? new FrozenMetadataMigrationSource({
            ...context,
            batches,
            runtime: await v5Runtime(),
            destinationAsset: d.testToken,
            migration: migration!,
          })
        : frozenSource
          ? await createLocalMetadataMigrationSource({
              ...context,
              account: user,
              source: { tuple: frozenSource.tuple, tokenService: frozenSource.tokenService },
              batches,
              teeSigner: frozenSource.signer,
              sourceChain: sourceChain && { wallet: sourceChain.wallet, account: sourceUser! },
              depositDescriptors: async () => frozenSource.descriptors,
              migration: migration!,
            })
          : undefined
      const service = new MetadataMigrationService({
        ...context,
        record: {
          ...oldRecord,
          l2Address: user.getAddress().toString() as Hex,
          publicKey: resolver.userPublicKey,
          resolverOperator: destinationResolver.account.address,
        },
        bootstrap: { ...commonFpc, railId: bootstrapRail.railId, policy: bootstrapRail.policy },
        nameClaim: async () => nameClaimGate(witness),
        registrationKeyProof: () => ({
          nameHash: toBytes(nameHash),
          ...bootstrapKeyProof(BigInt(bootstrapKey)),
        }),
        recordPasskey: signer.passkey,
        signRecordUpdate: signer.sign,
        source: source ?? {
          identity: "registered-without-source-funds",
          state: async () => "empty",
          recoverRemaining: async () => {},
          remainingComplete: async () => true,
        },
      })
      return { source, service }
    }
    let { source: migrationSource, service } = await session()
    const restartWallet = async () => {
      ;({ source: migrationSource, service } = await session())
      const restarted = new MetadataMigrationController(storage, service, "migration")
      await restarted.load()
      return restarted
    }
    relayer = await MigrationRelayer.start({
      deployment: {
        label: "destination",
        portal: d.tokenPortal,
        l2Token: sandbox.tokenContract.address.toString(),
        token: d.testToken,
        rollupVersion: sandbox.rollupVersion,
        nameRegistry: d.nameRegistry,
        accountMetadataRegistry: d.accountMetadataRegistry,
        sipaFactory: d.sipaFactory,
        l2Broadcaster: broadcasterAddress,
        plainWithdrawalExecutor: d.plainWithdrawalExecutor,
        ...sweep,
      },
      // The record update pays no payout, so only a relayer without the profit floor runs it.
      allowUnprofitable: true,
    })
    const deposits = {
      ...context,
      node: wallet.node,
      recipient: user.getAddress(),
      recoveryAccount: owner,
    }
    let controller = new MetadataMigrationController(storage, service, "migration")
    await controller.advance(true)
    expect(controller.getSnapshot()?.error).toBeUndefined()
    expect(controller.getSnapshot()?.bootstrapTx).toBeDefined()
    // Both the relayer and the wallet restart between publication and settlement.
    await relayer.restart()
    controller = await restartWallet()
    // The relayer runs the record update; its name notification leads to the subscription.
    const debug = createAztecNodeDebugClient(AZTEC_NODE_URL)
    await until(async () => {
      const record = await controller.advance()
      if (record?.phase === "needsAttention") throw new Error(record.error)
      if (record?.subscriptionTx) return true
      // Blocks that take in the notification's L1-to-L2 message.
      await debug.warpL2TimeAtLeastBy(1).catch(() => {})
      return undefined
    }, 600_000)
    const plan = JSON.parse(controller.getSnapshot()!.plan!) as { fromBlock: string; recordUpdate: string }
    const { update } = JSON.parse(plan.recordUpdate, (_, v) =>
      v && typeof v === "object" && "bigint" in v ? BigInt(v.bigint) : v,
    )
    expect(
      await readRecordUpdateResult(publicClient, update, { fromBlock: BigInt(plan.fromBlock) }),
    ).toMatchObject({ status: "succeeded", recordHeld: true })
    expect(await userOperationCost(sandbox, update.userOpHash, BigInt(plan.fromBlock))).toBe(0n)
    expect(controller.getSnapshot()?.error).toBeUndefined()
    expect(controller.getSnapshot()?.subscriptionTx).toBeDefined()
    await relayer.restart()
    controller = await restartWallet()
    await controller.advance()
    if (migrationSource) {
      // The later batches sent by the time the first later refund executed on L1.
      let sentAtFirstRefund: string[] | undefined
      await until(async () => {
        const record = await controller.advance()
        if (record?.phase === "needsAttention") throw new Error(record.error)
        if (frozenSource && !sentAtFirstRefund) {
          const later = [...(await savedBatches())].filter(([id]) => id.startsWith("remaining"))
          for (const [, batch] of later) {
            const id = Fr.fromString(batch.sourceSelection![0]!)
            if (!batch.broadcastTx || !(await frozenSource.portal.isRefundNullifierSpent(id))) continue
            sentAtFirstRefund = later.filter(([, b]) => b.broadcastTx).map(([key]) => key).sort()
            break
          }
        }
        if (record?.phase === "done") return true
        for (const batch of (await savedBatches()).values()) {
          if (!batch.broadcastTx || batch.received) continue
          const { resolution } = await resolveMigrationDeposit(deposits, batch.day!, batch.nonce!)
          for (const deposit of await readPortalDeposits(
            publicClient,
            [d.tokenPortal as Hex],
            [resolution.recipientHash.toString() as Hex],
            BigInt(batch.fromBlock),
            await publicClient.getBlockNumber(),
          ))
            await waitForSandboxL1ToL2Message(wallet.node, Fr.fromString(deposit.key))
        }
        return undefined
      }, 900_000)
      expect(await migrationSource.remainingComplete()).toBe(true)
      const stored = await savedBatches()
      // Sent in a row: by the first later refund on L1, every later batch was sent; none waited for one.
      if (frozenSource)
        expect(sentAtFirstRefund).toEqual([...stored.keys()].filter((id) => id.startsWith("remaining")).sort())
      const remainders = [...stored.keys()].filter((key) => key.startsWith("remaining")).length
      expect(remainders).toBeGreaterThan(0)
      // No fee and no tip: the destination credits exactly what the source held.
      expect(await sandbox.tokenService.getBalance(user)).toBe(sourceFunds!.total)
      const migrated = (await publicClient.getContractEvents({
        address: migration!.executor,
        abi: MigrationExecutorAbi,
        eventName: "Migrated",
        fromBlock: 0n,
      } as never)) as unknown as { args: { migrated: bigint; relayerTip: bigint } }[]
      expect(migrated.reduce((sum, log) => sum + log.args.migrated, 0n)).toBe(sourceFunds!.total)
      expect(migrated.every((log) => log.args.relayerTip === 0n)).toBe(true)
      for (const batch of stored.values()) {
        // The executor deposited straight into the portal: no batch address was funded or swept.
        expect(await readSweepEvents(publicClient, batch.recipient as Hex, BigInt(batch.fromBlock))).toEqual([])
      }
      // A fresh device, holding only the account's keys, rebuilds the same balance from chain data alone.
      const device = await setupAdditionalPXE(wallet.node, `pxe-fresh-${Date.now()}`)
      try {
        const [fresh] = await createPasskeyUsers([{ wallet: device.wallet, node: wallet.node }], keys)
        expect(fresh!.getAddress().equals(user.getAddress())).toBe(true)
        for (const account of accounts) await device.wallet.registerSender(account.getAddress())
        const tokenService = await TokenService.create(device.wallet, fresh!, sandbox.tokenContract.address)
        const freshRail = sandboxDepositRail(sandbox, {
          wallet: device.wallet,
          tokenService,
          recipient: fresh!.getAddress(),
          recoveryAccount: owner,
          masterNullifierHidingKey: (
            await (await fresh!.makeDepositSpendMetadataResolver())(fresh!.getAddress())
          ).masterNullifierHidingKey as never,
          stealthSecret: new Fr(123456n),
        })
        for (const batch of stored.values()) expect(await freshRail.received(batch.recipient as Hex)).toBe(true)
        expect(await tokenService.getBalance(fresh!)).toBe(sourceFunds!.total)
      } finally {
        await device.wallet.stop()
      }
      expect(sourceBefore! - (await sourceBalance())).toBe(sourceFunds!.total)
      expect(await sourceFunds!.portal.isFrozen()).toBe(!!frozenSource || !!v5Source)
      if (v5Source) {
        const ids = [...stored.values()].flatMap((b) => b.sourceSelection ?? [])
        expect(await (await v5Runtime()).refunded(ids)).toBe(true)
        // A restarted wallet sees nothing left to migrate.
        expect(await v5Source.bundle.frozenSummary(v5Source.tuple)).toEqual({
          notes: "0",
          deposits: 0,
          waiting: 0,
          waitingAmount: "0",
        })
      }
      if (frozenSource) {
        for (const id of [...stored.values()].flatMap((b) => b.sourceSelection ?? []))
          expect(await frozenSource.portal.isRefundNullifierSpent(Fr.fromString(id))).toBe(true)
        // A restarted wallet sees nothing left to migrate.
        expect(
          await frozenSourceSummary({
            client: publicClient,
            wallet: sourceChain?.wallet ?? wallet,
            account: sourceUser ?? user,
            tuple: frozenSource.tuple,
            depositDescriptors: async () => frozenSource.descriptors,
          }),
        ).toEqual({
          notes: 0n,
          links: 0n,
          deposits: 0,
          waiting: 0,
          waitingAmount: 0n,
        })
      }
    }
    expect(controller.getSnapshot()).toMatchObject({ phase: "done", allowance: "registered" })
    if (!migrationSource) expect(await sandbox.tokenService.getBalance(user)).toBe(0n)
    // A further transaction through the registered rail proves the recurring allowance.
    const innerCalls = await migrationDepositCalls(
      deposits,
      await resolveMigrationDeposit(deposits, 2, 3),
    )
    await wallet.sendTx(await buildClaimSponsorPayload({ ...registered, innerCalls }), {
      from: NO_FROM,
      sendMessagesAs: user.getAddress(),
      additionalScopes: [user.getAddress()],
      fee: claimFpcSponsoredFee(registeredRail.policy, innerCalls),
    })
    expect((await service.observe(controller.getSnapshot()!)).recurringSponsorship).toBe(true)
  })
})
