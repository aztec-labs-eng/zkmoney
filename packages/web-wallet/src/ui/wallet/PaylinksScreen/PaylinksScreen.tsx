import { useNavigate } from "react-router-dom"
import {
  ActivityFeedRow,
  ActivityFeedSkeleton,
  EmptyState,
  PageHeader,
  PillButton,
  type TransactionRowAction,
  RowGroup,
} from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import { localDay } from "@obsidion/wallet-features/dateLabels"
import { useSession } from "../../../session/session"
import { fmt } from "../../../lib/fmt"
import {
  ActivityDetailHost,
  useActivityHost,
  type ActivityHost,
} from "../../activity/ActivityDetailHost/ActivityDetailHost"
import rowCopy from "@obsidion/wallet-features/activityRow.copy"
import entryCopy from "@obsidion/wallet-features/activity/ActivityFeedEntry/ActivityFeedEntry.copy"
import { rowTimestamp } from "../../parts/format"
import { useCompactLayout } from "../../parts/usePhoneLayout"
import { rowView, type RowItem } from "../../parts/activityView"
import { isOutstandingLink } from "@obsidion/wallet-features/flows/paylink/unclaimedLink"
import { paylinkRowShareUrl } from "@obsidion/wallet-features/flows/shortLinks"
import { NEW_LINK_PATH, newLinkOpenedFrom } from "../../paylink/NewLinkScreen/NewLinkScreen"
import { PAYLINKS_PATH } from "../../shell/navPaths"
import copy from "@obsidion/wallet-features/activity/PaylinksScreen/PaylinksScreen.copy"
import styles from "./PaylinksScreen.module.css"

/** The links the user sent that still hold their funds, each with its cancel or reclaim and its link. */
export function PaylinksScreen() {
  return (
    <ActivityDetailHost>
      <Paylinks />
    </ActivityDetailHost>
  )
}

function Paylinks() {
  const navigate = useNavigate()
  const host = useActivityHost()
  const compact = useCompactLayout()
  const now = useStore(useSession().page.wallClock)
  const { feed } = host
  const links = feed.items.filter(isOutstandingLink) as RowItem[]

  return (
    <div className={styles.page} data-testid="paylinks">
      <PageHeader
        title={copy.title}
        trailing={
          <PillButton
            label={copy.newPaylink}
            trailingIcon="plus"
            size="md"
            onClick={() => navigate(NEW_LINK_PATH, newLinkOpenedFrom(PAYLINKS_PATH))}
          />
        }
      />
      {!feed.hydrated && <ActivityFeedSkeleton rows={2} label={false} />}
      {feed.hydrated && links.length === 0 && (
        <EmptyState icon="link" title={copy.emptyTitle} body={copy.emptyBody} />
      )}
      {feed.hydrated && links.length > 0 && (
        <RowGroup ariaLabel={copy.label}>
          {links.map((item) => (
            <PaylinkEntry key={item.id} item={item} host={host} phone={compact} now={now} />
          ))}
        </RowGroup>
      )}
    </div>
  )
}

/** One unclaimed link: Cancel takes its escrow back, Copy link hands it out again. */
export function PaylinkEntry({
  item,
  host,
  phone,
  now,
}: {
  item: RowItem
  host: Pick<
    ActivityHost,
    "linkRecovery" | "copyLink" | "copiedLinkId" | "links" | "network" | "open"
  >
  /** The phone layout, which the compact width takes too: the actions sit under the row. */
  phone: boolean
  /** The Page's clock, which dates the row. */
  now: number
}) {
  const row = rowView(item, localDay(now))
  const actions: TransactionRowAction[] = [
    ...(row.creatorAction
      ? [
          {
            title:
              row.creatorAction === "reclaim" ? rowCopy.action.reclaim : rowCopy.action.cancelLink,
            onClick: () => host.linkRecovery(item),
          },
        ]
      : []),
    ...(row.canShare && row.paylink
      ? [
          {
            title: host.copiedLinkId === row.id ? rowCopy.action.copied : rowCopy.action.copyLink,
            actionStyle: "gradient" as const,
            onClick: () =>
              host.copyLink(row.id, paylinkRowShareUrl(host.links, row.paylink!, host.network)),
          },
        ]
      : []),
  ]
  return (
    <ActivityFeedRow
      title={(item.kind === "link" && item.link.memo?.trim()) || entryCopy.title.paylink}
      subtitle={fmt(entryCopy.withTime, {
        status: row.statusLabel ?? "",
        time: rowTimestamp(item.ts, now),
      })}
      amount={row.amount.replace(/^[+-]/, "")}
      icon="link"
      actions={phone ? actions : []}
      trailingActions={phone ? undefined : actions}
      onClick={() => host.open({ kind: "tx", item })}
      ariaLabel={rowCopy.aria.transaction}
    />
  )
}
