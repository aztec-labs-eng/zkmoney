// The account's Savings as the app reads them: front-core's Savings line, with its figures as text.
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  assetUsd,
  derived,
  RATE_SCALE,
  savingsLine,
  savingsTotal,
  selectSavingsListed,
  type ReadonlyStore,
  type SavingsLine,
} from "@obsidion/front-core"
import type { EngineSavings } from "../protocol"

type LineDeps = Parameters<typeof savingsLine>

/** The account's Savings in the state, over front-core's Savings line. */
export function openSavings(
  session: LineDeps[0],
  account: LineDeps[1],
  balances: LineDeps[2],
): ReadonlyStore<EngineSavings | undefined> {
  const { chain, config } = session.page
  return derived([chain.holdings, savingsLine(session, account, balances)], (holdings, line) =>
    accountSavings(selectSavingsListed(holdings, config.holdings), line),
  )
}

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
