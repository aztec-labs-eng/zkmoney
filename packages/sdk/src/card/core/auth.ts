// The CardAuth header of each wallet request to the Card System (impl-notes/api.md, "Authentication").
import type { Fr, GrumpkinScalar } from "@aztec-labs/aztec.js/fields"
import { poseidon2HashBytes } from "@aztec-labs/foundation/crypto/poseidon"
import { Schnorr } from "@aztec-labs/foundation/crypto/schnorr"
import { sha256Hex } from "./sha256.js"
import { publicKeyOf } from "./keys.js"

/** The card auth key with its public half, as the request signer holds it. */
export type CardAuthKey = {
  key: GrumpkinScalar
  publicKey: { x: Fr; y: Fr }
}

export async function cardAuthKeyPair(key: GrumpkinScalar): Promise<CardAuthKey> {
  return { key, publicKey: await publicKeyOf(key) }
}


/** The text that the signature covers, before its hash. */
export function authText(method: string, path: string, ts: number, bodyHash: string): string {
  return `${method} ${path} ${ts} ${bodyHash}`
}

/**
 * `CardAuth <x>.<y>.<ts>.<sig>`: `x` and `y` are `0x` hex fields. `sig` is the Schnorr signature of the hash of
 * `<METHOD> <path> <ts> <sha256 hex of the body>`. `path` includes the query string.
 */
export async function cardAuthHeader(
  auth: CardAuthKey,
  request: { method: string; path: string; body: string },
  nowSeconds: number,
): Promise<string> {
  const text = authText(request.method, request.path, nowSeconds, await sha256Hex(request.body))
  const digest = await poseidon2HashBytes(Buffer.from(text, "utf8"))
  const signature = await new Schnorr().constructSignature(digest, auth.key)
  const sig = Buffer.from(signature.toBuffer()).toString("hex")
  return `CardAuth ${auth.publicKey.x.toString()}.${auth.publicKey.y.toString()}.${nowSeconds}.${sig}`
}
