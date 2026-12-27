import { sha256 } from "@noble/hashes/sha256"
import { utf8ToBytes } from "@noble/hashes/utils"
import { Buffer } from "buffer"

export interface CardAuthChallenge {
  version: 1
  purpose: "bind" | "session" | "rotate" | "recover"
  audience: string
  program: string
  chain: string
  account: string
  key: string
  generation: string
  payloadDigest: string
  nonce: string
  expires: string
}
export type CardChallengeInput = Pick<
  CardAuthChallenge,
  "purpose" | "program" | "account" | "key" | "generation" | "payloadDigest"
>
export interface CardSignedIntent {
  requestRef: string
  payload: string
  signature: string
  expires: string
}
export const cardBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64")
export const cardDigest = (bytes: Uint8Array) => cardBase64(sha256(bytes))

/** The gateway's v1 positional encoding. Field names never enter the signed bytes. */
export function cardChallengeBytes(c: CardAuthChallenge): Uint8Array {
  return utf8ToBytes(
    JSON.stringify([
      1,
      c.purpose,
      c.audience,
      c.program,
      c.chain,
      c.account,
      c.key,
      c.generation,
      c.payloadDigest,
      c.nonce,
      c.expires,
    ]),
  )
}
export function cardIntentBytes(
  method: string,
  path: string,
  holder: string,
  version: string,
  intent: CardSignedIntent,
): Uint8Array {
  return utf8ToBytes(
    JSON.stringify([
      "card-intent-v1",
      method,
      path,
      holder,
      version,
      intent.requestRef,
      intent.expires,
      cardDigest(Buffer.from(intent.payload, "base64")),
    ]),
  )
}

export const cardJSONBytes = (value: unknown): Uint8Array => utf8ToBytes(JSON.stringify(value))
export const cardDecodeBase64 = (value: string): Uint8Array =>
  Uint8Array.from(Buffer.from(value, "base64"))
