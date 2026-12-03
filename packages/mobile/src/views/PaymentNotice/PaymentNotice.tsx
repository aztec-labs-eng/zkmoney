import type {
  EngineAccount,
  EngineActivity,
  EngineFailure,
  EngineL1Wallet,
} from "@obsidion/mobile-engine/protocol"
import { useEffect, useReducer, useState } from "react"
import { AccessibilityInfo, AppState } from "react-native"
import { Button, Notice, NoteLine } from "@obsidion/mobile-ds"
import { fill, sentences } from "../../logic/fill/fill"
import {
  droppedNotice,
  payeeOf,
  paymentNotice,
  retryOf,
  SENT_NOTE_MS,
  type EnginePayment,
  type PaymentNotice as Said,
} from "../../logic/payment/payment"
import { copy as paymentCopy } from "../../logic/payment/payment.copy"
import { AWAY } from "../../logic/payment/liveNotificationCopy"
import { progressOf, type WorkPace } from "../../logic/payment/workPace"
import type { Reports } from "../../logic/report/report"
import type { PayTo } from "../PaySheet/PaySheet"
import { ReportAction } from "../ReportAction/ReportAction"
import { copy } from "./PaymentNotice.copy"

interface Props {
  /** The account's payment, or the last it ran. */
  payment?: EnginePayment
  /** A payment the person queued, which a restart dropped before it went. */
  dropped?: EngineAccount["dropped"]
  activity?: EngineActivity
  /** The saved wallets, whose names the words use for a withdrawal. */
  l1Wallets?: readonly EngineL1Wallet[]
  /** The phone ended the app's background time while the payment ran. */
  paused: boolean
  /** The failures the person reported, for Report under a payment that failed. */
  reports: Reports
  /** Opens the pay sheet again, for a payment that failed. */
  onRetry(to: PayTo): void
  /** What this phone took before, to show proving's progress with. None, a spinner. */
  workPace?: WorkPace
}

/**
 * Wallet's notice on the payment it carries once the pay sheet closed: the beat while the page
 * proves and sends, and a few seconds of "Sent" once the node has it. Below it, one on a queued
 * payment a restart dropped.
 */
export function PaymentNotice({
  payment,
  dropped,
  activity,
  l1Wallets,
  paused,
  reports,
  onRetry,
  workPace,
}: Props) {
  const proving = payment?.step === "proving" ? payment.since : undefined
  const left = useLeftDuring(proving)
  const filling = workPace && payment?.step === "proving" && !paused && !left
  const now = useNow(payment?.step === "sent" ? payment.since + SENT_NOTE_MS : undefined, !!filling)
  return (
    <>
      <Tile
        notice={paymentNotice(payment, activity, paused, now)}
        progress={
          filling
            ? progressOf(workPace.estimate(payment.kind, AWAY.length), payment.since, now)
            : undefined
        }
        retry={payment && retryOf(payment)}
        l1Wallets={l1Wallets}
        report={payment?.step === "failed" ? { failure: payment.failure, reports } : undefined}
        onRetry={onRetry}
      />
      <Tile
        notice={droppedNotice(dropped)}
        retry={dropped && retryOf(dropped)}
        l1Wallets={l1Wallets}
        onRetry={onRetry}
      />
    </>
  )
}

interface TileProps {
  notice: Said | undefined
  /** Where Try again opens the pay sheet, for the payment the notice is on. */
  retry: PayTo | undefined
  l1Wallets: readonly EngineL1Wallet[] | undefined
  /** How far the running payment has likely come, from 0 to 1. */
  progress?: number
  /** The failure Report sends, for a payment that failed in the page. */
  report?: { failure: EngineFailure; reports: Reports }
  onRetry(to: PayTo): void
}

function Tile({ notice, retry, l1Wallets, progress, report, onRetry }: TileProps) {
  const words = notice && wordsOf(notice, l1Wallets)
  // VoiceOver's focus is elsewhere on Wallet: it hears the result and a failure as they come.
  const heard =
    words && (notice.kind === "sent" || notice.kind === "failed" || notice.kind === "dropped")
      ? sentences(words.title, words.body)
      : undefined
  useEffect(() => {
    if (heard) AccessibilityInfo.announceForAccessibility(heard)
  }, [heard])
  if (!notice || !words) return null
  switch (notice.kind) {
    case "running":
      return (
        <Notice
          compact
          busy
          sweep
          icon="info"
          title={words.title}
          progress={progress}
          body={words.body}
        />
      )
    case "sent":
      return <Notice compact icon="check" tone="brand" title={words.title} body={words.body} />
    case "failed":
    case "dropped":
      return (
        <Notice compact icon="alert" tone="bad" title={words.title} body={words.body}>
          <Button
            buttonStyle="secondary"
            title={copy.tryAgain}
            onPress={() => retry && onRetry(retry)}
          />
          {report && (
            <ReportAction failure={report.failure} title={words.title} reports={report.reports} />
          )}
        </Notice>
      )
    case "unconfirmed":
      return <NoteLine icon="clock-outline" label={words.title} />
  }
}

function wordsOf(
  notice: Said,
  l1Wallets: readonly EngineL1Wallet[] | undefined,
): { title: string; body?: string } {
  const payee = payeeOf(notice, l1Wallets)
  const values = { amount: notice.amount, tag: payee ?? "" }
  const link = payee === undefined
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
    case "dropped":
      return { title: fill(link ? copy.droppedLink : copy.dropped, values), body: copy.droppedBody }
  }
}

/**
 * Whether the app went to the background during the step that began at `since`: the ring's times
 * are the phone's in front, so it no longer says how far the step has come.
 */
function useLeftDuring(since: number | undefined) {
  const [left, setLeft] = useState<number>()
  useEffect(() => {
    if (since === undefined) return
    const { remove } = AppState.addEventListener("change", (state) => {
      if (state === "background") setLeft(since)
    })
    return remove
  }, [since])
  return since !== undefined && left === since
}

/** The time, drawn again at `until`, when what shows depends on it, and each second while `ticking`. */
function useNow(until: number | undefined, ticking: boolean) {
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    if (until === undefined) return
    const wait = until - Date.now()
    if (wait <= 0) return
    const timer = setTimeout(redraw, wait)
    return () => clearTimeout(timer)
  }, [until])
  useEffect(() => {
    if (!ticking) return
    const timer = setInterval(redraw, 1000)
    return () => clearInterval(timer)
  }, [ticking])
  return Date.now()
}
