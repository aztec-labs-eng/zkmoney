import { sha256 } from "@aztec/foundation/crypto/sha256"
import { sha512ToGrumpkinScalar } from "@aztec/foundation/crypto/sha512"
import { Grumpkin } from "@aztec/foundation/crypto/grumpkin"
import { Schnorr } from "@aztec/foundation/crypto/schnorr"
import { Point } from "@aztec/foundation/curves/grumpkin"
import { Fq } from "@aztec/foundation/curves/bn254"
import { Fr } from "@aztec/aztec.js/fields"
import { DomainSeparator } from "@aztec/constants"

// ── Key derivation ──────────────────────────────────────────────────────────────

type KeyPair = {
  pubKey: Point
  secretKey: Fq
}

/**
 * Derives a Grumpkin signing key for tag auth from the account's secret key.
 * Uses sha512ToGrumpkinScalar with [secretKey, DomainSeparator.TSK_M] as the preimage,
 * matching the server's derivation exactly.
 */
export async function deriveTagSigningKey(secretKey: Fr): Promise<KeyPair> {
  const tagSecret = sha512ToGrumpkinScalar([secretKey, DomainSeparator.TSK_M])
  const tagPublic = await Grumpkin.mul(Grumpkin.generator, tagSecret)
  return {
    pubKey: tagPublic,
    secretKey: tagSecret,
  }
}

// ── Message construction ────────────────────────────────────────────────────────

/**
 * Builds the sha256 digest for a REGISTER operation.
 * Format must match the server: "OBSIDION_TAG_AUTH_V1:REGISTER:<tag>:<l2Address>:<grumpkinPubKey>:<xmtpAddress>"
 *
 * `xmtpAddress` is the XMTP secp256k1 EOA deterministically derived from the
 * Aztec secret (see `@obsidion/sdk/xmtp/xmtpCrypto`); including it in the
 * preimage binds the XMTP identity to the Schnorr proof of tag ownership.
 *
 * Uses the foundation sha256 (hash.js-based) which produces identical output
 * to the server's @noble/hashes/sha256 — both are standard SHA-256.
 */
export function computeRegisterMessage(
  tag: string,
  l2Address: string,
  taggingPubKey: string,
  xmtpAddress: string,
): Buffer {
  const preimage = `OBSIDION_TAG_AUTH_V1:REGISTER:${tag}:${l2Address.toLowerCase()}:${taggingPubKey.toLowerCase()}:${xmtpAddress.toLowerCase()}`
  return sha256(Buffer.from(preimage, "utf-8"))
}

/**
 * Builds the sha256 digest for an UPDATE operation.
 * Format must match the server: "OBSIDION_TAG_AUTH_V1:UPDATE:<oldTag>:<newTag>:<l2Address>"
 */
export function computeUpdateMessage(oldTag: string, newTag: string, l2Address: string): Buffer {
  const preimage = `OBSIDION_TAG_AUTH_V1:UPDATE:${oldTag}:${newTag}:${l2Address.toLowerCase()}`
  return sha256(Buffer.from(preimage, "utf-8"))
}

// ── Signing ─────────────────────────────────────────────────────────────────────

/**
 * Signs a tag registration request.
 * Returns both the Schnorr signature and the derived Grumpkin public key,
 * which the server needs to verify the signature and store alongside the tag.
 *
 * `xmtpAddress` must be the XMTP secp256k1 EOA derived from the same Aztec
 * secret; the server-side preimage includes it so a successful verification
 * binds the XMTP identity to the tag.
 */
export async function signTagRegistration(
  secretKey: Fr,
  tag: string,
  l2Address: string,
  xmtpAddress: string,
): Promise<{ signature: string; taggingPubKey: string }> {
  const { secretKey: signingKey, pubKey } = await deriveTagSigningKey(secretKey)
  const schnorr = new Schnorr()
  const pubKeyHex = "0x" + pubKey.toBuffer().toString("hex")
  const msg = computeRegisterMessage(tag, l2Address, pubKeyHex, xmtpAddress)
  const sig = await schnorr.constructSignature(msg, signingKey)
  return {
    signature: "0x" + sig.toBuffer().toString("hex"),
    taggingPubKey: pubKeyHex,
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
  const taggingKeyPair = await deriveTagSigningKey(secretKey)
  const schnorr = new Schnorr()
  const msg = computeUpdateMessage(oldTag, newTag, l2Address)
  const sig = await schnorr.constructSignature(msg, taggingKeyPair.secretKey)
  return {
    signature: "0x" + sig.toBuffer().toString("hex"),
  }
}
