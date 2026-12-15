import { ActivityListRow } from "@obsidion/web-ds"
import type { InvestOrderRow as OrderRow } from "@obsidion/wallet-features/flows/invest/investTrade"
import copy from "@obsidion/wallet-features/invest/InvestOrders/InvestOrders.copy"
import { rowTimestamp } from "../../parts/format"
import styles from "./InvestOrderRow.module.css"

/** One order's row. An order that waits past the relayer's patience offers its way out. */
export function InvestOrderRow({
  row,
  startTime,
  now,
  onRecover,
  onOpen,
}: {
  row: OrderRow
  startTime: number
  /** Which day reads as today. */
  now: number
  /** Set while the order can be sent to an Ethereum address in place of its route. */
  onRecover?: () => void
  onOpen: () => void
}) {
  const line = [row.waiting, row.detail].filter(Boolean).join(" ")
  return (
    <ActivityListRow
      counterparty={row.title}
      timestamp={`${line} · ${rowTimestamp(startTime, now)}`}
      amount={row.amount}
      avatarIcon={row.side === "buy" ? "plus" : "minus"}
      className={styles.row}
      actions={
        onRecover
          ? [{ title: copy.recover, actionStyle: "gradient", onClick: onRecover }]
          : undefined
      }
      onClick={onOpen}
      ariaLabel={row.title}
    />
  )
}
