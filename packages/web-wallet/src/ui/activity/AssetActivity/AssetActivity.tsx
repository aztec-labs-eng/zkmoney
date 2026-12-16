import { useNavigate } from "react-router-dom"
import { Section, SectionHeader } from "@obsidion/web-ds"
import type { SpotAsset } from "@obsidion/front-core"
import { NO_FILTERS, selectActivity } from "@obsidion/wallet-features/flows/activity/activityView"
import { useStore } from "@obsidion/front-core/react"
import copy from "@obsidion/wallet-features/activity/AssetActivity/AssetActivity.copy"
import { useSession } from "../../../session/session"
import { ACTIVITY_PATH } from "../../shell/navPaths"
import { useActivityHost } from "../ActivityDetailHost/ActivityDetailHost"
import { ActivityFeedEntry } from "../ActivityFeedEntry/ActivityFeedEntry"
import { InvestOrders, isOpenOrder } from "../InvestOrders/InvestOrders"
import { useVaultFaces } from "../../savings/vaultFaces"
import styles from "./AssetActivity.module.css"

/** The rows the preview shows before View all. */
const PREVIEW_ROWS = 3

/**
 * An investing asset's Activity: its orders that still run, then its newest other rows, with View
 * all opening Activity filtered to it.
 */
export function AssetActivity({ asset }: { asset: Pick<SpotAsset, "id" | "held"> }) {
  const navigate = useNavigate()
  const { page } = useSession()
  const { feed, orderRow } = useActivityHost()
  const vaultNames = useVaultFaces()
  const now = useStore(page.wallClock)
  const rows = selectActivity(feed, feed.items, { ...NO_FILTERS, asset: asset.id }, now, [
    asset,
  ]).items
  const open = rows.flatMap((item) => (isOpenOrder(item, orderRow) ? [item] : []))
  const rest = rows.filter((item) => !isOpenOrder(item, orderRow))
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
      <InvestOrders open={open} />
      <div className={styles.rows}>
        {rest.slice(0, PREVIEW_ROWS).map((item) => (
          <ActivityFeedEntry
            key={item.id}
            item={item}
            source={{ vaults: vaultNames, config: page.config, ensNames: page.chain.ensName }}
          />
        ))}
      </div>
    </Section>
  )
}
