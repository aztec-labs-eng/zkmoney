// TODO: There is gonna have to be some thought put in place to prevent this endpoint from being abused.
// Maybe need an app attest signature too.

import { secp256k1 } from "@noble/curves/secp256k1"
import { bytesToHex, hexToBytes } from "@noble/hashes/utils"
import { HDKey } from "@scure/bip32"
import { sha256 } from "@noble/hashes/sha2.js"
import { normalize } from "viem/ens"

// ── Constants ──────────────────────────────────────────────────────────────────

const REGISTRATION_DOMAIN = "OBSIDION_ENS_REGISTER:"

// ── Registration Input ─────────────────────────────────────────────────────────

export interface RegistrationInput {
  username: string
  resolverPublicKey: string
  l2Address: string
  resolverKeyNodeXpriv: string
  signature: string
}

// ── Validation Result ──────────────────────────────────────────────────────────

export type ValidationResult = { valid: true } | { valid: false; error: string }

// ── Pure Validation Functions ──────────────────────────────────────────────────

/**
 * Validate and normalize a username.
 *
 * @returns Normalized username or an error string.
 */
export function validateUsername(username: string): { username: string } | { error: string } {
  const normalized = normalize(username)

  if (!normalized) {
    return { error: "Invalid username" }
  }
  return { username: normalized }
}

/**
 * Validate a compressed secp256k1 public key.
 *
 * Checks format (33 bytes, 02/03 prefix) and that it's a valid curve point.
 */
export function validateResolverPublicKey(resolverPublicKey: string): ValidationResult {
  const pubKeyHex = resolverPublicKey.startsWith("0x")
    ? resolverPublicKey.slice(2)
    : resolverPublicKey

  if (pubKeyHex.length !== 66) {
    return { valid: false, error: "Invalid resolver public key: must be 33 bytes (66 hex chars)" }
  }
  if (!pubKeyHex.startsWith("02") && !pubKeyHex.startsWith("03")) {
    return {
      valid: false,
      error: "Invalid resolver public key: must start with 02 or 03 (compressed)",
    }
  }

  try {
    const pubKeyBytes = hexToBytes(pubKeyHex)
    secp256k1.Point.fromHex(pubKeyBytes)
  } catch {
    return { valid: false, error: "Invalid resolver public key: not a valid secp256k1 point" }
  }

  return { valid: true }
}

/**
 * Validate that a string is a valid BIP-32 extended private key.
 */
export function validateResolverKeyNodeXpriv(xpriv: string): ValidationResult {
  try {
    HDKey.fromExtendedKey(xpriv)
  } catch {
    return { valid: false, error: "Invalid resolverKeyNodeXpriv: not a valid extended private key" }
  }
  return { valid: true }
}

/**
 * Compute the registration message hash.
 *
 * message = sha256("OBSIDION_ENS_REGISTER:" || username || resolverPublicKey || l2Address || resolverKeyNodeXpriv || baseRecoveryPublicKey)
 */
export function computeRegistrationMessageHash(
  username: string,
  resolverPublicKey: string,
  l2Address: string,
  resolverKeyNodeXpriv: string,
  baseRecoveryPublicKey?: string,
): Uint8Array {
  const preimage = new TextEncoder().encode(
    `${REGISTRATION_DOMAIN}${username}${resolverPublicKey}${l2Address}${resolverKeyNodeXpriv}${baseRecoveryPublicKey ?? ""}`,
  )
  return sha256(preimage)
}

/**
 * Verify a registration signature against the expected resolver public key.
 *
 * @param signature 65-byte hex string (r || s || v) with optional 0x prefix
 * @param messageHash The sha256 hash of the registration message
 * @param expectedPublicKey The compressed resolver public key to verify against
 * @returns `{ valid: true }` or `{ valid: false, error: string }`
 */
export function verifyRegistrationSignature(
  signature: string,
  messageHash: Uint8Array,
  expectedPublicKey: string,
): ValidationResult {
  const sigHex = signature.startsWith("0x") ? signature.slice(2) : signature
  const sigBytes = hexToBytes(sigHex)

  if (sigBytes.length !== 65) {
    return { valid: false, error: "Invalid signature length: expected 65 bytes (r || s || v)" }
  }

  const r = sigBytes.slice(0, 32)
  const s = sigBytes.slice(32, 64)
  const recovery = sigBytes[64]

  const sig = new secp256k1.Signature(
    BigInt(`0x${bytesToHex(r)}`),
    BigInt(`0x${bytesToHex(s)}`),
  ).addRecoveryBit(recovery)

  // Recover public key from signature (standalone API; sig.recoverPublicKey is deprecated).
  // secp256k1 is typed as CurveFnWithCreate in @noble/curves 1.9.x but has recoverPublicKey at runtime.
  const recoveredPubKeyBytes = (
    secp256k1 as unknown as {
      recoverPublicKey(
        signature: Uint8Array,
        message: Uint8Array,
        opts?: { prehash?: boolean },
      ): Uint8Array
    }
  ).recoverPublicKey(sig.toBytes("recovered"), messageHash, { prehash: false })
  const recoveredPubKey = `0x${bytesToHex(recoveredPubKeyBytes)}`

  if (recoveredPubKey.toLowerCase() !== expectedPublicKey.toLowerCase()) {
    return { valid: false, error: "Signature does not match resolver public key" }
  }

  return { valid: true }
}

/**
 * Build 65-byte registration signature (r || s || recovery) compatible with
 * register route. Works with @noble/curves v1 (sign returns { r, s, recovery })
 * and v2 (sign returns 64-byte Uint8Array).
 */
export function buildRegistrationSignature(
  curve: {
    sign: (
      msg: Uint8Array,
      priv: Uint8Array,
    ) => Uint8Array | { r: bigint; s: bigint; recovery: number }
    Signature: new (r: bigint, s: bigint) => {
      addRecoveryBit: (v: number) => {
        recoverPublicKey: (msg: Uint8Array) => { toHex: (compressed: boolean) => string }
      }
    }
  },
  messageHash: Uint8Array,
  privateKey: Uint8Array,
  expectedPublicKey: `0x${string}`,
): `0x${string}` {
  const raw = curve.sign(messageHash, privateKey)
  let rBytes: string
  let sBytes: string
  let v: number

  if (raw instanceof Uint8Array && raw.length === 64) {
    const r = raw.slice(0, 32)
    const s = raw.slice(32, 64)
    rBytes = bytesToHex(r)
    sBytes = bytesToHex(s)
    const expectedPub = expectedPublicKey.toLowerCase().replace(/^0x/, "")
    v = 0
    for (const recovery of [0, 1]) {
      const sig = new curve.Signature(
        BigInt(`0x${bytesToHex(r)}`),
        BigInt(`0x${bytesToHex(s)}`),
      ).addRecoveryBit(recovery)
      const recovered = sig.recoverPublicKey(messageHash).toHex(true)
      if (recovered === expectedPub) {
        v = recovery
        break
      }
    }
  } else {
    const obj = raw as { r: bigint; s: bigint; recovery: number }
    rBytes = obj.r.toString(16).padStart(64, "0")
    sBytes = obj.s.toString(16).padStart(64, "0")
    v = obj.recovery
  }

  return `0x${rBytes}${sBytes}${v.toString(16).padStart(2, "0")}` as `0x${string}`
}

export function signRegistration(
  username: string,
  resolverPublicKey: string,
  l2Address: string,
  resolverKeyNodeXpriv: string,
  privateKey: Uint8Array,
  baseRecoveryPublicKey?: string,
): `0x${string}` {
  const messageHash = computeRegistrationMessageHash(
    username,
    resolverPublicKey,
    l2Address,
    resolverKeyNodeXpriv,
    baseRecoveryPublicKey,
  )
  return buildRegistrationSignature(secp256k1, messageHash, privateKey, `0x${resolverPublicKey}`)
}
