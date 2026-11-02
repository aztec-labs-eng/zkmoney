import { getAddress, isAddress, type Address } from "viem"
import { WalletError } from "@obsidion/front-core"

/**
 * The local ramp harness that mints Transak staging sessions and settles demo orders. Real builds
 * leave it unset, which hides the Transak withdrawal.
 */
export const TRANSAK_DEMO_HARNESS_URL: string | undefined =
  import.meta.env.VITE_TRANSAK_DEMO_HARNESS_URL || undefined

/** The origins the widget posts its events from. */
const TRANSAK_ORIGINS = ["https://global-stg.transak.com", "https://global.transak.com"]

/** Transak staging sells ETH on Sepolia in place of the DAI a production order sells. */
const DEMO_CRYPTO = "ETH"
const DEMO_NETWORKS = ["ethereum", "sepolia"]

/** What the wallet needs from a sell order to pay it. */
export interface TransakOrder {
  orderId: string
  depositAddress: Address
  cryptoAmount: number
  fiatAmount?: number
  fiatCurrency?: string
  totalFeeInFiat?: number
}

/** The harness's view of an order, with its demo settlement. */
export interface TransakOrderStatus {
  status?: string
  autoExpiresAt?: string
  fiatAmount?: number
  fiatCurrency?: string
  settlement?: { state: string; txHash?: string; lastError?: string }
}

type Fields = Record<string, unknown>

const record = (value: unknown): Fields =>
  value !== null && typeof value === "object" ? (value as Fields) : {}

const num = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined

/**
 * Reads a sell order from a widget message. `undefined` for a message that is not Transak's or
 * carries no order; `"incomplete"` for a wallet redirection without a deposit address or order id,
 * or for an order in an asset the demo cannot settle.
 */
export function parseTransakOrderEvent(
  origin: string,
  data: unknown,
): TransakOrder | "incomplete" | undefined {
  if (!TRANSAK_ORIGINS.includes(origin)) return undefined
  const message = record(data)
  const id = message.event_id ?? message.eventId
  if (typeof id !== "string") return undefined
  // The order sits one or two levels down, depending on the event.
  const inner = record(message.data)
  const order: Fields = { ...message, ...inner, ...record(inner.data) }
  const address = order.walletAddress ?? record(order.cryptoPaymentData).paymentAddress
  const redirection = id === "TRANSAK_WALLET_REDIRECTION" || id === "WALLET_REDIRECTION"
  if (!redirection && address === undefined) return undefined

  const orderId = [order.orderId, order.id, record(order.order).orderId].find(
    (value): value is string => typeof value === "string" && value.includes("-"),
  )
  const cryptoAmount = num(order.cryptoAmount)
  if (typeof address !== "string" || !isAddress(address) || !orderId || !cryptoAmount) {
    return "incomplete"
  }
  if (order.cryptoCurrency !== undefined && order.cryptoCurrency !== DEMO_CRYPTO)
    return "incomplete"
  if (typeof order.network === "string" && !DEMO_NETWORKS.includes(order.network)) {
    return "incomplete"
  }
  return {
    orderId,
    depositAddress: getAddress(address),
    cryptoAmount,
    fiatAmount: num(order.fiatAmount),
    fiatCurrency: typeof order.fiatCurrency === "string" ? order.fiatCurrency : undefined,
    totalFeeInFiat: num(order.totalFeeInFiat),
  }
}

/**
 * The amount the demo withdraws for an order: its fiat value (payout plus Transak's fee) in the
 * deployment's $1 token, to the cent, because the ETH order stands in for a DAI one.
 */
export function demoWithdrawAmount(order: TransakOrder): string | undefined {
  if (order.fiatAmount === undefined) return undefined
  return (order.fiatAmount + (order.totalFeeInFiat ?? 0)).toFixed(2)
}

async function harness<T>(path: string, body?: object): Promise<T> {
  if (!TRANSAK_DEMO_HARNESS_URL) throw new WalletError("config.invalid", "No Transak demo harness")
  const res = await fetch(`${TRANSAK_DEMO_HARNESS_URL}${path}`, {
    method: body ? "POST" : "GET",
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const json = (await res.json()) as T & { error?: string }
  if (!res.ok) throw new WalletError("unknown", json.error ?? `Harness ${path}: ${res.status}`)
  return json
}

/** A one-use widget URL. Transak binds the session to the browser's public IP. */
export async function mintTransakSession(): Promise<string> {
  const userIp = (await (await fetch("https://api.ipify.org")).text()).trim()
  const { widgetUrl } = await harness<{ widgetUrl: string }>("/session", { userIp })
  return widgetUrl
}

export const readTransakOrder = (orderId: string) =>
  harness<TransakOrderStatus>(`/order/${encodeURIComponent(orderId)}`)

/** Asks the harness to pay the order in ETH once `amount` of `token` lands at its deposit address. */
export const startTransakSettlement = (orderId: string, token: Address, amount: bigint) =>
  harness<NonNullable<TransakOrderStatus["settlement"]>>("/settle", {
    orderId,
    token,
    amount: amount.toString(),
  })
