import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { selectRequests } from "@obsidion/front-core"
import { GradientText, Icon } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { ActivityDetailHost, useActivityHost } from "../ActivityDetailHost/ActivityDetailHost"
import { ActivityRow } from "../ActivityRow/ActivityRow"
import { ActivityListSkeleton } from "../../parts/Skeletons"
import { usePhoneLayout } from "../../parts/usePhoneLayout"
import {
  NonContactRequestsEntry,
  useNonContactInbox,
} from "../../requests/NonContactRequestsScreen"
import { RequestsUnavailableNotice } from "../../requests/RequestsUnavailableNotice/RequestsUnavailableNotice"
import copy from "@obsidion/wallet-features/activity/RequestsScreen/RequestsScreen.copy"
import { useSplits } from "@obsidion/wallet-features/flows/splits/useSplits"
import { withSplitEntries } from "@obsidion/wallet-features/splits/splitFeed"
import { useSession } from "../../../session/session"
import { SplitRow } from "../../splits/SplitRow/SplitRow"
import styles from "./RequestsScreen.module.css"

type Box = "sent" | "received"

/**
 * Unpaid requests in one place, under a row for your code. Sent holds the ones you made; Received
 * holds those made to you, with requests from people outside your contacts behind their own entry.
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
  const phone = usePhoneLayout()
  const { feed } = useActivityHost()
  const [box, setBox] = useState<Box>("sent")
  const others = useNonContactInbox().requests.length
  const splits = useSplits(useSession()).records
  const { sent, received, receivedCount } = selectRequests(feed, others)
  const visible = withSplitEntries(box === "received" ? received : sent, splits)
  const { hydrated } = feed

  const tab = (value: Box, label: string, icon: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={box === value}
      className="zkm-btn-reset ww-request-who__tab"
      onClick={() => setBox(value)}
    >
      <Icon name={icon} size={18} />
      {label}
    </button>
  )

  return (
    <div className={`ww-panel ww-receive ${styles.requests}`}>
      <div className="ww-panel__head">
        <GradientText size={24} weight={700}>
          {copy.title}
        </GradientText>
      </div>
      <div className={`ww-panel__scroll ${styles.requestsBody}`}>
        <div className={styles.requestsCode}>
          <span className={styles.requestsQr} aria-hidden>
            <Icon name="qr-code" size={36} color="#141413" />
          </span>
          <span className={styles.requestsCodeText}>
            <b>{copy.getPaid}</b>
            <span>{copy.getPaidBody}</span>
          </span>
          <div className={`ww-chip-row ${styles.requestsCodeActions}`}>
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable ww-activity__chip"
              data-active
              onClick={() => navigate("/receive")}
            >
              {copy.newRequest}
            </button>
          </div>
        </div>
        <div className="ww-request-who" role="tablist" aria-label={copy.tabs.label} data-who={box}>
          {tab("sent", copy.tabs.sent, "send")}
          {tab(
            "received",
            receivedCount
              ? fmt(copy.tabs.receivedCount, { count: receivedCount })
              : copy.tabs.received,
            "receive",
          )}
        </div>
        {box === "received" && hydrated && feed.requestsUnavailable && (
          <RequestsUnavailableNotice />
        )}
        {!hydrated && <ActivityListSkeleton rows={3} />}
        {hydrated && (
          <div className={`${styles.requestsList}${phone ? "" : ` ${styles.requestsListHover}`}`}>
            {visible.map((item) =>
              item.kind === "split" ? (
                <SplitRow key={item.id} entry={item} />
              ) : (
                <ActivityRow key={item.id} item={item} compact={phone} />
              ),
            )}
            {box === "received" && <NonContactRequestsEntry title={copy.notInContacts} />}
            {visible.length === 0 && (box === "sent" || others === 0) && (
              <span className={styles.requestsEmpty}>
                {box === "received" ? copy.emptyReceived : copy.emptySent}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
