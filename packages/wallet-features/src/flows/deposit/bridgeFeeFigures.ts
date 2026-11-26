import { formatUnits, parseUnits } from "viem"
import { addDollars, bridgeUsdValue, type BridgeInQuote } from "@obsidion/front-core/headless"
import { coinFigure, usdFigure } from "../../format"
import { groupedCents } from "../../groupedCents"

/**
 * The deposit fee the sweep keeps from a bridge-in's landing, `depositFee` decimal in the landing
 * coin: what reaches the private funds for what lands, and what must land for `target` to.
 */
export function bridgeDepositFee(
  landing: { symbol: string; decimals: number },
  depositFee: string,
) {
  const fee = parseUnits(depositFee, landing.decimals)
  return {
    /** The fee in the landing coin's base units. */
    atomic: fee,
    arriving: (landed: bigint) => {
      const atomic = landed > fee ? landed - fee : 0n
      return {
        atomic,
        amount: groupedCents(formatUnits(atomic, landing.decimals)) ?? "0",
        symbol: landing.symbol,
      }
    },
    needed: (target: bigint) => target + fee,
  }
}

/**
 * The whole fee an amount Across refuses would pay, as a figure: the typed amount times their ratio
 * plus `depositFee`, in dollars at the landing coin or `rate`'s, else the bridge's share alone in the
 * origin coin.
 */
export function bridgeRefusedFee({
  refused,
  typed,
  output,
  exactOutput,
  dollars,
  inDecimals,
  outDecimals,
  rate,
  symbol,
  depositFee,
}: {
  refused: { amount: bigint; fee: bigint } | undefined
  typed: bigint | undefined
  output: bigint | undefined
  exactOutput: boolean
  /** The origin coin is a dollar coin. */
  dollars: boolean
  inDecimals: number
  outDecimals: number
  /** The last quote, for its rate into the landing coin. */
  rate?: BridgeInQuote
  symbol: string
  /** The deposit fee, decimal in the landing coin, a dollar coin. */
  depositFee: string
}): string | undefined {
  if (!refused || !typed || refused.amount === 0n) return undefined
  const share = (atomic: bigint) => (atomic * refused.fee) / refused.amount
  const whole = (usd: string) => usdFigure(addDollars(usd, depositFee))
  if (exactOutput) return whole(formatUnits(share(output ?? typed), outDecimals))
  if (dollars) return whole(formatUnits(share(typed), inDecimals))
  const usd = rate && bridgeUsdValue(rate, share(typed), outDecimals)
  return usd !== undefined ? whole(usd) : coinFigure(share(typed), inDecimals, symbol)
}
