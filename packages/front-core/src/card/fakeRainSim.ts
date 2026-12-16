/**
 * The controls of the provider simulator (`/sim/*` of fake-rain), for the test panel of a test
 * environment (NFR-40). They create provider events only: a purchase, a settlement, a refund, a decline.
 * They never touch L2, a Vault or a balance, and they are unsigned because the simulator is a test
 * double. `cardId` is the provider's card id, which the Vault stores.
 */
import { WalletError } from "../engine/errors"

export interface FakeRainSim {
  purchase(args: { cardId: string; cents: number; mcc?: string; merchant?: string }): Promise<{
    txnId: string
    approved?: boolean
    reason?: string
  }>
  settle(args: { txnId: string; cents?: number }): Promise<void>
  reverse(args: { txnId: string; cents: number }): Promise<void>
  decline(args: { txnId: string }): Promise<void>
  refund(args: { cardId: string; cents: number }): Promise<{ txnId: string }>
}

export function createFakeRainSim(deps: { baseUrl: string; fetch: typeof fetch }): FakeRainSim {
  async function post<T>(path: string, body: unknown): Promise<T> {
    const res = await deps.fetch(`${deps.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })
    const text = await res.text()
    if (!res.ok) {
      throw new WalletError("card.refused", `${path}: ${text}`, {
        data: { status: String(res.status), error: path, body: text },
      })
    }
    return (text === "" ? {} : JSON.parse(text)) as T
  }
  return {
    purchase: (args) => post("/sim/purchase", args),
    settle: (args) => post("/sim/settle", args),
    reverse: (args) => post("/sim/reverse", args),
    decline: (args) => post("/sim/decline", args),
    refund: (args) => post("/sim/refund", args),
  }
}
