import {
  ApprovalNeededError,
  MigrationHaltedError,
  MigrationSubsidyNotReadyError,
  StalePlanError,
  type MigrationHalt,
  type MigrationSendGate,
  type MetadataMigrationService,
} from "@obsidion/sdk"
import { toFailure, WalletError, type ErrorCode, type Failure } from "../../engine/errors"
import { within } from "../../engine/runtime/runtime"
import { logger } from "../../utils/logger"
import {
  migrateMetadataMigrationRecord,
  type SavedMetadataMigrationRecord,
} from "../../storageMigrations/metadataMigrations"

const OBSERVE_MS = 5 * 60_000

export type MetadataMigrationPhase =
  | "preparing"
  | "broadcasting"
  | "awaitingMessages"
  | "subscribing"
  | "recovering"
  | "arriving"
  | "waiting"
  | "done"
  | "needsAttention"
  | "needsApproval"

export type MigrationTxState = "unknown" | "pending" | "included" | "reverted" | "dropped"

export interface MetadataMigrationRecord {
  id: string
  binding: string
  phase: MetadataMigrationPhase
  executionId?: string
  plan?: string
  draft?: string
  bootstrapTx?: string
  recordNonce?: string
  bootstrapStatus?: MigrationTxState
  subscriptionTx?: string
  subscriptionStatus?: MigrationTxState
  allowance: "unspent" | "unknown" | "spent" | "registered"
  error?: Failure
  stale?: boolean
  halt?: MigrationHalt | "submission"
  haltedIn?: MetadataMigrationPhase
  refused?: boolean
  approvals?: { approved: number; total: number }
  summary?: MetadataMigrationSummary
  waitReason?: ErrorCode[]
  fundsSent?: boolean
  previousSetupTxs?: string[]
}

export interface MetadataMigrationSummary {
  fees: string
  approvals: number
}

export interface MetadataMigrationObservation {
  bootstrapStatus?: MigrationTxState
  subscriptionStatus?: MigrationTxState
  bootstrapSpent: boolean
  metadataSettled: boolean
  messagesReady: boolean
  recurringSponsorship: boolean
  sent: boolean
  complete: boolean
}

export interface MetadataMigrationSteps
  extends Pick<
    MetadataMigrationService,
    "observeSubmitted" | "subscribeSubmitted" | "repairSubmitted"
  > {
  readonly waitsForRegistration?: boolean
  binding(): Promise<string>
  prepare(
    draft: string | undefined,
    saveDraft: (draft: string) => Promise<void>,
    signal?: AbortSignal,
    onApproval?: (approved: number, total: number) => Promise<void>,
  ): Promise<string>
  ready(
    plan: string,
    signal?: AbortSignal,
    published?: boolean,
    onApproval?: (approved: number, total: number) => Promise<void>,
  ): Promise<void>
  observe(record: MetadataMigrationRecord): Promise<MetadataMigrationObservation>
  broadcast(
    plan: string,
    onTxHash: (txHash: string, recordNonce: bigint) => Promise<void>,
    operationId?: string,
  ): Promise<void>
  subscribe(
    plan: string,
    onTxHash: (txHash: string) => Promise<void>,
    operationId?: string,
  ): Promise<void>
  recoverRemaining(plan: string, signal?: AbortSignal, gate?: MigrationSendGate): Promise<void>
  reconcileRemaining?(plan: string, signal?: AbortSignal, gate?: MigrationSendGate): Promise<void>
}

export function newMetadataMigration(id: string, binding: string): MetadataMigrationRecord {
  return { id, binding, phase: "preparing", allowance: "unknown" }
}

export function hasMigrationSubmission(record: MetadataMigrationRecord): boolean {
  return !!(record.fundsSent || record.bootstrapTx || record.subscriptionTx)
}

export function parseMetadataMigrationRecord(raw: string): MetadataMigrationRecord {
  return migrateMetadataMigrationRecord(JSON.parse(raw) as SavedMetadataMigrationRecord)
}

export function restartable(record: MetadataMigrationRecord): boolean {
  return (!record.bootstrapTx && !record.subscriptionTx) || record.allowance === "registered"
}

function isStalePlan(error: unknown): boolean {
  return error instanceof StalePlanError || (error as Error | undefined)?.name === "StalePlanError"
}

function haltOf(error: unknown): MigrationHalt | undefined {
  if (error instanceof MigrationHaltedError) return error.halt
  return (error as Error | undefined)?.name === "MigrationHaltedError"
    ? (error as MigrationHaltedError).halt
    : undefined
}

function refusedPrompt(error: unknown): boolean {
  const name = (error as { name?: unknown } | undefined)?.name
  return name === "NotAllowedError" || name === "AbortError"
}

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
    prepareOnly?: boolean
    approvalsOnly?: boolean
    summary?: MetadataMigrationSummary
    exclusive?: MigrationSendGate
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
  const send: MigrationSendGate = (step) =>
    exclusive((operationId, sent) => {
      signal?.throwIfAborted()
      return step(operationId, sent)
    })
  const sendSubscription = (subscribe: MetadataMigrationSteps["subscribeSubmitted"]) =>
    send((operationId, sent) =>
      subscribe(async (hash) => {
        signal?.throwIfAborted()
        await save({ subscriptionTx: hash, subscriptionStatus: "unknown" })
        await sent?.(hash)
      }, operationId),
    )
  const progress = async (approved: number, total: number) => {
    await save({ approvals: { approved, total } })
    if (approved < total) await beforeApproval?.(approved, total)
  }
  const unlessStalled = async <T>(read: Promise<T>, what: string): Promise<T | undefined> => {
    try {
      return await within(read, what, { ms: OBSERVE_MS, signal })
    } catch (error) {
      if (!(error instanceof WalletError && error.code === "timeout")) throw error
      logger.warn(`[upgrade] the run's ${what} stalled; the next pass observes again`)
      return undefined
    }
  }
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
            await save({ ...reset, phase: "waiting", waitReason: undefined })
          }
          return record
        }
      }
      if (!start || observeOnly || promptless) {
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
      if (record.phase === "needsApproval" || (record.phase === "needsAttention" && !record.halt)) {
        await save({ phase: "broadcasting", error: undefined, refused: undefined })
      }
    }
    if (start && !observeOnly && !approvalsOnly) onPrepared?.()
    if (prepareOnly) return record
    const plan = record.plan!
    const observed = await unlessStalled(steps.observe(record), "observe")
    if (!observed) return record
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
      const held = record.phase === "waiting" && !!record.waitReason?.length
      if (!held) await save({ phase, error: undefined })
      signal?.throwIfAborted()
      const sendFunds: MigrationSendGate = (step) =>
        send(async (operationId, sent) => {
          if (!record.fundsSent) await save({ fundsSent: true })
          return step(operationId, sent)
        })
      if (observeOnly) await steps.reconcileRemaining?.(plan, signal, sendFunds)
      else await steps.recoverRemaining(plan, signal, sendFunds)
      if (held) await save({ phase, error: undefined, waitReason: undefined })
    } else if (observeOnly) {
      const dropped = !!record.subscriptionTx && observed.subscriptionStatus === "dropped"
      if (dropped && observed.messagesReady) await subscribe()
      return record
    } else if (steps.waitsForRegistration) {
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
          recordNonce: undefined,
          bootstrapStatus: undefined,
          stale: undefined,
        })
        replacing = false
      }
      await save({ phase: "broadcasting", error: undefined })
      signal?.throwIfAborted()
      await send((operationId, sent) =>
        steps.broadcast(
          record.plan!,
          async (txHash, recordNonce) => {
            signal?.throwIfAborted()
            await save({
              bootstrapTx: txHash,
              recordNonce: recordNonce.toString(),
              bootstrapStatus: "unknown",
              allowance: observed.recurringSponsorship ? "registered" : "unknown",
            })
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
