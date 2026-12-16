// Card auth (design 6.8, api.md): the card auth key, the bind challenge and the request signature.
import { sha256 } from "@noble/hashes/sha256"
import {
  be,
  bytesToBig,
  concat,
  fromHex,
  keyToHex,
  P256_ORDER,
  P256Signer,
  toBase64Url,
  toHex,
  type P256PublicKey,
} from "./p256.js"

const utf8 = (text: string) => new TextEncoder().encode(text)

export const DOMAIN_CARD_AUTH = "zkmoney-card-auth"
export const DOMAIN_CARD_BIND = "zkmoney-card-bind"

/** The server's text value as bytes: hex when it is hex, else its UTF-8 bytes. */
export function textBytes(value: string): Uint8Array {
  return /^(0x)?([0-9a-f]{2})+$/i.test(value) ? fromHex(value) : utf8(value)
}

/**
 * The card auth key: `int(sha256("zkmoney-card-auth" || account_secret_32be || server_salt_bytes)) mod (n - 1) + 1`.
 * `accountSecret` is the account secret as a 32-byte big-endian value.
 */
export function deriveCardAuthKey(accountSecret: Uint8Array, serverSalt: string): P256Signer {
  if (accountSecret.length !== 32) throw new Error("The account secret has 32 bytes")
  const digest = sha256(concat(utf8(DOMAIN_CARD_AUTH), accountSecret, textBytes(serverSalt)))
  return new P256Signer((bytesToBig(digest) % (P256_ORDER - 1n)) + 1n)
}

/**
 * The WebAuthn challenge of the bind: `sha256("zkmoney-card-bind" || account || pub.x || pub.y || nonce)`.
 * `account` is the L2 address as 32 bytes, `x` and `y` are 32 bytes each, and `nonce` is the server's hex nonce as bytes.
 */
export function bindChallenge(account: bigint, pub: P256PublicKey, nonce: string): Uint8Array {
  return sha256(concat(utf8(DOMAIN_CARD_BIND), be(account, 32), pub.x, pub.y, fromHex(nonce)))
}

/**
 * `sha256(method || "\n" || path || "\n" || hex(sha256(body)) || "\n" || time)`. With a `nonce` (a fresh random hex
 * string per request), the signed text ends with `"\n" || nonce`, and the request carries it as `x-card-nonce`.
 */
export function requestDigest(
  method: string,
  path: string,
  body: string,
  time: number,
  nonce?: string,
): Uint8Array {
  const bodyHash = toHex(sha256(utf8(body)))
  return sha256(utf8(`${method}\n${path}\n${bodyHash}\n${time}${nonce ? `\n${nonce}` : ""}`))
}

export type SignedHeaders = {
  "x-card-account": string
  "x-card-time": string
  "x-card-sig": string
  "x-card-nonce"?: string
}

export function signRequest(
  key: P256Signer,
  account: string,
  method: string,
  path: string,
  body: string,
  time: number,
  nonce?: string,
): SignedHeaders {
  return {
    "x-card-account": account,
    "x-card-time": String(time),
    "x-card-sig": toBase64Url(key.signDigest(requestDigest(method, path, body, time, nonce))),
    ...(nonce ? { "x-card-nonce": nonce } : {}),
  }
}

/** What the passkey signer returns for a challenge. */
export type PasskeyAssertion = {
  signature: Uint8Array
  authenticatorData: Uint8Array
  clientDataJSON: Uint8Array
}

export type PasskeySigner = {
  /** The public key `x || y` of the passkey. */
  publicKey: P256PublicKey
  /** Every passkey of the account's set. */
  passkeySet: P256PublicKey[]
  /** Signs a 32-byte WebAuthn challenge with the real passkey. */
  signChallenge(challenge: Uint8Array): Promise<PasskeyAssertion>
}

export type AccountInstance = { [k: string]: unknown; address: string }

export type BindBody = {
  account: string
  cardAuthPub: { x: string; y: string }
  nonce: string
  instance: AccountInstance
  passkeySet: { x: string; y: string }[]
  passkey: { x: string; y: string }
  webauthn: { authenticatorData: string; clientDataJSON: string; signature: string }
}

/** Builds the body of `POST /auth/bind`: the card auth key bound to the account by a passkey assertion. */
export async function buildBindBody(args: {
  account: string
  nonce: string
  cardAuth: P256Signer
  instance: AccountInstance
  passkey: PasskeySigner
}): Promise<BindBody> {
  const { account, nonce, cardAuth, instance, passkey } = args
  const challenge = bindChallenge(BigInt(account), cardAuth.publicKey, nonce)
  const assertion = await passkey.signChallenge(challenge)
  const hex = (b: Uint8Array) => `0x${toHex(b)}`
  return {
    account,
    cardAuthPub: keyToHex(cardAuth.publicKey),
    nonce,
    instance,
    passkeySet: passkey.passkeySet.map(keyToHex),
    passkey: keyToHex(passkey.publicKey),
    webauthn: {
      authenticatorData: hex(assertion.authenticatorData),
      clientDataJSON: hex(assertion.clientDataJSON),
      signature: hex(assertion.signature),
    },
  }
}
