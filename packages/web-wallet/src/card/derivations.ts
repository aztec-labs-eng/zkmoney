/**
 * Card Vault derivations. Each value is one hash of the account secret (MSK) with its own label and
 * the Vault index, so the Card System, which holds the Vault secret, cannot derive the others.
 *
 * - Vault secret key, Vault deploy salt: `poseidon2([label, msk, index])` as fields.
 * - Controller salt, card salt, recovery secret: the same, each with its own label.
 * - Card auth key: a secp256k1 private key, `sha256(label || msk || index) mod (n - 1) + 1`. A
 *   secp256k1 coordinate is wider than a BN254 field, so each of x and y splits into a high and a low
 *   128-bit limb. The Vault stores `auth_key_hash = poseidon2([x_hi, x_lo, y_hi, y_lo])`, and the Card
 *   API checks the same hash at registration.
 *
 * The label is `idField("zkmoney-card-<name>-v1")`: the first 31 bytes of its sha256 as a field.
 * Only the Vault secret and salt are shared with the Card System.
 */
import { WalletError } from "@obsidion/core/errors"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { poseidon2Hash } from "@aztec-labs/foundation/crypto/poseidon"
import { secp256k1 } from "@noble/curves/secp256k1"
import { sha256 } from "@noble/hashes/sha2"
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils"

export const DERIVATION_NAMES = [
  "vault-secret",
  "vault-salt",
  "controller-salt",
  "card-salt",
  "recovery-secret",
] as const
export type DerivationName = (typeof DERIVATION_NAMES)[number]

const labelText = (name: string) => `zkmoney-card-${name}-v1`

const bytesToBigint = (bytes: Uint8Array): bigint => BigInt("0x" + bytesToHex(bytes))

/** The first 31 bytes of `sha256(utf8(text))` as a big-endian field. Shared with the Card System. */
export const idField = (text: string): Fr =>
  new Fr(bytesToBigint(sha256(utf8ToBytes(text)).slice(0, 31)))

const indexBytes = (index: number): Uint8Array => {
  if (!Number.isInteger(index) || index < 0 || index > 0xffffffff) {
    throw new WalletError("card.notReady", "Vault index must be a 32-bit unsigned integer")
  }
  const out = new Uint8Array(4)
  new DataView(out.buffer).setUint32(0, index)
  return out
}

export interface CardAuthKey {
  /** 32-byte private key, hex. Never leaves the browser. */
  privateKey: string
  /** 33-byte compressed public key, hex. The `X-Card-Auth` header carries it. */
  publicKey: string
  /** `[x_hi, x_lo, y_hi, y_lo]`, 128-bit limbs. */
  limbs: [Fr, Fr, Fr, Fr]
  /** `poseidon2(limbs)`: the Vault stores it as `auth_key_hash`. */
  hash: Fr
}

export interface VaultSecrets {
  index: number
  /** The Vault's secret key: given to the Card System at registration. */
  vaultSecret: Fr
  /** The Vault's deploy salt: with the constructor arguments it fixes the Vault address. */
  vaultSalt: Fr
  controllerSalt: Fr
  cardSalt: Fr
  /** The Vault stores `poseidon2([recoverySecret])` as `recovery_hash`. */
  recoverySecret: Fr
  recoveryHash: Fr
  authKey: CardAuthKey
}

const field = (name: DerivationName, msk: Fr, index: number): Promise<Fr> =>
  poseidon2Hash([idField(labelText(name)), msk, new Fr(BigInt(index))])

function authPrivateKey(msk: Fr, index: number): Uint8Array {
  const input = new Uint8Array([
    ...utf8ToBytes(labelText("auth-key")),
    ...msk.toBuffer(),
    ...indexBytes(index),
  ])
  const n = secp256k1.CURVE.n
  const scalar = (bytesToBigint(sha256(input)) % (n - 1n)) + 1n
  return hexToBytes32(scalar)
}

const hexToBytes32 = (value: bigint): Uint8Array =>
  Uint8Array.from(Buffer.from(value.toString(16).padStart(64, "0"), "hex"))

/** The auth key record of a raw secp256k1 private key (64 hex characters). */
export async function authKeyFromPrivate(privateKeyHex: string): Promise<CardAuthKey> {
  const priv = Uint8Array.from(Buffer.from(privateKeyHex.replace(/^0x/, ""), "hex"))
  const point = secp256k1.ProjectivePoint.fromPrivateKey(priv).toAffine()
  const mask = (1n << 128n) - 1n
  const limbs: [Fr, Fr, Fr, Fr] = [
    new Fr(point.x >> 128n),
    new Fr(point.x & mask),
    new Fr(point.y >> 128n),
    new Fr(point.y & mask),
  ]
  return {
    privateKey: bytesToHex(priv),
    // The Card API takes x || y: 64 bytes, no 04 prefix (Card API spec, "Auth").
    publicKey: bytesToHex(secp256k1.getPublicKey(priv, false)).slice(2),
    limbs,
    hash: await poseidon2Hash(limbs),
  }
}

export const deriveAuthKey = (msk: Fr, index: number): Promise<CardAuthKey> =>
  authKeyFromPrivate(bytesToHex(authPrivateKey(msk, index)))

/** Everything the wallet derives for Vault `index` of the account secret `msk`. */
export async function deriveVaultSecrets(msk: Fr, index: number): Promise<VaultSecrets> {
  indexBytes(index)
  const [vaultSecret, vaultSalt, controllerSalt, cardSalt, recoverySecret, authKey] =
    await Promise.all([
      field("vault-secret", msk, index),
      field("vault-salt", msk, index),
      field("controller-salt", msk, index),
      field("card-salt", msk, index),
      field("recovery-secret", msk, index),
      deriveAuthKey(msk, index),
    ])
  return {
    index,
    vaultSecret,
    vaultSalt,
    controllerSalt,
    cardSalt,
    recoverySecret,
    recoveryHash: await poseidon2Hash([recoverySecret]),
    authKey,
  }
}
