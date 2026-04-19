/**
 * verifyAssertion — pure function. No DB, no state, no side effects.
 *
 * Implements the full App Attest assertion verification algorithm from
 * PRIVACY_REFACTOR_PLAN_V2.md Appendix B.4. The caller (§4.2 / §4.4 route
 * handlers) handles all stateful concerns: device lookup, counter monotonicity
 * check, floor advance, rate-limit, insert. This function only answers "is
 * this assertion cryptographically valid over this clientDataHash under this
 * attested public key?"
 */

import { createHash, createPublicKey, verify as cryptoVerify } from "node:crypto"
import { decode } from "cbor-x"
import { RP_ID_HASH } from "./constants.js"

export type AssertionVerdict =
  | { valid: true; counter: number }
  | { valid: false; reason: AssertionFailureReason }

export type AssertionFailureReason =
  | "bad_assertion_cbor"
  | "auth_data_too_short"
  | "rp_id_mismatch"
  | "bad_signature"
  | "bad_attested_public_key"

/**
 * @param assertionBase64   Base64 CBOR assertion as returned by
 *   `DCAppAttestService.generateAssertion` on iOS (transmitted in the request
 *   body).
 * @param clientDataHash    32-byte SHA-256 digest (NOT the preimage) that
 *   the caller computed via `buildTransferHash` / `buildRevokeHash`.
 * @param attestedPublicKey Uncompressed P-256 point bytes (65 bytes,
 *   0x04-prefixed), as extracted from the leaf cert at attestation time and
 *   loaded from `device_keys_v2.attested_public_key`.
 */
export function verifyAssertion(
  assertionBase64: string,
  clientDataHash: Buffer,
  attestedPublicKey: Buffer,
): AssertionVerdict {
  // 1. Decode.
  let decoded: unknown
  try {
    decoded = decode(Buffer.from(assertionBase64, "base64"))
  } catch {
    return { valid: false, reason: "bad_assertion_cbor" }
  }
  if (!isAssertionMap(decoded)) {
    return { valid: false, reason: "bad_assertion_cbor" }
  }
  const signature = Buffer.from(decoded.signature)
  const authenticatorData = Buffer.from(decoded.authenticatorData)

  // 2. Parse authenticatorData. First 32 = rpIdHash, byte 32 = flags,
  //    bytes 33..36 = signCount (uint32 big-endian). For an assertion, that's
  //    all we need — no attested credential data follows.
  if (authenticatorData.length < 37) {
    return { valid: false, reason: "auth_data_too_short" }
  }
  const rpIdHash = authenticatorData.subarray(0, 32)
  const counter = authenticatorData.readUInt32BE(33)

  // 3. Check rpIdHash.
  if (!rpIdHash.equals(RP_ID_HASH)) {
    return { valid: false, reason: "rp_id_mismatch" }
  }

  // 4. Construct the signed message per Appendix B.4 step 4:
  //       signedMessage = SHA256(authenticatorData || clientDataHash)
  //    App Attest signs this inner hash, NOT clientDataHash directly.
  const signedMessage = createHash("sha256")
    .update(authenticatorData)
    .update(clientDataHash)
    .digest()

  // 5. Verify the ECDSA-P256 signature.
  let publicKey
  try {
    publicKey = createPublicKey({
      key: spkiFromRawP256(attestedPublicKey),
      format: "der",
      type: "spki",
    })
  } catch {
    return { valid: false, reason: "bad_attested_public_key" }
  }

  // Apple emits DER-encoded ECDSA signatures; `crypto.verify` defaults to DER
  // when called without `dsaEncoding`, which is what we want here.
  // Second arg (algorithm) is `null` because `signedMessage` is already the
  // 32-byte digest Apple signed over; `null` tells Node to treat the input
  // as a prehashed digest.
  const ok = cryptoVerify(null, signedMessage, publicKey, signature)
  if (!ok) {
    return { valid: false, reason: "bad_signature" }
  }

  return { valid: true, counter }
}

// ── Helpers ─────────────────────────────────────────────────────────────────

interface CoseAssertion {
  signature: Uint8Array
  authenticatorData: Uint8Array
}

function isAssertionMap(v: unknown): v is CoseAssertion {
  if (!v || typeof v !== "object") return false
  const obj = v as Record<string, unknown>
  return (
    obj.signature instanceof Uint8Array &&
    obj.authenticatorData instanceof Uint8Array
  )
}

// SubjectPublicKeyInfo (SPKI) DER prefix for a P-256 uncompressed public key.
// The 65 raw bytes of the public key go after this prefix, producing a 91-byte
// DER blob Node.js can ingest via `createPublicKey({ type: "spki" })`.
const P256_SPKI_PREFIX: Buffer = Buffer.from([
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01,
  0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
])

/**
 * Wrap a raw P-256 uncompressed public key (65 bytes, 0x04-prefixed) in an
 * SPKI DER structure so `crypto.createPublicKey` will ingest it.
 */
function spkiFromRawP256(raw: Buffer): Buffer {
  if (raw.length !== 65 || raw[0] !== 0x04) {
    throw new Error("attested public key must be 65-byte uncompressed P-256")
  }
  return Buffer.concat([P256_SPKI_PREFIX, raw])
}
