/**
 * Drives a backup-passkey rotation through its phases: one step per transition over injected
 * dependencies, and `resume` for a record found on load. A resume trusts nothing the record says
 * about the chain: it checks the record is well formed and the root key's, reconciles what the
 * chain and the other stores already show, and only then judges a precondition or runs a step.
 * No UI, no ceremony, no React.
 */
import { TxExecutionResult, TxStatus } from "@aztec-labs/stdlib/tx"
import { L1_SWEEP_RECHECK_DEPTH } from "@obsidion/core/constants"
import {
  BackupSetConflictError,
  VerificationUnavailableError,
  type PersistedRotation,
  type PersistedRotationVerdict,
  type RotationFundability,
  type SpendShape,
  type TxHashCallback,
  TxRejectedError,
} from "@obsidion/sdk"
import { nextOperationId } from "@obsidion/sdk"
import type { Address, Hex } from "viem"
import { WalletError } from "../../engine/errors"
import {
  operationIndex,
  withOperation,
  type OperationIndex,
  type Operations,
} from "../../engine/operations/operations"
import { loadRecords } from "../../engine/store/persistentStore"
import { INCLUDED_TIERS, type ReorgTxReceiptLike } from "../services/chain/receiptTypes"
import {
  fundingLocalId,
  persistedRotation,
  storeRotation,
  type BackupFunding,
  type BackupPublish,
  type BackupRotationPhase,
  type BackupRotationPlan,
  type BackupRotationRecord,
  type BackupRotations,
  type LinkRefundRecord,
  type MovePreauth,
  type MoveSend,
  type TokenAmount,
} from "../../engine/backup/backupRotations"
import { bestEffort, toFailure, type Failure } from "../../engine/errors"
import {
  moveSendState,
  moveSendTransition,
  type MoveSendAt,
  type MoveSendEvent,
} from "../../engine/backup/moveSends"
import {
  cancellable,
  fundingInFlight,
  fundingLanding,
  fundingSent,
  fundingStarted,
  fundingState,
  moveDeclined,
  moveSendLanded,
  recoverable,
  sweepGone,
  sweepWatched,
  type HeldSendEvent,
  type ResumeOutcome,
  type RotationEvent,
  type RotationStep,
} from "../../engine/backup/rotationTransition"
import { planMove, spentShape, type MoveDeposits } from "./planMove"

export const PUBLISH_INTERVAL_MS = 24 * 60 * 60 * 1000
/** Republishes before a funded, unswept deposit address is reported as stranded. */
export const PUBLISH_BOUND = 12

// ---------------------------------------------------------------------------------------------
// The one classifier of an L2 transaction, by hash alone.

export type TxOutcome =
  | {
      kind: "included"
      blockNumber: number
      blockHash: string
      effect: "success" | "reverted"
      /** In an L1 checkpoint: past the tiers the sequencer alone can drop. */
      checkpointed: boolean
    }
  | { kind: "mined" }
  | { kind: "reverted" }
  | { kind: "pending" }
  | { kind: "dead" }
  | { kind: "unknown" }

export interface OutcomeNode {
  getTxReceipt(txHash: string): Promise<ReorgTxReceiptLike>
  /** The block timestamp of the node's finalized tip, ms. */
  finalizedTimestampMs(): Promise<number>
}

/**
 * `included` at a reorgable tier, with the block kept for re-reading and whether an L1 checkpoint
 * holds it; `mined` once final; `reverted`
 * only when final; a transaction the node does not hold is `pending` until both the wallet's clock
 * and the finalized tip are past its expiry (for good, with no expiry known), and `dead` once a
 * read taken after that still misses it. The expiry is capped by the wallet's clock, so a chain
 * whose clock runs ahead of the wallet's cannot kill a transaction it has yet to receive. A read
 * that fails answers `unknown` and moves nothing.
 */
export async function txOutcome(
  node: Pick<OutcomeNode, "getTxReceipt" | "finalizedTimestampMs">,
  txHash: string,
  expiresAtMs: number | undefined,
  nowMs: number,
): Promise<TxOutcome> {
  try {
    const seen = held(await node.getTxReceipt(txHash))
    if (seen) return seen
    if (expiresAtMs === undefined || nowMs <= expiresAtMs) return { kind: "pending" }
    if ((await node.finalizedTimestampMs()) <= expiresAtMs) return { kind: "pending" }
    return held(await node.getTxReceipt(txHash)) ?? { kind: "dead" }
  } catch {
    return { kind: "unknown" }
  }
}

/** The outcome of a transaction the node holds; nothing for one it does not. */
function held(receipt: ReorgTxReceiptLike): TxOutcome | undefined {
  const reverted = receipt.executionResult === TxExecutionResult.REVERTED
  if (receipt.status === TxStatus.FINALIZED) return { kind: reverted ? "reverted" : "mined" }
  if (INCLUDED_TIERS.has(receipt.status)) {
    return {
      kind: "included",
      blockNumber: receipt.blockNumber ?? 0,
      blockHash: receipt.blockHash ?? "",
      effect: reverted ? "reverted" : "success",
      checkpointed: receipt.status !== TxStatus.PROPOSED,
    }
  }
  return receipt.status === TxStatus.PENDING ? { kind: "pending" } : undefined
}

// ---------------------------------------------------------------------------------------------
// Dependencies.

/** The withdrawal tracker's row for a funding, as the reconciliation reads it. */
export interface FundingRow {
  phase: string
  l2TxHash?: string
  /** The portal's id for the withdrawal, known from `finalizing_l1` on. */
  withdrawalId?: string
  /** When the row was seeded, before its burn. */
  startTime: number
  recipient: string
}

export interface SweepSeen {
  index: string
  blockNumber: number
  blockHash: Hex
  credited: bigint
}

/**
 * A block `L1_SETTLED_DEPTH` confirmations behind the Ethereum tip: what the flow counts a sweep, an
 * install, a release or a recovery on, in place of Ethereum finality. The sweep is read again after
 * the re-root until it is `L1_SWEEP_RECHECK_DEPTH` blocks deep; the others are not re-checked.
 */
export interface SettledBlock {
  number: number
  hash: Hex
}

export interface RotationL1 {
  settledBlock(): Promise<SettledBlock>
  /** Whether the block is still on the chain and settled. */
  isSettled(block: { blockNumber: number; blockHash: Hex }): Promise<boolean>
  /** The block holding an L1 transaction, if one does. */
  txBlock(txHash: Hex): Promise<{ blockNumber: number; blockHash: Hex } | undefined>
  /** The deposit address's balance at the settled block (the one given, else read now), or at the latest one when asked. */
  sipaBalance(sipa: Address, at?: "latest" | SettledBlock): Promise<bigint>
  /** The deposit address's sweep since `fromBlock`, if one ran. */
  sweep(sipa: Address, fromBlock: number): Promise<SweepSeen | undefined>
  /**
   * The latest transfer out of the deposit address since `fromBlock` in a transaction with no sweep.
   * Only a sweep or a recovery moves tokens out, so it is a recovery.
   */
  recovery(sipa: Address, fromBlock: number): Promise<Hex | undefined>
  /** Whether the portal shows the withdrawal spent at the settled block `at`. */
  releaseSettled(withdrawalId: string, at: SettledBlock): Promise<boolean>
}

/**
 * What a send the pay's approval covers carries in place of a prompt: its nonce, the intents that
 * signature covers, and the signature itself while no send of its batch has landed. An FPC other
 * than the one the intents name refuses the send.
 */
export interface SendAuth {
  nonce: Hex
  intents: Hex[]
  witness?: Hex
}

/**
 * One try of a move send, run as its Operation `operationId`: the user's while `prompt` is on,
 * which only the user's tap sets, else on the background reservation. The try hands its hash to the
 * chain, so its Operation stays `sent` until the chain decides it.
 */
export interface MoveAttempt {
  operationId: string
  prompt: boolean
  /** Takes the send for this try once its Operation began; a throw stops the try before its proof. */
  claim(): Promise<void>
  /** Saves the try's expiry once the hash is on its Operation, before the node takes it. */
  onTxHash: TxHashCallback
  /** Once it aborts, the root key is not asked and the send rejects with its reason. */
  signal?: AbortSignal
  /** What a send the pay's approval covers carries; the root key signs any other. */
  auth?: SendAuth
}

export interface MoveDeps {
  tokens(): Promise<string[]>
  /** The one-key account's shape on `token`, read while no chunk is in flight. */
  shape(token: string): Promise<SpendShape>
  deposits(token: string, shape: SpendShape): Promise<MoveDeposits>
  /** The most one transfer of `token` moves: its own portal caps its notes. */
  cap(token: string): Promise<bigint>
  usesLeft(): Promise<boolean>
  /** One sponsored transfer of the chunk's amount to the two-key account, as `attempt`'s try. */
  send(chunk: TokenAmount, attempt: MoveAttempt): Promise<void>
  /** The open paylinks the one-key account made, which the move takes back first. */
  links(): Promise<string[]>
  /**
   * Whether the link can be taken back now, only once it expires (too close to its end to cancel),
   * or not at all because it was spent another way; `spending` while that spend is in a block no
   * L1 checkpoint holds yet, which a reorg can still undo.
   */
  refundable(link: string): Promise<"now" | "later" | "spending" | "spent">
  /** One sponsored refund of the link to the one-key account, as `attempt`'s try. */
  refund(link: string, attempt: MoveAttempt): Promise<void>
  /** Whether `send` or `refund` failed because the user closed the root key's prompt. */
  declined(err: unknown): boolean
}

export interface RotationFlowDeps {
  store: BackupRotations
  now(): number
  mintAttemptId(): string
  /** When this tab became the active one; a row seeded before it belongs to no live burn. */
  activeSince: number
  /** An id for this life of the wallet; a funding seeded under another has no send behind it. */
  session: string
  /** The session's Operations, which hold each move send's tries. */
  operations: Pick<Operations, "view">
  /** The structural check: the sdk's verification plus the signer's decode, over this device's truth. */
  verify(rotation: PersistedRotation): Promise<PersistedRotationVerdict>
  /** Whether the signed change can still run. Throws `BackupSetConflictError`. */
  fundability(rotation: PersistedRotation): Promise<RotationFundability>
  /** The sweep route read live and the signed sweep simulated again. */
  route(rotation: PersistedRotation): Promise<"ok" | "route">
  l1: RotationL1
  node: OutcomeNode
  tracker: {
    row(localId: string): Promise<FundingRow | undefined>
    /** Saves the burn's tx on the row before the node takes it, as `stampWithdrawal` does. */
    stamp(localId: string, txHash: string, tx: Parameters<TxHashCallback>[1]): Promise<void>
  }
  sign(rotation: Omit<PersistedRotation, "signature">): Promise<Hex>
  /** Writes the deposit address's rail record and enqueues its broadcast. */
  publish(record: BackupRotationRecord, rotation: PersistedRotation): Promise<void>
  /** Sends the funded address's broadcast again, with its sweep: a second time only when `again`. */
  republish(record: BackupRotationRecord, again: boolean): Promise<void>
  /**
   * The funding withdrawal to the deposit address, its approval also covering the moves it can;
   * `onTxHash` is awaited before the node takes it.
   */
  fund(record: BackupRotationRecord, funding: BackupFunding, onTxHash: FundingTxHash): Promise<void>
  /** Runs the wallet on the two-key account, writing each checkpoint as it completes; answers them all. */
  reroot(
    record: BackupRotationRecord,
    checkpoint: (fields: RerootCheckpoints) => Promise<void>,
  ): Promise<RerootCheckpoints>
  move: MoveDeps
}

export type RerootCheckpoints = NonNullable<BackupRotationRecord["reroot"]>

/** The funding's hash, with what its approval also authorized; saved before the node takes it. */
export type FundingTxHash = (
  txHash: string,
  meta: Parameters<TxHashCallback>[1],
  preauth?: Omit<MovePreauth, "funding">,
) => Promise<void>

/** Why a step stopped without a transition. */
export type FlowWait =
  | "unverifiable"
  | "applied-pending"
  | "funding"
  | "sweep"
  | "burn"
  | "chunk"
  | "uses"
  | "recovery"
  | "declined"
  /** A planned refund or chunk waits for the user to approve its send. */
  | "approval"
  /** A paylink too close to its expiry to cancel waits for it, then is reclaimed. */
  | "link"

export interface FlowResult {
  record: BackupRotationRecord
  wait?: FlowWait
  /** The sweep is still re-read from the chain: the driver polls whatever the wait. */
  watch?: true
  /** The wait ends on its own within a block or two, so the driver polls at its short interval. */
  soon?: true
}

export interface RunOptions {
  /** Whether a step may ask for the root passkey: set only for a run the user's tap started. */
  prompt?: boolean
  /** Aborted once the screen the tap came from closes: a send that has not asked yet waits instead. */
  signal?: AbortSignal
}

/** A refusal because the record changed under the step; the store's change already shows the outcome. */
export const recordMoved = (error: unknown): boolean =>
  error instanceof WalletError &&
  (error.code === "backupPasskey.recordMoved" || error.code === "backupPasskey.attemptGone")

/** A funding's hash could not be written durably; the send is aborted before the node takes it. */
const fundingUnsaved = (cause: unknown) =>
  new WalletError("backupPasskey.fundingUnsaved", "the funding's hash was not saved", { cause })

// ---------------------------------------------------------------------------------------------
// Record writes.

/** `step` as the store's Transition takes it: for the attempt `record` is, at the flow's now. */
const rotationEvent = (
  deps: Pick<RotationFlowDeps, "now">,
  record: BackupRotationRecord,
  step: RotationStep,
): RotationEvent => ({ ...step, attemptId: record.attemptId, at: deps.now() })

/**
 * Applies `step` to the attempt through the record's Transition. A replaced or removed attempt
 * throws `backupPasskey.attemptGone`; a step the stored record declines throws
 * `backupPasskey.recordMoved`, so no step goes on over a record that moved.
 */
async function save(
  deps: Pick<RotationFlowDeps, "store" | "now">,
  record: BackupRotationRecord,
  step: RotationStep,
): Promise<BackupRotationRecord> {
  const { held, applied } = await deps.store.apply(record.owner, rotationEvent(deps, record, step))
  if (held?.attemptId !== record.attemptId)
    throw new WalletError("backupPasskey.attemptGone", "attempt is gone")
  if (!applied) throw new WalletError("backupPasskey.recordMoved", "the record moved on")
  return held
}

const whole = (record: BackupRotationRecord): PersistedRotation | undefined =>
  record.rotation?.signature && record.rotation.sharedSecretSalt && record.rotation.add.envelope
    ? persistedRotation(record.rotation)
    : undefined

/** The phase the record's money is judged in: a parked route's is the one it left. */
const acting = (record: BackupRotationRecord): BackupRotationPhase =>
  record.phase === "attention" && record.attention === "route" && record.suspended
    ? record.suspended
    : record.phase

const sweepKept = (sweep: SweepSeen): NonNullable<BackupRotationRecord["sweep"]> => ({
  index: sweep.index,
  blockNumber: sweep.blockNumber,
  blockHash: sweep.blockHash,
  credited: sweep.credited.toString(),
})

/** The phases from the sweep on, where the sweep the record counts on is read again. */
const AFTER_SWEEP: readonly BackupRotationPhase[] = ["swept", "rerooted", "moved", "done"]
/** The phases of a change that counts as run, up to `done`. */
const RAN: readonly BackupRotationPhase[] = ["swept", "installed", "rerooted", "moved"]

/**
 * The counted sweep read again: a reorg may have moved it to another block or dropped it, and a
 * dropped one returns to the mempool. Dropped, or landed again but not settled yet, reads `gone`,
 * or `lost` once no sweep came within `L1_SWEEP_RECHECK_DEPTH` blocks of the recorded one; one seen
 * and settled is kept as read, `deep` once that far behind the settled block. Nothing for a sweep
 * that reads as saved.
 */
async function recheckSweep(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  sipa: Address,
  fromBlock: number,
): Promise<NonNullable<BackupRotationRecord["sweep"]> | undefined> {
  const saved = record.sweep!
  const seen = await deps.l1.sweep(sipa, fromBlock)
  const settledNumber = async () => (await deps.l1.settledBlock()).number
  if (!seen || !(await deps.l1.isSettled(seen))) {
    const lost = (await settledNumber()) - saved.blockNumber! >= L1_SWEEP_RECHECK_DEPTH
    const recheck = lost ? "lost" : "gone"
    return saved.recheck === recheck ? undefined : { ...saved, recheck }
  }
  const deep = (await settledNumber()) - seen.blockNumber >= L1_SWEEP_RECHECK_DEPTH
  const next = { ...sweepKept(seen), ...(deep ? { recheck: "deep" as const } : {}) }
  return sameSweep(next, saved) ? undefined : next
}

const sameSweep = (
  a: NonNullable<BackupRotationRecord["sweep"]>,
  b: NonNullable<BackupRotationRecord["sweep"]>,
) =>
  a.index === b.index &&
  a.blockNumber === b.blockNumber &&
  a.blockHash === b.blockHash &&
  a.credited === b.credited &&
  a.recheck === b.recheck

/** The fundability read, a conflict answered as a verdict. */
async function readFundability(
  deps: RotationFlowDeps,
  rotation: PersistedRotation,
): Promise<RotationFundability | "conflict"> {
  try {
    return await deps.fundability(rotation)
  } catch (err) {
    if (err instanceof BackupSetConflictError) return "conflict"
    throw err
  }
}

/** The settled block the change was read to have run at without this wallet's funding, and whether money sits at the deposit address. */
async function readInstalled(
  deps: RotationFlowDeps,
  rotation: PersistedRotation,
): Promise<{ blockHash: Hex; held: boolean }> {
  const block = await deps.l1.settledBlock()
  return { blockHash: block.hash, held: await depositHeld(deps, rotation.sipa) }
}

// ---------------------------------------------------------------------------------------------
// Steps.

export interface SignInput {
  prepared: Omit<PersistedRotation, "signature">
  plan: BackupRotationPlan
  /** The L1 block now: where every read of the deposit address starts. */
  fromBlock: number
}

/** `created` → `signed`: the root key signs the prepared change; the record keeps it whole. */
export async function signRotation(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  input: SignInput,
): Promise<BackupRotationRecord> {
  if (record.phase !== "created")
    throw new WalletError("backupPasskey.recordMoved", "already signed")
  const signature = await deps.sign(input.prepared)
  return save(deps, record, {
    type: "signed",
    plan: input.plan,
    rotation: storeRotation({ ...input.prepared, signature }),
    fromBlock: input.fromBlock,
  })
}

/**
 * The checks before anything is published or funded: the fundability read, then the route and the
 * sweep's simulation. Only a change that can still run asks the route, since the sweep of any other
 * does not run. Answers the phase the record goes to instead, or nothing to proceed. A change the factory
 * no longer clones restarts the attempt at `created`, since a funding of it would strand; money
 * there that could be the funding strands it instead. Every answer is written over the record as
 * read here, so a record that moved during the reads declines it.
 */
async function preconditions(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  rotation: PersistedRotation,
): Promise<{ step: RotationStep; wait?: FlowWait } | undefined> {
  const basis = record
  const verdict = await readFundability(deps, rotation)
  switch (verdict) {
    case "fundable":
      return (await deps.route(rotation)) === "ok"
        ? undefined
        : { step: { type: "parked", reason: "route", basis } }
    case "conflict":
      return { step: { type: "conflicted", basis } }
    case "applied":
      return { step: { type: "installed", basis, ...(await readInstalled(deps, rotation)) } }
    case "applied-pending":
      return { step: { type: "appliedPending", basis }, wait: "applied-pending" }
    case "superseded": {
      const held = (await readDeposit(deps, rotation.sipa, fundingFloor(record.plan))).held
      return {
        step: held ? { type: "parked", reason: "stranded", basis } : { type: "restarted", basis },
      }
    }
    default: {
      // Returning nothing would publish or fund, so a verdict this switch does not know stops it.
      const unknown: never = verdict
      throw new WalletError("invariant", `backup rotation: unknown fundability ${String(unknown)}`)
    }
  }
}

/**
 * `signed` → `published`: the deposit address is written to the rail and its broadcast enqueued; what
 * the executor already counted stays.
 */
export async function publishRotation(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
): Promise<FlowResult> {
  const rotation = whole(record)
  if (!rotation || record.phase !== "signed")
    throw new WalletError("backupPasskey.recordMoved", "not signed")
  const stop = await preconditions(deps, record, rotation)
  if (stop) return { record: await save(deps, record, stop.step), wait: stop.wait }
  await deps.publish(record, rotation)
  return { record: await save(deps, record, { type: "published", basis: record }) }
}

/**
 * `published` → `funded`: one funding send, its entry appended before it goes out under the
 * withdraw Operation it names, with the prover tip it carries written on the plan in the same write.
 * The hash's expiry is written to the record, with the moves its approval also authorized, and the
 * hash to the tracker's row and the Operation before the node takes the transaction; a write that
 * fails aborts the send, as does a record a resume parked meanwhile. A throw before the hash, with
 * none on its Operation or its row, drops the entry's session, so it reads `never-sent` once its
 * Operation runs no more; the phase moves on the hash alone. A deposit address that already holds
 * the funding, settled, moves on with no send.
 */
export async function fundRotation(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  proverTip = 0n,
): Promise<FlowResult> {
  const rotation = whole(record)
  if (!rotation || record.phase !== "published")
    throw new WalletError("backupPasskey.recordMoved", "not published")
  if (fundingInFlight(record, await operationsNow(deps)))
    throw new WalletError("backupPasskey.fundingOpen", "a funding may still land")
  const stop = await preconditions(deps, record, rotation)
  if (stop) return { record: await save(deps, record, stop.step), wait: stop.wait }
  if (await depositFunded(deps, record)) {
    return { record: await save(deps, record, { type: "depositFunded", basis: record }) }
  }
  const attemptId = fundingStarted(record) ? deps.mintAttemptId() : record.attemptId
  const entry: BackupFunding = {
    attemptId,
    localId: fundingLocalId(attemptId),
    operationId: nextOperationId("withdraw"),
    session: deps.session,
  }
  const seeded = await save(deps, record, {
    type: "fundingSeeded",
    basis: record,
    entry,
    proverTip,
  })
  const onTxHash: FundingTxHash = async (txHash, tx, preauth) => {
    const { expiresAtMs } = tx
    try {
      await save(deps, seeded, { type: "fundingHashed", funding: attemptId, expiresAtMs, preauth })
    } catch (err) {
      throw fundingUnsaved(err)
    }
    try {
      await deps.tracker.stamp(entry.localId, txHash, tx)
    } catch (err) {
      await bestEffort(
        "backupPasskey.recordUnsaved",
        save(deps, seeded, { type: "fundingUnstamped", funding: attemptId }),
      )
      throw fundingUnsaved(err)
    }
  }
  try {
    await deps.fund(seeded, entry, onTxHash)
  } catch (err) {
    // A write that fails leaves the entry its session, for a resume to end.
    await bestEffort(
      "backupPasskey.recordUnsaved",
      (async () => {
        const { op } = withOperation(entry, await operationsNow(deps))
        const sent =
          (!!op && (op.state !== "failed" || !!op.txHash)) ||
          !!(await deps.tracker.row(entry.localId))?.l2TxHash
        await save(deps, seeded, { type: "fundingUnsent", funding: attemptId, sent })
      })(),
    )
    throw err
  }
  const after = await deps.store.get(record.owner)
  if (after?.attemptId !== record.attemptId)
    throw new WalletError("backupPasskey.attemptGone", "attempt is gone")
  return { record: after }
}

/**
 * `funded` → `swept`: the deposit address's sweep, counted once its block is settled; it supersedes
 * a stranded report, except on a finished attempt, which keeps nothing to move on with. A sweep gone
 * before it settles returns the record to `funded`; the publish bound reached with the funding
 * unswept, a route that died, or a withdrawal row naming another address are reported as attention.
 */
export async function watchRotation(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
): Promise<FlowResult> {
  const watching =
    record.phase === "funded" ||
    record.phase === "swept" ||
    (record.phase === "attention" &&
      record.attention === "stranded" &&
      record.suspended !== "done" &&
      record.suspended !== "recovered")
  const sipa = record.rotation?.sipa
  if (!watching || !sipa || record.fromBlock === undefined)
    throw new WalletError("backupPasskey.recordMoved", "nothing to watch")
  const sweep = await deps.l1.sweep(sipa, record.fromBlock)
  if (sweep) {
    if (!(await deps.l1.isSettled(sweep))) return { record, wait: "sweep", soon: true }
    const { fundings, corrupt } = await reconcileFundings(deps, record, await operationsNow(deps))
    const step: RotationStep = corrupt
      ? { type: "parked", reason: "corrupt", basis: record, fundings }
      : { type: "swept", basis: record, fundings, sweep: sweepKept(sweep) }
    return { record: await save(deps, record, step) }
  }
  if (record.sweep) {
    return { record: await save(deps, record, { type: "sweepLost", basis: record }) }
  }
  const rotation = whole(record)
  // A stranded report stays: nothing is sent from there, and a route park could be cancelled.
  const stranded = record.phase === "attention" && record.attention === "stranded"
  if (rotation && !stranded && (await deps.route(rotation)) !== "ok") {
    return { record: await save(deps, record, { type: "parked", reason: "route", basis: record }) }
  }
  const count = record.publish?.count ?? 0
  if (count >= PUBLISH_BOUND && (await readDeposit(deps, sipa)).settled) {
    return {
      record: await save(deps, record, { type: "parked", reason: "stranded", basis: record }),
    }
  }
  // The first broadcast precedes the funding and carries no sweep: publish again once funded, then
  // on the interval.
  if (
    record.phase === "funded" &&
    count < PUBLISH_BOUND &&
    publishLanded(record, 0) &&
    (await depositFunded(deps, record))
  )
    await deps.republish(record, publishDue(record.publish, deps.now()).due)
  return { record, wait: "sweep" }
}

/** `swept` or `installed` → `rerooted`: the wallet runs on the two-key account. */
export async function rerootRotation(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
): Promise<BackupRotationRecord> {
  if (record.phase !== "swept" && record.phase !== "installed") {
    throw new WalletError("backupPasskey.recordMoved", "not swept")
  }
  const from = record.phase
  const checkpoint = async (fields: RerootCheckpoints) => {
    await save(deps, record, { type: "rerootCheckpointed", from, reroot: fields })
  }
  // Read before the switch, so the figure is saved by the time Home counts it.
  if (!record.reroot?.switched) {
    const read = await readOneKeyBalances(deps.move)
    if (read.length > 0) await save(deps, record, { type: "oneKeyRead", from, balances: read })
  }
  const reroot = await deps.reroot(record, checkpoint)
  return save(deps, record, { type: "rerooted", from, reroot })
}

/** The one-key account's balance in each move token; a token whose read fails is left out. */
export async function readOneKeyBalances(
  move: Pick<MoveDeps, "tokens" | "shape">,
): Promise<TokenAmount[]> {
  const tokens = (await bestEffort("balance.unread", move.tokens())) ?? []
  const read = await Promise.all(
    tokens.map((token) =>
      bestEffort(
        "balance.unread",
        move.shape(token).then(({ balance }) => ({ token, amount: `${balance}` })),
      ),
    ),
  )
  return read.filter((balance) => balance !== undefined)
}

/** The operations as they read now, which each move send joins for its latest try. */
const operationsNow = async (deps: Pick<RotationFlowDeps, "operations">) =>
  operationIndex(await loadRecords(deps.operations.view))

/** A send a try holds or the node still decides: claimed, submitted, or included with its transaction reverted and not checkpointed. */
const sendOpen = (send: MoveSend, ops: OperationIndex) => {
  const state = moveSendState(send, ops)
  return (
    state === "claimed" ||
    state === "submitted" ||
    (state === "included" && send.effect === "reverted")
  )
}

/**
 * What the node shows now of a send's latest try, as the send's event; nothing is read for a send
 * with no try out, and a try saved with no expiry ends by receipt alone.
 */
async function sendRead(
  deps: RotationFlowDeps,
  send: MoveSend,
  at: MoveSendAt,
  ops: OperationIndex,
): Promise<MoveSendEvent | undefined> {
  const { operationId } = send
  if (!operationId || send.checkpointed) return undefined
  const read = { send: at, operationId }
  const state = moveSendState(send, ops)
  const txHash = withOperation(send, ops).op?.txHash
  if ((state !== "submitted" && state !== "included") || !txHash) return undefined
  const outcome = await txOutcome(deps.node, txHash, send.expiresAtMs, deps.now())
  switch (outcome.kind) {
    case "included":
      return {
        ...read,
        type: "included",
        inclusion: { blockNumber: outcome.blockNumber, blockHash: outcome.blockHash },
        reverted: outcome.effect === "reverted",
        checkpointed: outcome.checkpointed,
      }
    case "mined":
      return { ...read, type: "mined" }
    case "reverted":
    case "dead":
      return { ...read, type: "dropped" }
    case "pending":
      return { ...read, type: "pending" }
    default:
      return undefined
  }
}

/** What the node shows now of the latest run's chunks, or of the paylink refunds (`sendRead`). */
async function readSends(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  sends: "chunks" | "refunds",
  ops: OperationIndex,
): Promise<MoveSendEvent[]> {
  const list =
    sends === "chunks" ? record.move?.runs.at(-1)?.chunks ?? [] : record.refunds?.links ?? []
  const events = await Promise.all(
    list.map((send, i) =>
      sendRead(deps, send, sends === "chunks" ? { chunk: i } : { refund: i }, ops),
    ),
  )
  return events.filter((event) => event !== undefined)
}

type Covered = MoveSend & { preauth?: number }

/** Every send of the move that rides a covered send. */
const coveredSends = (record: BackupRotationRecord): Covered[] => [
  ...(record.refunds?.links ?? []),
  ...(record.move?.runs ?? []).flatMap((run) => run.chunks),
]

/**
 * Whether batch `batch`'s intents note is on chain: the first batch's once a block holds the pay's
 * funding, any batch's once a send riding it landed. Written again, the note's nullifier is replayed.
 */
async function batchWritten(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  preauth: MovePreauth,
  batch: number,
): Promise<boolean> {
  if (
    coveredSends(record).some(
      (s) =>
        s.preauth !== undefined && preauth.sends[s.preauth]?.batch === batch && moveSendLanded(s),
    )
  )
    return true
  const funding = batch === 0 && record.fundings.find((f) => f.attemptId === preauth.funding)
  if (!funding) return false
  const ops = await operationsNow(deps)
  const state = fundingState(funding, ops)
  if (state === "mined" || state === "swept") return true
  const txHash = withOperation(funding, ops).op?.txHash
  if (state !== "pending" || !txHash) return false
  const outcome = await txOutcome(deps.node, txHash, funding.expiresAtMs, deps.now())
  return outcome.kind === "mined" || (outcome.kind === "included" && outcome.effect === "success")
}

/** What the covered send at `index` carries: its batch's signature too, until that batch is written. */
async function sendAuth(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  index: number | undefined,
): Promise<SendAuth | undefined> {
  const preauth = record.preauth
  const send = index === undefined ? undefined : preauth?.sends[index]
  const batch = send && preauth?.batches[send.batch]
  if (!preauth || !send || !batch) return undefined
  return {
    nonce: send.nonce,
    intents: batch.intents,
    ...(!(await batchWritten(deps, record, preauth, send.batch)) && { witness: batch.witness }),
  }
}

/** The node's refusal of the transaction outright: it never entered the mempool, and never will. */
function nodeRefusal(err: unknown): TxRejectedError | undefined {
  for (let e = err; e instanceof Error; e = e.cause) if (e instanceof TxRejectedError) return e
  return undefined
}

/** A simulation refused the send's envelope, as the send's deps converted it. */
const envelopeRefused = (err: unknown) => toFailure(err).code === "backupPasskey.envelopeRefused"

/**
 * Whether a send's refusal stops the move: the node refused it for a reason no new proof clears,
 * so sending it again would be refused again. It is logged under its code, and the move waits for
 * the user's retry.
 */
async function refusedForGood(refusal: TxRejectedError | undefined): Promise<boolean> {
  if (!refusal || refusal.retryable) return false
  await bestEffort(
    "backupPasskey.sendRefused",
    Promise.reject(
      new WalletError("backupPasskey.sendRefused", refusal.reasons.join(", "), { cause: refusal }),
    ),
  )
  return true
}

/**
 * The failure of a covered send when it means the cover is spent or wrong. Any other failure leaves
 * the cover in place for the next try.
 */
function spentCover(auth: SendAuth | undefined, err: unknown): Failure | undefined {
  const failure = auth && toFailure(err)
  return failure?.code === "backupPasskey.coverSpent" ? failure : undefined
}

/** The covered transfers of `token` no chunk rides yet and the node has not refused, in plan order. */
function unusedTransfers(record: BackupRotationRecord, token: string) {
  const used = new Set(coveredSends(record).map((s) => s.preauth))
  return (record.preauth?.sends ?? []).flatMap((send, index) =>
    send.token === token && send.amount !== undefined && !send.failure && !used.has(index)
      ? [{ index, amount: BigInt(send.amount) }]
      : [],
  )
}

/**
 * The chunks a fresh run takes for `token`: the covered transfers first, while the live shape holds
 * them, then whatever is left cut as usual, each asking for an approval.
 */
async function freshChunks(deps: RotationFlowDeps, record: BackupRotationRecord, token: string) {
  let shape = await deps.move.shape(token)
  const chunks: { plan: TokenAmount; cover?: number }[] = []
  for (const { index, amount } of unusedTransfers(record, token)) {
    if (amount > shape.balance) break
    chunks.push({ plan: { token, amount: amount.toString() }, cover: index })
    shape = spentShape(shape, amount)
  }
  if (shape.balance === 0n) return { chunks, upper: false }
  const plan = planMove(shape, await deps.move.cap(token), await deps.move.deposits(token, shape))
  return {
    chunks: [
      ...chunks,
      ...plan.chunks.map((c) => ({ plan: { token, amount: c.amount.toString() } })),
    ],
    upper: plan.bound === "upper",
  }
}

/** A fresh cut of what the run still owes, over the live shape. */
async function cut(deps: RotationFlowDeps, token: string, owed: bigint) {
  const shape = await deps.move.shape(token)
  const deposits = await deps.move.deposits(token, shape)
  const balance = owed < shape.balance ? owed : shape.balance
  return planMove({ ...shape, balance }, await deps.move.cap(token), deposits)
}

/**
 * `rerooted` → `moved` → `done`: the one-key account's open paylinks taken back first, then its
 * balance forwarded in chunks, one sponsored transfer per chunk, each re-cut from the live shape and
 * sent only while no chunk of the run is in flight and the user has not closed the run's last
 * prompt. A send the pay's approval covers is kept as planned and asks for nothing. `moved` once
 * every chunk is included; `done` once every chunk is checkpointed and nothing is left to move.
 * With `prompt` off, or its `signal` aborted, the next send no approval covers waits at
 * `approval`.
 */
export async function moveRotation(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  { prompt = true, signal }: RunOptions = {},
): Promise<FlowResult> {
  if (record.phase !== "rerooted" && record.phase !== "moved") {
    throw new WalletError("backupPasskey.recordMoved", "not rerooted")
  }
  let run = record.move?.runs.at(-1)
  let current = record
  if (!run) {
    const links = await takeBackLinks(deps, current, { prompt, signal })
    if ("stop" in links) return links.stop
    current = links.settled
  }
  if (run) {
    const ops = await operationsNow(deps)
    const events = await readSends(deps, current, "chunks", ops)
    current = await save(deps, current, { type: "chunksRead", basis: current, events })
    run = current.move!.runs.at(-1)!
    const chunks = run.chunks
    if (chunks.some((c) => sendOpen(c, ops))) return { record: current, wait: "chunk" }
    const planned = chunks.flatMap((c, i) =>
      moveSendState(c, ops) === "planned" && c.preauth === undefined ? [i] : [],
    )
    if (planned.length > 0) {
      const owing = planned.map((i) => chunks[i]!)
      const recut: TokenAmount[] = []
      let depositBound = false
      for (const token of new Set(owing.map((c) => c.token))) {
        const owed = owing
          .filter((c) => c.token === token)
          .reduce((t, c) => t + BigInt(c.amount), 0n)
        const fresh = await cut(deps, token, owed)
        depositBound ||= fresh.bound === "upper"
        recut.push(...fresh.chunks.map((c) => ({ token, amount: c.amount.toString() })))
      }
      current = await save(deps, current, {
        type: "runRecut",
        basis: current,
        planned,
        recut,
        depositBound,
      })
      run = current.move!.runs.at(-1)!
    }
  }
  if (!run || run.chunks.every(moveSendLanded)) {
    if (run && !run.chunks.every((c) => c.checkpointed)) {
      // Nothing new until the run is checkpointed: a chunk that drops out is resent in this run.
      return { record: await save(deps, current, { type: "runIncluded" }), wait: "chunk" }
    }
    const fresh: { plan: TokenAmount; cover?: number }[] = []
    let depositBound = false
    for (const token of await deps.move.tokens()) {
      const { chunks, upper } = await freshChunks(deps, current, token)
      depositBound ||= upper
      fresh.push(...chunks)
    }
    if (fresh.length === 0) return { record: await finishRotation(deps, current) }
    current = await save(deps, current, {
      type: "runPlanned",
      basis: current,
      chunks: fresh,
      depositBound,
    })
  }
  return sendNextChunk(deps, current, { prompt, signal })
}

async function sendNextChunk(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  { prompt, signal }: RunOptions,
): Promise<FlowResult> {
  const runs = record.move!.runs
  const run = runs.at(-1)!
  const ops = await operationsNow(deps)
  const at = run.chunks.findIndex((c) => moveSendState(c, ops) === "planned")
  if (at < 0) return { record, wait: "chunk" }
  const chunk = run.chunks[at]!
  const auth = await sendAuth(deps, record, chunk.preauth)
  if (run.declined && !auth) return { record, wait: "declined" }
  if (!(await deps.move.usesLeft())) return { record, wait: "uses" }
  if (!auth && (!prompt || signal?.aborted)) return { record, wait: "approval" }
  const send = { chunk: at }
  const operationId = nextOperationId("send")
  const attempt = moveAttempt(deps, record, send, chunk, operationId, { prompt, signal }, auth)
  let withdrawn = false
  try {
    await deps.move.send(chunk, attempt)
  } catch (err) {
    if (!attempt.claimed) throw err
    // The screen the tap came from closed before the passkey answered: the chunk waits for the next tap.
    withdrawn = !auth && !!signal?.aborted && err === signal.reason
    const declined = !auth && !withdrawn && deps.move.declined(err)
    const refusal = attempt.sent ? nodeRefusal(err) : undefined
    const apply = attempt.apply
    const spent = spentCover(auth, err)
    const envelope = envelopeRefused(err)
    // A chunk that got its hash is past the claim; the write over it declines, unless the node
    // refused that hash. A chunk whose cover the node refused asks for an approval from then on,
    // the refusal kept on the cover's send. A covered chunk the node turned away for its envelope,
    // such as a balance spent elsewhere since the run was planned, gives its cover up so the retry
    // cuts it again over the live balance.
    await bestEffort(
      "backupPasskey.recordUnsaved",
      apply({
        type: "failed",
        send,
        operationId,
        ...(spent && { refused: spent }),
        ...(auth && envelope && !spent && { recut: true as const }),
        ...(declined && { declined: true as const }),
      }),
    )
    if (refusal) {
      await bestEffort(
        "backupPasskey.recordUnsaved",
        apply({ type: "rejected", send, operationId, ...(spent && { refused: spent }) }),
      )
    }
    if (envelope || (await refusedForGood(refusal))) {
      return {
        record: await save(deps, record, { type: "parked", reason: "move", basis: record }),
      }
    }
    if (!declined && !withdrawn && !spent && !refusal) throw err
  }
  await readSentChunk(deps, record, at)
  const after = await deps.store.get(record.owner)
  if (after?.attemptId !== record.attemptId)
    throw new WalletError("backupPasskey.attemptGone", "attempt is gone")
  return {
    record: after,
    wait: withdrawn ? "approval" : moveDeclined(after) ? "declined" : "chunk",
  }
}

/**
 * Saves a chunk's block once its send resolves. A balance read can hold the chunk before the
 * driver's next step reads its receipt, and until its block is saved Home counts it twice.
 */
async function readSentChunk(deps: RotationFlowDeps, record: BackupRotationRecord, at: number) {
  const stored = await deps.store.get(record.owner)
  const sent = stored?.move?.runs.at(-1)?.chunks[at]
  if (!stored || !sent) return
  const ops = await operationsNow(deps)
  if (moveSendState(sent, ops) !== "submitted") return
  const event = await sendRead(deps, sent, { chunk: at }, ops)
  const seen = event && moveSendTransition(stored, event)?.move?.runs.at(-1)?.chunks[at]
  if (!seen || !moveSendLanded(seen)) return
  await bestEffort(
    "backupPasskey.recordUnsaved",
    save(deps, stored, { type: "chunksRead", basis: stored, events: [event] }),
  )
}

/**
 * The open paylinks taken back before the first run: listed once, one sponsored refund each, sent
 * while none is in flight and the user has not closed the last prompt. The run is planned once
 * every refund is checkpointed or its link was spent another way, so no chunk spends a refund the
 * sequencer could still drop.
 */
async function takeBackLinks(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  options: RunOptions,
): Promise<{ settled: BackupRotationRecord } | { stop: FlowResult }> {
  let current = record
  if (!current.refunds) {
    const links = await deps.move.links()
    current = await save(deps, current, { type: "refundsListed", basis: current, links })
  }
  const ops = await operationsNow(deps)
  const events = await readSends(deps, current, "refunds", ops)
  const read = events.reduce((r, event) => moveSendTransition(r, event) ?? r, current)
  const planned = (l: LinkRefundRecord) => moveSendState(l, ops) === "planned"
  const left = (read.refunds?.links ?? []).some(planned)
  current = await save(deps, current, { type: "refundsRead", basis: current, events, left })
  const links = current.refunds!.links
  if (links.every((l) => l.checkpointed || l.skipped)) return { settled: current }
  if (links.some((l) => sendOpen(l, ops))) return { stop: { record: current, wait: "chunk" } }
  if (left) return { stop: await sendNextRefund(deps, current, options) }
  return { stop: { record: current, wait: "chunk" } }
}

/**
 * The next planned refund, after a link spent another way is skipped and one too close to its
 * expiry waits for it. A refund that fails over a link spent meanwhile is skipped too. A spend no
 * checkpoint holds yet waits, since its link reopens if a reorg drops it. A refund the pay's
 * approval covers asks for nothing; one whose cover the node refuses asks for an approval from then on.
 */
async function sendNextRefund(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  { prompt, signal }: RunOptions,
): Promise<FlowResult> {
  const ops = await operationsNow(deps)
  const planned = (l: LinkRefundRecord) => moveSendState(l, ops) === "planned"
  const next = record.refunds!.links.find(planned)
  if (record.refunds!.declined && !(await sendAuth(deps, record, next?.preauth)))
    return { record, wait: "declined" }
  let current = record
  const skip = (snapshot: BackupRotationRecord, at: number) =>
    save(deps, snapshot, {
      type: "moveSend",
      basis: snapshot,
      event: {
        type: "skipped",
        send: { refund: at },
        read: snapshot.refunds!.links[at]!.operationId,
      },
    })
  let at: number
  for (;;) {
    at = current.refunds!.links.findIndex(planned)
    if (at < 0) return { record: current, wait: "chunk" }
    const refundable = await deps.move.refundable(current.refunds!.links[at]!.link)
    if (refundable === "later") return { record: current, wait: "link" }
    if (refundable === "spending") return { record: current, wait: "chunk" }
    if (refundable === "now") break
    current = await skip(current, at)
  }
  const refund = current.refunds!.links[at]!
  const { link, preauth } = refund
  const auth = await sendAuth(deps, current, preauth)
  if (!(await deps.move.usesLeft())) return { record: current, wait: "uses" }
  if (!auth && (!prompt || signal?.aborted)) return { record: current, wait: "approval" }
  const send = { refund: at }
  const operationId = nextOperationId("paylink-refund")
  const attempt = moveAttempt(deps, current, send, refund, operationId, { prompt, signal }, auth)
  let withdrawn = false
  let later = false
  try {
    await deps.move.refund(link, attempt)
  } catch (err) {
    if (!attempt.claimed) throw err
    withdrawn = !auth && !!signal?.aborted && err === signal.reason
    const declined = !auth && !withdrawn && deps.move.declined(err)
    const refusal = attempt.sent ? nodeRefusal(err) : undefined
    const apply = attempt.apply
    const refundable =
      withdrawn || declined
        ? "now"
        : (await bestEffort("paylink.statusUnread", deps.move.refundable(link))) ?? "now"
    later = refundable === "later"
    const spent = spentCover(auth, err)
    const skipped = refundable === "spent" && { skipped: true as const }
    await bestEffort(
      "backupPasskey.recordUnsaved",
      apply({
        type: "failed",
        send,
        operationId,
        ...skipped,
        ...(spent && { refused: spent }),
        ...(declined && { declined: true as const }),
      }),
    )
    if (refusal) {
      await bestEffort(
        "backupPasskey.recordUnsaved",
        apply({
          type: "rejected",
          send,
          operationId,
          ...skipped,
          ...(spent && { refused: spent }),
        }),
      )
    }
    if (envelopeRefused(err) || (await refusedForGood(refusal))) {
      return {
        record: await save(deps, current, { type: "parked", reason: "move", basis: current }),
      }
    }
    if (!declined && !withdrawn && !spent && !refusal && refundable === "now") throw err
  }
  const after = await deps.store.get(record.owner)
  if (after?.attemptId !== record.attemptId)
    throw new WalletError("backupPasskey.attemptGone", "attempt is gone")
  return {
    record: after,
    wait: withdrawn ? "approval" : moveDeclined(after) ? "declined" : later ? "link" : "chunk",
  }
}

/**
 * One try of move send `send`, run as its Operation `operationId`: the user's for a run that may
 * prompt, else on the background reservation. Once the Operation began it claims the send over
 * `read`, the try the flow read last, and once the hash is on the Operation it saves the try's
 * expiry. `apply` writes what the try learns, and declines once the try lost the send.
 */
function moveAttempt(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  send: MoveSendAt,
  read: MoveSend,
  operationId: string,
  { prompt, signal }: RunOptions,
  auth: SendAuth | undefined,
) {
  const apply = (event: HeldSendEvent) => save(deps, record, { type: "heldSend", event })
  const attempt = {
    operationId,
    prompt: !!prompt,
    ...(auth ? { auth } : { signal }),
    apply,
    claimed: false,
    sent: false,
    async claim() {
      await save(deps, record, {
        type: "moveSend",
        basis: record,
        event: { type: "claimed", send, operationId, read: read.operationId },
      })
      attempt.claimed = true
    },
    async onTxHash(_txHash: string, { expiresAtMs }: { expiresAtMs: number }) {
      await apply({ type: "sent", send, operationId, expiresAtMs })
      attempt.sent = true
    },
  }
  return attempt
}

/**
 * `moved` → `done`: the signature and the envelope leave the record, and the salt once no funding
 * can land unswept, the deposit address holds nothing, read now, and the sweep is no longer re-read.
 * An attempt with money there and no sweep to take it parks over `done` as stranded, unless the
 * sweep is gone: that money waits for the sweep to land again.
 */
export async function finishRotation(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
): Promise<BackupRotationRecord> {
  const sipa = record.rotation?.sipa
  const held = !!sipa && !sweepGone(record) && (await depositHeld(deps, sipa))
  const landing = fundingInFlight(record, await operationsNow(deps))
  return save(deps, record, { type: "finished", basis: record, held, landing })
}

/**
 * Runs the move again once the user asks: from `attention: move`, or after a declined prompt. It
 * runs as a resume, so the answer carries the sweep watch like every other.
 */
export async function retryMove(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  { signal }: RunOptions = {},
): Promise<FlowResult> {
  if (moveDeclined(record)) {
    return resumeRotation(deps, await save(deps, record, { type: "declineCleared" }), {
      prompt: true,
      signal,
    })
  }
  if (record.attention !== "move" || !record.suspended)
    throw new WalletError("backupPasskey.recordMoved", "not a paused move")
  return resumeRotation(deps, await save(deps, record, { type: "lifted", basis: record }), {
    prompt: true,
    signal,
  })
}

// ---------------------------------------------------------------------------------------------
// Resume.

/** Whether anything shows a funding may have gone out for this record. */
export async function fundingEvidence(
  deps: Pick<RotationFlowDeps, "tracker" | "l1" | "operations">,
  record: BackupRotationRecord,
): Promise<boolean> {
  const ops = await operationsNow(deps)
  if (record.fundings.some((f) => f.outcome !== undefined || fundingSent(f, ops))) return true
  for (const funding of record.fundings) {
    const row = await deps.tracker.row(funding.localId)
    if (row?.l2TxHash) return true
  }
  return depositSeen(deps, record)
}

/**
 * The deposit address, read once at the latest block and once at the settled one (`at`, else read
 * now) against `floor`, the least that counts. Every decision about money there takes one of two
 * answers: `held` (on either block) guards whatever drops or strips the salt; `settled` is what the
 * flow counts on past the sweep window.
 */
interface Deposit {
  held: boolean
  settled: boolean
}

async function readDeposit(
  deps: Pick<RotationFlowDeps, "l1">,
  sipa: Address,
  floor = 1n,
  at?: SettledBlock,
): Promise<Deposit> {
  const latest = await deps.l1.sipaBalance(sipa, "latest")
  const settled = await deps.l1.sipaBalance(sipa, at)
  return { held: latest >= floor || settled >= floor, settled: settled >= floor }
}

async function depositHeld(deps: Pick<RotationFlowDeps, "l1">, sipa: Address): Promise<boolean> {
  return (await readDeposit(deps, sipa)).held
}

/**
 * The least that counts as this wallet's funding at the deposit address: the plan's deposit, which
 * the funding lands at in full since the withdrawal's charges are fixed. Anyone can pay the address
 * once it is published, so less is someone else's and cannot finish the change. A plan saved
 * without its deposit counts any money.
 */
function fundingFloor(plan: BackupRotationPlan | undefined): bigint {
  const floor = plan?.deposited ? BigInt(plan.deposited) : 0n
  return floor > 0n ? floor : 1n
}

/** Whether this wallet's funding already reached the deposit address, so none need go out. */
async function depositFunded(
  deps: Pick<RotationFlowDeps, "l1">,
  record: BackupRotationRecord,
): Promise<boolean> {
  const sipa = record.rotation?.sipa
  if (!sipa) return false
  return (await readDeposit(deps, sipa, fundingFloor(record.plan))).settled
}

/**
 * Whether at least `floor` sits at the deposit address, or a sweep took some since the attempt
 * began.
 */
async function depositSeen(
  deps: Pick<RotationFlowDeps, "l1">,
  record: BackupRotationRecord,
  floor = 1n,
): Promise<boolean> {
  const sipa = record.rotation?.sipa
  if (!sipa) return false
  if ((await readDeposit(deps, sipa, floor)).held) return true
  return (await deps.l1.sweep(sipa, record.fromBlock ?? 0)) !== undefined
}

/**
 * The fundings as the tracker, the node and `ops` show them now. Only a chain fact is kept: a
 * funding finalized on L2 is `mined`, one finalized reverted is `reverted`, and one the node still
 * misses once the chain passed its expiry is `dead`. A failed Operation ends nothing: the settle
 * Task fails it on one dropped receipt, and the send can still land. A funding on L2 is swept once
 * the portal shows its withdrawal spent at the settled block (its money reached the deposit
 * address) and nothing is held there at that same block; before that the sweep may have taken
 * someone else's money and left this one to land later. A funding on L2 whose row is misfiled is
 * never released: `stuck`. A funding with no hash anywhere that no send of this life may still hold
 * loses its session and its expiry: the node takes a send only once its row holds the hash, so it
 * was never sent. `landed` while a funding whose hash went out, as its Operation or its row holds
 * it, may still land.
 */
async function reconcileFundings(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  ops: OperationIndex,
): Promise<{
  fundings: BackupFunding[]
  corrupt: boolean
  stuck: boolean
  burn: boolean
  landed: boolean
}> {
  const sipa = record.rotation?.sipa
  let corrupt = false
  let stuck = false
  let burn = false
  const released = new Set<string>()
  const hashed = new Set<string>()
  // One settled block for every release read and the balance read that judges them together.
  let settledAt: Promise<SettledBlock> | undefined
  const settled = () => (settledAt ??= deps.l1.settledBlock())
  const judged = await Promise.all(
    record.fundings.map(async (funding): Promise<BackupFunding> => {
      if (!fundingLanding(funding, ops)) return funding
      const row = await deps.tracker.row(funding.localId)
      const { op } = withOperation(funding, ops)
      const misfiled =
        row !== undefined &&
        ((sipa !== undefined && row.recipient.toLowerCase() !== sipa.toLowerCase()) ||
          (row.l2TxHash !== undefined &&
            op?.txHash !== undefined &&
            row.l2TxHash.toLowerCase() !== op.txHash.toLowerCase()))
      if (misfiled) corrupt = true
      /** A funding on L2 (`onL2`) whose withdrawal is spent at the settled block had its money at the address. */
      const judge = async (f: BackupFunding, onL2: boolean) => {
        // Only a mined funding is stuck for good: an included one can still drop, so it stays polled.
        if (misfiled && f.outcome === "mined") stuck = true
        const releasing = onL2 && !misfiled && row?.phase === "done" && row.withdrawalId
        if (releasing && (await deps.l1.releaseSettled(row.withdrawalId!, await settled()))) {
          released.add(f.attemptId)
        }
        return f
      }
      if (funding.outcome === "mined") {
        hashed.add(funding.attemptId)
        return judge(funding, true)
      }
      // The Operation's hash, else the row's once the Operation is gone.
      const txHash = op?.txHash ?? row?.l2TxHash
      if (txHash) {
        hashed.add(funding.attemptId)
        const outcome = await txOutcome(deps.node, txHash, funding.expiresAtMs, deps.now())
        const final =
          outcome.kind === "mined" || outcome.kind === "reverted" || outcome.kind === "dead"
            ? outcome.kind
            : undefined
        // An included funding is still pending, but its withdrawal can already be released.
        const onL2 =
          final === "mined" || (outcome.kind === "included" && outcome.effect === "success")
        return judge(final ? { ...funding, outcome: final } : funding, onL2)
      }
      // A send this life of the wallet started may still be between its entry and its row.
      const seededHere = funding.session === deps.session
      const burning = row?.phase === "submitting" && row.startTime >= deps.activeSince
      if (seededHere || burning || op?.state === "local") {
        burn = true
        return funding
      }
      const { session: _session, expiresAtMs: _expiresAtMs, ...unsent } = funding
      return unsent
    }),
  )
  const landed = judged.some(
    (f) => (hashed.has(f.attemptId) || fundingSent(f, ops)) && fundingLanding(f, ops),
  )
  if (released.size === 0 || !sipa) return { fundings: judged, corrupt, stuck, burn, landed }
  const at = await settled()
  // The reads above went by number: a block replaced under them is judged again next time.
  if (
    (await readDeposit(deps, sipa, 1n, at)).settled ||
    !(await deps.l1.isSettled({ blockNumber: at.number, blockHash: at.hash }))
  ) {
    return { fundings: judged, corrupt, stuck, burn, landed }
  }
  const fundings = judged.map((f) =>
    released.has(f.attemptId) ? { ...f, outcome: "swept" as const } : f,
  )
  return { fundings, corrupt, stuck, burn, landed }
}

/**
 * Runs the next step for a saved record, in a fixed order: the structural check, then what the
 * chain and the other stores already show, then the step the phase calls for. A record that fails
 * the check is parked as corrupt unless the chain shows its change applied: once that is settled,
 * the record is installed, or goes on from the phase it reached. A read that cannot complete leaves
 * the record as it is. Without `prompt` a chunk's send stops at `approval`.
 */
export async function resumeRotation(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  { prompt = false, signal }: RunOptions = {},
): Promise<FlowResult> {
  let current = record
  for (let reads = 1; ; reads++) {
    const result = await resumeOnce(deps, current, { prompt, signal })
    if (result !== MOVED) return result
    const fresh = await deps.store.get(record.owner)
    if (fresh?.attemptId !== record.attemptId)
      throw new WalletError("backupPasskey.attemptGone", "attempt is gone")
    if (reads >= RESUME_READS) return { record: fresh }
    current = fresh
  }
}

const RESUME_READS = 3
const MOVED = Symbol("moved")

/**
 * One resume over the record as read. What the chain and the stores show is decided over that
 * snapshot and written in one step that declines once the store no longer matches it: `MOVED`,
 * and the caller reads again.
 */
async function resumeOnce(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  options: RunOptions,
): Promise<FlowResult | typeof MOVED> {
  let current = record
  const rotation = whole(current)
  // The chain shows a damaged record's change applied, so nothing is left for the check to guard.
  let ran = false
  if (rotation) {
    // A parked record is not checked again: the check reads the same record and keys, so it would
    // fail again.
    const parked = current.attention === "corrupt"
    let damaged = parked
    if (!parked) {
      try {
        damaged = (await deps.verify(rotation)).verdict === "corrupt"
      } catch (err) {
        if (err instanceof VerificationUnavailableError)
          return { record: current, wait: "unverifiable" }
        throw err
      }
    }
    if (damaged) {
      // A read that fails proves nothing, and never keeps a damaged record from its recovery.
      const live = await bestEffort("unknown", readFundability(deps, rotation))
      // The next settled block decides.
      if (live === "applied-pending") return { record: current, wait: "applied-pending" }
      ran = live === "applied"
      if (!ran && !parked) {
        return {
          record: await save(deps, current, { type: "parked", reason: "corrupt", basis: current }),
        }
      }
    }
  }
  if (current.rotation && current.fromBlock !== undefined && current.phase !== "created") {
    const snapshot = current
    const sipa = current.rotation.sipa
    const fromBlock = current.fromBlock
    const ops = await operationsNow(deps)
    const { fundings, corrupt, stuck, burn, landed } = await reconcileFundings(deps, snapshot, ops)
    let wait: FlowWait | undefined
    let soon: true | undefined
    let sweep = snapshot.sweep
    let watched = false
    let to: BackupRotationPhase | undefined
    let rechecked: NonNullable<BackupRotationRecord["sweep"]> | undefined
    let outcome: ResumeOutcome | undefined
    if (corrupt) {
      outcome = { type: "corrupt" }
    } else {
      const phase = acting(snapshot)
      const awaitingFunds = phase === "published" || phase === "funded"
      const beforeSweep = awaitingFunds || phase === "signed"
      const funded = beforeSweep && !landed && !burn && (await depositFunded(deps, snapshot))
      to =
        phase === "funded" && !landed && !burn && !funded
          ? "published"
          : phase === "published" && (landed || funded)
          ? "funded"
          : undefined
      // The phase the money is judged in once the fundings move the record.
      const after = to ?? phase
      // The sweep is re-read from `swept` on, a parked record included, while it is watched.
      const under = snapshot.phase === "attention" ? snapshot.suspended : snapshot.phase
      const rechecking = !!under && AFTER_SWEEP.includes(under) && sweepWatched(snapshot)
      // A read that fails changes nothing, and the step runs.
      rechecked = rechecking
        ? await bestEffort(
            "backupPasskey.depositUnread",
            recheckSweep(deps, snapshot, sipa, fromBlock),
          )
        : undefined
      sweep = rechecked ?? sweep
      watched = rechecking && sweepWatched({ sweep })
      if (burn && after === "published") {
        wait = "burn"
      } else if (rotation && ran) {
        // Installed, unless the record had counted the change as run.
        if (!under || !RAN.includes(under))
          outcome = { type: "installed", ...(await readInstalled(deps, rotation)) }
      } else if (rotation && beforeSweep) {
        const seen = await deps.l1.sweep(sipa, fromBlock)
        // A published record's own wait is the user's: what settles on its own returns a polled one.
        const published = after === "published"
        if (seen) {
          if (await deps.l1.isSettled(seen)) outcome = { type: "swept", sweep: sweepKept(seen) }
          else if (published) {
            wait = "sweep"
            soon = true
          }
        } else {
          const verdict = await readFundability(deps, rotation)
          if (verdict === "applied") {
            outcome = { type: "installed", ...(await readInstalled(deps, rotation)) }
          } else if (verdict === "applied-pending" && published) {
            wait = "applied-pending"
          } else if (verdict === "superseded" || verdict === "conflict") {
            // Money that could be the funding of a change that cannot run is the user's to recover.
            const held = (await readDeposit(deps, sipa, fundingFloor(snapshot.plan))).held
            outcome =
              after === "funded" || held
                ? { type: "stranded" }
                : verdict === "conflict"
                ? { type: "conflicted" }
                : { type: "restarted" }
          }
        }
      }
    }
    const finished = snapshot.phase === "done" || snapshot.phase === "recovered"
    // Money at the address while the sweep is gone waits for it to land again: not held.
    const held = finished && !sweepGone({ sweep }) && (await depositHeld(deps, sipa))
    try {
      current = await save(deps, snapshot, {
        type: "resumed",
        basis: snapshot,
        fundings,
        to,
        sweep: rechecked,
        outcome,
        held,
        landing: fundingInFlight({ fundings }, ops),
      })
    } catch (err) {
      if (err instanceof WalletError && err.code === "backupPasskey.recordMoved") return MOVED
      throw err
    }
    const watching = (result: FlowResult): FlowResult =>
      watched ? { ...result, watch: true } : result
    if (wait) return watching({ record: current, wait, ...(soon && { soon }) })
    // Nothing on chain releases a stuck funding: a wait would have the driver re-check it forever.
    if (stuck) return watching({ record: current })
    // The record had counted the change as run before its park: it goes on from the phase it left.
    if (ran && !corrupt && current.attention === "corrupt")
      current = await save(deps, current, { type: "lifted", basis: current })
    return watching(await step(deps, current, options))
  }
  return step(deps, current, options)
}

/** The record's next step from its phase. */
async function step(
  deps: RotationFlowDeps,
  current: BackupRotationRecord,
  options: RunOptions,
): Promise<FlowResult> {
  switch (current.phase) {
    case "signed":
      return publishRotation(deps, current)
    case "published":
      return { record: current, wait: "funding" }
    case "funded":
      return watchRotation(deps, current)
    case "swept":
    case "installed":
      return { record: await rerootRotation(deps, current) }
    case "rerooted":
    case "moved":
      return moveRotation(deps, current, options)
    case "attention":
      return resumeAttention(deps, current, options)
    case "done":
    case "recovered": {
      const late = await lateFunding(deps, current)
      // A dismissed record stays only while its sweep is watched.
      if (late.record.phase === "done" && late.record.dismissed && !sweepWatched(late.record)) {
        await deps.store.apply(
          current.owner,
          rotationEvent(deps, current, { type: "watchClosed", basis: late.record }),
        )
      }
      return late
    }
    default:
      return { record: current }
  }
}

/**
 * A parked record returns to the phase it left when the reason has passed: the sweep running again,
 * a late sweep, money gone from the deposit address, nothing left to land there. Money gone by a
 * recovery ends the attempt at `recovered` once the recovery is settled, unless the signed change ran
 * anyway: then the backup is installed and the attempt goes on. A finished attempt stays parked
 * while money may sit there, with nothing run twice. A paused move waits for the user; a corrupt
 * record waits until its funds are recovered, or a resume reads its change applied.
 */
async function resumeAttention(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  options: RunOptions,
): Promise<FlowResult> {
  const suspended = record.suspended
  if (!suspended) return { record }
  const finished = suspended === "done" || suspended === "recovered"
  switch (record.attention) {
    case "route": {
      const rotation = whole(record)
      if (!rotation || (await deps.route(rotation)) !== "ok") return { record }
      return resumeRotation(
        deps,
        await save(deps, record, { type: "lifted", basis: record }),
        options,
      )
    }
    case "stranded": {
      if (finished) return strandedStanding(deps, record)
      if (await nothingLanding(deps, record)) {
        const recovery = await currentRecovery(deps, record)
        if (recovery) {
          if (!(await recoverySettled(deps, recovery))) {
            return awaitRecovery(deps, record, recovery, true)
          }
          const rotation = whole(record)
          const live = rotation ? await readFundability(deps, rotation) : undefined
          if (live !== "applied" && live !== "applied-pending") {
            const landing = fundingInFlight(record, await operationsNow(deps))
            return {
              record: await save(deps, record, {
                type: "recovered",
                basis: record,
                recovery,
                landing,
              }),
            }
          }
        }
        return resumeRotation(
          deps,
          await save(deps, record, { type: "lifted", basis: record }),
          options,
        )
      }
      const watched = await watchRotation(deps, record)
      const rotation = whole(watched.record)
      if (
        watched.record.phase !== "attention" ||
        watched.record.attention !== "stranded" ||
        !rotation ||
        (await readFundability(deps, rotation)) !== "applied"
      ) {
        return watched
      }
      const installed = await save(deps, watched.record, {
        type: "installed",
        basis: watched.record,
        ...(await readInstalled(deps, rotation)),
      })
      return { record: await rerootRotation(deps, installed) }
    }
    case "corrupt": {
      // A damaged record moves on only once its change ran, and cancelling refuses it over a
      // funding, so it would block every new add: once its funds are recovered, end it.
      if (finished) return { record }
      // Read the recovery before the balance: the panel re-checks a damaged record only while this
      // returns a `wait`, so a recovery still settling must return one.
      const recovery = await currentRecovery(deps, record)
      if (!recovery) return { record }
      const emptied = await nothingLanding(deps, record)
      if (!emptied || !(await recoverySettled(deps, recovery))) {
        return awaitRecovery(deps, record, recovery, emptied)
      }
      const landing = fundingInFlight(record, await operationsNow(deps))
      return {
        record: await save(deps, record, { type: "recovered", basis: record, recovery, landing }),
      }
    }
    default:
      return { record }
  }
}

/**
 * The recovery's L1 transaction, read from the chain: none is noted when the tab closed before its
 * receipt.
 */
async function recoverySeen(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
): Promise<BackupRotationRecord["recovery"]> {
  const sipa = record.rotation?.sipa
  if (!sipa || record.fromBlock === undefined) return undefined
  const txHash = await deps.l1.recovery(sipa, record.fromBlock)
  return txHash && { txHash }
}

/**
 * The recovery the attempt waits on. A saved one with no block may still be pending, so it stands
 * unless the chain shows another: dropped by a reorg, or followed by a recovery from Settings, it
 * would hold the attempt open for good.
 */
async function currentRecovery(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
): Promise<BackupRotationRecord["recovery"]> {
  const saved = record.recovery
  if (!saved) return recoverySeen(deps, record)
  if (await deps.l1.txBlock(saved.txHash)) return saved
  return (await recoverySeen(deps, record)) ?? saved
}

/**
 * Whether the recovery's L1 block is settled. A deposit not settled yet reads as nothing held at
 * the settled block, so until then a reorg could drop the recovery alone and leave money at the
 * address with its salt gone.
 */
async function recoverySettled(
  deps: RotationFlowDeps,
  recovery: NonNullable<BackupRotationRecord["recovery"]>,
): Promise<boolean> {
  const block = await deps.l1.txBlock(recovery.txHash)
  return !!block && (await deps.l1.isSettled(block))
}

/**
 * Waits on a recovery still settling. One read from the chain is kept, as `noteRecovery` keeps one
 * the tab saw, so the card shows it as sent rather than offering a recovery again. Once the address
 * is `emptied`, that read is the recovery that took the money, so it replaces a saved one that
 * never landed; before then, the chain's latest may be older than a saved one still pending.
 */
async function awaitRecovery(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
  recovery: NonNullable<BackupRotationRecord["recovery"]>,
  emptied: boolean,
): Promise<FlowResult> {
  const saved = record.recovery
  const kept = saved && (!emptied || saved.txHash.toLowerCase() === recovery.txHash.toLowerCase())
  if (kept || !recoverable(record, fundingInFlight(record, await operationsNow(deps))))
    return { record, wait: "recovery" }
  const noted = await save(deps, record, { type: "recoverySeen", basis: record, recovery })
  return { record: noted, wait: "recovery" }
}

/** Whether nothing can reach the deposit address any more: no funding landing, no sweep, nothing held. */
async function nothingLanding(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
): Promise<boolean> {
  const sipa = record.rotation?.sipa
  if (!sipa || record.fromBlock === undefined || record.sweep) return false
  if (fundingInFlight(record, await operationsNow(deps))) return false
  if (await deps.l1.sweep(sipa, record.fromBlock)) return false
  return !(await depositHeld(deps, sipa))
}

/**
 * A finished attempt parked over money at its deposit address returns to its phase once nothing can
 * land there, nothing is held and a recovery that took it is settled; the salt leaves with it. It
 * returns at once while the sweep is gone: that money waits for it to land again, and the salt stays.
 */
async function strandedStanding(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
): Promise<FlowResult> {
  const sipa = record.rotation?.sipa
  if (!sipa) return { record }
  const gone = sweepGone(record)
  const landing = fundingInFlight(record, await operationsNow(deps))
  if (!gone && (landing || (await depositHeld(deps, sipa)))) return { record }
  const recovery = gone ? undefined : await currentRecovery(deps, record)
  if (recovery && !(await recoverySettled(deps, recovery))) {
    return awaitRecovery(deps, record, recovery, true)
  }
  return { record: await save(deps, record, { type: "unstranded", basis: record, landing }) }
}

/**
 * A finished attempt with money that may sit at its deposit address is reported: a funding on L2
 * with no sweep to take it, money held after the change ran, or money at the address now. Not while
 * the sweep is gone: that money waits for it to land again.
 */
async function lateFunding(
  deps: RotationFlowDeps,
  record: BackupRotationRecord,
): Promise<FlowResult> {
  const sipa = record.rotation?.sipa
  if (!sipa || sweepGone(record)) return { record }
  const held =
    fundingInFlight(record, await operationsNow(deps)) ||
    record.unswept ||
    (await depositHeld(deps, sipa))
  if (!held) return { record }
  return { record: await save(deps, record, { type: "lateFunding", basis: record }) }
}

/**
 * Where an attempt whose funding has to go back stands: held at the deposit address, sent back
 * and waiting for Ethereum to settle it, or recovered. Undefined for every other attempt.
 */
export type RecoveryState = "held" | "sent" | "recovered"

export function recoveryState(
  record: BackupRotationRecord,
  ops: OperationIndex,
): RecoveryState | undefined {
  if (record.phase === "recovered") return "recovered"
  if (!recoverable(record, fundingInFlight(record, ops))) return undefined
  return record.recovery ? "sent" : "held"
}

/**
 * Keeps the L1 transaction that sent the deposit address's money back out on a parked attempt. The
 * attempt stays parked until the recovery is settled: a resume ends it once nothing can land and the
 * address holds nothing.
 */
export async function noteRecovery(
  deps: Pick<RotationFlowDeps, "store" | "now" | "operations">,
  record: BackupRotationRecord,
  txHash: Hex,
): Promise<BackupRotationRecord> {
  const landing = fundingInFlight(record, await operationsNow(deps))
  return save(deps, record, { type: "recoveryNoted", txHash, landing })
}

/**
 * The user left the done screen. The record goes once its sweep is no longer re-read; until then
 * it stays, marked, and the resume removes it when the watch closes. Both fenced on the record as
 * the screen showed it.
 */
export async function dismissRotation(
  deps: Pick<RotationFlowDeps, "store" | "now">,
  record: BackupRotationRecord,
): Promise<void> {
  const dismissed: RotationStep = { type: "dismissed", basis: record }
  if (record.phase === "done" && sweepWatched(record)) {
    await save(deps, record, dismissed)
    return
  }
  await deps.store.apply(record.owner, rotationEvent(deps, record, dismissed))
}

/**
 * Drops the attempt. The stored record decides: it is read, judged and removed as read. The salt
 * leaves with the record, so one is dropped only while its deposit address holds nothing that could
 * be the funding; no funding of this wallet's is landing by then. A corrupt record, whose plan is
 * not trusted, stays over any trace of a funding.
 */
export async function cancelRotation(
  deps: Pick<RotationFlowDeps, "store" | "now" | "tracker" | "l1" | "operations">,
  record: BackupRotationRecord,
): Promise<void> {
  const current = await deps.store.get(record.owner)
  if (!current) return
  if (current.attemptId !== record.attemptId)
    throw new WalletError("backupPasskey.attemptGone", "the attempt moved on")
  const landing = fundingInFlight(current, await operationsNow(deps))
  if (landing) throw new WalletError("backupPasskey.fundingOpen", "a funding may still land")
  if (!cancellable(current, landing))
    throw new WalletError("backupPasskey.notCancellable", `${current.phase} cannot be cancelled`)
  const seen =
    current.attention === "corrupt"
      ? fundingEvidence(deps, current)
      : depositSeen(deps, current, fundingFloor(current.plan))
  if (await seen) {
    throw new WalletError(
      "backupPasskey.notCancellable",
      "money may have reached the deposit address",
    )
  }
  const { held, applied } = await deps.store.apply(
    record.owner,
    rotationEvent(deps, current, { type: "cancelled", basis: current, landing }),
  )
  if (applied || !held) return
  throw new WalletError("backupPasskey.recordMoved", "the record moved on")
}

// ---------------------------------------------------------------------------------------------
// The republish accounting the broadcast executor keeps on the record. Each write is for the signed
// change the executor read; a record re-signed since declines it.

/** Whether the broadcast may be sent again now, else when. */
export function publishDue(
  publish: BackupPublish | undefined,
  now: number,
): { due: true } | { due: false; at: number } {
  const lastAt = publish?.lastAt
  if (lastAt === undefined || now >= lastAt + PUBLISH_INTERVAL_MS) return { due: true }
  return { due: false, at: lastAt + PUBLISH_INTERVAL_MS }
}

/** Counts a send before it goes out, so an interrupted publication counts. */
export async function recordPublishSend(
  deps: Pick<RotationFlowDeps, "store" | "now">,
  record: BackupRotationRecord,
): Promise<BackupRotationRecord> {
  return save(deps, record, { type: "publishSent", sipa: record.rotation?.sipa })
}

export async function recordPublishLanded(
  deps: Pick<RotationFlowDeps, "store" | "now">,
  record: BackupRotationRecord,
  l2Block: number,
): Promise<BackupRotationRecord> {
  return save(deps, record, { type: "publishLanded", sipa: record.rotation?.sipa, l2Block })
}

/** Forgets the landings at or past block `since`: a reorg dropped the broadcast. */
export async function recordPublishDropped(
  deps: Pick<RotationFlowDeps, "store" | "now">,
  record: BackupRotationRecord,
  since: number,
): Promise<BackupRotationRecord> {
  return save(deps, record, { type: "publishDropped", sipa: record.rotation?.sipa, since })
}

/** Whether a publication landed at or past `since`, the scheduler's floor for the job. */
export function publishLanded(record: BackupRotationRecord, since: number): boolean {
  return (record.publish?.history ?? []).some((h) => h.l2Block >= since)
}
