/** The transactions sheet over the wallet's activity feed. */
import { useMemo } from "react"
import { transferPages, mergedRows, type TransferPages, type FeedItem } from "@obsidion/front-core"
import { formatDateLabel, localDay } from "@obsidion/wallet-features/dateLabels"
import { useStore } from "@obsidion/front-core/react"
import { useSession } from "../../../session/session"
import { ActivityDetailHost, useActivityHost } from "../ActivityDetailHost/ActivityDetailHost"
import { PageEnd, pagedItems } from "../../parts/pagedRows/pagedRows"
import { ActivityRow } from "../ActivityRow/ActivityRow"
import { TransactionsSheet, type TransactionGroup } from "../../cutover/TransactionsSheet"

/** Newest-first items under their day label. */
export function groupByDay(items: readonly FeedItem[], now: number): TransactionGroup[] {
  const groups = new Map<string, FeedItem[]>()
  for (const item of items) {
    const label = formatDateLabel(item.ts, now)
    groups.set(label, [...(groups.get(label) ?? []), item])
  }
  return [...groups].map(([label, rows]) => ({
    label,
    rows: rows.map((item) => <ActivityRow key={item.id} item={item} />),
  }))
}

export function ChooseTransactions({ onClose }: { onClose: () => void }) {
  const { transfers, reads } = useSession()
  const pages = useMemo(() => transferPages(transfers), [transfers])
  // A paid link's row dates it, wherever the row sits.
  const rows = useMemo(
    () => mergedRows([pages.rows, reads.paying, reads.transfers]),
    [pages, reads],
  )
  return (
    <ActivityDetailHost rows={rows}>
      <Transactions pages={pages} onClose={onClose} />
    </ActivityDetailHost>
  )
}

function Transactions({ pages, onClose }: { pages: TransferPages; onClose: () => void }) {
  const { feed } = useActivityHost()
  const page = useStore(pages.rows)
  const today = useStore(useSession().page.wallClock, localDay)
  return (
    <TransactionsSheet
      groups={groupByDay(pagedItems(feed.items, page), today)}
      hydrated={feed.hydrated}
      end={page.complete ? undefined : <PageEnd key={page.records.length} onReach={pages.more} />}
      onClose={onClose}
    />
  )
}
