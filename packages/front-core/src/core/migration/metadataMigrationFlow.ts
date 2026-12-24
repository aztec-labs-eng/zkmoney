import {
  ApprovalNeededError,
  MigrationHaltedError,
  StalePlanError,
  type AccountUpdateRelay,
  type MigrationHalt,
  type MigrationSendGate,
  type MetadataMigrationService,
  type SaveAccountUpdate,
} from "@obsidion/sdk"
import {
  isSponsorshipRefusal,
  toFailure,
  WalletError,
  type ErrorCode,
  type Failure,
} from "../../engine/errors"
import { within } from "../../engine/runtime/runtime"
import { logger } from "../../utils/logger"
import {
  migrateMetadataMigrationRecord,
  type SavedMetadataMigrationRecord,
} from "../../storageMigrations/metadataMigrations"

/** An observe still running after this has stalled: its pass ends, and the next observes again. */
const OBSERVE_MS = 5 * 60_000

/** Shared migration driver. Contract actions live in the SDK adapter; this layer owns durability. */
export type MetadataMigrationPhase =
  | "preparing"
  /** The account update's transaction is on its way into a block. */
  | "broadcasting"
  /** The account update's transaction is mined, and no relayer has run the update yet. */
  | "awaitingMessages"
  /** Saved by an older build only. */
  | "subscribing"
  | "recovering"
  | "arriving"
  /**
   * The run cannot send now and observes again until it can: a pass without the plan follows the
   * account update the run asked for, or the rail refuses to pay now (`waitReason`). It never stops
   * for the user.
   */
  | "waiting"
  | "done"
  | "needsAttention"
  | "needsApproval"

export type MigrationTxState = "unknown" | "pending" | "included" | "reverted" | "dropped"

export interface MetadataMigrationRecord {
  id: string
  /** Hash of the source deployment, destination deployment, account, and resolver key. */
  binding: string
  phase: MetadataMigrationPhase
  /** Matches the live controller's plan to the checkpoint it wrote under the storage lock. */
  executionId?: string
  /** Signed plan held by the live controller. */
  plan?: string
  /** The transaction that asked a relayer for the account update. */
  bootstrapTx?: string
  /** The EntryPoint nonce of the record update that transaction asks for, in decimal. */
  recordNonce?: string
  bootstrapStatus?: MigrationTxState
  /** The account update's relay request, with the signed update it carries. */
  updateRelay?: AccountUpdateRelay
  /** An older build's sponsorship transaction. */
  subscriptionTx?: string
  /** An older build's reading of the account's first sponsored allowance. */
  allowance?: "unspent" | "unknown" | "spent" | "registered"
  /** Why the run stopped: a code, and the cause as `detail`. */
  error?: Failure
  /** The error was a stale plan, so the next run prepares again. */
  stale?: boolean
  /** The error repeats on a retry soon, and why. */
  halt?: MigrationHalt | "submission"
  /** The phase the run was in when it first halted, for its report. */
  haltedIn?: MetadataMigrationPhase
  /** The user closed a passkey prompt, or it timed out. */
  refused?: boolean
  /** Batch approvals given so far in this run's preparation, of how many. */
  approvals?: { approved: number; total: number }
  /** What the run was quoted at its start, kept for a resumed run's sheet. */
  summary?: MetadataMigrationSummary
  /** While `waiting`: why the rail refuses to pay. Absent while the run follows its update. */
  waitReason?: ErrorCode[]
  /** A funds send of this run started, so funds may have left the source. */
  fundsSent?: boolean
  /** Setup submissions reconciled before preparing a new plan. */
  previousSetupTxs?: string[]
}

/** A run's network fees, in the token's base units, and the approvals it asks for. */
export interface MetadataMigrationSummary {
  fees: string
  approvals: number
}

export interface MetadataMigrationObservation {
  bootstrapStatus?: MigrationTxState
  /** The destination record is the upgrade's, read on Ethereum. */
  metadataSettled: boolean
  /** The account update's relay request expired unrun, so it is asked again. */
  updateExpired: boolean
  /** The plan moves only funds: its batches wait for no account update. */
  fundsOnly: boolean
  /** Every planned batch has been sent: what is left needs no tab. */
  sent: boolean
  /** The record is current where the plan updates it, and every selected source batch arrived. */
  complete: boolean
}

export interface MetadataMigrationSteps
  extends Pick<MetadataMigrationService, "observeSubmitted" | "repairSubmitted" | "rebroadcast"> {
  binding(): Promise<string>
  /** Sign the record update, or plan and prove every batch of a funds-only run. No tx. */
  prepare(
    signal?: AbortSignal,
    onApproval?: (approved: number, total: number) => Promise<void>,
  ): Promise<string>
  /**
   * The user's own step before the run sends anything more: rebuild what the next send needs from
   * saved approvals, approve what is missing, and prove funds that reached the source since.
   */
  ready(
    plan: string,
    signal?: AbortSignal,
    published?: boolean,
    onApproval?: (approved: number, total: number) => Promise<void>,
  ): Promise<void>
  observe(record: MetadataMigrationRecord): Promise<MetadataMigrationObservation>
  /**
   * Ask a relayer for the plan's account update. The callback MUST resolve durably before the
   * proven tx is submitted to the node. `operationId` names the proof to the operation running it.
   */
  broadcast(plan: string, onTxHash: SaveAccountUpdate, operationId?: string): Promise<void>
  /** Send the source's batches. It sends each transaction inside `gate`. */
  recoverRemaining(plan: string, signal?: AbortSignal, gate?: MigrationSendGate): Promise<void>
  /**
   * Bring every sent batch up to date from chain evidence, and ask again for each refund that is
   * due. It never signs. `signal` stops it before a send. It sends each transaction inside `gate`.
   */
  reconcileRemaining?(plan: string, signal?: AbortSignal, gate?: MigrationSendGate): Promise<void>
}

export function newMetadataMigration(id: string, binding: string): MetadataMigrationRecord {
  return { id, binding, phase: "preparing" }
}

export function hasMigrationSubmission(record: MetadataMigrationRecord): boolean {
  return !!(record.fundsSent || record.bootstrapTx || record.subscriptionTx)
}

/**
 * A saved run. An older build saved `error` and `waitReason` as words: they become codes here, as
 * the record loads, and the run's next save keeps the codes.
 */
export function parseMetadataMigrationRecord(raw: string): MetadataMigrationRecord {
  return migrateMetadataMigrationRecord(JSON.parse(raw) as SavedMetadataMigrationRecord)
}

/**
 * Whether a run an older build halted for changed deployments can start over: it sent no setup, or
 * the account already had recurring sponsorship. Funds it sent do not stop it: the source keeps
 * each sent batch and follows it to the end.
 */
export function restartable(record: MetadataMigrationRecord): boolean {
  return (!record.bootstrapTx && !record.subscriptionTx) || record.allowance === "registered"
}

/** Matched by name too: the error may come from another copy of the sdk module. */
function isStalePlan(error: unknown): boolean {
  return error instanceof StalePlanError || (error as Error | undefined)?.name === "StalePlanError"
}

function haltOf(error: unknown): MigrationHalt | undefined {
  if (error instanceof MigrationHaltedError) return error.halt
  return (error as Error | undefined)?.name === "MigrationHaltedError"
    ? (error as MigrationHaltedError).halt
    : undefined
}

/** A browser passkey prompt that was closed or timed out before it answered. */
function refusedPrompt(error: unknown): boolean {
  const name = (error as { name?: unknown } | undefined)?.name
  return name === "NotAllowedError" || name === "AbortError"
}

/** The rail's refusal to pay for a send now, which can clear by itself. */
function railRefusal(error: unknown): ErrorCode | undefined {
  return error instanceof WalletError && isSponsorshipRefusal(error.code) ? error.code : undefined
}

function needsApproval(error: unknown): boolean {
  return (
    error instanceof ApprovalNeededError ||
    (error as Error | undefined)?.name === "ApprovalNeededError"
  )
}

/**
 * Advance at most one transaction action per invocation. Reconcile before acting, including after
 * a restart or a rejected RPC response. An unknown submission is never treated as a free retry.
 * Background recovery stops at `done`. A new start can pick up funds that arrived later.
 *
 * `start` is the user's own action: before anything is published it first rebuilds the saved plan,
 * so `signal` can still stop it. A cancel leaves the record as last saved. `onPrepared` fires once
 * that pass has nothing left to approve or prove. `observeOnly` reconciles what was sent and saves
 * what it sees. It never prepares or signs, and it asks again only for what the run asked before:
 * a refund, or the account update. A `promptless` pass carries a published plan on: it sends, but
 * never prepares, signs a consent or asks for the first account update, and stops for the user
 * where one of those is next. It does ask for a first account update that the user's start asked
 * for and the rail refused to pay for. `exclusive` runs each step that sends one transaction, as
 * the operation it names to the step: the account update, and each send of the remaining funds
 * and of their re-sends. A start saves its `summary` with the record.
 */
export async function advanceMetadataMigration(
  initial: MetadataMigrationRecord,
  steps: MetadataMigrationSteps,
  persist: (record: MetadataMigrationRecord) => Promise<void>,
  {
    start = false,
    interrupted = false,
    signal,
    observeOnly = false,
    promptless = false,
    onPrepared,
    prepareOnly = false,
    approvalsOnly = false,
    summary,
    exclusive = (step) => step(),
    beforeApproval,
  }: {
    start?: boolean
    interrupted?: boolean
    signal?: AbortSignal
    observeOnly?: boolean
    promptless?: boolean
    onPrepared?: () => void
    /** Persist approvals and return before observing or sending. */
    prepareOnly?: boolean
    /** The pass saves approvals and proves nothing, so it is not yet prepared. */
    approvalsOnly?: boolean
    summary?: MetadataMigrationSummary
    exclusive?: MigrationSendGate
    /** Awaited while another approval is next, so the user can start each prompt. */
    beforeApproval?: (approved: number, total: number) => Promise<void>
  } = {},
): Promise<MetadataMigrationRecord> {
  if (!start && (interrupted || observeOnly || promptless) && initial.phase === "done")
    return initial
  let record = { ...initial }
  const save = async (patch: Partial<MetadataMigrationRecord>) => {
    record = { ...record, ...patch }
    await persist(record)
  }
  // A step cancelled while it waited its turn never starts.
  const send: MigrationSendGate = (step) =>
    exclusive((operationId, sent) => {
      signal?.throwIfAborted()
      return step(operationId, sent)
    })
  // A run that waits for the rail keeps its reason until a send gets past it.
  const held = () => record.phase === "waiting" && !!record.waitReason?.length
  /** Asks for the account update. Its hash and its request are saved before the node gets it. */
  const sendUpdate = async (
    ask: (onTxHash: SaveAccountUpdate, operationId?: string) => Promise<void>,
  ) => {
    if (!held()) await save({ phase: "broadcasting", error: undefined })
    signal?.throwIfAborted()
    // Called before submission: a cancel here means nothing is sent.
    await send((operationId, sent) =>
      ask(async (txHash, { recordNonce, relay }) => {
        signal?.throwIfAborted()
        await save({
          phase: "broadcasting",
          error: undefined,
          waitReason: undefined,
          bootstrapTx: txHash,
          recordNonce: recordNonce.toString(),
          bootstrapStatus: "unknown",
          updateRelay: relay,
        })
        // The record holds the hash, so the step's operation is safe to reload over.
        await sent?.(txHash)
      }, operationId),
    )
  }
  const progress = async (approved: number, total: number) => {
    await save({ approvals: { approved, total } })
    if (approved < total) await beforeApproval?.(approved, total)
  }
  // A read that stalls ends the pass with nothing saved: the next pass reads again.
  const unlessStalled = async <T>(read: Promise<T>, what: string): Promise<T | undefined> => {
    try {
      return await within(read, what, { ms: OBSERVE_MS, signal })
    } catch (error) {
      if (!(error instanceof WalletError && error.code === "timeout")) throw error
      logger.warn(`[upgrade] the run's ${what} stalled; the next pass observes again`)
      return undefined
    }
  }
  // A replacement for a stale plan is under way: a failed attempt keeps the plan stale.
  let replacing = false
  try {
    const binding = interrupted ? undefined : await steps.binding()
    if (interrupted || binding !== record.binding) {
      if (record.halt === "reverted" || record.halt === "recipient") return record
      const reset = {
        plan: undefined,
        error: undefined,
        stale: undefined,
        halt: undefined,
        haltedIn: undefined,
        refused: undefined,
        approvals: undefined,
      }
      if (hasMigrationSubmission(record)) {
        const submitted = await unlessStalled(steps.observeSubmitted(record), "submission check")
        if (!submitted) return record
        signal?.throwIfAborted()
        if (submitted.kind !== "replan") {
          if (submitted.kind === "unknown") {
            await save({
              ...reset,
              phase: "needsAttention",
              halt: "submission",
              haltedIn: record.haltedIn ?? record.phase,
            })
          } else if (submitted.kind === "complete") {
            await save({ ...reset, phase: "done", waitReason: undefined })
          } else if (submitted.kind === "repair" && !prepareOnly) {
            await save({ ...reset, phase: "arriving", waitReason: undefined })
            await steps.repairSubmitted(signal, send)
          } else if (submitted.kind === "update" && !prepareOnly && record.updateRelay) {
            // Asked again from the record, so it needs no plan and no signature.
            const relay = record.updateRelay
            await save(reset)
            await sendUpdate((...args) => steps.rebroadcast(relay, ...args))
            await save({ phase: "waiting", waitReason: undefined })
          } else {
            await save({ ...reset, phase: "waiting", waitReason: undefined })
          }
          return record
        }
      }
      if (!start || observeOnly || promptless) {
        // A scan cannot revoke another controller's still-live, unsubmitted work.
        if (interrupted && record.executionId && !hasMigrationSubmission(record))
          return { ...record, ...reset, phase: "needsApproval" }
        await save({ ...reset, phase: "needsApproval" })
        return record
      }
      const previousSetupTxs = [
        ...(record.previousSetupTxs ?? []),
        ...[record.bootstrapTx, record.subscriptionTx].filter((hash): hash is string => !!hash),
      ]
      record = {
        ...newMetadataMigration(record.id, binding ?? (await steps.binding())),
        ...(previousSetupTxs.length ? { previousSetupTxs } : {}),
        ...(record.fundsSent ? { fundsSent: true } : {}),
      }
      await persist(record)
    }
    if (start && !observeOnly && summary) await save({ summary })
    // No hash means this driver never authorized RPC submission. A stale plan is prepared again,
    // with fresh consent; any other stop keeps it and its saved approvals. Submitted plans stay intact.
    const unpublished = !record.bootstrapTx
    if (observeOnly && !record.plan) return record
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1625
    if (promptless && (!record.plan || record.stale)) throw new ApprovalNeededError()
    if (!observeOnly && record.phase === "needsAttention" && unpublished && record.stale) {
      await save({ plan: undefined, phase: "preparing", stale: undefined })
    }
    if (!record.plan) {
      await save({ phase: "preparing", error: undefined, stale: undefined })
      const plan = await steps.prepare(signal, progress)
      signal?.throwIfAborted()
      await save({ plan, phase: "broadcasting" })
    } else if (start && !observeOnly) {
      await steps.ready(record.plan, signal, !unpublished, progress)
      signal?.throwIfAborted()
      // A prepare-only pass returns before observing, so it clears a stop the user has now resolved.
      if (record.phase === "needsApproval" || (record.phase === "needsAttention" && !record.halt)) {
        await save({ phase: "broadcasting", error: undefined, refused: undefined })
      }
    }
    if (start && !observeOnly && !approvalsOnly) onPrepared?.()
    if (prepareOnly) return record
    const plan = record.plan!
    const observed = await unlessStalled(steps.observe(record), "observe")
    if (!observed) return record
    await save({ bootstrapStatus: observed.bootstrapStatus })

    // An account update whose transaction was dropped, or whose request expired unrun, is asked
    // again. Should the earlier one run after all, the account's nonce lets only one of them run.
    const again = !unpublished && (observed.bootstrapStatus === "dropped" || observed.updateExpired)

    // No funds left on the source does not finish a run whose record update has not held.
    if (observed.complete && (observed.fundsOnly || observed.metadataSettled)) {
      await save({ phase: "done", error: undefined })
    } else if (observed.fundsOnly || observed.metadataSettled) {
      const phase = observed.sent ? "arriving" : "recovering"
      const waits = held()
      if (!waits) await save({ phase, error: undefined })
      signal?.throwIfAborted()
      // Each funds send waits its turn through `send`, one transaction at a time.
      // Saved before the send: a send whose result is unknown may still move funds.
      const sendFunds: MigrationSendGate = (step) =>
        send(async (operationId, sent) => {
          if (!record.fundsSent) await save({ fundsSent: true })
          return step(operationId, sent)
        })
      if (observeOnly) await steps.reconcileRemaining?.(plan, signal, sendFunds)
      else await steps.recoverRemaining(plan, signal, sendFunds)
      if (waits) await save({ phase, error: undefined, waitReason: undefined })
    } else if (!unpublished && !again) {
      if (observed.bootstrapStatus === "reverted") {
        // eslint-disable-next-line no-restricted-syntax -- ZKM-1625
        throw new MigrationHaltedError(
          "reverted",
          "The upgrade's account update transaction was included but its public execution reverted",
        )
      }
      await save({
        phase: observed.bootstrapStatus === "included" ? "awaitingMessages" : "broadcasting",
        error: undefined,
      })
    } else if (again && record.updateRelay && !record.stale) {
      // It asks nothing of the user, so a pass that never prompts asks again too.
      const relay = record.updateRelay
      await sendUpdate((...args) => steps.rebroadcast(relay, ...args))
    } else if (observeOnly) {
      return record
    } else {
      // The user's start asked for an update the rail refused to pay for: it is asked once it pays.
      // eslint-disable-next-line no-restricted-syntax -- ZKM-1625
      if (promptless && !held()) throw new ApprovalNeededError()
      if (again) {
        // The signed update can no longer run, so the user's start signs its replacement.
        // eslint-disable-next-line no-restricted-syntax -- ZKM-1625
        if (!start) throw new ApprovalNeededError()
        // Keep the old checkpoint if preparing its replacement fails.
        await save({ phase: "preparing", error: undefined })
        replacing = true
        const replacement = await steps.prepare(signal, progress)
        signal?.throwIfAborted()
        await save({
          plan: replacement,
          bootstrapTx: undefined,
          recordNonce: undefined,
          bootstrapStatus: undefined,
          updateRelay: undefined,
          stale: undefined,
        })
        replacing = false
      }
      await sendUpdate((...args) => steps.broadcast(record.plan!, ...args))
    }
  } catch (error) {
    if (signal?.aborted) return record
    if (needsApproval(error)) {
      await save({ phase: "needsApproval", error: toFailure(error, "migration.stepUnfinished") })
      return record
    }
    const refusal = railRefusal(error)
    if (refusal) {
      await save({ phase: "waiting", error: undefined, waitReason: [refusal] })
      return record
    }
    const halt = haltOf(error)
    await save({
      phase: "needsAttention",
      error: toFailure(error, "migration.stepUnfinished"),
      stale: isStalePlan(error) || replacing || undefined,
      halt,
      ...(halt ? { haltedIn: record.haltedIn ?? record.phase } : {}),
      refused: refusedPrompt(error) || undefined,
    })
  }
  return record
}
