/** How well an account survives losing a passkey. */
export type ProtectionLevel = "poor" | "good" | "excellent"

export type ProtectionFacts = {
  /** The passkeys installed on the account. */
  passkeys: number
  /** The sign-up passkey lives on one device: its backup-eligible flag is false. */
  deviceBound: boolean
}

/** A second passkey is excellent; one passkey is good where it syncs and poor on one device. */
export const protectionLevel = ({ passkeys, deviceBound }: ProtectionFacts): ProtectionLevel =>
  passkeys > 1 ? "excellent" : deviceBound ? "poor" : "good"

/** What a browser's record of a passkey keeps of its account's protection. */
export type ProtectionRecord = {
  backupEligible?: boolean
  securityKey?: boolean
  passkeySet?: readonly string[]
  backup?: unknown
}

/**
 * The facts a browser's record of a passkey gives: the passkeys the account had when the browser
 * last wrote it, and whether the passkey lives on one device. A record written before the
 * backup-eligible flag was kept counts as one device only when its creation was judged a security
 * key.
 */
export function recordProtection(record: ProtectionRecord): ProtectionFacts {
  const deviceBound =
    record.backupEligible === undefined ? record.securityKey === true : !record.backupEligible
  const passkeys = Math.max(record.passkeySet?.length ?? 1, record.backup === undefined ? 1 : 2)
  return { passkeys, deviceBound }
}
