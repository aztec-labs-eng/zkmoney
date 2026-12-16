/**
 * The card record and the co-signature, as bytes. The Vault contract and the Card System read the
 * same bytes, so each layout here is fixed (design.md 2.1, interfaces.md 2). The wallet signs
 * neither: it passes a signed record to the Vault, and checks that a co-signature names what it
 * asked for.
 */
import { sha256 } from "@noble/hashes/sha2"
import { bytesToHex } from "@noble/hashes/utils"
import { WalletError } from "../errors"

/** A card transaction's signed statement. Amounts are token base units. */
export interface CardRecord {
  version: 1
  /** `providerHash` of the card. */
  card: bigint
  /** `providerHash` of the transaction. */
  txn: bigint
  authTime: bigint
  /** The absolute total the transaction debited. */
  debited: bigint
  /** The absolute total the transaction credited. */
  credited: bigint
  revision: bigint
}

/** A record, its P-256 signature (r ‖ s, low-s) and the registry slot of the key that signed it. */
export interface SignedRecord {
  record: CardRecord
  sig: Uint8Array
  keySlot: number
}

export const RECORD_MESSAGE_BYTES = 113
const COSIGN_DOMAIN = new TextEncoder().encode("zkmoney-cosign/v1")

const U64_MAX = (1n << 64n) - 1n
const U128_MAX = (1n << 128n) - 1n
const FIELD_248_MAX = (1n << 248n) - 1n

/** What a co-signature authorizes. */
export type CosignAction = "withdraw" | "addCard" | "recover"
const ACTION_CODE: Record<CosignAction, number> = { withdraw: 1, addCard: 2, recover: 4 }

/**
 * The fields the co-signer signs over. For `addCard`, `arg` is the card hash and `arg2` the hash of
 * the card it replaces, or 0n. For `recover`, `arg` is the new cardholder address.
 */
export interface CosignInput {
  /** The Vault's address, a 32-byte field element. */
  vault: bigint
  action: CosignAction
  arg: bigint
  arg2: bigint
  amount: bigint
  nonce: bigint
  expiry: bigint
}

function put(out: Uint8Array, at: number, value: bigint, width: number, max: bigint): number {
  if (value < 0n || value > max) throw new WalletError("invariant", `card field out of range`)
  let v = value
  for (let i = width - 1; i >= 0; i--) {
    out[at + i] = Number(v & 0xffn)
    v >>= 8n
  }
  return at + width
}

/** The record's 113 signed bytes. */
export function encodeCardRecord(r: CardRecord): Uint8Array {
  const out = new Uint8Array(RECORD_MESSAGE_BYTES)
  let at = put(out, 0, r.card, 32, FIELD_248_MAX)
  at = put(out, at, r.txn, 32, FIELD_248_MAX)
  at = put(out, at, r.authTime, 8, U64_MAX)
  at = put(out, at, r.debited, 16, U128_MAX)
  at = put(out, at, r.credited, 16, U128_MAX)
  at = put(out, at, r.revision, 8, U64_MAX)
  out[at] = r.version
  return out
}

/** What the provider key signs: `sha256` of the record's bytes. */
export const recordDigest = (r: CardRecord): Uint8Array => sha256(encodeCardRecord(r))

/** What the co-signer key signs. */
export function cosignDigest(c: CosignInput): Uint8Array {
  const out = new Uint8Array(COSIGN_DOMAIN.length + 32 + 1 + 32 + 32 + 16 + 32 + 8)
  out.set(COSIGN_DOMAIN, 0)
  let at = COSIGN_DOMAIN.length
  at = put(out, at, c.vault, 32, (1n << 256n) - 1n)
  out[at++] = ACTION_CODE[c.action]
  at = put(out, at, c.arg, 32, (1n << 256n) - 1n)
  at = put(out, at, c.arg2, 32, (1n << 256n) - 1n)
  at = put(out, at, c.amount, 16, U128_MAX)
  at = put(out, at, c.nonce, 32, (1n << 256n) - 1n)
  put(out, at, c.expiry, 8, U64_MAX)
  return sha256(out)
}

/**
 * The low 248 bits of `sha256("<provider>:<id>")`: the first hash byte is dropped. It names a card
 * or a transaction on chain without the provider's own id.
 */
export function providerHash(provider: string, id: string): bigint {
  const digest = sha256(new TextEncoder().encode(`${provider}:${id}`))
  return BigInt(`0x${bytesToHex(digest.subarray(1))}`)
}

/** A hex string (with or without `0x`) as a bigint. */
export const hexToBigint = (hex: string): bigint => BigInt(hex.startsWith("0x") ? hex : `0x${hex}`)
