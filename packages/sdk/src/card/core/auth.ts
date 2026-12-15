// The `X-Card-Auth` header of each wallet request to the Card System (`user_api.ts` of the zkmoney-card repo).
import { ed25519 } from "@noble/curves/ed25519"
import { sha256Hex } from "./sha256.js"
import { cardAuthPublicKeyOf } from "./keys.js"

/** The card auth key: the Ed25519 secret of the account. */
export type CardAuthKey = Uint8Array

/** The text that the signature covers: `<METHOD> <path> <time> <sha256 hex of the body>`. `path` has no query. */
export function authText(method: string, path: string, time: number, bodyHash: string): string {
  return `${method} ${path} ${time} ${bodyHash}`
}

/** `<public key hex>.<time>.<signature hex>`. The server checks the time within 120 seconds of its own. */
export async function cardAuthHeader(
  secret: CardAuthKey,
  request: { method: string; path: string; body: string },
  nowSeconds: number,
): Promise<string> {
  const text = authText(request.method, request.path, nowSeconds, await sha256Hex(request.body))
  const signature = ed25519.sign(new TextEncoder().encode(text), secret)
  return `${cardAuthPublicKeyOf(secret)}.${nowSeconds}.${Buffer.from(signature).toString("hex")}`
}
