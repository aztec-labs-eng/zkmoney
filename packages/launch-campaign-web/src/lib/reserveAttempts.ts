import { reservationMark } from "./escapeMark"
import { ping, type ReserveFailureCode } from "./metrics"

/** Which reservation attempt of this page load it is: the first, or a later one. */
export type AttemptOrdinal = "1" | "2+"

/**
 * One reservation attempt: a Continue click, or a Try again that runs the entry or the reserve
 * again. It pings `campaign_reserve_attempted` when it begins and at most one outcome,
 * `campaign_reserved` or `campaign_reserve_failed`, so attempts minus outcomes are the attempts
 * still running or left when the page closed. Every method after the outcome is a no-op, so a
 * callback that resolves after a cancel reports nothing.
 */
export type ReserveAttempt = {
  /** The device checks passed and the passkey ceremony begins; the first call pings. */
  started(): void
  reserved(feeWaived: boolean): void
  failed(code: Exclude<ReserveFailureCode, "completion_failed">): void
  /** Recording a reserved tag failed. Pings once, and only after `reserved`. */
  completionFailed(): void
}

let attemptsThisVisit = 0

export function beginReserveAttempt(): ReserveAttempt {
  const attempt: AttemptOrdinal = ++attemptsThisVisit === 1 ? "1" : "2+"
  ping("campaign_reserve_attempted", { attempt })
  let started = false
  let outcome: "reserved" | "failed" | undefined
  let completionReported = false
  return {
    started() {
      if (started || outcome) return
      started = true
      ping("campaign_reserve_started", { attempt })
    },
    reserved(feeWaived) {
      if (outcome) return
      outcome = "reserved"
      ping("campaign_reserved", { fee_waived: feeWaived, attempt, ...reservationMark() })
    },
    failed(code) {
      if (outcome) return
      outcome = "failed"
      ping("campaign_reserve_failed", { code, attempt })
    },
    completionFailed() {
      if (outcome !== "reserved" || completionReported) return
      completionReported = true
      ping("campaign_reserve_failed", { code: "completion_failed", attempt })
    },
  }
}

/** Test hook: the ordinal counts per page load, so tests reset it between cases. */
export function resetReserveAttemptsForTests(): void {
  attemptsThisVisit = 0
}
