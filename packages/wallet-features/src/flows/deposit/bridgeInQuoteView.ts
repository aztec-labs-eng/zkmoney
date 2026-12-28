/** What the bridge-in sheet shows of its quote, from its flow's state. */
import { formatUnits } from "viem"
import type { BridgeInQuote } from "@obsidion/front-core/headless"
import { coinFigure, usdFigure } from "../../format"
import {
  addDollars,
  bridgeCharged,
  bridgeDollarFee,
  bridgeFeeUsd,
  bridgeOwnUnitsFigures,
  bridgeUsdValue,
} from "./bridgeChains"
import type { BridgeInState } from "./bridgeInTransition"

/** The answer shown for `key`, if the sheet holds one for it. */
export const selectQuote = (s: BridgeInState, key: string | undefined) =>
  key !== undefined && s.quote?.key === key ? s.quote : undefined

/**
 * A quote's fees in dollars, decimal. A dollar coin's bridge fee is its whole loss to what lands,
 * else the provider's price; the whole fee adds the deposit fee, once known.
 */
export function bridgeInFees(
  quote: BridgeInQuote,
  {
    fixed,
    dollars,
    inDecimals,
    outDecimals,
    depositFee,
  }: {
    fixed: boolean
    /** The origin coin is a dollar coin. */
    dollars: boolean
    inDecimals: number
    outDecimals: number
    depositFee?: string
  },
): { bridge?: string; whole?: string } {
  const bridge = dollars
    ? bridgeDollarFee(quote, bridgeCharged(quote, fixed), inDecimals, outDecimals)
    : bridgeFeeUsd(quote, outDecimals)
  const whole =
    bridge !== undefined && depositFee !== undefined ? addDollars(bridge, depositFee) : undefined
  return { bridge, whole }
}

/**
 * The figures the review shows for `quote`: what is charged, the whole fee and, in the fee's
 * breakdown, the bridge's part. A landing that counts in its own units, such as ETH, reads in it
 * once the deposit fee is known; any other reads in dollars, else in the origin coin.
 */
export function bridgeInFigures(
  quote: BridgeInQuote,
  o: {
    fixed: boolean
    /** The origin coin is a dollar coin. */
    dollars: boolean
    ownUnits: boolean
    landing: { symbol: string; decimals: number }
    origin: { symbol: string; label?: string; decimals: number }
    /** The deposit fee, decimal and in base units of the landing; undefined until read. */
    depositFee?: { shown: string; atomic: bigint }
  },
): {
  total?: string
  whole?: string
  /** The bridge's fee in dollars, decimal. */
  bridgeUsd?: string
  /** The whole fee's parts in the landing's own units; undefined for a dollar breakdown. */
  parts?: { bridge: string; deposit: string }
} {
  const { fixed, depositFee, origin, landing } = o
  if (o.ownUnits && depositFee) {
    const own = bridgeOwnUnitsFigures(quote, {
      fixed,
      depositFeeAtomic: depositFee.atomic,
      landing,
      origin,
    })
    return {
      total: own.total,
      whole: own.whole,
      bridgeUsd: quote.feeUsd,
      parts: { bridge: own.bridge, deposit: own.deposit },
    }
  }
  const charged = bridgeCharged(quote, fixed)
  const fees = bridgeInFees(quote, {
    fixed,
    dollars: o.dollars,
    inDecimals: origin.decimals,
    outDecimals: landing.decimals,
    depositFee: depositFee?.shown,
  })
  const inFigure = (atomic: bigint) =>
    coinFigure(atomic, origin.decimals, origin.symbol, origin.label)
  const usd = o.dollars
    ? formatUnits(charged, origin.decimals)
    : bridgeUsdValue(quote, charged, landing.decimals)
  return {
    total: usd !== undefined ? usdFigure(usd) : inFigure(charged),
    whole:
      depositFee === undefined
        ? undefined
        : fees.whole !== undefined
        ? usdFigure(fees.whole)
        : inFigure(quote.fee),
    bridgeUsd: fees.bridge,
  }
}
