import { ComingSoonPill, HoldingRow, RatePill } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { CoinIcon } from "../../../ui/CoinIcon/CoinIcon"
import { ICONS } from "../../../ui/CoinIcon/coinIcons"
import { HIDDEN_BALANCE, usdAtomicFloor } from "../../../ui/format"
import coin from "../../../assets/deposit/coin.svg"
import { apyPercent } from "../EarningsCalculator"
import type { HoldingRowView } from "../holdingRows"
import copy from "./HoldingLineRow.copy"

export const COIN = 40

/** A Savings line as a row: its coin, symbol, yield, worth and rate. */
export function HoldingLineRow({
  row,
  hidden,
  onClick,
}: {
  row: HoldingRowView
  hidden: boolean
  onClick?: () => void
}) {
  const icon = (row.symbol !== undefined && ICONS[row.symbol]) || coin
  const rateName = row.words?.rateName
  return (
    <HoldingRow
      icon={<CoinIcon token={{ icon }} size={COIN} badge={false} />}
      title={row.symbol ?? rateName ?? copy.unnamed}
      badge={row.isNew ? <ComingSoonPill size="sm" label={copy.new} /> : undefined}
      subtitle={row.exitOnly ? copy.exitOnly : row.symbol === undefined ? undefined : rateName}
      value={
        hidden
          ? HIDDEN_BALANCE
          : row.value === undefined
          ? copy.unvalued
          : usdAtomicFloor(row.value)
      }
      rate={
        row.rate === undefined ? undefined : (
          <RatePill size="sm" label={fmt(copy.rate, { apy: apyPercent(row.rate) })} />
        )
      }
      onClick={onClick}
    />
  )
}
