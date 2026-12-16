import { WalletError } from "@obsidion/core/errors"

/**
 * The test panel's client of the provider simulator. It sends provider events only: a purchase, a
 * settlement, a refund. It never touches a Vault, a balance or the chain. The simulator's /sim routes
 * need its token, which the tester pastes into the panel.
 */
export type SimPurchase = { txnId: string; approved: boolean; reason?: string }

export interface SimClient {
  purchase(cardId: string, amountCents: number, merchant: string): Promise<SimPurchase>
  settle(txnId: string): Promise<void>
  refund(cardId: string, amountCents: number, txnId?: string): Promise<void>
}

export function createSimClient(deps: {
  baseUrl: string
  token: string
  fetch: typeof fetch
}): SimClient {
  const base = deps.baseUrl.replace(/\/$/, "")
  const post = async (route: string, body: Record<string, unknown>): Promise<unknown> => {
    const res = await deps.fetch(`${base}/sim/${route}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-sim-token": deps.token },
      body: JSON.stringify(body),
    })
    if (!res.ok) throw new WalletError("card.apiFailed", `simulator ${route} ${res.status}`)
    return res.json()
  }
  return {
    async purchase(cardId, amountCents, merchant) {
      return (await post("purchase", {
        cardId,
        amount: amountCents,
        merchant: { name: merchant },
      })) as SimPurchase
    },
    async settle(txnId) {
      await post("clear", { txnId })
    },
    async refund(cardId, amountCents, txnId) {
      await post("refund", { cardId, amount: amountCents, ...(txnId ? { txnId } : {}) })
    },
  }
}
