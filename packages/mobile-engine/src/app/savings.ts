// The account's Savings as the app reads them: front-core's Savings line, with its figures as text.
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { assetUsd, RATE_SCALE, savingsTotal, type SavingsLine } from "@obsidion/front-core"
import type { EngineSavings } from "../protocol"

/**
 * The account's Savings, once the deployment's holdings and every holding's shares are read: absent
 * before, and while the holdings' first read has failed. `listed`: the profile lists a holding the
 * deployment has.
 */
export function accountSavings(listed: boolean, savings: SavingsLine): EngineSavings | undefined {
  if (savings.linesRead !== "ready") return undefined
  const total = savingsTotal(savings)
  return {
    available: listed || savings.lines.length > 0,
    hydrated: savings.hydrated,
    decimals: DEFAULT_DECIMALS,
    lines: savings.lines.map(({ line, price, shares, position }) => ({
      id: line.id,
      ...(price && {
        symbol: price.assetSymbol,
        shareDecimals: price.shareDecimals,
        priceReadAt: price.readAt,
      }),
      ...(shares !== undefined && { shares: shares.toString() }),
      ...(position && { valueAtomic: assetUsd(position.value, position).toString() }),
      ...(price?.rate !== undefined && { rate: Number(price.rate) / Number(RATE_SCALE) }),
    })),
    ...(total !== undefined && { totalAtomic: total.toString() }),
  }
}
