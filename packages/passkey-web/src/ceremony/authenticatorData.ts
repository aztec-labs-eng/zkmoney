import { ZERO_AAGUID } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"

export type AuthenticatorDataFlags = {
  userPresent: boolean
  userVerified: boolean
  backupEligible: boolean
  backupState: boolean
  attestedCredentialData: boolean
}

const FLAGS_OFFSET = 32
const MIN_LENGTH = 37
const FLAG_UP = 0x01
const FLAG_UV = 0x04
const FLAG_BE = 0x08
const FLAG_BS = 0x10
const FLAG_AT = 0x40
const AAGUID_OFFSET = 37
const AAGUID_LENGTH = 16

export function parseAaguid(authenticatorData: Uint8Array): string | undefined {
  const aaguid = parseAttestedAaguid(authenticatorData)
  return aaguid === ZERO_AAGUID ? undefined : aaguid
}

export function parseAttestedAaguid(authenticatorData: Uint8Array): string | undefined {
  if (authenticatorData.length < AAGUID_OFFSET + AAGUID_LENGTH) return undefined
  if (!parseAuthenticatorDataFlags(authenticatorData).attestedCredentialData) return undefined
  const bytes = authenticatorData.subarray(AAGUID_OFFSET, AAGUID_OFFSET + AAGUID_LENGTH)
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
  const cuts = [8, 12, 16, 20]
  return [0, ...cuts].map((start, i) => hex.slice(start, cuts[i])).join("-")
}

export function parseAuthenticatorDataFlags(authenticatorData: Uint8Array): AuthenticatorDataFlags {
  if (authenticatorData.length < MIN_LENGTH) {
    throw new WalletError(
      "passkey.responseMalformed",
      `authenticatorData is ${authenticatorData.length} bytes; the flags need at least ${MIN_LENGTH}`,
    )
  }
  const flags = authenticatorData[FLAGS_OFFSET]!
  return {
    userPresent: (flags & FLAG_UP) !== 0,
    userVerified: (flags & FLAG_UV) !== 0,
    backupEligible: (flags & FLAG_BE) !== 0,
    backupState: (flags & FLAG_BS) !== 0,
    attestedCredentialData: (flags & FLAG_AT) !== 0,
  }
}
