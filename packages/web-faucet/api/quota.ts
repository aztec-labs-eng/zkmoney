import type { FaucetRequest, FaucetResponse } from "./_lib/http.js"
// Explicit .js extensions: the deployed function runs as native Node ESM.
import { clientIp, cooldownKeys } from "./_lib/actor.js"
import { AuthError, assertFaucetAccess, parseAllowedDomains, readSession } from "./_lib/auth.js"
import { ConfigError, loadNetworks } from "./_lib/config.js"
import { CooldownError, reserveCooldown } from "./_lib/cooldown.js"
import { resolveEnsName } from "./_lib/ens.js"
import { classifyRecipient, RecipientError } from "./_lib/recipient.js"

// Test endpoint: consumes exactly the cooldown a real drip would, without
// touching a chain. Always requires an authenticated, whitelisted session,
// whatever the target network's own gate is.
export default async function handler(req: FaucetRequest, res: FaucetResponse) {
  res.setHeader("Cache-Control", "no-store")
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" })
  }
  if (!req.headers["content-type"]?.startsWith("application/json")) {
    return res.status(415).json({ error: "Content-Type must be application/json" })
  }

  try {
    const body = (req.body ?? {}) as { network?: unknown; recipient?: unknown }
    const networkId = body.network
    if (typeof networkId !== "string") {
      return res.status(400).json({ error: "Body must include a network id" })
    }
    const network = loadNetworks().find((n) => n.id === networkId)
    if (!network) {
      return res.status(400).json({ error: `Unknown network "${networkId}"` })
    }

    const claims = await readSession(req)
    if (!claims) throw new AuthError(401, "Sign in with Google to use this endpoint")
    assertFaucetAccess(claims, parseAllowedDomains(process.env.ALLOWED_DOMAINS))

    // Key selection mirrors the drip: Google account id on gated networks,
    // client IP on open ones. Optional recipient consumes that key too.
    const actor = network.requireAuth ? claims.sub : clientIp(req)
    let to: `0x${string}` | undefined
    if (body.recipient !== undefined) {
      const target = classifyRecipient(body.recipient)
      to = target.kind === "address" ? target.address : await resolveEnsName(target.name)
    }
    const keys = cooldownKeys(network.id, actor, to)

    await reserveCooldown(keys, network.cooldownSeconds)

    console.log("[faucet] quota consumed", { network: network.id, keys, by: claims.email })
    return res.status(200).json({
      ok: true,
      network: network.id,
      cooldownSeconds: network.cooldownSeconds,
      keys,
    })
  } catch (err) {
    if (err instanceof AuthError) {
      return res.status(err.status).json({ error: err.message })
    }
    if (err instanceof RecipientError) {
      return res.status(400).json({ error: err.message })
    }
    if (err instanceof CooldownError) {
      res.setHeader("Retry-After", String(err.retryAfterSeconds))
      return res.status(429).json({ error: err.message })
    }
    if (err instanceof ConfigError) {
      console.error("[faucet] config error:", err.message)
      return res.status(500).json({ error: err.message })
    }
    const message = err instanceof Error ? err.message : "Unknown error"
    console.error("[faucet] quota failed:", message)
    return res.status(502).json({ error: message })
  }
}
