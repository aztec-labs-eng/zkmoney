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

export const selectQuote = (s: BridgeInState, key: string | undefined) =>
  key !== undefined && s.quote?.key === key ? s.quote : undefined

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

export function bridgeInFigures(
  quote: BridgeInQuote,
  o: {
    fixed: boolean
    dollars: boolean
    ownUnits: boolean
    landing: { symbol: string; decimals: number }
    origin: { symbol: string; label?: string; decimals: number }
    depositFee?: { shown: string; atomic: bigint }
  },
): {
  total?: string
  whole?: string
  bridgeUsd?: string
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
