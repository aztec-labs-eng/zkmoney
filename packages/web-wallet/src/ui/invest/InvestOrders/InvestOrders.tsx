import { ActivityListRow } from "@obsidion/web-ds"
import type { MoveItem } from "@obsidion/front-core"
import copy from "@obsidion/wallet-features/invest/InvestOrders/InvestOrders.copy"
import { useActivityHost } from "../../activity/ActivityDetailHost/ActivityDetailHost"
import { rowTimestamp } from "../../parts/format"
import styles from "./InvestOrders.module.css"

/** One order's row. An order that waits past the relayer's patience offers its way out. */
export function InvestOrderRow({ item, now }: { item: MoveItem; now: number }) {
  const host = useActivityHost()
  const row = host.orderRow(item)
  if (!row) return null
  const exit = host.moveExit(item)
  const line = [row.waiting, row.detail].filter(Boolean).join(" ")
  return (
    <ActivityListRow
      counterparty={row.title}
      timestamp={`${line} · ${rowTimestamp(item.move.startTime, now)}`}
      amount={row.amount}
      avatarIcon={row.side === "buy" ? "arrow-down-line" : "arrow-right-up-line"}
      className={styles.row}
      actions={
        exit?.offer === "recover"
          ? [{ title: copy.recover, actionStyle: "gradient", onClick: exit.start }]
          : undefined
      }
      onClick={() => host.open({ kind: "savings", id: item.id })}
      ariaLabel={row.title}
    />
  )
}

/** An asset's orders that still run, under its card. Nothing while it has none. */
export function InvestOrders({ asset, now }: { asset: string; now: number }) {
  const { feed, orderRow } = useActivityHost()
  const open = feed.items.filter(
    (item): item is MoveItem =>
      item.kind === "move" &&
      item.trade === true &&
      item.move.holdingId === asset &&
      orderRow(item)?.open === true,
  )
  if (open.length === 0) return null
  return (
    <section className={styles.orders} aria-label={copy.list} data-testid="invest-orders">
      {open.map((item) => (
        <InvestOrderRow key={item.id} item={item} now={now} />
      ))}
    </section>
  )
}
