/**
 * The card keys of a zk.money account, derived from the account secret (MSK). The MSK does not change when the
 * account adds a passkey, so any device of the account derives the same Vault and card key. The derivation must
 * match the Card System's `@zkmoney-card/vault-client` byte for byte: `test/services/card/cardKeys.test.ts` checks
 * shared vectors.
 */
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { GrumpkinScalar, type Point } from "@aztec-labs/foundation/curves/grumpkin"
import { poseidon2Hash } from "@aztec-labs/foundation/crypto/poseidon"
import { Schnorr } from "@aztec-labs/foundation/crypto/schnorr"
import { sha256 } from "@aztec-labs/foundation/crypto/sha256"

const LABELS = {
  vaultSecret: "zkmoney-card/vault-secret",
  vaultSalt: "zkmoney-card/vault-salt",
  ownerSecret: "zkmoney-card/owner-secret",
  cardKey: "zkmoney-card/card-key",
  exitId: "zkmoney-card/exit-id",
} as const

const labelField = (label: string) => Fr.fromBufferReduce(sha256(Buffer.from(label, "utf8")))

function derive(msk: Fr, label: keyof typeof LABELS, index: number): Promise<Fr> {
  return poseidon2Hash([msk, labelField(LABELS[label]), new Fr(index)])
}

export interface CardVaultKeys {
  index: number
  /** The Vault contract's secret key. Only the account holds it; the Card System gets privacy keys only. */
  vaultSecret: Fr
  salt: Fr
  ownerSecret: Fr
  ownerHash: Fr
}

export async function cardVaultKeysOf(msk: Fr, index: number): Promise<CardVaultKeys> {
  const ownerSecret = await derive(msk, "ownerSecret", index)
  return {
    index,
    vaultSecret: await derive(msk, "vaultSecret", index),
    salt: await derive(msk, "vaultSalt", index),
    ownerSecret,
    ownerHash: await poseidon2Hash([ownerSecret]),
  }
}

export interface CardKey {
  privateKey: GrumpkinScalar
  publicKey: Point
  /** poseidon2(x, y): the Card System's user ID, and the Vault config's `card_key_hash`. */
  keyHash: Fr
}

export async function cardKeyOf(msk: Fr): Promise<CardKey> {
  const seed = await derive(msk, "cardKey", 0)
  const privateKey = GrumpkinScalar.fromBufferReduce(seed.toBuffer())
  const publicKey = await new Schnorr().computePublicKey(privateKey)
  return { privateKey, publicKey, keyHash: await poseidon2Hash([publicKey.x, publicKey.y]) }
}

export function exitIdOf(msk: Fr, n: number): Promise<Fr> {
  return derive(msk, "exitId", n)
}

/** The `card_ref` that a Vault's CardNote holds for a provider card ID. */
export function cardRefOf(cardId: string): Fr {
  return Fr.fromBufferReduce(sha256(Buffer.from(`zkmoney-card/card-ref/${cardId}`, "utf8")))
}
