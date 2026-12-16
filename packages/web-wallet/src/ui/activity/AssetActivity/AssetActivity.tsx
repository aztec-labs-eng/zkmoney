import { useNavigate } from "react-router-dom"
import { ActivityFeedGroup, ActivityFeedRow, Section, SectionHeader } from "@obsidion/web-ds"
import { UNREAD, type InvestLineFigures } from "@obsidion/front-core"
import { NO_FILTERS, selectActivity } from "@obsidion/wallet-features/flows/activity/activityView"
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

const ICON = {
  deposit: "arrow-down-line",
  withdraw: "arrow-right-up-line",
  buy: "arrow-left-right-fill",
  sell: "arrow-left-right-fill",
} as const

const TONE = { deposit: "in", withdraw: "out", buy: "move", sell: "move" } as const

/** One row of the asset's activity: its detail opens on a press. */
function AssetActivityEntry({ row, now }: { row: AssetActivityRow; now: number }) {
  const { open } = useRowBehavior(row.item)
  const { kind, status, arriving, estimate } = row
  const subtitle = arriving
    ? arriving.at === undefined
      ? copy.arrivingSoon
      : fmt(copy.arriving, { time: formatTimeLabel(arriving.at) })
    : status === "unrun"
    ? copy.unrun
    : status === "recovered"
    ? fmt(copy.recovered, { date: rowDateLabel(row.ts, now) })
    : rowDateLabel(row.ts, now)
  const approx = (amount: string, of: "figure" | "usd") =>
    estimate === of ? fmt(copy.estimate, { amount }) : amount
  const figure = row.figure === undefined ? undefined : approx(row.figure, "figure")
  const usd = row.usd === undefined ? undefined : approx(row.usd, "usd")
  return (
    <ActivityFeedRow
      title={copy.kind[kind]}
      subtitle={subtitle}
      amount={`${row.sign}${figure ?? usd ?? ""}`}
      amountTone={
        status === "pending" || status === "unrun" || status === "recovered"
          ? "muted"
          : status === "failed"
          ? "failed"
          : row.sign === "+"
          ? "in"
          : "out"
      }
      amountDetail={figure === undefined ? undefined : usd}
      icon={ICON[kind]}
      tone={TONE[kind]}
      badge={status === "pending" ? "progress" : status === "unrun" ? "waiting" : undefined}
      badgeLabel={
        status === "pending" ? copy.inProgress : status === "unrun" ? copy.unrun : undefined
      }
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
  const { feed, savingsEta } = useActivityHost()
  const now = useStore(page.wallClock)
  const { asset } = line
  const symbol = assetSymbol(page.config.investCopy, asset.id)
  const items = selectActivity(feed, feed.items, { ...NO_FILTERS, asset: asset.id }, now, [
    asset,
  ]).items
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
    orderEta: (item) => savingsEta(item.move, item.burn),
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
        <ActivityFeedGroup testId="asset-activity">
          {rows.map((row) => (
            <AssetActivityEntry key={row.item.id} row={row} now={now} />
          ))}
        </ActivityFeedGroup>
      )}
    </Section>
  )
}
