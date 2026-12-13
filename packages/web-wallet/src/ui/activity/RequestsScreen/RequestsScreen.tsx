import { useNavigate } from "react-router-dom"
import { selectRequests } from "@obsidion/front-core"
import {
  ActivityFeedSkeleton,
  CountBadge,
  EmptyState,
  PageHeader,
  PillButton,
  Section,
  SectionHeader,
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
import { useNameClaimPending } from "@obsidion/wallet-features/flows/registration/useOpenRegistration"
import { useActivationFirst } from "../../shell/useActivationFirst"
import { RequestsUnavailableNotice } from "../../requests/RequestsUnavailableNotice/RequestsUnavailableNotice"
import copy from "@obsidion/wallet-features/activity/RequestsScreen/RequestsScreen.copy"
import { useSplits } from "@obsidion/wallet-features/flows/splits/useSplits"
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
  const { sent, received } = selectRequests(feed)
  // A split's unpaid shares list as one entry, which opens the split.
  const receivedListed = withSplitEntries(received, splits)
  const sentListed = withSplitEntries(sent, splits)
  const claimPending = useNameClaimPending(session)
  // Before activation there is nothing to list, so the boot's reads are not waited for.
  const hydrated = feed.hydrated || claimPending
  const nothing =
    received.length === 0 && others === 0 && sent.length === 0 && !feed.requestsUnavailable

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
            <div className={styles.list}>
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
              {received.length === 0 && others === 0 && <EmptyState body={copy.emptyReceived} />}
            </div>
          </Section>
          <Section aria-label={copy.sent}>
            <SectionHeader
              title={copy.sent}
              as="h3"
              tone="muted"
              accessory={<CountBadge count={sent.length} size="sm" tone="neutral" />}
            />
            <div className={styles.list}>
              {sentListed.map((item) =>
                item.kind === "split" ? (
                  <SplitRow key={item.id} entry={item} />
                ) : item.kind === "request" ? (
                  <RequestFeedEntry key={item.id} item={item} />
                ) : (
                  <ActivityRow key={item.id} item={item} />
                ),
              )}
              {sent.length === 0 && <EmptyState body={copy.emptySent} />}
            </div>
          </Section>
        </>
      )}
    </div>
  )
}
