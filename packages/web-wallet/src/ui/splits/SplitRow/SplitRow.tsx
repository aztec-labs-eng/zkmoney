import { useNavigate } from "react-router-dom"
import { ActivityListRow } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import { localDay } from "@obsidion/wallet-features/dateLabels"
import type { SplitEntry } from "@obsidion/wallet-features/splits/splitFeed"
import copy from "@obsidion/wallet-features/splits/SplitScreen/SplitScreen.copy"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { requestAmountText } from "../../parts/activityView"
import rowCopy from "../../parts/ActivityRow.copy"
import { rowTimestamp } from "../../parts/format"

/** A split in the feed: one row for all its unpaid shares, which opens the split's page. */
export function SplitRow({ entry }: { entry: SplitEntry }) {
  const navigate = useNavigate()
  const today = useStore(useSession().page.wallClock, localDay)
  return (
    <ActivityListRow
      counterparty={entry.note || copy.untitled}
      counterpartyBadge={
        entry.count === undefined
          ? undefined
          : fmt(copy.paidCount, { paid: entry.paidCount ?? 0, count: entry.count })
      }
      timestamp={rowTimestamp(entry.ts, today)}
      amount={requestAmountText(entry.amount, "+", false)}
      statusLabel={rowCopy.status.unpaid}
      avatarIcon="calculator"
      onClick={() => navigate(`/splits/${entry.index}`)}
    />
  )
}
