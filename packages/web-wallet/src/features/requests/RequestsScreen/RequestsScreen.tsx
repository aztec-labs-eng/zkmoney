import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { selectRequests } from "@obsidion/front-core"
import { ActivityFeedSkeleton, PageHeader, PillButton, SegmentedControl } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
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

type Box = "received" | "sent"

/**
 * Unpaid requests in one place. Sent holds the ones you made; Received holds those made to you,
 * with requests from people outside your contacts behind their own entry.
 */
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
  const [box, setBox] = useState<Box>("received")
  const others = useNonContactRequests().requests.length
  const { sent, received, receivedCount } = selectRequests(feed, others)
  const visible = box === "received" ? received : sent
  const { hydrated } = feed

  return (
    <div className={styles.page} data-testid="requests">
      <PageHeader
        title={copy.title}
        trailing={
          <PillButton
            label={copy.newRequest}
            icon="add-large-line"
            onClick={() => navigate("/receive")}
          />
        }
      />
      <section className={styles.section}>
        <SegmentedControl
          options={[
            {
              value: "received",
              label: receivedCount
                ? fmt(copy.tabs.receivedCount, { count: receivedCount })
                : copy.tabs.received,
            },
            { value: "sent", label: copy.tabs.sent },
          ]}
          value={box}
          onChange={setBox}
          ariaLabel={copy.tabs.label}
        />
        {box === "received" && hydrated && feed.requestsUnavailable && (
          <RequestsUnavailableNotice />
        )}
        {!hydrated && <ActivityFeedSkeleton rows={3} label={false} />}
        {hydrated && (
          <div className={styles.list}>
            {visible.map((item) =>
              item.kind === "request" ? (
                <RequestFeedEntry key={item.id} item={item} />
              ) : (
                <ActivityRow key={item.id} item={item} />
              ),
            )}
            {box === "received" && <NonContactRequestsEntry title={copy.notInContacts} />}
            {visible.length === 0 && (box === "sent" || others === 0) && (
              <span className={styles.empty}>
                {box === "received" ? copy.emptyReceived : copy.emptySent}
              </span>
            )}
          </div>
        )}
      </section>
    </div>
  )
}
