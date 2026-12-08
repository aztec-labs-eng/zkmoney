import { HoldingRow, Shimmer, SkeletonBlock } from "@zkmoney/design-system"
import { useStore } from "@zkmoney/front-core/react"
import { useSession } from "../../../session/session"
import { COIN, HoldingLineRow } from "../HoldingLineRow/HoldingLineRow"
import { selectHoldingRows } from "@zkmoney/front-core"
import copy from "@zkmoney/wallet-features/savings/SavingsHoldings/SavingsHoldings.copy"
import styles from "./SavingsHoldings.module.css"

const Placeholder = () => (
  <HoldingRow
    icon={<SkeletonBlock width={COIN} height={COIN} radius={COIN / 2} />}
    title={<SkeletonBlock width={48} height={14} />}
    subtitle={<SkeletonBlock width={110} height={12} />}
    value={<SkeletonBlock width={56} height={14} />}
  />
)

/** "You're earning on": each Savings line's asset, yield, worth and rate; a row opens its details. */
export function SavingsHoldings({
  onOpen,
  vaultSwapping,
}: {
  onOpen: (holdingId: string) => void
  vaultSwapping: ReadonlyMap<string, bigint>
}) {
  const { savingsLine, device, page } = useSession()
  const savings = useStore(savingsLine)
  const hidden = useStore(device, (s) => s.hideBalances)
  const rows = selectHoldingRows(savings, page.config.holdingCopy, vaultSwapping)
  return (
    <section
      className={styles.card}
      data-testid="savings-holdings"
      data-hydrated={rows.length > 0 || undefined}
      aria-busy={rows.length === 0}
    >
      <h3>{copy.earningOn}</h3>
      {rows.length > 0 ? (
        rows.map((row) => (
          <HoldingLineRow key={row.id} row={row} hidden={hidden} onClick={() => onOpen(row.id)} />
        ))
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
