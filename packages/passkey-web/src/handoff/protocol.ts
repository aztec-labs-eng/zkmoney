/**
 * The hand-off material a campaign leaves for the wallet on their shared origin (`v: 1`): the
 * passkey it derived from, every PRF candidate it evaluated, and the transports the passkey's
 * creation reported. The campaign validates what it writes and the wallet validates what it
 * reads with the one check here; `./store.js` holds the material between the two.
 */

export const HANDOFF_VERSION = 1

/** Every PRF candidate the campaign evaluated, as `0x` + 64 hex, each below the scalar field order. */
export type HandoffCandidates = { first?: string; second?: string }

export type HandoffMaterial = {
  v: typeof HANDOFF_VERSION
  /** The campaign's own ceremony time, epoch ms; the wallet bounds its age at the take. */
  derivedAt: number
  /** The passkey's relying party; material for another wallet's is refused. */
  rpId: string
  /** base64url credential id. */
  credentialId: string
  /** Raw 64-byte `x||y` public key, as `0x` + 128 hex. */
  pubkeyHex: string
  candidates: HandoffCandidates
  /**
   * The transports the creation response reported, when the campaign has them: the wallet's
   * record of how the authenticator is reached, never filtered here.
   */
  transports?: readonly string[]
}

/** BN254's scalar field order: the master key is an `Fr`, so a candidate at or above it is no key. */
export const BN254_SCALAR_FIELD_ORDER =
  0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001n

export type HandoffRejection =
  | "not-an-object"
  | "version"
  | "derivedAt"
  | "rpId"
  | "credentialId"
  | "pubkeyHex"
  | "candidates"
  | "candidate-hex"
  | "candidate-order"
  | "transports"

export type HandoffVerdict =
  | { ok: true; material: HandoffMaterial }
  | { ok: false; reason: HandoffRejection }

/** A credential id is at most 1023 bytes (WebAuthn), 1364 characters as base64url. */
const BASE64URL = /^[A-Za-z0-9_-]{1,1364}$/
const PUBKEY_HEX = /^0x[0-9a-fA-F]{128}$/
const FIELD_HEX = /^0x[0-9a-fA-F]{64}$/
/** A WebAuthn transport token; the browser may report one the wallet has never seen. */
const TRANSPORT = /^[a-z][a-z0-9-]{0,15}$/
const MAX_TRANSPORTS = 8

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/**
 * A non-empty, bounded list of transport tokens: the one shape the material admits. Checked over
 * a dense copy, so a hole counts as a non-token.
 */
export const isTransportList = (value: unknown): value is readonly string[] =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.length <= MAX_TRANSPORTS &&
  Array.from(value).every((t) => typeof t === "string" && TRANSPORT.test(t))

/**
 * Shape checks only; the wallet's anchors decide what the material is worth. With `expected`, the
 * relying party must be the caller's.
 */
export function validateHandoffMaterial(
  input: unknown,
  expected?: { rpId: string },
): HandoffVerdict {
  if (!isRecord(input)) return { ok: false, reason: "not-an-object" }
  if (input.v !== HANDOFF_VERSION) return { ok: false, reason: "version" }
  if (
    typeof input.derivedAt !== "number" ||
    !Number.isSafeInteger(input.derivedAt) ||
    input.derivedAt <= 0
  ) {
    return { ok: false, reason: "derivedAt" }
  }
  if (typeof input.rpId !== "string" || !input.rpId || (expected && input.rpId !== expected.rpId)) {
    return { ok: false, reason: "rpId" }
  }
  if (typeof input.credentialId !== "string" || !BASE64URL.test(input.credentialId)) {
    return { ok: false, reason: "credentialId" }
  }
  if (typeof input.pubkeyHex !== "string" || !PUBKEY_HEX.test(input.pubkeyHex)) {
    return { ok: false, reason: "pubkeyHex" }
  }
  if (!isRecord(input.candidates)) return { ok: false, reason: "candidates" }
  const candidates: HandoffCandidates = {}
  for (const slot of ["first", "second"] as const) {
    const value = input.candidates[slot]
    if (value === undefined) continue
    if (typeof value !== "string" || !FIELD_HEX.test(value)) {
      return { ok: false, reason: "candidate-hex" }
    }
    if (BigInt(value) >= BN254_SCALAR_FIELD_ORDER) return { ok: false, reason: "candidate-order" }
    candidates[slot] = value
  }
  if (!candidates.first && !candidates.second) return { ok: false, reason: "candidates" }
  if (input.transports !== undefined && !isTransportList(input.transports)) {
    return { ok: false, reason: "transports" }
  }
  return {
    ok: true,
    material: {
      v: HANDOFF_VERSION,
      derivedAt: input.derivedAt,
      rpId: input.rpId,
      credentialId: input.credentialId,
      pubkeyHex: input.pubkeyHex,
      candidates,
      ...(input.transports ? { transports: [...input.transports] } : {}),
    },
  }
}
