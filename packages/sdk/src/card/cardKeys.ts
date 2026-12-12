/**
 * The keys of a card Vault, all derived from the account secret (MSK) and a Vault index, so a new
 * device finds every Vault from the MSK alone. This file imports only `@aztec-labs/*` and `@noble/*`.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { poseidon2Hash, poseidon2HashWithSeparator } from "@aztec-labs/foundation/crypto/poseidon"
import { secp256k1 } from "@noble/curves/secp256k1"
import { bytesToHex } from "@noble/hashes/utils"
import { authKeyHash } from "./cardAuth.js"

const ascii = (s: string) => [...s].reduce((n, c) => n * 256 + c.charCodeAt(0), 0)

/**
 * Frozen 4-byte ASCII domain separators. Each hashes `[msk, index]`. Changing one orphans every
 * Vault made under it, so a new Vault version adds a new index range and keeps these.
 */
export const CARD_KEY_SEPARATORS = {
  /** The Vault's secret key: the root of its privacy keys. */
  vaultSecret: ascii("CVSK"),
  /** The Vault's deployment salt. */
  vaultSalt: ascii("CVSL"),
  /** The secret that `recover_owner` takes. The Vault stores only its Poseidon2 hash. */
  recoverySecret: ascii("CVRS"),
  /** The secp256k1 key that signs Card System requests. */
  authKey: ascii("CVAK"),
  /** The salt of every card hash of the Vault. */
  cardHashSalt: ascii("CVHS"),
} as const

/** How many Vault indexes a device checks when it looks for the account's Vaults. */
export const MAX_VAULT_INDEXES = 8

export interface CardKeys {
  index: number
  vaultSecretKey: Fr
  vaultSalt: Fr
  recoverySecret: Fr
  /** `poseidon2([recoverySecret])`: the Vault constructor's `recovery_hash`. */
  recoveryHash: Fr
  /** The secp256k1 private key, 32 bytes. */
  authKey: Uint8Array
  /** Uncompressed secp256k1 public key, hex without `0x`. */
  authPublicKey: string
  /** The Card System account ID, and the Vault constructor's `auth_key_hash`, as a field. */
  authKeyHash: Fr
  cardHashSalt: Fr
}

function slot(msk: Fr, index: number): Fr[] {
  if (!Number.isInteger(index) || index < 0 || index >= MAX_VAULT_INDEXES)
    throw new Error(`card Vault index must be 0..${MAX_VAULT_INDEXES - 1}, got ${index}`)
  return [msk, new Fr(index)]
}

export async function deriveCardKeys(msk: Fr, index: number): Promise<CardKeys> {
  const fields = slot(msk, index)
  const at = (separator: number) => poseidon2HashWithSeparator(fields, separator)
  const [vaultSecretKey, vaultSalt, recoverySecret, authSeed, cardHashSalt] = await Promise.all([
    at(CARD_KEY_SEPARATORS.vaultSecret),
    at(CARD_KEY_SEPARATORS.vaultSalt),
    at(CARD_KEY_SEPARATORS.recoverySecret),
    at(CARD_KEY_SEPARATORS.authKey),
    at(CARD_KEY_SEPARATORS.cardHashSalt),
  ])
  // A field is below 2^254, so its 32 bytes are a valid secp256k1 scalar unless it is zero.
  const authKey = authSeed.toBuffer()
  if (authKey.every((b) => b === 0)) throw new Error("card auth key derived to zero")
  const authPublicKey = bytesToHex(secp256k1.getPublicKey(authKey, false))
  return {
    index,
    vaultSecretKey,
    vaultSalt,
    recoverySecret,
    recoveryHash: await poseidon2Hash([recoverySecret]),
    authKey: new Uint8Array(authKey),
    authPublicKey,
    authKeyHash: new Fr(BigInt(authKeyHash(authPublicKey))),
    cardHashSalt,
  }
}
