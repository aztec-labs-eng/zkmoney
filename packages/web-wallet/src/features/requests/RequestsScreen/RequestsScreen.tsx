import { useNavigate } from "react-router-dom"
import { selectRequests } from "@obsidion/front-core"
import {
  ActivityFeedSkeleton,
  CountBadge,
  EmptyState,
  PageHeader,
  PillButton,
  SectionHeader,
} from "@obsidion/web-ds"
import {
  ActivityDetailHost,
  useActivityHost,
} from "../../../ui/activity/ActivityDetailHost/ActivityDetailHost"
import { ActivityRow } from "../../../ui/activity/ActivityRow/ActivityRow"
import { RequestFeedEntry } from "../../../ui/activity/ActivityFeedEntry/ActivityFeedEntry"
import { NonContactRequestsEntry } from "../NonContactRequestsScreen"
import { RequestsUnavailableNotice } from "../RequestsUnavailableNotice/RequestsUnavailableNotice"
import copy from "@obsidion/wallet-features/requests/RequestsScreen/RequestsScreen.copy"
import { useNonContactRequests } from "../useNonContactRequests"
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
  const { feed } = useActivityHost()
  const others = useNonContactRequests().requests.length
  const { sent, received, receivedCount } = selectRequests(feed, others)
  const { hydrated } = feed
  const nothing =
    received.length === 0 && others === 0 && sent.length === 0 && !feed.requestsUnavailable

  return (
    <div className={styles.page} data-testid="requests">
      <PageHeader
        title={copy.title}
        trailing={
          <PillButton
            label={copy.newRequest}
            trailingIcon="add-large-line"
            size="md"
            onClick={() => navigate("/receive")}
          />
        }
      />
      {!hydrated && <ActivityFeedSkeleton rows={3} label={false} />}
      {hydrated && nothing && (
        <EmptyState icon={EMPTY_ICON} title={copy.emptyTitle} body={copy.emptyBody} />
      )}
      {hydrated && !nothing && (
        <>
          <section className={styles.section} aria-label={copy.received}>
            <SectionHeader
              title={copy.received}
              as="h3"
              tone="muted"
              accessory={<CountBadge count={receivedCount} size="sm" tone="neutral" />}
            />
            {feed.requestsUnavailable && <RequestsUnavailableNotice />}
            <div className={styles.list}>
              {received.map((item) =>
                item.kind === "request" ? (
                  <RequestFeedEntry key={item.id} item={item} />
                ) : (
                  <ActivityRow key={item.id} item={item} />
                ),
              )}
              <NonContactRequestsEntry title={copy.notInContacts} />
              {received.length === 0 && others === 0 && (
                <EmptyState icon={EMPTY_ICON} body={copy.emptyReceived} />
              )}
            </div>
          </section>
          <section className={styles.section} aria-label={copy.sent}>
            <SectionHeader
              title={copy.sent}
              as="h3"
              tone="muted"
              accessory={<CountBadge count={sent.length} size="sm" tone="neutral" />}
            />
            <div className={styles.list}>
              {sent.map((item) =>
                item.kind === "request" ? (
                  <RequestFeedEntry key={item.id} item={item} />
                ) : (
                  <ActivityRow key={item.id} item={item} />
                ),
              )}
              {sent.length === 0 && <EmptyState icon={EMPTY_ICON} body={copy.emptySent} />}
            </div>
          </section>
        </>
      )}
    </div>
  )
}
