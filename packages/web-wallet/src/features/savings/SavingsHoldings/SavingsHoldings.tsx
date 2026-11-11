import { ComingSoonPill, HoldingRow, RatePill, Shimmer, SkeletonBlock } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core"
import { useSession } from "../../../session/session"
import { fmt } from "../../../lib/fmt"
import { CoinIcon } from "../../../ui/CoinIcon/CoinIcon"
import { ICONS } from "../../../ui/CoinIcon/coinIcons"
import { HIDDEN_BALANCE, usdAtomicFloor } from "../../../ui/format"
import coin from "../../../assets/deposit/coin.svg"
import { apyPercent } from "../EarningsCalculator"
import { selectHoldingRows, type HoldingRowView } from "../holdingRows"
import copy from "./SavingsHoldings.copy"
import styles from "./SavingsHoldings.module.css"

const COIN = 40

function Row({ row, hidden }: { row: HoldingRowView; hidden: boolean }) {
  const icon = (row.symbol !== undefined && ICONS[row.symbol]) || coin
  return (
    <HoldingRow
      icon={<CoinIcon token={{ icon }} size={COIN} badge={false} />}
      title={row.symbol ?? row.rateName ?? copy.unnamed}
      badge={row.isNew ? <ComingSoonPill size="sm" label={copy.new} /> : undefined}
      subtitle={row.exitOnly ? copy.exitOnly : row.symbol === undefined ? undefined : row.rateName}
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
    />
  )
}

const Placeholder = () => (
  <HoldingRow
    icon={<SkeletonBlock width={COIN} height={COIN} radius={COIN / 2} />}
    title={<SkeletonBlock width={48} height={14} />}
    subtitle={<SkeletonBlock width={110} height={12} />}
    value={<SkeletonBlock width={56} height={14} />}
  />
)

/** "You're earning on": each Savings line's asset, yield, worth and rate. */
export function SavingsHoldings() {
  const { savingsLine, device, page } = useSession()
  const savings = useStore(savingsLine)
  const hidden = useStore(device, (s) => s.hideBalances)
  const rows = selectHoldingRows(savings, page.config.holdingCopy)
  return (
    <section
      className={styles.card}
      data-testid="savings-holdings"
      data-hydrated={rows.length > 0 || undefined}
      aria-busy={rows.length === 0}
    >
      <h3>{copy.earningOn}</h3>
      {rows.length > 0 ? (
        rows.map((row) => <Row key={row.id} row={row} hidden={hidden} />)
      ) : (
        <Shimmer className={styles.rows}>
          {(savings.lines.length > 0 ? savings.lines : [undefined]).map((_, i) => (
            <Placeholder key={i} />
          ))}
        </Shimmer>
      )}
    </section>
  )
}
