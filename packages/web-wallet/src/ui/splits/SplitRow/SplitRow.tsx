import { useNavigate } from "react-router-dom"
import { ActivityFeedRow } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import { localDay } from "@obsidion/wallet-features/dateLabels"
import type { SplitEntry } from "@obsidion/wallet-features/splits/splitFeed"
import linkCopy from "@obsidion/wallet-features/splits/RequestLinkScreen/RequestLinkScreen.copy"
import copy from "@obsidion/wallet-features/splits/SplitScreen/SplitScreen.copy"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { requestAmountText } from "../../parts/activityView"
import rowCopy from "../../parts/ActivityRow.copy"
import { rowTimestamp } from "../../parts/format"

/**
 * A split in the feed: one row for all its unpaid shares, which opens the split's page. It is laid
 * out as a request link's row, with how many have paid before the time.
 */
export function SplitRow({ entry }: { entry: SplitEntry }) {
  const navigate = useNavigate()
  const today = useStore(useSession().page.wallClock, localDay)
  const time = rowTimestamp(entry.ts, today)
  return (
    <ActivityFeedRow
      title={entry.note || (entry.request ? linkCopy.untitled : copy.untitled)}
      subtitle={
        entry.count === undefined || entry.request
          ? time
          : fmt(copy.paidCountAt, { paid: entry.paidCount ?? 0, count: entry.count, time })
      }
      amount={requestAmountText(entry.amount, "+", !!entry.request).replace(/^\+/, "")}
      icon="link"
      onClick={() => navigate(`/splits/${entry.index}`)}
      ariaLabel={entry.request ? rowCopy.aria.requestLink : rowCopy.aria.split}
      leaving={entry.going}
    />
  )
}
