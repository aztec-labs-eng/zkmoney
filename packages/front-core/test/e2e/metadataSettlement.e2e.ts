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
import { SIPAAbi, getBootstrapOwner, setResolverOperator } from "@oxide/l1-contracts"
import { MigrationExecutorAbi } from "@oxide/l1-contracts/artifacts.js"
import { readRecordUpdateResult } from "@oxide/oxide-client/record_update.js"
import {
  createWalletClient,
  erc20Abi,
  erc4626Abi,
  getContractAddress,
  http,
  keccak256,
  parseEventLogs,
  toBytes,
  toHex,
  type Hex,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import {
  MetadataMigrationService,
  type MetadataMigrationSource,
} from "../../../sdk/src/services/migration/MetadataMigrationService.js"
import {
  createLocalMetadataMigrationSource,
  frozenSourceSummary,
  migrationRouteFor,
} from "../../../sdk/src/services/migration/FrozenRefundMigrationRuntime.js"
import {
  FrozenMetadataMigrationSource,
  type MetadataMigrationSourceOptions,
} from "../../../sdk/src/services/migration/FrozenMetadataMigrationSource.js"
// The harness's copy, which holds the immutables of the token it published.
import { TokenService } from "../../../sdk/src/services/token/TokenService.js"
import { frozenRuntimeFromSourceGeneration } from "../../../sdk/src/services/migration/sourceGenerationRuntime.js"
import { SipaSelfResolver } from "../../../sdk/src/services/sipa/sipaSelfResolve.js"
import { deriveStealthKey, selfSipaResolverKeys } from "../../src/oxide/oxideAccountKeys"
import { EcdsaK256AlphaAuthProvider } from "../../../sdk/src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import {
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
} from "../../../sdk/src/feePaymentMethod/index.js"
import {
  findRegistrationMessage,
  registrationInbox,
} from "../../../sdk/src/services/name/registrationMessage.js"
import { claimFpcSponsoredFee } from "../../../sdk/src/feePaymentMethod/claimFpc/gas/claimFpcBatchGas.js"
import { readPortalDeposits } from "../../../sdk/src/services/sipa/sipaChain.js"
import {
  migrationDepositCalls,
  resolveMigrationDeposit,
} from "../../../sdk/src/services/migration/migrationDeposit.js"
import { waitForSandboxL1ToL2Message } from "../../../sdk/src/utils/helper.js"
import { SoftwareWebauthnKey } from "../../../sdk/test/utils/wallet/softwareWebauthn.js"
import { setupAdditionalPXE } from "../../../sdk/test/utils/helper.js"
import type { OxideTokenSandbox } from "../../../sdk/test/utils/oxide/oxideTokenSandbox.js"
import {
  byAnyEntry,
  fixtureRail,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  nameClaimGate,
  openRailSpec,
  setupClaimFPC,
  TEST_RAIL_REGISTRATION_BROADCAST,
} from "../../../sdk/test/utils/claimFpc/claimFpcFixture.js"
import { MetadataMigrationController } from "../../src/core/migration/MetadataMigrationController"
import {
  oldVersionValue,
  selectOldVersionTotals,
} from "../../src/core/migration/oldVersionHoldings"
import { SHARE, savingsValue } from "../../src/core/services/savings/savingsMath"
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
import {
  deployHoldingDestination,
  sandboxVaultHoldings,
  vaultShareFunder,
} from "./metadataMigration/holdingSource"
import { MigrationRelayer } from "./metadataMigration/migrationRelayer"
import { replaceMetadataRegistry } from "./metadataMigration/registry"
import {
  createPasskeyUsers,
  FROZEN_NOTES,
  prepareFrozenMetadataSource,
  type SourceChain,
} from "./metadataMigration/frozenSource"
import { prepareV5FrozenSource, type V5FrozenSource } from "./metadataMigration/v5Source"

/**
 * Metadata migration through the wallet's durable controller and Oxide's relayer: the bootstrap broadcasts the
 * account's zero-fee record update, whose name notification leads to the registered subscription, then a further
 * sponsored transaction. The relayer and the controller restart during settlement. The record update costs the
 * account nothing, and every source's funds land in full.
 *
 * `compatible` keeps the destination record; `absent` starts from an empty destination registry. `subscribed-first` is
 * `compatible` with the wallet's deposit-address ledger subscribing the account on the registered rail first, while the
 * run waits its turn on the prover to send its own subscription.
 *
 * `two-rollup-frozen` freezes a portal on another rollup once its two notes and an unspent deposit are proven, and
 * before a checkpoint absorbs one more deposit; it spends the first deposit on L2 after the freeze. A frozen source
 * moves only funds: the destination deploys a migration executor for it, and after the record update a funds-only run
 * refunds the notes, each deposit, and the unprocessed one through the L1 Inbox, each straight into the destination
 * portal as a direct deposit with no tip. The deposit rail learns of each one from its L2 announcement and claims it.
 * `two-rollup-deposits` freezes a portal holding only deposits. With `METADATA_HOLDING_SOURCE=1`, `two-rollup-holding`
 * runs `two-rollup-frozen` once per ERC-4626 holding the sandbox profile lists (`pnpm sandbox:up` as the source):
 * the source portal holds the vault's share, the destination deploys its own portal for the share, and the position
 * lands there.
 *
 * Needs `aztec start --local-network` and the sandbox relayer runtime; the relayer fixture builds the runtime's test
 * signer when it is missing. Run via `pnpm test:e2e:metadata-settlement`. The two-rollup modes need
 * `pnpm --filter @obsidion/oxide-build build:refund-circuits` and two local networks on one anvil
 * (`destinationRollup.sh` in sandbox-env): set `METADATA_SOURCE_NODE_URL` to the source rollup's node, and
 * `AZTEC_NODE_URL` and `AZTEC_NODE_ADMIN_URL` to the destination's.
 *
 * `v5-frozen` (`METADATA_V5_SOURCE=1`) migrates from the Oxide v5 release on Aztec 5.2.0. Oxide's pinned source runner
 * runs it on the sandbox's anvil, and the web wallet's v5 bundle (`@obsidion/generation-v5`, built or fetched) reads
 * and refunds it in a headless browser. The test makes two deposits for the account's v5 address, which the freeze
 * archive holds. The runner artifact comes from Oxide's private `migration-sources` release through the GitHub REST
 * API, with `GH_TOKEN` or `GITHUB_TOKEN`, or from `MIGRATION_SOURCE_ARTIFACTS`.
 */

const SOURCE_NODE_URL = process.env.METADATA_SOURCE_NODE_URL
const HOLDINGS =
  SOURCE_NODE_URL && process.env.METADATA_HOLDING_SOURCE === "1" ? await sandboxVaultHoldings() : []
if (process.env.METADATA_HOLDING_SOURCE === "1" && HOLDINGS.length === 0)
  throw new Error("METADATA_HOLDING_SOURCE needs METADATA_SOURCE_NODE_URL and an ERC-4626 holding")
const holdingMode = (featureId: string) => `two-rollup-holding:${featureId}`
const MODES: readonly string[] = SOURCE_NODE_URL
  ? ["two-rollup-frozen", "two-rollup-deposits", ...HOLDINGS.map((h) => holdingMode(h.featureId))]
  : process.env.METADATA_V5_SOURCE === "1"
  ? ["v5-frozen"]
  : ["compatible", "absent", "subscribed-first"]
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
      const sourceChain = SOURCE_NODE_URL ? await sourceRollupChain(SOURCE_NODE_URL) : undefined
      sourceWallet = sourceChain?.wallet
      // One secret and passkey set: the account on the destination and on a fresh device, and its own address on
      // Aztec v5.
      const keys = {
        secret: Fr.random(),
        passkey: new SoftwareWebauthnKey(),
        other: new SoftwareWebauthnKey(),
      }
      const v5Keys = mode === "v5-frozen" ? keys : undefined
      const [user, sourceUser] =
        sourceChain || v5Keys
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
      const railKeys = {
        wallet,
        recipient: user.getAddress(),
        recoveryAccount: owner,
        masterNullifierHidingKey: (
          await (
            await user.makeDepositSpendMetadataResolver()
          )(user.getAddress())
        ).masterNullifierHidingKey as never,
        stealthSecret: new Fr(123456n),
      }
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
        ...sandboxDepositRail(sandbox, railKeys),
      }
      const dir = await mkdtemp(join(tmpdir(), "wallet-metadata-settlement-"))
      const file = (key: string) => join(dir, encodeURIComponent(key))
      const storage = {
        getItem: async (key: string) => readFile(file(key), "utf8").catch(() => null),
        setItem: async (key: string, value: string) => writeFile(file(key), value),
      }
      const holding = HOLDINGS.find((h) => mode === holdingMode(h.featureId))
      // A vault position lands in the destination's portal for the same share.
      const held = holding && (await deployHoldingDestination(sandbox, user, holding))
      const landing = held && {
        destination: { ...destination, portal: held.bridge.portal as Hex, token: holding.share },
        token: held.tokenContract,
        tokenService: held.tokenService,
        ...sandboxDepositRail(sandbox, {
          ...railKeys,
          bridge: held.bridge,
          tokenService: held.tokenService,
        }),
      }
      const frozenSource =
        sourceChain &&
        (await prepareFrozenMetadataSource(
          sandbox,
          sourceUser!,
          sourceChain,
          mode === "two-rollup-deposits" ? "deposits" : "notes",
          holding && {
            address: holding.share,
            fund: vaultShareFunder(publicClient as never, holding.share),
          },
        ))
      if (v5Keys) v5Source = await prepareV5FrozenSource(sandbox, v5Keys)
      const frozenFunds = frozenSource ?? v5Source
      // A frozen source moves only through its destination's migration executor: the destination
      // deploys one for the frozen portal and lists it as a feature, as before the freeze.
      const feature =
        frozenFunds &&
        (await deployMigrationExecutorFeature(sandbox, {
          sourcePortal: frozenFunds.tuple.portal as Hex,
          sweep,
          priceFeed: ETH_USD_FEED,
          ...(held ? { destination: held.bridge } : {}),
        }))
      const route =
        frozenFunds &&
        migrationRouteFor(
          feature!.deployment,
          frozenFunds.tuple.portal as Hex,
          (held?.bridge.portal ?? d.tokenPortal) as Hex,
          sweep.operationExecutor,
        )
      if (frozenFunds) expect(route).toBeDefined()
      const destinationPortal = (held?.bridge.portal ?? d.tokenPortal) as Hex
      const sourceBalance = () =>
        publicClient.readContract({
          address: holding?.share ?? d.testToken,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [frozenFunds!.tuple.portal as Hex],
        })
      const sourceBefore = frozenFunds && (await sourceBalance())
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
          mode === "two-rollup-deposits" ? [] : [...FROZEN_NOTES].sort(),
        )
        sourceOptions = {
          ...context,
          ...landing,
          account: user,
          source: { tuple: frozenSource.tuple, tokenService: frozenSource.tokenService },
          batches: fundsBatches,
        }
      }
      if (held) {
        // Before the upgrade, the old version's balance shows the position in Savings, at the price
        // of the destination's share.
        const value = await oldVersionValue(
          publicClient as never,
          { kind: "yield", portal: destinationPortal },
          frozenSource!.total,
        )
        const sharePrice = await publicClient.readContract({
          address: holding!.share,
          abi: erc4626Abi,
          functionName: "convertToAssets",
          args: [SHARE],
        })
        expect(value).toBe(savingsValue(frozenSource!.total, sharePrice))
        const source = frozenSource!.tuple.portal
        expect(
          selectOldVersionTotals([{ source, value }], new Map([[source.toLowerCase(), "yield"]])),
        ).toEqual({ main: 0n, savings: value, invest: 0n })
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
              sourceChain: { wallet: sourceChain!.wallet, account: sourceUser! },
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
          ...(recoveryOnly ? landing : {}),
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
      const deposits = {
        ...context,
        node: wallet.node,
        recipient: user.getAddress(),
        recoveryAccount: owner,
      }
      // The deposit-address ledger's pool fill, once the registration lands: a registration-gated
      // subscription that broadcasts one deposit address.
      const ledgerSubscribe = async () => {
        const info = await wallet.node.getNodeInfo()
        const message = await findRegistrationMessage(
          registrationInbox(publicClient, info.l1ContractAddresses.inboxAddress),
          wallet.node,
          {
            fpc: fpc.fpcAddress,
            namePortal: EthAddress.fromString(d.namePortal),
            bootstrap: EthAddress.fromString(await getBootstrapOwner(publicClient, owner)),
            nameHash: Buffer.from(toBytes(nameHash)),
            rollupVersion: info.rollupVersion,
            l1ChainId: Number(destination.chainId),
          },
        )
        const innerCalls = await migrationDepositCalls(
          deposits,
          await resolveMigrationDeposit(deposits, 4, 5),
        )
        await wallet.sendTx(
          await buildClaimSubscribePayload({
            ...registered,
            innerCalls,
            gate: {
              kind: "registration",
              nameHash: toBytes(nameHash),
              ...bootstrapKeyProof(BigInt(bootstrapKey)),
              leafIndex: new Fr(message!.leafIndex),
            },
          }),
          {
            from: NO_FROM,
            sendMessagesAs: user.getAddress(),
            additionalScopes: [user.getAddress()],
            fee: claimFpcSponsoredFee(registeredRail.policy, innerCalls),
          },
        )
      }
      let ledgerSubscribed = false
      // The run's send waits its turn on the prover behind the ledger's, which lands first.
      const exclusive = async <T>(step: (operationId?: string) => Promise<T>): Promise<T> => {
        if (
          mode === "subscribed-first" &&
          !ledgerSubscribed &&
          controller.getSnapshot()?.phase === "subscribing"
        ) {
          ledgerSubscribed = true
          await ledgerSubscribe()
        }
        return step()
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
        const record = await controller.advance(false, undefined, { exclusive })
        if (record?.phase === "needsAttention") throw new Error(record.error)
        if (record?.subscriptionTx || record?.allowance === "registered") return true
        // Blocks that take in the notification's L1-to-L2 message.
        await debug.warpL2TimeAtLeastBy(1).catch(() => {})
        return undefined
      }, 600_000)
      if (mode === "subscribed-first") {
        expect(ledgerSubscribed).toBe(true)
        // The ledger's subscription serves the run, which sends none of its own.
        expect(controller.getSnapshot()?.subscriptionTx).toBeUndefined()
      }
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
              [destinationPortal],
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
            [destinationPortal],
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
        // A vault position lands in the destination's holding for its share, and Main stays empty.
        expect(await (held ?? sandbox).tokenService.getBalance(user)).toBe(frozenFunds.total)
        if (held) expect(await sandbox.tokenService.getBalance(user)).toBe(0n)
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
            (held?.tokenContract ?? sandbox.tokenContract).address,
          )
          if (held) tokenService.setTeeSigner(held.signer)
          const freshRail = sandboxDepositRail(sandbox, {
            ...(held ? { bridge: held.bridge } : {}),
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
              wallet: sourceChain!.wallet,
              account: sourceUser!,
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
    },
  )
})
