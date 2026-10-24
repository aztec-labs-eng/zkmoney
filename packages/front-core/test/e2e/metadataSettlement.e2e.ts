import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest"
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { createAztecNodeClient } from "@aztec-labs/aztec.js/node"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { MigrationFundingBatch } from "@obsidion/core/types"
import { BroadcasterContract, bootstrapKeyProof, getBroadcasterArtifact } from "@obsidion/sdk"
import { SipaIntent, setResolverOperator } from "@oxide/l1-contracts"
import {
  createWalletClient,
  erc20Abi,
  getContractAddress,
  http,
  keccak256,
  toBytes,
  toHex,
  type Hex,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import {
  MetadataMigrationService,
  type MetadataMigrationSource,
} from "../../../sdk/src/services/MetadataMigrationService.js"
import { LiveMetadataMigrationSource } from "../../../sdk/src/services/LiveMetadataMigrationSource.js"
import {
  createLocalMetadataMigrationSource,
  frozenSourceSummary,
  migrationRouteFor,
} from "../../../sdk/src/services/FrozenRefundMigrationRuntime.js"
import { FrozenMetadataMigrationSource } from "../../../sdk/src/services/FrozenMetadataMigrationSource.js"
import { frozenRuntimeFromSourceGeneration } from "../../../sdk/src/services/sourceGenerationRuntime.js"
import { hasClaimFpcSubscription } from "../../../sdk/src/services/claimSponsor.js"
import { SipaSelfResolver } from "../../../sdk/src/services/sipaSelfResolve.js"
import { deriveStealthKey, selfSipaResolverKeys } from "../../src/oxide/oxideAccountKeys"
import { EcdsaK256AlphaAuthProvider } from "../../../sdk/src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { buildClaimSponsorPayload } from "../../../sdk/src/feePaymentMethod/index.js"
import { claimFpcSponsoredFee } from "../../../sdk/src/feePaymentMethod/claimFpcBatchGas.js"
import { readDepositFee } from "../../../sdk/src/services/sipaClaim.js"
import { readDepositMessageKey, readSweepEvents } from "../../../sdk/test/utils/sipaSweeps.js"
import { readPortalDeposits } from "../../../sdk/src/services/sipaChain.js"
import {
  migrationDepositCalls,
  resolveMigrationDeposit,
} from "../../../sdk/src/services/migrationDeposit.js"
import { waitForSandboxL1ToL2Message } from "../../../sdk/src/utils/helper.js"
import { mintTestTokens } from "../../../sdk/test/utils/tee/oxidePortalHarness.js"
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
  metadataConsent,
  migrationDestination,
  registerMigrationIdentity,
  sandboxDepositRail,
  setupMigrationSandbox,
} from "./metadataMigration/fixture"
import { MigrationRelayer } from "./metadataMigration/migrationRelayer"
import { replaceMetadataRegistry } from "./metadataMigration/registry"
import { prepareLiveMetadataSource } from "./metadataMigration/liveSource"
import {
  createPasskeyUsers,
  FROZEN_NOTES,
  prepareFrozenMetadataSource,
} from "./metadataMigration/frozenSource"
import type { SourceChain } from "./metadataMigration/liveSource"
import { prepareV5FrozenSource, type V5FrozenSource } from "./metadataMigration/v5Source"

/**
 * Funded metadata migration through the wallet's durable controller and Oxide's relayer: the bootstrap broadcast,
 * the funded SIPA sweep with its NamePortal attestation, the registered subscription, the destination receipt, and
 * a further sponsored transaction. The relayer and the controller restart during settlement.
 *
 * `compatible` keeps the destination record; `absent` and `absent-passkey` start from an empty destination
 * registry, the latter with an installed passkey and a new address, stealth key and resolver operator. Each funds
 * the SIPA externally. `live-source` funds it by withdrawing from a second live portal on the same rollup, then
 * recovers the remainder through an ordinary DepositSIPA. `frozen-source` freezes that portal once its two notes and
 * an unspent deposit are proven, and before a checkpoint absorbs one more deposit; it spends the first deposit on L2
 * after the freeze. A frozen source moves only funds: the destination deploys a migration executor for it, the user
 * funds the registration from L1, and then a funds-only run refunds the notes, each deposit, and the unprocessed one
 * through the L1 Inbox, each straight into the destination portal as a direct deposit with no tip. The deposit rail
 * learns of each one from its L2 announcement and claims it. `frozen-deposits` freezes a portal holding only deposits.
 *
 * Needs `aztec start --local-network` and the sandbox relayer runtime with its test signer (`pnpm build:test` in
 * packages/tooling/sandbox-env/oxide-relayer); run via `pnpm test:e2e:metadata-settlement`, with
 * `METADATA_LIVE_SOURCE=1` for the live-source case, or with `METADATA_FROZEN_SOURCE=1` for the frozen-source case
 * after `pnpm --filter @obsidion/oxide-build build:refund-circuits`. `two-rollup-frozen` puts that frozen portal on
 * another rollup: set `METADATA_SOURCE_NODE_URL` to the source rollup's node, and `AZTEC_NODE_URL` and
 * `AZTEC_NODE_ADMIN_URL` to the destination's, two local networks on one anvil (`destinationRollup.sh` in sandbox-env).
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
  : process.env.METADATA_LIVE_SOURCE === "1"
  ? (["live-source"] as const)
  : (["compatible", "absent", "absent-passkey"] as const)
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

describe("funded metadata migration through the real relayer", () => {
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
      // One secret and passkey: the account on the destination, and its own address on Aztec v5.
      const v5Keys =
        mode === "v5-frozen"
          ? { secret: Fr.random(), passkey: new SoftwareWebauthnKey() }
          : undefined
      const [user, sourceUser] =
        mode === "frozen-source" || mode === "frozen-deposits" || sourceChain || v5Keys
          ? await createPasskeyUsers(sourceChain ? [sandbox, sourceChain] : [sandbox], v5Keys)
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
      const { owner, bootstrap } = await registerMigrationIdentity(sandbox, {
        bootstrapKey,
        nameHash,
        record: oldRecord,
      })
      if (mode === "absent" || mode === "absent-passkey") {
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
      const signConsent = await metadataConsent(
        sandbox,
        owner,
        bootstrap,
        mode === "absent-passkey" ? "passkey" : "bootstrap",
      )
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
      const batches = new MigrationFundingStore(storage, "funding")
      const savedBatches = async () => {
        const ids = (await readdir(dir))
          .map(decodeURIComponent)
          .filter((key) => key.startsWith("funding/"))
          .map((key) => key.slice("funding/".length))
        return new Map(
          await Promise.all(ids.map(async (id) => [id, (await batches.get(id))!] as const)),
        )
      }
      const liveSource =
        mode === "live-source" ? await prepareLiveMetadataSource(sandbox, user) : undefined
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
      const frozenFunds = frozenSource ?? v5Source
      // A frozen source moves only through its destination's migration executor: the destination
      // deploys one for the frozen portal and lists it as a feature, as before the freeze.
      const feature =
        frozenFunds &&
        (await deployMigrationExecutorFeature(sandbox, {
          sourcePortal: frozenFunds.tuple.portal as Hex,
          sweep,
          priceFeed: ETH_USD_FEED,
        }))
      const route =
        frozenFunds &&
        migrationRouteFor(
          feature!.deployment,
          frozenFunds.tuple.portal as Hex,
          d.tokenPortal as Hex,
          sweep.operationExecutor,
        )
      if (frozenFunds) expect(route).toBeDefined()
      const sourceFunds = liveSource ?? frozenFunds
      const sourceBalance = () =>
        publicClient.readContract({
          address: d.testToken,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [sourceFunds!.tuple.portal as Hex],
        })
      const sourceBefore = sourceFunds && (await sourceBalance())
      let sourceOptions: ConstructorParameters<typeof LiveMetadataMigrationSource>[0] | undefined
      const localFunds = liveSource ?? frozenSource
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
      if (localFunds) {
        expect(await localFunds.portal.isFrozen()).toBe(!!frozenSource)
        if (frozenSource)
          expect(frozenSource.notes.map(({ note }) => note.amount.toBigInt()).sort()).toEqual(
            mode === "frozen-deposits" ? [] : [...FROZEN_NOTES].sort(),
          )
        const sourceFpc = await setupClaimFPC(
          wallet,
          admin,
          sponsoredFeePaymentMethod,
          await makeTestClaimFpcConfig([openRailSpec({ maxTx: 10 })], {
            namePortalAddress: d.namePortal,
            deployedIdentity,
          }),
        )
        const rail = sourceFpc.rails[0]!
        sourceOptions = {
          ...context,
          account: user,
          source: { tuple: localFunds.tuple, tokenService: localFunds.tokenService },
          batches: frozenSource ? fundsBatches : batches,
          sourceSponsor: async () => ({
            fpcAddress: sourceFpc.fpcAddress,
            fpcArtifact: sourceFpc.fpcArtifact,
            railId: rail.railId,
            policy: rail.policy,
            gate: "nameClaim",
            subscribe: (await hasClaimFpcSubscription(
              wallet,
              sourceFpc.fpcAddress,
              sourceFpc.fpcArtifact,
              user.getAddress(),
              rail.railId,
            ))
              ? undefined
              : { gate: nameClaimGate(witness) },
          }),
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
      const externalSource: MetadataMigrationSource = {
        identity: "registered-without-source-funds",
        state: async () => "empty",
        prepare: async () => {
          throw new Error("No source refund permitted")
        },
        restore: async () => {
          throw new Error("No source refund permitted")
        },
        fund: async () => {
          throw new Error("No source withdrawal permitted")
        },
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
          signConsent,
          source,
        })
      // The registration run: a live source pays for it; otherwise, a frozen one included, the user
      // funds it from L1, since a frozen source moves only funds.
      const session = async () => {
        const source =
          sourceOptions && liveSource ? new LiveMetadataMigrationSource(sourceOptions) : undefined
        return { source, service: serviceFor(source ?? externalSource) }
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
          ...(feature ? { features: feature.features } : {}),
        },
        historical: liveSource && [
          {
            label: "source",
            portal: liveSource.tuple.portal,
            l2Token: liveSource.tuple.l2Token,
            token: liveSource.tuple.token,
            rollupVersion: sandbox.rollupVersion,
            l2Broadcaster: liveSource.tuple.l2Broadcaster,
            plainWithdrawalExecutor: liveSource.tuple.plainWithdrawalExecutor,
            operationExecutor: sweep.operationExecutor,
          },
        ],
        teeSigner: liveSource?.teeSigner,
      })
      let controller = new MetadataMigrationController(storage, service, "migration")
      await controller.advance(true)
      expect(controller.getSnapshot()?.error).toBeUndefined()
      expect(controller.getSnapshot()?.bootstrapTx).toBeDefined()
      // Both the relayer and the wallet restart between publication and funding.
      await relayer.restart()
      controller = await restartWallet()
      const funding = await service.funding(controller.getSnapshot()!.plan!)
      // A live source pays the migration itself; every other migration asks for external funding.
      expect(funding.external).toBe(!migrationSource)
      const gross = 2n * 10n ** 18n
      if (!migrationSource)
        await mintTestTokens(relayerWallet, publicClient, d.testToken, funding.address, gross)
      if (migrationSource) {
        await controller.advance()
        expect(controller.getSnapshot()?.error).toBeUndefined()
      }
      const sipaSweep = await until(
        async () => (await readSweepEvents(publicClient, funding.address)).at(-1),
        600_000,
      )
      if (!migrationSource) expect(sipaSweep.amount).toBe(gross - funding.fee)
      else expect(sipaSweep.amount).toBeGreaterThan(0n)
      const messageKey = await readDepositMessageKey(
        publicClient,
        d.tokenPortal,
        sipaSweep.txHash,
        sipaSweep.index,
      )
      await waitForSandboxL1ToL2Message(wallet.node, messageKey!)
      await controller.advance()
      expect(controller.getSnapshot()?.error).toBeUndefined()
      expect(controller.getSnapshot()?.subscriptionTx).toBeDefined()
      await relayer.restart()
      controller = await restartWallet()
      await controller.advance()
      if (migrationSource) {
        await until(async () => {
          const record = await controller.advance()
          if (record?.phase === "needsAttention") throw new Error(record.error)
          if (record?.phase === "done") return true
          for (const batch of (await savedBatches()).values()) {
            if (!batch.broadcastTx || batch.received) continue
            for (const remaining of await readSweepEvents(
              publicClient,
              batch.recipient as Hex,
              BigInt(batch.fromBlock),
            )) {
              const key = await readDepositMessageKey(
                publicClient,
                d.tokenPortal,
                remaining.txHash,
                remaining.index,
              )
              if (key) await waitForSandboxL1ToL2Message(wallet.node, key)
            }
          }
          return undefined
        }, 900_000)
        expect(await migrationSource.remainingComplete()).toBe(true)
        const stored = await savedBatches()
        const remainders = [...stored.keys()].filter((key) => key.startsWith("remaining")).length
        expect(remainders).toBeGreaterThan(0)
        // Each source operation pays its exit fee once, though a remainder record repeats the batch it was prepared
        // under; the metadata SIPA and each remainder SIPA pay their own deposit fee.
        const exits = [
          ...new Map(
            [...stored].map(([id, b]) => [b.sourceSelection?.join() ?? id, BigInt(b.exitFee)]),
          ).values(),
        ].reduce((sum, fee) => sum + fee, 0n)
        const ordinaryFee = await readDepositFee(publicClient, {
          forwardingTable: d.forwardingTable,
          token: d.testToken,
          intent: SipaIntent.Deposit,
        })
        expect(await sandbox.tokenService.getBalance(user)).toBe(
          sourceFunds!.total - exits - funding.fee - ordinaryFee * BigInt(remainders),
        )
        expect(sourceBefore! - (await sourceBalance())).toBe(sourceFunds!.total)
        expect(await sourceFunds!.portal.isFrozen()).toBe(false)
      }
      expect(controller.getSnapshot()).toMatchObject({ phase: "done", allowance: "registered" })
      if (!migrationSource)
        expect(await sandbox.tokenService.getBalance(user)).toBe(sipaSweep.amount)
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
        const ids: string[] = []
        for (const batch of await fundsRemaining()) {
          if (batch.abandoned) continue
          // Every frozen batch is a direct deposit: no SIPA, no tip.
          expect(batch.direct).toBeDefined()
          expect(BigInt(batch.exitFee)).toBe(0n)
          ids.push(...(batch.sourceSelection ?? []))
        }
        expect(ids.length).toBeGreaterThan(0)
        // Each refund's full amount lands on the destination: the subsidy, not the user, pays the relayer.
        expect(await sandbox.tokenService.getBalance(user)).toBe(
          sipaSweep.amount + frozenFunds.total,
        )
        expect(sourceBefore! - (await sourceBalance())).toBe(frozenFunds.total)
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
      const deposits = {
        ...context,
        node: wallet.node,
        recipient: user.getAddress(),
        recoveryAccount: owner,
      }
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
