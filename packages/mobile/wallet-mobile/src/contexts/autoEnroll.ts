import type { SponsorZkState } from "../platform/fees/SponsorZkService"

export const BACKOFF_MS = [5_000, 15_000, 60_000, 300_000, 900_000] as const

export function backoffMs(attempt: number): number {
  return BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)]
}

export type AutoEnrollAction =
  | { action: "noop" }
  | { action: "reset-counter" }
  | { action: "enroll" }
  | { action: "schedule-retry"; delayMs: number }

export function decideAutoEnrollAction(input: {
  accountExists: boolean | undefined
  state: SponsorZkState
  attempt: number
}): AutoEnrollAction {
  if (input.accountExists !== true) return { action: "noop" }
  switch (input.state) {
    case "enrolled":
      return { action: "reset-counter" }
    case "enrolling":
      return { action: "noop" }
    case "idle":
      return { action: "enroll" }
    case "error":
      return { action: "schedule-retry", delayMs: backoffMs(input.attempt) }
  }
}
