import { useNavigate } from "react-router-dom"
import { ActivityFeedSkeleton, RowGroup, Section, SectionHeader } from "@obsidion/web-ds"
import { UNREAD } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { selectInvestPreview } from "@obsidion/wallet-features/flows/invest/assetActivity"
import { assetSymbol } from "@obsidion/wallet-features/flows/token/assetUnits"
import copy from "@obsidion/wallet-features/activity/AssetActivity/AssetActivity.copy"
import { useSession } from "../../../session/session"
import { ACTIVITY_PATH } from "../../shell/navPaths"
import { AssetActivityEntry } from "../AssetActivity/AssetActivity"
import { useActivityHost } from "../ActivityDetailHost/ActivityDetailHost"

/** The rows the preview shows before View all. */
const PREVIEW_ROWS = 3

/**
 * The Investments overview's newest activity across its assets as one card, what still runs first.
 * View all opens Activity filtered to the asset when there is one, else all of Activity, which
 * lists every asset's. A skeleton while unread; nothing once read with no row.
 */
export function InvestActivity() {
  const navigate = useNavigate()
  const { page } = useSession()
  const { feed } = useActivityHost()
  const now = useStore(page.wallClock)
  const assets = useStore(page.chain.spotAssets)
  const prices = useStore(page.spotPrices)
  const preview = (grid?: Parameters<typeof selectInvestPreview>[0]["grid"]) =>
    selectInvestPreview({
      feed,
      assets,
      prices,
      symbolOf: (id) => assetSymbol(page.config.investCopy, id),
      grid,
      now,
      limit: PREVIEW_ROWS,
    })
  // The slot grid times a deposit on its way: read only while one is.
  const coming = !!preview()?.some((row) => row.kind === "deposit" && row.status === "pending")
  const grid = useStore(coming ? page.slotGrid : UNREAD)
  const rows = preview(grid.status === "ready" ? grid.value : undefined)
  if (rows?.length === 0) return null
  const [only] = assets.status === "ready" && assets.value.length === 1 ? assets.value : []
  const viewAll = only ? `${ACTIVITY_PATH}?asset=${encodeURIComponent(only.id)}` : ACTIVITY_PATH
  return (
    <Section>
      <SectionHeader
        title={copy.title}
        action={rows ? { label: copy.viewAll, onClick: () => navigate(viewAll) } : undefined}
      />
      {!rows ? (
        <ActivityFeedSkeleton rows={PREVIEW_ROWS} label={false} />
      ) : (
        <RowGroup testId="invest-activity">
          {rows.map((row) => (
            <AssetActivityEntry key={row.item.id} row={row} now={now} />
          ))}
        </RowGroup>
      )}
    </Section>
  )
}
