import { createExternalState } from "../../lib/externalState"
import type { BackupRecord } from "../../platform/auth/WebPasskeyIdentityMap"

/**
 * Whether a record's passkey lives on one device. A record written before the flag was kept counts
 * when the creation driver judged it a security key; any other waits for its next prompt here.
 */
function deviceBound(record: BackupRecord): boolean {
  if (record.backupEligible !== undefined) return !record.backupEligible
  return record.securityKey === true
}

/** Whether this browser last wrote the record's account with a second passkey. */
const hasBackup = (record: BackupRecord) =>
  record.backup !== undefined || (record.passkeySet?.length ?? 1) > 1

export type BackupReminderFacts = {
  /** The build offers the backup add. */
  enabled: boolean
  /** The session passkey's record. */
  record: BackupRecord | undefined
  /** A read of this device's saved backup adds found none; one in progress has its own lines. */
  noAddSaved: boolean
  dismissed: boolean
}

/** Whether Home reminds a one-device account to add a backup passkey. */
export function backupReminderApplies(facts: BackupReminderFacts): boolean {
  const { enabled, record, noAddSaved, dismissed } = facts
  if (!enabled || dismissed || !noAddSaved || !record) return false
  return deviceBound(record) && !hasBackup(record)
}

/** "Not now" hides the reminder until the page loads again, the next session. */
export const backupReminderDismissed = createExternalState(false)
