/**
 * The seam for the backup sign-in event. The facts are what a reporter may learn about a backup
 * passkey that opened the wallet, or failed to: never the PRF output, the envelope or the
 * assertion. No reporter is wired: the call does nothing.
 */
export type BackupSignInOutcome = "succeeded" | "failed" | "cancelled" | "refused"

export interface BackupSignInFacts {
  /** Whether the answering passkey can be backed up, once an assertion answered. */
  backupEligible?: boolean
  /** The provider this browser's record names for the passkey, when it holds one. */
  aaguid?: string
}

export function noteBackupSignIn(_outcome: BackupSignInOutcome, _facts: BackupSignInFacts): void {}
