/**
 * Canonical clientDataHash builders per PRIVACY_REFACTOR_PLAN_V2.md Appendix C.
 *
 * Every preimage is raw ASCII / UTF-8 byte concatenation. Separators are
 * explicit colon bytes, no length prefixes, no framing. Whatever comes out
 * here must match what the iOS client signs byte-for-byte.
 *
 * Wire compatibility rule: the `appAttestKeyId` and `appVersion` strings in
 * these preimages MUST be the exact UTF-8 bytes as received in the request
 * (header for version, body for keyId). Re-encoding them for hashing
 * diverges silently from the client side and kills the signature check.
 */

import { createHash } from "node:crypto"
import type { NetworkTag } from "./constants.js"

// Domain separators (per §C.1 / C.2 / C.3). Stored as UTF-8 byte buffers.
const DS_REGISTER = Buffer.from("OBSIDION_SENDER_DISCOVERY_V2:REGISTER:", "utf-8")
const DS_TRANSFER = Buffer.from("OBSIDION_SENDER_DISCOVERY_V2:TRANSFER:", "utf-8")
const DS_REVOKE = Buffer.from("OBSIDION_SENDER_DISCOVERY_V2:REVOKE:", "utf-8")
const COLON = Buffer.from(":", "utf-8")

const RECIPIENT_HASH_REGEX = /^[0-9a-f]{64}$/

/**
 * Assert `recipientHash` is 64 lowercase-hex chars. Server MUST validate this
 * before hashing (§C.2). Caller is expected to have already lowercased —
 * throwing on mismatch prevents silent hash divergence.
 */
function assertCanonicalRecipientHash(recipientHash: string): void {
  if (!RECIPIENT_HASH_REGEX.test(recipientHash)) {
    throw new Error("recipientHash must be 64 lowercase hex chars")
  }
}

/**
 * Build the `clientDataHash` that App Attest's attestKey signs over via its
 * nonce extension, per Appendix C.1.
 *
 *   SHA256("OBSIDION_SENDER_DISCOVERY_V2:REGISTER:" || network || ":" ||
 *          appVersion || ":" || appAttestKeyId)
 */
export function buildRegisterHash(params: {
  network: NetworkTag
  appVersion: string
  appAttestKeyId: string
}): Buffer {
  const preimage = Buffer.concat([
    DS_REGISTER,
    Buffer.from(params.network, "utf-8"),
    COLON,
    Buffer.from(params.appVersion, "utf-8"),
    COLON,
    Buffer.from(params.appAttestKeyId, "utf-8"),
  ])
  return createHash("sha256").update(preimage).digest()
}

/**
 * Build the `clientDataHash` that an App Attest assertion signs over for
 * `/v2/transfer`, per Appendix C.2.
 *
 *   SHA256("OBSIDION_SENDER_DISCOVERY_V2:TRANSFER:" || network || ":" ||
 *          appVersion || ":" || recipientHash || SHA256(encryptedSenderUtf8))
 *
 * `encryptedSenderUtf8` is the UTF-8 bytes of the base64 string in the request
 * body — NOT the decoded ciphertext, NOT the raw JSON bytes (§C.2).
 */
export function buildTransferHash(params: {
  network: NetworkTag
  appVersion: string
  recipientHash: string
  /** The exact base64 string value from the request body. */
  encryptedSender: string
}): Buffer {
  assertCanonicalRecipientHash(params.recipientHash)
  const innerHash = createHash("sha256")
    .update(Buffer.from(params.encryptedSender, "utf-8"))
    .digest()
  const preimage = Buffer.concat([
    DS_TRANSFER,
    Buffer.from(params.network, "utf-8"),
    COLON,
    Buffer.from(params.appVersion, "utf-8"),
    COLON,
    Buffer.from(params.recipientHash, "utf-8"),
    innerHash,
  ])
  return createHash("sha256").update(preimage).digest()
}

/**
 * Build the `clientDataHash` that an App Attest assertion signs over for
 * `/v2/device/revoke`, per Appendix C.3.
 *
 *   SHA256("OBSIDION_SENDER_DISCOVERY_V2:REVOKE:" || network || ":" ||
 *          appVersion || ":" || appAttestKeyId)
 */
export function buildRevokeHash(params: {
  network: NetworkTag
  appVersion: string
  appAttestKeyId: string
}): Buffer {
  const preimage = Buffer.concat([
    DS_REVOKE,
    Buffer.from(params.network, "utf-8"),
    COLON,
    Buffer.from(params.appVersion, "utf-8"),
    COLON,
    Buffer.from(params.appAttestKeyId, "utf-8"),
  ])
  return createHash("sha256").update(preimage).digest()
}
