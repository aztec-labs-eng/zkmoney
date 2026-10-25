import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest"
import { mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { createAztecNodeClient } from "@aztec-labs/aztec.js/node"
import { createAztecNodeDebugClient } from "@aztec-labs/stdlib/interfaces/client"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AZTEC_NODE_URL } from "@obsidion/core/constants"
import type { MigrationFundingBatch } from "@obsidion/core/types"
import { BroadcasterContract, bootstrapKeyProof, getBroadcasterArtifact } from "@obsidion/sdk"
import { SIPAAbi, setResolverOperator } from "@oxide/l1-contracts"
import { MigrationExecutorAbi, OxidePortalAbi } from "@oxide/l1-contracts/artifacts.js"
import { readRecordUpdateResult } from "@oxide/oxide-client/record_update.js"
import {
  createWalletClient,
  decodeFunctionData,
  erc20Abi,
  getContractAddress,
  http,
  keccak256,
  parseEventLogs,
  toBytes,
  toHex,
  type Hex,
} from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import {
  MetadataMigrationService,
  type MetadataMigrationSource,
} from "../../../sdk/src/services/MetadataMigrationService.js"
import {
  createLocalMetadataMigrationSource,
  frozenSourceSummary,
  migrationRouteFor,
  nextFrozenSelfRefund,
} from "../../../sdk/src/services/FrozenRefundMigrationRuntime.js"
import {
  FrozenMetadataMigrationSource,
  type MetadataMigrationSourceOptions,
} from "../../../sdk/src/services/FrozenMetadataMigrationSource.js"
// The harness's copy, which holds the immutables of the token it published.
import { TokenService } from "../../../sdk/src/services/TokenService.js"
import { frozenRuntimeFromSourceGeneration } from "../../../sdk/src/services/sourceGenerationRuntime.js"
import { SipaSelfResolver } from "../../../sdk/src/services/sipaSelfResolve.js"
import { deriveStealthKey, selfSipaResolverKeys } from "../../src/oxide/oxideAccountKeys"
import { EcdsaK256AlphaAuthProvider } from "../../../sdk/src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { buildClaimSponsorPayload } from "../../../sdk/src/feePaymentMethod/index.js"
import { claimFpcSponsoredFee } from "../../../sdk/src/feePaymentMethod/claimFpcBatchGas.js"
import { readPortalDeposits } from "../../../sdk/src/services/sipaChain.js"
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
  deployMigrationExecutorFeature,
  deployMigrationSweep,
  ETH_USD_FEED,
  METADATA_DOMAIN_KEY,
  migrationDestination,
  recordUpdateSigner,
  registerMigrationIdentity,
  sandboxDepositRail,
  setupMigrationSandbox,
  userOperationCost,
} from "./metadataMigration/fixture"
import { MigrationRelayer } from "./metadataMigration/migrationRelayer"
import { replaceMetadataRegistry } from "./metadataMigration/registry"
import {
  createPasskeyUsers,
  FROZEN_NOTES,
  prepareFrozenMetadataSource,
} from "./metadataMigration/frozenSource"
import type { SourceChain } from "./metadataMigration/liveSource"
import { prepareV5FrozenSource, type V5FrozenSource } from "./metadataMigration/v5Source"

/**
 * Metadata migration through the wallet's durable controller and Oxide's relayer: the bootstrap broadcasts the
 * account's zero-fee record update, whose name notification leads to the registered subscription, then a further
 * sponsored transaction. The relayer and the controller restart during settlement. The record update costs the
 * account nothing, and every source's funds land in full.
 *
 * `compatible` keeps the destination record; `absent` starts from an empty destination registry. `frozen-source`
 * freezes a second portal on the same rollup once its two notes and an unspent deposit are proven, and before a
 * checkpoint absorbs one more deposit; it spends the first deposit on L2 after the freeze. A frozen source moves only
 * funds: the destination deploys a migration executor for it, and after the record update a funds-only run refunds
 * the notes, each deposit, and the unprocessed one through the L1 Inbox, each straight into the destination portal as
 * a direct deposit with no tip. The deposit rail learns of each one from its L2 announcement and claims it.
 * `frozen-deposits` freezes a portal holding only deposits. In `withdrawn` the account keeps the record it registered
 * itself and refunds the frozen portal to its own L1 wallet instead of upgrading. Its deposit address waits for the
 * registration run, which moves nothing; then the wallet deposits the refund again.
 *
 * Needs `aztec start --local-network` and the sandbox relayer runtime with its test signer (`pnpm build:test` in
 * packages/tooling/sandbox-env/oxide-relayer); run via `pnpm test:e2e:metadata-settlement`, or with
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
  ? (["frozen-source", "frozen-deposits", "withdrawn"] as const)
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

  it.each(MODES)(
    "resumes %s migration and executes a recurring sponsored transaction",
    async (mode) => {
      const { wallet, accounts, sponsoredFeePaymentMethod, oxideStack } = sandbox
      const { publicClient, relayerWallet, l1Deployment: d } = oxideStack
      const admin = accounts[0]!
      const sourceChain =
        mode === "two-rollup-frozen" ? await sourceRollupChain(SOURCE_NODE_URL!) : undefined
      sourceWallet = sourceChain?.wallet
      // One secret and passkey set: the account on the destination and on a fresh device, and its own address on
      // Aztec v5.
      const keys = {
        secret: Fr.random(),
        passkey: new SoftwareWebauthnKey(),
        other: new SoftwareWebauthnKey(),
      }
      const v5Keys = mode === "v5-frozen" ? keys : undefined
      const frozenHere =
        mode === "frozen-source" || mode === "frozen-deposits" || mode === "withdrawn"
      const [user, sourceUser] =
        frozenHere || sourceChain || v5Keys
          ? await createPasskeyUsers(sourceChain ? [sandbox, sourceChain] : [sandbox], keys)
          : [
              await wallet.createObsidionAccount(
                Fr.random(),
                new EcdsaK256AlphaAuthProvider(Fr.random().toBuffer()),
              ),
            ]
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
        // The account's own record from the old version: its address and key, under that version's operator.
        ...(mode === "withdrawn"
          ? { l2Address: user.getAddress().toString() as Hex, publicKey: resolver.userPublicKey }
          : {}),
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
      const registered = {
        ...commonFpc,
        railId: registeredRail.railId,
        policy: registeredRail.policy,
      }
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
            await (
              await user.makeDepositSpendMetadataResolver()
            )(user.getAddress())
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
      const frozenSource =
        frozenHere || sourceChain
          ? await prepareFrozenMetadataSource(
              sandbox,
              sourceUser ?? user,
              sourceChain,
              mode === "frozen-deposits" ? "deposits" : "notes",
            )
          : undefined
      if (v5Keys) v5Source = await prepareV5FrozenSource(sandbox, v5Keys)
      const frozenHeld = frozenSource ?? v5Source
      // A withdrawn source has nothing left for the upgrade to move.
      const frozenFunds = mode === "withdrawn" ? undefined : frozenHeld
      // A frozen source moves only through its destination's migration executor: the destination
      // deploys one for the frozen portal and lists it as a feature, as before the freeze.
      const feature =
        frozenHeld &&
        (await deployMigrationExecutorFeature(sandbox, {
          sourcePortal: frozenHeld.tuple.portal as Hex,
          sweep,
          priceFeed: ETH_USD_FEED,
        }))
      const route =
        frozenHeld &&
        migrationRouteFor(
          feature!.deployment,
          frozenHeld.tuple.portal as Hex,
          d.tokenPortal as Hex,
          sweep.operationExecutor,
        )
      if (frozenHeld) expect(route).toBeDefined()
      const sourceBalance = () =>
        publicClient.readContract({
          address: d.testToken,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [frozenHeld!.tuple.portal as Hex],
        })
      const sourceBefore = frozenHeld && (await sourceBalance())
      let sourceOptions: MetadataMigrationSourceOptions | undefined
      if (v5Source) {
        expect(await v5Source.portal.isFrozen()).toBe(true)
        expect(await v5Source.bundle.frozenSummary(v5Source.tuple)).toEqual({
          notes: "0",
          links: "0",
          deposits: v5Source.descriptors.length,
          waiting: 0,
          waitingAmount: "0",
        })
      }
      // A frozen source's batches are saved apart from the registration run's.
      const fundsBatches = new MigrationFundingStore(storage, "funds")
      if (frozenSource) {
        expect(await frozenSource.portal.isFrozen()).toBe(true)
        expect(frozenSource.notes.map(({ note }) => note.amount.toBigInt()).sort()).toEqual(
          mode === "frozen-deposits" ? [] : [...FROZEN_NOTES].sort(),
        )
        sourceOptions = {
          ...context,
          account: user,
          source: { tuple: frozenSource.tuple, tokenService: frozenSource.tokenService },
          batches: fundsBatches,
        }
      }
      // Each wallet restart rebuilds the sources, services and controllers from storage alone.
      // The v5 bundle refunds through the destination's migration executor, as the web wallet's does.
      const v5Runtime = async () =>
        frozenRuntimeFromSourceGeneration(
          await v5Source!.bundle.refundRuntime(v5Source!.tuple, destination.operationExecutor),
          undefined,
          { route: route!, client: publicClient },
        )
      const frozenMigrationSource = async (): Promise<MetadataMigrationSource> =>
        v5Source
          ? new FrozenMetadataMigrationSource({
              ...context,
              batches: fundsBatches,
              runtime: await v5Runtime(),
              destinationAsset: d.testToken,
            })
          : createLocalMetadataMigrationSource({
              ...sourceOptions!,
              teeSigner: frozenSource!.signer,
              sourceChain: sourceChain && { wallet: sourceChain.wallet, account: sourceUser! },
              depositDescriptors: async () => frozenSource!.descriptors,
              destinationDeployment: feature!.deployment,
            })
      // The registration run's source is this version, which holds nothing to move.
      const registrationSource: MetadataMigrationSource = {
        identity: "registered-without-source-funds",
        state: async () => "empty",
        recoverRemaining: async () => {},
        remainingComplete: async () => true,
      }
      const serviceFor = (source: MetadataMigrationSource, recoveryOnly = false) =>
        new MetadataMigrationService({
          ...context,
          ...(recoveryOnly ? { recoveryOnly: true } : {}),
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
          source,
        })
      let service = serviceFor(registrationSource)
      const restartWallet = async () => {
        service = serviceFor(registrationSource)
        const restarted = new MetadataMigrationController(storage, service, "migration")
        await restarted.load()
        return restarted
      }
      // The account's deposit address, published through its registered rail as the wallet's own are.
      const deposits = {
        ...context,
        node: wallet.node,
        recipient: user.getAddress(),
        recoveryAccount: owner,
      }
      const publishDeposit = async () => {
        const resolved = await resolveMigrationDeposit(deposits, 2, 3)
        const innerCalls = await migrationDepositCalls(deposits, resolved)
        await wallet.sendTx(await buildClaimSponsorPayload({ ...registered, innerCalls }), {
          from: NO_FROM,
          sendMessagesAs: user.getAddress(),
          additionalScopes: [user.getAddress()],
          fee: claimFpcSponsoredFee(registeredRail.policy, innerCalls),
        })
        return resolved.sipaAddress
      }
      // The user's own L1 wallet, which withdraws in place of the upgrade and pays its gas.
      const ownWallet = createWalletClient({
        chain: foundry,
        transport: http(L1_URL),
        account: privateKeyToAccount(generatePrivateKey()),
      })
      const tokenBalance = (address: Hex) =>
        publicClient.readContract({
          address: d.testToken,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [address],
        })
      if (mode === "withdrawn") {
        await publicClient.request({
          method: "anvil_setBalance" as never,
          params: [ownWallet.account.address, toHex(10n ** 18n)] as never,
        })
        const { runtime } = await createLocalMetadataMigrationSource({
          ...sourceOptions!,
          teeSigner: frozenSource!.signer,
          depositDescriptors: async () => frozenSource!.descriptors,
          // The source opens only beside the destination's migration feature, which a refund to an
          // address does not use.
          destinationDeployment: feature!.deployment,
          withdrawal: true,
          tipRecipient: ownWallet.account.address,
        })
        const ids: string[] = []
        for (let fresh = true; ; fresh = false) {
          const next = await nextFrozenSelfRefund(runtime, ownWallet.account.address, { fresh })
          if (!next.refund) {
            expect(next).toEqual({ remaining: 0n, waiting: 0n })
            break
          }
          // The plain executor pays the deployment's subsidy to the relayer payload's address.
          const { args } = decodeFunctionData({ abi: OxidePortalAbi, data: next.refund.data })
          expect((args[0] as { relayerPayload: Hex }).relayerPayload).toBe(
            ownWallet.account.address.toLowerCase(),
          )
          // Buffered as the wallet's L1 channel does: an estimate runs at gas price 0, where the
          // subsidy skips its paid branch.
          const estimate = await publicClient.estimateGas({
            account: ownWallet.account,
            to: next.refund.to,
            data: next.refund.data,
          })
          const hash = await ownWallet.sendTransaction({
            to: next.refund.to,
            data: next.refund.data,
            gas: (estimate * 120n + 99n) / 100n,
          })
          expect((await publicClient.waitForTransactionReceipt({ hash })).status).toBe("success")
          ids.push(...next.refund.ids)
        }
        expect(await tokenBalance(ownWallet.account.address)).toBe(frozenSource!.total)
        expect(sourceBefore! - (await sourceBalance())).toBe(frozenSource!.total)
        for (const id of ids)
          expect(await frozenSource!.portal.isRefundNullifierSpent(Fr.fromString(id))).toBe(true)
        // The wallet's old-version scan finds nothing left, so it offers no upgrade or withdrawal of
        // the refunded funds.
        expect(
          await frozenSourceSummary({
            client: publicClient,
            wallet: sourceChain?.wallet ?? wallet,
            account: sourceUser ?? user,
            tuple: frozenSource!.tuple,
            depositDescriptors: async () => frozenSource!.descriptors,
          }),
        ).toEqual({ notes: 0n, links: 0n, deposits: 0, waiting: 0, waitingAmount: 0n })
        // A deposit waits for the upgrade: the record still names the old version, and the account
        // has no subscription on the destination ClaimFPC to publish its deposit address with.
        expect(await service.needsMigration()).toBe(true)
        await expect(publishDeposit()).rejects.toThrow("No active subscription for this rail")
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
          ...(feature ? { features: feature.features } : {}),
        },
        // The record update pays no payout, so only a relayer without the profit floor runs it.
        allowUnprofitable: true,
      })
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
      const plan = JSON.parse(controller.getSnapshot()!.plan!) as {
        fromBlock: string
        recordUpdate: string
      }
      const { update } = JSON.parse(plan.recordUpdate, (_, v) =>
        v && typeof v === "object" && "bigint" in v ? BigInt(v.bigint) : v,
      )
      expect(
        await readRecordUpdateResult(publicClient, update, { fromBlock: BigInt(plan.fromBlock) }),
      ).toMatchObject({ status: "succeeded", recordHeld: true })
      // The record update cost the account nothing: it holds no ETH and pays no gas.
      expect(await userOperationCost(sandbox, update.userOpHash, BigInt(plan.fromBlock))).toBe(0n)
      expect(await publicClient.getBalance({ address: owner })).toBe(0n)
      expect(controller.getSnapshot()?.error).toBeUndefined()
      await relayer.restart()
      controller = await restartWallet()
      await until(async () => {
        const record = await controller.advance()
        if (record?.phase === "needsAttention") throw new Error(record.error)
        return record?.phase === "done" || undefined
      }, 300_000)
      expect(controller.getSnapshot()).toMatchObject({ phase: "done", allowance: "registered" })
      // The registration run moved nothing and charged nothing.
      expect(await sandbox.tokenService.getBalance(user)).toBe(0n)
      if (mode === "withdrawn") expect(await service.needsMigration()).toBe(false)
      if (frozenFunds) {
        // The frozen source moves after the registration, funds only: each batch is a refund the
        // migration executor deposits straight into the destination portal, with no tip and no SIPA.
        const fundsRun = async () => {
          const fundsService = serviceFor(await frozenMigrationSource(), true)
          const restarted = new MetadataMigrationController(
            storage,
            fundsService,
            "funds-migration",
          )
          await restarted.load()
          return { fundsService, restarted }
        }
        const fundsRemaining = async () => {
          const out: MigrationFundingBatch[] = []
          for (let i = 0; ; i++) {
            const batch = await fundsBatches.get(`remaining-${i}`)
            if (!batch) return out
            out.push(batch)
          }
        }
        let { restarted: funds } = await fundsRun()
        await funds.advance(true)
        expect(funds.getSnapshot()?.error).toBeUndefined()
        expect(funds.getSnapshot()?.bootstrapTx).toBeUndefined()
        let restartedOnce = false
        await until(async () => {
          const record = await funds.advance()
          if (record?.phase === "needsAttention") throw new Error(record.error)
          if (record?.phase === "done") return true
          // Restart both sides once a refund is sent, before its deposit is claimed.
          if (!restartedOnce && (await fundsBatches.get("remaining-0"))?.broadcastTx) {
            restartedOnce = true
            await relayer!.restart()
            ;({ restarted: funds } = await fundsRun())
          }
          // The sandbox builds no empty block, so a deposit that lands after the last claim waits for a warp.
          for (const batch of await fundsRemaining()) {
            if (!batch.direct || !batch.broadcastTx || batch.received) continue
            const landed = await readPortalDeposits(
              publicClient,
              [d.tokenPortal],
              [batch.direct.recipientCommitment],
              BigInt(batch.fromBlock),
              await publicClient.getBlockNumber({ cacheTime: 0 }),
            )
            for (const { key } of landed)
              await waitForSandboxL1ToL2Message(wallet.node, Fr.fromHexString(key))
          }
          return undefined
        }, 900_000)
        const sent = (await fundsRemaining()).filter((batch) => !batch.abandoned)
        const ids = sent.flatMap((batch) => batch.sourceSelection ?? [])
        expect(ids.length).toBeGreaterThan(0)
        const head = await publicClient.getBlockNumber({ cacheTime: 0 })
        let migrated = 0n
        for (const batch of sent) {
          // Every frozen batch is a direct deposit: no SIPA, no tip.
          expect(batch.direct).toBeDefined()
          expect(BigInt(batch.exitFee)).toBe(0n)
          const { recipientCommitment } = batch.direct!
          const events = (await publicClient.getContractEvents({
            address: feature!.executor,
            abi: MigrationExecutorAbi,
            eventName: "Migrated",
            args: { recipientCommitment },
            fromBlock: BigInt(batch.fromBlock),
          } as never)) as unknown as {
            transactionHash: Hex
            args: { migrated: bigint; relayerTip: bigint }
          }[]
          expect(events).toHaveLength(1)
          expect(events[0]!.args.relayerTip).toBe(0n)
          migrated += events[0]!.args.migrated
          // The executor deposited straight into the portal, in the same transaction, and no SIPA swept.
          const landed = await readPortalDeposits(
            publicClient,
            [d.tokenPortal],
            [recipientCommitment],
            BigInt(batch.fromBlock),
            head,
          )
          expect(landed.map(({ txHash }) => txHash)).toEqual([events[0]!.transactionHash])
          const { logs } = await publicClient.getTransactionReceipt({ hash: landed[0]!.txHash })
          expect(parseEventLogs({ abi: SIPAAbi, eventName: "Sweep", logs })).toEqual([])
        }
        expect(migrated).toBe(frozenFunds.total)
        // What the source held lands on the destination in full: the subsidy, not the user, pays the relayer.
        expect(await sandbox.tokenService.getBalance(user)).toBe(frozenFunds.total)
        expect(sourceBefore! - (await sourceBalance())).toBe(frozenFunds.total)
        // A fresh device, holding only the account's keys, rebuilds the same balance from chain data alone.
        const device = await setupAdditionalPXE(wallet.node, `pxe-fresh-${Date.now()}`)
        try {
          const [fresh] = await createPasskeyUsers(
            [{ wallet: device.wallet, node: wallet.node }],
            keys,
          )
          expect(fresh!.getAddress().equals(user.getAddress())).toBe(true)
          for (const account of accounts) await device.wallet.registerSender(account.getAddress())
          const tokenService = await TokenService.create(
            device.wallet,
            fresh!,
            sandbox.tokenContract.address,
          )
          const freshRail = sandboxDepositRail(sandbox, {
            wallet: device.wallet,
            tokenService,
            recipient: fresh!.getAddress(),
            recoveryAccount: owner,
            masterNullifierHidingKey: (
              await (
                await fresh!.makeDepositSpendMetadataResolver()
              )(fresh!.getAddress())
            ).masterNullifierHidingKey as never,
            stealthSecret: new Fr(123456n),
          })
          await until(async () => {
            let claimed = 0n
            for (const batch of sent)
              claimed += await freshRail.directDepositClaimed(batch.direct!.recipientCommitment)
            return claimed === frozenFunds.total || undefined
          }, 600_000)
          expect(await tokenService.getBalance(fresh!)).toBe(frozenFunds.total)
        } finally {
          await device.wallet.stop()
        }
        if (v5Source) {
          expect(await (await v5Runtime()).refunded(ids)).toBe(true)
          // A restarted wallet sees nothing left to migrate.
          expect(await v5Source.bundle.frozenSummary(v5Source.tuple)).toEqual({
            notes: "0",
            links: "0",
            deposits: 0,
            waiting: 0,
            waitingAmount: "0",
          })
        }
        if (frozenSource) {
          for (const id of ids)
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
      // A further transaction through the registered rail proves the recurring allowance.
      const sipa = await publishDeposit()
      expect((await service.observe(controller.getSnapshot()!)).recurringSponsorship).toBe(true)
      if (mode === "withdrawn") {
        // The re-deposit: the user's L1 wallet sends what it withdrew to the account's deposit address.
        const hash = await ownWallet.writeContract({
          address: d.testToken,
          abi: erc20Abi,
          functionName: "transfer",
          args: [sipa, frozenSource!.total],
        })
        expect((await publicClient.waitForTransactionReceipt({ hash })).status).toBe("success")
        await until(async () => {
          if (await context.received(sipa)) return true
          // Blocks that take in the sweep's L1-to-L2 message.
          await debug.warpL2TimeAtLeastBy(1).catch(() => {})
          return undefined
        }, 600_000)
        const [, sweepTip, beneficiaryFee] = await publicClient.readContract({
          address: sipa,
          abi: SIPAAbi,
          functionName: "route",
          args: [d.testToken],
        })
        expect(await sandbox.tokenService.getBalance(user)).toBe(
          frozenSource!.total - sweepTip - beneficiaryFee,
        )
      }
    },
  )
})
