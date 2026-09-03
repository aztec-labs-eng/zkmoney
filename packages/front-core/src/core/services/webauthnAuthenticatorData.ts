/**
 * The flags byte of a WebAuthn `authenticatorData` buffer (Level 3 §6.1: 32-byte rpIdHash, then
 * flags, then a 4-byte counter). Backup-eligible is the wallet's credential class: unset means a
 * device-bound key that no other device can ever read.
 */
export type AuthenticatorDataFlags = {
  backupEligible: boolean
  backupState: boolean
  attestedCredentialData: boolean
}

const FLAGS_OFFSET = 32
const MIN_LENGTH = 37
const FLAG_BE = 0x08
const FLAG_BS = 0x10
const FLAG_AT = 0x40

/** Throws on a buffer too short to carry the flags; callers treat that as "unknown" and fail closed. */
export function parseAuthenticatorDataFlags(authenticatorData: Uint8Array): AuthenticatorDataFlags {
  if (authenticatorData.length < MIN_LENGTH) {
    throw new Error(
      `authenticatorData is ${authenticatorData.length} bytes; the flags need at least ${MIN_LENGTH}`,
    )
  }
  const flags = authenticatorData[FLAGS_OFFSET]!
  return {
    backupEligible: (flags & FLAG_BE) !== 0,
    backupState: (flags & FLAG_BS) !== 0,
    attestedCredentialData: (flags & FLAG_AT) !== 0,
  }
}
