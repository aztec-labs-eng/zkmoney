import { backupSignInFacts } from "@obsidion/passkey-web"
import type { BackupSignInFacts, BackupSignInRoute } from "@obsidion/front-core"
import { reportBackupPasskeySignIn } from "../../lib/backupPasskeyTelemetry"

export type { BackupSignInFacts, BackupSignInRoute }

/**
 * The backup sign-in event: one per sign-in a backup passkey answered, once its outcome is known.
 * The facts are what the event may learn about the passkey, never the PRF output, the envelope or
 * the assertion.
 */
export type BackupSignInOutcome = "succeeded" | "failed" | "cancelled" | "refused"

/** The sign-in's first end is the one it reports. */
export function noteBackupSignIn(outcome: BackupSignInOutcome, facts: BackupSignInFacts): void {
  if (facts.ended) return
  facts.ended = true
  reportBackupPasskeySignIn(
    outcome,
    backupSignInFacts({ backupEligible: facts.backupEligible }, { aaguid: facts.aaguid }),
    facts.route,
  )
}
