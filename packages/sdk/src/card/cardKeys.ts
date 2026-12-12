/**
 * The keys and hashes the Card System derives from the account secret (MSK) and checks on chain. Each
 * domain string, field order and tag matches the Card System's `packages/l2/src/vault.ts` and
 * `encoding.ts`, and the services' `record.ts`. `test/card/cardKeys.test.ts` pins them to vectors
 * that the Card System repo computed.
 */
import { poseidon2Hash } from "@aztec-labs/foundation/crypto/poseidon"
import { Schnorr } from "@aztec-labs/foundation/crypto/schnorr"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { GrumpkinScalar, type Point } from "@aztec-labs/foundation/curves/grumpkin"

/** An ASCII string of at most 31 bytes as one field element: the bytes are the big-endian number. */
export function asciiField(text: string): Fr {
  const bytes = Buffer.from(text, "ascii")
  if (bytes.length > 31) throw new Error("Domain string over 31 bytes")
  return new Fr(BigInt(`0x${bytes.toString("hex") || "0"}`))
}

const VAULT_KEY = asciiField("zkm-vault-key")
const VAULT_SALT = asciiField("zkm-vault-salt")
const RECOVERY = asciiField("zkm-recovery")
const SESSION = asciiField("zkm-session")
/** The domain of the session challenge message: `services/src/record.ts` `SESSION_DOMAIN`. */
const CARD_REQUEST = asciiField("zkm-card-request")
const SESSION_DOMAIN = asciiField("zkmoney-card.session.v1")

/**
 * The provider tag of Rain in the card commitment. The services' Signer signs commitments under tag
 * 1 (`PROVIDER_TAGS.rain`), so a Vault must hold the commitment under tag 1. The Card System's
 * `l2/encoding.ts` uses the ASCII text "rain" instead: that is a mismatch to settle on its side.
 */
export const RAIN_PROVIDER_TAG = new Fr(1n)
/** The tag `l2/encoding.ts` `cardCommitment("rain", …)` uses. Kept for the vector test only. */
export const RAIN_L2_ENCODING_TAG = asciiField("rain")

/** The secret key and the address salt of Vault `index` of an account. */
export async function vaultSecrets(
  msk: Fr,
  index: number,
): Promise<{ secretKey: Fr; salt: Fr }> {
  const secretKey = await poseidon2Hash([VAULT_KEY, msk, new Fr(index)])
  const salt = await poseidon2Hash([VAULT_SALT, msk, new Fr(index)])
  return { secretKey, salt }
}

/** The recovery key of an account's Vaults: it can change a Vault's controller after the delay. */
export async function recoveryKey(msk: Fr): Promise<GrumpkinScalar> {
  const seed = await poseidon2Hash([RECOVERY, msk])
  return GrumpkinScalar.fromBuffer(seed.toBuffer())
}

/** The Card System session key. It stays the same across passkey changes, as the MSK does. */
export async function sessionKey(msk: Fr): Promise<GrumpkinScalar> {
  const seed = await poseidon2Hash([SESSION, msk])
  return GrumpkinScalar.fromBuffer(seed.toBuffer())
}

const schnorr = new Schnorr()

export function publicKeyOf(key: GrumpkinScalar): Promise<Point> {
  return schnorr.computePublicKey(key)
}

/** A text value as one field: the hash of its byte length and its 31-byte chunks. */
export async function hashText(text: string): Promise<Fr> {
  const bytes = Buffer.from(text, "utf8")
  const fields: Fr[] = [new Fr(BigInt(bytes.length))]
  for (let i = 0; i < bytes.length; i += 31) {
    fields.push(new Fr(BigInt(`0x${bytes.subarray(i, i + 31).toString("hex")}`)))
  }
  return poseidon2Hash(fields)
}

/** A card on a Vault: `poseidon2(providerTag, hashText(cardId), vaultSalt)`. */
export async function cardCommitment(
  cardId: string,
  salt: Fr,
  providerTag: Fr = RAIN_PROVIDER_TAG,
): Promise<Fr> {
  return poseidon2Hash([providerTag, await hashText(cardId), salt])
}

/**
 * The id of a card issue request: a function of the MSK, the Vault and the card's generation, so a
 * retry after a reload, or on a new device, finds the card it made and never makes a second.
 * It is 64 hex characters, which the Card API accepts.
 */
export async function cardRequestId(msk: Fr, index: number, generation: number): Promise<string> {
  const hash = await poseidon2Hash([CARD_REQUEST, msk, new Fr(index), new Fr(generation)])
  return hash.toString().slice(2)
}

/** The message a session challenge signature covers: `poseidon2(SESSION_DOMAIN, nonce)`. */
export function sessionMessage(nonce: bigint): Promise<Fr> {
  return poseidon2Hash([SESSION_DOMAIN, new Fr(nonce)])
}

export type SchnorrSignature = { s: string; e: string }

/** Signs the session challenge `nonce` with the session key, in the encoding the Card API checks. */
export async function signSessionChallenge(
  key: GrumpkinScalar,
  nonce: string,
): Promise<SchnorrSignature> {
  const signature = await schnorr.constructSignature(await sessionMessage(BigInt(nonce)), key)
  return { s: signature.s.toString("hex"), e: signature.e.toString("hex") }
}

/** A field as the `0x` hex the Card API takes. */
export const hex = (value: Fr): string => value.toString()
