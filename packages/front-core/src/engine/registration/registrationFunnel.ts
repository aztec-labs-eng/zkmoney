import { isTicketSignup } from "./registrationRecord"
import type { RegistrationChange } from "./registrationTransition"

export type RegistrationFunnelEvent =
  | "registration_deposit_shown"
  | "registration_deposit_funded"
  | "registration_deposit_swept"
  | "registration_lapsed"

export type FireFunnelEvent = (
  event: RegistrationFunnelEvent,
  props?: Record<string, string | number>,
) => void

export function lap(ms: number): number {
  return Math.max(0, Math.round(ms))
}

export const registrationFunnel =
  (fire: FireFunnelEvent) =>
  (changes: readonly RegistrationChange[]): void => {
    for (const { record, first } of changes) {
      const set = new Set(first)
      if (set.has("startTime") && !isTicketSignup(record.terms)) {
        if (record.route) fire("registration_deposit_shown", { route: record.route })
        else fire("registration_deposit_shown")
      }
      if (set.has("firstFundedAt") && record.firstFundedAt !== undefined)
        fire("registration_deposit_funded", {
          duration_ms: lap(record.firstFundedAt - record.startTime),
        })
      if (set.has("sweptAt") && record.sweptAt !== undefined)
        fire("registration_deposit_swept", {
          duration_ms: lap(record.sweptAt - (record.fundedAt ?? record.startTime)),
        })
      if (set.has("lapsedAt")) fire("registration_lapsed", { phase: record.phase })
    }
  }
