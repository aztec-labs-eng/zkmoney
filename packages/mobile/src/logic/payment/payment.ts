import type {
  BusyWork,
  EngineAccount,
  EngineActivity,
  EngineFailure,
  EngineL1Wallet,
  OperationView,
  PaymentRun,
  PaymentRunningStep,
  RecordsView,
} from "@obsidion/mobile-engine/protocol"
import type { ActivityRowProps } from "@obsidion/mobile-ds"
import type { EngineStore } from "../engineClient/engineClient.ts"
import { copy as activityCopy } from "../activity/activity.copy.ts"
import { exactDollars } from "../amount/amount.ts"
import { shownAmount, type Balance } from "../pay/pay.ts"
import { fill } from "../fill/fill.ts"
import { elapsed, rowTime } from "../time/time.ts"
import { shortAddress, l1WalletAt } from "../withdraw/withdraw.ts"
import { copy } from "./payment.copy.ts"

/** How long Wallet says a send went before the notice goes. */
export const SENT_NOTE_MS = 4_000

/** How long Preparing runs before its sheet says so. */
export const SLOW_PREPARING_MS = 20_000

/** How long after the node has a payment Wallet stops waiting for its block, and says so. */
export const INCLUDED_WAIT_MS = 5 * 60_000

/**
 * The payment the account runs, or the last it ran, from its request until its transaction is in a
 * block (docs/mobile/README.md, "Paying and requesting"). A closed passkey sheet sends nothing and
 * leaves no payment.
 */
export type EnginePayment = {
  /** The request that pays: a send to a name, a withdrawal, or a paylink. */
  kind: BusyWork
  /** Decimal text in whole tokens, as the request gave it. */
  amount: string
  /** Whom a send pays, in its registered form without the @. */
  tag?: string
  /** The Ethereum address a withdrawal pays. */
  address?: string
  /** A paylink's address, once its flow names it. */
  url?: string
  /** When the step began, in ms since the epoch, by the phone's clock. */
  since: number
  /** Its Operation, once it began. The feed lists it by this id until it holds the hash. */
  operationId?: string
} & (
  | {
      step: PaymentRunningStep
      /**
       * Only in `preparing`: the sdk holds the payment until the last one's transaction is in a
       * block, for up to five minutes.
       */
      waitsForLast?: true
    }
  /** The Operation holds the transaction's hash. It is not in a block yet. */
  | { step: "sent"; txHash: string }
  /**
   * `inBlock` when the transaction is in a block. False once five minutes passed with its Operation
   * still open: the page still takes no payment until the Operation ends.
   */
  | { step: "settled"; txHash: string; inBlock: boolean }
  /** `during` is the step it failed in: a transaction the node dropped fails during `sent`. */
  | {
      step: "failed"
      during: PaymentRunningStep | "sent"
      failure: EngineFailure
      txHash?: string
    }
)

/**
 * The page's run's Operation: the first of the run's flow that began with it. A send the pay sheet
 * prepares next begins its own Operation after it, before any run of its own.
 */
const operationOfRun = (run: PaymentRun, operations: readonly OperationView[]) =>
  operations
    .filter((r) => r.flow === run.flow && r.startedAt >= run.startedAt)
    .sort((a, b) => a.startedAt - b.startedAt)[0]

/**
 * The payment from the page's run and its Operation: the run's steps until the Operation holds the
 * transaction, then the Operation's. `sentAt` is when the app first saw the Operation sent.
 */
export function paymentOf(
  run: PaymentRun | undefined,
  operation: OperationView | undefined,
  sentAt: number,
  now: number,
): EnginePayment | undefined {
  if (!run) return undefined
  const about = {
    kind: run.kind,
    amount: run.amount,
    ...(run.tag && { tag: run.tag }),
    ...(run.address && { address: run.address }),
    ...(run.url && { url: run.url }),
    ...(operation && { operationId: operation.operationId }),
  }
  const txHash = operation?.txHash
  if (operation && operation.state !== "local" && txHash) {
    const since = operation.endedAt ?? sentAt
    if (operation.state === "settled")
      return { ...about, step: "settled", since, txHash, inBlock: true }
    if (operation.state === "failed")
      return {
        ...about,
        step: "failed",
        since,
        during: "sent",
        failure: { code: operation.failure?.code ?? "tx.failed" },
        txHash,
      }
    return now - sentAt >= INCLUDED_WAIT_MS
      ? { ...about, step: "settled", since: sentAt + INCLUDED_WAIT_MS, txHash, inBlock: false }
      : { ...about, step: "sent", since: sentAt, txHash }
  }
  if (run.failure)
    return { ...about, step: "failed", since: run.since, during: run.step, failure: run.failure }
  return {
    ...about,
    step: run.step,
    since: run.since,
    ...(run.waitsForLast && { waitsForLast: true }),
  }
}

/**
 * The payment as a Store, from the page's `paymentRun` and `operations`. It moves on by itself once
 * five minutes pass with no block.
 */
export function followPayment(
  run: EngineStore<PaymentRun | undefined>,
  operations: EngineStore<RecordsView<OperationView>>,
  now: () => number = Date.now,
): EngineStore<EnginePayment> {
  let current: EnginePayment | undefined
  let seen: { operationId: string; at: number } | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const listeners = new Set<() => void>()
  let stops: (() => void)[] = []
  const update = () => {
    const r = run.get()
    const operation = r && operationOfRun(r, operations.get()?.records ?? [])
    // An earlier page's payment waits from its proof, the nearest its Operation tells to the node's.
    if (operation && operation.state !== "local" && seen?.operationId !== operation.operationId)
      seen = { operationId: operation.operationId, at: r.restored ? r.since : now() }
    const next = paymentOf(r, operation, seen?.at ?? now(), now())
    clearTimeout(timer)
    if (next?.step === "sent") timer = setTimeout(update, next.since + INCLUDED_WAIT_MS - now())
    // The same object while nothing changed, for useSyncExternalStore.
    if (JSON.stringify(next) === JSON.stringify(current)) return
    current = next
    for (const listener of listeners) listener()
  }
  return {
    get: () => current,
    subscribe(listener) {
      listeners.add(listener)
      if (listeners.size === 1) {
        stops = [run.subscribe(update), operations.subscribe(update)]
        update()
      }
      return () => {
        listeners.delete(listener)
        if (listeners.size > 0) return
        for (const stop of stops) stop()
        clearTimeout(timer)
      }
    },
  }
}

/** A pay sheet's beat: the payment's step, or `landing` while the page holds it for the last one. */
export type SheetBeat = PaymentRunningStep | "landing"

/** How long a slow Preparing has run, `0:23`, from `since` to `now`; nothing while it is not slow. */
export function slowFor(beat: SheetBeat, since: number, now: number): string | undefined {
  return beat === "preparing" && now - since >= SLOW_PREPARING_MS ? elapsed(now - since) : undefined
}

/** `$25.00`: a payment's decimal text, as an activity row shows a figure. */
export function paymentFigure(amount: string): string {
  const [whole = "0", fraction = ""] = amount.split(".")
  return exactDollars(`${whole}${fraction}`, fraction.length)
}

/**
 * The payment the sheet asked the page for at `askedAt`: one whose step began since. Any payment
 * before it had ended, since the sheet asks for none while one runs.
 */
export const paymentSince = (payment: EnginePayment | undefined, askedAt: number) =>
  payment && payment.since >= askedAt ? payment : undefined

/** The step a payment stands at, or the one it failed in. */
const reached = (payment: EnginePayment) =>
  payment.step === "failed" ? payment.during : payment.step

/**
 * Wallet carries the payment once the passkey has answered: a send's sheet closes then, and a
 * paylink's sheet shows its link and leaves the rest to Wallet once it closes.
 */
export function onWallet(payment: EnginePayment): boolean {
  const step = reached(payment)
  return step !== "preparing" && step !== "passkey"
}

/**
 * The link a paylink's sheet shows, from when the passkey has answered, as the web wallet does. The
 * create named it before the passkey asked, and it stays the same link once the node has it.
 */
export const shownLink = (payment: EnginePayment | undefined) =>
  payment?.kind === "createPaylink" && onWallet(payment) ? payment.url : undefined

/**
 * The page takes no payment until the last one's transaction is in a block, or the payment failed.
 * Once the page has said no block has it yet, it still watches it.
 */
export const holdsNext = (payment: EnginePayment | undefined) =>
  !!payment && payment.step !== "failed" && !(payment.step === "settled" && payment.inBlock)

/** A paylink's claim and its cancel bring money in, and their own sheets follow them. */
const bringsIn = (payment: EnginePayment) =>
  payment.kind === "claimPaylink" || payment.kind === "cancelPaylink"

/**
 * What the account can still pay: its balance, less the last payment while the page holds the next
 * one, since the balance moves only once that payment is in a block. A paylink's claim or cancel
 * takes nothing from it.
 */
export function spendable(
  balance: Balance | undefined,
  last: EnginePayment | undefined,
): Balance | undefined {
  if (!balance || !last || bringsIn(last) || !holdsNext(last)) return balance
  const [whole = "0", fraction = ""] = last.amount.split(".")
  const paid = BigInt(
    `${whole}${fraction.padEnd(balance.decimals, "0").slice(0, balance.decimals)}`,
  )
  const left = BigInt(balance.atomic) - paid
  return { ...balance, atomic: String(left > 0n ? left : 0n) }
}

/**
 * A payment the person confirmed, which `send` asks the page for once: when the last payment has
 * ended, and the app is in front, where the passkey can ask. When the last payment it waited on
 * failed, it holds until the person sends it anyway. Once cancelled, it never sends.
 */
export function queuePayment(send: () => void) {
  let state: "waiting" | "held" | "sendAnyway" | "gone" = "waiting"
  /** It saw the last payment run, so that payment's failure is news to the person. */
  let waited = false
  return {
    /**
     * Where the last payment stands, and whether the app is in front. Says whether the payment is
     * held because the last one failed while it waited.
     */
    hear(last: EnginePayment | undefined, inFront: boolean): boolean {
      if (state === "waiting" && holdsNext(last)) {
        waited = true
        return false
      }
      if (state === "waiting" && waited && last?.step === "failed") state = "held"
      if (state === "held") return true
      if (state === "gone" || !inFront) return false
      state = "gone"
      send()
      return false
    },
    /** Lets a held payment go, still only once the app is in front. */
    sendAnyway() {
      if (state === "held") state = "sendAnyway"
    },
    /** Stops the payment unless it has gone, and says whether it stopped it. */
    cancel() {
      const stopped = state !== "gone"
      state = "gone"
      return stopped
    },
  }
}

export type QueuedPayment = ReturnType<typeof queuePayment>

/**
 * The beat a payment's sheet shows while it waits: the step the payment stands at, or failed in,
 * which stays on Sending once the node has it, until the sheet shows what came of it. While the
 * sdk holds the payment for the last one's block, the sheet waits for the last payment.
 */
export function sheetBeat(payment: EnginePayment | undefined): SheetBeat {
  if (!payment) return "preparing"
  if (payment.step === "preparing" && payment.waitsForLast) return "landing"
  const step = reached(payment)
  return step === "sent" || step === "settled" ? "sending" : step
}

/**
 * What iOS's Live Activity, on iOS 26 and later, and Android's notification say of a payment that
 * runs while the person is away from the app: the work, which for a send or a withdrawal names its
 * amount and payee as the pay sheet does, and for a paylink its amount, its step, and how many of
 * its two steps, proving and sending, are done for the bar. Once the page's work for it ended, its
 * `outcome`: `sent` once the node has it, or `failed`.
 */
export interface AwayWords {
  title: string
  subtitle: string
  done: number
  total: number
  outcome?: "sent" | "failed"
  /** What they say once the app can no longer follow the payment while the person is away. */
  stalled: string
}

/** The steps a payment runs through, in order, until the node has it. */
const RUNNING: readonly PaymentRunningStep[] = ["preparing", "passkey", "proving", "sending"]

/**
 * The steps the bar counts while the person is away. Preparing and the passkey run with the app in
 * front, so they count as the start of proving (Niall, 2026-12-02).
 */
const AWAY: readonly PaymentRunningStep[] = ["proving", "sending"]

/**
 * The Live Activity's words for the payment, with its outcome once the node has it or it failed:
 * the page's work for it ends there. None without a payment.
 */
export function awayWords(payment: EnginePayment | undefined): AwayWords | undefined {
  if (!payment) return undefined
  const step = reached(payment)
  const running = RUNNING.indexOf(step as PaymentRunningStep)
  const payee = payeeOf(payment)
  const amount = paymentFigure(payment.amount)
  const words: AwayWords = {
    title:
      payment.kind === "send" && payee
        ? fill(copy.sending, { amount, tag: payee })
        : payment.kind === "withdraw" && payee
        ? fill(copy.withdrawing, { amount, address: payee })
        : payment.kind === "createPaylink"
        ? fill(copy.creating, { amount })
        : copy.away.title[payment.kind],
    subtitle: copy.away.step[sheetBeat(payment)],
    done: running < 0 ? AWAY.length : Math.max(0, AWAY.indexOf(step as PaymentRunningStep)),
    total: AWAY.length,
    stalled: copy.away.stalled,
  }
  const outcome = payment.step === "failed" ? "failed" : running < 0 ? "sent" : undefined
  return outcome ? { ...words, subtitle: copy.away.outcome[outcome], outcome } : words
}

/**
 * Tells `describe` the payment's Live Activity words each time they change, its outcome once it
 * ended, and null once the payment goes (docs/mobile/README.md, "Leaving the app"). Nothing until a
 * payment runs. Returns the stop.
 */
export function followAwayWords(
  payment: EngineStore<EnginePayment>,
  describe: (words: AwayWords | null) => void,
): () => void {
  let told = "null"
  const update = () => {
    const words = awayWords(payment.get()) ?? null
    const text = JSON.stringify(words)
    if (text === told) return
    told = text
    describe(words)
  }
  const stop = payment.subscribe(update)
  update()
  return stop
}

/** Where a paylink stands once its sheet shows the link. */
export type LinkConfirmation = "pending" | "confirmed" | "failed"

/**
 * A paylink's standing, from the payment that made it: pending until its transaction is in a block,
 * also past the five minutes after which the page still watches it, and failed once its Operation
 * failed. Nothing for a payment that is no paylink.
 */
export function linkConfirmation(payment: EnginePayment | undefined): LinkConfirmation | undefined {
  if (payment?.kind !== "createPaylink") return undefined
  if (payment.step === "failed") return "failed"
  return payment.step === "settled" && payment.inBlock ? "confirmed" : "pending"
}

/** The page lists the payment in its activity: its Operation's row, or its transaction's. */
const listed = (payment: EnginePayment, activity: EngineActivity | undefined) =>
  !!activity?.items.some(
    (item) =>
      (payment.operationId !== undefined && item.id === payment.operationId) ||
      ("txHash" in payment && !!payment.txHash && item.tx?.hash === payment.txHash),
  )

/** Who and what a payment's words name. */
export interface PaymentAbout {
  /** `$25.00`. */
  amount: string
  /** The payee's tag, without its @. Absent for a withdrawal and a paylink. */
  tag?: string
  /** The Ethereum address a withdrawal pays. */
  address?: string
}

type Payee = Pick<EnginePayment, "amount" | "tag" | "address">

/**
 * How the words name whom a payment pays: `@tag`, a saved wallet's name else a short address, or
 * nothing for a paylink.
 */
export const payeeOf = (
  { tag, address }: Pick<Payee, "tag" | "address">,
  l1Wallets?: readonly EngineL1Wallet[],
) => (tag ? `@${tag}` : address && (l1WalletAt(l1Wallets, address)?.name ?? shortAddress(address)))

const aboutOf = (payment: Payee): PaymentAbout => ({
  amount: shownAmount(payment.amount),
  ...(payment.tag && { tag: payment.tag }),
  ...(payment.address && { address: payment.address }),
})

/** What Wallet's notice says of the payment it carries, under Receive and Send. */
export type PaymentNotice = PaymentAbout &
  /** The page proves or sends. `paused` when the phone ended the app's background time on the way. */
  (| { kind: "running"; beat: "proving" | "sending"; paused: boolean }
    /** The node has the send, for a few seconds after. */
    | { kind: "sent" }
    /** The page stopped waiting for a block that never came. */
    | { kind: "unconfirmed" }
    /** It failed once Wallet carried it. Its funds stayed where they were. */
    | { kind: "failed" }
    /** The person queued it, and a restart of the page or the app dropped it before it went. */
    | { kind: "dropped" }
  )

/**
 * Wallet's notice on the payment it carries, at `now`, or none: none for a paylink's claim or cancel,
 * which its own sheet follows, none before the payment reaches Wallet, none from a few seconds after the node has it, and none once it is in a block. `paused` is the page's word that the phone ended the app's
 * background time while the payment ran.
 */
export function paymentNotice(
  payment: EnginePayment | undefined,
  activity: EngineActivity | undefined,
  paused: boolean,
  now: number,
): PaymentNotice | undefined {
  if (!payment || bringsIn(payment) || !onWallet(payment)) return undefined
  const about = aboutOf(payment)
  switch (payment.step) {
    case "proving":
    case "sending":
      return { ...about, kind: "running", beat: payment.step, paused }
    case "sent":
      // A paylink's sheet said it was ready.
      return payment.kind !== "createPaylink" && now - payment.since < SENT_NOTE_MS
        ? { ...about, kind: "sent" }
        : undefined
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

/** Where Try again on Wallet's notice opens the pay sheet: to the same payee, with the same amount. */
export const retryOf = ({ amount, tag, address }: Payee) =>
  tag
    ? ({ kind: "tag", tag, amount } as const)
    : address
    ? ({ kind: "address", address, amount } as const)
    : ({ kind: "link", amount } as const)

/**
 * Wallet's notice on a payment the person queued behind the last one, which a restart of the page
 * or the app dropped before it went, as the web wallet drops one on a reload.
 */
export function droppedNotice(dropped: EngineAccount["dropped"]): PaymentNotice | undefined {
  if (!dropped) return undefined
  return { ...aboutOf(dropped), kind: "dropped" }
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
