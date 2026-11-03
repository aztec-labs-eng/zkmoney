import { getConfig } from "../../config/env"
import { SWAP_ROUTE_SHOWCASE, useSwapOutputsAvailable } from "../withdraw/freshAddressAvailability"

/**
 * Peer (formerly ZKP2P) is a peer-to-peer fiat ramp on Base: a buyer pays a seller by Revolut, Wise,
 * Venmo and the like, and a proof of that payment releases the seller's USDC. Its app bridges a
 * release to Ethereum, so a SIPA address can receive a purchase and a withdrawal can fund a sale.
 */

/** USDC on Ethereum mainnet: what Peer delivers to a SIPA address, and what a sale is funded with. */
export const PEER_USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"

export const PEER_APP_URL = "https://app.peer.xyz"
export const PEER_SELL_URL = `${PEER_APP_URL}/sell`

/** Peer runs on mainnet only; its USDC is the one coin it can deliver to an Ethereum address. */
export function peerBuysToken(l1ChainId: number, token: string): boolean {
  return l1ChainId === 1 && token.toLowerCase() === PEER_USDC.toLowerCase()
}

export type PeerMethod = { id: string; name: string; currency?: string; stake?: boolean }

/** Payment apps the buy sheet names. Peer lists more, reached through "Other". */
export const PEER_METHODS: readonly PeerMethod[] = [
  { id: "revolut", name: "Revolut" },
  { id: "wise", name: "Wise" },
  { id: "cashapp", name: "Cash App", currency: "USD" },
  { id: "zelle", name: "Zelle", currency: "USD" },
  { id: "monzo", name: "Monzo", currency: "GBP" },
  { id: "n26", name: "N26", currency: "EUR" },
  // Chargebacks are possible on these, so Peer asks the buyer for a USDC stake as large as the order.
  { id: "venmo", name: "Venmo", currency: "USD", stake: true },
  { id: "paypal", name: "PayPal", stake: true },
]

/**
 * Peer's buy page, filled in through its referrer parameters: USDC on Ethereum, sent to `recipient`.
 * The user picks the amount there. Peer keeps `method` only with a currency it is paid in, so a
 * single-currency app names its currency; otherwise Peer uses the visitor's local one. `returnUrl` is
 * the "Go back" button Peer shows once the order completes.
 */
export function peerBuyUrl({
  recipient,
  returnUrl,
  method,
}: {
  recipient: string
  returnUrl: string
  method?: PeerMethod
}) {
  const params = new URLSearchParams({
    referrer: "zk.money",
    referrerLogo: new URL("/favicon.png", returnUrl).href,
    toToken: `1:${PEER_USDC}`,
    recipientAddress: recipient,
    callbackUrl: returnUrl,
  })
  if (method) params.set("paymentPlatform", method.id)
  if (method?.currency) params.set("inputCurrency", method.currency)
  return `${PEER_APP_URL}/buy?${params}`
}

/**
 * Whether the wallet can fund a Peer sale: Peer runs on mainnet, and the USDC it takes is a swapped
 * withdrawal output. `undefined` until the manifest answers.
 */
export function usePeerSellAvailable(): boolean | undefined {
  const swapOutputs = useSwapOutputsAvailable()
  if (SWAP_ROUTE_SHOWCASE) return true
  return getConfig().l1ChainId === 1 ? swapOutputs : false
}
