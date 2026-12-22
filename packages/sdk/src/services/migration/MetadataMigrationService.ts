import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { TxHash, TxStatus, TxExecutionResult } from "@aztec-labs/stdlib/tx"
import type { BlockParameter } from "@aztec-labs/stdlib/block"
import type { FunctionCall } from "@aztec-labs/stdlib/abi"
import {
  encodeUserRecordMetadata,
  userRecordStateHash,
  type UserRecordArg,
} from "@obsidion/l1-contracts/account_metadata_registry.js"
import { readMetadataStateHash } from "@obsidion/l1-contracts/registration_controller.js"
import { readNameOf } from "@obsidion/l1-contracts/name_registry.js"
import { CANONICAL_ENTRY_POINT_V08, getAccountNonce } from "@obsidion/l1-contracts/entrypoint.js"
import {
  getBootstrapOwner,
  type R1PublicKeyArg,
  type WebAuthnAuthArg,
} from "@obsidion/l1-contracts/account.js"
import { readRecordUpdateResult } from "@obsidion/app-client/record_update.js"
import { keccak256, toHex, type Address, type Hex } from "viem"
import {
  checkRecordUpdate,
  MigrationHaltedError,
  prepareRecordUpdate,
  readMetadataDestinationState,
  restoreRecordUpdate,
  serializeRecordUpdate,
  StalePlanError,
  type PreparedRecordUpdate,
  type RecordUpdateContext,
} from "./metadataMigration.js"
import {
  prepareMigrationBootstrap,
  claimFpcIdentitySubscribed,
  claimFpcRegistrationSubscribed,
  type MigrationBootstrapOptions,
} from "./migrationBootstrap.js"
import {
  buildClaimSubscribePayload,
  buildClaimSponsorPayload,
  type RegistrationWitness,
} from "../../feePaymentMethod/claimFpc/claimSponsoredCall.js"
import { claimFpcSponsoredFee } from "../../feePaymentMethod/claimFpc/gas/claimFpcBatchGas.js"
import { claimFpcSubscriptionUses, hasClaimFpcSubscription } from "../claimFpc/claimSponsor.js"
import { findRegistrationMessage, registrationInbox } from "../name/registrationMessage.js"
import {
  migrationDepositCalls,
  migrationSipaCoordinates,
  resolveMigrationDeposit,
  type MigrationDestinationContext,
} from "./migrationDeposit.js"

export type MigrationSendGate = <T>(
  step: (operationId?: string, sent?: (txHash: string) => Promise<void>) => Promise<T>,
) => Promise<T>

export type SubmittedFundsState = "waiting" | "complete" | "replan" | "repair" | "unknown"

export type SubmittedMigrationObservation = { kind: SubmittedFundsState | "subscribe" }

type SaveSetupHash = (hash: string) => Promise<void>
type SaveBootstrapHash = (hash: string, recordNonce: bigint) => Promise<void>

interface SubmittedSetup {
  bootstrapTx?: string
  subscriptionTx?: string
  recordNonce?: string
}

export interface MetadataMigrationSource {
  identity: string
  readonly fundsOnly?: boolean
  state(): Promise<"frozen" | "empty">
  recoverRemaining(signal?: AbortSignal, gate?: MigrationSendGate): Promise<void>
  prepareRemaining?(opts: {
    reserved?: { day: number; nonce: number }[]
    signal?: AbortSignal
    onApproval?: (approved: number, total: number) => Promise<void>
  }): Promise<void>
  remainingSent?(): Promise<boolean>
  reconcileRemaining?(signal?: AbortSignal, gate?: MigrationSendGate): Promise<void>
  remainingComplete(): Promise<boolean>
  observeSubmitted?(sendStarted: boolean): Promise<SubmittedFundsState>
  repairSubmitted?(signal?: AbortSignal, gate?: MigrationSendGate): Promise<void>
  quote?(): Promise<MigrationSourceQuote>
  holdings?(): Promise<bigint>
}

export interface MigrationSourceQuote {
  movable: bigint
  stranded: bigint
  waiting: bigint
  batches?: number
  approvals?: number
  fees?: bigint
}

type FpcOptions = MigrationBootstrapOptions["fpc"]

export interface MetadataMigrationServiceOptions
  extends Omit<MigrationDestinationContext, "node" | "recipient" | "recoveryAccount"> {
  wallet: MigrationBootstrapOptions["wallet"]
  depositDestination?: MigrationDestinationContext["destination"]
  recoveryOnly?: boolean
  owner: Address
  record: UserRecordArg
  source: MetadataMigrationSource
  bootstrap: FpcOptions
  registered: FpcOptions
  nameClaim(): Promise<
    Extract<MigrationBootstrapOptions["sponsorship"], { kind: "bootstrap" }>["gate"]
  >
  registrationKeyProof(nameHash: Hex): Omit<RegistrationWitness, "leafIndex">
  recordPasskey: R1PublicKeyArg
  signRecordUpdate(userOpHash: Hex, expectedStateHash: Hex): Promise<WebAuthnAuthArg>
  fromBlock?: bigint
  reservedCoordinates?(): Promise<{ day: number; nonce: number }[]>
}

interface Draft {
  day: number
  nonce: number
}

interface Plan {
  recoveryOnly?: boolean
  binding: string
  day: number
  nonce: number
  fromBlock: string
  sourceState: "frozen" | "empty"
  recordUpdate?: string
}

export class MetadataMigrationService {
  private prepared?: { plan: string; batch: Awaited<ReturnType<typeof prepareMigrationBootstrap>> }
  constructor(private readonly options: MetadataMigrationServiceOptions) {}

  private get deposits(): MigrationDestinationContext {
    const o = this.options
    return {
      ...o,
      destination: o.depositDestination ?? o.destination,
      node: o.wallet.node,
      recipient: o.registered.user,
      recoveryAccount: o.owner,
    }
  }

  private get recordContext(): RecordUpdateContext {
    const o = this.options
    return {
      client: o.client,
      destination: o.destination,
      owner: o.owner,
      record: o.record,
      fpc: o.bootstrap.fpcAddress,
    }
  }

  async needsMigration(): Promise<boolean> {
    const o = this.options
    const name = await readNameOf(o.client, o.destination.nameRegistry, o.owner)
    if (/^0x0+$/.test(name)) return false
    return (
      (await readMetadataStateHash(o.client, o.destination.controller, o.owner)) !==
      userRecordStateHash(o.record)
    )
  }

  private get fundsOnly(): boolean {
    return !!this.options.recoveryOnly || !!this.options.source.fundsOnly
  }

  private separateAsset(): boolean {
    const o = this.options
    return (
      !!o.depositDestination &&
      o.depositDestination.token.toLowerCase() !== o.destination.token.toLowerCase()
    )
  }

  async binding(): Promise<string> {
    const o = this.options
    return keccak256(
      toHex(
        JSON.stringify({
          source: o.source.identity,
          destination: Object.values(o.destination).map(String),
          ...(o.depositDestination
            ? { depositDestination: Object.values(o.depositDestination).map(String) }
            : {}),
          owner: o.owner,
          record: encodeUserRecordMetadata(o.record),
          fpc: o.bootstrap.fpcAddress.toString(),
          bootstrap: o.bootstrap.railId,
          registered: o.registered.railId,
        }),
      ),
    )
  }

  async prepare(
    draft?: string,
    saveDraft?: (draft: string) => Promise<void>,
    signal?: AbortSignal,
    onApproval?: (approved: number, total: number) => Promise<void>,
  ): Promise<string> {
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
    const saved: Draft = draft
      ? (JSON.parse(draft) as Draft)
      : migrationSipaCoordinates(Date.now(), await o.reservedCoordinates?.())
    if (!draft) await saveDraft?.(JSON.stringify(saved))
    const sourceState = await o.source.state()
    const plan = async (extra: Pick<Plan, "recoveryOnly" | "recordUpdate">): Promise<string> =>
      JSON.stringify({
        binding: await this.binding(),
        day: saved.day,
        nonce: saved.nonce,
        fromBlock: String(o.fromBlock ?? (await o.client.getBlockNumber())),
        sourceState,
        ...extra,
      } satisfies Plan)
    if (this.fundsOnly || this.separateAsset()) {
      if (sourceState === "empty") {
        if (!o.source.fundsOnly || !o.source.observeSubmitted)
          throw new Error("Asset recovery requires a frozen source")
        const journal = await o.source.observeSubmitted(false)
        if (journal === "complete") return plan({ recoveryOnly: true })
        if (journal !== "replan") throw new Error("The source journal still has an unsettled batch")
      }
      await this.prepareLater(saved, signal, onApproval)
      return plan({ recoveryOnly: true })
    }
    if (sourceState === "frozen")
      throw new Error("A frozen source moves only funds; it cannot update the record")
    const consent = await this.consentApprovals()
    await onApproval?.(0, consent)
    signal?.throwIfAborted()
    const signed = consent
      ? await prepareRecordUpdate({
          ...this.recordContext,
          passkey: o.recordPasskey,
          sign: o.signRecordUpdate,
        })
      : undefined
    await onApproval?.(consent, consent)
    signal?.throwIfAborted()
    const prepared = signed && (await this.bootstrap(signed))
    const raw = await plan(signed ? { recordUpdate: serializeRecordUpdate(signed) } : {})
    this.prepared = prepared ? { plan: raw, batch: prepared } : undefined
    return raw
  }

  async consentApprovals(): Promise<number> {
    return (await this.bootstrapSkipped()) ? 0 : 1
  }

  private async prepareLater(
    plan: Pick<Plan, "day" | "nonce">,
    signal?: AbortSignal,
    onApproval?: (approved: number, total: number) => Promise<void>,
  ) {
    const o = this.options
    if (!o.source.prepareRemaining) return
    await o.source.prepareRemaining({
      reserved: [{ day: plan.day, nonce: plan.nonce }],
      signal,
      onApproval,
    })
  }

  async ready(
    raw: string,
    signal?: AbortSignal,
    published = false,
    onApproval?: (approved: number, total: number) => Promise<void>,
  ): Promise<void> {
    const plan = await this.restore(raw)
    if (!published && plan.recordUpdate) {
      const signed = await this.fresh(plan)
      signal?.throwIfAborted()
      if (this.prepared?.plan !== raw)
        this.prepared = { plan: raw, batch: await this.bootstrap(signed) }
    }
    signal?.throwIfAborted()
    await this.prepareLater(plan, signal, onApproval)
  }

  private async restore(raw: string): Promise<Plan> {
    const plan = JSON.parse(raw) as Plan & { intentData?: Hex; sourceBatch?: string }
    if (plan.binding !== (await this.binding()))
      throw new Error("Migration account or deployment changed")
    if (plan.recoveryOnly) {
      if (
        !(
          plan.sourceState === "frozen" ||
          (plan.sourceState === "empty" && this.options.source.fundsOnly)
        ) ||
        plan.recordUpdate ||
        plan.sourceBatch ||
        (plan.intentData ?? "0x") !== "0x"
      )
        throw new Error("Stored asset recovery does not match the destination")
      return plan
    }
    if (plan.intentData !== undefined)
      throw new StalePlanError("This upgrade was prepared by an earlier version; prepare it again")
    return plan
  }

  private async fresh(plan: Plan): Promise<PreparedRecordUpdate> {
    const signed = await restoreRecordUpdate(plan.recordUpdate!, this.recordContext)
    return checkRecordUpdate(this.options.client, this.options.destination, signed)
  }

  private async bootstrapSkipped(): Promise<boolean> {
    const o = this.options
    return (
      (await this.recurring()) &&
      (await readMetadataDestinationState(o.client, o.destination, o.owner)) ===
        userRecordStateHash(o.record)
    )
  }

  async quote(): Promise<MigrationSourceQuote> {
    const o = this.options
    if (!o.source.quote) throw new Error("This migration source cannot quote its funds")
    const quote = await o.source.quote()
    return { ...quote, approvals: quote.approvals ?? quote.batches, fees: 0n }
  }

  async movable(): Promise<boolean> {
    return (await this.quote()).movable > 0n
  }

  async holdings(): Promise<bigint | undefined> {
    return this.options.source.holdings?.()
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

  private async bootstrap(recordUpdate: PreparedRecordUpdate) {
    const o = this.options
    const recurring = await this.recurring()
    return prepareMigrationBootstrap({
      wallet: o.wallet,
      recordUpdate,
      broadcaster: o.broadcaster,
      sponsorship: recurring
        ? { kind: "registered" }
        : { kind: "bootstrap", gate: await o.nameClaim() },
      fpc: recurring ? o.registered : o.bootstrap,
    })
  }

  async broadcast(raw: string, onTxHash: SaveBootstrapHash, operationId?: string): Promise<void> {
    const o = this.options
    const plan = await this.restore(raw)
    if (plan.recoveryOnly) throw new Error("Asset recovery cannot broadcast a record update")
    if (!plan.recordUpdate)
      throw new StalePlanError("The destination record changed; prepare the upgrade again")
    const signed = await this.fresh(plan)
    const prepared =
      this.prepared?.plan === raw ? this.prepared.batch : await this.bootstrap(signed)
    await o.wallet.sendTx(prepared.payload, {
      ...prepared.sendOptions,
      operationId,
      onTxHash: async (hash) => {
        await checkRecordUpdate(o.client, o.destination, signed)
        await onTxHash(hash, signed.update.userOp.nonce)
      },
    })
  }

  private async attestation(fromBlock?: bigint) {
    const o = this.options
    const info = await o.wallet.node.getNodeInfo()
    const nameHash = await readNameOf(o.client, o.destination.nameRegistry, o.owner)
    const message = await findRegistrationMessage(
      registrationInbox(o.client, info.l1ContractAddresses.inboxAddress),
      o.wallet.node,
      {
        fpc: o.registered.fpcAddress,
        namePortal: EthAddress.fromString(o.destination.namePortal),
        bootstrap: EthAddress.fromString(await getBootstrapOwner(o.client, o.owner)),
        nameHash: Buffer.from(nameHash.slice(2), "hex"),
        rollupVersion: info.rollupVersion,
        l1ChainId: Number(o.destination.chainId),
      },
      { fromBlock: fromBlock ?? (await o.wallet.node.getL1Constants()).l1StartBlock },
    )
    return { message, nameHash }
  }

  private async metadataSettled(
    plan: Plan,
    published: boolean,
    subscribed: boolean,
  ): Promise<boolean> {
    const o = this.options
    const current =
      (await readMetadataDestinationState(o.client, o.destination, o.owner)) ===
      userRecordStateHash(o.record)
    if (!plan.recordUpdate || !published) return current
    const { update } = await restoreRecordUpdate(plan.recordUpdate, this.recordContext)
    const read = () =>
      readRecordUpdateResult(o.client, update, { fromBlock: BigInt(plan.fromBlock) })
    let result = await read()
    if (result.status === "not-run" && result.nonceUsed) result = await read()
    if (result.status === "succeeded" && (result.recordHeld || subscribed)) return true
    if (subscribed && current) return true
    if (result.status === "not-run" && !result.nonceUsed) return false
    throw new MigrationHaltedError(
      "reverted",
      result.status === "failed"
        ? "The upgrade's record update failed on Ethereum"
        : "The account's record changed before the upgrade's record update held",
    )
  }

  async observe(record: SubmittedSetup & { plan?: string }) {
    const o = this.options
    if (!record.plan) throw new Error("Migration has no prepared plan")
    const plan = await this.restore(record.plan)
    const recurringSponsorship = await this.recurring()
    const metadataSettled = plan.recoveryOnly
      ? (await readMetadataDestinationState(o.client, o.destination, o.owner)) ===
        userRecordStateHash(o.record)
      : await this.metadataSettled(
          plan,
          !!record.bootstrapTx,
          recurringSponsorship ||
            (await hasClaimFpcSubscription(
              o.wallet,
              o.registered.fpcAddress,
              o.registered.fpcArtifact,
              o.registered.user,
              o.registered.railId,
            )),
        )
    const { message } = plan.recoveryOnly
      ? { message: undefined }
      : await this.attestation(BigInt(plan.fromBlock))
    return {
      bootstrapStatus: (await this.setupState(record.bootstrapTx))?.state,
      subscriptionStatus: (await this.setupState(record.subscriptionTx))?.state,
      bootstrapSpent: await claimFpcIdentitySubscribed(
        o.wallet.node,
        o.bootstrap.fpcAddress,
        o.owner,
        o.bootstrap.railId,
      ),
      metadataSettled,
      messagesReady: metadataSettled && (message?.status === "ready" || recurringSponsorship),
      recurringSponsorship,
      sent: (await o.source.remainingSent?.()) ?? false,
      complete: metadataSettled && recurringSponsorship && (await o.source.remainingComplete()),
    }
  }

  async observeSubmitted(
    record: SubmittedSetup & { fundsSent?: boolean },
  ): Promise<SubmittedMigrationObservation> {
    const o = this.options
    const [metadata, recurring] = await Promise.all([
      readMetadataDestinationState(o.client, o.destination, o.owner),
      this.recurring(),
    ])
    const current = metadata === userRecordStateHash(o.record)
    const funds = await o.source.observeSubmitted?.(!!record.fundsSent)
    if (record.fundsSent && funds === undefined) return { kind: "unknown" }
    if (current && recurring) {
      return { kind: funds ?? ((await o.source.remainingComplete()) ? "complete" : "waiting") }
    }
    if (funds === "unknown") return { kind: "unknown" }
    if (this.fundsOnly || this.separateAsset()) return { kind: "waiting" }

    const pending = async (hash: string | undefined, step: string) => {
      const tx = await this.setupState(hash)
      if (!tx || tx.state === "dropped") return false
      if (tx.final && tx.state === "reverted")
        throw new MigrationHaltedError("reverted", `The upgrade's ${step} transaction reverted`)
      return !tx.final
    }
    if (!recurring && (await pending(record.subscriptionTx, "sponsorship")))
      return { kind: "waiting" }
    if (current && !recurring) {
      const { message, nameHash } = await this.attestation()
      if (message?.status === "ready")
        return { kind: await this.registrationStep(o.registrationKeyProof(nameHash).keyWitness) }
      if (message) return { kind: "waiting" }
    }
    if ((await pending(record.bootstrapTx, "bootstrap")) || funds === "waiting")
      return { kind: "waiting" }
    if (funds === "repair") return { kind: "unknown" }
    if (recurring) return { kind: "replan" }
    const spent = await claimFpcIdentitySubscribed(
      o.wallet.node,
      o.bootstrap.fpcAddress,
      o.owner,
      o.bootstrap.railId,
    )
    if (!spent) return { kind: "replan" }
    return { kind: (await this.recordUpdateCanRun(record.recordNonce)) ? "waiting" : "unknown" }
  }

  private async recordUpdateCanRun(nonce: string | undefined): Promise<boolean> {
    if (nonce === undefined) return false
    const o = this.options
    if ((await getAccountNonce(o.client, CANONICAL_ENTRY_POINT_V08, o.owner)) <= BigInt(nonce))
      return true
    return (
      (await readMetadataDestinationState(o.client, o.destination, o.owner)) ===
      userRecordStateHash(o.record)
    )
  }

  async repairSubmitted(signal?: AbortSignal, gate?: MigrationSendGate) {
    signal?.throwIfAborted()
    if (await this.bootstrapSkipped()) await this.options.source.repairSubmitted?.(signal, gate)
  }

  private async setupState(
    hash?: string,
  ): Promise<
    | { state: "unknown" | "pending" | "included" | "reverted" | "dropped"; final?: boolean }
    | undefined
  > {
    if (!hash) return undefined
    const receipt = await this.options.wallet.node.getTxReceipt(TxHash.fromString(hash))
    if (receipt?.status === TxStatus.DROPPED) return { state: "dropped" }
    if (receipt?.status === TxStatus.PENDING) return { state: "pending" }
    const final = receipt?.status === TxStatus.FINALIZED
    if (receipt?.executionResult === TxExecutionResult.REVERTED)
      return { state: final ? "reverted" : "pending", final }
    if (receipt?.executionResult === TxExecutionResult.SUCCESS) return { state: "included", final }
    return { state: "unknown" }
  }

  async subscribe(raw: string, onTxHash: SaveSetupHash, operationId?: string): Promise<void> {
    const plan = await this.restore(raw)
    await this.sendSubscription(plan, BigInt(plan.fromBlock), onTxHash, operationId)
  }

  async subscribeSubmitted(onTxHash: SaveSetupHash, operationId?: string) {
    const coordinates = migrationSipaCoordinates(
      Date.now(),
      await this.options.reservedCoordinates?.(),
    )
    await this.sendSubscription(coordinates, undefined, onTxHash, operationId)
  }

  private async registrationStep(
    keyWitness: Uint8Array,
  ): Promise<"subscribe" | "waiting" | "unknown"> {
    const o = this.options
    const subscribed = (block?: BlockParameter) =>
      claimFpcRegistrationSubscribed(
        o.wallet.node,
        o.registered.fpcAddress,
        keyWitness,
        o.registered.railId,
        block,
      )
    if (!(await subscribed())) return "subscribe"
    const { value } = await o.wallet.atAnchor(
      async () => ({
        held: await hasClaimFpcSubscription(
          o.wallet,
          o.registered.fpcAddress,
          o.registered.fpcArtifact,
          o.registered.user,
          o.registered.railId,
        ),
        seen: await subscribed(await (await o.wallet.pxe.getSyncedBlockHeader()).hash()),
      }),
      { fresh: true },
    )
    return value.held || !value.seen ? "waiting" : "unknown"
  }

  private async sendSubscription(
    { day, nonce }: Draft,
    fromBlock: bigint | undefined,
    onTxHash: SaveSetupHash,
    operationId?: string,
  ) {
    const o = this.options
    if (
      (await readMetadataDestinationState(o.client, o.destination, o.owner)) !==
      userRecordStateHash(o.record)
    ) {
      throw new Error("Destination metadata changed before sponsorship activation")
    }
    const { message, nameHash } = await this.attestation(fromBlock)
    if (message?.status !== "ready")
      throw new Error("The registration attestation is not available to subscribe")
    const keyProof = o.registrationKeyProof(nameHash)
    const step = await this.registrationStep(keyProof.keyWitness)
    if (step === "waiting") return
    if (step === "unknown")
      throw new Error(
        "The account's key already subscribed on the registered rail, and this wallet holds no subscription note for the account",
      )
    const innerCalls = await this.receiveCalls(day, nonce)
    const payload = await buildClaimSubscribePayload({
      ...o.registered,
      innerCalls,
      gate: {
        kind: "registration",
        ...keyProof,
        leafIndex: new Fr(message.leafIndex),
      },
    })
    await o.wallet.sendTx(payload, {
      from: NO_FROM,
      sendMessagesAs: o.registered.user,
      additionalScopes: [o.registered.user],
      fee: claimFpcSponsoredFee(o.registered.policy, innerCalls),
      operationId,
      onTxHash,
    })
  }

  private async receiveCalls(day: number, nonce: number): Promise<FunctionCall[]> {
    return migrationDepositCalls(
      this.deposits,
      await resolveMigrationDeposit(this.deposits, day, nonce),
    )
  }

  async reconcileRemaining(
    raw: string,
    signal?: AbortSignal,
    gate?: MigrationSendGate,
  ): Promise<void> {
    await this.restore(raw)
    await this.options.source.reconcileRemaining?.(signal, gate)
  }

  async recoverRemaining(
    raw: string,
    signal?: AbortSignal,
    gate?: MigrationSendGate,
  ): Promise<void> {
    await this.restore(raw)
    if (!(await this.recurring())) throw new Error("Recurring sponsorship is not available")
    await this.options.source.recoverRemaining(signal, gate)
  }
}
