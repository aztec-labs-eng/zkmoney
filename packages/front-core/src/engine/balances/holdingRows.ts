import { assetUsd } from "../../core/services/holdings/holdingFigures"
import { holdingEarned } from "./holdingLedger"
import type { SavingsLine, SavingsLineFigures } from "./savingsLine"

/** One line of "You're earning on", with the profile's words for its holding. */
export interface HoldingRowView<W extends object = object> {
  /** The line's holding id. */
  id: string
  /** The vault asset's symbol; absent until the line is priced. */
  symbol?: string
  /** What the profile says of it; absent without words. */
  words?: W
  isNew: boolean
  /** The profile no longer lists it: funds can only leave. */
  exitOnly: boolean
  /** The account holds shares of it. */
  held: boolean
  /** In dollars at `DEFAULT_DECIMALS`; absent while held shares are unpriced. */
  value?: bigint
  /** The yearly rate at `RATE_SCALE`; absent when unread. */
  rate?: bigint
  /**
   * What the shares held have earned over what they cost, in dollars at `DEFAULT_DECIMALS`;
   * absent while the line is unpriced or its moves do not account for its shares.
   */
  earned?: bigint
}

/**
 * A Savings line as a row, named by the profile's words. `vaultSwapping`, in dollars, is what a swap
 * out of it carries until the vault it lands in holds it.
 */
export function holdingRow<W extends object>(
  { line, price, shares, position, ledger }: SavingsLineFigures,
  words: Readonly<Record<string, W>>,
  vaultSwapping = 0n,
): HoldingRowView<W> {
  const own = Object.hasOwn(words, line.id) ? words[line.id] : undefined
  const rate = position?.rate ?? price?.rate
  const earned = position
    ? holdingEarned(ledger, position.value, position.shares, position.shareDecimals)
    : undefined
  return {
    id: line.id,
    ...(price ? { symbol: price.assetSymbol } : {}),
    ...(own ? { words: own } : {}),
    isNew: !line.exitOnly && own !== undefined && "new" in own && own.new === true,
    exitOnly: line.exitOnly,
    held: (shares ?? 0n) > 0n,
    ...(position
      ? { value: assetUsd(position.value, position) + vaultSwapping }
      : shares === 0n
      ? { value: vaultSwapping }
      : {}),
    ...(rate === undefined ? {} : { rate }),
    ...(position && earned !== undefined ? { earned: assetUsd(earned, position) } : {}),
  }
}

/** Savings' rows in line order; empty until every line is read. */
export function selectHoldingRows<W extends object>(
  savings: SavingsLine,
  words: Readonly<Record<string, W>>,
  vaultSwapping: ReadonlyMap<string, bigint> = new Map(),
): HoldingRowView<W>[] {
  return savings.hydrated
    ? savings.lines.map((figures) => holdingRow(figures, words, vaultSwapping.get(figures.line.id)))
    : []
}
