import { assetUsd } from "@obsidion/front-core"
import type { HoldingCopy } from "../../config/env"
import type { SavingsLine } from "./savingsLine"

/** One line of "You're earning on". */
export interface HoldingRowView {
  /** The line's holding id. */
  id: string
  /** The vault asset's symbol; absent until the line is priced. */
  symbol?: string
  /** The profile's name for the yield; absent without words. */
  rateName?: string
  isNew: boolean
  /** The profile no longer lists it: funds can only leave. */
  exitOnly: boolean
  /** In dollars at `DEFAULT_DECIMALS`; absent while held shares are unpriced. */
  value?: bigint
  /** The yearly rate at `RATE_SCALE`; absent when unread. */
  rate?: bigint
}

/** Savings' rows in line order, named by the profile's words; empty until every line is read. */
export function selectHoldingRows(savings: SavingsLine, words: HoldingCopy): HoldingRowView[] {
  if (!savings.hydrated) return []
  return savings.lines.map(({ line, price, shares, position }) => {
    const own = Object.hasOwn(words, line.id) ? words[line.id] : undefined
    const rate = position?.rate ?? price?.rate
    return {
      id: line.id,
      ...(price ? { symbol: price.assetSymbol } : {}),
      ...(own ? { rateName: own.rateName } : {}),
      isNew: !line.exitOnly && own?.new === true,
      exitOnly: line.exitOnly,
      ...(position
        ? { value: assetUsd(position.value, position) }
        : shares === 0n
        ? { value: 0n }
        : {}),
      ...(rate === undefined ? {} : { rate }),
    }
  })
}
