import type { EngineActivity } from "@obsidion/mobile-engine/protocol"
import { useEffect, useReducer } from "react"
import { AccessibilityInfo } from "react-native"
import { Button, Notice, NoteLine } from "@obsidion/mobile-ds"
import { fill, sentences } from "../../logic/fill/fill"
import {
  paymentNotice,
  SENT_NOTE_MS,
  type EnginePayment,
  type PaymentNotice as Said,
} from "../../logic/payment/payment"
import { copy as paymentCopy } from "../../logic/payment/payment.copy"
import type { Reports } from "../../logic/report/report"
import type { PayTo } from "../PaySheet/PaySheet"
import { ReportAction } from "../ReportAction/ReportAction"
import { copy } from "./PaymentNotice.copy"

interface Props {
  /** The account's payment, or the last it ran. */
  payment?: EnginePayment
  activity?: EngineActivity
  /** The phone ended the app's background time while the payment ran. */
  paused: boolean
  /** The failures the person reported, for Report under a payment that failed. */
  reports: Reports
  /** Opens the pay sheet again, for a payment that failed. */
  onRetry(to: PayTo): void
}

/**
 * Wallet's notice on the payment it carries once the pay sheet closed: the beat while the page
 * proves and sends, and a few seconds of "Sent" once the node has it.
 */
export function PaymentNotice({ payment, activity, paused, reports, onRetry }: Props) {
  const now = useNow(payment?.step === "sent" ? payment.since + SENT_NOTE_MS : undefined)
  const notice = paymentNotice(payment, activity, paused, now)
  const words = notice && wordsOf(notice)
  // VoiceOver's focus is elsewhere on Wallet: it hears the result and a failure as they come.
  const heard =
    words && (notice.kind === "sent" || notice.kind === "failed")
      ? sentences(words.title, words.body)
      : undefined
  useEffect(() => {
    if (heard) AccessibilityInfo.announceForAccessibility(heard)
  }, [heard])
  if (!notice || !words) return null
  switch (notice.kind) {
    case "running":
      return <Notice compact busy sweep icon="info" title={words.title} body={words.body} />
    case "sent":
      return <Notice compact icon="check" tone="brand" title={words.title} body={words.body} />
    case "failed":
      return (
        <Notice compact icon="alert" tone="bad" title={words.title} body={words.body}>
          <Button
            buttonStyle="secondary"
            title={copy.tryAgain}
            onPress={() =>
              onRetry(notice.tag ? { kind: "tag", tag: notice.tag } : { kind: "link" })
            }
          />
          {payment?.step === "failed" && (
            <ReportAction failure={payment.failure} title={words.title} reports={reports} />
          )}
        </Notice>
      )
    case "unconfirmed":
      return <NoteLine icon="clock-outline" label={words.title} />
  }
}

function wordsOf(notice: Said): { title: string; body?: string } {
  const values = { amount: notice.amount, tag: `@${notice.tag ?? ""}` }
  const link = notice.tag === undefined
  switch (notice.kind) {
    case "running":
      return {
        title: fill(link ? paymentCopy.creating : paymentCopy.sending, values),
        body: [copy.beat[notice.beat], notice.paused && paymentCopy.paused]
          .filter(Boolean)
          .join(" "),
      }
    case "sent":
      return { title: fill(copy.sent, values), body: copy.sentBody }
    case "unconfirmed":
      return { title: link ? copy.unconfirmedLink : fill(copy.unconfirmed, values) }
    case "failed":
      return { title: link ? copy.failedLink : copy.failed, body: copy.failedBody }
  }
}

/** The time, drawn again at `until`, when what shows depends on it. */
function useNow(until: number | undefined) {
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    if (until === undefined) return
    const wait = until - Date.now()
    if (wait <= 0) return
    const timer = setTimeout(redraw, wait)
    return () => clearTimeout(timer)
  }, [until])
  return Date.now()
}
