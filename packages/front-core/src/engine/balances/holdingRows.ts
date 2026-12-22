import { assetUsd } from "../../core/services/holdings/holdingFigures"
import { holdingEarned } from "./holdingLedger"
import type { SavingsLine, SavingsLineFigures } from "./savingsLine"

export interface HoldingRowView<W extends object = object> {
  id: string
  symbol?: string
  words?: W
  isNew: boolean
  exitOnly: boolean
  held: boolean
  value?: bigint
  rate?: bigint
  earned?: bigint
}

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

export function selectHoldingRows<W extends object>(
  savings: SavingsLine,
  words: Readonly<Record<string, W>>,
  vaultSwapping: ReadonlyMap<string, bigint> = new Map(),
): HoldingRowView<W>[] {
  return savings.hydrated
    ? savings.lines.map((figures) => holdingRow(figures, words, vaultSwapping.get(figures.line.id)))
    : []
}
