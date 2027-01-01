import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { TxHash, TxStatus, TxExecutionResult } from "@aztec-labs/stdlib/tx"
import {
  encodeUserRecordMetadata,
  userRecordStateHash,
  type UserRecordArg,
} from "@obsidion/l1-contracts/account_metadata_registry.js"
import { readMetadataStateHash } from "@obsidion/l1-contracts/registration_controller.js"
import { readNameOf } from "@obsidion/l1-contracts/name_registry.js"
import { CANONICAL_ENTRY_POINT_V08, getAccountNonce } from "@obsidion/l1-contracts/entrypoint.js"
import type { R1PublicKeyArg, WebAuthnAuthArg } from "@obsidion/l1-contracts/account.js"
import { RELAY_GAS_LIMITS } from "@obsidion/l1-contracts/relay_gas_limits.js"
import { readRecordUpdateResult } from "@obsidion/app-client/record_update.js"
import type { TrackedRelay } from "@obsidion/core/types"
import { keccak256, toHex, type Address, type Hex } from "viem"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import { relayEnded } from "../../relay/relayExpiry.js"
import type { RelayQuoteReads } from "../../relay/relayQuote.js"
import { MAX_MIGRATION_RESENDS } from "./FrozenMetadataMigrationSource.js"
import {
  checkRecordUpdate,
  MigrationHaltedError,
  prepareRecordUpdate,
  readMetadataDestinationState,
  restoreRecordUpdate,
  serializeRecordUpdate,
  StalePlanError,
  type MigrationGateWitness,
  type PreparedRecordUpdate,
  type RecordUpdateContext,
  type UpgradeRailContext,
} from "./metadataMigration.js"
import type { MigrationDestinationContext } from "./migrationDeposit.js"
import { trackedRelay, UpgradeRail } from "./migrationRail.js"

/** An account update's gas limit: the larger of the two measured record writes. */
const RECORD_UPDATE_GAS_LIMIT =
  RELAY_GAS_LIMITS.RECORD_UPDATE_FIRST_WRITE > RELAY_GAS_LIMITS.RECORD_UPDATE_OVERWRITE
    ? RELAY_GAS_LIMITS.RECORD_UPDATE_FIRST_WRITE
    : RELAY_GAS_LIMITS.RECORD_UPDATE_OVERWRITE

/**
 * Runs one step that sends one transaction, as the operation it names to the step. The host uses it
 * to send each transaction in its turn on the prover. `sent` saves the hash on that operation,
 * once the step's own record holds it, so a reload settles it from the chain. The default runs the
 * step immediately.
 */
export type MigrationSendGate = <T>(
  step: (operationId?: string, sent?: (txHash: string) => Promise<void>) => Promise<T>,
) => Promise<T>

export type SubmittedFundsState = "waiting" | "complete" | "replan" | "repair" | "unknown"

/**
 * `unknown` preserves the journal for recovery. Only `replan` releases the run for fresh approval.
 * `update`: the run's account update is asked again, from the record's saved one.
 */
export type SubmittedMigrationObservation = { kind: SubmittedFundsState | "update" }

/** The account update's relay request, with the signed update it carries. */
export interface AccountUpdateRelay extends TrackedRelay {
  /** The signed record update as sent, so asking again needs no new signature. */
  recordUpdate: string
}

/** Saves an account update's hash, its record update's EntryPoint nonce and its relay request. */
export type SaveAccountUpdate = (
  hash: string,
  sent: { recordNonce: bigint; relay: AccountUpdateRelay },
) => Promise<void>

interface SubmittedSetup {
  bootstrapTx?: string
  /** The nonce of the record update the bootstrap carries, in decimal. */
  recordNonce?: string
  updateRelay?: AccountUpdateRelay
}

/** A source generation supplies public DTOs; its Aztec objects/prover never cross into this SDK. */
export interface MetadataMigrationSource {
  /** Includes source rollup, portal, asset and proof generation. */
  identity: string
  /**
   * The source moves only funds, never the record update: its run is a recovery-only run, as with
   * {@link MetadataMigrationServiceOptions.recoveryOnly}. Every frozen source is funds-only.
   */
  readonly fundsOnly?: boolean
  /** Read actual source state. A source that is not frozen moves nothing. */
  state(): Promise<"frozen" | "empty">
  /** Send every planned batch on the migration rail. It sends each transaction inside `gate`. */
  recoverRemaining(signal?: AbortSignal, gate?: MigrationSendGate): Promise<void>
  /**
   * Plan and prove every batch inside the user's action, so recovery only sends. A source without it
   * plans each batch during recovery. It chooses its batches by its own minimum.
   */
  prepareRemaining?(opts: {
    signal?: AbortSignal
    onApproval?: (approved: number, total: number) => Promise<void>
  }): Promise<void>
  /** Whether every planned batch has been sent. */
  remainingSent?(): Promise<boolean>
  /**
   * Bring every sent batch up to date from chain evidence. It asks no approval. It can ask again
   * for a refund no relayer ran in time, byte for byte as first asked. A cancelled `signal` stops
   * it before a send records a new hash. It sends each transaction inside `gate`.
   */
  reconcileRemaining?(signal?: AbortSignal, gate?: MigrationSendGate): Promise<void>
  remainingComplete(): Promise<boolean>
  /** Follow the source journal without an executable plan, including a send started before its hash was saved. */
  observeSubmitted?(sendStarted: boolean): Promise<SubmittedFundsState>
  /** Reissue only a recoverable submission under the current route. Never plan an unsent batch. */
  repairSubmitted?(signal?: AbortSignal, gate?: MigrationSendGate): Promise<void>
  /** What a run moves from here now, by the rules its batches apply. */
  quote?(): Promise<MigrationSourceQuote>
  /** Everything the source holds for the account. */
  holdings?(): Promise<bigint>
}

/** Funds still on the source, read from chain. A refund counts until it executes on L1. */
export interface MigrationSourceQuote {
  /** What a run moves now. */
  movable: bigint
  /** What no batch can afford. */
  stranded: bigint
  /** What the source can't refund yet. */
  waiting: bigint
  /** How many refund batches move it. */
  batches?: number
  /**
   * Approvals a run asks for: the record update until it settles, and one per batch that asks one.
   * A source's own quote counts only its batches.
   */
  approvals?: number
  /** What the batches pay. A frozen batch pays no fee and no relayer tip. */
  fees?: bigint
}

export interface MetadataMigrationServiceOptions
  extends Pick<MigrationDestinationContext, "client" | "destination"> {
  wallet: ObsidionWallet
  /** What `client`'s L1 charges a relayer's claim, which prices a relay request. */
  claimBaseFee: RelayQuoteReads["claimBaseFee"]
  /** Ordinary deposits can preserve an asset after the fee-token registration update. */
  depositDestination?: MigrationDestinationContext["destination"]
  /**
   * Another run updates the account; prepare only the source's batches. A source with `fundsOnly`
   * runs so too.
   */
  recoveryOnly?: boolean
  /** The registered OxideAccount; it recovers every migration SIPA. */
  owner: Address
  record: UserRecordArg
  source: MetadataMigrationSource
  /** The migration rail, which pays an upgrading account's update. */
  migration: UpgradeRailContext
  /** The registered rail, which pays the update of an account that holds its allowance. */
  registered: UpgradeRailContext
  /** The migration gate's witness for the account. */
  migrationGate(): Promise<MigrationGateWitness>
  /** The deployment's attestation recipient, which the record update's name notification names. */
  namePortalRecipient: AztecAddress
  /** The installed passkey that signs the record update. */
  recordPasskey: R1PublicKeyArg
  /** Signs a record update's `userOpHash`; an approval holds only over `expectedStateHash`. */
  signRecordUpdate(userOpHash: Hex, expectedStateHash: Hex): Promise<WebAuthnAuthArg>
  /** Scan bound captured before publication, persisted with the signed plan. */
  fromBlock?: bigint
}

interface Plan {
  /** This source follows the registration run and only moves funds. */
  recoveryOnly?: boolean
  binding: string
  fromBlock: string
  sourceState: "frozen" | "empty"
  /** The signed record update; absent when the destination record was already current. */
  recordUpdate?: string
}

/** Contract adapter of the front-core durable driver. Its L1 calls go out as relay requests. */
export class MetadataMigrationService {
  private readonly migration: UpgradeRail
  private readonly registered: UpgradeRail

  constructor(private readonly options: MetadataMigrationServiceOptions) {
    const { wallet, client, claimBaseFee } = options
    this.migration = new UpgradeRail({
      wallet,
      client,
      claimBaseFee,
      rail: options.migration,
      gate: options.migrationGate,
    })
    this.registered = new UpgradeRail({ wallet, client, claimBaseFee, rail: options.registered })
  }

  private get recordContext(): RecordUpdateContext {
    const o = this.options
    return {
      client: o.client,
      destination: o.destination,
      owner: o.owner,
      record: o.record,
      namePortalRecipient: o.namePortalRecipient,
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

  /** Whether this run moves only funds: another run updates the record, or the source moves only funds. */
  private get fundsOnly(): boolean {
    return !!this.options.recoveryOnly || !!this.options.source.fundsOnly
  }

  /** This asset settles on another bridge than the fee token's, which carries registration. */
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
          fpc: o.migration.fpcAddress.toString(),
          migration: o.migration.railId,
          registered: o.registered.railId,
          namePortalRecipient: o.namePortalRecipient.toString(),
        }),
      ),
    )
  }

  /** Sign the record update, or plan and prove a funds run. `signal` stops before each approval. */
  async prepare(
    signal?: AbortSignal,
    onApproval?: (approved: number, total: number) => Promise<void>,
  ): Promise<string> {
    const o = this.options
    if (!o.migration.fpcAddress.equals(o.registered.fpcAddress)) {
      throw new Error("The migration and registered rails must belong to the same destination FPC")
    }
    if (!o.migration.user.equals(o.registered.user)) {
      throw new Error("The migration and registered rails must name the same destination account")
    }
    const info = await o.wallet.node.getNodeInfo()
    if (BigInt(info.rollupVersion) !== o.destination.rollupVersion) {
      throw new Error("The wallet is connected to a different destination rollup")
    }
    const sourceState = await o.source.state()
    const plan = async (extra: Pick<Plan, "recoveryOnly" | "recordUpdate">): Promise<string> =>
      JSON.stringify({
        binding: await this.binding(),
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
      await o.source.prepareRemaining?.({ signal, onApproval })
      return plan({ recoveryOnly: true })
    }
    // The run with no source updates the record; a frozen source moves only funds.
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
    return plan(signed ? { recordUpdate: serializeRecordUpdate(signed) } : {})
  }

  /** The record update counts as an approval until the destination record is current. */
  async consentApprovals(): Promise<number> {
    return (await this.recordCurrent()) ? 0 : 1
  }

  /**
   * The user's own step before anything else is sent: rebuild from saved approvals what the next
   * publication needs, approve any planned batch whose approval is missing, and plan and prove funds
   * that reached the source since. A cancel during it sends nothing.
   */
  async ready(
    raw: string,
    signal?: AbortSignal,
    published = false,
    onApproval?: (approved: number, total: number) => Promise<void>,
  ): Promise<void> {
    const plan = await this.restore(raw)
    if (!published && plan.recordUpdate) await this.fresh(plan)
    signal?.throwIfAborted()
    // The plan's state is a snapshot: a source empty at preparation can hold refundable funds now.
    await this.options.source.prepareRemaining?.({ signal, onApproval })
  }

  private async restore(raw: string): Promise<Plan> {
    const plan = JSON.parse(raw) as Plan & { intentData?: Hex; sourceBatch?: string }
    if (plan.binding !== (await this.binding()))
      throw new Error("Migration account or deployment changed")
    if (plan.recoveryOnly) {
      // A funds-only plan may carry empty metadata fields.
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
    // A plan that signed a metadata-update SIPA, which this wallet no longer sends.
    if (plan.intentData !== undefined)
      throw new StalePlanError("This upgrade was prepared by an earlier version; prepare it again")
    return plan
  }

  /** The plan's signed record update, checked against the chain before it is published. */
  private async fresh(plan: Plan): Promise<PreparedRecordUpdate> {
    const signed = await restoreRecordUpdate(plan.recordUpdate!, this.recordContext)
    return checkRecordUpdate(this.options.client, this.options.destination, signed)
  }

  /** Whether the destination record is the upgrade's: it then needs no account update. */
  private async recordCurrent(): Promise<boolean> {
    const o = this.options
    return (
      (await readMetadataDestinationState(o.client, o.destination, o.owner)) ===
      userRecordStateHash(o.record)
    )
  }

  /** What a run moves from the source now, by the rules its batches apply. A frozen batch pays no fee. */
  async quote(): Promise<MigrationSourceQuote> {
    const o = this.options
    if (!o.source.quote) throw new Error("This migration source cannot quote its funds")
    const quote = await o.source.quote()
    return { ...quote, approvals: quote.approvals ?? quote.batches, fees: 0n }
  }

  async movable(): Promise<boolean> {
    return (await this.quote()).movable > 0n
  }

  /** What the source holds for the account, or undefined when it can't say. */
  async holdings(): Promise<bigint | undefined> {
    return this.options.source.holdings?.()
  }

  /** The rail that pays the account update: the registered rail where the account holds its allowance. */
  private async updateRail(): Promise<UpgradeRail> {
    return (await this.registered.held()) ? this.registered : this.migration
  }

  /** Send the plan's account update: one relay request for its `handleOps`, alone in its batch. */
  async broadcast(raw: string, onTxHash: SaveAccountUpdate, operationId?: string): Promise<void> {
    const plan = await this.restore(raw)
    if (plan.recoveryOnly) throw new Error("Asset recovery cannot broadcast a record update")
    if (!plan.recordUpdate)
      throw new StalePlanError("The destination record changed; prepare the upgrade again")
    await this.sendUpdate(plan.recordUpdate, 0, onTxHash, operationId)
  }

  /**
   * Ask again for the account update a run sent, with the signature it holds: with more gas and
   * tip once its request's deadline passed, else as asked, for a transaction that never landed.
   */
  async rebroadcast(
    sent: AccountUpdateRelay,
    onTxHash: SaveAccountUpdate,
    operationId?: string,
  ): Promise<void> {
    const ended = await relayEnded(this.options.client, sent, Date.now())
    const attempt = ended ? sent.attempt + 1 : sent.attempt
    await this.sendUpdate(sent.recordUpdate, attempt, onTxHash, operationId)
  }

  private async sendUpdate(
    recordUpdate: string,
    attempt: number,
    onTxHash: SaveAccountUpdate,
    operationId?: string,
  ): Promise<void> {
    const o = this.options
    const signed = await restoreRecordUpdate(recordUpdate, this.recordContext)
    const { update, call } = await checkRecordUpdate(o.client, o.destination, signed)
    if (update.record.l2Address.toLowerCase() !== o.migration.user.toString().toLowerCase())
      throw new Error("The record update and the sponsored account must name the same account")
    const rail = await this.updateRail()
    await rail.send(
      { calls: [], relays: [{ call, gasLimit: RECORD_UPDATE_GAS_LIMIT, attempt }] },
      {
        operationId,
        onTxHash: async (hash, [request]) => {
          await checkRecordUpdate(o.client, o.destination, signed)
          await onTxHash(hash, {
            recordNonce: update.userOp.nonce,
            relay: { ...trackedRelay(request!, attempt), recordUpdate },
          })
        },
      },
    )
  }

  /**
   * Whether the destination record is the upgrade's. A published record update that can no longer
   * run, with another record held, stops the run.
   */
  private async metadataSettled(plan: Plan, published: boolean): Promise<boolean> {
    const o = this.options
    if (await this.recordCurrent()) return true
    if (!plan.recordUpdate || !published) return false
    const { update } = await restoreRecordUpdate(plan.recordUpdate, this.recordContext)
    const read = () =>
      readRecordUpdateResult(o.client, update, { fromBlock: BigInt(plan.fromBlock) })
    let result = await read()
    // The reader reads the logs, then the nonce: an update that lands between them reads as not run
    // with its nonce used. Read after the nonce moved, its logs show it.
    if (result.status === "not-run" && result.nonceUsed) result = await read()
    if (result.status === "succeeded" && result.recordHeld) return true
    if (result.status === "not-run" && !result.nonceUsed) return false
    throw new MigrationHaltedError(
      "reverted",
      result.status === "failed"
        ? "The upgrade's record update failed on Ethereum"
        : "The account's record changed before the upgrade's record update held",
    )
  }

  /**
   * Whether the account update's request expired unrun, so it is asked again. A request that
   * expires after every allowed ask stops the run.
   */
  private async updateExpired(sent: AccountUpdateRelay | undefined): Promise<boolean> {
    if (!sent || !(await relayEnded(this.options.client, sent, Date.now()))) return false
    if (sent.attempt >= MAX_MIGRATION_RESENDS)
      throw new MigrationHaltedError("reverted", "No relayer ran the upgrade's account update")
    return true
  }

  async observe(record: SubmittedSetup & { plan?: string }) {
    const o = this.options
    if (!record.plan) throw new Error("Migration has no prepared plan")
    const plan = await this.restore(record.plan)
    const metadataSettled = plan.recoveryOnly
      ? await this.recordCurrent()
      : await this.metadataSettled(plan, !!record.bootstrapTx)
    const bootstrapStatus = (await this.setupState(record.bootstrapTx))?.state
    return {
      bootstrapStatus,
      metadataSettled,
      updateExpired:
        !plan.recoveryOnly &&
        !metadataSettled &&
        bootstrapStatus === "included" &&
        (await this.updateExpired(record.updateRelay)),
      fundsOnly: !!plan.recoveryOnly,
      sent: (await o.source.remainingSent?.()) ?? false,
      complete: (!!plan.recoveryOnly || metadataSettled) && (await o.source.remainingComplete()),
    }
  }

  /** Observe durable submissions against today's destination, with no plan restored or proven. */
  async observeSubmitted(
    record: SubmittedSetup & { fundsSent?: boolean },
  ): Promise<SubmittedMigrationObservation> {
    const o = this.options
    const funds = await o.source.observeSubmitted?.(!!record.fundsSent)
    if (record.fundsSent && funds === undefined) return { kind: "unknown" }
    const journal = async () =>
      funds ?? ((await o.source.remainingComplete()) ? "complete" : "waiting")
    // A funds run follows its journal alone: its refunds wait for no account update.
    if (this.fundsOnly || this.separateAsset() || (await this.recordCurrent()))
      return { kind: await journal() }
    if (funds !== undefined && funds !== "complete" && funds !== "replan") return { kind: funds }

    const tx = await this.setupState(record.bootstrapTx)
    if (tx?.state === "reverted")
      throw new MigrationHaltedError(
        "reverted",
        "The upgrade's account update transaction reverted",
      )
    // The transaction may still land.
    if (tx?.state === "pending" || tx?.state === "unknown") return { kind: "waiting" }
    const sent = record.updateRelay
    // No update of this run can be asked again, such as one an older build broadcast, or one whose
    // nonce is used with another record held: the user's start signs the next one.
    if (!tx || !sent || !(await this.recordUpdateCanRun(record.recordNonce)))
      return { kind: "replan" }
    if (tx.state === "included" && !(await this.updateExpired(sent))) return { kind: "waiting" }
    // The user approved the update over another record state: their start signs a new one.
    return { kind: (await this.updateStands(sent)) ? "update" : "replan" }
  }

  /** Whether the saved update still matches the destination and the record it was signed over. */
  private async updateStands(sent: AccountUpdateRelay): Promise<boolean> {
    const o = this.options
    let expected: Hex
    try {
      expected = (await restoreRecordUpdate(sent.recordUpdate, this.recordContext))
        .expectedStateHash
    } catch (error) {
      if (error instanceof StalePlanError) return false
      throw error
    }
    const state = await readMetadataDestinationState(o.client, o.destination, o.owner)
    return state.toLowerCase() === expected.toLowerCase()
  }

  /** Whether the run's record update can still run, or ran after the record was read. */
  private async recordUpdateCanRun(nonce: string | undefined): Promise<boolean> {
    if (nonce === undefined) return false
    const o = this.options
    if ((await getAccountNonce(o.client, CANONICAL_ENTRY_POINT_V08, o.owner)) <= BigInt(nonce))
      return true
    // An update that lands between the record read and the nonce read shows in a record read after it.
    return this.recordCurrent()
  }

  /** Ask again for a known refund submission. The source sends each transaction inside `gate`. */
  async repairSubmitted(signal?: AbortSignal, gate?: MigrationSendGate) {
    signal?.throwIfAborted()
    await this.options.source.repairSubmitted?.(signal, gate)
  }

  /** A setup transaction's state. `reverted` is a revert in a final block; `pending` before it. */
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

  /**
   * Bring the run's sent batches up to date from chain evidence, and ask again for each refund
   * that is due. It asks no approval. A cancelled `signal` stops it before a send records a new
   * hash. The source sends each transaction inside `gate`.
   */
  async reconcileRemaining(
    raw: string,
    signal?: AbortSignal,
    gate?: MigrationSendGate,
  ): Promise<void> {
    await this.restore(raw)
    await this.options.source.reconcileRemaining?.(signal, gate)
  }

  /** The source sends each transaction inside `gate`. */
  async recoverRemaining(
    raw: string,
    signal?: AbortSignal,
    gate?: MigrationSendGate,
  ): Promise<void> {
    await this.restore(raw)
    await this.options.source.recoverRemaining(signal, gate)
  }
}
