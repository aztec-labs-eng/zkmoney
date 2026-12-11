import {
  ApprovalNeededError,
  MigrationHaltedError,
  MigrationSubsidyNotReadyError,
  StalePlanError,
  type MigrationHalt,
  type MigrationSendGate,
  type MigrationSetupExpiry,
  type MetadataMigrationService,
} from "@obsidion/sdk"
import { toFailure, WalletError, type ErrorCode, type Failure } from "../../engine/errors"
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
  | "broadcasting"
  | "awaitingMessages"
  | "subscribing"
  | "recovering"
  | "arriving"
  /**
   * The run cannot send now and observes again until it can: it waits for the registration of
   * another run, or for the migration subsidy (`waitReason`). It never stops for the user.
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
  /** Coordinates held while this controller prepares the plan. */
  draft?: string
  bootstrapTx?: string
  bootstrapExpiry?: MigrationSetupExpiry
  bootstrapStatus?: MigrationTxState
  subscriptionTx?: string
  subscriptionExpiry?: MigrationSetupExpiry
  subscriptionStatus?: MigrationTxState
  allowance: "unspent" | "unknown" | "spent" | "registered"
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
  /** While the run is `waiting`: the subsidy's codes for why. Absent while it waits for registration. */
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
  subscriptionStatus?: MigrationTxState
  bootstrapSpent: boolean
  metadataSettled: boolean
  /** Includes the metadata state and actual L1-to-L2 message availability. */
  messagesReady: boolean
  /** A synced recurring-rail subscription with executable allowance. */
  recurringSponsorship: boolean
  /** Every planned later batch has been sent: what is left needs no tab. */
  sent: boolean
  /** Destination deposit receipt verified, including all selected source batches. */
  complete: boolean
}

export interface MetadataMigrationSteps
  extends Pick<
    MetadataMigrationService,
    "observeSubmitted" | "subscribeSubmitted" | "repairSubmitted"
  > {
  /**
   * The run moves only funds, and another run registers the account. Until the destination has
   * recurring sponsorship and current metadata, the run waits; it never stops for the user.
   */
  readonly waitsForRegistration?: boolean
  binding(): Promise<string>
  /**
   * Sign the record update, or plan and prove every batch of a funds-only run. No tx.
   * Resumes `draft`; `saveDraft` must resolve durably before the approval that follows it.
   */
  prepare(
    draft: string | undefined,
    saveDraft: (draft: string) => Promise<void>,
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
   * The callback MUST resolve durably before the proven tx is submitted to the node. `operationId`
   * names the proof to the operation running it.
   */
  broadcast(
    plan: string,
    onTxHash: (txHash: string, expiry?: MigrationSetupExpiry) => Promise<void>,
    operationId?: string,
  ): Promise<void>
  subscribe(
    plan: string,
    onTxHash: (txHash: string, expiry?: MigrationSetupExpiry) => Promise<void>,
    operationId?: string,
  ): Promise<void>
  /** Send the source's batches, only after recurring sponsorship is established. It sends each transaction inside `gate`. */
  recoverRemaining(plan: string, signal?: AbortSignal, gate?: MigrationSendGate): Promise<void>
  /**
   * Bring every sent batch up to date from chain evidence, and send again each batch whose refund
   * is late. It never signs. `signal` stops it before a send. It sends each transaction inside
   * `gate`.
   */
  reconcileRemaining?(plan: string, signal?: AbortSignal, gate?: MigrationSendGate): Promise<void>
}

export function newMetadataMigration(id: string, binding: string): MetadataMigrationRecord {
  return { id, binding, phase: "preparing", allowance: "unknown" }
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
 * Whether a run can start over for changed deployments. It must have sent no setup unless the
 * account already has recurring sponsorship: a sent bootstrap spends the one sponsored allowance,
 * so a new run could never send its own. Funds it sent do not stop it: the source keeps each sent
 * batch and follows it to the end.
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

/** The migration subsidy does not pay for a refund now; it can clear by itself. Matched by name too. */
function subsidyNotReady(error: unknown): boolean {
  return (
    error instanceof MigrationSubsidyNotReadyError ||
    (error as Error | undefined)?.name === "MigrationSubsidyNotReadyError"
  )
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
 * what it sees. It never prepares or signs, and it sends only what the run sent before: a batch
 * again, or a subscription the network dropped. A `promptless` pass carries a published plan on:
 * it sends, but never prepares, signs a consent or broadcasts a bootstrap, and stops for the user
 * where one of those is next. `exclusive` runs each step that sends one transaction, as the
 * operation it names to the step: the bootstrap, the subscription, and each send of the remaining
 * funds and of their re-sends. A start saves its `summary` with the record.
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
  const sendSubscription = (subscribe: MetadataMigrationSteps["subscribeSubmitted"]) =>
    send((operationId, sent) =>
      subscribe(async (hash, expiry) => {
        signal?.throwIfAborted()
        await save({
          subscriptionTx: hash,
          subscriptionExpiry: expiry,
          subscriptionStatus: "unknown",
        })
        await sent?.(hash)
      }, operationId),
    )
  const progress = async (approved: number, total: number) => {
    await save({ approvals: { approved, total } })
    if (approved < total) await beforeApproval?.(approved, total)
  }
  // A replacement for a stale plan is under way: a failed attempt keeps the plan stale.
  let replacing = false
  try {
    const binding = interrupted ? undefined : await steps.binding()
    if (interrupted || binding !== record.binding) {
      if (record.halt === "reverted" || record.halt === "recipient") return record
      const reset = {
        plan: undefined,
        draft: undefined,
        error: undefined,
        stale: undefined,
        halt: undefined,
        haltedIn: undefined,
        refused: undefined,
        approvals: undefined,
      }
      if (hasMigrationSubmission(record)) {
        const submitted = await within(
          steps.observeSubmitted(record),
          "observe upgrade submissions",
          {
            ms: OBSERVE_MS,
            signal,
          },
        )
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
            await save({ ...reset, phase: "done", allowance: "registered", waitReason: undefined })
          } else if (submitted.kind === "repair" && !prepareOnly) {
            await save({ ...reset, phase: "arriving", waitReason: undefined })
            await steps.repairSubmitted(signal, send)
          } else if (
            submitted.kind === "subscribe" &&
            !prepareOnly &&
            (!observeOnly || record.subscriptionTx)
          ) {
            await save({ ...reset, phase: "subscribing" })
            await sendSubscription((...args) => steps.subscribeSubmitted(...args))
            if (observeOnly) await save({ phase: "waiting" })
          } else {
            const proof = submitted.recoveredExpiry
            await save({
              ...reset,
              ...(proof && proof.hash === record.bootstrapTx && { bootstrapExpiry: proof.expiry }),
              ...(proof &&
                proof.hash === record.subscriptionTx && { subscriptionExpiry: proof.expiry }),
              phase: "waiting",
              waitReason: undefined,
            })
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
    const unpublished = !record.bootstrapTx && !record.subscriptionTx
    if (observeOnly && !record.plan) return record
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1625
    if (promptless && (!record.plan || record.stale)) throw new ApprovalNeededError()
    if (!observeOnly && record.phase === "needsAttention" && unpublished && record.stale) {
      await save({ plan: undefined, draft: undefined, phase: "preparing", stale: undefined })
    }
    if (!record.plan) {
      await save({ phase: "preparing", error: undefined, stale: undefined })
      const plan = await steps.prepare(record.draft, (draft) => save({ draft }), signal, progress)
      signal?.throwIfAborted()
      await save({ plan, draft: undefined, phase: "broadcasting" })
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
    let observed: MetadataMigrationObservation
    try {
      observed = await within(steps.observe(record), "observe", { ms: OBSERVE_MS, signal })
    } catch (error) {
      if (!(error instanceof WalletError && error.code === "timeout")) throw error
      logger.warn("[upgrade] the run's observe stalled; the next pass observes again")
      return record
    }
    await save({
      bootstrapStatus: observed.bootstrapStatus,
      subscriptionStatus: observed.subscriptionStatus,
      allowance: observed.recurringSponsorship
        ? "registered"
        : observed.bootstrapSpent
        ? "spent"
        : record.bootstrapTx && observed.bootstrapStatus !== "dropped"
        ? "unknown"
        : "unspent",
    })

    // The finalized chain passed the dropped transaction's kernel expiry.
    const resend =
      !!record.bootstrapTx &&
      observed.bootstrapStatus === "dropped" &&
      (!observed.bootstrapSpent || observed.recurringSponsorship)

    const subscribe = () => sendSubscription((...args) => steps.subscribe(plan, ...args))

    const complete = observed.complete && observed.recurringSponsorship && observed.metadataSettled
    if (complete) {
      await save({ phase: "done", error: undefined })
    } else if (observed.recurringSponsorship && observed.metadataSettled) {
      const phase = observed.sent ? "arriving" : "recovering"
      // A run that waits for the subsidy keeps its reason until a pass gets past it.
      const held = record.phase === "waiting" && !!record.waitReason?.length
      if (!held) await save({ phase, error: undefined })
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
      if (held) await save({ phase, error: undefined, waitReason: undefined })
    } else if (observeOnly) {
      // A subscription the network dropped is sent again: it asks nothing, and the run cannot
      // finish without it. The run keeps its phase.
      const dropped = !!record.subscriptionTx && observed.subscriptionStatus === "dropped"
      if (dropped && observed.messagesReady) await subscribe()
      return record
    } else if (steps.waitsForRegistration) {
      // It sends nothing until the registration run sets up the destination; a later pass observes again.
      await save({ phase: "waiting", error: undefined, waitReason: undefined })
    } else if (observed.messagesReady) {
      if (record.subscriptionTx && observed.subscriptionStatus !== "dropped") {
        if (observed.subscriptionStatus === "reverted") {
          // eslint-disable-next-line no-restricted-syntax -- ZKM-1625
          throw new MigrationHaltedError(
            "reverted",
            "The sponsorship transaction reverted. Its consumed attestation and subscription must be reconciled before retrying",
          )
        }
        await save({ phase: "subscribing", error: undefined })
        return record
      }
      await save({ phase: "subscribing", error: undefined })
      await subscribe()
    } else if (record.bootstrapTx && !resend) {
      if (observed.bootstrapStatus === "reverted") {
        // eslint-disable-next-line no-restricted-syntax -- ZKM-1625
        throw new MigrationHaltedError(
          "reverted",
          "The upgrade transaction was included but its public execution reverted. The initial sponsored allowance may be spent; a free retry is unavailable",
        )
      }
      if (observed.bootstrapStatus === "included") {
        await save({ phase: "awaitingMessages", error: undefined })
      } else {
        await save({ phase: "broadcasting", error: undefined })
      }
    } else {
      if (observed.bootstrapSpent && !observed.recurringSponsorship) {
        throw new WalletError(
          "migration.allowanceSpent",
          "This identity has already used its initial sponsored transaction on this FPC. Changing metadata does not renew that allowance",
        )
      }
      // eslint-disable-next-line no-restricted-syntax -- ZKM-1625
      if (promptless) throw new ApprovalNeededError()
      if (resend && record.stale) {
        // eslint-disable-next-line no-restricted-syntax -- ZKM-1625
        if (!start) throw new ApprovalNeededError()
        // Keep the old checkpoint if preparing its replacement fails.
        await save({ phase: "preparing", error: undefined })
        replacing = true
        const replacement = await steps.prepare(
          record.draft,
          (draft) => save({ draft }),
          signal,
          progress,
        )
        signal?.throwIfAborted()
        await save({
          plan: replacement,
          draft: undefined,
          bootstrapTx: undefined,
          bootstrapExpiry: undefined,
          bootstrapStatus: undefined,
          stale: undefined,
        })
        replacing = false
      }
      await save({ phase: "broadcasting", error: undefined })
      signal?.throwIfAborted()
      // Called before submission: a cancel here means nothing is sent.
      await send((operationId, sent) =>
        steps.broadcast(
          record.plan!,
          async (txHash, expiry) => {
            signal?.throwIfAborted()
            await save({
              bootstrapTx: txHash,
              bootstrapExpiry: expiry,
              bootstrapStatus: "unknown",
              allowance: observed.recurringSponsorship ? "registered" : "unknown",
            })
            // The record holds the hash, so the step's operation is safe to reload over.
            await sent?.(txHash)
          },
          operationId,
        ),
      )
    }
  } catch (error) {
    if (signal?.aborted) return record
    if (needsApproval(error)) {
      await save({ phase: "needsApproval", error: toFailure(error, "migration.stepUnfinished") })
      return record
    }
    if (subsidyNotReady(error)) {
      const waitReason = (error as MigrationSubsidyNotReadyError).codes
      await save({ phase: "waiting", error: undefined, waitReason })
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
