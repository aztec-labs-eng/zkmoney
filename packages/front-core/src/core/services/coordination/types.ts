/**
 * Shared coordination vocabulary at the `PendingCoordinationLoop` boundary.
 * Per-store persisted records keep their own status enums; adapters translate.
 * Lives at the primitive layer (not on disk) so existing records don't need
 * migration.
 */

export type CoordinationStatus = "pending" | "done" | "gave-up"

/**
 * Outcome of one attempt. `retry-error` consumes retry budget; `retry-check-back`
 * doesn't (the world wasn't ready). `gave-up` carries an adapter-known reason.
 */
export type AttemptOutcome<TReason> =
  | { kind: "done" }
  | { kind: "retry-error"; error?: string }
  | { kind: "retry-check-back" }
  | { kind: "gave-up"; reason: TReason }

/**
 * Adapter the primitive uses to read/mutate records without knowing their
 * persisted shape. Each method should be a thin delegation; branching
 * belongs in the primitive or the wrapping store.
 */
export interface OperationsAdapter<TRecord, TReason, TInput = TRecord> {
  /** Project the record into the `attempt` callback's input. Defaults to identity. */
  projectInput?: (record: TRecord) => TInput

  /** TTL check. Return false when the loop has no TTL drain cutoff. */
  isExpired: (record: TRecord, now: number) => boolean

  attemptsOf: (record: TRecord) => number

  /** Stable key for `isTerminalForKey` lookups and log identity. */
  getKey: (record: TRecord) => string

  markDone: (record: TRecord) => Promise<void>

  markGaveUp: (record: TRecord, reason: TReason) => Promise<void>

  /** Increment attempts, persist `error`, leave status pending. */
  markRetryError: (record: TRecord, error: string | undefined) => Promise<void>

  /** Stamp "last checked at" telemetry; do NOT bump attempts. */
  markRetryCheckBack: (record: TRecord) => Promise<void>
}

/**
 * Per-trigger reasons. Each is optional — only wire the ones the loop
 * can actually fire. The primitive throws if a trigger fires without
 * its matching reason set (loud over silent for wiring bugs).
 */
export interface CoordinationReasons<TReason> {
  /** When `operations.isExpired(record, now)` returns true. */
  expired?: TReason
  /** When the attempts counter crosses `retryLimit`. */
  exhausted?: TReason
  /** When `isTerminalForKey(key)` returns true. */
  terminal?: TReason
}

export interface PendingCoordinationLoopOptions<
  TRecord,
  TReason,
  TInput = TRecord,
> {
  /** Per-record work. Defensive throws are translated to `retry-error`. */
  attempt: (input: TInput) => Promise<AttemptOutcome<TReason>>

  operations: OperationsAdapter<TRecord, TReason, TInput>

  reasons: CoordinationReasons<TReason>

  /** Out-of-band terminal oracle. Throws are non-fatal; record stays pending. */
  isTerminalForKey?: (key: string) => Promise<boolean>

  /** Omitted = no retry cap (indefinite retries on `retry-error`). */
  retryLimit?: number

  /** Defaults to `Date.now`. */
  now?: () => number

  /** Used in console warnings to disambiguate per-loop logs. */
  label?: string
}

export interface ProcessBatchOptions {
  /** Checked between records. Returning `true` exits with `cancelled` set. */
  isCancelled?: () => boolean
}

export interface ProcessBatchResult {
  done: number
  retried: number
  gaveUp: number
  /** Set only when cancellation interrupted the batch; counts records not visited. */
  cancelled?: number
}
