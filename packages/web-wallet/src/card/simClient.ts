import { WalletError } from "@obsidion/core/errors"

/**
 * The test panel's client for the fake provider's `/sim/*` routes. It creates provider events only:
 * a purchase, a settlement, a refund, a test card. It never touches the chain, a Vault or a
 * balance: those come from the real Vault path.
 */
export const SIM_ROUTES = [
  "purchase",
  "settle",
  "refund",
  "reverse",
  "chargeback",
  "card-status",
  "decide-application",
] as const
export type SimRoute = (typeof SIM_ROUTES)[number]

export function createSimClient(baseUrl: string, fetcher: typeof fetch = fetch) {
  return {
    async send(route: SimRoute, body: Record<string, string | number>): Promise<void> {
      const res = await fetcher(`${baseUrl}/sim/${route}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
      if (!res.ok) throw new WalletError("card.refused", `/sim/${route} answered ${res.status}`)
    },
  }
}
export type SimClient = ReturnType<typeof createSimClient>
