import { NO_FROM } from "@aztec/aztec.js/account"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { isL1ToL2MessageReady } from "@aztec/aztec.js/messaging"
import { TxHash, TxStatus, TxExecutionResult } from "@aztec/stdlib/tx"
import type { FunctionCall } from "@aztec/stdlib/abi"
import {
  decodeMetadataUpdateIntentData,
  decodeMetadataUpdateProofs,
  encodeUserRecordMetadata,
  readMetadataStateHash,
  readNameOf,
  userRecordStateHash,
  OxidePortalContract,
  type L1Operation,
  type UserRecordArg,
} from "@oxide/l1-contracts"
import { erc20Abi, keccak256, toHex, type Address, type Hex, type PublicClient } from "viem"
import {
  prepareMetadataUpdate,
  assertMetadataUpdateFresh,
  readMetadataDestinationState,
  type MetadataDestination,
  type PreparedMetadataUpdate,
} from "./metadataMigration.js"
import {
  prepareMigrationBootstrap,
  claimFpcIdentitySubscribed,
  type MigrationBootstrapOptions,
} from "./migrationBootstrap.js"
import {
  buildClaimSubscribePayload,
  buildClaimSponsorPayload,
  type OxideAccountBinding,
} from "../feePaymentMethod/claimSponsoredCall.js"
import { claimFpcSponsoredFee } from "../feePaymentMethod/claimFpcBatchGas.js"
import { claimFpcSubscriptionUses, hasClaimFpcSubscription } from "./claimSponsor.js"
import {
  findRegistrationMessage,
  registrationInbox,
  REGISTRATION_MESSAGE_SECRET,
} from "./registrationMessage.js"
import { readSweepEvents, readDepositMessageKey } from "./sipaClaim.js"
import { SipaSelfResolver } from "./sipaSelfResolve.js"
import { buildSipaBroadcast } from "./sipaIntents.js"
import type { TokenService } from "./TokenService.js"
import type { ObsidionAccount } from "../obsidion/alpha/account/ObsidionAccount.js"
import type { ContractService } from "@obsidion/contracts"
import { buildAccountBatchCall } from "./claimSponsor.js"
import { computeIntentsOnlySignatureHash } from "../feePaymentMethod/sponsoredCall.js"

/** Build optional account setup inside the metadata batch, using the destination account's signer. */
export async function prepareMetadataAccountSetup(
  wallet: MigrationBootstrapOptions["wallet"],
  contracts: ContractService,
  account: ObsidionAccount,
): ReturnType<MetadataMigrationServiceOptions["accountSetup"]> {
  if (await account.getIsInitialized()) return {}
  const auth = account.getAuthProvider()
  const [x, y] = await auth.getPubkeys()
  const { call, classWitness } = await buildAccountBatchCall(
    wallet,
    contracts,
    account.getAddress(),
    [],
    { x: Array.from(x), y: Array.from(y) },
  )
  return {
    setupCalls: [call],
    classWitnesses: [classWitness],
    intentHashes: [],
    combinedAuthWitness: await auth.createAuthWit(await computeIntentsOnlySignatureHash([])),
  }
}

/** A source generation supplies public DTOs; its Aztec objects/prover never cross into this SDK. */
export interface MetadataMigrationSource {
  /** Includes source rollup, portal, Pool, asset and proof generation. */
  identity: string
  /** Read actual source state. This must not freeze a live deployment. */
  state(): Promise<"live" | "frozen" | "empty">
  /**
   * Select one sufficient batch, after the source processor tip and conversion/slippage.
   * The returned net amount is denominated in the destination deposit asset. Reject an
   * unavailable settlement route or uneconomic execution before authorizing a broadcast.
   */
  prepare(
    recipient: Address,
    minimumNetAmount: bigint,
  ): Promise<{
    id: string
    netAmount: bigint
    operation?: L1Operation
  }>
  /** Rebuild from source data and verify the selected batch still pays the specified SIPA. */
  restore(id: string, recipient: Address): Promise<{ netAmount: bigint; operation?: L1Operation }>
  /** Live burn only. Must durably record its tx before RPC and reconcile it on retries. */
  fund(id: string, recipient: Address): Promise<void>
  /** Existing source recovery adapter, restricted to ordinary DepositSIPAs after bootstrap. */
  recoverRemaining(): Promise<void>
  remainingComplete(): Promise<boolean>
}

type FpcOptions = MigrationBootstrapOptions["fpc"]

export interface MetadataMigrationServiceOptions {
  client: PublicClient
  wallet: MigrationBootstrapOptions["wallet"]
  destination: MetadataDestination
  portal: Address
  owner: Address
  record: UserRecordArg
  selfResolver: SipaSelfResolver
  broadcaster: MigrationBootstrapOptions["broadcaster"]
  tokenService: TokenService
  source: MetadataMigrationSource
  bootstrap: FpcOptions
  registered: FpcOptions
  nameClaim(): Promise<
    Extract<MigrationBootstrapOptions["sponsorship"], { kind: "bootstrap" }>["gate"]
  >
  bindingWitness(nameHash: Hex): Promise<OxideAccountBinding>
  signConsent(digest: Hex): Promise<Hex>
  /** Optional account setup and its class/auth witnesses, prepared before consuming sponsorship. */
  accountSetup(): Promise<
    Pick<MigrationBootstrapOptions, "setupCalls"> &
      Pick<FpcOptions, "classWitnesses" | "intentHashes" | "combinedAuthWitness" | "extraCapsules">
  >
  /** Scan bound captured before publication, persisted with the signed plan. */
  fromBlock?: bigint
}

interface Plan {
  binding: string
  day: number
  nonce: number
  fromBlock: string
  intentData: Hex
  proofs: Hex
  sourceState: "live" | "frozen" | "empty"
  sourceBatch?: string
}

/** Contract adapter used by the shared front-core durable driver. No L1 writes or relayer requests. */
export class MetadataMigrationService {
  private prepared?: { plan: string; batch: Awaited<ReturnType<typeof prepareMigrationBootstrap>> }
  constructor(private readonly options: MetadataMigrationServiceOptions) {}

  async needsMigration(): Promise<boolean> {
    const o = this.options
    const name = await readNameOf(o.client, o.destination.nameRegistry, o.owner)
    if (/^0x0+$/.test(name)) return false
    return (
      (await readMetadataStateHash(o.client, o.destination.controller, o.owner)) !==
      userRecordStateHash(o.record)
    )
  }

  async funding(raw: string) {
    const { sipa, plan } = await this.restore(raw)
    const { readDepositFee } = await import("./sipaClaim.js")
    const o = this.options
    const token = (
      await new OxidePortalContract(o.client as never, o.portal).getUnderlying()
    ).toString() as Address
    const [fee, decimals, symbol] = await Promise.all([
      readDepositFee(o.client, o.destination.implementation),
      o.client.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }),
      o.client.readContract({ address: token, abi: erc20Abi, functionName: "symbol" }),
    ])
    return {
      address: sipa,
      fee,
      minimumAmount: fee + 1n,
      token,
      decimals,
      symbol,
      external: plan.sourceState === "empty",
    }
  }

  async binding(): Promise<string> {
    const o = this.options
    return keccak256(
      toHex(
        JSON.stringify({
          source: o.source.identity,
          destination: Object.values(o.destination).map(String),
          portal: o.portal,
          owner: o.owner,
          record: encodeUserRecordMetadata(o.record),
          fpc: o.bootstrap.fpcAddress.toString(),
          bootstrap: o.bootstrap.railId,
          registered: o.registered.railId,
          resolver: [
            o.selfResolver.resolverPublicKey.x.toString(),
            o.selfResolver.resolverPublicKey.y.toString(),
          ],
        }),
      ),
    )
  }

  async prepare(): Promise<string> {
    const o = this.options
    if (!o.bootstrap.fpcAddress.equals(o.registered.fpcAddress)) {
      throw new Error("Bootstrap and recurring rails must belong to the same destination FPC")
    }
    if (!o.bootstrap.user.equals(o.registered.user)) {
      throw new Error("Bootstrap and recurring sponsorship must name the same destination account")
    }
    const info = await o.wallet.node.getNodeInfo()
    if (BigInt(info.rollupVersion) !== o.destination.rollupVersion) {
      throw new Error("The wallet is connected to a different destination rollup")
    }
    const resolution = await o.selfResolver.resolve(
      o.bootstrap.user,
      Math.floor(Date.now() / 86_400_000),
    )
    const metadata = await prepareMetadataUpdate({
      client: o.client,
      destination: o.destination,
      owner: o.owner,
      record: o.record,
      fpc: o.bootstrap.fpcAddress.toString() as Hex,
      recipientCommitment: resolution.recipientHash.toString() as Hex,
      recoveryAddress: resolution.recoveryAddress.toString() as Address,
      signConsent: o.signConsent,
    })
    const sourceState = await o.source.state()
    const batch =
      sourceState === "empty" ? undefined : await o.source.prepare(metadata.sipa, metadata.fee + 1n)
    if (batch && batch.netAmount <= metadata.fee)
      throw new Error("The first batch cannot fund the migration fee and a positive deposit")
    if (sourceState === "frozen" && !batch?.operation)
      throw new Error("Frozen migration requires a source refund operation")
    if (sourceState === "live" && batch?.operation)
      throw new Error("A live source must use its withdrawal path")
    // Preparing the real payload also checks the call budget, gate and every signature before
    // front-core persists the plan. It does not prove or submit a transaction.
    const prepared = await this.bootstrap(metadata, resolution.messageSecret, batch?.operation)
    const plan = JSON.stringify({
      binding: await this.binding(),
      day: resolution.day,
      nonce: resolution.nonce,
      fromBlock: String(o.fromBlock ?? (await o.client.getBlockNumber())),
      intentData: metadata.intentData,
      proofs: metadata.proofs,
      sourceState,
      sourceBatch: batch?.id,
    } satisfies Plan)
    this.prepared = { plan, batch: prepared }
    return plan
  }

  private async restore(raw: string, verifyConsent = false) {
    const o = this.options
    const plan = JSON.parse(raw) as Plan
    if (plan.binding !== (await this.binding()))
      throw new Error("Migration account or deployment changed")
    const resolution = await o.selfResolver.resolve(o.bootstrap.user, plan.day, plan.nonce)
    const intent = decodeMetadataUpdateIntentData(plan.intentData)
    const signature = decodeMetadataUpdateProofs(plan.proofs)
    // Re-derive routing from the current trusted context. Persisted calldata never chooses a
    // different recipient or registry. Consent is checked again before a new publication.
    if (
      intent.metadata.toLowerCase() !== encodeUserRecordMetadata(o.record).toLowerCase() ||
      intent.owner.toLowerCase() !== o.owner.toLowerCase() ||
      intent.metadataRegistry.toLowerCase() !== o.destination.metadataRegistry.toLowerCase() ||
      intent.recipientCommitment.toLowerCase() !==
        resolution.recipientHash.toString().toLowerCase() ||
      intent.namePortalRecipient.toLowerCase() !==
        o.bootstrap.fpcAddress.toString().toLowerCase() ||
      intent.namePortal.toLowerCase() !== o.destination.namePortal.toLowerCase() ||
      intent.rollupVersion !== o.destination.rollupVersion
    ) {
      throw new Error("Stored migration intent does not match the destination")
    }
    if (verifyConsent) {
      const metadata = await prepareMetadataUpdate({
        client: o.client,
        destination: o.destination,
        owner: o.owner,
        record: o.record,
        fpc: o.bootstrap.fpcAddress.toString() as Hex,
        recipientCommitment: resolution.recipientHash.toString() as Hex,
        recoveryAddress: resolution.recoveryAddress.toString() as Address,
        signConsent: async () => signature,
      })
      if (metadata.intentData !== plan.intentData)
        throw new Error("Metadata state changed; prepare migration again")
      return { plan, resolution, metadata, sipa: metadata.sipa }
    }
    const { predictSIPA } = await import("@oxide/l1-contracts")
    const sipa = await predictSIPA(
      o.client,
      o.destination.factory,
      o.destination.implementation,
      keccak256(plan.intentData),
      resolution.recoveryAddress.toString() as Address,
      o.destination.rollupVersion,
      false,
    )
    return { plan, resolution, sipa, metadata: undefined }
  }

  private async recurring(): Promise<boolean> {
    const o = this.options
    if (
      (await claimFpcSubscriptionUses(
        o.wallet,
        o.registered.fpcAddress,
        o.registered.fpcArtifact,
        o.registered.user,
        o.registered.railId,
      )) > 0
    )
      return true
    if (
      !(await hasClaimFpcSubscription(
        o.wallet,
        o.registered.fpcAddress,
        o.registered.fpcArtifact,
        o.registered.user,
        o.registered.railId,
      ))
    )
      return false
    // A zero-use note may refill. Ask the contract through a read-only sponsor simulation,
    // using its actual anchor and policy instead of duplicating the refill calculation.
    const innerCalls = await this.receiveCalls(0, 0)
    const payload = await buildClaimSponsorPayload({ ...o.registered, innerCalls })
    try {
      await o.wallet.simulateTx(payload, {
        from: NO_FROM,
        additionalScopes: [o.registered.user],
        fee: claimFpcSponsoredFee(o.registered.policy, innerCalls),
      })
      return true
    } catch (error) {
      if (String(error).includes("allowance exhausted")) return false
      throw error
    }
  }

  private async bootstrap(
    metadata: PreparedMetadataUpdate,
    messageSecret: Fr,
    refund?: L1Operation,
  ) {
    const o = this.options
    const recurring = await this.recurring()
    const setup = await o.accountSetup()
    return prepareMigrationBootstrap({
      client: o.client,
      wallet: o.wallet,
      metadata,
      broadcaster: o.broadcaster,
      messageSecret,
      refund,
      setupCalls: setup.setupCalls,
      sponsorship: recurring
        ? { kind: "registered" }
        : { kind: "bootstrap", gate: await o.nameClaim() },
      fpc: { ...(recurring ? o.registered : o.bootstrap), ...setup },
    })
  }

  async broadcast(raw: string, beforeSubmit: (txHash: string) => Promise<void>): Promise<void> {
    const o = this.options
    const { plan, resolution, metadata, sipa } = await this.restore(raw, true)
    if ((await o.source.state()) !== plan.sourceState)
      throw new Error("Source state changed; prepare migration again")
    const batch = plan.sourceBatch ? await o.source.restore(plan.sourceBatch, sipa) : undefined
    if (batch && batch.netAmount <= metadata!.fee)
      throw new Error("Source batch no longer covers migration funding")
    // Reuse every collected signature in this process. A cold restart re-creates only the
    // unpublished L2 batch; metadata consent remains the signed public plan on disk.
    const prepared =
      this.prepared?.plan === raw
        ? this.prepared.batch
        : await this.bootstrap(metadata!, resolution.messageSecret, batch?.operation)
    await o.wallet.sendTx(prepared.payload, {
      ...prepared.sendOptions,
      beforeSubmit: async (hash) => {
        await assertMetadataUpdateFresh(o.client, metadata!)
        await beforeSubmit(hash)
      },
    })
  }

  async fund(raw: string): Promise<void> {
    const { plan, sipa } = await this.restore(raw)
    const state = await readMetadataDestinationState(
      this.options.client,
      this.options.destination,
      this.options.owner,
    )
    const intent = decodeMetadataUpdateIntentData(plan.intentData)
    if (state !== intent.expectedStateHash && state !== userRecordStateHash(this.options.record)) {
      throw new Error("Destination metadata changed after publication; funding requires attention")
    }
    if (plan.sourceState === "live" && plan.sourceBatch)
      await this.options.source.fund(plan.sourceBatch, sipa)
  }

  private async attestation(fromBlock: bigint) {
    const o = this.options
    const info = await o.wallet.node.getNodeInfo()
    const nameHash = await readNameOf(o.client, o.destination.nameRegistry, o.owner)
    const message = await findRegistrationMessage(
      registrationInbox(o.client, info.l1ContractAddresses.inboxAddress),
      o.wallet.node,
      {
        fpc: o.registered.fpcAddress,
        namePortal: EthAddress.fromString(o.destination.namePortal),
        owner: EthAddress.fromString(o.owner),
        nameHash: Buffer.from(nameHash.slice(2), "hex"),
        rollupVersion: info.rollupVersion,
      },
      { fromBlock },
    )
    return { message, nameHash }
  }

  async observe(record: { plan?: string; bootstrapTx?: string; subscriptionTx?: string }) {
    const o = this.options
    if (!record.plan) throw new Error("Migration has no prepared plan")
    const { plan, sipa } = await this.restore(record.plan)
    const recurringSponsorship = await this.recurring()
    const metadataSettled =
      (await readMetadataDestinationState(o.client, o.destination, o.owner)) ===
      userRecordStateHash(o.record)
    const sweeps = await readSweepEvents(o.client, sipa, BigInt(plan.fromBlock))
    const sweep = sweeps.at(-1)
    const key =
      sweep && (await readDepositMessageKey(o.client, o.portal, sweep.txHash, sweep.index))
    const depositReady = !!key && (await isL1ToL2MessageReady(o.wallet.node, key))
    const { message } = await this.attestation(BigInt(plan.fromBlock))
    return {
      bootstrapStatus: await this.txState(record.bootstrapTx),
      subscriptionStatus: await this.txState(record.subscriptionTx),
      bootstrapSpent: await claimFpcIdentitySubscribed(
        o.wallet.node,
        o.bootstrap.fpcAddress,
        o.owner,
        o.bootstrap.railId,
      ),
      metadataSettled,
      messagesReady:
        metadataSettled &&
        depositReady &&
        (message?.status === "consumable" || recurringSponsorship),
      recurringSponsorship,
      // A verified sweep + imported message + locally stored deposit establishes the receipt.
      // Storing is repeatable and always uses chain events, including after a PXE restart.
      complete:
        metadataSettled &&
        depositReady &&
        recurringSponsorship &&
        (await this.claim(record.plan)) &&
        (await o.source.remainingComplete()),
    }
  }

  private async txState(
    hash?: string,
  ): Promise<"unknown" | "pending" | "included" | "reverted" | "dropped" | undefined> {
    if (!hash) return undefined
    const receipt = await this.options.wallet.node.getTxReceipt(TxHash.fromString(hash))
    // The node also returns DROPPED for an unknown hash (including after pruning or a
    // node restart). That is not proof that this signed transaction cannot still land.
    if (receipt.status === TxStatus.DROPPED) return "unknown"
    if (receipt.status === TxStatus.PENDING) return "pending"
    if (receipt.executionResult === TxExecutionResult.REVERTED) return "reverted"
    if (receipt.executionResult === TxExecutionResult.SUCCESS) return "included"
    return "unknown"
  }

  async subscribe(raw: string, beforeSubmit: (txHash: string) => Promise<void>): Promise<void> {
    const o = this.options
    const { plan } = await this.restore(raw)
    if (
      (await readMetadataDestinationState(o.client, o.destination, o.owner)) !==
      userRecordStateHash(o.record)
    ) {
      throw new Error("Destination metadata changed before sponsorship activation")
    }
    if (!(await this.claim(raw))) throw new Error("The migration deposit is not available yet")
    const { message, nameHash } = await this.attestation(BigInt(plan.fromBlock))
    if (message?.status !== "consumable")
      throw new Error("The registration attestation is not available to subscribe")
    // ClaimFPC requires at least one real batched call. Publish the ordinary receive SIPA
    // alongside activation; subsequent recovery uses DepositSIPAs, never another update.
    const innerCalls = await this.receiveCalls(plan.day, plan.nonce)
    const payload = await buildClaimSubscribePayload({
      ...o.registered,
      innerCalls,
      gate: {
        kind: "registration",
        ...(await o.bindingWitness(nameHash)),
        secret: REGISTRATION_MESSAGE_SECRET,
        leafIndex: new Fr(message.leafIndex),
      },
    })
    await o.wallet.sendTx(payload, {
      from: NO_FROM,
      sendMessagesAs: o.registered.user,
      additionalScopes: [o.registered.user],
      fee: claimFpcSponsoredFee(o.registered.policy, innerCalls),
      beforeSubmit,
    })
  }

  private async receiveCalls(day: number, nonce: number): Promise<FunctionCall[]> {
    const o = this.options
    const resolved = await o.selfResolver.resolveAddress({
      user: o.registered.user,
      day,
      nonce,
      publicClient: o.client,
      sipaFactory: o.destination.factory,
      depositPool: o.destination.pool,
      rollupVersion: o.destination.rollupVersion,
    })
    return (
      await buildSipaBroadcast(o.broadcaster, {
        recipient: o.registered.user,
        sharedSecretSalt: resolved.resolution.messageSecret,
        implementation: EthAddress.fromString(resolved.sipaArgs.implementation),
        recoveryAddress: resolved.resolution.recoveryAddress,
        depositPool: EthAddress.fromString(o.destination.pool),
        resweepable: true,
        intent: resolved.intent,
      }).request()
    ).calls
  }

  private async claim(raw: string): Promise<boolean> {
    const o = this.options
    const { plan, sipa, resolution } = await this.restore(raw)
    const sweeps = await readSweepEvents(o.client, sipa, BigInt(plan.fromBlock))
    if (!sweeps.length) return false
    for (const sweep of sweeps) {
      const key = await readDepositMessageKey(o.client, o.portal, sweep.txHash, sweep.index)
      if (!key || !(await isL1ToL2MessageReady(o.wallet.node, key))) return false
      await o.tokenService.ensureSweptDeposit({
        inboxIndex: sweep.index,
        amount: sweep.amount,
        recipient: o.registered.user,
        sharedSecretSalt: resolution.messageSecret,
      })
    }
    return true
  }

  async recoverRemaining(raw: string): Promise<void> {
    await this.restore(raw)
    if (!(await this.recurring())) throw new Error("Recurring sponsorship is not available")
    if (!(await this.claim(raw))) throw new Error("The first migration deposit is not available")
    await this.options.source.recoverRemaining()
  }
}
