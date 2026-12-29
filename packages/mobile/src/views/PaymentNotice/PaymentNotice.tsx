import type {
  EngineAccount,
  EngineActivity,
  EngineFailure,
  EngineL1Wallet,
} from "@obsidion/mobile-engine/protocol"
import { useEffect, useReducer, useState } from "react"
import { AccessibilityInfo } from "react-native"
import { Callout, Notice, useHaptic, type CalloutAction } from "@obsidion/mobile-ds"
import { fill, sentences } from "../../logic/fill/fill"
import { copy as outcomeCopy } from "../../logic/outcome/outcome.copy"
import {
  atNode,
  droppedNotice,
  droppedVoiceKey,
  failedKey,
  hearOnce,
  noticeHaptic,
  noticeUntil,
  noticeVoiceKey,
  payeeOf,
  paymentNotice,
  retryOf,
  type EnginePayment,
  type PaymentNotice as Said,
} from "../../logic/payment/payment"
import { copy as paymentCopy } from "../../logic/payment/payment.copy"
import { copy as moveCopy } from "../../logic/savings/savingsMove.copy"
import { useTick } from "../../hooks/useTick"
import type { Reports } from "../../logic/report/report"
import type { PayTo } from "../PaySheet/PaySheet"
import { ReportNote, useReport } from "../ReportAction/ReportAction"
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
  /** The page that holds the notice is on screen, with no sheet or scanner over it. */
  open: boolean
  /** Opens the pay sheet again, for a payment that failed. */
  onRetry(to: PayTo): void
  /** How far a proving payment has likely come, from 0 to 1. None, or none known, a spinner. */
  paymentProgress?(payment: EnginePayment, now: number): number | undefined
  /** Opens the move sheet again with the move's amount, for a move to or from Savings that failed. */
  onMoveAgain?(direction: "in" | "out", amount: string, vault?: string): void
  /**
   * Opens the failed payment's outcome, Paper's M1.4, from its red tile. None, the payment has no
   * outcome, and its tile keeps Try again and Report.
   */
  onOpen?: (() => void) | undefined
  /** Opens the row of a payment still on its way, from its amber tile: its sheet shows Pending. */
  onOpenRow?: (() => void) | undefined
  /** Opens Activity, for a move that may have gone through. */
  onOpenActivity?: (() => void) | undefined
  /** Opens the outcome of the queued payment a restart dropped, from its red tile. */
  onOpenDropped?: (() => void) | undefined
  /** The keys of the failed payments whose outcome the person left, whose tile goes. */
  seen: ReadonlySet<string>
}

/**
 * The notice on the payment the app carries once the pay sheet closed: the beat while the page
 * proves and sends, a few seconds of "Sent" once the node has it, an amber tile while it waits
 * unconfirmed, which opens its row, and a red tile once it failed, which opens its outcome and goes
 * once the person left it. Below it, one on a queued payment a restart dropped. Accounts, Wallet,
 * Savings and Investments each show it under their balance, and `PaymentVoice` says its result to
 * VoiceOver.
 */
export function PaymentNotice({
  payment,
  dropped,
  activity,
  l1Wallets,
  paused,
  reports,
  open,
  onRetry,
  paymentProgress,
  onMoveAgain,
  onOpen,
  onOpenRow,
  onOpenActivity,
  onOpenDropped,
  seen,
}: Props) {
  const filling = open && paymentProgress && payment?.step === "proving" && !paused
  useTick(!!filling)
  const { notice, lost, now } = useNotices(payment, dropped, activity, paused)
  // Played only while its page shows: under a sheet, a page or the scanner it takes the payment
  // silently.
  const felt = noticeHaptic(payment, notice)
  useHaptic(felt?.key, open ? felt?.haptic : undefined)
  const retry = payment && retryOf(payment)
  const failed = failedKey(payment)
  return (
    <>
      <Tile
        notice={failed && seen.has(failed) ? undefined : notice}
        progress={filling ? paymentProgress(payment, now) : undefined}
        l1Wallets={l1Wallets}
        reports={reports}
        failure={payment?.step === "failed" ? payment.failure : undefined}
        // A failed claim and a failed Invest withdrawal always have an outcome, which tries again.
        onRetry={
          payment?.kind === "claimPaylink" || payment?.kind === "investWithdraw"
            ? undefined
            : payment?.kind === "moveSavings"
            ? moveAgain(payment, onMoveAgain)
            : retry && (() => onRetry(retry))
        }
        onOpen={notice?.kind === "unconfirmed" ? onOpenRow : onOpen}
        onOpenActivity={onOpenActivity}
      />
      <Tile
        notice={lost}
        l1Wallets={l1Wallets}
        reports={reports}
        onOpen={onOpenDropped}
        // A dropped move names no direction: it has no outcome and no Try again.
        onRetry={undefined}
      />
    </>
  )
}

/**
 * Says a payment's result, and a payment a restart dropped, to VoiceOver, whose focus is elsewhere
 * on the page. Root renders it once: each tab shows its own copy of the notice, and a tab that
 * opens later would say a standing result again.
 */
export function PaymentVoice({
  payment,
  dropped,
  activity,
  l1Wallets,
  paused,
}: Pick<Props, "payment" | "dropped" | "activity" | "l1Wallets" | "paused">) {
  const { notice, lost } = useNotices(payment, dropped, activity, paused)
  useHeard(notice, noticeVoiceKey(payment, notice), l1Wallets)
  useHeard(lost, droppedVoiceKey(dropped), l1Wallets)
  return null
}

/** The notices on the payment and on a dropped one, at a `now` that moves on as "Sent" ends. */
function useNotices(
  payment: EnginePayment | undefined,
  dropped: EngineAccount["dropped"],
  activity: EngineActivity | undefined,
  paused: boolean,
) {
  const now = useNow(noticeUntil(payment))
  return {
    notice: paymentNotice(payment, activity, paused, now),
    lost: droppedNotice(dropped),
    now,
  }
}

/** Says a result, a failure or a dropped payment once per key, even if its words change later. */
function useHeard(
  notice: Said | undefined,
  key: string | undefined,
  l1Wallets: readonly EngineL1Wallet[] | undefined,
) {
  const [hears] = useState(hearOnce)
  const words = notice && wordsOf(notice, l1Wallets)
  const heard = key && words ? sentences(words.title, words.body) : undefined
  useEffect(() => {
    if (hears(key) && heard) AccessibilityInfo.announceForAccessibility(heard)
  }, [hears, key, heard])
}

/**
 * Try again on a move: its sheet, in its direction, with its amount and through its vault. None once
 * the node had its burn, since the money may have moved.
 */
const moveAgain = (
  payment: EnginePayment,
  onMoveAgain: Props["onMoveAgain"],
): (() => void) | undefined => {
  const { move, amount, vault } = payment
  return move && onMoveAgain && !atNode(payment)
    ? () => onMoveAgain(move, amount, vault)
    : undefined
}

interface TileProps {
  notice: Said | undefined
  l1Wallets: readonly EngineL1Wallet[] | undefined
  /** How far the running payment has likely come, from 0 to 1. */
  progress?: number
  reports: Reports
  /** The failure Report sends, for a payment that failed in the page. */
  failure?: EngineFailure | undefined
  /** Try again, for the payment the notice is on. None, no Try again. */
  onRetry: (() => void) | undefined
  /** Opens the outcome of the payment the notice is on once it failed, or its row while it waits. */
  onOpen: (() => void) | undefined
  /** Opens Activity, for a move that may have gone through. */
  onOpenActivity?: (() => void) | undefined
}

function Tile({
  notice,
  l1Wallets,
  progress,
  reports,
  failure,
  onRetry,
  onOpen,
  onOpenActivity,
}: TileProps) {
  const said = notice && wordsOf(notice, l1Wallets)
  if (!notice || !said) return null
  const words =
    failure?.code === "registration.pending" ? { ...said, body: copy.unregisteredBody } : said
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
    case "dropped": {
      // A move whose burn reached the network may have moved its money: no "not moved" outcome, and
      // amber while what came of it is unknown.
      const reached = !!notice.move?.reached
      if (onOpen && !reached)
        return <Callout tone="bad" compact title={words.title} body={words.body} onPress={onOpen} />
      const next = reached
        ? onOpenActivity && { title: copy.checkActivity, onPress: onOpenActivity }
        : onRetry && { title: copy.tryAgain, onPress: onRetry }
      return (
        <Unopened
          words={words}
          tone={reached ? "warn" : "bad"}
          reports={reports}
          failure={failure}
          next={next}
        />
      )
    }
    case "unconfirmed":
      return onOpen ? (
        <Callout tone="warn" compact title={words.title} body={words.body} onPress={onOpen} />
      ) : (
        <Callout tone="warn" compact title={words.title} body={words.body} />
      )
  }
}

/**
 * A tile on a failure with no outcome to open: its next step, such as Try again, and Report on it,
 * as a failure's tile.
 */
function Unopened({
  words,
  tone,
  reports,
  failure,
  next,
}: Pick<TileProps, "reports" | "failure"> & {
  words: { title: string; body?: string }
  tone: "bad" | "warn"
  next: CalloutAction | undefined
}) {
  const report = useReport({ failure, title: sentences(words.title, words.body), reports })
  const actions: CalloutAction[] = [
    ...(next ? [next] : []),
    ...(report?.action ? [report.action] : []),
  ]
  return (
    <Callout tone={tone} compact title={words.title} body={words.body} actions={actions}>
      {report?.note && <ReportNote {...report} />}
    </Callout>
  )
}

function wordsOf(
  notice: Said,
  l1Wallets: readonly EngineL1Wallet[] | undefined,
): { title: string; body?: string } {
  const payee = payeeOf(notice, l1Wallets)
  const values = { amount: notice.amount, tag: payee ?? "" }
  const link = payee === undefined
  if (notice.move) return moveWordsOf(notice, notice.move.direction)
  if (notice.claim && notice.kind !== "dropped") {
    const from = notice.tag !== undefined
    switch (notice.kind) {
      case "running":
        return {
          title: fill(from ? copy.claim.running : copy.claim.runningNoTag, values),
          body: beatOf(notice),
        }
      case "sent":
        return { title: fill(from ? copy.claim.received : copy.claim.receivedNoTag, values) }
      case "unconfirmed":
        return { title: copy.unconfirmed.title, body: fill(copy.claim.unconfirmed, values) }
      case "failed":
        return {
          title: outcomeCopy.claim.tile,
          body: fill(from ? copy.claim.failed : copy.claim.failedNoTag, values),
        }
    }
  }
  switch (notice.kind) {
    case "running":
      return {
        title: fill(link ? paymentCopy.creating : paymentCopy.sending, values),
        body: beatOf(notice),
      }
    case "sent":
      return { title: fill(copy.sent, values), body: copy.sentBody }
    case "unconfirmed":
      return {
        title: copy.unconfirmed.title,
        body: fill(link ? copy.unconfirmed.link : copy.unconfirmed.to, values),
      }
    case "failed":
    case "dropped": {
      const words = notice.kind === "dropped" || notice.closed ? copy.closed : copy.failed
      return { title: tileTitle(notice, link), body: fill(link ? words.link : words.to, values) }
    }
  }
}

/** The red tile's title: the outcome's tile's, by what the payment did. */
const tileTitle = (notice: Said, link: boolean) =>
  notice.address
    ? outcomeCopy.withdrawal.tile
    : link
    ? outcomeCopy.paylink.tile
    : outcomeCopy.send.tile

function moveWordsOf(notice: Said, direction: "in" | "out" | undefined) {
  const values = { amount: notice.amount }
  switch (notice.kind) {
    case "running":
      return {
        title: fill(direction ? moveCopy.what[direction] : copy.move.running, values),
        body: beatOf(notice),
      }
    case "sent":
      return { title: direction ? copy.move.sent[direction] : fill(copy.move.running, values) }
    case "unconfirmed":
      return { title: copy.unconfirmed.title, body: fill(copy.move.unconfirmed, values) }
    case "failed":
      return notice.move?.reached
        ? moveCopy.failure.reached
        : {
            title: outcomeCopy.move.tile,
            body: fill(notice.closed ? copy.move.closed : copy.move.failed, values),
          }
    case "dropped":
      return { title: outcomeCopy.move.tile, body: fill(copy.move.closed, values) }
  }
}

const beatOf = (notice: Extract<Said, { kind: "running" }>) =>
  [copy.beat[notice.beat], notice.paused && paymentCopy.paused].filter(Boolean).join(" ")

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
