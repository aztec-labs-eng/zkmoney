import type { MoveItem } from "@obsidion/front-core"
import { InvestOrderRow } from "../InvestOrderRow/InvestOrderRow"
import { useActivityHost } from "../ActivityDetailHost/ActivityDetailHost"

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
