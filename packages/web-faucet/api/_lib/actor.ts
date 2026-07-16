// Shared by the drip and quota endpoints so both consume identical keys.

import type { IncomingMessage } from "node:http"

export function clientIp(req: Pick<IncomingMessage, "headers" | "socket">): string {
  const forwarded = req.headers["x-forwarded-for"]
  const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(",")[0]?.trim()
  return first || req.socket?.remoteAddress || "unknown"
}

/** Cooldown keys for one drip: per actor (Google sub or IP), plus per recipient. */
export function cooldownKeys(networkId: string, actor: string, to?: `0x${string}`): string[] {
  const keys = [`${networkId}:actor:${actor}`]
  if (to) keys.push(`${networkId}:to:${to.toLowerCase()}`)
  return keys
}
