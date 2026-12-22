import { backupSignInFacts } from "@obsidion/passkey-web"
import type { BackupSignInFacts, BackupSignInRoute } from "@obsidion/front-core"
import type { Analytics } from "../lib/analytics"
import { reportBackupPasskeySignIn } from "../lib/backupPasskeyTelemetry"

export type { BackupSignInFacts, BackupSignInRoute }

export type BackupSignInOutcome = "succeeded" | "failed" | "cancelled" | "refused"

export type BackupSignInAnalytics = Pick<Analytics, "fireEvent">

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
