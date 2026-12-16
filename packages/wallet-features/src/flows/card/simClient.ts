import { WalletError } from "@obsidion/core/errors"

/**
 * The test panel's client of the provider simulator. It sends provider events only: a purchase, a
 * settlement, a refund, a test card. It never touches a Vault, a balance or the chain.
 */
export type SimEvent = "purchase" | "settle" | "refund" | "attach-card"

export interface SimClient {
  send(event: SimEvent, body: Record<string, string | number>): Promise<void>
}

export function createSimClient(deps: { baseUrl: string; fetch: typeof fetch }): SimClient {
  const base = deps.baseUrl.replace(/\/$/, "")
  return {
    async send(event, body) {
      const res = await deps.fetch(`${base}/sim/${event}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })
      if (!res.ok) throw new WalletError("card.apiFailed", `simulator ${event} ${res.status}`)
    },
  }
}
