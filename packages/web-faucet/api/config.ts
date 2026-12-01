import type { FaucetRequest, FaucetResponse } from "./_lib/http.js"
// Explicit .js extensions: the deployed function runs as native Node ESM.
import { parseAllowedDomains } from "./_lib/auth.js"
import { ConfigError, loadNetworks } from "./_lib/config.js"

export default async function handler(req: FaucetRequest, res: FaucetResponse) {
  res.setHeader("Cache-Control", "no-store")
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" })
  }
  try {
    const networks = loadNetworks().map((n) => ({
      id: n.id,
      name: n.name,
      chainId: n.chainId,
      mode: n.mode,
      tokenSymbol: n.tokenSymbol,
      tokenAddress: n.tokenAddress,
      amount: n.amount,
      requireAuth: n.requireAuth,
      cooldownSeconds: n.cooldownSeconds,
      explorerBaseUrl: n.explorerBaseUrl,
    }))
    return res.status(200).json({
      authConfigured: Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),
      allowedDomains: parseAllowedDomains(process.env.ALLOWED_DOMAINS),
      networks,
    })
  } catch (err) {
    const message = err instanceof ConfigError ? err.message : "Failed to load configuration"
    console.error("[faucet] config endpoint:", message)
    return res.status(500).json({ error: message })
  }
}
