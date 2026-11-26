import { backupSignInFacts } from "../platform/auth/passkey/rules/backupAdmission"
import type { BackupSignInFacts, BackupSignInRoute } from "@obsidion/front-core"
import type { Analytics } from "../lib/analytics"
import { reportBackupPasskeySignIn } from "../lib/backupPasskeyTelemetry"

export type { BackupSignInFacts, BackupSignInRoute }

/**
 * The backup sign-in event: one per sign-in a backup passkey answered, once its outcome is known.
 * The facts are what the event may learn about the passkey, never the PRF output, the envelope or
 * the assertion.
 */
export type BackupSignInOutcome = "succeeded" | "failed" | "cancelled" | "refused"

/** What a backup sign-in's report needs of the page's analytics. */
export type BackupSignInAnalytics = Pick<Analytics, "fireEvent">

/** The sign-in's first end is the one it reports. */
export function noteBackupSignIn(
  analytics: BackupSignInAnalytics,
  outcome: BackupSignInOutcome,
  facts: BackupSignInFacts,
): void {
  if (facts.ended) return
  facts.ended = true
  reportBackupPasskeySignIn(
    analytics,
    outcome,
    backupSignInFacts({ backupEligible: facts.backupEligible }, { aaguid: facts.aaguid }),
    facts.route,
  )
}
