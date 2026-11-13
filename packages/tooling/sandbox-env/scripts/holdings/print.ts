/** The `holdings` commands' output lines. */
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { OxideBridge } from "@obsidion/core/oxide"
import {
  assetUsd,
  holdingUsd,
  holdingValue,
  type HoldingLine,
  type HoldingPrice,
} from "@obsidion/front-core/headless"
import { formatUnits } from "viem"
import type { TokenFacts } from "./session.js"

export const show = (amount: bigint, token: TokenFacts) =>
  `${formatUnits(amount, token.decimals)} ${token.symbol}`

const CENT = 10n ** BigInt(DEFAULT_DECIMALS - 2)

/** Dollars at `DEFAULT_DECIMALS`, rounded down to the cent. */
export function dollars(usd: bigint): string {
  const cents = usd / CENT
  return `$${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}`
}

const share = (price: HoldingPrice): TokenFacts => ({
  symbol: price.shareSymbol,
  decimals: price.shareDecimals,
})

/**
 * A line's balance: a Savings holding's shares and what they redeem for, an Invest asset's units
 * and their dollar value at its price source.
 */
export function balanceLine(
  line: Pick<HoldingLine, "id" | "kind">,
  shares: bigint,
  price: HoldingPrice,
): string {
  const asset = { symbol: price.assetSymbol, decimals: price.assetDecimals }
  const worth =
    line.kind === "spot"
      ? dollars(holdingUsd(shares, price))
      : show(holdingValue(shares, price), asset)
  return `${line.id}: ${show(shares, share(price))}, worth ${worth}`
}

/** A line of `list`; an Invest asset's carries its dollar price. */
export function listLine(
  line: Pick<HoldingLine, "id" | "kind" | "rail" | "exitOnly"> &
    Record<"base" | "held", Pick<OxideBridge, "underlying">>,
  tokens: { base: TokenFacts; held: TokenFacts },
  price?: HoldingPrice,
): string {
  const parts = [
    `rail ${line.rail}`,
    `base ${tokens.base.symbol} ${line.base.underlying}`,
    `held ${tokens.held.symbol} ${line.held.underlying}`,
    `moves in ${line.exitOnly ? "closed" : "open"}`,
  ]
  if (line.kind === "spot" && price) {
    const whole = 10n ** BigInt(price.assetDecimals)
    parts.push(`${dollars(assetUsd(whole, price))} per ${price.assetSymbol}`)
  }
  return `${line.id}: ${parts.join(", ")}`
}
