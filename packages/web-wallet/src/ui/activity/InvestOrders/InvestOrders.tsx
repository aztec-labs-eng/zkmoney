import type { FeedItem, MoveItem } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { localDay } from "@obsidion/wallet-features/dateLabels"
import copy from "@obsidion/wallet-features/invest/InvestOrders/InvestOrders.copy"
import { useSession } from "../../../session/session"
import { InvestOrderRow } from "../InvestOrderRow/InvestOrderRow"
import { useActivityHost } from "../ActivityDetailHost/ActivityDetailHost"
import styles from "./InvestOrders.module.css"

/** A trade's row in the host's words: its detail on a press, and its way out while it has one. */
export function InvestOrderEntry({ item, now }: { item: MoveItem; now: number }) {
  const host = useActivityHost()
  const row = host.orderRow(item)
  if (!row) return null
  const exit = host.moveExit(item)
  return (
    <InvestOrderRow
      row={row}
      startTime={item.move.startTime}
      now={now}
      onRecover={exit?.offer === "recover" ? exit.start : undefined}
      onOpen={() => host.open({ kind: "savings", id: item.id })}
    />
  )
}

/** Whether `item` is a trade whose order still runs. */
export const isOpenOrder = (
  item: FeedItem,
  orderRow: (item: MoveItem) => { open: boolean } | undefined,
): item is MoveItem => item.kind === "move" && item.trade === true && orderRow(item)?.open === true

/** An asset's orders that still run, atop its activity. Nothing while it has none. */
export function InvestOrders({ open }: { open: readonly MoveItem[] }) {
  const today = useStore(useSession().page.wallClock, localDay)
  if (open.length === 0) return null
  return (
    <section className={styles.orders} aria-label={copy.list} data-testid="invest-orders">
      {open.map((item) => (
        <InvestOrderEntry key={item.id} item={item} now={today} />
      ))}
    </section>
  )
}
