import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { MigrationFundingBatch } from "@obsidion/core/types"
import { SIPAAbi } from "@obsidion/l1-contracts/artifacts.js"
import { setResolverOperator } from "@obsidion/l1-contracts/account_metadata_registry.js"
import { MigrationExecutorAbi } from "@obsidion/l1-contracts/artifacts.js"
import { readRecordUpdateResult } from "@obsidion/app-client/record_update.js"
import {
  createWalletClient,
  erc20Abi,
  http,
  keccak256,
  parseEventLogs,
  toBytes,
  toHex,
  zeroAddress,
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
import { readPortalDeposits } from "../../../sdk/src/services/sipa/sipaChain.js"
import {
  migrationDirectAnnouncementCalls,
  migrationDirectCommitment,
  migrationSipaCoordinates,
} from "../../../sdk/src/services/migration/migrationDeposit.js"
import { claimBaseFee } from "../../../sdk/src/relay/index.js"
import { waitForSandboxL1ToL2Message } from "../../../sdk/src/utils/helper.js"
import { setupAdditionalPXE } from "../../../sdk/test/utils/helper.js"
import type { OxideTokenSandbox } from "../../../sdk/test/utils/oxide/oxideTokenSandbox.js"
import {
  TEST_NAME_PORTAL_RECIPIENT,
  type ClaimFPCFixture,
} from "../../../sdk/test/utils/claimFpc/claimFpcFixture.js"
import { setupRelay, type RelayFixture } from "../../../sdk/test/utils/relay/relayFixture.js"
import { MetadataMigrationController } from "../../src/core/migration/MetadataMigrationController"
import { MigrationFundingStore } from "../../src/core/migration/MigrationFundingStore"
import {
  deployMigrationExecutorFeature,
  migrationDestination,
  recordUpdateSigner,
  registerMigrationIdentity,
  sandboxDepositRail,
  setupMigrationSandbox,
  userOperationCost,
  walletStorage,
} from "./metadataMigration/fixture"
import { deployMigrationClaimFpc, notifyName, upgradeRails } from "./metadataMigration/rails"
import { replaceMetadataRegistry } from "./metadataMigration/registry"
import {
  accountKeys,
  createPasskeyUsers,
  FROZEN_NOTES,
  frozenSourceWorld,
} from "./metadataMigration/frozenSource"
import { prepareV5FrozenSource, type V5FrozenSource } from "./metadataMigration/v5Source"

/**
 * Metadata migration through the wallet's durable controller and aztec-relay: the account update and each refund is
 * a relay request in a sponsored batch on the destination's ClaimFPC, and aztec-relay's relayer runs it on L1. The
 * wallet restarts during settlement. The record update costs the account nothing, and every source's funds land in
 * full.
 *
 * `compatible` keeps the destination record; `absent` starts from an empty destination registry. Their account
 * update opens the migration rail with the account's name claim, and its name notification then opens the
 * registered rail. `registered` is `compatible` for an account that holds the registered rail's allowance before the
 * run: its update rides that rail, and the migration rail stays unopened.
 *
 * `two-rollup-frozen` freezes a portal on another rollup once its two notes and an unspent deposit are proven, and
 * before a checkpoint absorbs one more deposit; it spends the first deposit on L2 after the freeze. A frozen source
 * moves only funds: the destination deploys a migration executor for it, and a funds-only run asks for the refunds
 * of the notes, each deposit, and the unprocessed one through the L1 Inbox, before the record update runs on L1.
 * Each refund is one relay request for the frozen portal's refund, on the migration rail and with no tip, which the
 * executor deposits straight into the destination portal. The deposit rail learns of each one from its L2
 * announcement and claims it. `two-rollup-deposits` freezes a portal holding only deposits.
 *
 * Runs on the light node (`scripts/run_test.sh test/e2e/metadataSettlement.e2e.ts`), or on `aztec start
 * --local-network` (`pnpm test:e2e:metadata-settlement`). The two-rollup modes need the compiled refund circuits
 * (`pnpm --filter @obsidion/oxide-build build:refund-circuits`) and a second rollup on the same L1: with
 * `METADATA_TWO_ROLLUP=1`, the light world's other rollup; on the sandbox, a second local network on its anvil
 * (`destinationRollup.sh` in sandbox-env), with `METADATA_SOURCE_NODE_URL` set to the source rollup's node, and
 * `AZTEC_NODE_URL` and `AZTEC_NODE_ADMIN_URL` to the destination's.
 *
 * `v5-frozen` (`METADATA_V5_SOURCE=1`) migrates from the Oxide v5 release on Aztec 5.2.0. Oxide's pinned source runner
 * runs it on the sandbox's anvil, and the web wallet's v5 bundle (`@obsidion/generation-v5`, built or fetched) reads
 * and refunds its snapshot in a fresh headless browser after the source node stops. The test makes two deposits for
 * the account's v5 address, which the freeze archive holds. The runner artifact comes from Oxide's private
 * `migration-sources` release through the GitHub REST API, with `GH_TOKEN` or `GITHUB_TOKEN`, or from
 * `MIGRATION_SOURCE_ARTIFACTS`.
 */

const TWO_ROLLUP = !!process.env.METADATA_SOURCE_NODE_URL || process.env.METADATA_TWO_ROLLUP === "1"
const MODES = TWO_ROLLUP
  ? (["two-rollup-frozen", "two-rollup-deposits"] as const)
  : process.env.METADATA_V5_SOURCE === "1"
  ? (["v5-frozen"] as const)
  : (["compatible", "absent", "registered"] as const)
/** Anvil account 3: the destination record's resolver operator. */
const DESTINATION_RESOLVER_KEY =
  "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6"
const L1_URL = process.env.SANDBOX_L1_RPC_URL ?? "http://localhost:8545"

async function until<T>(read: () => Promise<T | undefined>, timeout = 180_000): Promise<T> {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const value = await read()
    if (value !== undefined) return value
    await new Promise((done) => setTimeout(done, 500))
  }
  throw new Error("Timed out waiting for metadata settlement")
}

let sandbox: OxideTokenSandbox
let relay: RelayFixture
beforeAll(async () => {
  sandbox = await setupMigrationSandbox(MODES[0] === "v5-frozen")
})
// aztec-relay on the destination: its L1 contracts, its ledger, and a relayer in this process.
beforeAll(async () => {
  relay = await setupRelay(sandbox.wallet, sandbox.accounts[0]!, sandbox.sponsoredFeePaymentMethod)
  // A relayer skips the requests mined before its first poll.
  await relay.pollRelayer()
})
afterAll(async () => {
  await sandbox?.wallet.stop()
})

describe.each(MODES)("metadata migration through aztec-relay's relayer", (mode) => {
  let source: Awaited<ReturnType<typeof frozenSourceWorld>> | undefined
  let v5: { keys: ReturnType<typeof accountKeys>; source: V5FrozenSource } | undefined
  let fpc: ClaimFPCFixture
  // The frozen source is setup: a second portal stack, its TEE attestation verified on the L1 sim, and funds bridged
  // through proven blocks. It runs under the hook's time limit, so the case's limit covers the migration alone.
  beforeAll(async () => {
    if (TWO_ROLLUP)
      source = await frozenSourceWorld(
        sandbox,
        mode === "two-rollup-deposits" ? "deposits" : "notes",
      )
    if (mode === "v5-frozen") {
      const keys = accountKeys()
      v5 = { keys, source: await prepareV5FrozenSource(sandbox, keys) }
    }
  })
  beforeAll(async () => {
    fpc = await deployMigrationClaimFpc(sandbox, relay)
  })
  afterAll(async () => {
    await v5?.source.stop()
    await source?.chain.wallet.stop()
  })

  it(`resumes ${mode} migration and executes a recurring sponsored transaction`, async () => {
    const { wallet, accounts, oxideStack } = sandbox
    const { publicClient, relayerWallet, l1Deployment: d } = oxideStack
    const admin = accounts[0]!
    const sourceChain = source?.chain
    const v5Source = v5?.source
    const keys = source?.keys ?? v5?.keys ?? accountKeys()
    const [user, sourceUser] = source
      ? [source.user, source.sourceUser]
      : v5
      ? await createPasskeyUsers([sandbox], keys)
      : [
          await wallet.createObsidionAccount(
            Fr.random(),
            new EcdsaK256AlphaAuthProvider(Fr.random().toBuffer()),
          ),
        ]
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
    const signer = await recordUpdateSigner(sandbox, owner)
    const rails = upgradeRails(sandbox, fpc, {
      user: user.getAddress(),
      owner,
      bootstrapKey,
      nameHash,
    })
    const { migration, registered } = rails
    const destination = migrationDestination(sandbox)
    const context = {
      client: publicClient,
      claimBaseFee: () => claimBaseFee(publicClient),
      wallet,
      owner,
      destination,
      selfResolver: resolver,
      token: sandbox.tokenContract,
      tokenService: sandbox.tokenService,
      migration,
      migrationGate: rails.migrationGate,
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
    const storage = await walletStorage()
    const frozenSource = source?.frozen
    const frozenFunds = frozenSource ?? v5Source
    // A frozen source moves only through its destination's migration executor: the destination
    // deploys one for the frozen portal and lists it as a feature, as before the freeze.
    const feature =
      frozenFunds &&
      (await deployMigrationExecutorFeature(sandbox, frozenFunds.tuple.portal as Hex))
    const route =
      frozenFunds &&
      migrationRouteFor(feature!.deployment, frozenFunds.tuple.portal as Hex, d.tokenPortal as Hex)
    if (frozenFunds) expect(route).toBeDefined()
    const sourceBalance = () =>
      publicClient.readContract({
        address: d.testToken,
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
        account: user,
        source: { tuple: frozenSource.tuple, tokenService: frozenSource.tokenService },
        batches: fundsBatches,
      }
    }
    // Each wallet restart rebuilds the sources, services and controllers from storage alone.
    // The v5 bundle refunds through the destination's migration executor, as the web wallet's does. No tip is paid.
    const v5Runtime = async () =>
      frozenRuntimeFromSourceGeneration(
        await v5Source!.bundle.refundRuntime(v5Source!.tuple, zeroAddress),
        undefined,
        route,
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
        ...(recoveryOnly ? { recoveryOnly: true } : {}),
        record: {
          ...oldRecord,
          l2Address: user.getAddress().toString() as Hex,
          publicKey: resolver.userPublicKey,
          resolverOperator: destinationResolver.account.address,
        },
        registered,
        namePortalRecipient: TEST_NAME_PORTAL_RECIPIENT,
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
    const fundsRun = async () => {
      const restarted = new MetadataMigrationController(
        storage,
        serviceFor(await frozenMigrationSource(), true),
        "funds-migration",
      )
      await restarted.load()
      return restarted
    }
    const fundsRemaining = async () => {
      const out: MigrationFundingBatch[] = []
      for (let i = 0; ; i++) {
        const batch = await fundsBatches.get(`remaining-${i}`)
        if (!batch) return out
        out.push(batch)
      }
    }
    // An announcement to the account on the destination token: a call that any rail's batch may carry.
    const announcement = async () => {
      const account = {
        selfResolver: resolver,
        token: sandbox.tokenContract,
        recipient: user.getAddress(),
        recoveryAccount: owner,
      }
      const { day, nonce } = migrationSipaCoordinates()
      const { recipientCommitment } = await migrationDirectCommitment(account, day, nonce)
      return migrationDirectAnnouncementCalls(account, day, nonce, recipientCommitment)
    }
    if (mode === "registered") {
      // The NamePortal attested the account's name when it registered, and its wallet opened the registered rail.
      await notifyName(sandbox, owner, TEST_NAME_PORTAL_RECIPIENT)
      await rails.openRegistered(await announcement())
    }
    let controller = new MetadataMigrationController(storage, service, "migration")
    await controller.advance(true)
    expect(controller.getSnapshot()?.error).toBeUndefined()
    expect(controller.getSnapshot()?.bootstrapTx).toBeDefined()
    const plan = JSON.parse(controller.getSnapshot()!.plan!) as {
      fromBlock: string
      recordUpdate: string
    }
    const { update } = JSON.parse(plan.recordUpdate, (_, v) =>
      v && typeof v === "object" && "bigint" in v ? BigInt(v.bigint) : v,
    )
    const updateResult = () =>
      readRecordUpdateResult(publicClient, update, { fromBlock: BigInt(plan.fromBlock) })
    let funds = frozenFunds && (await fundsRun())
    if (funds) {
      // The frozen source moves funds only: each batch is a refund the migration executor deposits straight into
      // the destination portal, with no tip and no SIPA. The run asks for them while no relayer has run the account
      // update, each in a transaction of its own.
      await funds.advance(true)
      expect(funds.getSnapshot()?.error).toBeUndefined()
      expect(funds.getSnapshot()?.bootstrapTx).toBeUndefined()
      const asked = [
        controller.getSnapshot()!.bootstrapTx,
        ...(await fundsRemaining()).map((batch) => batch.broadcastTx),
      ]
      expect(asked.length).toBeGreaterThan(1)
      expect(asked.every(Boolean)).toBe(true)
      expect(new Set(asked).size).toBe(asked.length)
      expect(await updateResult()).toMatchObject({ status: "not-run" })
      // The wallet restarts once the refunds are asked, before a deposit is claimed.
      funds = await fundsRun()
    }
    // The wallet restarts between publication and settlement. The relayer runs the record update.
    controller = await restartWallet()
    await until(async () => {
      await relay.pollRelayer()
      const record = await controller.advance()
      if (record?.phase === "needsAttention")
        throw new Error(record.error?.detail ?? record.error?.code)
      return record?.phase === "done" || undefined
    }, 600_000)
    expect(await updateResult()).toMatchObject({ status: "succeeded", recordHeld: true })
    // The record update cost the account nothing: it holds no ETH and pays no gas.
    expect(await userOperationCost(sandbox, update.userOpHash, BigInt(plan.fromBlock))).toBe(0n)
    expect(await publicClient.getBalance({ address: owner })).toBe(0n)
    expect(controller.getSnapshot()?.error).toBeUndefined()
    // The registration run moved nothing and charged nothing.
    expect(await sandbox.tokenService.getBalance(user)).toBe(0n)
    if (funds && frozenFunds) {
      const run = funds
      await until(async () => {
        await relay.pollRelayer()
        const record = await run.advance()
        if (record?.phase === "needsAttention")
          throw new Error(record.error?.detail ?? record.error?.code)
        if (record?.phase === "done") return true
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
      // What the source held lands on the destination in full: the migration rail, not the user, pays the relayer.
      expect(await sandbox.tokenService.getBalance(user)).toBe(frozenFunds.total)
      expect(sourceBefore! - (await sourceBalance())).toBe(frozenFunds.total)
      // A fresh device, holding only the account's keys, rebuilds the same balance from chain data alone.
      const device = await setupAdditionalPXE(sandbox, `pxe-fresh-${Date.now()}`)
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
        // The snapshot answered every node read of the recovery but the predicted fees, which
        // fall back to the current fees.
        expect(Object.keys(v5Source.bundle.nodeErrors())).toEqual(["aztec_getPredictedMinFees"])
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
    // The upgrade ran on the migration rail alone, unless the account held the registered rail's allowance.
    expect(await rails.holds(migration)).toBe(mode !== "registered")
    if (mode !== "registered") {
      expect(await rails.holds(registered)).toBe(false)
      // The record update's name notification opens the registered rail.
      await rails.openRegistered(await announcement())
    }
    // A further transaction through the registered rail proves the recurring allowance.
    await rails.spendRegistered(await announcement())
    expect(await service.observeSubmitted(controller.getSnapshot()!)).toEqual({ kind: "complete" })
  })
})
