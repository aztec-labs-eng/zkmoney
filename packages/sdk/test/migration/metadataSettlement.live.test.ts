import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest"
import { mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { spawn, type ChildProcess } from "node:child_process"
import { Contract } from "@aztec/aztec.js/contracts"
import { NO_FROM } from "@aztec/aztec.js/account"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { foundry } from "viem/chains"
import {
  createWalletClient,
  http,
  getContractAddress,
  keccak256,
  toBytes,
  toHex,
  type Hex,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import {
  SIPABroadcasterContract,
  getHardcodedArtifact,
  getSipaBroadcasterArtifact,
} from "@obsidion/contracts"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import {
  deployDepositSubsidyManager,
  deployOperationExecutor,
  MockV3AggregatorAbi,
  MockV3AggregatorBytecode,
  setResolverOperator,
} from "@oxide/l1-contracts"
import { replaceMetadataRegistry } from "./metadataRegistryFixture.js"
import { MetadataMigrationService } from "../../src/services/MetadataMigrationService.js"
import { FrozenMetadataMigrationSource } from "../../src/services/FrozenMetadataMigrationSource.js"
import { LiveMetadataMigrationSource } from "../../src/services/LiveMetadataMigrationSource.js"
import { hasClaimFpcSubscription } from "../../src/services/claimSponsor.js"
import { prepareLiveMetadataSource } from "./liveMetadataFixture.js"
import type { MigrationFundingBatch } from "@obsidion/core/types"
import { startV4SourceFixture } from "./v4SourceFixture.js"
import { SipaSelfResolver } from "../../src/services/sipaSelfResolve.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import {
  buildClaimSponsorPayload,
  computeIntentsOnlySignatureHash,
  padIntentHashes,
} from "../../src/feePaymentMethod/index.js"
import { claimFpcSponsoredFee } from "../../src/feePaymentMethod/claimFpcBatchGas.js"
import {
  readSweepEvents,
  readDepositMessageKey,
  readDepositFee,
} from "../../src/services/sipaClaim.js"
import {
  buildSipaBroadcast,
  readDepositSIPAImplementation,
} from "../../src/services/sipaIntents.js"
import { waitForSandboxL1ToL2Message } from "../../src/utils/helper.js"
import { makeSettlementConsent } from "./metadataConsentFixture.js"
import { MetadataMigrationController } from "../../../front-core/src/core/migration/MetadataMigrationController.js"
import {
  setupOxideTokenSandbox,
  OXIDE_SANDBOX_RELAYER_PRIVATE_KEY,
  type OxideTokenSandbox,
} from "../utils/oxideTokenSandbox.js"
import {
  byAnyEntry,
  classWitnessFor,
  fixtureRail,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  nameClaimGate,
  openRailSpec,
  setupClaimFPC,
  TEST_RAIL_REGISTRATION_BROADCAST,
} from "../utils/claimFpcFixture.js"
import { mintTestTokens } from "../utils/tee/oxidePortalHarness.js"
import { METADATA_DOMAIN_KEY, registerMigrationIdentity } from "./metadataMigrationFixture.js"

const TIMEOUT = 900_000
const RUN = process.env.METADATA_MIGRATION_E2E === "1"
const SOURCE_CHECKOUT = process.env.MIGRATION_V4_CHECKOUT
const LIVE_SOURCE = process.env.METADATA_LIVE_SOURCE === "1"

async function until<T>(read: () => Promise<T | undefined>, timeout = 90_000): Promise<T> {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const value = await read()
    if (value !== undefined) return value
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  throw new Error("Timed out waiting for metadata settlement")
}

describe.skipIf(!RUN)("funded metadata migration through the real relayer", () => {
  let sandbox: OxideTokenSandbox
  let worker: ChildProcess | undefined
  let frozenSource: Awaited<ReturnType<typeof startV4SourceFixture>> | undefined
  beforeAll(async () => {
    if (SOURCE_CHECKOUT && LIVE_SOURCE)
      throw new Error("Choose either MIGRATION_V4_CHECKOUT or METADATA_LIVE_SOURCE for this run")
    if (SOURCE_CHECKOUT) frozenSource = await startV4SourceFixture(SOURCE_CHECKOUT)
    const domainOwner = privateKeyToAccount(METADATA_DOMAIN_KEY).address
    sandbox = await setupOxideTokenSandbox({
      existingTestToken: frozenSource?.asset,
      registration: {
        domainOwner,
        feeBeneficiary: domainOwner,
        registrationMin: 0n,
        registrationFee: 5n * 10n ** 17n,
      },
    })
  }, TIMEOUT)
  afterAll(async () => {
    worker?.kill("SIGTERM")
    await sandbox?.wallet.stop()
    await frozenSource?.stop()
  })

  afterEach(async () => {
    if (worker && worker.exitCode === null) {
      const exited = new Promise((resolve) => worker!.once("exit", resolve))
      worker.kill("SIGTERM")
      await exited
    }
    worker = undefined
  })

  it.each(
    LIVE_SOURCE
      ? (["live-source"] as const)
      : SOURCE_CHECKOUT
      ? (["inter-rollup"] as const)
      : (["compatible", "absent", "legacy-layout", "legacy-passkey"] as const),
  )(
    "resumes %s migration and executes a recurring sponsored transaction",
    async (mode) => {
      const layout =
        mode === "live-source"
          ? "compatible"
          : mode === "legacy-passkey" || mode === "inter-rollup"
          ? "legacy-layout"
          : mode
      const { wallet, node, accounts, sponsoredFeePaymentMethod, oxideStack } = sandbox
      const { publicClient, relayerWallet, l1Deployment: d } = oxideStack
      const admin = accounts[0]!
      const auth = new EcdsaK256AlphaAuthProvider(Fr.random().toBuffer())
      const user = await wallet.createObsidionAccount(Fr.random(), auth)
      const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlphaTest)
      const account = Contract.at(user.getAddress(), artifact, wallet)
      const { contract: broadcaster } = await SIPABroadcasterContract.deploy(
        wallet,
        await getSipaBroadcasterArtifact(),
      ).send({ from: admin.getAddress(), fee: { paymentMethod: sponsoredFeePaymentMethod } })
      const resolver = new SipaSelfResolver(
        123456n,
        new SipaSelfResolver(654321n, { x: 1n, y: 2n }).userPublicKey,
      )
      await setResolverOperator(relayerWallet, publicClient, d.accountMetadataRegistry, {
        publicKey: resolver.resolverPublicKey,
        l2Address: admin.getAddress().toString() as Hex,
        url: "http://localhost:9999",
        oxidePortal: d.pool,
      })
      const bootstrapKey = toHex(Fr.random().toBigInt(), { size: 32 })
      const nameHash = keccak256(toBytes(`settlement-${Date.now()}`))
      const oldRecord = {
        l2Address: admin.getAddress().toString() as Hex,
        rollupVersion: sandbox.rollupVersion,
        publicKey: new SipaSelfResolver(777777n, resolver.resolverPublicKey).userPublicKey,
        resolverOperator: relayerWallet.account!.address,
      }
      const { owner, bootstrap } = await registerMigrationIdentity(sandbox, {
        bootstrapKey,
        nameHash,
        record: oldRecord,
        recipientCommitment: (
          await resolver.resolve(admin.getAddress(), 1, 1)
        ).recipientHash.toString() as Hex,
      })
      const verifyLegacy =
        layout === "compatible"
          ? async () => {}
          : await replaceMetadataRegistry(sandbox, owner, layout)
      if (layout !== "compatible") {
        await setResolverOperator(relayerWallet, publicClient, d.accountMetadataRegistry, {
          publicKey: resolver.resolverPublicKey,
          l2Address: admin.getAddress().toString() as Hex,
          url: "http://localhost:9999",
          oxidePortal: d.pool,
        })
      }
      const destinationResolver = createWalletClient({
        chain: foundry,
        transport: http("http://localhost:8545"),
        account: privateKeyToAccount(
          "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
        ),
      })
      await setResolverOperator(destinationResolver, publicClient, d.accountMetadataRegistry, {
        publicKey: resolver.resolverPublicKey,
        l2Address: admin.getAddress().toString() as Hex,
        url: "http://localhost:9999",
        oxidePortal: d.pool,
      })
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
      const signConsent = await makeSettlementConsent(
        sandbox,
        owner,
        bootstrap,
        mode === "legacy-passkey" ? "passkey" : "bootstrap",
      )
      const commonFpc = {
        fpcAddress: fpc.fpcAddress,
        fpcArtifact: fpc.fpcArtifact,
        user: user.getAddress(),
      }
      const savedBatches = new Map<string, MigrationFundingBatch>()
      const liveSource =
        mode === "live-source" ? await prepareLiveMetadataSource(sandbox, user) : undefined
      let migrationSource: FrozenMetadataMigrationSource | LiveMetadataMigrationSource | undefined =
        mode === "inter-rollup"
          ? new FrozenMetadataMigrationSource({
              runtime: frozenSource!.runtime,
              destinationAsset: d.testToken,
              client: publicClient,
              wallet,
              destination: {
                portal: d.tokenPortal,
                pool: d.pool,
                factory: d.sipaFactory,
                rollupVersion: sandbox.rollupVersion,
                tokenService: sandbox.tokenService,
              },
              selfResolver: resolver,
              broadcaster,
              registered: {
                ...commonFpc,
                railId: registeredRail.railId,
                policy: registeredRail.policy,
              },
              // A 0.2-token source tip covers local execution at the relayer's Anvil gas policy.
              // The actual executor simulation and its profitability gate must still accept it.
              quoteProcessorTip: async () => 2n * 10n ** 17n,
              batches: {
                get: async (id) => savedBatches.get(id),
                set: async (id, batch) => {
                  savedBatches.set(id, structuredClone(batch))
                },
              },
            })
          : undefined
      if (liveSource) {
        expect(await liveSource.portal.isFrozen()).toBe(false)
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
        migrationSource = new LiveMetadataMigrationSource({
          client: publicClient,
          wallet,
          account: user,
          source: {
            portal: liveSource.worker.portal,
            pool: liveSource.worker.pool,
            tokenService: liveSource.tokenService,
          },
          destination: {
            portal: d.tokenPortal,
            pool: d.pool,
            factory: d.sipaFactory,
            rollupVersion: sandbox.rollupVersion,
            tokenService: sandbox.tokenService,
          },
          selfResolver: resolver,
          broadcaster,
          registered: {
            ...commonFpc,
            railId: registeredRail.railId,
            policy: registeredRail.policy,
          },
          quoteProcessorTip: async () => 2n * 10n ** 17n,
          batches: {
            get: async (id) => savedBatches.get(id),
            set: async (id, batch) => {
              savedBatches.set(id, structuredClone(batch))
            },
          },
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
        })
      }
      if (frozenSource) {
        expect(frozenSource.rollup.toLowerCase()).not.toBe(
          (await node.getNodeInfo()).l1ContractAddresses.rollupAddress.toString().toLowerCase(),
        )
        expect(d.testToken.toLowerCase()).toBe(frozenSource.asset.toLowerCase())
      }
      const service = new MetadataMigrationService({
        client: publicClient,
        wallet,
        owner,
        portal: d.tokenPortal,
        destination: {
          chainId: 31337n,
          rollupVersion: sandbox.rollupVersion,
          nameRegistry: d.nameRegistry,
          metadataRegistry: d.accountMetadataRegistry,
          controller: d.registrationController!,
          factory: d.sipaFactory,
          pool: d.pool,
          implementation: d.updateMetadataSIPAImplementation,
          namePortal: d.namePortal!,
        },
        record: {
          ...oldRecord,
          l2Address: user.getAddress().toString() as Hex,
          publicKey: resolver.userPublicKey,
          resolverOperator: destinationResolver.account.address,
        },
        selfResolver: resolver,
        broadcaster,
        tokenService: sandbox.tokenService,
        bootstrap: { ...commonFpc, railId: bootstrapRail.railId, policy: bootstrapRail.policy },
        registered: { ...commonFpc, railId: registeredRail.railId, policy: registeredRail.policy },
        nameClaim: async () => nameClaimGate(witness),
        bindingWitness: async () => witness,
        signConsent,
        accountSetup: async () => {
          if (await user.getIsInitialized()) return {}
          const [x, y] = await auth.getPubkeys()
          return {
            setupCalls: (
              await account.methods.entrypoint_setup_intents_only!(
                padIntentHashes([]),
                Array.from(x),
                Array.from(y),
              ).request()
            ).calls,
            classWitnesses: [await classWitnessFor(await user.getContractInstance())],
            intentHashes: [],
            combinedAuthWitness: await auth.createAuthWit(
              await computeIntentsOnlySignatureHash([]),
            ),
          }
        },
        source: migrationSource ?? {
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
        },
      })

      // Actual price feed and subsidy manager. The relayer runs its normal profitability policy.
      const feedTx = await relayerWallet.deployContract({
        account: relayerWallet.account!,
        chain: relayerWallet.chain,
        abi: MockV3AggregatorAbi,
        bytecode: MockV3AggregatorBytecode,
        args: [8, 3000n * 10n ** 8n],
      })
      const feed = (await publicClient.waitForTransactionReceipt({ hash: feedTx })).contractAddress!
      const canonicalFeed = "0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419"
      await publicClient.request({
        method: "anvil_setCode" as never,
        params: [canonicalFeed, await publicClient.getCode({ address: feed })] as never,
      })
      for (const [slot, value] of [
        [0n, 8n],
        [1n, 3000n * 10n ** 8n],
      ] as const) {
        await publicClient.request({
          method: "anvil_setStorageAt" as never,
          params: [canonicalFeed, toHex(slot, { size: 32 }), toHex(value, { size: 32 })] as never,
        })
      }
      const manager = await deployDepositSubsidyManager(
        createExtendedL1Client(
          ["http://localhost:8545"],
          OXIDE_SANDBOX_RELAYER_PRIVATE_KEY,
          foundry,
        ),
        EthAddress.fromString(relayerWallet.account!.address),
        EthAddress.fromString(d.tokenPortal),
        EthAddress.fromString(canonicalFeed),
        EthAddress.fromString(d.sipaFactory),
      )
      const executor = migrationSource
        ? await deployOperationExecutor(
            createExtendedL1Client(
              ["http://localhost:8545"],
              OXIDE_SANDBOX_RELAYER_PRIVATE_KEY,
              foundry,
            ),
          )
        : undefined
      const dir = await mkdtemp(join(tmpdir(), "wallet-metadata-settlement-"))
      const configPath = join(dir, "config.json")
      const statusPath = join(dir, "status.json")
      await writeFile(
        configPath,
        JSON.stringify({
          runtime: resolve("../backend/oxide-relayer/runtime"),
          nodeUrl: "http://localhost:8080",
          l1Url: "http://localhost:8545",
          chainId: 31337,
          registry: d.nameRegistry,
          metadataRegistry: d.accountMetadataRegistry,
          factory: d.sipaFactory,
          pool: d.pool,
          portal: d.tokenPortal,
          l2Token: sandbox.tokenContract.address.toString(),
          broadcaster: broadcaster.address.toString(),
          rollupVersion: sandbox.rollupVersion.toString(),
          database: join(dir, "state.sqlite"),
          status: statusPath,
          settlement: {
            depositSubsidyManager: manager.toString(),
            executor: executor?.toString(),
            liveSource: liveSource?.worker,
          },
        }),
      )
      const startWorker = () =>
        spawn(process.execPath, [resolve("test/migration/discoveryWorker.mjs"), configPath], {
          stdio: "inherit",
        })
      worker = startWorker()
      const status = async () => {
        if (worker?.exitCode != null) throw new Error(`Relayer exited ${worker.exitCode}`)
        return JSON.parse(await readFile(statusPath, "utf8").catch(() => "{}"))
      }
      await until(async () => (await status()).ready || undefined)
      const storage = {
        getItem: async () => readFile(join(dir, "wallet.json"), "utf8").catch(() => null),
        setItem: async (_key: string, value: string) => writeFile(join(dir, "wallet.json"), value),
      }
      let controller = new MetadataMigrationController(storage, service, "migration")
      await controller.advance(true)
      expect(controller.getSnapshot()?.error).toBeUndefined()
      expect(controller.getSnapshot()?.bootstrapTx).toBeDefined()
      await until(async () => (await status()).sipas?.length === 1 || undefined)
      worker.kill("SIGTERM")
      await new Promise((resolve) => worker!.once("exit", resolve))
      worker = startWorker()
      controller = new MetadataMigrationController(storage, service, "migration")
      await controller.load()
      const funding = await service.funding(controller.getSnapshot()!.plan!)
      const gross = 2n * 10n ** 18n
      if (!migrationSource)
        await mintTestTokens(relayerWallet, publicClient, d.testToken, funding.address, gross)
      if (liveSource) {
        await controller.advance()
        expect(controller.getSnapshot()?.error).toBeUndefined()
      }
      const sweep = await until(async () =>
        (await readSweepEvents(publicClient, funding.address)).at(-1),
      )
      if (!migrationSource) expect(sweep.amount).toBe(gross - funding.fee)
      else expect(sweep.amount).toBeGreaterThan(0n)
      const messageKey = await readDepositMessageKey(
        publicClient,
        d.tokenPortal,
        sweep.txHash,
        sweep.index,
      )
      await waitForSandboxL1ToL2Message(wallet, admin, messageKey!, {
        feePaymentMethod: sponsoredFeePaymentMethod,
      })
      await controller.advance()
      expect(controller.getSnapshot()?.error).toBeUndefined()
      expect(controller.getSnapshot()?.subscriptionTx).toBeDefined()
      controller = new MetadataMigrationController(storage, service, "migration")
      await controller.load()
      await controller.advance()
      if (migrationSource) {
        await until(async () => {
          const record = await controller.advance()
          if (record?.phase === "needsAttention") throw new Error(record.error)
          if (record?.phase === "done") return true
          for (const batch of savedBatches.values()) {
            if (!batch.broadcastTx || batch.received) continue
            for (const remainingSweep of await readSweepEvents(
              publicClient,
              batch.recipient,
              BigInt(batch.fromBlock),
            )) {
              const key = await readDepositMessageKey(
                publicClient,
                d.tokenPortal,
                remainingSweep.txHash,
                remainingSweep.index,
              )
              if (key)
                await waitForSandboxL1ToL2Message(wallet, admin, key, {
                  feePaymentMethod: sponsoredFeePaymentMethod,
                })
            }
          }
          return undefined
        }, 300_000)
        expect(await migrationSource.remainingComplete()).toBe(true)
        expect([...savedBatches.keys()].some((key) => key.startsWith("remaining"))).toBe(true)
        // Metadata and ordinary deposits have distinct deployed fees.
        const ordinaryFee = await readDepositFee(
          publicClient,
          await readDepositSIPAImplementation(publicClient, d.sipaFactory, d.pool),
        )
        expect(await sandbox.tokenService.getBalance(user)).toBe(
          (liveSource?.total ?? frozenSource!.total) - 4n * 10n ** 17n - funding.fee - ordinaryFee,
        )
        if (liveSource) expect(await liveSource.portal.isFrozen()).toBe(false)
      }
      expect(controller.getSnapshot()).toMatchObject({ phase: "done", allowance: "registered" })
      if (!migrationSource) expect(await sandbox.tokenService.getBalance(user)).toBe(sweep.amount)
      // Execute a further transaction through sponsor, demonstrating usable recurring allowance.
      const ordinary = await resolver.resolveAddress({
        user: user.getAddress(),
        day: 2,
        nonce: 3,
        publicClient,
        sipaFactory: d.sipaFactory,
        depositPool: d.pool,
        rollupVersion: sandbox.rollupVersion,
      })
      const innerCalls = (
        await buildSipaBroadcast(broadcaster, {
          recipient: user.getAddress(),
          sharedSecretSalt: ordinary.resolution.messageSecret,
          implementation: EthAddress.fromString(ordinary.sipaArgs.implementation),
          recoveryAddress: ordinary.resolution.recoveryAddress,
          depositPool: EthAddress.fromString(d.pool),
          resweepable: true,
          intent: ordinary.intent,
        }).request()
      ).calls
      const payload = await buildClaimSponsorPayload({
        ...commonFpc,
        railId: registeredRail.railId,
        policy: registeredRail.policy,
        innerCalls,
      })
      await wallet.sendTx(payload, {
        from: NO_FROM,
        sendMessagesAs: user.getAddress(),
        additionalScopes: [user.getAddress()],
        fee: claimFpcSponsoredFee(registeredRail.policy, innerCalls),
      })
      expect((await service.observe(controller.getSnapshot()!)).recurringSponsorship).toBe(true)
      await verifyLegacy()
    },
    TIMEOUT,
  )
})
