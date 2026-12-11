/**
 * Card key derivation and the card auth binding (zk.money Card System, system design 5.1 and 9.1 step 8).
 *
 * - The card auth key is an Ed25519 key whose seed is `sha256(MSK || "zkmoney-card-auth-v1")`. Every device of the
 *   user derives it from the account secret. It opens card sessions only; it signs no Aztec transaction.
 * - The binding digest is what a passkey of the account signs to approve the card auth key:
 *   `sha256("zkmoney-card-auth-v1" || card auth public key (32 bytes) || OxideAccount (20 bytes))`.
 * - The Vault secret and salt come from the MSK and a Vault index through a one-way, domain-separated KDF, so a new
 *   device finds the user's Vaults from the account alone.
 *
 * The card services hold the same vectors (zkmoney-card `packages/core/test/binding.test.ts`).
 */

import { ed25519 } from "@noble/curves/ed25519"
import { sha256 } from "@noble/hashes/sha2"
import { bytesToHex, hexToBytes } from "@noble/hashes/utils"

export const CARD_AUTH_LABEL = "zkmoney-card-auth-v1"
export const CARD_SESSION_LABEL = "zkmoney-card-session-v1"
export const VAULT_SECRET_LABEL = "zkmoney-card-vault-v1"
export const VAULT_SALT_LABEL = "zkmoney-card-vault-salt-v1"

/** The BN254 scalar field modulus: Vault secrets and salts are field elements. */
const FIELD_MODULUS = 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001n

const utf8 = (s: string) => new TextEncoder().encode(s)
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let i = 0
  for (const p of parts) {
    out.set(p, i)
    i += p.length
  }
  return out
}
const unhex = (h: string) => hexToBytes(h.replace(/^0x/, ""))

/** The 32-byte big-endian form of an account secret. */
function secretBytes(msk: bigint): Uint8Array {
  return unhex(msk.toString(16).padStart(64, "0"))
}

export function cardAuthSeed(msk: bigint): Uint8Array {
  return sha256(concat(secretBytes(msk), utf8(CARD_AUTH_LABEL)))
}

/** The card auth key pair. The public key is 32 raw bytes (hex). */
export function cardAuthKey(msk: bigint): { seed: Uint8Array; publicKey: string } {
  const seed = cardAuthSeed(msk)
  return { seed, publicKey: bytesToHex(ed25519.getPublicKey(seed)) }
}

export function cardBindingDigest(cardAuthPublicKey: string, oxideAccount: string): Uint8Array {
  const pub = unhex(cardAuthPublicKey)
  const account = unhex(oxideAccount)
  if (pub.length !== 32) throw new Error("card auth public key must be 32 bytes")
  if (account.length !== 20) throw new Error("OxideAccount must be 20 bytes")
  return sha256(concat(utf8(CARD_AUTH_LABEL), pub, account))
}

/** Signs a User Gateway challenge with the card auth key. */
export function signCardChallenge(seed: Uint8Array, challenge: string): string {
  return bytesToHex(ed25519.sign(utf8(`${CARD_SESSION_LABEL}|${challenge}`), seed))
}

function fieldOf(label: string, msk: bigint, index: number): bigint {
  const idx = new Uint8Array(4)
  new DataView(idx.buffer).setUint32(0, index)
  const digest = sha256(concat(secretBytes(msk), utf8(label), idx))
  return BigInt(`0x${bytesToHex(digest)}`) % FIELD_MODULUS
}

/** The secret key and salt of the Vault at `index` (0, 1, 2, ...). */
export function deriveVaultSecret(msk: bigint, index: number): { secretKey: bigint; salt: bigint } {
  if (!Number.isInteger(index) || index < 0) throw new Error("Vault index must be a natural number")
  return { secretKey: fieldOf(VAULT_SECRET_LABEL, msk, index), salt: fieldOf(VAULT_SALT_LABEL, msk, index) }
}
