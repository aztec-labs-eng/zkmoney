/**
 * Registration-deposit funnel reporters (ULT-777): shown, funded, swept and lapsed. Each fires from
 * the store write that first sets its field, so reloads and the surfaces that observe one
 * registration never double-count. No event carries the address or the account.
 */
import { isTicketSignup, type RegistrationChange } from "@obsidion/front-core"
import { fireOnboardingEvent } from "../../lib/analytics"

export function lap(ms: number): number {
  return Math.max(0, Math.round(ms))
}

/** Reports what each committed change first set. */
export function reportRegistrationChanges(changes: readonly RegistrationChange[]): void {
  for (const { record, first } of changes) {
    const set = new Set(first)
    // A ticket signup's link funds the address, which it never shows.
    if (set.has("startTime") && !isTicketSignup(record.terms)) {
      if (record.route) fireOnboardingEvent("registration_deposit_shown", { route: record.route })
      else fireOnboardingEvent("registration_deposit_shown")
    }
    if (set.has("fundedAt") && record.fundedAt !== undefined)
      fireOnboardingEvent("registration_deposit_funded", {
        duration_ms: lap(record.fundedAt - record.startTime),
      })
    if (set.has("sweptAt") && record.sweptAt !== undefined)
      fireOnboardingEvent("registration_deposit_swept", {
        duration_ms: lap(record.sweptAt - (record.fundedAt ?? record.startTime)),
      })
    if (set.has("lapsedAt")) fireOnboardingEvent("registration_lapsed", { phase: record.phase })
  }
}
