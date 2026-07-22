/**
 * Generic engine for tx-coordination work: list pending → TTL check →
 * terminal check → attempt → patch + emit.
 *
 * Owners (broadcast queue, receive-hint poller, future reorg watch) own
 * scheduling, persistence, and lifecycle; this engine only walks records
 * and dispatches to the adapter + attempt callbacks. Generic over
 * `<TRecord, TReason, TInput = TRecord>`. Free of `@aztec/*` imports.
 */

import type {
  AttemptOutcome,
  OperationsAdapter,
  PendingCoordinationLoopOptions,
  ProcessBatchOptions,
  ProcessBatchResult,
} from "./types"
import { logger } from "src/utils/logger"

const DEFAULT_LABEL = "PendingCoordinationLoop"

export class PendingCoordinationLoop<TRecord, TReason, TInput = TRecord> {
  private readonly attempt: (input: TInput) => Promise<AttemptOutcome<TReason>>
  private readonly operations: OperationsAdapter<TRecord, TReason, TInput>
  private readonly reasons: PendingCoordinationLoopOptions<
    TRecord,
    TReason,
    TInput
  >["reasons"]
  private readonly isTerminalForKey?: (key: string) => Promise<boolean>
  private readonly retryLimit?: number
  private readonly now: () => number
  private readonly label: string

  constructor(
    options: PendingCoordinationLoopOptions<TRecord, TReason, TInput>,
  ) {
    this.attempt = options.attempt
    this.operations = options.operations
    this.reasons = options.reasons
    this.isTerminalForKey = options.isTerminalForKey
    this.retryLimit = options.retryLimit
    this.now = options.now ?? Date.now
    this.label = options.label ?? DEFAULT_LABEL
  }

  /**
   * Walk the snapshot, attempt each, return per-outcome counts. Caller
   * snapshots before calling; the engine never re-lists mid-batch.
   * Mid-walk `isCancelled` returns immediately with `cancelled` set to
   * the unvisited count.
   */
  async processBatch(
    records: TRecord[],
    options?: ProcessBatchOptions,
  ): Promise<ProcessBatchResult> {
    const result: ProcessBatchResult = { done: 0, retried: 0, gaveUp: 0 }
    const isCancelled = options?.isCancelled

    for (let i = 0; i < records.length; i++) {
      if (isCancelled?.()) {
        const remaining = records.length - i
        if (remaining > 0) result.cancelled = remaining
        return result
      }
      await this.processOne(records[i], result)
    }

    return result
  }

  private async processOne(
    record: TRecord,
    result: ProcessBatchResult,
  ): Promise<void> {
    const now = this.now()

    // 1. TTL check.
    if (this.operations.isExpired(record, now)) {
      const reason = this.requireReason(
        this.reasons.expired,
        "expired",
        record,
      )
      await this.operations.markGaveUp(record, reason)
      result.gaveUp += 1
      return
    }

    // 2. Pre-attempt retry-cap check (defensive — record may have been
    //    persisted at the cap).
    if (
      this.retryLimit !== undefined &&
      this.operations.attemptsOf(record) >= this.retryLimit
    ) {
      const reason = this.requireReason(
        this.reasons.exhausted,
        "exhausted",
        record,
      )
      await this.operations.markGaveUp(record, reason)
      result.gaveUp += 1
      return
    }

    // 3. Out-of-band terminal oracle. Throws are non-fatal; record stays
    //    pending and the next batch re-evaluates.
    if (this.isTerminalForKey) {
      const key = this.operations.getKey(record)
      let terminal = false
      try {
        terminal = await this.isTerminalForKey(key)
      } catch (err) {
        logger.warn(
          `[${this.label}] isTerminalForKey threw for ${key}:`,
          err,
        )
      }
      if (terminal) {
        const reason = this.requireReason(
          this.reasons.terminal,
          "terminal",
          record,
        )
        await this.operations.markGaveUp(record, reason)
        result.gaveUp += 1
        return
      }
    }

    // 4. Attempt. Defensive: a thrown attempt is treated as retry-error so
    //    the cap eventually catches a runaway failing callback.
    let outcome: AttemptOutcome<TReason>
    const input =
      this.operations.projectInput?.(record) ?? (record as unknown as TInput)
    try {
      outcome = await this.attempt(input)
    } catch (err) {
      outcome = {
        kind: "retry-error",
        error: err instanceof Error ? err.message : String(err),
      }
    }

    switch (outcome.kind) {
      case "done":
        await this.operations.markDone(record)
        result.done += 1
        return

      case "gave-up":
        await this.operations.markGaveUp(record, outcome.reason)
        result.gaveUp += 1
        return

      case "retry-check-back":
        await this.operations.markRetryCheckBack(record)
        result.retried += 1
        return

      case "retry-error": {
        // Post-attempt cap check: terminalize directly when the next
        // attempt would cross the cap.
        const nextAttempts = this.operations.attemptsOf(record) + 1
        if (
          this.retryLimit !== undefined &&
          nextAttempts >= this.retryLimit
        ) {
          const reason = this.requireReason(
            this.reasons.exhausted,
            "exhausted",
            record,
          )
          await this.operations.markGaveUp(record, reason)
          result.gaveUp += 1
        } else {
          await this.operations.markRetryError(record, outcome.error)
          result.retried += 1
        }
        return
      }
    }
  }

  /**
   * Throw a clear error when the loop's own check fires but the matching
   * reason wasn't supplied at construction. This is a programming error in
   * the loop wiring; we want it to surface immediately during development
   * rather than silently no-op in production.
   */
  private requireReason(
    reason: TReason | undefined,
    triggerName: "expired" | "exhausted" | "terminal",
    record: TRecord,
  ): TReason {
    if (reason === undefined) {
      const key = this.operations.getKey(record)
      throw new Error(
        `[${this.label}] ${triggerName} check fired for ${key} but ` +
          `reasons.${triggerName} was not configured. This is a wiring bug — ` +
          `every check the adapter and options enable must have a corresponding ` +
          `reason.`,
      )
    }
    return reason
  }
}
