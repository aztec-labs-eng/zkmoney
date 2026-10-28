import type { Address, Hex } from "viem"

/** A call the user's wallet signs on the origin chain. */
export interface BridgeTx {
  chainId: number
  to: Address
  data: Hex
  value?: bigint
}

/**
 * A bridge to an L1 address, exact output (`outputAmount` lands, the fee rides on top) or exact
 * input (`inputAmount` leaves, the fee comes out of it).
 */
export type BridgeInQuoteRequest = {
  originChainId: number
  inputToken: Address
  destinationChainId: number
  outputToken: Address
  depositor: Address
  recipient: Address
} & ({ outputAmount: bigint; inputAmount?: never } | { inputAmount: bigint; outputAmount?: never })

/** Base units of the input token, except `outputAmount`, the least that lands. */
export interface BridgeInQuote {
  inputAmount: bigint
  outputAmount: bigint
  fee: bigint
  fillSeconds: number
  /** ms; a quote signed after this is refused by the provider. */
  expiresAt: number
  /** Approvals first, then the bridge call. */
  txs: BridgeTx[]
}

export type BridgeInStatus =
  | { status: "pending" }
  | { status: "filled"; fillTxHash: Hex }
  /** Returned to the depositor on the origin chain. */
  | { status: "refunded"; refundTxHash?: Hex }
  | { status: "expired" }

export interface BridgeInProvider {
  quote(request: BridgeInQuoteRequest): Promise<BridgeInQuote>
  /** `undefined` until the provider sees the origin transaction. */
  status(originChainId: number, originTxHash: Hex): Promise<BridgeInStatus | undefined>
}

/** A bridge-in this front sent. `originTxHash` is the store's key. */
export interface BridgeInRecord {
  originTxHash: Hex
  originChainId: number
  depositor: Address
  /** The one-time deposit address the bridge pays on L1. */
  recipient: Address
  symbol: string
  /** Base-unit strings: what left the origin chain, what lands on L1, and the bridge's cut. */
  inputAmount: string
  outputAmount: string
  fee: string
  status: BridgeInStatus["status"]
  fillTxHash?: Hex
  refundTxHash?: Hex
  startTime: number
  endTime?: number
}

export const BRIDGE_IN_TERMINAL: readonly BridgeInStatus["status"][] = ["filled", "refunded", "expired"]
