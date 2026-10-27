/**
 * Returning USDC from the wallet's Hyperliquid account to the private balance: the Hyperliquid key signs a
 * `sendToEvmWithData` that burns the USDC through CCTP from HyperEVM to a fresh zk.money deposit address on
 * Ethereum. Circle's Forwarding Service mints it there, and the relayer sweeps the deposit address as it sweeps
 * any deposit, swapping USDC into DAI on the way in. Nobody needs gas on any chain.
 */
import { CctpBridgeRoute, CCTP_HYPEREVM_DOMAIN } from "@obsidion/sdk"
import { fetchCctpFees, type CctpFee } from "@oxide/oxide-client/withdraw_escrows/cctp_api.js"
import type { Address, LocalAccount } from "viem"
import {
  CCTP_ETHEREUM_DOMAIN,
  signSendToEvm,
  submitHyperliquidAction,
  type HyperliquidApi,
} from "./hyperliquidApi"

/** The CCTP destination of a return: the zk.money deposit address on Ethereum, minted by Circle's forwarder. */
export const PERPS_RETURN_DESTINATION = {
  domain: CCTP_ETHEREUM_DOMAIN,
  route: CctpBridgeRoute.Direct,
} as const

/** The CCTP source of a return: HyperCore burns from HyperEVM. */
export const PERPS_RETURN_SOURCE_DOMAIN = CCTP_HYPEREVM_DOMAIN

/** USDC units. */
export interface PerpsReturnQuote {
  amount: bigint
  /** Circle's forwarding fee to Ethereum, the most it charges at any gas tier. */
  forwardingFee: bigint
  /** What reaches the deposit address at least, before Hyperliquid's own withdrawal fee. */
  arrivesBeforeHyperliquidFee: bigint
}

/** A return Circle would refuse: the burn must exceed the forwarding fee, or HyperEVM reverts it. */
export class PerpsReturnTooSmallError extends RangeError {
  constructor(readonly amount: bigint, readonly forwardingFee: bigint) {
    super(`A return of ${amount} USDC units does not cover the forwarding fee of ${forwardingFee}`)
  }
}

export function quotePerpsReturn(amount: bigint, fees: CctpFee[]): PerpsReturnQuote {
  const forwardingFee = fees.reduce(
    (most, fee) => (fee.forwardFee && fee.forwardFee.high > most ? fee.forwardFee.high : most),
    0n,
  )
  if (!fees.some((fee) => fee.forwardFee))
    throw new Error("Circle quotes no forwarding to Ethereum")
  if (amount <= forwardingFee) throw new PerpsReturnTooSmallError(amount, forwardingFee)
  return { amount, forwardingFee, arrivesBeforeHyperliquidFee: amount - forwardingFee }
}

/** Circle's fees for the burn a return makes, from HyperEVM to Ethereum. */
export function fetchPerpsReturnFees(): Promise<CctpFee[]> {
  return fetchCctpFees(PERPS_RETURN_DESTINATION, { sourceDomain: PERPS_RETURN_SOURCE_DOMAIN })
}

/** Signs and sends the return. `nonce` is Hyperliquid's: milliseconds, unique per account. */
export async function sendPerpsReturn(
  deps: { api: HyperliquidApi; key: LocalAccount },
  args: { amount: bigint; from: "perp" | "spot"; depositAddress: Address; nonce: number },
): Promise<void> {
  const signed = await signSendToEvm(deps.api, deps.key, {
    amount: args.amount,
    from: args.from,
    recipient: args.depositAddress,
    destinationDomain: PERPS_RETURN_DESTINATION.domain,
    nonce: args.nonce,
  })
  await submitHyperliquidAction(deps.api, signed)
}

/** A return this front sent. USDC amounts are base units as strings. */
export interface PerpsReturnRecord {
  /** The Hyperliquid nonce of the action; unique per account. */
  id: string
  /** The Hyperliquid account it left. */
  account: Address
  amount: string
  from: "perp" | "spot"
  /** The fresh zk.money deposit address it pays. */
  depositAddress: Address
  startTime: number
}
