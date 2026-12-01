import type { FaucetRequest, FaucetResponse } from "./_lib/http.js"
// Explicit .js extensions: the deployed function runs as native Node ESM.
import { lookupEnsAddress } from "./_lib/ens.js"
import { classifyRecipient, RecipientError } from "./_lib/recipient.js"

export default async function handler(req: FaucetRequest, res: FaucetResponse) {
  // Never cache: stealth-address names must resolve fresh every time.
  res.setHeader("Cache-Control", "no-store")
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" })
  }
  const raw = req.query.name
  const name = Array.isArray(raw) ? raw[0] : raw
  if (!name) {
    return res.status(400).json({ error: "Missing name parameter" })
  }
  try {
    const target = classifyRecipient(name)
    if (target.kind === "address") {
      return res.status(200).json({ name: null, address: target.address })
    }
    const address = await lookupEnsAddress(target.name)
    return res.status(200).json({ name: target.name, address })
  } catch (err) {
    if (err instanceof RecipientError) {
      return res.status(400).json({ error: err.message })
    }
    console.error("[faucet] resolve failed:", err instanceof Error ? err.message : err)
    return res.status(502).json({ error: "Resolution failed" })
  }
}
