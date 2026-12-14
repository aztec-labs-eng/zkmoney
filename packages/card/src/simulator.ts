import { WalletError } from "@obsidion/core/errors"
import { DEFAULT_SIMULATOR_URL } from "./constants.js"

export interface SimulatorOptions {
  baseUrl?: string
  fetch?: typeof fetch
}

/**
 * The provider simulator's event routes (`impl-notes/api.md` §7). The sandbox panel uses only this.
 * Each call asks the simulator to send provider events to the Card System. It never touches a
 * chain, a Vault or a balance: the Card System books the events and moves the funds itself.
 */
export class SimulatorClient {
  private readonly baseUrl: string
  private readonly doFetch: typeof fetch

  constructor(opts: SimulatorOptions = {}) {
    this.baseUrl = (opts.baseUrl ?? DEFAULT_SIMULATOR_URL).replace(/\/+$/, "")
    this.doFetch = opts.fetch ?? ((...a) => fetch(...a))
  }

  private async post<T>(path: string, body: unknown): Promise<T> {
    let res: Response
    try {
      res = await this.doFetch(`${this.baseUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "accept": "application/json" },
        body: JSON.stringify(body),
      })
    } catch (cause) {
      throw new WalletError("card.unreachable", path, { cause })
    }
    if (!res.ok) {
      throw new WalletError("card.refused", `${path} ${res.status}`, {
        data: { status: String(res.status) },
      })
    }
    return (await res.json().catch(() => ({}))) as T
  }

  authorize(input: { cardId: string; cents: number; mcc?: string; merchant?: string }) {
    return this.post<{ txnId?: string }>("/sim/authorize", input)
  }
  settle(input: { txnId: string; cents?: number }) {
    return this.post<unknown>("/sim/settle", input)
  }
  refund(input: { txnId?: string; cardId: string; cents: number }) {
    return this.post<unknown>("/sim/refund", input)
  }
  reverse(input: { txnId: string; cents?: number }) {
    return this.post<unknown>("/sim/reverse", input)
  }
  /** Attaches a new simulated card to the account's provider user. */
  attach(input: { cardId?: string }) {
    return this.post<unknown>("/sim/attach", input)
  }
}
