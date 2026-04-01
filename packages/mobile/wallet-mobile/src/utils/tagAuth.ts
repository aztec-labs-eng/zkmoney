import { sha256 } from "@aztec/foundation/crypto/sha256"
import { sha512ToGrumpkinScalar } from "@aztec/foundation/crypto/sha512"
import { Schnorr } from "@aztec/foundation/crypto/schnorr"
import { type GrumpkinScalar } from "@aztec/foundation/curves/grumpkin"
import { Fr } from "@aztec/foundation/curves/bn254"

// ── Constants ───────────────────────────────────────────────────────────────────

/**
 * Dedicated domain separator for tag auth — distinct from any Aztec DomainSeparator enum value.
 * ASCII for "OBSITAGA" (Obsidion Tag Auth).
 * Must match the server's TAG_AUTH_SK in ens-gateway/src/utils/schnorrAuth.ts.
 */
export const TAG_AUTH_SK = 0x4f425349_54414741n

// ── Key derivation ──────────────────────────────────────────────────────────────

/**
 * Derives a Grumpkin signing key for tag auth from the account's secret key.
 * Uses sha512ToGrumpkinScalar with [secretKey, TAG_AUTH_SK] as the preimage,
 * matching the server's derivation exactly.
 */
export function deriveTagSigningKey(secretKey: Fr): GrumpkinScalar {
  return sha512ToGrumpkinScalar([secretKey, new Fr(TAG_AUTH_SK)])
}

// ── Message construction ────────────────────────────────────────────────────────

/**
 * Builds the sha256 digest for a REGISTER operation.
 * Format must match the server: "OBSIDION_TAG_AUTH_V1:REGISTER:<tag>:<l2Address>:<grumpkinPubKey>"
 *
 * Uses the foundation sha256 (hash.js-based) which produces identical output
 * to the server's @noble/hashes/sha256 — both are standard SHA-256.
 */
export function computeRegisterMessage(
  tag: string,
  l2Address: string,
  grumpkinPubKey: string,
): Buffer {
  const preimage = `OBSIDION_TAG_AUTH_V1:REGISTER:${tag}:${l2Address.toLowerCase()}:${grumpkinPubKey.toLowerCase()}`
  return sha256(Buffer.from(preimage, "utf-8"))
}

/**
 * Builds the sha256 digest for an UPDATE operation.
 * Format must match the server: "OBSIDION_TAG_AUTH_V1:UPDATE:<oldTag>:<newTag>:<l2Address>"
 */
export function computeUpdateMessage(
  oldTag: string,
  newTag: string,
  l2Address: string,
): Buffer {
  const preimage = `OBSIDION_TAG_AUTH_V1:UPDATE:${oldTag}:${newTag}:${l2Address.toLowerCase()}`
  return sha256(Buffer.from(preimage, "utf-8"))
}

// ── Signing ─────────────────────────────────────────────────────────────────────

/**
 * Signs a tag registration request.
 * Returns both the Schnorr signature and the derived Grumpkin public key,
 * which the server needs to verify the signature and store alongside the tag.
 */
export async function signTagRegistration(
  secretKey: Fr,
  tag: string,
  l2Address: string,
): Promise<{ signature: string; grumpkinPublicKey: string }> {
  const signingKey = deriveTagSigningKey(secretKey)
  const schnorr = new Schnorr()
  const pubKey = await schnorr.computePublicKey(signingKey)
  const pubKeyHex = "0x" + pubKey.toBuffer().toString("hex")
  const msg = computeRegisterMessage(tag, l2Address, pubKeyHex)
  const sig = await schnorr.constructSignature(msg, signingKey)
  return {
    signature: "0x" + sig.toBuffer().toString("hex"),
    grumpkinPublicKey: pubKeyHex,
  }
}

/**
 * Signs a tag update request (changing an existing tag to a new one).
 * Only the signature is returned — the server already has the public key
 * from the original registration.
 */
export async function signTagUpdate(
  secretKey: Fr,
  oldTag: string,
  newTag: string,
  l2Address: string,
): Promise<{ signature: string }> {
  const signingKey = deriveTagSigningKey(secretKey)
  const schnorr = new Schnorr()
  const msg = computeUpdateMessage(oldTag, newTag, l2Address)
  const sig = await schnorr.constructSignature(msg, signingKey)
  return {
    signature: "0x" + sig.toBuffer().toString("hex"),
  }
}
