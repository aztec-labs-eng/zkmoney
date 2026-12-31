import { useNavigate } from "react-router-dom"
import { ActivityFeedRow, RowGroup, Section, SectionHeader } from "@obsidion/web-ds"
import { UNREAD, type InvestLineFigures } from "@obsidion/front-core"
import { NO_FILTERS } from "@obsidion/wallet-features/activity/activityFilters"
import { selectActivity } from "@obsidion/wallet-features/flows/activity/activityView"
import {
  selectAssetActivity,
  type AssetActivityRow,
} from "@obsidion/wallet-features/flows/invest/assetActivity"
import { assetSymbol } from "@obsidion/wallet-features/flows/token/assetUnits"
import { formatTimeLabel, rowDateLabel } from "@obsidion/wallet-features/dateLabels"
import { useStore } from "@obsidion/front-core/react"
import copy from "@obsidion/wallet-features/activity/AssetActivity/AssetActivity.copy"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { ACTIVITY_PATH } from "../../shell/navPaths"
import { useActivityHost } from "../ActivityDetailHost/ActivityDetailHost"
import { useRowBehavior } from "../ActivityRow/ActivityRow"

/** The rows the preview shows before View all. */
const PREVIEW_ROWS = 3

const ICON = { deposit: "arrow-down", withdraw: "arrow-up-right" } as const

/** One row of the asset's activity: its detail opens on a press. */
export function AssetActivityEntry({ row, now }: { row: AssetActivityRow; now: number }) {
  const { open } = useRowBehavior(row.item)
  const { kind, status, arriving } = row
  const subtitle = arriving
    ? arriving.at === undefined
      ? copy.arrivingSoon
      : fmt(copy.arriving, { time: formatTimeLabel(arriving.at) })
    : status === "recovered"
    ? fmt(copy.recovered, { date: rowDateLabel(row.ts, now) })
    : rowDateLabel(row.ts, now)
  return (
    <ActivityFeedRow
      title={copy.kind[kind]}
      subtitle={subtitle}
      amount={`${row.sign}${row.figure}`}
      amountTone={
        status === "pending" || status === "recovered"
          ? "muted"
          : status === "failed"
          ? "failed"
          : kind === "deposit"
          ? "in"
          : "out"
      }
      amountDetail={row.usd}
      icon={ICON[kind]}
      badge={status === "pending" ? "progress" : undefined}
      badgeLabel={status === "pending" ? copy.inProgress : undefined}
      onClick={open}
      ariaLabel={`${copy.kind[kind]}, ${subtitle}`}
      testId="asset-activity-row"
    />
  )
}

/**
 * An investing asset's newest activity as one card, what still runs first, with View all opening
 * Activity filtered to it. Shows nothing once the feed is read and holds no row of the asset.
 */
export function AssetActivity({ line }: { line: InvestLineFigures }) {
  const navigate = useNavigate()
  const { page } = useSession()
  const { feed } = useActivityHost()
  const now = useStore(page.wallClock)
  const { asset } = line
  const symbol = assetSymbol(page.config.investCopy, asset.id)
  const items = selectActivity(feed, feed.items, { ...NO_FILTERS, asset: asset.id }, now, {
    status: "ready",
    assets: [asset],
  }).items
  // The slot grid times a deposit on its way: read only while one is.
  const coming = items.some((item) => item.kind === "deposit" && item.pending)
  const grid = useStore(coming ? page.slotGrid : UNREAD)
  const rows = selectAssetActivity({
    items,
    asset: { decimals: asset.decimals, symbol },
    price: line.price,
    grid: grid.status === "ready" ? grid.value : undefined,
    now,
    limit: PREVIEW_ROWS,
  })
  if (feed.hydrated && rows.length === 0) return null
  return (
    <Section>
      <SectionHeader
        title={copy.title}
        action={
          feed.hydrated
            ? {
                label: copy.viewAll,
                onClick: () => navigate(`${ACTIVITY_PATH}?asset=${encodeURIComponent(asset.id)}`),
              }
            : undefined
        }
      />
      {rows.length > 0 && (
        <RowGroup testId="asset-activity">
          {rows.map((row) => (
            <AssetActivityEntry key={row.item.id} row={row} now={now} />
          ))}
        </RowGroup>
      )}
    </Section>
  )
}
