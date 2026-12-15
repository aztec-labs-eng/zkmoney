import { useNavigate } from "react-router-dom"
import { selectRequestRows } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import {
  ActivityFeedSkeleton,
  CountBadge,
  EmptyState,
  PageHeader,
  PillButton,
  Section,
  SectionHeader,
  RowGroup,
} from "@obsidion/web-ds"
import {
  ActivityDetailHost,
  useActivityHost,
} from "../../../ui/activity/ActivityDetailHost/ActivityDetailHost"
import { ActivityRow } from "../../../ui/activity/ActivityRow/ActivityRow"
import { RequestFeedEntry } from "../../../ui/activity/ActivityFeedEntry/ActivityFeedEntry"
import {
  NonContactRequestsEntry,
  useNonContactInbox,
} from "../../requests/NonContactRequestsScreen"
import { useActivationFirst } from "../../shell/useActivationFirst"
import { RequestsUnavailableNotice } from "../../requests/RequestsUnavailableNotice/RequestsUnavailableNotice"
import copy from "@obsidion/wallet-features/activity/RequestsScreen/RequestsScreen.copy"
import { useSplits } from "@obsidion/wallet-features/flows/splits/useSplits"
import { useCancellingSplits } from "@obsidion/wallet-features/flows/splits/useCancellingSplits"
import { withSplitEntries } from "@obsidion/wallet-features/splits/splitFeed"
import { useSession } from "../../../session/session"
import { SplitRow } from "../../splits/SplitRow/SplitRow"
import styles from "./RequestsScreen.module.css"

/**
 * Unpaid requests in one place, in two groups: Received holds those made to you, with requests
 * from people outside your contacts behind their own entry; Sent holds the ones you made.
 */
const EMPTY_ICON = "arrow-up-down-line"

export function RequestsScreen() {
  return (
    <ActivityDetailHost>
      <Requests />
    </ActivityDetailHost>
  )
}

function Requests() {
  const navigate = useNavigate()
  const activationFirst = useActivationFirst()
  const { feed } = useActivityHost()
  const others = useNonContactInbox().requests.length
  const session = useSession()
  const splits = useSplits(session).records
  // The second clock runs only while a cancelled request's row is still going.
  const now = useStore(session.page.seconds, (s) => (feed.cancelled.length > 0 ? s : 0))
  const { sent, received, leaving } = selectRequestRows(feed, now)
  // A split's unpaid shares list as one entry, which opens the split.
  const receivedListed = withSplitEntries(received, splits)
  // A split being cancelled no longer lists its shares: its row stays while the cancel publishes.
  const cancelling = useCancellingSplits(session, splits)
  const sentListed = [...withSplitEntries(sent, splits), ...cancelling].sort((a, b) => b.ts - a.ts)
  const sentCount = sent.length - leaving.size
  const { hydrated } = feed
  const nothing =
    received.length === 0 && others === 0 && sentListed.length === 0 && !feed.requestsUnavailable

  return (
    <div className={styles.page} data-testid="requests">
      <PageHeader
        title={copy.title}
        trailing={
          <PillButton
            label={copy.newRequest}
            trailingIcon="plus"
            size="md"
            onClick={() => activationFirst(() => navigate("/receive"))}
          />
        }
      />
      {!hydrated && <ActivityFeedSkeleton rows={3} label={false} />}
      {hydrated && nothing && (
        <EmptyState icon={EMPTY_ICON} title={copy.emptyTitle} body={copy.emptyBody} />
      )}
      {hydrated && !nothing && (
        <>
          <Section aria-label={copy.received}>
            <SectionHeader
              title={copy.received}
              as="h3"
              tone="muted"
              accessory={<CountBadge count={received.length} size="sm" tone="neutral" />}
            />
            {feed.requestsUnavailable && <RequestsUnavailableNotice />}
            <RowGroup>
              {receivedListed.map((item) =>
                item.kind === "split" ? (
                  <SplitRow key={item.id} entry={item} />
                ) : item.kind === "request" ? (
                  <RequestFeedEntry key={item.id} item={item} />
                ) : (
                  <ActivityRow key={item.id} item={item} />
                ),
              )}
              <NonContactRequestsEntry title={copy.notInContacts} />
            </RowGroup>
            {received.length === 0 && others === 0 && <EmptyState body={copy.emptyReceived} />}
          </Section>
          <Section aria-label={copy.sent}>
            <SectionHeader
              title={copy.sent}
              as="h3"
              tone="muted"
              accessory={<CountBadge count={sentCount} size="sm" tone="neutral" />}
            />
            <RowGroup>
              {sentListed.map((item) =>
                item.kind === "split" ? (
                  <SplitRow key={item.id} entry={item} />
                ) : item.kind === "request" ? (
                  <RequestFeedEntry key={item.id} item={item} leaving={leaving.has(item.id)} />
                ) : (
                  <ActivityRow key={item.id} item={item} />
                ),
              )}
            </RowGroup>
            {sentListed.length === 0 && <EmptyState body={copy.emptySent} />}
          </Section>
        </>
      )}
    </div>
  )
}
