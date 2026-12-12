/**
 * Keys and signed messages of the Card System (design §2.1). Every hash is `poseidon2([DOMAIN, ...fields])`.
 * Every signature is secp256k1 ECDSA (low-s) over the 32 big-endian bytes of that hash, in the limbs Noir takes.
 * The same functions run in the Card System services, and `card-vectors.json` pins the values.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { poseidon2Hash } from "@aztec-labs/foundation/crypto/poseidon"
import { secp256k1 } from "@noble/curves/secp256k1"
import { sha256 } from "@noble/hashes/sha256"
import { bytesToHex, hexToBytes } from "@noble/hashes/utils"

/** The ASCII text of a domain as one Field, as the Noir constants write it. */
export function domainField(text: string): Fr {
  return new Fr(BigInt(`0x${bytesToHex(new TextEncoder().encode(text))}`))
}

/** The domains the Vault contract and the services share. The text of each is the name in quotes. */
export const CARD_DOMAINS = {
  record: domainField("zkm-record-v1"),
  withdraw: domainField("zkm-withdraw-v1"),
  cardAdd: domainField("zkm-card-add-v1"),
  cardEnd: domainField("zkm-card-end-v1"),
  recovery: domainField("zkm-recovery-v1"),
  key: domainField("zkm-key-v1"),
  card: domainField("zkm-card"),
  txn: domainField("zkm-txn"),
  /** Wallet-only derivations (design §2.1). */
  vaultSecretKey: domainField("zkm-vault-sk-v1"),
  vaultSalt: domainField("zkm-vault-salt-v1"),
  vaultNullifierSalt: domainField("zkm-vault-nsalt-v1"),
  claim: domainField("zkm-claim"),
} as const

/** Token base units of one US cent: the Oxide token has 18 decimals. */
export const UNITS_PER_CENT = 10n ** 16n
/** The provider code of Rain in `card_hash` and `txn_hash`. */
export const PROVIDER_CODE_RAIN = 1n

const K1_N = secp256k1.CURVE.n
const MASK_128 = (1n << 128n) - 1n

/** A secp256k1 public key as Noir takes it: each coordinate as `[hi, lo]` u128 limbs. */
export interface K1PublicKey {
  x: [bigint, bigint]
  y: [bigint, bigint]
}

/** A signature as Noir's `Signature` struct. */
export interface K1Signature {
  r_hi: bigint
  r_lo: bigint
  s_hi: bigint
  s_lo: bigint
}

const split = (v: bigint): [bigint, bigint] => [v >> 128n, v & MASK_128]
const join = (hi: bigint, lo: bigint): bigint => (hi << 128n) | lo
const be32 = (v: bigint): Uint8Array => hexToBytes(v.toString(16).padStart(64, "0"))

/** The Vault's secret key: `poseidon2([DOMAIN_VAULT_SK, msk, index])`. */
export function deriveVaultSecretKey(msk: Fr, index: number): Promise<Fr> {
  return poseidon2Hash([CARD_DOMAINS.vaultSecretKey, msk, new Fr(index)])
}

/** The Vault's deployment salt. The deployer is zero, so the address is a function of the MSK and the index. */
export function deriveVaultSalt(msk: Fr, index: number): Promise<Fr> {
  return poseidon2Hash([CARD_DOMAINS.vaultSalt, msk, new Fr(index)])
}

/** The Vault's secret `salt` constructor argument: the salt of its own nullifiers. */
export function deriveVaultNullifierSalt(msk: Fr, index: number): Promise<Fr> {
  return poseidon2Hash([CARD_DOMAINS.vaultNullifierSalt, msk, new Fr(index)])
}

/** The recovery secret key: `poseidon2([DOMAIN_RECOVERY, msk])` mod the curve order, never zero. */
export async function deriveRecoverySecretKey(msk: Fr): Promise<bigint> {
  const scalar = (await poseidon2Hash([CARD_DOMAINS.recovery, msk])).toBigInt() % K1_N
  return scalar === 0n ? 1n : scalar
}

export function k1PublicKey(secret: bigint): K1PublicKey {
  const point = secp256k1.ProjectivePoint.BASE.multiply(secret).toAffine()
  return { x: split(point.x), y: split(point.y) }
}

/** `poseidon2([DOMAIN_KEY, x_hi, x_lo, y_hi, y_lo])`: how the Vault names a key. */
export function k1KeyHash(key: K1PublicKey): Promise<Fr> {
  return poseidon2Hash([
    CARD_DOMAINS.key,
    new Fr(key.x[0]),
    new Fr(key.x[1]),
    new Fr(key.y[0]),
    new Fr(key.y[1]),
  ])
}

/** The uncompressed public key as 0x-hex of the 64 bytes `x || y`. */
export function k1PublicKeyHex(key: K1PublicKey): string {
  const half = (v: bigint) => v.toString(16).padStart(32, "0")
  return `0x${half(key.x[0])}${half(key.x[1])}${half(key.y[0])}${half(key.y[1])}`
}

/** Signs the 32 big-endian bytes of `message`. The signature is deterministic (RFC 6979) and low-s. */
export function signK1(secret: bigint, message: Fr): K1Signature {
  const sig = secp256k1.sign(be32(message.toBigInt()), be32(secret), { lowS: true, prehash: false })
  const [r_hi, r_lo] = split(sig.r)
  const [s_hi, s_lo] = split(sig.s)
  return { r_hi, r_lo, s_hi, s_lo }
}

/** Verifies a signature of `message`: for tests, and for a co-signature checked before a send. */
export function verifyK1(key: K1PublicKey, signature: K1Signature, message: Fr): boolean {
  const sig = new secp256k1.Signature(
    join(signature.r_hi, signature.r_lo),
    join(signature.s_hi, signature.s_lo),
  )
  const point = secp256k1.ProjectivePoint.fromAffine({
    x: join(key.x[0], key.x[1]),
    y: join(key.y[0], key.y[1]),
  })
  return secp256k1.verify(
    sig.toCompactRawBytes(),
    be32(message.toBigInt()),
    point.toRawBytes(false),
    {
      prehash: false,
    },
  )
}

/** A provider ID as a Field: SHA-256 of its UTF-8 bytes with the top byte cleared. */
export function providerIdField(id: string): Fr {
  const cleared = new Uint8Array(sha256(new TextEncoder().encode(id)))
  cleared[0] = 0
  return new Fr(BigInt(`0x${bytesToHex(cleared)}`))
}

export function cardHash(providerCode: bigint, providerCardId: string): Promise<Fr> {
  return poseidon2Hash([CARD_DOMAINS.card, new Fr(providerCode), providerIdField(providerCardId)])
}

export function txnHash(providerCode: bigint, providerTxnId: string): Promise<Fr> {
  return poseidon2Hash([CARD_DOMAINS.txn, new Fr(providerCode), providerIdField(providerTxnId)])
}

/** The message the Signer signs for one provider transaction. The wallet never signs it. */
export function recordMessage(r: {
  cardHash: Fr
  txnHash: Fr
  seq: bigint
  authTime: bigint
  debitTotal: bigint
  creditTotal: bigint
}): Promise<Fr> {
  return poseidon2Hash([
    CARD_DOMAINS.record,
    r.cardHash,
    r.txnHash,
    new Fr(r.seq),
    new Fr(r.authTime),
    new Fr(r.debitTotal),
    new Fr(r.creditTotal),
  ])
}

/** The message the Co-signer signs for a fast withdrawal. */
export function withdrawMessage(m: {
  vault: Fr
  controller: Fr
  amount: bigint
  nonce: Fr
  expiry: bigint
}): Promise<Fr> {
  return poseidon2Hash([
    CARD_DOMAINS.withdraw,
    m.vault,
    m.controller,
    new Fr(m.amount),
    m.nonce,
    new Fr(m.expiry),
  ])
}

/** The message the Co-signer signs to add (`add`) or end (`end`) a card. */
export function cardMessage(
  kind: "add" | "end",
  m: { vault: Fr; cardHash: Fr; at: bigint; expiry: bigint },
): Promise<Fr> {
  return poseidon2Hash([
    kind === "add" ? CARD_DOMAINS.cardAdd : CARD_DOMAINS.cardEnd,
    m.vault,
    m.cardHash,
    new Fr(m.at),
    new Fr(m.expiry),
  ])
}

/** The message the recovery key signs to change the controller (`set_controller` with `by_recovery`). */
export function recoveryMessage(m: { vault: Fr; newController: Fr; expiry: bigint }): Promise<Fr> {
  return poseidon2Hash([CARD_DOMAINS.recovery, m.vault, m.newController, new Fr(m.expiry)])
}

/** The message the recovery key signs for `claim`: the first controller of a Vault. */
export function claimMessage(m: { vault: Fr; controller: Fr; expiry: bigint }): Promise<Fr> {
  return poseidon2Hash([CARD_DOMAINS.claim, m.vault, m.controller, new Fr(m.expiry)])
}

/** JSON with sorted keys: the wallet and the Card API hash the same text. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
      .join(",")}}`
  }
  return JSON.stringify(value)
}

/** Message kinds inside `DOMAIN_RECOVERY`, as `@card/card-api` fixes them: 0 a session, 1 an application. */
const KIND_SESSION = 0n
const KIND_APPLICATION = 1n

/**
 * The message the recovery key signs to open a Card API session. It covers the challenge and, with a Vault
 * registration, the registration text, so a changed address, controller or key blob fails the signature.
 */
export function sessionMessage(challenge: string, vault?: Record<string, unknown>): Promise<Fr> {
  const text = vault ? `${challenge}|${canonicalJson(vault)}` : challenge
  return poseidon2Hash([CARD_DOMAINS.recovery, new Fr(KIND_SESSION), providerIdField(text)])
}

/** The hash of an application body: SHA-256 of its canonical JSON, top byte cleared. */
export function applicationHash(application: Record<string, unknown>): Fr {
  return providerIdField(canonicalJson(application))
}

/** The message the recovery key signs over an application hash. */
export function applicationMessage(hash: Fr): Promise<Fr> {
  return poseidon2Hash([CARD_DOMAINS.recovery, new Fr(KIND_APPLICATION), hash])
}

/** A public key as the Card API sends it: 65 bytes, uncompressed, hex. */
export function k1PublicKeyUncompressedHex(key: K1PublicKey): string {
  return `04${k1PublicKeyHex(key).slice(2)}`
}

/** A signature as the Card API takes it: `r || s`, 64 bytes, hex. */
export function k1SignatureCompactHex(s: K1Signature): string {
  const half = (hi: bigint, lo: bigint) => join(hi, lo).toString(16).padStart(64, "0")
  return `${half(s.r_hi, s.r_lo)}${half(s.s_hi, s.s_lo)}`
}
