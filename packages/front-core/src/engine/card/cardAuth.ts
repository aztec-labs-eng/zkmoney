/**
 * Card auth: the key that signs each Card API request, and the passkey statement that binds it to
 * the account (design.md 3.3). The wallet derives the key from the account secret and the server
 * salt, so a new device derives the same key and a salt rotation retires it.
 */
import { p256 } from "@noble/curves/p256"
import { mapHashToField } from "@noble/curves/abstract/modular"
import { hkdf } from "@noble/hashes/hkdf"
import { sha256 } from "@noble/hashes/sha2"
import { bytesToHex, hexToBytes } from "@noble/hashes/utils"

const KEY_INFO = new TextEncoder().encode("zkmoney-card-auth/v1")
const BIND_DOMAIN = new TextEncoder().encode("zkmoney-card-bind/v1")
/** Requests older than this fail at the Card API. */
export const AUTH_MAX_AGE_SECONDS = 60

const bytesOf = (hex: string): Uint8Array => hexToBytes(hex.startsWith("0x") ? hex.slice(2) : hex)

/** `HKDF-SHA256(msk, salt, "zkmoney-card-auth/v1")`, reduced to a P-256 private scalar. */
export function deriveCardAuthKey(msk: Uint8Array, serverSalt: Uint8Array): Uint8Array {
  const okm = hkdf(sha256, msk, serverSalt, KEY_INFO, 48)
  return mapHashToField(okm, p256.CURVE.n)
}

/** The auth public key as the Card API takes it: uncompressed, `04 ‖ x ‖ y`, hex. */
export const cardAuthPublicKey = (privateKey: Uint8Array): string =>
  bytesToHex(p256.getPublicKey(privateKey, false))

/** What the passkey signs to bind `authPubKey` to `account`. All inputs are hex, except `salt` and `nonce`. */
export function bindDigest(input: {
  /** The account address, a 32-byte field element in hex. */
  account: string
  /** Uncompressed P-256 key in hex. */
  authPubKey: string
  serverSalt: Uint8Array
  nonce: Uint8Array
}): Uint8Array {
  const account = bytesOf(input.account)
  const key = bytesOf(input.authPubKey)
  const out = new Uint8Array(
    BIND_DOMAIN.length + account.length + key.length + input.serverSalt.length + input.nonce.length,
  )
  let at = 0
  for (const part of [BIND_DOMAIN, account, key, input.serverSalt, input.nonce]) {
    out.set(part, at)
    at += part.length
  }
  return sha256(out)
}

/** What a request's signature covers: `sha256(method \n path \n hex(sha256(body)) \n ts)`. */
export function requestDigest(req: {
  method: string
  path: string
  body: string
  ts: number
}): Uint8Array {
  const bodyHash = bytesToHex(sha256(new TextEncoder().encode(req.body)))
  return sha256(new TextEncoder().encode(`${req.method}\n${req.path}\n${bodyHash}\n${req.ts}`))
}

const toBase64Url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "")

/** The `x-card-auth` header: `<account>.<unix ts>.<base64url r‖s>`, low-s. */
export function cardAuthHeader(
  privateKey: Uint8Array,
  req: { account: string; method: string; path: string; body: string; ts: number },
): string {
  const sig = p256.sign(requestDigest(req), privateKey, { lowS: true })
  return `${req.account}.${req.ts}.${toBase64Url(sig.toCompactRawBytes())}`
}
