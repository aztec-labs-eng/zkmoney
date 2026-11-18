import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { selectRequests } from "@obsidion/front-core"
import { ActivityListRow, GradientText, Icon } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { usdAtomic } from "../../../ui/format"
import { splitPath } from "../splits/splitPath"
import { useOpenSplits } from "../splits/useSplits"
import {
  ActivityDetailHost,
  useActivityHost,
} from "../../../ui/activity/ActivityDetailHost/ActivityDetailHost"
import { ActivityRow } from "../../../ui/activity/ActivityRow/ActivityRow"
import { ActivityListSkeleton } from "../../../ui/Skeletons"
import { usePhoneLayout } from "../../../ui/usePhoneLayout"
import { NonContactRequestsEntry } from "../NonContactRequestsScreen"
import { RequestsUnavailableNotice } from "../RequestsUnavailableNotice/RequestsUnavailableNotice"
import copy from "./RequestsScreen.copy"
import { useNonContactRequests } from "../useNonContactRequests"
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
  const others = useNonContactRequests().requests.length
  const { sent, received, receivedCount } = selectRequests(feed, others)
  // A split's shares show under their split.
  const visible =
    box === "received"
      ? received
      : sent.filter((item) => !(item.kind === "request" && item.request.split))
  const splits = useOpenSplits()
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
            {box === "sent" &&
              splits.map((view) => (
                <ActivityListRow
                  key={view.split.index}
                  avatarIcon="calculator"
                  counterparty={view.split.note || copy.splitBill}
                  timestamp={fmt(view.toConfirmCount ? copy.splitToConfirm : copy.splitPaid, {
                    paid: view.paidCount,
                    count: view.shares.length,
                    confirm: view.toConfirmCount,
                  })}
                  amount={usdAtomic(view.owedAtomic - view.paidAtomic, view.split.token.decimals)}
                  statusLabel={view.toConfirmCount ? "To confirm" : "Owes you"}
                  onClick={() => navigate(splitPath(view.split.index))}
                />
              ))}
            {visible.map((item) => (
              <ActivityRow key={item.id} item={item} compact={phone} />
            ))}
            {box === "received" && <NonContactRequestsEntry title={copy.notInContacts} />}
            {visible.length === 0 && (box === "sent" ? splits.length === 0 : others === 0) && (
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
