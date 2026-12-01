import type { FaucetRequest, FaucetResponse } from "../_lib/http.js"
// Explicit .js extensions: the deployed function runs as native Node ESM.
import { AuthError, isEmailAllowed, parseAllowedDomains, readSession } from "../_lib/auth.js"

export default async function handler(req: FaucetRequest, res: FaucetResponse) {
  res.setHeader("Cache-Control", "no-store")
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" })
  }
  try {
    const claims = await readSession(req)
    if (!claims) return res.status(401).json({ error: "Not signed in" })
    const allowedDomains = parseAllowedDomains(process.env.ALLOWED_DOMAINS)
    return res.status(200).json({
      email: claims.email,
      name: claims.name ?? null,
      picture: claims.picture ?? null,
      emailVerified: claims.emailVerified,
      whitelisted: claims.emailVerified && isEmailAllowed(claims.email, allowedDomains),
    })
  } catch (err) {
    if (err instanceof AuthError) return res.status(err.status).json({ error: err.message })
    console.error("[faucet] me failed:", err instanceof Error ? err.message : err)
    return res.status(500).json({ error: "Failed to read session" })
  }
}
