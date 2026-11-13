import type { ProtectionFacts } from "@obsidion/passkey-web"
import type { BackupRecord } from "../../platform/auth/WebPasskeyIdentityMap"

/**
 * What this browser's record of a passkey says of its account's protection: the passkeys the
 * account had when this browser last wrote it, and whether the passkey lives on one device. A
 * record written before the backup-eligible flag was kept counts as one device only when the
 * creation driver judged it a security key.
 */
export function recordProtection(record: BackupRecord): ProtectionFacts {
  const deviceBound =
    record.backupEligible === undefined ? record.securityKey === true : !record.backupEligible
  const passkeys = Math.max(record.passkeySet?.length ?? 1, record.backup === undefined ? 1 : 2)
  return { passkeys, deviceBound }
}
