/**
 * Card auth (SH-SFR-17): the key that signs each Card System call, and the request signature the
 * server verifies. The wallet derives the key from the account secret, so a fresh device rebuilds it,
 * and binds it to the account with the account's own signing key (`bindMessage`). Byte layouts follow
 * `impl-notes/api.md` of the Card System; the vectors in `test/card/cardAuth.test.ts` pin them.
 */
import { secp256k1 } from "@noble/curves/secp256k1"
import { sha256 } from "@noble/hashes/sha2"
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils"
import { WalletError } from "../engine/errors"

/** The tag of the key derivation. */
export const CARD_AUTH_KEY_LABEL = "zkmoney-card-auth"
/** The tag of the message that binds a card auth key to an account. */
export const CARD_BIND_LABEL = "zkmoney-card-bind"
/** The header that carries a signed request. */
export const CARD_AUTH_HEADER = "x-card-auth"

/** A card auth key: the secret signs requests, the compressed public key is what the server stores. */
export interface CardAuthKey {
  secretKey: Uint8Array
  /** Compressed secp256k1 public key, 33 bytes. */
  publicKey: Uint8Array
}

const concat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

const u32be = (value: number): Uint8Array => {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff_ffff) {
    throw new WalletError("invariant", `card auth: ${value} is not a u32`)
  }
  const out = new Uint8Array(4)
  new DataView(out.buffer).setUint32(0, value)
  return out
}

/** `hex` as bytes, with or without `0x`. */
export function bytesOfHex(hex: string): Uint8Array {
  return hexToBytes(hex.startsWith("0x") ? hex.slice(2) : hex)
}

/** The 32 big-endian bytes of a field-sized secret such as the account's master secret. */
export function secretBytes(secret: { toString(): string }): Uint8Array {
  const text = secret.toString()
  if (!/^0x[0-9a-fA-F]{1,64}$/.test(text)) {
    throw new WalletError("invariant", "card auth: the account secret is not 0x-hex")
  }
  return bytesOfHex(text.slice(2).padStart(64, "0"))
}

/**
 * `card_auth_sk = sha256("zkmoney-card-auth" || msk || server_salt || u32be(salt_epoch)) mod (n - 1) + 1`,
 * a k1 scalar. This is the Card System's own derivation (`card_auth.ts` of its repo).
 */
export function deriveCardAuthKey(
  masterSecret: { toString(): string },
  serverSalt: Uint8Array | string,
  saltEpoch: number,
): CardAuthKey {
  const salt = typeof serverSalt === "string" ? bytesOfHex(serverSalt) : serverSalt
  const digest = sha256(
    concat(utf8ToBytes(CARD_AUTH_KEY_LABEL), secretBytes(masterSecret), salt, u32be(saltEpoch)),
  )
  const scalar = (BigInt(`0x${bytesToHex(digest)}`) % (secp256k1.CURVE.n - 1n)) + 1n
  const secretKey = hexToBytes(scalar.toString(16).padStart(64, "0"))
  return { secretKey, publicKey: secp256k1.getPublicKey(secretKey, true) }
}

/**
 * The 32 bytes the account's signing key signs to bind `cardAuthPub`, as the Card System computes them:
 * `sha256("zkmoney-card-bind" || lowercase(account) || cardAuthPubHex || u32be(salt_epoch) || decimal(expiry_ms))`.
 * The account and the key are hashed as their text, and the expiry as its decimal digits.
 */
export function cardBindMessage(args: {
  account: string
  cardAuthPubHex: string
  saltEpoch: number
  expiryMs: number
}): Uint8Array {
  return sha256(
    concat(
      utf8ToBytes(CARD_BIND_LABEL),
      utf8ToBytes(args.account.toLowerCase()),
      utf8ToBytes(args.cardAuthPubHex),
      u32be(args.saltEpoch),
      utf8ToBytes(String(args.expiryMs)),
    ),
  )
}

/**
 * The field element that an account signs for `message`: the bytes with the top one cleared, so the
 * value is below the field modulus (the Card System's `bindFieldOf`).
 */
export function bindFieldOf(message: Uint8Array): bigint {
  const bytes = new Uint8Array(message)
  bytes[0] = 0
  return BigInt(`0x${bytesToHex(bytes)}`)
}

/** What a signed request commits to: `method\npath\nsha256hex(body)\nunix_ms\nnonce`, hashed. */
export function requestDigest(args: {
  method: string
  path: string
  body: string
  unixMs: number
  nonce: string
}): Uint8Array {
  const bodyHash = bytesToHex(sha256(utf8ToBytes(args.body)))
  return sha256(
    utf8ToBytes(
      `${args.method}\n${args.path}\n${bodyHash}\n${args.unixMs}\n${args.nonce}`,
    ),
  )
}

/**
 * The `x-card-auth` value `account.unix_ms.nonce.sig`. `sig` is the 64-byte `r || s` of a low-s k1
 * signature over the request digest itself (not hashed again). `path` includes the query string.
 */
export function signCardRequest(args: {
  key: CardAuthKey
  account: string
  method: string
  path: string
  body: string
  unixMs: number
  nonce: string
}): string {
  const digest = requestDigest(args)
  const sig = secp256k1.sign(digest, args.key.secretKey, { prehash: false, lowS: true })
  return `${args.account}.${args.unixMs}.${args.nonce}.${bytesToHex(sig.toCompactRawBytes())}`
}

/** What a server does with a signed request, for the tests and the e2e driver. */
export function verifyCardRequest(args: {
  header: string
  publicKey: Uint8Array
  method: string
  path: string
  body: string
}): { account: string; unixMs: number; nonce: string } | null {
  const [account, ms, nonce, sig] = args.header.split(".")
  if (!account || !ms || !nonce || !sig || sig.length !== 128) return null
  const unixMs = Number(ms)
  const digest = requestDigest({ ...args, unixMs, nonce })
  const ok = secp256k1.verify(hexToBytes(sig), digest, args.publicKey, { prehash: false, lowS: true })
  return ok ? { account, unixMs, nonce } : null
}
