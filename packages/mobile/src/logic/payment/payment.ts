import type {
  EngineActivity,
  EnginePayment,
  PaymentRunningStep,
} from "@obsidion/mobile-engine/protocol"
import type { ActivityRowProps } from "@obsidion/mobile-ds"
import { copy as activityCopy } from "../activity/activity.copy.ts"
import { exactDollars } from "../amount/amount.ts"
import { fill } from "../fill/fill.ts"
import { shownAmount } from "../pay/pay.ts"
import { elapsed, rowTime } from "../time/time.ts"
import { copy } from "./payment.copy.ts"

/** How long Wallet says a send went before the notice shrinks to why Send is off. */
export const SENT_NOTE_MS = 4_000

/** How long Preparing runs before its sheet says so. */
export const SLOW_PREPARING_MS = 20_000

/** How long a slow Preparing has run, `0:23`, from `since` to `now`; nothing while it is not slow. */
export function slowFor(beat: PaymentRunningStep, since: number, now: number): string | undefined {
  return beat === "preparing" && now - since >= SLOW_PREPARING_MS ? elapsed(now - since) : undefined
}

/** `$25.00`: a payment's decimal text, as an activity row shows a figure. */
export function paymentFigure(amount: string): string {
  const [whole = "0", fraction = ""] = amount.split(".")
  return exactDollars(`${whole}${fraction}`, fraction.length)
}

/**
 * The payment the person confirmed at `tappedAt`: one whose step began since. Any payment before it
 * had ended, since the app confirms none while one runs.
 */
export const paymentSince = (payment: EnginePayment | undefined, tappedAt: number) =>
  payment && payment.since >= tappedAt ? payment : undefined

/** The step a payment stands at, or the one it failed in. */
const reached = (payment: EnginePayment) =>
  payment.step === "failed" ? payment.during : payment.step

/**
 * Wallet carries the payment, and its sheet has closed: a send once the passkey has answered, and
 * a paylink once the node has it, since its sheet holds the link until then.
 */
export function onWallet(payment: EnginePayment): boolean {
  const step = reached(payment)
  if (payment.kind === "createPaylink") return step === "sent" || step === "settled"
  return step !== "preparing" && step !== "passkey"
}

/**
 * The page takes no payment until the last one's transaction is in a block, the node dropped it,
 * or the page gave up waiting, so Send stays off until then.
 */
export const holdsSend = (payment: EnginePayment | undefined) =>
  !!payment && payment.step !== "settled" && payment.step !== "failed"

const waitsFor = (payment: EnginePayment | undefined, named: string, link: string) => {
  if (!holdsSend(payment)) return undefined
  return payment?.tag ? fill(named, { tag: `@${payment.tag}` }) : link
}

/** Why Wallet's Send is off while the page holds the next payment, or nothing while it is on. */
export const sendWaitsFor = (payment: EnginePayment | undefined) =>
  waitsFor(payment, copy.waiting, copy.waitingLink)

/** Why a pay sheet's button is off while the page holds the next payment, as either sheet says it. */
export const payWaitsFor = (payment: EnginePayment | undefined) =>
  waitsFor(payment, copy.payWaiting, copy.payWaitingLink)

/**
 * The beat a payment's sheet shows while it waits: the step the payment stands at, or failed in,
 * which stays on Sending once the node has it, until the sheet shows what came of it.
 */
export function sheetBeat(payment: EnginePayment | undefined): PaymentRunningStep {
  if (!payment) return "preparing"
  const step = reached(payment)
  return step === "sent" || step === "settled" ? "sending" : step
}

/** The page lists the payment's transaction in its activity. */
const listed = (payment: EnginePayment, activity: EngineActivity | undefined) =>
  "txHash" in payment &&
  !!payment.txHash &&
  !!activity?.items.some((item) => item.tx?.hash === payment.txHash)

/** Who and what a payment's words name. */
export interface PaymentAbout {
  /** `$25.00`. */
  amount: string
  /** The payee's tag, without its @. Absent for a paylink. */
  tag?: string
}

/** What Wallet's notice says of the payment it carries, under Receive and Send. */
export type PaymentNotice = PaymentAbout &
  /** The page proves or sends. `paused` when the phone ended the app's background time on the way. */
  (| { kind: "running"; beat: "proving" | "sending"; paused: boolean }
    /** The node has the send, for a few seconds after. */
    | { kind: "sent" }
    /** The node has it, and Send waits for its block. */
    | { kind: "waiting" }
    /** The page stopped waiting for a block that never came, so Send is open again. */
    | { kind: "unconfirmed" }
    /** It failed once Wallet carried it. Its funds stayed where they were. */
    | { kind: "failed" }
  )

/**
 * Wallet's notice on the payment it carries, at `now`, or none: none before the payment reaches
 * Wallet, and none once it is in a block. `paused` is the page's word that the phone ended the app's
 * background time while the payment ran.
 */
export function paymentNotice(
  payment: EnginePayment | undefined,
  activity: EngineActivity | undefined,
  paused: boolean,
  now: number,
): PaymentNotice | undefined {
  if (!payment || !onWallet(payment)) return undefined
  const about = { amount: shownAmount(payment.amount), ...(payment.tag && { tag: payment.tag }) }
  switch (payment.step) {
    case "proving":
    case "sending":
      return { ...about, kind: "running", beat: payment.step, paused }
    case "sent":
      // A paylink's sheet said it was ready, so Wallet only says why Send is off.
      return {
        ...about,
        kind: payment.kind === "send" && now - payment.since < SENT_NOTE_MS ? "sent" : "waiting",
      }
    case "settled":
      return payment.inBlock || listed(payment, activity)
        ? undefined
        : { ...about, kind: "unconfirmed" }
    case "failed":
      return { ...about, kind: "failed" }
    default:
      return undefined
  }
}

/** The payment's row as Wallet's activity draws it. */
export type PaymentRow = Pick<
  ActivityRowProps,
  "counterparty" | "timestamp" | "amount" | "status" | "mark"
>

/**
 * A send's row at the top of Wallet's activity once Wallet carries it, until the page lists the
 * transfer itself. A paylink's own scan lists it.
 */
export function paymentRow(
  payment: EnginePayment | undefined,
  activity: EngineActivity | undefined,
  now: number,
): PaymentRow | undefined {
  if (!payment || payment.kind !== "send" || !onWallet(payment) || listed(payment, activity))
    return undefined
  const counterparty = `@${payment.tag ?? ""}`
  const amount = `-${paymentFigure(payment.amount)}`
  const ended = payment.step === "failed" || payment.step === "settled"
  const status =
    payment.step === "failed"
      ? { label: activityCopy.status.failed, tone: "failed" as const }
      : payment.step === "settled" && payment.inBlock
      ? { label: activityCopy.title.sent, tone: "paid" as const }
      : payment.step === "settled"
      ? { label: activityCopy.status.pending, tone: "pending" as const }
      : payment.step === "proving"
      ? { label: copy.proving, tone: "pending" as const }
      : { label: activityCopy.status.sending, tone: "pending" as const }
  const tone = status.tone === "paid" ? "debit" : status.tone
  const timestamp = ended ? rowTime(payment.since, now) : copy.now
  return { counterparty, amount, status, mark: { icon: "arrow-up-right", tone }, timestamp }
}
