import { ComingSoonPill, HoldingRow, RatePill } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { CoinIcon } from "../../parts/CoinIcon/CoinIcon"
import { ICONS } from "../../parts/CoinIcon/coinIcons"
import { HIDDEN_BALANCE, usdAtomicFloor } from "../../parts/format"
import coin from "../../../assets/deposit/coin.svg"
import { apyPercent } from "@obsidion/wallet-features/flows/savings/apyPercent"
import {
  selectFigure,
  type FigureSync,
} from "@obsidion/wallet-features/flows/portfolio/accountTotals"
import type { HoldingRowView } from "@obsidion/front-core"
import type { HoldingWords } from "../../../config/env"
import copy from "@obsidion/wallet-features/savings/HoldingLineRow/HoldingLineRow.copy"

export const COIN = 40

/** How a line names itself: its coin, title, the line under it, and its rate. */
export function holdingFace(row: HoldingRowView<HoldingWords>) {
  const rateName = row.words?.rateName
  return {
    icon: (row.symbol !== undefined && ICONS[row.symbol]) || coin,
    title: row.symbol ?? rateName ?? copy.unnamed,
    subtitle: row.exitOnly ? copy.exitOnly : row.symbol === undefined ? undefined : rateName,
    rate: row.rate === undefined ? undefined : fmt(copy.rate, { apy: apyPercent(row.rate) }),
  }
}

/**
 * What a line shows for its worth, and whether it is still being read. A line with nothing found
 * yet in the sync shows a placeholder, and a line whose price failed shows `unpriced`.
 */
export function holdingWorth(
  row: HoldingRowView<HoldingWords>,
  hidden: boolean,
  sync: FigureSync,
  unpriced: string,
): { value: string | undefined; busy: boolean } {
  if (hidden) return { value: HIDDEN_BALANCE, busy: false }
  if (row.value === undefined) return { value: unpriced, busy: false }
  const worth = selectFigure(row.value, sync)
  return {
    value: worth.value === undefined ? undefined : usdAtomicFloor(worth.value),
    busy: worth.state !== "final",
  }
}

/** A Savings line as a row: its coin, symbol, yield, worth and rate. */
export function HoldingLineRow({
  row,
  hidden,
  sync,
  onClick,
}: {
  row: HoldingRowView<HoldingWords>
  hidden: boolean
  sync: FigureSync
  onClick?: () => void
}) {
  const face = holdingFace(row)
  const worth = holdingWorth(row, hidden, sync, copy.unvalued)
  return (
    <HoldingRow
      icon={<CoinIcon token={{ icon: face.icon }} size={COIN} />}
      title={face.title}
      badge={row.isNew ? <ComingSoonPill size="sm" label={copy.new} /> : undefined}
      subtitle={face.subtitle}
      value={worth.value}
      valueBusy={worth.busy}
      rate={face.rate && <RatePill size="sm" label={face.rate} />}
      onClick={onClick}
    />
  )
}
