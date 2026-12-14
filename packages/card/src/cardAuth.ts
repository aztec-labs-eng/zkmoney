import { Fr, Fq } from "@aztec-labs/foundation/curves/bn254"
import { poseidon2Hash, poseidon2HashBytes } from "@aztec-labs/foundation/crypto/poseidon"
import { Schnorr } from "@aztec-labs/foundation/crypto/schnorr"
import { CARD_AUTH_SALT, DOMAIN_CARD_AUTH } from "./constants.js"

/** A Grumpkin point as the card-api sends it: 0x-hex coordinates. */
export interface PublicPoint {
  x: string
  y: string
}

export interface CardAuthKey {
  /** The secret scalar. It never leaves the device. */
  secret: Fq
  pub: PublicPoint
}

/** A field as a Grumpkin scalar. The Grumpkin scalar field is larger than the BN254 one, so it fits. */
export function fieldToScalar(f: Fr): Fq {
  return new Fq(f.toBigInt())
}

/** The card auth key: `card_auth_sk = poseidon2([DOMAIN_CARD_AUTH, msk, CARD_AUTH_SALT])`. */
export async function deriveCardAuthKey(msk: Fr): Promise<CardAuthKey> {
  const secret = fieldToScalar(
    await poseidon2Hash([new Fr(DOMAIN_CARD_AUTH), msk, new Fr(CARD_AUTH_SALT)]),
  )
  const point = await new Schnorr().computePublicKey(secret)
  return { secret, pub: { x: point.x.toString(), y: point.y.toString() } }
}

/** The text a request signature covers: `METHOD\nPATH\nTIME\nSHA256HEX(BODY)`. */
export async function requestMessage(
  method: string,
  path: string,
  timeMs: number,
  body: string,
): Promise<string> {
  return `${method}\n${path}\n${timeMs}\n${await sha256Hex(body)}`
}

export interface SignedHeaders {
  "x-card-account": string
  "x-card-time": string
  "x-card-sig": string
}

/**
 * The field a request signature covers: `poseidon2HashBytes` of the UTF-8 bytes of the request
 * text. The Schnorr primitive signs one field, so a text longer than 32 bytes needs this hash.
 * api.md says only "over the UTF-8 bytes", so the card-api must hash the same way.
 */
export async function requestField(text: string): Promise<Fr> {
  return poseidon2HashBytes(Buffer.from(new TextEncoder().encode(text)))
}

/** The headers of one card-api request, signed with the card auth key. */
export async function signRequest(
  key: CardAuthKey,
  account: string,
  method: string,
  path: string,
  timeMs: number,
  body: string,
): Promise<SignedHeaders> {
  const text = await requestMessage(method, path, timeMs, body)
  const sig = await new Schnorr().constructSignature(await requestField(text), key.secret)
  return {
    "x-card-account": account,
    "x-card-time": String(timeMs),
    "x-card-sig": sig.toBuffer().toString("hex"),
  }
}

export async function sha256Bytes(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data as BufferSource))
}

export async function sha256Hex(text: string): Promise<string> {
  return Buffer.from(await sha256Bytes(new TextEncoder().encode(text))).toString("hex")
}
