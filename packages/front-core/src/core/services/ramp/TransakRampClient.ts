import { WalletError } from "../../../engine/errors"

/** A sell order as the wallet shows it. */
export interface TransakOrderStatus {
  status?: string
  autoExpiresAt?: string
  fiatAmount?: number
  fiatCurrency?: string
}

/** zkmoney-api's Transak routes. The API holds the partner secret, so the wallet asks it for both. */
export interface TransakRampClient {
  /** A one-use widget URL, bound by the API to this browser's address. */
  openSession(): Promise<string>
  readOrder(orderId: string): Promise<TransakOrderStatus>
}

export function createTransakRampClient(baseUrl: string): TransakRampClient {
  async function post<T>(path: string, body: object): Promise<T> {
    const res = await fetch(`${baseUrl}/transak${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })
    if (!res.ok) throw new WalletError("unknown", `Ramp API ${path}: ${res.status}`)
    return (await res.json()) as T
  }

  return {
    openSession: async () => (await post<{ widgetUrl: string }>("/session", {})).widgetUrl,
    readOrder: (orderId) => post<TransakOrderStatus>("/order", { orderId }),
  }
}
