import { useNavigate } from "react-router-dom"
import { ActivityListRow } from "@obsidion/web-ds"
import type { SplitEntry } from "@obsidion/wallet-features/splits/splitFeed"
import copy from "@obsidion/wallet-features/splits/SplitScreen/SplitScreen.copy"
import { fmt } from "../../../lib/fmt"
import { requestAmountText } from "../../parts/activityView"
import rowCopy from "../../parts/ActivityRow.copy"
import { rowTimestamp } from "../../parts/format"

/** A split in the feed: one row for all its unpaid shares, which opens the split's page. */
export function SplitRow({ entry }: { entry: SplitEntry }) {
  const navigate = useNavigate()
  return (
    <ActivityListRow
      counterparty={entry.note || copy.untitled}
      counterpartyBadge={
        entry.count === undefined
          ? undefined
          : fmt(copy.paidCount, { paid: entry.paidCount ?? 0, count: entry.count })
      }
      timestamp={rowTimestamp(entry.ts)}
      amount={requestAmountText(entry.amount, "+", false)}
      statusLabel={rowCopy.status.unpaid}
      avatarIcon="calculator"
      onClick={() => navigate(`/splits/${entry.index}`)}
    />
  )
}
